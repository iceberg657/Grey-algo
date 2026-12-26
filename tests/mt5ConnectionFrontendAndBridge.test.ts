import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { terminate } from 'firebase/firestore';
import { db } from '../firebase';

import { ThemeProvider } from '../components/contexts/ThemeContext';
import { Mt5ConnectionProvider } from '../components/contexts/Mt5ConnectionContext';
import { AutoTradePage } from '../components/AutoTradePage';
import {
  calculateTradePreview,
  classifyMt5HttpError,
  connectMt5DemoSession,
  disconnectMt5Session,
  getMt5AccountIntelligence,
  getMt5SessionStatus,
  listMt5Sessions,
  measureMt5ServerLatency,
  Mt5ApiError,
  Mt5SessionInfo,
  reconnectMt5Session,
  sanitizeMt5Message,
  sendMt5Heartbeat,
  validateMt5ConnectInput,
  wakeConnectorAndWait,
} from '../services/mt5ConnectionService';
import {
  createMT5RateLimiter,
  mt5HealthHandler,
  mt5SessionConnectHandler,
  mt5SessionDisconnectHandler,
  mt5SessionHeartbeatHandler,
  mt5SessionIntelligenceHandler,
  mt5SessionReconnectHandler,
  mt5SessionsListHandler,
  mt5SessionStatusHandler,
  mt5SessionSymbolsHandler,
  mt5SessionSymbolSpecHandler,
  mt5SessionQuotesHandler,
  mt5SessionTicksHandler,
  mt5SessionCandlesHandler,
  parseConnectorBaseUrl,
  tradingExecutionStatusHandler,
  tradingPreflightHandler,
  tradingSubmitOrderHandler,
  tradingListPositionsHandler,
  tradingModifyPositionHandler,
  tradingClosePositionHandler,
  tradingListPendingOrdersHandler,
  tradingModifyPendingOrderHandler,
  tradingCancelPendingOrderHandler,
  tradingHistoryHandler,
  tradingReconcileHandler,
} from '../backend/mt5Bridge';

function makeSampleSession(overrides: Partial<Mt5SessionInfo> = {}): Mt5SessionInfo {
  return {
    sessionId: 'sess_ftmo_demo_01',
    ownerUid: 'uid_trader_1',
    server: 'FTMO-Demo',
    loginMasked: '****3456',
    status: 'connected',
    tradingEnabled: false,
    isDemo: true,
    selectedEndpoint: '185.212.82.24:443',
    tlsHostname: 'mt5demowebterminal.ftmo.com',
    dialLatencyMs: 132.4,
    reconnectCount: 0,
    connectedSince: '2026-12-20T12:00:00Z',
    lastCheckedAt: '2026-12-20T12:05:00Z',
    createdAt: '2026-12-20T12:00:00Z',
    updatedAt: '2026-12-20T12:05:00Z',
    account: {
      login: 151123456,
      balance: 100000,
      credit: 0,
      equity: 100250.5,
      margin: 500,
      freeMargin: 0,
      freeMarginAvailable: false,
      marginLevel: null,
      marginLevelAvailable: false,
      currency: 'USD',
      group: 'demo\\FTMO-USD',
      leverage: 100,
      server: 'FTMO-Demo',
      profit: 250.5,
      floatingProfit: 250.5,
      floatingProfitAvailable: true,
      accountFromCache: false,
      accountFetchedAt: '2026-12-20T12:05:00Z',
      positionsFetchedAt: '2026-12-20T12:05:00Z',
      ordersFetchedAt: '2026-12-20T12:05:00Z',
      isDemo: true,
      openPositionsCount: 1,
      pendingOrdersCount: 1,
      positionsLoaded: true,
      ordersLoaded: true,
      positions: [
        {
          ticket: 9001,
          symbol: 'EURUSD',
          side: 'buy',
          volume: 1.0,
          openPrice: 1.0842,
          profit: 250.5,
          swap: 0,
          commission: -3.0,
        },
      ],
      orders: [
        {
          ticket: 9002,
          symbol: 'XAUUSD',
          orderType: 'buy_limit',
          volume: 0.5,
          price: 2620.0,
        },
      ],
    },
    ...overrides,
  };
}

function renderAutoTradePage(options: { role?: string; isLocked?: boolean } = {}) {
  return renderToStaticMarkup(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(
        Mt5ConnectionProvider,
        {
          isLoggedIn: false,
          ownerUid: 'uid_trader_1',
          isOnConnectionsPage: true,
        },
        React.createElement(AutoTradePage, {
          onBack: () => {},
          userMetadata: {
            uid: options.role === 'admin' ? 'uid_admin' : 'uid_trader_1',
            email: 'trader@greyalpha.test',
            role: options.role || 'user',
          } as any,
          isLocked: Boolean(options.isLocked),
        })
      )
    )
  );
}

test('AutoTradePage renders On-Demand MT5 Connections & Preview-Only Trade Ticket without Auto-Trade or live execution', () => {
  const html = renderAutoTradePage();

  // Required On-Demand MT5 sections and copy
  assert.match(html, /MT5 Connections/);
  assert.match(html, /Provider: MetaTrader 5/);
  assert.match(html, /DEMO ONLY/);
  assert.match(html, /Connection Overview/);
  assert.match(html, /Session Lease/);
  assert.match(html, /Connect MT5 Demo Account/);
  assert.match(html, /Connection Controls/);
  assert.match(html, /Trade Ticket Preview/);
  assert.match(html, /PREVIEW ONLY/);
  assert.match(html, /Risk \/ Reward/);
  assert.match(html, /Estimated Risk/);
  assert.match(html, /Preview Order Confirmation/);
  assert.match(html, /Account Overview \(Read-Only\)/);
  assert.match(html, /Connection Activity/);
  assert.match(html, /Broker Market Data \(Authoritative MT5 Source\)/);
  assert.match(html, /Broker market feed unavailable while disconnected/);
  assert.match(html, /FTMO-Demo/);
  assert.match(html, /MetaQuotes-Demo/);
  assert.match(html, /Order execution is disabled/);
  assert.match(html, /midnight:/); // Dark/Midnight/Light theme classes preserved

  // Zero legacy Auto-Trade bot / execution controls
  assert.doesNotMatch(html, /GreyOne/);
  assert.doesNotMatch(html, /Scalp Master AI/);
  assert.doesNotMatch(html, /Neural Bot/);
  assert.doesNotMatch(html, /Auto-Trade Engine/);
  assert.doesNotMatch(html, /Place Order/i);
  assert.doesNotMatch(html, /Close Position/i);
});

test('AutoTradePage enforces admin lock for regular users and allows admins through', () => {
  const lockedHtml = renderAutoTradePage({ role: 'user', isLocked: true });
  assert.match(lockedHtml, /MT5 Connections Temporarily Locked/);
  assert.doesNotMatch(lockedHtml, /Connect MT5 Demo Account/);

  const adminHtml = renderAutoTradePage({ role: 'admin', isLocked: true });
  assert.doesNotMatch(adminHtml, /MT5 Connections Temporarily Locked/);
  assert.match(adminHtml, /Connect MT5 Demo Account/);
});

