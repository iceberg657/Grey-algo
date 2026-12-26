import { Request, Response, NextFunction } from 'express';
import { spawn, ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

interface AuthenticatedRequest extends Request {
  authUser?: {
    uid?: string;
    email?: string;
  };
}

const IS_VERCEL = Boolean(process.env.VERCEL);
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || IS_VERCEL;

const CONNECTOR_PORT = parseInt(process.env.MT5_CONNECTOR_PORT || '8085', 10);
const CONNECTOR_HOST = process.env.MT5_CONNECTOR_HOST || '127.0.0.1';
const LOCAL_BASE_URL = `http://${CONNECTOR_HOST}:${CONNECTOR_PORT}`;
const INTERNAL_SECRET_HEADER = 'X-Internal-Secret';
const OWNER_UID_HEADER = 'X-Owner-UID';
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;

let ephemeralDevSecret: string | null = null;
let ephemeralDevStateKey: string | null = null;
let connectorProcess: ChildProcess | null = null;
let isSpawning = false;

const BARE_PUBLIC_HOSTNAME_RE =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

function isIpLiteral(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

/**
 * Pure parser/validator for MT5_CONNECTOR_URL.
 * - Accepts canonical http(s) origins (requiring https:// on Vercel and for non-loopback production hosts).
 * - Safely upgrades bare public DNS hostnames (e.g., Railway service domains entered without scheme) to strict https://.
 * - Rejects embedded credentials, query strings, fragments, non-root paths, and malformed inputs.
 */
export function parseConnectorBaseUrl(
  rawUrl: string | undefined,
  opts: { isVercel?: boolean; isProduction?: boolean } = {}
): { url: string | null; isExternal: boolean; normalizedFromBareHost?: boolean; error?: string } {
  const isVercel = opts.isVercel ?? IS_VERCEL;
  const isProduction = opts.isProduction ?? IS_PRODUCTION;
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');

  if (!trimmed) {
    if (isVercel) {
      return {
        url: null,
        isExternal: true,
        error: 'MT5_CONNECTOR_URL is required in serverless/Vercel deployments (Go connector cannot run as a Vercel child process)',
      };
    }
    return { url: LOCAL_BASE_URL, isExternal: false };
  }

  let candidate = trimmed;
  let normalizedFromBareHost = false;

  if (!candidate.includes('://')) {
    if (
      BARE_PUBLIC_HOSTNAME_RE.test(candidate) &&
      !isLoopbackHost(candidate) &&
      !isIpLiteral(candidate)
    ) {
      candidate = `https://${candidate}`;
      normalizedFromBareHost = true;
    } else {
      return {
        url: null,
        isExternal: true,
        error: 'MT5_CONNECTOR_URL must be a valid https:// origin (for example https://<service>.up.railway.app)',
      };
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must use https:// (or http:// for local dev only)' };
    }
    if (parsed.username || parsed.password) {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must not contain embedded credentials' };
    }
    if (parsed.search || parsed.hash) {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must not contain query parameters or fragments' };
    }
    if (parsed.pathname && parsed.pathname !== '/') {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must be a base origin without a path suffix' };
    }
    const loopback = isLoopbackHost(parsed.hostname);
    if (isVercel && parsed.protocol !== 'https:') {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must use https:// on Vercel' };
    }
    if (isProduction && parsed.protocol !== 'https:' && !loopback) {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must use https:// in production' };
    }
    return { url: parsed.origin, isExternal: true, normalizedFromBareHost };
  } catch {
    return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL is not a valid URL' };
  }
}

/**
 * Resolves the Go connector base URL, supporting external deployment (Railway / Cloud Run / Cloudflare Containers)
 * via MT5_CONNECTOR_URL or local loopback daemon in non-serverless environments.
 */
function resolveConnectorBaseUrl(): { url: string | null; isExternal: boolean; normalizedFromBareHost?: boolean; error?: string } {
  return parseConnectorBaseUrl(process.env.MT5_CONNECTOR_URL, {
    isVercel: IS_VERCEL,
    isProduction: IS_PRODUCTION,
  });
}

function getEffectiveTradingEnabled(): boolean {
  const tradingOn = (process.env.MT5_TRADING_ENABLED || '').trim().toLowerCase() === 'true';
  const demoOn = (process.env.DEMO_EXECUTION_ENABLED || '').trim().toLowerCase() === 'true';
  const killOff = (process.env.TRADING_KILL_SWITCH || '').trim().toLowerCase() === 'false';
  return tradingOn && demoOn && killOff;
}

/**
 * Resolves internal connector secret, failing closed in production when unset.
 * In local non-production child-process mode only, generates an ephemeral CSPRNG secret in memory.
 */
function resolveInternalSecret(allowEphemeralLocal: boolean): string | null {
  const configured = (process.env.MT5_CONNECTOR_SECRET || '').trim();
  if (configured) {
    if (IS_PRODUCTION && configured.length < 24) {
      return null;
    }
    return configured;
  }

  if (IS_PRODUCTION || !allowEphemeralLocal) {
    return null;
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevSecret;
}

function resolveStateEncryptionKey(allowEphemeralLocal: boolean): string | null {
  const configured = (process.env.MT5_STATE_ENCRYPTION_KEY || '').trim();
  if (configured) {
    if (configured.length < 24) {
      return null;
    }
    return configured;
  }

  if (IS_PRODUCTION || !allowEphemeralLocal) {
    return null;
  }

  if (!ephemeralDevStateKey) {
    ephemeralDevStateKey = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevStateKey;
}

/**
 * Creates a per-user sliding-window rate limiter middleware for MT5 endpoints.
 */
export function createMT5RateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();

  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const key = req.authUser?.uid || req.ip || 'anonymous';
    const now = Date.now();
    const cutoff = now - windowMs;

    const existing = buckets.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= maxRequests) {
      const oldest = active[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Too many MT5 connector requests. Please slow down and retry shortly.',
        retryAfterSec,
      });
    }

    active.push(now);
    buckets.set(key, active);

    // Opportunistic bound on rate-limit map memory
    if (buckets.size > 2000) {
      for (const [k, stamps] of buckets.entries()) {
        if (stamps.every((ts) => ts <= cutoff)) {
          buckets.delete(k);
        }
      }
    }

    return next();
  };
}

