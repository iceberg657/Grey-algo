import crypto from 'node:crypto';
import { Request, Response } from 'express';
import { singleFlight } from '../utils/trafficController.js';

export interface RefreshedCTraderTokenRecord {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  refreshedAt: number;
}

const refreshedByOldTokenHash = new Map<string, RefreshedCTraderTokenRecord>();
const expiredTokenUntil = new Map<string, number>();
let systemRefreshedRecord: RefreshedCTraderTokenRecord | null = null;
const loggedExpiredTokens = new Set<string>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

export function isCTraderTokenExpiredError(err: any): boolean {
  const msg = String(err?.message || err || '').toUpperCase();
  return (
    msg.includes('CH_ACCESS_TOKEN_INVALID') ||
    msg.includes('ACCESS_TOKEN_INVALID') ||
    msg.includes('ACCESS TOKEN EXPIRED') ||
    msg.includes('INVALID ACCESS TOKEN') ||
    msg.includes('OA_AUTH_ERROR')
  );
}

export function getEffectiveCTraderToken(
  rawToken: string,
  usingSystemToken: boolean
): { token: string; wasRefreshed: boolean } {
  const trimmed = rawToken.trim();
  const h = hashToken(trimmed);
  const byOld = refreshedByOldTokenHash.get(h);
  if (byOld?.accessToken) {
    return { token: byOld.accessToken, wasRefreshed: true };
  }
  if (usingSystemToken && systemRefreshedRecord?.accessToken) {
    return { token: systemRefreshedRecord.accessToken, wasRefreshed: true };
  }
  return { token: trimmed, wasRefreshed: false };
}

export function isKnownExpiredCTraderToken(token: string): boolean {
  if (!token) return false;
  const h = hashToken(token.trim());
  const until = expiredTokenUntil.get(h);
  if (!until) return false;
  if (Date.now() > until) {
    expiredTokenUntil.delete(h);
    return false;
  }
  return true;
}

export function markCTraderTokenExpired(token: string, reason?: string): boolean {
  if (!token) return false;
  const h = hashToken(token.trim());
  expiredTokenUntil.set(h, Date.now() + 90_000);
  if (!loggedExpiredTokens.has(h)) {
    loggedExpiredTokens.add(h);
    console.warn(`[cTrader] Token (${h.slice(0, 6)}...) marked expired: ${reason || 'CH_ACCESS_TOKEN_INVALID'}`);
    return true;
  }
  return false;
}

export function clearExpiredCTraderTokenMark(token: string): void {
  if (!token) return;
  const h = hashToken(token.trim());
  expiredTokenUntil.delete(h);
  loggedExpiredTokens.delete(h);
}

export async function refreshCTraderOAuthToken(params: {
  refreshToken: string;
  clientId?: string;
  clientSecret?: string;
  previousAccessToken?: string;
  isSystemToken?: boolean;
}): Promise<RefreshedCTraderTokenRecord> {
  const refreshToken = params.refreshToken?.trim();
  const clientId = (params.clientId || process.env.CTRADER_CLIENT_ID || '').trim();
  const clientSecret = (params.clientSecret || process.env.CTRADER_CLIENT_SECRET || '').trim();

  if (!refreshToken) {
    throw new Error('Missing cTrader refresh token');
  }
  if (!clientId || !clientSecret) {
    throw new Error('cTrader Client ID and Secret are required to refresh token');
  }

  const flightKey = `ctrader:refresh:${hashToken(refreshToken)}`;
  return singleFlight(flightKey, async () => {
    const form = new URLSearchParams();
    form.append('grant_type', 'refresh_token');
    form.append('refresh_token', refreshToken);
    form.append('client_id', clientId);
    form.append('client_secret', clientSecret);

    const response = await fetch('https://openapi.ctrader.com/apps/token', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });

    const body: any = await response.json().catch(() => ({}));
    if (!response.ok || body?.errorCode || !body?.accessToken) {
      const desc = body?.description || body?.errorCode || `HTTP ${response.status}`;
      throw new Error(`cTrader token refresh failed: ${desc}`);
    }

    const record: RefreshedCTraderTokenRecord = {
      accessToken: String(body.accessToken),
      refreshToken: String(body.refreshToken || refreshToken),
      expiresIn: Number(body.expiresIn || 2628000),
      refreshedAt: Date.now(),
    };

    if (params.previousAccessToken) {
      const oldHash = hashToken(params.previousAccessToken.trim());
      refreshedByOldTokenHash.set(oldHash, record);
      clearExpiredCTraderTokenMark(params.previousAccessToken);
    }
    clearExpiredCTraderTokenMark(record.accessToken);

    if (params.isSystemToken || (!params.previousAccessToken && process.env.CTRADER_REFRESH_TOKEN === refreshToken)) {
      systemRefreshedRecord = record;
    }

    return record;
  });
}

export async function tryRecoverCTraderAccessToken(params: {
  expiredAccessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  usingSystemToken?: boolean;
}): Promise<RefreshedCTraderTokenRecord | null> {
  const effectiveRefresh =
    params.refreshToken?.trim() ||
    (params.usingSystemToken ? systemRefreshedRecord?.refreshToken || process.env.CTRADER_REFRESH_TOKEN?.trim() : '');

  if (!effectiveRefresh) {
    return null;
  }

  try {
    return await refreshCTraderOAuthToken({
      refreshToken: effectiveRefresh,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      previousAccessToken: params.expiredAccessToken,
      isSystemToken: Boolean(params.usingSystemToken),
    });
  } catch (err: any) {
    console.warn('[cTrader] Auto token refresh failed:', err?.message || err);
    return null;
  }
}

export default async function ctraderRefreshHandler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    refreshToken,
    clientId,
    clientSecret,
    previousAccessToken,
  } = req.body || {};

  const resolvedRefresh = String(refreshToken || process.env.CTRADER_REFRESH_TOKEN || '').trim();
  if (!resolvedRefresh) {
    return res.status(400).json({
      error: 'Missing cTrader refresh token. Please re-authorize cTrader in Settings.',
      needsAuth: true,
    });
  }

  try {
    const record = await refreshCTraderOAuthToken({
      refreshToken: resolvedRefresh,
      clientId,
      clientSecret,
      previousAccessToken,
      isSystemToken: !refreshToken,
    });
    return res.status(200).json({
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
      expiresIn: record.expiresIn,
    });
  } catch (err: any) {
    return res.status(401).json({
      error: err?.message || 'cTrader refresh token expired or invalid. Please re-authorize in Settings.',
      needsAuth: true,
      tokenExpired: true,
    });
  }
}
