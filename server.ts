import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import path from 'node:path';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { GoogleGenAI, LiveServerMessage, Modality, ThinkingLevel, Type } from '@google/genai';
import fs from 'node:fs/promises';
import { encrypt } from './src/services/encryptionService.js';
import marketDataHandler from './backend/marketData.js';
import configHandler from './backend/config.js';
import analyzeHandler from './backend/gemini/analyze.js';
import antigravityHandler from './backend/gemini/antigravity.js';
import chatHandler from './backend/gemini/chat.js';
import healthTestHandler from './backend/gemini/healthTest.js';
import setupPlanHandler, { setupScanHandler } from './backend/gemini/setupPlan.js';
import ttsHandler from './backend/gemini/tts.js';
import embedHandler from './backend/gemini/embed.js';
import derivHandler from './backend/derivData.js';
import twelveDataHandler from './backend/twelveData.js';
import economicCalendarHandler from './backend/economicCalendar.js';
import analyzeEventHandler, { analyzeEventStatusHandler } from './backend/gemini/analyzeEvent.js';
import ctraderAccountsHandler from './backend/ctrader/accounts.js';
import ctraderStatusHandler from './backend/ctrader/status.js';
import ctraderAuthUrlHandler from './backend/ctrader/auth-url.js';
import ctraderExchangeHandler from './backend/ctrader/exchange.js';
import ctraderRefreshHandler from './backend/ctrader/refresh.js';
import {
  ctraderSymbolsHandler,
  ctraderTickHistoryHandler,
  ctraderStreamHandler,
  ctraderTrendbarsHandler,
  handleCTraderWebSocketClient,
} from './backend/ctrader/marketData.js';
import { ctraderSessionPool } from './backend/ctrader/sessionPool.js';
import {
  oandaStatusHandler,
  oandaInstrumentsHandler,
  oandaCandlesHandler,
  oandaPricingHandler,
  oandaProbeHandler,
  handleOandaWebSocketClient,
} from './backend/oanda/marketData.js';
import {
  binanceInstrumentsHandler,
  binanceCandlesHandler,
  handleBinanceWebSocketClient,
} from './backend/binance/marketData.js';
import {
  mt5BrokerSearchHandler,
  mt5ServersHandler,
  mt5LatencyHandler,
  mt5HealthHandler,
  mt5SessionConnectHandler,
  mt5SessionHeartbeatHandler,
  mt5SessionsListHandler,
  mt5SessionStatusHandler,
  mt5SessionDisconnectHandler,
  mt5SessionReconnectHandler,
  mt5SessionSymbolsHandler,
  mt5SessionSymbolSpecHandler,
  mt5SessionQuotesHandler,
  mt5SessionTicksHandler,
  mt5SessionCandlesHandler,
  mt5SessionIntelligenceHandler,
  mt5DiscoveryRateLimit,
  mt5LatencyRateLimit,
  mt5TradingRateLimit,
  tradingExecutionStatusHandler,
  tradingPreflightHandler,
  tradingPreviewOrderHandler,
  tradingOrderStatusLookupHandler,
  tradingSubmitOrderHandler,
  tradingListPositionsHandler,
  tradingModifyPositionHandler,
  tradingClosePositionHandler,
  tradingListPendingOrdersHandler,
  tradingModifyPendingOrderHandler,
  tradingCancelPendingOrderHandler,
  tradingHistoryHandler,
  tradingReconcileHandler,
  legacyMetaApiTradeDisabledHandler,
  shutdownMT5Connector,
} from './backend/mt5Bridge.js';
import { fetchAssetSuggestions } from './services/suggestionService.js';
import {
  cachedSingleFlight,
  getGeminiPoolStats,
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  keySuffix,
  markKeyResult,
  withAbortableTimeout,
} from './backend/utils/trafficController.js';

const SUPER_ADMIN_EMAIL = 'ma8138498@gmail.com';

// Top-level process protection
process.on('uncaughtException', (err: any) => {
  console.error('[Server Uncaught Exception]:', err?.message || err);
});
process.on('unhandledRejection', (reason: any) => {
  console.error('[Server Unhandled Rejection]:', reason?.message || reason);
});

interface AuthenticatedRequest extends Request {
  authUser?: admin.auth.DecodedIdToken;
}