test('App-wide Mt5ConnectionProvider preserves session across navigation and enforces zero startup dials & mobile listeners', async () => {
  const homeSrc = await fs.readFile(path.join(process.cwd(), 'components', 'HomePage.tsx'), 'utf-8');
  const mobileNavSrc = await fs.readFile(path.join(process.cwd(), 'components', 'MobileNavigation.tsx'), 'utf-8');
  const appSrc = await fs.readFile(path.join(process.cwd(), 'App.tsx'), 'utf-8');
  const ctxSrc = await fs.readFile(path.join(process.cwd(), 'components', 'contexts', 'Mt5ConnectionContext.tsx'), 'utf-8');
  const pageSrc = await fs.readFile(path.join(process.cwd(), 'components', 'AutoTradePage.tsx'), 'utf-8');

  assert.match(homeSrc, /label:\s*'MT5'/);
  assert.match(homeSrc, /onNavigateToAutoTrade/);
  assert.match(mobileNavSrc, /id:\s*'autotrade',\s*label:\s*'MT5 Connections'/);
  assert.match(appSrc, /<Mt5ConnectionProvider/);
  assert.match(appSrc, /case\s*'autotrade':[\s\S]*?<AutoTradePage/);
  assert.doesNotMatch(appSrc, /case\s*'mt5':/);

  // AutoTradePage must never auto-dial connectDemoAccount in any useEffect — read-only syncExistingSessions only
  assert.match(pageSrc, /void syncExistingSessions\(\)/);
  const effectChunks = pageSrc.split('useEffect(').slice(1).map((c) => c.split('\n  }, [')[0]);
  assert.ok(effectChunks.length >= 2);
  for (const chunk of effectChunks) {
    assert.doesNotMatch(chunk, /connectDemoAccount\(/);
  }
  const ctxEffectChunks = ctxSrc.split('useEffect(').slice(1).map((c) => c.split('\n  }, [')[0]);
  for (const chunk of ctxEffectChunks) {
    assert.doesNotMatch(chunk, /connectMt5DemoSession\(/);
  }

  // Mobile resilience listeners & app-wide active lease heartbeat
  assert.match(ctxSrc, /window\.addEventListener\('online'/);
  assert.match(ctxSrc, /window\.addEventListener\('offline'/);
  assert.match(ctxSrc, /document\.addEventListener\('visibilitychange'/);
  assert.match(ctxSrc, /sendMt5Heartbeat/);
});

test.after(async () => {
  await terminate(db).catch(() => {});
});

test('validateMt5ConnectInput enforces server, integer login, and password without assuming defaults', () => {
  const emptyRes = validateMt5ConnectInput({ server: '   ', login: '', password: '' });
  assert.equal(emptyRes.valid, false);
  assert.ok(emptyRes.errors.server);
  assert.ok(emptyRes.errors.login);
  assert.ok(emptyRes.errors.password);
  assert.equal(emptyRes.server, '');

  const badLoginRes = validateMt5ConnectInput({ server: 'FTMO-Demo', login: '12.34', password: 'secret' });
  assert.equal(badLoginRes.valid, false);
  assert.ok(badLoginRes.errors.login);

  const zeroLoginRes = validateMt5ConnectInput({ server: 'FTMO-Demo', login: 0, password: 'secret' });
  assert.equal(zeroLoginRes.valid, false);
  assert.ok(zeroLoginRes.errors.login);

  const unsafeServerRes = validateMt5ConnectInput({ server: 'FTMO-Demo;rm -rf', login: '15110022', password: 'secret' });
  assert.equal(unsafeServerRes.valid, false);
  assert.ok(unsafeServerRes.errors.server);

  const validRes = validateMt5ConnectInput({ server: ' FTMO-Demo ', login: '15110022', password: 'DemoPassword!9' });
  assert.equal(validRes.valid, true);
  assert.equal(validRes.server, 'FTMO-Demo');
  assert.equal(validRes.login, 15110022);
});

test('sanitizeMt5Message strips passwords, internal secrets, and bearer tokens', () => {
  const scrubbed = sanitizeMt5Message(
    'dial failed with DemoSecret#99 X-Internal-Secret: topsecret123 Bearer abc.def.ghi',
    'DemoSecret#99'
  );
  assert.doesNotMatch(scrubbed, /DemoSecret#99/);
  assert.doesNotMatch(scrubbed, /topsecret123/);
  assert.doesNotMatch(scrubbed, /abc\.def\.ghi/);
  assert.match(scrubbed, /\[REDACTED\]/);
});

test('mt5ConnectionService handles 200 lifecycle, 401 refresh vs broker error, 403/409/429/503', async () => {
  const sample = makeSampleSession();

  // 1. Successful connect with Bearer auth and password scrubbing
  let capturedBody: any = null;
  let capturedAuthHeader = '';
  const connected = await connectMt5DemoSession(
    { server: 'FTMO-Demo', login: '151123456', password: 'SuperSecretDemoPassword' },
    {
      getToken: async () => 'firebase_jwt_1',
      fetchFn: async (_url, init) => {
        capturedAuthHeader = String((init?.headers as Record<string, string>)?.Authorization || '');
        capturedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify(sample), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    }
  );
  assert.equal(capturedAuthHeader, 'Bearer firebase_jwt_1');
  assert.equal(capturedBody.server, 'FTMO-Demo');
  assert.equal(capturedBody.login, 151123456);
  assert.equal(connected.sessionId, 'sess_ftmo_demo_01');
  assert.equal(connected.account?.freeMarginAvailable, false);
  assert.equal(connected.account?.marginLevelAvailable, false);
  assert.equal(connected.account?.marginLevel, null);
  assert.equal(connected.account?.floatingProfit, connected.account?.profit);

  // 2. Expired Firebase 401 retries ONCE with forceRefresh=true and succeeds
  let tokenCalls: boolean[] = [];
  let fetchAttempts = 0;
  const listRes = await listMt5Sessions({
    getToken: async (force = false) => {
      tokenCalls.push(force);
      return force ? 'fresh_jwt_2' : 'stale_jwt_1';
    },
    fetchFn: async () => {
      fetchAttempts++;
      if (fetchAttempts === 1) {
        return new Response(JSON.stringify({ error: 'Invalid or expired authentication token' }), { status: 401 });
      }
      return new Response(
        JSON.stringify({ ownerUid: 'uid_trader_1', count: 1, tradingEnabled: false, sessions: [sample] }),
        { status: 200 }
      );
    },
  });
  assert.deepEqual(tokenCalls, [false, true]);
  assert.equal(listRes.count, 1);

  // 3. Broker credential rejection 401 MUST NOT trigger false Firebase token refresh retry
  let brokerRefreshAttempted = false;
  await assert.rejects(
    () =>
      connectMt5DemoSession(
        { server: 'FTMO-Demo', login: 151123456, password: 'WrongPassword123' },
        {
          getToken: async (force = false) => {
            if (force) brokerRefreshAttempted = true;
            return 'valid_jwt';
          },
          fetchFn: async () =>
            new Response(
              JSON.stringify({ error: 'mt5-session: broker rejected MT5 demo credentials (WrongPassword123)' }),
              { status: 401 }
            ),
        }
      ),
    (err: Mt5ApiError) => {
      assert.equal(err.code, 'BROKER_AUTH_FAILED');
      assert.equal(err.status, 401);
      assert.doesNotMatch(err.message, /WrongPassword123/);
      return true;
    }
  );
  assert.equal(brokerRefreshAttempted, false);

  // 4. Error taxonomy checks: untrusted broker, live blocked, duplicate, reauth required, waking, rate limit, offline
  assert.equal(classifyMt5HttpError(403, { error: 'mt5-tls: server "FTMO-Server3" is not approved in VerifiedBrokerTLSRegistry' }).code, 'UNTRUSTED_SERVER');
  assert.equal(classifyMt5HttpError(403, { error: 'mt5-demo: live MT5 accounts are prohibited' }).code, 'LIVE_PROHIBITED');
  assert.equal(classifyMt5HttpError(403, { error: 'mt5-session: caller does not own this session' }).code, 'FORBIDDEN');
  assert.equal(classifyMt5HttpError(409, { error: 'duplicate', session: sample }).code, 'DUPLICATE_SESSION');
  assert.equal(classifyMt5HttpError(409, { error: 'reauth', code: 'REAUTH_REQUIRED' }).code, 'REAUTH_REQUIRED');
  assert.equal(classifyMt5HttpError(429, { error: 'too many', retryAfterSec: 12 }).code, 'RATE_LIMITED');
  assert.equal(classifyMt5HttpError(503, { error: 'sleeping', code: 'CONNECTOR_WAKING' }).code, 'CONNECTOR_WAKING');
  assert.equal(classifyMt5HttpError(503, { error: 'MT5 connector unavailable' }).code, 'CONNECTOR_UNAVAILABLE');

  // 5. Status / Reconnect / Disconnect / Latency helpers
  const statusRes = await getMt5SessionStatus('sess_ftmo_demo_01', {
    getToken: async () => 'jwt',
    fetchFn: async () => new Response(JSON.stringify(sample), { status: 200 }),
  });
  assert.equal(statusRes.status, 'connected');

  const reconnRes = await reconnectMt5Session('sess_ftmo_demo_01', {
    getToken: async () => 'jwt',
    fetchFn: async () => new Response(JSON.stringify({ ...sample, reconnectCount: 1 }), { status: 200 }),
  });
  assert.equal(reconnRes.reconnectCount, 1);

  const disconnRes = await disconnectMt5Session('sess_ftmo_demo_01', {
    getToken: async () => 'jwt',
    fetchFn: async () => new Response(JSON.stringify({ ...sample, status: 'disconnected' }), { status: 200 }),
  });
  assert.equal(disconnRes.status, 'disconnected');

  const latRes = await measureMt5ServerLatency('FTMO-Demo', {
    getToken: async () => 'jwt',
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          server: 'FTMO-Demo',
          measurementType: 'TCP_HANDSHAKE',
          warning: 'TCP only',
          timestamp: Date.now(),
          overallStatus: 'optimal',
          partial: false,
          fastestAddress: '185.212.82.24:443',
          minLatencyMs: 130.2,
          avgLatencyMs: 135.1,
          maxLatencyMs: 141.0,
          totalEndpoints: 5,
          testedCount: 5,
          reachableCount: 5,
        }),
        { status: 200 }
      ),
  });
  assert.equal(latRes.reachableCount, 5);

  // 6. Heartbeat & Railway cold-start wake helpers
  let hbBody: any = null;
  const hbRes = await sendMt5Heartbeat(
    { sessionId: 'sess_ftmo_demo_01', clientState: 'resume' },
    {
      getToken: async () => 'jwt',
      fetchFn: async (_url, init) => {
        hbBody = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            ownerUid: 'uid_trader_1',
            activeCount: 1,
            refreshedCount: 1,
            leaseTtlSeconds: 600,
            gracePeriodSeconds: 120,
            serverTime: '2026-12-20T12:06:00Z',
            tradingEnabled: false,
            sessions: [sample],
          }),
          { status: 200 }
        );
      },
    }
  );
  assert.equal(hbBody.sessionId, 'sess_ftmo_demo_01');
  assert.equal(hbBody.clientState, 'resume');
  assert.equal(hbRes.refreshedCount, 1);

  let wakeCalls = 0;
  const woke = await wakeConnectorAndWait(
    { maxAttempts: 3, retryDelayMs: 5 },
    {
      getToken: async () => 'jwt',
      fetchFn: async () => {
        wakeCalls++;
        if (wakeCalls === 1) {
          return new Response(JSON.stringify({ connector: 'waking', mode: 'external', retryable: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ connector: 'online', mode: 'external' }), { status: 200 });
      },
    }
  );
  assert.equal(wakeCalls, 2);
  assert.equal(woke.connector, 'online');

  await assert.rejects(
    () =>
      wakeConnectorAndWait(
        { maxAttempts: 2, retryDelayMs: 5 },
        {
          getToken: async () => 'jwt',
          fetchFn: async () => new Response(JSON.stringify({ connector: 'waking', mode: 'external' }), { status: 200 }),
        }
      ),
    (err: Mt5ApiError) => err.code === 'CONNECTOR_WAKING'
  );
});

test('calculateTradePreview computes preview-only risk, reward, R:R, and rejects invalid SL/TP direction', () => {
  const fxBuy = calculateTradePreview(
    {
      symbol: 'EURUSD',
      side: 'buy',
      volume: '0.10',
      entryPrice: '1.0850',
      stopLoss: '1.0820',
      takeProfit: '1.0910',
    },
    10_000
  );
  assert.equal(fxBuy.valid, true);
  assert.ok(Math.abs((fxBuy.riskRewardRatio ?? 0) - 2.0) < 1e-6);
  assert.ok(Math.abs((fxBuy.estimatedRisk ?? 0) - 30) < 1e-4);
  assert.ok(Math.abs((fxBuy.estimatedReward ?? 0) - 60) < 1e-4);
  assert.ok(Math.abs((fxBuy.riskPercentOfEquity ?? 0) - 0.3) < 1e-4);

  const goldSell = calculateTradePreview(
    {
      symbol: 'XAUUSD',
      side: 'sell',
      volume: 0.5,
      entryPrice: 2650,
      stopLoss: 2660,
      takeProfit: 2630,
    },
    50_000
  );
  assert.equal(goldSell.valid, true);
  assert.ok(Math.abs((goldSell.estimatedRisk ?? 0) - 500) < 1e-4);
  assert.ok(Math.abs((goldSell.riskRewardRatio ?? 0) - 2.0) < 1e-6);
  assert.ok(Math.abs((goldSell.riskPercentOfEquity ?? 0) - 1.0) < 1e-4);

  const badDirection = calculateTradePreview({
    symbol: 'EURUSD',
    side: 'buy',
    volume: 0.1,
    entryPrice: 1.085,
    stopLoss: 1.09,
    takeProfit: 1.095,
  });
  assert.equal(badDirection.valid, false);
  assert.ok(badDirection.errors.length >= 1);
  assert.equal(badDirection.estimatedRisk, null);
});

test('Express mt5Bridge end-to-end integration enforces auth, secret forwarding, isolation, rate limit, and password scrubbing', async () => {
  const secret = 'test_internal_secret_at_least_24_chars_long';
  const prevUrl = process.env.MT5_CONNECTOR_URL;
  const prevSecret = process.env.MT5_CONNECTOR_SECRET;

  const seenInternalHeaders: Array<string | undefined> = [];
  const seenOwnerHeaders: Array<string | undefined> = [];

  // Mock Go connector HTTP service on loopback
  const mockGoServer = http.createServer((req, res) => {
    seenInternalHeaders.push(req.headers['x-internal-secret'] as string | undefined);
    seenOwnerHeaders.push(req.headers['x-owner-uid'] as string | undefined);

    if (req.headers['x-internal-secret'] !== secret) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      const parsed = rawBody ? JSON.parse(rawBody) : {};

      if (req.method === 'POST' && req.url === '/api/mt5/sessions/connect') {
        if (parsed.server === 'FTMO-Server3') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mt5-tls: server "FTMO-Server3" is not approved in VerifiedBrokerTLSRegistry' }));
          return;
        }
        if (parsed.password === 'BadPassReflectTest') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mt5-session: broker rejected MT5 demo credentials BadPassReflectTest' }));
          return;
        }
        if (parsed.login === 999999) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mt5-session: duplicate session', session: makeSampleSession() }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(makeSampleSession({ ownerUid: parsed.ownerUid, server: parsed.server })));
        return;
      }

      if (req.method === 'GET' && req.url === '/api/mt5/sessions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ownerUid: req.headers['x-owner-uid'], count: 1, tradingEnabled: false, sessions: [makeSampleSession()] }));
        return;
      }

      if (req.method === 'GET' && req.url === '/api/mt5/sessions/sess_other_user/status') {
        if (req.headers['x-owner-uid'] !== 'uid_owner_b') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mt5-session: caller does not own this session' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(makeSampleSession({ sessionId: 'sess_other_user', ownerUid: 'uid_owner_b' })));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/mt5/sessions/sess_ftmo_demo_01/reconnect') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(makeSampleSession({ reconnectCount: 2 })));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/mt5/sessions/sess_ftmo_demo_01/disconnect') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(makeSampleSession({ status: 'disconnected' })));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/mt5/sessions/heartbeat') {
        if (parsed.sessionId === 'sess_other_user' && req.headers['x-owner-uid'] !== 'uid_owner_b') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'mt5-session: caller does not own this session' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ownerUid: req.headers['x-owner-uid'],
            activeCount: 1,
            refreshedCount: 1,
            leaseTtlSeconds: 600,
            gracePeriodSeconds: 120,
            serverTime: '2026-12-20T12:06:00Z',
            tradingEnabled: false,
            sessions: [makeSampleSession({ ownerUid: String(req.headers['x-owner-uid']) })],
          })
        );
        return;
      }

      if (req.method === 'GET' && req.url === '/health') {
        if (process.env.MOCK_GO_SLEEPING === '1') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'sleeping' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'operational', tradingEnabled: false, activeSessions: 1 }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/api/mt5/sessions/sess_ftmo_demo_01/symbols/EURUSD/spec')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          source: 'mt5_broker',
          server: 'FTMO-Demo',
          sessionId: 'sess_ftmo_demo_01',
          symbol: 'EURUSD',
          specLoaded: true,
          tradingSessionsAvailable: false,
          tradingSessionsNote: 'Unavailable',
          spec: { name: 'EURUSD', digits: 5, point: 0.00001, contractSize: 100000, tickSize: 0.00001, tickValue: 1, spread: 0, swapLong: 0, swapShort: 0 },
          fetchedAt: '2026-12-20T12:06:00Z',
        }));
        return;
      }

      if (req.method === 'GET' && req.url === '/api/mt5/sessions/sess_ftmo_demo_01/symbols') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ source: 'mt5_broker', server: 'FTMO-Demo', sessionId: 'sess_ftmo_demo_01', symbolsLoaded: true, count: 1, symbols: [{ name: 'EURUSD', digits: 5 }], fetchedAt: '2026-12-20T12:06:00Z' }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/api/mt5/sessions/sess_ftmo_demo_01/quotes')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ source: 'mt5_broker', server: 'FTMO-Demo', sessionId: 'sess_ftmo_demo_01', quotes: [{ symbol: 'EURUSD', bid: 1.0842, ask: 1.0843, spreadPrice: 0.0001, spreadPoints: 1.0, digits: 5, time: '2026-12-20T12:06:00Z' }], unavailableSymbols: [], fetchedAt: '2026-12-20T12:06:00Z' }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/api/mt5/sessions/sess_ftmo_demo_01/ticks')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ source: 'mt5_broker', server: 'FTMO-Demo', sessionId: 'sess_ftmo_demo_01', symbol: 'EURUSD', ticks: [], fetchedAt: '2026-12-20T12:06:00Z' }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/api/mt5/sessions/sess_ftmo_demo_01/candles')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ source: 'mt5_broker', server: 'FTMO-Demo', sessionId: 'sess_ftmo_demo_01', symbol: 'EURUSD', timeframe: 'M15', count: 0, candles: [], fetchedAt: '2026-12-20T12:06:00Z' }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });

  await new Promise<void>((resolve) => mockGoServer.listen(0, '127.0.0.1', resolve));
  const goAddr = mockGoServer.address() as any;
  process.env.MT5_CONNECTOR_URL = `http://127.0.0.1:${goAddr.port}`;
  process.env.MT5_CONNECTOR_SECRET = secret;

  const app = express();
  app.use(express.json());
  const mockVerifyAuth = (req: any, res: any, next: any) => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer valid_uid_a') {
      req.authUser = { uid: 'uid_owner_a' };
      return next();
    }
    if (auth === 'Bearer valid_uid_b') {
      req.authUser = { uid: 'uid_owner_b' };
      return next();
    }
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  };
  const tightRateLimit = createMT5RateLimiter(25, 60_000);

  app.get('/api/mt5/health', mockVerifyAuth, mt5HealthHandler);
  app.post('/api/mt5/sessions/connect', mockVerifyAuth, tightRateLimit, mt5SessionConnectHandler);
  app.get('/api/mt5/sessions', mockVerifyAuth, tightRateLimit, mt5SessionsListHandler);
  app.post('/api/mt5/sessions/heartbeat', mockVerifyAuth, tightRateLimit, mt5SessionHeartbeatHandler);
  app.get('/api/mt5/sessions/:sessionId/status', mockVerifyAuth, tightRateLimit, mt5SessionStatusHandler);
  app.get('/api/mt5/sessions/:sessionId/symbols', mockVerifyAuth, tightRateLimit, mt5SessionSymbolsHandler);
  app.get('/api/mt5/sessions/:sessionId/symbols/:symbol/spec', mockVerifyAuth, tightRateLimit, mt5SessionSymbolSpecHandler);
  app.get('/api/mt5/sessions/:sessionId/quotes', mockVerifyAuth, tightRateLimit, mt5SessionQuotesHandler);
  app.get('/api/mt5/sessions/:sessionId/ticks', mockVerifyAuth, tightRateLimit, mt5SessionTicksHandler);
  app.get('/api/mt5/sessions/:sessionId/candles', mockVerifyAuth, tightRateLimit, mt5SessionCandlesHandler);
  app.post('/api/mt5/sessions/:sessionId/disconnect', mockVerifyAuth, tightRateLimit, mt5SessionDisconnectHandler);
  app.post('/api/mt5/sessions/:sessionId/reconnect', mockVerifyAuth, tightRateLimit, mt5SessionReconnectHandler);

  const expressServer = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => expressServer.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${(expressServer.address() as any).port}`;

  try {
    // 1. Unauthenticated request rejected with 401
    const unauthRes = await fetch(`${baseUrl}/api/mt5/sessions`);
    assert.equal(unauthRes.status, 401);

    // 2. Successful FTMO-Demo connect forwards X-Internal-Secret & X-Owner-UID
    const okRes = await fetch(`${baseUrl}/api/mt5/sessions/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ server: 'FTMO-Demo', login: 151123456, password: 'DemoPassword!9' }),
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.server, 'FTMO-Demo');
    assert.equal(okJson.tradingEnabled, false);
    assert.equal(seenInternalHeaders.at(-1), secret);
    assert.equal(seenOwnerHeaders.at(-1), 'uid_owner_a');

    // 3. Unverified FTMO-Server3 rejected 403
    const untrustedRes = await fetch(`${baseUrl}/api/mt5/sessions/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ server: 'FTMO-Server3', login: 151123456, password: 'DemoPassword!9' }),
    });
    assert.equal(untrustedRes.status, 403);

    // 4. Password reflection defense-in-depth scrubs password if upstream ever echoed it
    const badPassRes = await fetch(`${baseUrl}/api/mt5/sessions/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ server: 'FTMO-Demo', login: 151123456, password: 'BadPassReflectTest' }),
    });
    assert.equal(badPassRes.status, 401);
    const badPassJson = await badPassRes.json();
    assert.doesNotMatch(JSON.stringify(badPassJson), /BadPassReflectTest/);
    assert.match(badPassJson.error, /\[REDACTED\]/);

    // 5. Duplicate session returns 409
    const dupRes = await fetch(`${baseUrl}/api/mt5/sessions/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ server: 'FTMO-Demo', login: 999999, password: 'DemoPassword!9' }),
    });
    assert.equal(dupRes.status, 409);

    // 6. Cross-user isolation returns 403 for uid_owner_a, 200 for uid_owner_b
    const crossDenied = await fetch(`${baseUrl}/api/mt5/sessions/sess_other_user/status`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(crossDenied.status, 403);

    const ownerAllowed = await fetch(`${baseUrl}/api/mt5/sessions/sess_other_user/status`, {
      headers: { Authorization: 'Bearer valid_uid_b' },
    });
    assert.equal(ownerAllowed.status, 200);
    assert.equal(ownerAllowed.headers.get('cache-control'), 'no-store');

    // 7. Reconnect & disconnect flow
    const reconnRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/reconnect`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(reconnRes.status, 200);
    assert.equal((await reconnRes.json()).reconnectCount, 2);

    const discRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/disconnect`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(discRes.status, 200);
    assert.equal((await discRes.json()).status, 'disconnected');

    // 8. Owner-scoped heartbeat (valid 200, cross-user 403, invalid sessionId 400)
    const hbOkRes = await fetch(`${baseUrl}/api/mt5/sessions/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ clientState: 'foreground' }),
    });
    assert.equal(hbOkRes.status, 200);
    assert.equal((await hbOkRes.json()).refreshedCount, 1);

    const hbCrossRes = await fetch(`${baseUrl}/api/mt5/sessions/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ sessionId: 'sess_other_user', clientState: 'resume' }),
    });
    assert.equal(hbCrossRes.status, 403);

    const hbBadIdRes = await fetch(`${baseUrl}/api/mt5/sessions/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ sessionId: 'bad!' }),
    });
    assert.equal(hbBadIdRes.status, 400);

    // 9. Health reports external sleeping upstream cleanly as connector='waking'
    process.env.MOCK_GO_SLEEPING = '1';
    const wakeHealthRes = await fetch(`${baseUrl}/api/mt5/health`, {
      headers: { Authorization: 'Bearer valid_uid_b' },
    });
    delete process.env.MOCK_GO_SLEEPING;
    assert.equal(wakeHealthRes.status, 200);
    const wakeHealthJson = await wakeHealthRes.json();
    assert.equal(wakeHealthJson.connector, 'waking');
    assert.equal(wakeHealthJson.retryable, true);

    // 9b. Broker-sourced market-data routes forward auth/owner and validate query params
    const unauthQuotes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/quotes?symbols=EURUSD`);
    assert.equal(unauthQuotes.status, 401);

    const badTfRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/candles?symbol=EURUSD&timeframe=M2`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(badTfRes.status, 400);

    const badSymRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/quotes?symbols=BAD$SYM`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(badSymRes.status, 400);

    const symsRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/symbols`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(symsRes.status, 200);
    assert.equal((await symsRes.json()).source, 'mt5_broker');

    const quotesRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/quotes?symbols=EURUSD`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(quotesRes.status, 200);
    assert.equal((await quotesRes.json()).quotes[0].bid, 1.0842);

    const specRes = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/symbols/EURUSD/spec`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(specRes.status, 200);
    assert.equal((await specRes.json()).tradingSessionsAvailable, false);

    // 10. Exhaust per-user rate limit -> 429 RATE_LIMITED
    let got429 = false;
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${baseUrl}/api/mt5/sessions`, {
        headers: { Authorization: 'Bearer valid_uid_a' },
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);

    // 11. Missing internal secret returns 503 fail-closed
    delete process.env.MT5_CONNECTOR_SECRET;
    const failClosedRes = await fetch(`${baseUrl}/api/mt5/sessions`, {
      headers: { Authorization: 'Bearer valid_uid_b' },
    });
    assert.equal(failClosedRes.status, 503);

    // 12. Closed upstream connector classifies heartbeat as 503 CONNECTOR_WAKING
    process.env.MT5_CONNECTOR_SECRET = secret;
    await new Promise<void>((resolve) => mockGoServer.close(() => resolve()));
    const offlineHbRes = await fetch(`${baseUrl}/api/mt5/sessions/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_b' },
      body: JSON.stringify({ clientState: 'foreground' }),
    });
    assert.equal(offlineHbRes.status, 503);
    assert.equal((await offlineHbRes.json()).code, 'CONNECTOR_WAKING');
  } finally {
    delete process.env.MOCK_GO_SLEEPING;
    if (prevUrl === undefined) delete process.env.MT5_CONNECTOR_URL;
    else process.env.MT5_CONNECTOR_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.MT5_CONNECTOR_SECRET;
    else process.env.MT5_CONNECTOR_SECRET = prevSecret;

    await new Promise<void>((resolve) => expressServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockGoServer.close(() => resolve()));
  }
});