export const mt5DiscoveryRateLimit = createMT5RateLimiter(30, 60_000);
export const mt5LatencyRateLimit = createMT5RateLimiter(10, 60_000);
export const mt5TradingRateLimit = createMT5RateLimiter(20, 60_000);

/**
 * Checks if the Go MT5 connector service is reachable and authenticated.
 */
export async function checkConnectorHealth(): Promise<boolean> {
  const target = resolveConnectorBaseUrl();
  const secret = resolveInternalSecret(!target.isExternal);
  if (!target.url || !secret) {
    return false;
  }

  try {
    const res = await fetch(`${target.url}/health`, {
      headers: {
        [INTERNAL_SECRET_HEADER]: secret,
      },
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const data = await res.json();
      return data?.status === 'operational';
    }
  } catch {
    // Connector not reachable yet
  }
  return false;
}

/**
 * Ensures the Go MT5 connector is reachable; spawns local loopback binary only in non-Vercel dev mode.
 */
export async function ensureMT5ConnectorRunning(): Promise<{ ok: boolean; baseUrl?: string; secret?: string; error?: string }> {
  const target = resolveConnectorBaseUrl();
  if (!target.url) {
    return { ok: false, error: target.error || 'MT5 connector endpoint unavailable' };
  }

  const secret = resolveInternalSecret(!target.isExternal);
  if (!secret) {
    return {
      ok: false,
      error: 'MT5_CONNECTOR_SECRET is missing or does not meet minimum length requirements (fail-closed)',
    };
  }

  if (target.isExternal) {
    return { ok: true, baseUrl: target.url, secret };
  }

  if (await checkConnectorHealth()) {
    return { ok: true, baseUrl: target.url, secret };
  }

  if (isSpawning) {
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 300));
      if (await checkConnectorHealth()) {
        return { ok: true, baseUrl: target.url, secret };
      }
    }
    return { ok: false, error: 'MT5 connector startup in progress' };
  }

  const binaryPath = path.join(process.cwd(), 'backend', 'mt5-connector', 'mt5-connector');
  if (!fs.existsSync(binaryPath)) {
    return {
      ok: false,
      error: 'Local MT5 connector binary not found and MT5_CONNECTOR_URL is not configured.',
    };
  }

  const stateEncKey = resolveStateEncryptionKey(!target.isExternal);

  try {
    isSpawning = true;
    console.log(`[MT5 Bridge] Spawning local MT5 connector daemon on ${LOCAL_BASE_URL}...`);
    connectorProcess = spawn(binaryPath, [], {
      cwd: path.join(process.cwd(), 'backend', 'mt5-connector'),
      env: {
        ...process.env,
        MT5_CONNECTOR_PORT: String(CONNECTOR_PORT),
        MT5_CONNECTOR_HOST: CONNECTOR_HOST,
        MT5_CONNECTOR_SECRET: secret,
        ...(stateEncKey ? { MT5_STATE_ENCRYPTION_KEY: stateEncKey } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    connectorProcess.stdout?.on('data', (data) => {
      console.log(`[MT5-Daemon]: ${data.toString().trim()}`);
    });

    connectorProcess.stderr?.on('data', (data) => {
      console.warn(`[MT5-Daemon]: ${data.toString().trim()}`);
    });

    connectorProcess.on('exit', (code, signal) => {
      console.log(`[MT5 Bridge] Connector process exited with code ${code}, signal ${signal}`);
      connectorProcess = null;
    });

    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 400));
      if (await checkConnectorHealth()) {
        console.log(`[MT5 Bridge] MT5 connector successfully started on ${LOCAL_BASE_URL}`);
        return { ok: true, baseUrl: target.url, secret };
      }
    }
  } catch (err: any) {
    console.error('[MT5 Bridge] Failed to spawn connector:', err?.message || err);
  } finally {
    isSpawning = false;
  }

  if (await checkConnectorHealth()) {
    return { ok: true, baseUrl: target.url, secret };
  }
  return { ok: false, error: 'Failed to start local MT5 connector daemon' };
}

