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

/**
 * Resolves the Go connector base URL, supporting external deployment (Cloud Run / Cloudflare Containers)
 * via MT5_CONNECTOR_URL or local loopback daemon in non-serverless environments.
 */
function resolveConnectorBaseUrl(): { url: string | null; isExternal: boolean; error?: string } {
  const configuredUrl = (process.env.MT5_CONNECTOR_URL || '').trim().replace(/\/+$/, '');
  if (configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
      if (IS_VERCEL && parsed.protocol !== 'https:') {
        return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must use https:// on Vercel' };
      }
      if (IS_PRODUCTION && parsed.protocol !== 'https:' && !isLoopback) {
        return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must use https:// in production' };
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL must use http(s) scheme' };
      }
      return { url: configuredUrl, isExternal: true };
    } catch {
      return { url: null, isExternal: true, error: 'MT5_CONNECTOR_URL is not a valid URL' };
    }
  }

  if (IS_VERCEL) {
    return {
      url: null,
      isExternal: true,
      error: 'MT5_CONNECTOR_URL is required in serverless/Vercel deployments (Go connector cannot run as a Vercel child process)',
    };
  }

  return { url: LOCAL_BASE_URL, isExternal: false };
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
  } catch (err: any) {
    console.warn('[MT5 Bridge] Broker search error:', err?.message || err);
    return res.status(502).json({
      error: 'MT5 connector discovery service unreachable.',
      details: err?.message || String(err),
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
  } catch (err: any) {
    console.warn('[MT5 Bridge] Server lookup error:', err?.message || err);
    return res.status(502).json({
      error: 'MT5 connector server lookup unreachable.',
      details: err?.message || String(err),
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
  } catch (err: any) {
    console.warn('[MT5 Bridge] Latency measurement error:', err?.message || err);
    return res.status(502).json({
      error: 'MT5 connector latency benchmark unreachable.',
      details: err?.message || String(err),
    });
  }
}

/**
 * Health check handler for GET /api/mt5/health
 */
export async function mt5HealthHandler(_req: AuthenticatedRequest, res: Response) {
  const target = resolveConnectorBaseUrl();
  if (!target.url) {
    return res.status(503).json({
      connector: 'unconfigured',
      error: target.error,
    });
  }

  const secret = resolveInternalSecret(!target.isExternal);
  if (!secret) {
    return res.status(503).json({
      connector: 'misconfigured',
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
      return res.status(200).json({ connector: 'online', mode: target.isExternal ? 'external' : 'local', details: data });
    }
    if (target.isExternal && (upstream.status === 502 || upstream.status === 503 || upstream.status === 504)) {
      return res.status(200).json({
        connector: 'waking',
        mode: 'external',
        retryable: true,
        status: upstream.status,
        message: 'MT5 connector container is waking up. Retrying health check shortly.',
      });
    }
    return res.status(upstream.status).json({
      connector: 'error',
      status: upstream.status,
    });
  } catch {
    // Connector not reachable (may be cold-starting on external host)
  }
  return res.status(200).json({
    connector: target.isExternal ? 'waking' : 'offline',
    mode: target.isExternal ? 'external' : 'local',
    retryable: target.isExternal,
    message: target.isExternal
      ? 'MT5 connector service is waking up or starting. Try connecting in a few seconds.'
      : 'Local MT5 connector daemon is standby and will spawn when you press Connect or check status.',
  });
}

function getAuthenticatedUid(req: AuthenticatedRequest): string | null {
  const uid = typeof req.authUser?.uid === 'string' ? req.authUser.uid.trim() : '';
  return uid || null;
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
  } catch (err: any) {
    console.warn('[MT5 Bridge] Session connect error:', err?.message || 'upstream unreachable');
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
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: 'MT5 connector session service unreachable.' });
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
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(503).json({
      error: 'MT5 connector service is waking up or temporarily unreachable.',
      code: 'CONNECTOR_WAKING',
      retryable: true,
    });
  }
}