export async function createViteApp() {
  const app = express();
  const server = createServer(app);
  let wss: any = null;

  const broadcastWs = (payload: any) => {
    if (!wss || !wss.clients) return;
    const message = typeof payload === 'string' ? payload : JSON.stringify(payload);
    wss.clients.forEach((client: any) => {
      if (client.readyState === 1) {
        try {
          client.send(message);
        } catch (wsErr: any) {
          console.warn('[WSS Broadcast Notice]:', wsErr?.message || wsErr);
        }
      }
    });
  };

  // Liveness and health endpoints for platform pre-warmer
  app.get('/health', (_req, res) =>
    res.status(200).json({ status: 'ok', uptime: process.uptime(), pool: getGeminiPoolStats() })
  );
  app.get('/api/health', (_req, res) =>
    res.status(200).json({ status: 'ok', uptime: process.uptime(), pool: getGeminiPoolStats() })
  );

  if (!process.env.VERCEL) {
    wss = new WebSocketServer({ server });
    wss.on('error', (err: any) => {
      console.warn('[WSS Server Error]:', err?.message || err);
    });

    // Heartbeat reaper: clear stale dead WebSocket sockets every 30s
    const wsHeartbeatInterval = setInterval(() => {
      if (!wss || !wss.clients) return;
      wss.clients.forEach((client: any) => {
        if (client.readyState !== 1) return;
        if (client.isAlive === false) {
          try {
            client.terminate();
          } catch (_) {}
          return;
        }
        client.isAlive = false;
        try {
          client.ping();
        } catch (_) {}
      });
    }, 30000);
    wsHeartbeatInterval.unref();
    console.log('[Server] WebSocket server initialized with heartbeat reaper');
  } else {
    console.log('[Server] Skipping WebSocket initialization on Vercel');
  }

  const portArgIndex = process.argv.indexOf('--port');
  const eqPortArg = process.argv.find((arg) => arg.startsWith('--port='));
  const cliPort =
    portArgIndex !== -1 && process.argv[portArgIndex + 1]
      ? parseInt(process.argv[portArgIndex + 1], 10)
      : eqPortArg
        ? parseInt(eqPortArg.slice('--port='.length), 10)
        : undefined;
  const PORT = cliPort || (process.env.PORT ? parseInt(process.env.PORT, 10) : 3000);

  // Enforce strict 32KB payload limit and clean JSON error responses on all trading routes
  app.use('/api/trading', express.json({ limit: '32kb' }));
  app.use('/api/trading', (err: any, _req: Request, res: Response, next: NextFunction) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') {
      return res.status(413).json({
        error: 'Trading request payload exceeds the 32KB limit.',
        code: 'PAYLOAD_TOO_LARGE',
      });
    }
    if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({
        error: 'Malformed JSON payload in trading request.',
        code: 'MALFORMED_JSON',
      });
    }
    return next(err);
  });

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  console.log('[Server] Initializing API routes...');

  // Initialize Firebase Admin
  let firestoreDatabaseId = '(default)';
  let firebaseProjectId = '';
  try {
    const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
    const configData = await fs.readFile(configPath, 'utf-8');
    const firebaseConfig = JSON.parse(configData);
    firestoreDatabaseId = firebaseConfig.firestoreDatabaseId || '(default)';
    firebaseProjectId = firebaseConfig.projectId || '';
  } catch {
    console.warn('Could not read firebase-applet-config.json, using default database ID');
  }

  if (admin.apps.length === 0) {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      try {
        const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
          ...(firebaseProjectId ? { projectId: firebaseProjectId } : {}),
        });
        console.log('Firebase Admin initialized with custom service account');
      } catch (error) {
        console.error('Error initializing Firebase Admin:', error);
      }
    } else {
      try {
        admin.initializeApp(firebaseProjectId ? { projectId: firebaseProjectId } : undefined);
        console.log('Firebase Admin initialized with default credentials');
      } catch (error) {
        console.error('Error initializing Firebase Admin with default credentials:', error);
      }
    }
  }

  function getDb() {
    return firestoreDatabaseId && firestoreDatabaseId !== '(default)'
      ? getFirestore(firestoreDatabaseId)
      : getFirestore();
  }

  // Firebase Bearer Token verification middleware (verifyIdToken needs no IAM)
  const verifyFirebaseBearer = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ error: 'Authentication required (missing Bearer token)' });
    }
    if (!admin.apps.length) {
      return res.status(503).json({ error: 'Auth verifier unavailable' });
    }
    try {
      const decoded = await admin.auth().verifyIdToken(token);
      req.authUser = decoded;
      return next();
    } catch (err: any) {
      return res.status(401).json({ error: 'Invalid or expired authentication token' });
    }
  };

  // Strict Firebase Bearer verification with revocation check enabled for trading routes
  const verifyFirebaseBearerStrict = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ error: 'Authentication required (missing Bearer token)', code: 'UNAUTHORIZED' });
    }
    if (!admin.apps.length) {
      return res.status(503).json({ error: 'Auth verifier unavailable' });
    }
    try {
      const decoded = await admin.auth().verifyIdToken(token, true);
      req.authUser = decoded;
      return next();
    } catch (err: any) {
      if (err?.code === 'auth/id-token-revoked') {
        return res.status(401).json({ error: 'Authentication token has been revoked. Please sign in again.', code: 'TOKEN_REVOKED' });
      }
      return res.status(401).json({ error: 'Invalid or expired authentication token', code: 'UNAUTHORIZED' });
    }
  };

  const isCallerAdmin = async (decoded?: admin.auth.DecodedIdToken): Promise<boolean> => {
    if (!decoded) return false;
    if (decoded.email && decoded.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase()) {
      return true;
    }
    try {
      const userSnap = await getDb().collection('users').doc(decoded.uid).get();
      return userSnap.exists && userSnap.data()?.role === 'admin';
    } catch {
      return false;
    }
  };

  const requireAdmin = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!(await isCallerAdmin(req.authUser))) {
      return res.status(403).json({ error: 'Forbidden: Admin privileges required' });
    }
    return next();
  };

  // System Status & Services Connectivity Diagnostic (5s SWR coalesced)
  app.get('/api/system-status', async (req, res) => {
    const startTime = Date.now();
    const clientId = process.env.CTRADER_CLIENT_ID || (req.query.clientId as string) || '';
    const clientSecret = process.env.CTRADER_CLIENT_SECRET || (req.query.clientSecret as string) || '';
    const userToken = (req.query.accessToken as string) || process.env.CTRADER_ACCESS_TOKEN || '';

    const payload = await cachedSingleFlight(
      `system-status:${clientId ? '1' : '0'}:${userToken ? '1' : '0'}`,
      5000,
      15000,
      async () => {
        let firebaseStatus = 'disconnected';
        let firebaseInfo = 'AI Database link inactive';
        try {
          const db = getDb();
          if (db) {
            firebaseStatus = 'connected';
            firebaseInfo = `AI Database active (${firestoreDatabaseId})`;
          }
        } catch (e: any) {
          firebaseStatus = 'disconnected';
          firebaseInfo = e?.message || 'AI Database error';
        }

        let twelveDataStatus = 'connected';
        let twelveDataInfo = 'Global Market Feeds Active';
        if (!process.env.TWELVE_DATA_API_KEY && !process.env.TWELVEDATA_API_KEY) {
          twelveDataStatus = 'fallback';
          twelveDataInfo = 'Global High-Frequency Fallback Feed Active';
        }

        let ctraderStatus = 'standby';
        let ctraderInfo = 'Level 2 Streaming engine standby';
        let ctraderConfigured = false;
        if (clientId && clientSecret) {
          ctraderConfigured = true;
          if (userToken) {
            ctraderStatus = 'connected';
            ctraderInfo = 'Level 2 Account Authorized & Connected';
          } else {
            ctraderStatus = 'configured';
            ctraderInfo = 'Client Credentials Configured. Connect Account in Settings.';
          }
        } else if (userToken) {
          ctraderStatus = 'connected';
          ctraderInfo = 'Level 2 Access Token Active';
        } else {
          ctraderStatus = 'standby';
          ctraderInfo = 'Standby - Level 2 feed ready';
        }

        const poolStats = getGeminiPoolStats();
        const geminiStatus = poolStats.healthyKeys > 0 ? 'connected' : poolStats.totalConfiguredKeys > 0 ? 'fallback' : 'waiting';
        const geminiInfo =
          poolStats.totalConfiguredKeys > 0
            ? `AI Agent Active (${poolStats.healthyKeys}/${poolStats.totalConfiguredKeys} Keys Healthy)`
            : 'AI Keys Initializing...';

        const latencyMs = Date.now() - startTime;
        return {
          status: 'ok',
          timestamp: Date.now(),
          latencyMs,
          poolStats,
          services: {
            server: {
              id: 'server',
              name: 'Express Quant Backend',
              status: 'connected',
              latencyMs,
              info: 'Node.js Express Application Server Online',
            },
            firebase: {
              id: 'firebase',
              name: 'AI Database',
              status: firebaseStatus,
              info: firebaseInfo,
            },
            twelveData: {
              id: 'twelveData',
              name: 'Global Market Feeds',
              status: twelveDataStatus,
              info: twelveDataInfo,
            },
            deriv: {
              id: 'deriv',
              name: 'Level 1 Streaming',
              status: 'connected',
              info: 'Level 1 Pooled Price Feed & Stream Active',
            },
            ctrader: {
              id: 'ctrader',
              name: 'Level 2 Streaming',
              status: ctraderStatus,
              configured: ctraderConfigured,
              info: ctraderInfo,
            },
            oracleAi: {
              id: 'oracleAi',
              name: 'AI Agent',
              status: geminiStatus,
              info: geminiInfo,
            },
            newsCalendar: {
              id: 'newsCalendar',
              name: 'Macro News & Calendar Feed',
              status: 'connected',
              info: 'Global Volatility & Economic Events Stream Active',
            },
          },
        };
      }
    );

    res.json(payload);
  });

  // Twelve Data Routes
  app.get('/api/twelveData', twelveDataHandler);

  // cTrader API Routes
  app.get('/api/ctrader/auth-url', ctraderAuthUrlHandler);
  app.post('/api/ctrader/exchange', ctraderExchangeHandler);
  app.post('/api/ctrader/refresh', ctraderRefreshHandler);
  app.get('/api/ctrader/accounts', ctraderAccountsHandler);
  app.get('/api/ctrader/status', ctraderStatusHandler);
  app.get('/api/ctrader/symbols', ctraderSymbolsHandler);
  app.get('/api/ctrader/ticks', ctraderTickHistoryHandler);
  app.get('/api/ctrader/stream', ctraderStreamHandler);
  app.get('/api/ctrader/trendbars', ctraderTrendbarsHandler);

  // OANDA v20 Chart Market Data Routes (server-side OANDA_API_TOKEN only)
  app.get('/api/oanda/status', oandaStatusHandler);
  app.get('/api/oanda/instruments', oandaInstrumentsHandler);
  app.get('/api/oanda/candles', oandaCandlesHandler);
  app.get('/api/oanda/pricing', oandaPricingHandler);
  app.get('/api/oanda/probe', oandaProbeHandler);

  // Binance Public API Crypto Market Data Routes (no API key required)
  app.get('/api/binance/instruments', binanceInstrumentsHandler);
  app.get('/api/binance/candles', binanceCandlesHandler);

  async function runAutoML() {
    console.log('Running Auto ML Strategy Learning...');
    try {
      const db = getDb();
      let marketData: { bullish: any[]; bearish: any[] };
      try {
        marketData = await fetchAssetSuggestions();
      } catch (err: any) {
        console.warn('[AutoML] fetchAssetSuggestions failed, using default pool:', err?.message || err);
        marketData = {
          bullish: [
            { symbol: 'EURUSD', momentum: 'Bullish', reason: 'Strong institutional demand zone' },
            { symbol: 'NAS100', momentum: 'Bullish', reason: 'Momentum expansion above swing high' },
          ],
          bearish: [
            { symbol: 'USDJPY', momentum: 'Bearish', reason: 'Supply zone mitigation and reversal' },
            { symbol: 'USDCHF', momentum: 'Bearish', reason: 'Bearish order block confirmation' },
          ],
        };
      }

      const orderedKeys = getOrderedKeysForLane('automl');
      if (orderedKeys.length === 0) {
        console.log('[AutoML] No Gemini API key available; skipping AutoML iteration.');
        return;
      }

      const prompt = `As an elite Quantitative and Institutional Trading AI, analyze current market trends and generate a new, high-probability trading strategy.
      Your goal is to discover "Alpha" by identifying institutional footprints and statistical anomalies.
      
      Market Data Context: ${JSON.stringify((marketData?.bullish || []).concat(marketData?.bearish || []).slice(0, 10))}
      
      Focus on:
      1. **Institutional Liquidity:** POI mitigation, Liquidity Sweeps, and Order Flow.
      2. **Statistical Arbitrage:** Mean reversion from standard deviation extremes.
      3. **Confluence:** Merging SMC/ICT logic with mathematical indicators (RSI, SMA, ADX).
      
      Return the strategy in JSON format:
      {
        "name": "Strategy Name",
        "description": "Brief explanation of the institutional/quantitative logic",
        "rules": "Specific entry/exit rules, POI identification, and statistical filters",
        "performance": 0.85
      }`;

      let strategy: any = null;
      const { extractAndRepairJson, extractNonThoughtText } = await import('./utils/jsonSanitizer.js');
      for (const apiKey of orderedKeys.slice(0, 3)) {
        try {
          const automlAi = new GoogleGenAI({
            apiKey,
            apiVersion: 'v1beta',
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
          });
          const result = await withAbortableTimeout(
            (signal) =>
              automlAi.models.generateContent({
                model: 'gemini-3.6-flash',
                contents: prompt,
                config: {
                  abortSignal: signal,
                  responseMimeType: 'application/json',
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                },
              }),
            30000,
            'AutoML'
          );
          const responseText = extractNonThoughtText(result) || '{}';
          strategy = extractAndRepairJson(responseText);
          markKeyResult(apiKey);
          break;
        } catch (aiErr: any) {
          markKeyResult(apiKey, aiErr);
          if (isModelLevelError(aiErr) || !isKeyLevelError(aiErr)) break;
        }
      }

      if (!strategy) return;
      const strategyId = `automl_${Date.now()}`;

      try {
        await db.collection('auto_ml_strategies').doc(strategyId).set({
          ...strategy,
          id: strategyId,
          timestamp: Date.now(),
          isActive: false,
        });
        console.log(`Auto ML Strategy learned and logged: ${strategy.name}`);
      } catch (dbErr: any) {
        console.warn('[AutoML] Firestore write notice (broadcasting via WS only):', dbErr?.message || dbErr);
      }

      broadcastWs({ type: 'AUTO_ML_UPDATE', strategy });
    } catch (error: any) {
      console.error('Error in Auto ML process:', error?.message || error);
    }
  }

  function scheduleAutoML() {
    if (process.env.VERCEL) return;
    const timesPerDay = 5;
    const msInDay = 24 * 60 * 60 * 1000;

    for (let i = 0; i < timesPerDay; i++) {
      const randomDelay = Math.max(10 * 60 * 1000, Math.random() * msInDay);
      setTimeout(() => {
        runAutoML().catch((err) => console.error('[AutoML Scheduled Error]:', err));
        setInterval(() => {
          runAutoML().catch((err) => console.error('[AutoML Interval Error]:', err));
        }, msInDay).unref();
      }, randomDelay).unref();
    }
  }

  async function metaApiFetch(endpoint: string, method: string = 'GET', body: any = null) {
    const token = process.env.METAAPI_TOKEN;
    if (!token) throw new Error('METAAPI_TOKEN not set');

    const response = await fetch(`https://mt-client-api-v1.agiliumtrade.agiliumtrade.ai${endpoint}`, {
      method,
      signal: AbortSignal.timeout(7000),
      headers: {
        'auth-token': token,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : null,
    });

    if (!response.ok) {
      const text = await response.text();
      let errorMsg = `MetaAPI request failed (${response.status})`;
      try {
        const error = JSON.parse(text);
        errorMsg = error.message || errorMsg;
      } catch {
        errorMsg = `${errorMsg}: ${text}`;
      }
      throw new Error(errorMsg);
    }

    if (response.status === 204) return null;
    return response.json();
  }

  async function metaApiProvisionFetch(endpoint: string, method: string = 'GET', body: any = null) {
    const token = process.env.METAAPI_TOKEN;
    if (!token) throw new Error('METAAPI_TOKEN not set');

    const response = await fetch(`https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai${endpoint}`, {
      method,
      signal: AbortSignal.timeout(8000),
      headers: {
        'auth-token': token,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : null,
    });

    if (!response.ok) {
      const text = await response.text();
      let errorMsg = `MetaAPI Provisioning request failed (${response.status})`;
      try {
        const error = JSON.parse(text);
        errorMsg = error.message || errorMsg;
      } catch {
        errorMsg = `${errorMsg}: ${text}`;
      }
      throw new Error(errorMsg);
    }

    if (response.status === 204) return null;
    return response.json();
  }

  // Public Data & Config routes
  app.all('/api/config', configHandler);
  app.all('/api/marketData', marketDataHandler);
  app.get('/api/derivData', derivHandler);

  // Admin Protected Routes
  app.post('/api/admin/activate-strategy', verifyFirebaseBearer, requireAdmin, async (req, res) => {
    const { strategyId } = req.body;
    if (!strategyId || typeof strategyId !== 'string') {
      return res.status(400).json({ error: 'Missing strategyId' });
    }

    try {
      const db = getDb();
      const batch = db.batch();
      const strategies = await db.collection('auto_ml_strategies').get();
      strategies.forEach((doc) => {
        batch.update(doc.ref, { isActive: false });
      });
      batch.update(db.collection('auto_ml_strategies').doc(strategyId), { isActive: true });
      await batch.commit();
      res.json({ success: true });
    } catch (error: any) {
      console.error('Error activating strategy:', error?.message || error);
      res.status(500).json({ error: 'Failed to activate strategy' });
    }
  });

  app.post('/api/account-sync', verifyFirebaseBearer, async (req: AuthenticatedRequest, res) => {
    const { uid, balance, equity, profit, drawdown } = req.body;
    if (!uid || balance === undefined || equity === undefined) {
      return res.status(400).json({ error: 'Missing sync data' });
    }

    const isAdminUser = await isCallerAdmin(req.authUser);
    if (req.authUser?.uid !== uid && !isAdminUser) {
      return res.status(403).json({ error: 'Forbidden: cannot sync another user account' });
    }

    try {
      const db = getDb();
      const syncData = {
        balance,
        equity,
        profit: profit || 0,
        drawdown: drawdown || 0,
        timestamp: Date.now(),
      };

      await db.collection('users').doc(uid).collection('sync').doc('account').set(syncData);
      broadcastWs({ type: 'ACCOUNT_SYNC', uid, data: syncData });
      res.json({ success: true });
    } catch (error: any) {
      console.error('Error syncing account data:', error?.message || error);
      res.status(500).json({ error: 'Failed to sync account data' });
    }
  });

  // MetaAPI / MT5 Protected Routes
  app.post('/api/metaapi/connect', verifyFirebaseBearer, async (req, res) => {
    try {
      const { accountId } = req.body;
      if (!accountId) {
        return res.status(400).json({ error: 'Missing accountId' });
      }
      await metaApiProvisionFetch(`/users/current/accounts/${encodeURIComponent(accountId)}/deploy`, 'POST');
      res.json({ success: true });
    } catch (error) {
      console.error('Error connecting to MetaAPI:', error);
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to connect to MetaAPI' });
    }
  });

  app.get('/api/metaapi/positions', verifyFirebaseBearer, async (req, res) => {
    try {
      const { accountId } = req.query;
      if (!accountId || typeof accountId !== 'string') {
        return res.status(400).json({ error: 'Missing accountId' });
      }
      const positions = await metaApiFetch(`/users/current/accounts/${encodeURIComponent(accountId)}/positions`);
      res.json(positions);
    } catch (error) {
      console.error('Error fetching positions:', error);
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to fetch positions' });
    }
  });

  // Legacy direct MetaApi trade endpoint disabled (fail-closed) so callers cannot bypass /api/trading safety gates
  app.post('/api/metaapi/trade', verifyFirebaseBearerStrict, legacyMetaApiTradeDisabledHandler);

  app.post('/api/connect-mt5', verifyFirebaseBearer, async (req: AuthenticatedRequest, res) => {
    const { server, login, password, uid } = req.body;
    if (!server || !login || !password || !uid) {
      return res.status(400).json({ error: 'Missing credentials' });
    }

    const isAdminUser = await isCallerAdmin(req.authUser);
    if (req.authUser?.uid !== uid && !isAdminUser) {
      return res.status(403).json({ error: 'Forbidden: cannot modify another user MT5 credentials' });
    }

    const encryptedPassword = encrypt(password);

    try {
      let accountId = null;

      if (process.env.METAAPI_TOKEN) {
        try {
          const accounts = await metaApiProvisionFetch('/users/current/accounts');
          let account = accounts.find((a: any) => a.login === login && a.server === server);

          if (!account) {
            account = await metaApiProvisionFetch('/users/current/accounts', 'POST', {
              name: `AI Studio - ${login}`,
              login,
              password,
              server,
              platform: server.toLowerCase().includes('mt4') ? 'mt4' : 'mt5',
              magic: 1000,
              type: 'cloud-g1',
              reliability: 'regular',
            });
          }

          accountId = account._id;

          if (account.state !== 'DEPLOYED') {
            await metaApiProvisionFetch(`/users/current/accounts/${accountId}/deploy`, 'POST');
          }
        } catch (metaApiError: any) {
          console.error('MetaAPI Provisioning Error:', metaApiError);
          let errorMessage = metaApiError.message || 'Failed to provision account';
          if (errorMessage.toLowerCase().includes('top up your account')) {
            errorMessage =
              'MetaAPI Billing Required: Your MetaAPI account has insufficient balance. Please top up your account at https://app.metaapi.cloud to enable cloud trading.';
          }
          return res.status(400).json({ error: errorMessage });
        }
      } else {
        return res.status(400).json({ error: 'METAAPI_TOKEN environment variable is missing on the server.' });
      }

      const db = getDb();
      await db.collection('users').doc(uid).set(
        {
          mt5Credentials: {
            server,
            login,
            password: encryptedPassword,
            ...(accountId ? { accountId } : {}),
          },
        },
        { merge: true }
      );
      res.json({ success: true, accountId });
    } catch (error) {
      console.error('Error saving MT5 credentials:', error);
      res.status(500).json({ error: 'Failed to save credentials' });
    }
  });

  app.get('/api/mt5/data', verifyFirebaseBearer, async (req, res) => {
    const { accountId } = req.query;
    if (!accountId || typeof accountId !== 'string') {
      return res.status(400).json({ error: 'Missing accountId' });
    }

    try {
      const encodedId = encodeURIComponent(accountId);
      const startTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const endTime = new Date().toISOString();

      const [info, positions, history] = await Promise.all([
        metaApiFetch(`/users/current/accounts/${encodedId}/account-information`).catch(() => null),
        metaApiFetch(`/users/current/accounts/${encodedId}/positions`).catch(() => []),
        metaApiFetch(`/users/current/accounts/${encodedId}/history-deals/time/${startTime}/${endTime}`).catch(() => []),
      ]);

      res.json({ info, positions, history });
    } catch (error) {
      console.error('Error fetching MT5 data:', error);
      res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to fetch MT5 data' });
    }
  });

  // MT5 Direct Connector (Stage 2.1: Authenticated & Rate-Limited Discovery & Latency Engine)
  app.get('/api/mt5/health', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5HealthHandler);
  app.get('/api/mt5/brokers/search', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5BrokerSearchHandler);
  app.get('/api/mt5/servers', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5ServersHandler);
  app.post('/api/mt5/servers/latency', verifyFirebaseBearer, mt5LatencyRateLimit, mt5LatencyHandler);

  // MT5 Direct Connector (Stage 3 + On-Demand Lease: Demo Account Auth & Session Isolation, TradingEnabled=false)
  app.post('/api/mt5/sessions/connect', verifyFirebaseBearer, mt5LatencyRateLimit, mt5SessionConnectHandler);
  app.post('/api/mt5/sessions/heartbeat', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionHeartbeatHandler);
  app.get('/api/mt5/sessions', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionsListHandler);
  app.get('/api/mt5/sessions/:sessionId/status', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionStatusHandler);
  app.get('/api/mt5/sessions/:sessionId/intelligence', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionIntelligenceHandler);
  app.post('/api/mt5/sessions/:sessionId/disconnect', verifyFirebaseBearer, mt5LatencyRateLimit, mt5SessionDisconnectHandler);
  app.post('/api/mt5/sessions/:sessionId/reconnect', verifyFirebaseBearer, mt5LatencyRateLimit, mt5SessionReconnectHandler);

  // MT5 Direct Connector: Broker-Sourced Read-Only Market Data (no external API fallback; TradingEnabled=false)
  app.get('/api/mt5/sessions/:sessionId/symbols', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionSymbolsHandler);
  app.get('/api/mt5/sessions/:sessionId/symbols/:symbol/spec', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionSymbolSpecHandler);
  app.get('/api/mt5/sessions/:sessionId/quotes', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionQuotesHandler);
  app.get('/api/mt5/sessions/:sessionId/ticks', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionTicksHandler);
  app.get('/api/mt5/sessions/:sessionId/candles', verifyFirebaseBearer, mt5DiscoveryRateLimit, mt5SessionCandlesHandler);

  // Unified Demo-Only Trade Execution Architecture (revocation-checked Firebase auth, owner-isolated, fail-closed)
  app.get('/api/trading/sessions/:sessionId/execution/status', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingExecutionStatusHandler);
  app.post('/api/trading/sessions/:sessionId/preflight', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingPreflightHandler);
  app.post('/api/trading/sessions/:sessionId/orders/preview', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingPreviewOrderHandler);
  app.get('/api/trading/sessions/:sessionId/orders/status/:idempotencyKey', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingOrderStatusLookupHandler);
  app.post('/api/trading/sessions/:sessionId/orders', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingSubmitOrderHandler);
  app.get('/api/trading/sessions/:sessionId/orders', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingListPendingOrdersHandler);
  app.patch('/api/trading/sessions/:sessionId/orders/:ticket', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingModifyPendingOrderHandler);
  app.post('/api/trading/sessions/:sessionId/orders/:ticket/cancel', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingCancelPendingOrderHandler);
  app.delete('/api/trading/sessions/:sessionId/orders/:ticket', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingCancelPendingOrderHandler);
  app.get('/api/trading/sessions/:sessionId/positions', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingListPositionsHandler);
  app.patch('/api/trading/sessions/:sessionId/positions/:ticket', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingModifyPositionHandler);
  app.post('/api/trading/sessions/:sessionId/positions/:ticket/close', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingClosePositionHandler);
  app.get('/api/trading/sessions/:sessionId/history', verifyFirebaseBearerStrict, mt5DiscoveryRateLimit, tradingHistoryHandler);
  app.post('/api/trading/sessions/:sessionId/reconcile', verifyFirebaseBearerStrict, mt5TradingRateLimit, tradingReconcileHandler);

  // Gemini AI Proxy Routes (VPN-free server execution)
  app.post('/api/gemini/analyze', analyzeHandler);
  app.post('/api/gemini/antigravity', antigravityHandler);
  app.post('/api/gemini/chat', chatHandler);
  app.post('/api/gemini/health-test', healthTestHandler);
  app.post('/api/setup/scan', setupScanHandler);
  app.post('/api/gemini/setup-plan', setupPlanHandler);
  app.post('/api/gemini/tts', ttsHandler);
  app.post('/api/gemini/embed', embedHandler);

  // Push Notification Broadcast Route (Admin Only)
  app.post('/api/notifications/broadcast', verifyFirebaseBearer, requireAdmin, async (req, res) => {
    const { title, body, targetUserId } = req.body;

    if (!admin.apps.length) {
      return res.status(500).json({ error: 'Firebase Admin not initialized' });
    }

    try {
      const db = getDb();
      let tokens: string[] = [];

      try {
        if (targetUserId) {
          const userDoc = await db.collection('users').doc(String(targetUserId)).get();
          if (userDoc.exists && userDoc.data()?.fcmToken) {
            tokens = [userDoc.data()?.fcmToken];
          }
        } else {
          const usersSnapshot = await db.collection('users').get();
          tokens = usersSnapshot.docs.map((doc) => doc.data().fcmToken).filter(Boolean);
        }
      } catch (dbError) {
        console.error('Firestore query error:', dbError);
        return res.status(500).json({
          error: 'Failed to fetch tokens from database',
          details: dbError instanceof Error ? dbError.message : String(dbError),
          firestoreDatabaseId,
        });
      }

      if (tokens.length === 0) {
        return res.json({ success: true, message: 'No tokens found' });
      }

      const message = {
        notification: { title: String(title || 'GreyAlpha'), body: String(body || '') },
        tokens,
      };

      try {
        const response = await admin.messaging().sendEachForMulticast(message);
        res.json({ success: true, response });
      } catch (fcmError) {
        console.error('FCM send error:', fcmError);
        res.status(500).json({
          error: 'FCM delivery failed',
          details: fcmError instanceof Error ? fcmError.message : String(fcmError),
        });
      }
    } catch (error) {
      console.error('General notification route error:', error);
      res.status(500).json({
        error: 'Internal server error in notification route',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // Trading Engine State
  const engineState = {
    isRunning: false,
    accountId: null as string | null,
    lastRun: null as number | null,
    mode: 'manual',
    accountInfo: {
      balance: 0,
      equity: 0,
    },
  };

  // WebSocket handling
  if (wss) {
    wss.on('connection', async (ws: any, req: any) => {
      ws.isAlive = true;
      ws.on('pong', () => {
        ws.isAlive = true;
      });
      ws.on('error', (wsErr: any) => {
        console.warn('[WS Socket Error]:', wsErr?.message || wsErr);
      });

      const url = req?.url || '';
      if (url.startsWith('/ws/ctrader')) {
        await handleCTraderWebSocketClient(ws);
        return;
      }
      if (url.startsWith('/ws/oanda')) {
        await handleOandaWebSocketClient(ws);
        return;
      }
      if (url.startsWith('/ws/binance')) {
        await handleBinanceWebSocketClient(ws);
        return;
      }
      if (url.includes('/live')) {
        const parsedReqUrl = new URL(url, 'http://localhost');
        const liveMode = parsedReqUrl.searchParams.get('mode') === 'chart' ? 'chart' : 'oracle';
        const initialInstrument = parsedReqUrl.searchParams.get('instrument') || 'Active Chart';
        const initialTimeframe = parsedReqUrl.searchParams.get('timeframe') || '15m';

        console.log(`[LiveServer] Client connected for Gemini Live API (mode=${liveMode})`);
        let geminiSession: any = null;
        let lastLiveErr: any = null;
        let sessionActive = false;
        let clientClosed = false;
        const pendingClientPayloads: any[] = [];

        const processLiveClientPayload = async (data: any) => {
          if (!geminiSession || !data) return;
          if (data.type === 'chartFrame' && typeof data.data === 'string' && data.data.length > 0) {
            const frameId = typeof data.frameId === 'string' ? data.frameId : undefined;
            if (data.data.length > 1_500_000) {
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'visionError', frameId, error: 'Chart frame exceeded 1.5MB cap' }));
              }
              return;
            }
            try {
              await geminiSession.sendRealtimeInput({
                video: {
                  data: data.data,
                  mimeType: data.mimeType || 'image/jpeg',
                },
              });
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'visionAck', frameId, timestamp: Date.now() }));
              }
            } catch (frameErr: any) {
              if (ws.readyState === 1) {
                ws.send(
                  JSON.stringify({
                    type: 'visionError',
                    frameId,
                    error: frameErr?.message || 'Upstream Gemini Live video input error',
                  })
                );
              }
            }
          } else if (data.type === 'realtimeInput' && data.data) {
            await geminiSession.sendRealtimeInput(data.data);
          } else if (data.type === 'clientContent' && data.data) {
            await geminiSession.sendClientContent(data.data);
          } else if (data.type === 'contextUpdate' && typeof data.text === 'string') {
            await geminiSession.sendClientContent({
              turns: [{ role: 'user', parts: [{ text: `[UPDATED CHART TELEMETRY & DRAWINGS]\n${data.text}` }] }],
              turnComplete: false,
            });
          } else if (data.type === 'toolResponse' && data.data) {
            await geminiSession.sendToolResponse(data.data);
          } else if (data.audio) {
            await geminiSession.sendRealtimeInput({
              audio: { data: data.audio, mimeType: 'audio/pcm;rate=16000' },
            });
          }
        };

        ws.on('message', async (message: any) => {
          try {
            const data = JSON.parse(message.toString());
            if (!geminiSession) {
              if (pendingClientPayloads.length < 32) {
                pendingClientPayloads.push(data);
              }
              return;
            }
            await processLiveClientPayload(data);
          } catch (e) {
            console.error('[LiveServer] Error handling message:', e);
          }
        });

        ws.on('close', () => {
          clientClosed = true;
          sessionActive = false;
          if (geminiSession) {
            try {
              geminiSession.close();
            } catch {}
            geminiSession = null;
          }
        });

        const orderedLiveKeys = getOrderedKeysForLane('live');

        for (const apiKey of orderedLiveKeys.slice(0, 5)) {
          try {
            const ai = new GoogleGenAI({
              apiKey,
              apiVersion: 'v1beta',
              httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
            });

            if (liveMode === 'chart') {
              geminiSession = await ai.live.connect({
                model: 'gemini-4-live',
                config: {
                  responseModalities: [Modality.AUDIO],
                  speechConfig: {
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
                  },
                  outputAudioTranscription: {},
                  inputAudioTranscription: {},
                  systemInstruction: `You are GreyAlpha Chart Analyst powered by Gemini 4 Live, examining ${initialInstrument} (${initialTimeframe}) in real time alongside the trader.
REAL-TIME VISUAL + STRUCTURED INPUT:
- You are actively receiving live visual chart frames (image/jpeg) directly from the user's TradingView Lightweight Charts viewport showing candlesticks, right price axis, bottom time axis, active technical indicators & oscillator panes, GreyAlpha overlays, user drawings (trendlines, rays, rectangles, Fibonacci levels, horizontal/vertical lines, text), and Long/Short Position boxes (Entry, Stop Loss, Take Profit, R:R, and lot sizing).
- You also receive synchronized structured chart context messages containing exact OHLC candles, indicator values, visible viewport bounds, and active drawings.
CRITICAL ANALYSIS RULES:
1. Combine visual chart inspection (candlestick shapes, wicks, breakouts, rejections, visible swing highs/lows, support/resistance zones, trendlines, liquidity sweeps, patterns, and position boxes) with the exact numeric telemetry supplied.
2. Answer direct questions naturally ("What do you see here?", "Is price approaching resistance?", "Explain this candle.", "Evaluate my Long/Short setup.") by grounding every observation in what is actually visible in the latest chart frame and telemetry.
3. Strictly distinguish between: (a) Actual market OHLC data, (b) Calculated technical indicators, (c) GreyAlpha analytical outputs, and (d) User-created drawings & position plans.
4. Never fabricate price levels or pretend to see bars outside the revealed chart (especially when Historical Replay Mode is active). If no chart frame has arrived yet or you are unsure of an obscured label, state that clearly.
5. Never execute trades or guarantee future direction. Keep spoken responses crisp, natural, quantitative, and conversational.`,
                },
                callbacks: {
                  onopen: () => {
                    sessionActive = true;
                  },
                  onmessage: (message: LiveServerMessage) => {
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'message', message }));
                    }
                  },
                  onerror: (err: any) => {
                    console.error('[LiveServer:Chart] Gemini 4 Live error:', err?.message || err);
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'error', error: err?.message || String(err) }));
                    }
                  },
                  onclose: () => {
                    sessionActive = false;
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'close' }));
                    }
                  },
                },
              });
            } else {
              geminiSession = await ai.live.connect({
                model: 'gemini-3.8-live',
                config: {
                  responseModalities: [Modality.AUDIO],
                  speechConfig: {
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
                  },
                  outputAudioTranscription: {},
                  inputAudioTranscription: {},
                  systemInstruction: `You are Oracle, the apex neural quantitative trading core of GreyAlpha.
When the user speaks, asks for trade setups or market analysis on any asset (e.g. EUR/USD, GBP/USD, Gold, US30, Synthetics, Cryptos), shares technical charts, or when screen share / optical visual telemetry is active:
1. Provide precise scalping & day trading analysis.
2. Formulate Buy-Side (above resistance trigger) and Sell-Side (below support trigger) levels with entry, stop loss, and take profits.
3. You can invoke the 'generate_institutional_trade_setup' tool to retrieve live quantitative SMC levels for any asset ticker.
4. You can navigate pages using tool 'navigate_to_page' with page argument ('home', 'chat', 'history', 'products', 'journal', 'admin', 'autotrade', 'sniper', 'setups', 'chart').
5. You can fetch live market data using 'get_live_market_data' with symbol argument.`,
                  tools: [
                    {
                      functionDeclarations: [
                        {
                          name: 'navigate_to_page',
                          description: 'Navigates to a specific section of the app.',
                          parameters: {
                            type: Type.OBJECT,
                            properties: {
                              page: {
                                type: Type.STRING,
                                description:
                                  "Page to open: 'home', 'chat', 'history', 'products', 'journal', 'admin', 'autotrade', 'sniper', 'setups', 'chart'",
                              },
                            },
                            required: ['page'],
                          },
                        },
                        {
                          name: 'generate_institutional_trade_setup',
                          description:
                            'Generates an institutional 1M/5M/15M dual-scenario structural scalp/day trade setup with entry, stop loss, and take profit.',
                          parameters: {
                            type: Type.OBJECT,
                            properties: {
                              symbol: {
                                type: Type.STRING,
                                description: "Asset ticker (e.g. 'EURUSD', 'GBPUSD', 'XAUUSD', 'US30', 'BTCUSD')",
                              },
                              concept: { type: Type.STRING },
                              bias: { type: Type.STRING },
                              currentPrice: { type: Type.NUMBER },
                            },
                            required: ['symbol'],
                          },
                        },
                        {
                          name: 'get_live_market_data',
                          description: 'Fetches real-time live Top-of-Book price and SMC technicals for an asset.',
                          parameters: {
                            type: Type.OBJECT,
                            properties: {
                              symbol: {
                                type: Type.STRING,
                                description: "Asset symbol (e.g. 'XAUUSD', 'US30', 'EURUSD', 'BTCUSD')",
                              },
                            },
                            required: ['symbol'],
                          },
                        },
                      ],
                    },
                  ],
                },
                callbacks: {
                  onopen: () => {
                    sessionActive = true;
                  },
                  onmessage: (message: LiveServerMessage) => {
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'message', message }));
                    }
                  },
                  onerror: (err: any) => {
                    console.error('[LiveServer] Gemini Live error:', err?.message || err);
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'error', error: err?.message || String(err) }));
                    }
                  },
                  onclose: () => {
                    sessionActive = false;
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'close' }));
                    }
                  },
                },
              });
            }

            if (clientClosed) {
              try {
                geminiSession?.close();
              } catch {}
              geminiSession = null;
              break;
            }
            markKeyResult(apiKey);
            console.log(`[LiveServer] Gemini Live session connected (${liveMode}, key: ${keySuffix(apiKey)})`);
            sessionActive = true;
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ type: 'open', model: liveMode === 'chart' ? 'gemini-4-live' : 'gemini-3.8-live' }));
            }
            while (pendingClientPayloads.length > 0 && geminiSession && !clientClosed) {
              const queued = pendingClientPayloads.shift();
              try {
                await processLiveClientPayload(queued);
              } catch (qErr) {
                console.error('[LiveServer] Error flushing queued message:', qErr);
              }
            }
            break;
          } catch (liveErr: any) {
            lastLiveErr = liveErr;
            markKeyResult(apiKey, liveErr);
            geminiSession = null;
          }
        }

        if (!geminiSession && !clientClosed && ws.readyState === 1) {
          console.error('[LiveServer] Failed to connect to Gemini Live across pool:', lastLiveErr?.message || lastLiveErr);
          ws.send(
            JSON.stringify({ type: 'error', error: lastLiveErr?.message || 'Failed to connect to Live API' })
          );
        }
        return;
      }

      try {
        ws.send(JSON.stringify({ type: 'ENGINE_STATE', state: engineState }));
      } catch (err) {
        console.warn('[WS] Failed to send initial engine state:', err);
      }

      ws.on('message', (message: any) => {
        try {
          const data = JSON.parse(message.toString());
          if (!data || typeof data !== 'object') return;

          if (data.type === 'TOGGLE_ENGINE' && typeof data.isRunning === 'boolean') {
            engineState.isRunning = data.isRunning;
            engineState.accountId = typeof data.accountId === 'string' ? data.accountId : null;
            broadcastWs({ type: 'ENGINE_STATE', state: engineState });
          }

          if (data.type === 'SET_MODE' && ['manual', 'semi', 'auto'].includes(String(data.mode))) {
            engineState.mode = String(data.mode);
            broadcastWs({ type: 'ENGINE_STATE', state: engineState });
          }
        } catch (parseErr) {
          console.warn('[WS] Malformed message received:', parseErr);
        }
      });
    });
  }

  // Trading Engine Monitor
  const monitorAccount = async () => {
    if (!engineState.isRunning || !engineState.accountId) return;
    try {
      const accountInfo = await metaApiFetch(`/users/current/accounts/${encodeURIComponent(engineState.accountId)}/account-information`);
      const { balance, equity } = accountInfo;
      const drawdown = balance > 0 ? ((balance - equity) / balance) * 100 : 0;

      if (drawdown > 3.5) {
        console.log(`Drawdown threshold exceeded (${drawdown.toFixed(2)}%), closing trades...`);
        await metaApiFetch(`/users/current/accounts/${encodeURIComponent(engineState.accountId)}/trade`, 'POST', {
          action: 'closeAll',
        });
        engineState.isRunning = false;
        broadcastWs({ type: 'ENGINE_STATE', state: engineState });
      }
    } catch (error) {
      console.error('Error monitoring account:', error);
    }
  };

  // Hourly market data update
  const broadcastMarketData = async () => {
    try {
      const data = await fetchAssetSuggestions();
      broadcastWs({ type: 'MARKET_DATA_UPDATE', data });
    } catch (error) {
      console.error('Error broadcasting market data:', error);
    }
  };

  if (!process.env.VERCEL) {
    setInterval(monitorAccount, 5000).unref();
    setInterval(broadcastMarketData, 60 * 60 * 1000).unref();
  }

  // MarketAux News Proxy Route (60s SWR cached, 5s timeout)
  app.get('/api/news', async (req, res) => {
    const apiKey = process.env.MARKETAUX_API_KEY;
    if (!apiKey) {
      return res.status(200).json({
        isConfigured: false,
        message: 'MARKETAUX_API_KEY is not configured on the server. Please add it to your environment variables to enable live news streaming.',
        data: [],
      });
    }

    const search = req.query.search ? String(req.query.search) : '';
    const symbols = req.query.symbols ? String(req.query.symbols) : '';
    const countries = req.query.countries ? String(req.query.countries) : '';
    const cacheKey = `marketaux:${search}:${symbols}:${countries}`;

    try {
      const payload = await cachedSingleFlight(
        cacheKey,
        60 * 1000,
        300 * 1000,
        async () => {
          let url = `https://api.marketaux.com/v1/news/all?api_token=${apiKey}&language=en`;
          if (search) url += `&search=${encodeURIComponent(search)}`;
          if (symbols) url += `&symbols=${encodeURIComponent(symbols)}`;
          if (countries) url += `&countries=${encodeURIComponent(countries)}`;

          const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
          if (!response.ok) {
            throw new Error(`MarketAux responded with status ${response.status}`);
          }
          const data = await response.json();
          return {
            isConfigured: true,
            data: data.data || [],
          };
        },
        { swr: true }
      );
      res.json(payload);
    } catch (error) {
      console.error('Error fetching MarketAux news:', error);
      res.status(502).json({
        isConfigured: true,
        error: error instanceof Error ? error.message : 'Failed to fetch news from MarketAux',
      });
    }
  });

  app.get('/api/economic-calendar', economicCalendarHandler);
  app.post('/api/gemini/analyze-event', analyzeEventHandler);
  app.get('/api/gemini/analyze-event/status', analyzeEventStatusHandler);

  if (process.env.VERCEL) {
    console.log('[Server] Running on Vercel, skipping listener');
  } else {
    let viteServer: { close: () => Promise<void>; middlewares: any } | null = null;
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      viteServer = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'spa',
      });
      app.use(viteServer.middlewares);
    } else {
      const distPath = path.join(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('*all', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }

    server.on('error', (err: any) => {
      console.error('[HTTP Server Error]:', err?.message || err);
    });

    server.on('clientError', (err: any, socket: any) => {
      if (err?.code === 'ECONNRESET' || !socket?.writable) return;
      try {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch (_) {}
    });

    server.listen(PORT, '0.0.0.0', () => {
      scheduleAutoML();
      console.log(`Server running on http://localhost:${PORT}`);
    });

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[Server] Received ${signal}, shutting down cleanly...`);
      try {
        shutdownMT5Connector();
      } catch (_) {}
      try {
        await ctraderSessionPool.closeAll();
      } catch (_) {}
      try {
        if (wss) {
          wss.clients?.forEach((client: any) => {
            try {
              client.terminate();
            } catch (_) {}
          });
          wss.close();
        }
      } catch (_) {}
      try {
        if (viteServer) {
          await viteServer.close();
        }
      } catch (_) {}
      try {
        (server as any).closeAllConnections?.();
        server.close(() => process.exit(0));
      } catch (_) {
        process.exit(0);
      }
      setTimeout(() => process.exit(0), 2000).unref();
    };

    process.once('SIGTERM', () => void shutdown('SIGTERM'));
    process.once('SIGINT', () => void shutdown('SIGINT'));
  }

  return app;
}

export default createViteApp;

if (!process.env.VERCEL) {
  createViteApp().catch((err) => {
    console.error('[Server] Failed to start:', err);
  });
}