/**
 * Cleanly terminates any spawned local Go connector process during Node server shutdown.
 */
export function shutdownMT5Connector() {
  if (connectorProcess && !connectorProcess.killed) {
    try {
      connectorProcess.kill('SIGTERM');
    } catch {
      // Ignore shutdown error
    }
    connectorProcess = null;
  }
}

/**
 * Proxy handler for GET /api/mt5/brokers/search?q=
 */
export async function mt5BrokerSearchHandler(req: AuthenticatedRequest, res: Response) {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!query || query.length < 2) {
    return res.status(400).json({ error: "Query parameter 'q' is required (minimum 2 characters)" });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const targetUrl = new URL(`${ready.baseUrl}/api/mt5/brokers/search`);
    targetUrl.searchParams.set('q', query);

    const upstream = await fetch(targetUrl.toString(), {
      signal: AbortSignal.timeout(18000),
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
      },
    });

    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    console.warn('[MT5 Bridge] Broker search error: upstream unreachable');
    return res.status(502).json({
      error: 'MT5 connector discovery service unreachable.',
    });
  }
}

/**
 * Proxy handler for GET /api/mt5/servers?broker=
 */
export async function mt5ServersHandler(req: AuthenticatedRequest, res: Response) {
  const broker = typeof req.query.broker === 'string' ? req.query.broker.trim() : '';
  if (!broker) {
    return res.status(400).json({ error: "Query parameter 'broker' is required" });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const targetUrl = new URL(`${ready.baseUrl}/api/mt5/servers`);
    targetUrl.searchParams.set('broker', broker);

    const upstream = await fetch(targetUrl.toString(), {
      signal: AbortSignal.timeout(18000),
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
      },
    });

    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    console.warn('[MT5 Bridge] Server lookup error: upstream unreachable');
    return res.status(502).json({
      error: 'MT5 connector server lookup unreachable.',
    });
  }
}

/**
 * Proxy handler for POST /api/mt5/servers/latency
 * Strictly requires a server name resolved via trusted broker discovery (no arbitrary probing).
 */