test('parseConnectorBaseUrl enforces strict HTTPS origins and safely normalizes bare public hostnames', () => {
  // Valid https origin & trailing slash canonicalization
  assert.deepEqual(
    parseConnectorBaseUrl('https://greyalpha-mt5.up.railway.app/', { isProduction: true }),
    { url: 'https://greyalpha-mt5.up.railway.app', isExternal: true, normalizedFromBareHost: false }
  );

  // Bare public Railway hostname upgrades strictly to https://
  assert.deepEqual(
    parseConnectorBaseUrl('greyalpha-mt5.up.railway.app', { isProduction: true, isVercel: true }),
    { url: 'https://greyalpha-mt5.up.railway.app', isExternal: true, normalizedFromBareHost: true }
  );

  // Insecure http:// rejected on Vercel and production non-loopback
  assert.equal(parseConnectorBaseUrl('http://greyalpha-mt5.up.railway.app', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('http://greyalpha-mt5.up.railway.app', { isVercel: true }).url, null);

  // Unsafe components rejected fail-closed
  assert.equal(parseConnectorBaseUrl('https://user:pass@greyalpha-mt5.up.railway.app', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('https://greyalpha-mt5.up.railway.app/api/mt5', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('https://greyalpha-mt5.up.railway.app?foo=bar', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('https://greyalpha-mt5.up.railway.app#frag', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('ftp://greyalpha-mt5.up.railway.app', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('not a valid url', { isProduction: true }).url, null);
  assert.equal(parseConnectorBaseUrl('127.0.0.1', { isProduction: true }).url, null);

  // Empty fails closed on Vercel, uses local loopback in non-Vercel dev
  assert.equal(parseConnectorBaseUrl('', { isVercel: true }).url, null);
  assert.equal(parseConnectorBaseUrl('', { isVercel: false }).isExternal, false);
});

test('Express /api/trading/* bridge routes enforce safe defaults, auth, idempotencyKey, ticket validation, and 504 ambiguous handling without retries', async () => {
  const secret = 'test_internal_secret_at_least_24_chars_long';
  const prevUrl = process.env.MT5_CONNECTOR_URL;
  const prevSecret = process.env.MT5_CONNECTOR_SECRET;
  const prevTrading = process.env.MT5_TRADING_ENABLED;
  const prevDemoExec = process.env.DEMO_EXECUTION_ENABLED;
  const prevKill = process.env.TRADING_KILL_SWITCH;

  let orderPostCalls = 0;
  let simulateHang = false;
  let capturedHeaders: Record<string, string | undefined> = {};
  let capturedBody: any = null;

  const mockGoServer = http.createServer((req, res) => {
    capturedHeaders = {
      secret: req.headers['x-internal-secret'] as string | undefined,
      owner: req.headers['x-owner-uid'] as string | undefined,
      idempotency: req.headers['idempotency-key'] as string | undefined,
    };

    if (req.headers['x-internal-secret'] !== secret) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      capturedBody = raw ? JSON.parse(raw) : null;

      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'operational', tradingEnabled: false, activeSessions: 1 }));
        return;
      }

      if (req.method === 'GET' && req.url === '/api/trading/sessions/sess_ftmo_demo_01/execution/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          tradingEnabled: false,
          demoExecutionEnabled: false,
          killSwitchActive: true,
          brokerAllowed: true,
        }));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/trading/sessions/sess_ftmo_demo_01/orders') {
        orderPostCalls++;
        if (simulateHang) {
          // Drop socket intentionally without responding to trigger Express fetch catch -> 504
          res.socket?.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          idempotencyKey: capturedBody?.idempotencyKey,
          status: 'accepted',
          orderId: '991001',
        }));
        return;
      }

      if (req.method === 'PATCH' && req.url === '/api/trading/sessions/sess_ftmo_demo_01/positions/9001') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'modified', positionId: '9001' }));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/trading/sessions/sess_ftmo_demo_01/positions/9001/close') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'filled', positionId: '9001' }));
        return;
      }

      if (req.method === 'DELETE' && req.url === '/api/trading/sessions/sess_ftmo_demo_01/orders/9002/cancel') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'cancelled', orderId: '9002' }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/api/trading/sessions/sess_ftmo_demo_01/history')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ brokerId: 'ftmo', trades: [] }));
        return;
      }

      if (req.method === 'POST' && req.url?.startsWith('/api/trading/sessions/sess_ftmo_demo_01/reconcile')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ resolvedKeys: [], unresolvedKeys: [] }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });

  await new Promise<void>((resolve) => mockGoServer.listen(0, '127.0.0.1', resolve));
  const goAddr = mockGoServer.address() as any;
  process.env.MT5_CONNECTOR_URL = `http://127.0.0.1:${goAddr.port}`;
  process.env.MT5_CONNECTOR_SECRET = secret;
  delete process.env.MT5_TRADING_ENABLED;
  delete process.env.DEMO_EXECUTION_ENABLED;
  delete process.env.TRADING_KILL_SWITCH;

  const app = express();
  app.use(express.json());
  const mockVerifyAuth = (req: any, res: any, next: any) => {
    if (req.headers.authorization === 'Bearer valid_uid_a') {
      req.authUser = { uid: 'uid_owner_a' };
      return next();
    }
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  };
  const tightRateLimit = createMT5RateLimiter(30, 60_000);

  app.get('/api/mt5/health', mockVerifyAuth, mt5HealthHandler);
  app.get('/api/trading/sessions/:sessionId/execution/status', mockVerifyAuth, tightRateLimit, tradingExecutionStatusHandler);
  app.post('/api/trading/sessions/:sessionId/preflight', mockVerifyAuth, tightRateLimit, tradingPreflightHandler);
  app.post('/api/trading/sessions/:sessionId/orders', mockVerifyAuth, tightRateLimit, tradingSubmitOrderHandler);
  app.get('/api/trading/sessions/:sessionId/orders', mockVerifyAuth, tightRateLimit, tradingListPendingOrdersHandler);
  app.patch('/api/trading/sessions/:sessionId/orders/:ticket', mockVerifyAuth, tightRateLimit, tradingModifyPendingOrderHandler);
  app.delete('/api/trading/sessions/:sessionId/orders/:ticket/cancel', mockVerifyAuth, tightRateLimit, tradingCancelPendingOrderHandler);
  app.get('/api/trading/sessions/:sessionId/positions', mockVerifyAuth, tightRateLimit, tradingListPositionsHandler);
  app.patch('/api/trading/sessions/:sessionId/positions/:ticket', mockVerifyAuth, tightRateLimit, tradingModifyPositionHandler);
  app.post('/api/trading/sessions/:sessionId/positions/:ticket/close', mockVerifyAuth, tightRateLimit, tradingClosePositionHandler);
  app.get('/api/trading/sessions/:sessionId/history', mockVerifyAuth, tightRateLimit, tradingHistoryHandler);
  app.post('/api/trading/sessions/:sessionId/reconcile', mockVerifyAuth, tightRateLimit, tradingReconcileHandler);

  const expressServer = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => expressServer.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${(expressServer.address() as any).port}`;

  try {
    // 1. Health fails closed when flags are unset or only MT5_TRADING_ENABLED=true
    const hDefault = await fetch(`${baseUrl}/api/mt5/health`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(hDefault.status, 200);
    assert.equal((await hDefault.json()).tradingEnabled, false);

    process.env.MT5_TRADING_ENABLED = 'true';
    const hPartial = await fetch(`${baseUrl}/api/mt5/health`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal((await hPartial.json()).tradingEnabled, false);

    // 2. Unauthenticated trading request -> 401
    const unauth = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/execution/status`);
    assert.equal(unauth.status, 401);

    // 3. Invalid sessionId / missing idempotencyKey / invalid ticket -> 400
    const badSess = await fetch(`${baseUrl}/api/trading/sessions/bad!/execution/status`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(badSess.status, 400);

    const noIdem = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 }),
    });
    assert.equal(noIdem.status, 400);
    assert.equal((await noIdem.json()).code, 'INVALID_IDEMPOTENCY_KEY');

    const badTicket = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/positions/not_a_number`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ idempotencyKey: 'mod-1', sl: 1.08 }),
    });
    assert.equal(badTicket.status, 400);

    // 4. Valid order forwards X-Owner-UID, X-Internal-Secret, Idempotency-Key, and sets Cache-Control: no-store
    const okOrder = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ idempotencyKey: 'idem-order-1', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 }),
    });
    assert.equal(okOrder.status, 200);
    assert.equal(okOrder.headers.get('cache-control'), 'no-store');
    assert.equal(capturedHeaders.secret, secret);
    assert.equal(capturedHeaders.owner, 'uid_owner_a');
    assert.equal(capturedHeaders.idempotency, 'idem-order-1');
    assert.equal(orderPostCalls, 1);

    // 5. Modify, Close, Cancel via header Idempotency-Key, History, and Reconcile
    const modPos = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/positions/9001`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a', 'Idempotency-Key': 'idem-mod-1' },
      body: JSON.stringify({ sl: 1.081 }),
    });
    assert.equal(modPos.status, 200);

    const closePos = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/positions/9001/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ idempotencyKey: 'idem-close-1', volume: 0.05 }),
    });
    assert.equal(closePos.status, 200);

    const cancelOrd = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/orders/9002/cancel`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer valid_uid_a', 'Idempotency-Key': 'idem-cancel-1' },
    });
    assert.equal(cancelOrd.status, 200);

    const hist = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/history?from=2026-12-01T00:00:00Z`, {
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(hist.status, 200);

    const rec = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/reconcile`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid_uid_a' },
    });
    assert.equal(rec.status, 200);

    // 6. Mid-flight disconnect on POST /orders MUST return 504 AMBIGUOUS_OUTCOME_RECONCILE and NEVER retry
    simulateHang = true;
    const beforeCalls = orderPostCalls;
    const hangRes = await fetch(`${baseUrl}/api/trading/sessions/sess_ftmo_demo_01/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_uid_a' },
      body: JSON.stringify({ idempotencyKey: 'idem-ambiguous-1', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 }),
    });
    assert.equal(hangRes.status, 504);
    assert.equal(hangRes.headers.get('cache-control'), 'no-store');
    assert.equal((await hangRes.json()).code, 'AMBIGUOUS_OUTCOME_RECONCILE');
    assert.equal(orderPostCalls, beforeCalls + 1);
  } finally {
    if (prevUrl === undefined) delete process.env.MT5_CONNECTOR_URL;
    else process.env.MT5_CONNECTOR_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.MT5_CONNECTOR_SECRET;
    else process.env.MT5_CONNECTOR_SECRET = prevSecret;
    if (prevTrading === undefined) delete process.env.MT5_TRADING_ENABLED;
    else process.env.MT5_TRADING_ENABLED = prevTrading;
    if (prevDemoExec === undefined) delete process.env.DEMO_EXECUTION_ENABLED;
    else process.env.DEMO_EXECUTION_ENABLED = prevDemoExec;
    if (prevKill === undefined) delete process.env.TRADING_KILL_SWITCH;
    else process.env.TRADING_KILL_SWITCH = prevKill;

    await new Promise<void>((resolve) => expressServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockGoServer.close(() => resolve()));
  }
});