export async function mt5LatencyHandler(req: AuthenticatedRequest, res: Response) {
  const { server, accessPoints, samples, timeoutMs } = req.body || {};
  if (typeof server !== 'string' || !server.trim()) {
    return res.status(400).json({
      error: "Valid 'server' name is required; arbitrary host probing without trusted discovery is prohibited.",
    });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    // Express timeout (32s) intentionally exceeds Go connector request budget (25s)
    // so partial/timeout reports return structured JSON rather than HTTP 502.
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/servers/latency`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
      },
      body: JSON.stringify({
        server: server.trim(),
        ...(Array.isArray(accessPoints) ? { accessPoints } : {}),
        samples,
        timeoutMs,
      }),
      signal: AbortSignal.timeout(32000),
    });

    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    console.warn('[MT5 Bridge] Latency measurement error: upstream unreachable');
    return res.status(502).json({
      error: 'MT5 connector latency benchmark unreachable.',
    });
  }
}

/**
 * Health check handler for GET /api/mt5/health
 */
export async function mt5HealthHandler(_req: AuthenticatedRequest, res: Response) {
  const tradingEnabled = getEffectiveTradingEnabled();
  const target = resolveConnectorBaseUrl();
  if (!target.url) {
    return res.status(503).json({
      connector: 'unconfigured',
      tradingEnabled,
      error: target.error,
    });
  }

  const secret = resolveInternalSecret(!target.isExternal);
  if (!secret) {
    return res.status(503).json({
      connector: 'misconfigured',
      tradingEnabled,
      error: 'MT5_CONNECTOR_SECRET is not configured on backend',
    });
  }

  try {
    const upstream = await fetch(`${target.url}/health`, {
      headers: {
        [INTERNAL_SECRET_HEADER]: secret,
      },
      signal: AbortSignal.timeout(4000),
    });
    if (upstream.ok) {
      const data = await upstream.json();
      return res.status(200).json({
        connector: 'online',
        mode: target.isExternal ? 'external' : 'local',
        tradingEnabled,
        details: {
          service: data?.service,
          version: data?.version,
          status: data?.status,
          uptimeSec: data?.uptimeSec,
          tradingEnabled: Boolean(data?.tradingEnabled),
          activeSessions: data?.activeSessions,
        },
      });
    }
    if (target.isExternal && (upstream.status === 502 || upstream.status === 503 || upstream.status === 504)) {
      return res.status(200).json({
        connector: 'waking',
        mode: 'external',
        tradingEnabled,
        retryable: true,
        status: upstream.status,
        message: 'MT5 connector container is waking up. Retrying health check shortly.',
      });
    }
    return res.status(upstream.status).json({
      connector: 'error',
      tradingEnabled,
      status: upstream.status,
      error: upstream.status === 401
        ? 'Connector rejected internal authentication secret. Verify MT5_CONNECTOR_SECRET matches Railway.'
        : `Connector health check returned HTTP ${upstream.status}.`,
    });
  } catch {
    // Connector not reachable (may be cold-starting on external host)
  }
  return res.status(200).json({
    connector: target.isExternal ? 'waking' : 'offline',
    mode: target.isExternal ? 'external' : 'local',
    tradingEnabled,
    retryable: target.isExternal,
    message: target.isExternal
      ? 'MT5 connector service is waking up or starting. Try connecting in a few seconds.'
      : 'Local MT5 connector daemon is standby and will spawn when you press Connect or check status.',
  });
}

function getAuthenticatedUid(req: AuthenticatedRequest, res?: Response): string | null {
  const uid = typeof req.authUser?.uid === 'string' ? req.authUser.uid.trim() : '';
  if (uid) return uid;
  const resUid = typeof (res as any)?.locals?.user?.uid === 'string' ? (res as any).locals.user.uid.trim() : '';
  return resUid || null;
}

function parseSessionIdParam(req: AuthenticatedRequest): string | null {
  const raw = typeof req.params?.sessionId === 'string' ? req.params.sessionId.trim() : '';
  if (!raw || !SESSION_ID_RE.test(raw)) {
    return null;
  }
  return raw;
}

/**
 * POST /api/mt5/sessions/connect
 * Authenticates an isolated demo MT5 session owned exclusively by req.authUser.uid.
 */
export async function mt5SessionConnectHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const { server, login, password } = req.body || {};
  const cleanServer = typeof server === 'string' ? server.trim() : '';
  const numericLogin = typeof login === 'number' ? login : typeof login === 'string' ? Number(login.trim()) : NaN;
  const rawPassword = typeof password === 'string' ? password : '';

  if (!cleanServer || !Number.isSafeInteger(numericLogin) || numericLogin <= 0 || !rawPassword.trim()) {
    return res.status(400).json({ error: 'Valid demo server, positive integer login, and password are required.' });
  }

  if (IS_PRODUCTION && !process.env.MT5_CONNECTOR_URL && !resolveStateEncryptionKey(false)) {
    return res.status(503).json({ error: 'MT5_STATE_ENCRYPTION_KEY is required in production' });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions/connect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      body: JSON.stringify({
        ownerUid,
        server: cleanServer,
        login: numericLogin,
        password: rawPassword,
      }),
      signal: AbortSignal.timeout(25000),
    });

    const body = await upstream.json();
    if (body && typeof body.error === 'string' && rawPassword) {
      body.error = body.error.split(rawPassword).join('[REDACTED]');
    }
    return res.status(upstream.status).json(body);
  } catch {
    console.warn('[MT5 Bridge] Session connect error: upstream unreachable');
    return res.status(503).json({
      error: 'MT5 connector service is waking up or temporarily unreachable. Please retry shortly.',
      code: 'CONNECTOR_WAKING',
      retryable: true,
    });
  }
}

/**
 * GET /api/mt5/sessions
 * Lists isolated demo MT5 sessions owned exclusively by req.authUser.uid.
 */
export async function mt5SessionsListHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions`, {
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      signal: AbortSignal.timeout(10000),
    });

    const body = await upstream.json();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: 'MT5 connector session service unreachable.' });
  }
}

/**
 * GET /api/mt5/sessions/:sessionId/status
 */
export async function mt5SessionStatusHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const sessionId = parseSessionIdParam(req);
  if (!sessionId) {
    return res.status(400).json({ error: 'Invalid sessionId format' });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions/${encodeURIComponent(sessionId)}/status`, {
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      signal: AbortSignal.timeout(15000),
    });

    const body = await upstream.json();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: 'MT5 connector session service unreachable.' });
  }
}

/**
 * GET /api/mt5/sessions/:sessionId/intelligence
 * Normalized, provenance-tracked Account Intelligence model with multi-source reconciliation.
 */
export async function mt5SessionIntelligenceHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req, res);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const sessionId = parseSessionIdParam(req);
  if (!sessionId) {
    return res.status(400).json({ error: 'Invalid sessionId format' });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions/${encodeURIComponent(sessionId)}/intelligence`, {
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      signal: AbortSignal.timeout(15000),
    });

    const body = await upstream.json();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: 'MT5 connector intelligence service unreachable.' });
  }
}

/**
 * POST /api/mt5/sessions/:sessionId/disconnect
 */
export async function mt5SessionDisconnectHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const sessionId = parseSessionIdParam(req);
  if (!sessionId) {
    return res.status(400).json({ error: 'Invalid sessionId format' });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions/${encodeURIComponent(sessionId)}/disconnect`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      signal: AbortSignal.timeout(15000),
    });

    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: 'MT5 connector session service unreachable.' });
  }
}

/**
 * POST /api/mt5/sessions/:sessionId/reconnect
 */
export async function mt5SessionReconnectHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const sessionId = parseSessionIdParam(req);
  if (!sessionId) {
    return res.status(400).json({ error: 'Invalid sessionId format' });
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions/${encodeURIComponent(sessionId)}/reconnect`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      signal: AbortSignal.timeout(25000),
    });

    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(503).json({
      error: 'MT5 connector service is waking up or temporarily unreachable.',
      code: 'CONNECTOR_WAKING',
      retryable: true,
    });
  }
}

/**
 * POST /api/mt5/sessions/heartbeat
 * Refreshes the server-side inactivity lease ONLY for active MT5 sessions owned by req.authUser.uid.
 */
export async function mt5SessionHeartbeatHandler(req: AuthenticatedRequest, res: Response) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const { sessionId, clientState } = req.body || {};
  let cleanSessionId = '';
  if (sessionId !== undefined && sessionId !== null && sessionId !== '') {
    if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId.trim())) {
      return res.status(400).json({ error: 'Invalid sessionId format' });
    }
    cleanSessionId = sessionId.trim();
  }

  const allowedStates = new Set(['foreground', 'background', 'resume']);
  const cleanClientState =
    typeof clientState === 'string' && allowedStates.has(clientState.trim())
      ? clientState.trim()
      : 'foreground';

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({
      error: ready.error || 'MT5 connector unavailable',
      code: 'CONNECTOR_WAKING',
      retryable: true,
    });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}/api/mt5/sessions/heartbeat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      body: JSON.stringify({
        ownerUid,
        ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
        clientState: cleanClientState,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const body = await upstream.json();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(503).json({
      error: 'MT5 connector service is waking up or temporarily unreachable.',
      code: 'CONNECTOR_WAKING',
      retryable: true,
    });
  }
}