test('Account Intelligence: Express bridge, frontend client service, context, and UI schema contract', async () => {
  const secret = 'intel-connector-secret-789';
  const prevUrl = process.env.MT5_CONNECTOR_URL;
  const prevSecret = process.env.MT5_CONNECTOR_SECRET;

  let capturedHeaders: Record<string, string | undefined> = {};
  let capturedSessionId = '';
  const ts = '2026-12-20T12:05:00Z';

  const realGoIntelligencePayload = {
    brokerId: 'ftmo-demo',
    server: 'FTMO-Demo',
    accountId: '151123456',
    accountMasked: '****3456',
    environment: 'demo',
    brokerProfile: 'ftmo-demo',
    schemaProfile: 'mt5_cmd3_ftmo_audit_pending',
    snapshotTimestamp: ts,
    fromCache: false,
    balance: {
      value: 100000,
      status: 'VERIFIED',
      availability: true,
      source: 'mt5_wire_cmd3_field3',
      currency: 'USD',
      lastUpdatedAt: ts,
      isZero: false,
      note: 'Verified from MT5 wire command-3 field 3 (f64)',
    },
    equity: {
      value: null,
      status: 'UNAVAILABLE',
      availability: false,
      source: 'mt5_wire_cmd3_field4',
      currency: 'USD',
      lastUpdatedAt: ts,
      isZero: false,
      note: 'Equity is not transmitted by FTMO Demo in command 3 (wire field 4 is 0.0). Silent synthesis is disabled.',
    },
    credit: {
      value: null,
      status: 'UNVERIFIED',
      availability: false,
      source: 'unverified_mt5_wire_field14_u32',
      currency: 'USD',
      lastUpdatedAt: ts,
      isZero: false,
      note: 'Raw wire field 14 (uint32) semantics unverified on FTMO Demo. Withheld from authoritative financial metrics.',
    },
    floatingPL: {
      value: 0,
      status: 'VERIFIED',
      availability: true,
      source: 'mt5_positions_summary',
      currency: 'USD',
      lastUpdatedAt: ts,
      isZero: true,
      note: 'Verified zero floating P/L from 0 open positions',
    },
    usedMargin: {
      value: 0,
      status: 'VERIFIED',
      availability: true,
      source: 'mt5_positions_summary',
      currency: 'USD',
      lastUpdatedAt: ts,
      isZero: true,
      note: 'Verified zero used margin from 0 open positions',
    },
    freeMargin: {
      value: null,
      status: 'UNAVAILABLE',
      availability: false,
      source: 'not_provided_by_protocol',
      currency: 'USD',
      lastUpdatedAt: ts,
      isZero: false,
      note: 'Free Margin unavailable — Equity is unavailable and protocol does not transmit Free Margin.',
    },
    marginLevel: {
      value: null,
      status: 'UNAVAILABLE',
      availability: false,
      source: 'not_provided_by_protocol',
      lastUpdatedAt: ts,
      isZero: false,
      note: 'Margin Level unavailable — Equity is unavailable.',
    },
    currency: 'USD',
    leverage: 100,
    openPositionsCount: 0,
    positionsLoaded: true,
    positionsTimestamp: ts,
    pendingOrdersCount: 0,
    ordersLoaded: true,
    ordersTimestamp: ts,
    reconciliation: {
      reconciled: false,
      snapshotFreshnessSec: 0.2,
      isStale: false,
      inconsistentSnapshot: true,
      discrepancyNotes: ['Broker raw profit (100) contradicts 0 open positions'],
      issues: [
        {
          code: 'DISCREPANCY_CMD3_PROFIT_WITH_ZERO_POSITIONS',
          severity: 'WARNING',
          message: 'Broker cmd-3 field 16 reported 100 profit despite 0 open positions. Field 16 rejected as floating P/L.',
          detectedAt: ts,
        },
      ],
      positionsChecked: 0,
      ordersChecked: 0,
      reconciledAt: ts,
    },
  };

  const mockGoServer = http.createServer((req, res) => {
    capturedHeaders = {
      secret: req.headers['x-internal-secret'] as string | undefined,
      owner: req.headers['x-owner-uid'] as string | undefined,
    };
    const parts = (req.url || '').split('/');
    // /api/mt5/sessions/:sessionId/intelligence
    capturedSessionId = parts[4] || '';

    if (req.method === 'GET' && req.url?.includes('/intelligence')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(realGoIntelligencePayload));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockGoServer.listen(0, '127.0.0.1', () => resolve()));
  const goAddress = mockGoServer.address() as { port: number };
  const mockGoUrl = `http://127.0.0.1:${goAddress.port}`;

  process.env.MT5_CONNECTOR_URL = mockGoUrl;
  process.env.MT5_CONNECTOR_SECRET = secret;

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const auth = req.headers.authorization;
    if (auth === 'Bearer valid_intel_user') {
      (req as any).authUser = { uid: 'uid_intel_trader_42' };
      res.locals.user = { uid: 'uid_intel_trader_42' };
      next();
    } else {
      res.status(401).json({ code: 'UNAUTHORIZED' });
    }
  });

  app.get('/api/mt5/sessions/:sessionId/intelligence', mt5SessionIntelligenceHandler);

  const expressServer = http.createServer(app);
  await new Promise<void>((resolve) => expressServer.listen(0, '127.0.0.1', () => resolve()));
  const expressAddr = expressServer.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${expressAddr.port}`;

  try {
    // 1. Unauthorized request rejected fail-closed
    const unauth = await fetch(`${baseUrl}/api/mt5/sessions/sess_ftmo_demo_01/intelligence`);
    assert.equal(unauth.status, 401);

    // 2. Authorized request via client service function getMt5AccountIntelligence -> Express bridge -> Go connector
    const intel = await getMt5AccountIntelligence('sess_ftmo_demo_01', {
      getToken: async () => 'valid_intel_user',
      fetchFn: (input, init) => fetch(`${baseUrl}${String(input)}`, init),
    });

    assert.equal(capturedHeaders.secret, secret);
    assert.equal(capturedHeaders.owner, 'uid_intel_trader_42');
    assert.equal(capturedSessionId, 'sess_ftmo_demo_01');

    assert.equal(intel.brokerId, 'ftmo-demo');
    assert.equal(intel.environment, 'demo');
    assert.equal(intel.balance.value, 100000);
    assert.equal(intel.balance.status, 'VERIFIED');
    assert.equal(intel.equity.value, null);
    assert.equal(intel.equity.status, 'UNAVAILABLE');
    assert.equal(intel.credit.value, null);
    assert.equal(intel.credit.status, 'UNVERIFIED');
    assert.equal(intel.floatingPL.value, 0);
    assert.equal(intel.floatingPL.status, 'VERIFIED');
    assert.equal(intel.floatingPL.isZero, true);
    assert.equal(intel.usedMargin.value, 0);
    assert.equal(intel.usedMargin.status, 'VERIFIED');
    assert.equal(intel.usedMargin.isZero, true);
    assert.equal(intel.freeMargin.value, null);
    assert.equal(intel.freeMargin.status, 'UNAVAILABLE');
    assert.equal(intel.marginLevel.value, null);
    assert.equal(intel.marginLevel.status, 'UNAVAILABLE');
    assert.equal(intel.reconciliation.reconciled, false);
    assert.equal(intel.reconciliation.isStale, false);
    assert.equal(intel.reconciliation.inconsistentSnapshot, true);
    assert.equal(intel.reconciliation.issues?.length, 1);
    assert.match(intel.reconciliation.issues![0].message, /field 16 reported 100/i);

    // 3. Verify frontend files invoke getMt5AccountIntelligence through context and do NOT use removed mock properties or legacy numeric fallbacks
    const ctxSrc = await fs.readFile(path.join(process.cwd(), 'components', 'contexts', 'Mt5ConnectionContext.tsx'), 'utf-8');
    const pageSrc = await fs.readFile(path.join(process.cwd(), 'components', 'AutoTradePage.tsx'), 'utf-8');

    assert.match(ctxSrc, /getMt5AccountIntelligence\(/);
    assert.match(ctxSrc, /accountIntelligence/);

    assert.doesNotMatch(pageSrc, /\.metrics\b/);
    assert.doesNotMatch(pageSrc, /\baccountEnvironment\b/);
    assert.doesNotMatch(pageSrc, /\bisConsistent\b/);
    assert.doesNotMatch(pageSrc, /iss\.description/);
    assert.doesNotMatch(pageSrc, /acct\.(balance|profit|margin|freeMargin|marginLevel)\b/);

    for (const field of ['intel?.balance', 'intel?.equity', 'intel?.floatingPL', 'intel?.usedMargin', 'intel?.freeMargin', 'intel?.marginLevel', 'intel?.environment', 'intel.reconciliation.reconciled', 'intel.reconciliation.isStale', 'iss.message']) {
      assert.ok(pageSrc.includes(field), `AutoTradePage.tsx must consume real Go schema property ${field}`);
    }
  } finally {
    if (prevUrl === undefined) delete process.env.MT5_CONNECTOR_URL;
    else process.env.MT5_CONNECTOR_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.MT5_CONNECTOR_SECRET;
    else process.env.MT5_CONNECTOR_SECRET = prevSecret;

    await new Promise<void>((resolve) => expressServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockGoServer.close(() => resolve()));
  }
});