const MT5_SYMBOL_RE = /^[A-Za-z0-9._-]{1,32}$/;
const MT5_ALLOWED_TIMEFRAMES = new Set(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1']);

async function proxySessionMarketGet(
  req: AuthenticatedRequest,
  res: Response,
  buildPath: (sessionId: string) => { path: string; error?: string }
) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const sessionId = parseSessionIdParam(req);
  if (!sessionId) {
    return res.status(400).json({ error: 'Invalid sessionId format' });
  }
  const built = buildPath(sessionId);
  if (built.error) {
    return res.status(400).json({ error: built.error });
  }
  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const upstream = await fetch(`${ready.baseUrl}${built.path}`, {
      headers: {
        Accept: 'application/json',
        [INTERNAL_SECRET_HEADER]: ready.secret,
        [OWNER_UID_HEADER]: ownerUid,
      },
      signal: AbortSignal.timeout(15000),
    });

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        error:
          upstream.status === 404
            ? 'Connected MT5 connector does not expose this broker market-data endpoint yet. Redeploy the updated Go connector to Railway.'
            : 'MT5 connector returned a non-JSON response.',
      });
    }

    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: 'MT5 connector broker market-data service unreachable.' });
  }
}

/**
 * GET /api/mt5/sessions/:sessionId/symbols
 * Authoritative broker symbol directory (no external provider fallback).
 */
export async function mt5SessionSymbolsHandler(req: AuthenticatedRequest, res: Response) {
  return proxySessionMarketGet(req, res, (sessionId) => ({
    path: `/api/mt5/sessions/${encodeURIComponent(sessionId)}/symbols`,
  }));
}

/**
 * GET /api/mt5/sessions/:sessionId/symbols/:symbol/spec
 * Broker-reported symbol specification; trading session schedule availability is explicitly flagged.
 */
export async function mt5SessionSymbolSpecHandler(req: AuthenticatedRequest, res: Response) {
  const symbol = typeof req.params?.symbol === 'string' ? req.params.symbol.trim() : '';
  if (!MT5_SYMBOL_RE.test(symbol)) {
    return res.status(400).json({ error: 'Invalid broker symbol format' });
  }
  return proxySessionMarketGet(req, res, (sessionId) => ({
    path: `/api/mt5/sessions/${encodeURIComponent(sessionId)}/symbols/${encodeURIComponent(symbol)}/spec`,
  }));
}

/**
 * GET /api/mt5/sessions/:sessionId/quotes?symbols=EURUSD,GBPUSD
 * Live Bid/Ask/Spread snapshots strictly from the connected MT5 broker session.
 */
export async function mt5SessionQuotesHandler(req: AuthenticatedRequest, res: Response) {
  const raw = typeof req.query?.symbols === 'string' ? req.query.symbols.trim() : '';
  const symbols = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 25);
  if (symbols.length === 0 || symbols.some((s) => !MT5_SYMBOL_RE.test(s))) {
    return res.status(400).json({ error: "Query parameter 'symbols' must contain 1-25 valid broker symbol names." });
  }
  return proxySessionMarketGet(req, res, (sessionId) => ({
    path: `/api/mt5/sessions/${encodeURIComponent(sessionId)}/quotes?symbols=${encodeURIComponent(symbols.join(','))}`,
  }));
}

/**
 * GET /api/mt5/sessions/:sessionId/ticks?symbol=EURUSD&limit=60
 * Recent real ticks captured from the connected MT5 broker session.
 */
export async function mt5SessionTicksHandler(req: AuthenticatedRequest, res: Response) {
  const symbol = typeof req.query?.symbol === 'string' ? req.query.symbol.trim() : '';
  if (!MT5_SYMBOL_RE.test(symbol)) {
    return res.status(400).json({ error: "Valid 'symbol' query parameter is required." });
  }
  const rawLimit = typeof req.query?.limit === 'string' ? parseInt(req.query.limit, 10) : 60;
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 60;
  return proxySessionMarketGet(req, res, (sessionId) => ({
    path: `/api/mt5/sessions/${encodeURIComponent(sessionId)}/ticks?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
  }));
}

/**
 * GET /api/mt5/sessions/:sessionId/candles?symbol=EURUSD&timeframe=M15&count=100
 * Historical & live OHLC candles strictly from the connected MT5 broker session.
 */
export async function mt5SessionCandlesHandler(req: AuthenticatedRequest, res: Response) {
  const symbol = typeof req.query?.symbol === 'string' ? req.query.symbol.trim() : '';
  if (!MT5_SYMBOL_RE.test(symbol)) {
    return res.status(400).json({ error: "Valid 'symbol' query parameter is required." });
  }
  const tfRaw = typeof req.query?.timeframe === 'string' ? req.query.timeframe.trim().toUpperCase() : 'M15';
  if (!MT5_ALLOWED_TIMEFRAMES.has(tfRaw)) {
    return res.status(400).json({ error: 'Unsupported timeframe. Allowed: M1, M5, M15, M30, H1, H4, D1, W1, MN1.' });
  }
  const rawCount = typeof req.query?.count === 'string' ? parseInt(req.query.count, 10) : 100;
  const count = Number.isFinite(rawCount) ? Math.min(500, Math.max(1, rawCount)) : 100;
  return proxySessionMarketGet(req, res, (sessionId) => ({
    path: `/api/mt5/sessions/${encodeURIComponent(sessionId)}/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(tfRaw)}&count=${count}`,
  }));
}

const TICKET_RE = /^\d{1,20}$/;

function parseTicketParam(req: AuthenticatedRequest): string | null {
  const raw = typeof req.params?.ticket === 'string' ? req.params.ticket.trim() : '';
  if (!raw || !TICKET_RE.test(raw)) {
    return null;
  }
  return raw;
}

function extractIdempotencyKey(req: AuthenticatedRequest): string {
  const fromBody = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
  if (fromBody) return fromBody;
  const fromHeader = req.headers?.['idempotency-key'];
  if (typeof fromHeader === 'string' && fromHeader.trim()) {
    return fromHeader.trim();
  }
  return '';
}

async function proxyTradingRequest(
  req: AuthenticatedRequest,
  res: Response,
  opts: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    buildPath: (sessionId: string) => { path: string; error?: string };
    requireIdempotencyKey?: boolean;
    timeoutMs?: number;
    forwardBody?: boolean;
  }
) {
  const ownerUid = getAuthenticatedUid(req);
  if (!ownerUid) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const sessionId = parseSessionIdParam(req);
  if (!sessionId) {
    return res.status(400).json({ error: 'Invalid sessionId format' });
  }
  const built = opts.buildPath(sessionId);
  if (built.error) {
    return res.status(400).json({ error: built.error });
  }

  let idempotencyKey = '';
  if (opts.requireIdempotencyKey) {
    idempotencyKey = extractIdempotencyKey(req);
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return res.status(400).json({
        error: 'Valid idempotencyKey (1-128 characters) is required for every trade execution or modification request.',
        code: 'INVALID_IDEMPOTENCY_KEY',
      });
    }
  }

  const ready = await ensureMT5ConnectorRunning();
  if (!ready.ok || !ready.baseUrl || !ready.secret) {
    return res.status(503).json({ error: ready.error || 'MT5 connector unavailable' });
  }

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      [INTERNAL_SECRET_HEADER]: ready.secret,
      [OWNER_UID_HEADER]: ownerUid,
    };
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }

    let bodyStr: string | undefined;
    if (opts.forwardBody && opts.method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      const payload = req.body && typeof req.body === 'object' ? { ...req.body } : {};
      if (idempotencyKey && !payload.idempotencyKey) {
        payload.idempotencyKey = idempotencyKey;
      }
      bodyStr = JSON.stringify(payload);
    }

    const upstream = await fetch(`${ready.baseUrl}${built.path}`, {
      method: opts.method,
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? (opts.method === 'GET' ? 15000 : 25000)),
    });

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        error:
          upstream.status === 404
            ? 'Connected connector does not expose this /api/trading endpoint yet.'
            : 'Trading connector returned a non-JSON response.',
      });
    }

    const body = await upstream.json();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).json(body);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(opts.method === 'GET' ? 502 : 504).json({
      error:
        opts.method === 'GET'
          ? 'Trading connector service unreachable.'
          : 'Trading connector timed out or disconnected mid-request; reconcile order state before retrying.',
      code: opts.method === 'GET' ? 'CONNECTOR_UNREACHABLE' : 'AMBIGUOUS_OUTCOME_RECONCILE',
    });
  }
}

export async function tradingExecutionStatusHandler(req: AuthenticatedRequest, res: Response) {
  return proxyTradingRequest(req, res, {
    method: 'GET',
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/execution/status`,
    }),
  });
}

export async function tradingPreflightHandler(req: AuthenticatedRequest, res: Response) {
  return proxyTradingRequest(req, res, {
    method: 'POST',
    forwardBody: true,
    timeoutMs: 15000,
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/preflight`,
    }),
  });
}

export async function tradingSubmitOrderHandler(req: AuthenticatedRequest, res: Response) {
  return proxyTradingRequest(req, res, {
    method: 'POST',
    forwardBody: true,
    requireIdempotencyKey: true,
    timeoutMs: 25000,
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/orders`,
    }),
  });
}

export async function tradingListPositionsHandler(req: AuthenticatedRequest, res: Response) {
  return proxyTradingRequest(req, res, {
    method: 'GET',
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/positions`,
    }),
  });
}

export async function tradingModifyPositionHandler(req: AuthenticatedRequest, res: Response) {
  const ticket = parseTicketParam(req);
  if (!ticket) {
    return res.status(400).json({ error: 'Invalid numeric position ticket' });
  }
  return proxyTradingRequest(req, res, {
    method: 'PATCH',
    forwardBody: true,
    requireIdempotencyKey: true,
    timeoutMs: 25000,
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(ticket)}`,
    }),
  });
}

export async function tradingClosePositionHandler(req: AuthenticatedRequest, res: Response) {
  const ticket = parseTicketParam(req);
  if (!ticket) {
    return res.status(400).json({ error: 'Invalid numeric position ticket' });
  }
  return proxyTradingRequest(req, res, {
    method: 'POST',
    forwardBody: true,
    requireIdempotencyKey: true,
    timeoutMs: 25000,
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/positions/${encodeURIComponent(ticket)}/close`,
    }),
  });
}

export async function tradingListPendingOrdersHandler(req: AuthenticatedRequest, res: Response) {
  return proxyTradingRequest(req, res, {
    method: 'GET',
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/orders`,
    }),
  });
}

export async function tradingModifyPendingOrderHandler(req: AuthenticatedRequest, res: Response) {
  const ticket = parseTicketParam(req);
  if (!ticket) {
    return res.status(400).json({ error: 'Invalid numeric order ticket' });
  }
  return proxyTradingRequest(req, res, {
    method: 'PATCH',
    forwardBody: true,
    requireIdempotencyKey: true,
    timeoutMs: 25000,
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/orders/${encodeURIComponent(ticket)}`,
    }),
  });
}

export async function tradingCancelPendingOrderHandler(req: AuthenticatedRequest, res: Response) {
  const ticket = parseTicketParam(req);
  if (!ticket) {
    return res.status(400).json({ error: 'Invalid numeric order ticket' });
  }
  return proxyTradingRequest(req, res, {
    method: req.method === 'DELETE' ? 'DELETE' : 'POST',
    forwardBody: req.method !== 'DELETE',
    requireIdempotencyKey: true,
    timeoutMs: 25000,
    buildPath: (sessionId) => ({
      path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/orders/${encodeURIComponent(ticket)}/cancel`,
    }),
  });
}

export async function tradingHistoryHandler(req: AuthenticatedRequest, res: Response) {
  const from = typeof req.query?.from === 'string' ? req.query.from.trim() : '';
  const to = typeof req.query?.to === 'string' ? req.query.to.trim() : '';
  return proxyTradingRequest(req, res, {
    method: 'GET',
    buildPath: (sessionId) => {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return {
        path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/history${suffix}`,
      };
    },
  });
}

export async function tradingReconcileHandler(req: AuthenticatedRequest, res: Response) {
  const since = typeof req.query?.since === 'string' ? req.query.since.trim() : '';
  return proxyTradingRequest(req, res, {
    method: 'POST',
    forwardBody: false,
    timeoutMs: 20000,
    buildPath: (sessionId) => {
      const suffix = since ? `?since=${encodeURIComponent(since)}` : '';
      return {
        path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/reconcile${suffix}`,
      };
    },
  });
}



