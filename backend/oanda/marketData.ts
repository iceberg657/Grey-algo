import { Request, Response } from 'express';
import { cachedSingleFlight } from '../utils/trafficController.js';
import type { ChartSymbolCategory } from '../../types/charting.js';

export type OandaEnvironment = 'practice' | 'live';

interface OandaConfig {
  token: string;
  environment: OandaEnvironment;
  accountId: string;
  restBaseUrl: string;
  streamBaseUrl: string;
}

export interface NormalizedOandaInstrument {
  symbol: string; // GreyAlpha canonical symbol e.g. EURUSD, XAUUSD, US30
  oandaName: string; // OANDA instrument name e.g. EUR_USD, XAU_USD, US30_USD
  displayName: string;
  description: string;
  category: ChartSymbolCategory;
  digits: number;
  pipPosition: number;
  lotSize: number;
  minVolume: number;
  stepVolume: number;
  baseAsset: string;
  quoteAsset: string;
  available: boolean;
}

const REST_URLS: Record<OandaEnvironment, string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com',
};

const STREAM_URLS: Record<OandaEnvironment, string> = {
  practice: 'https://stream-fxpractice.oanda.com',
  live: 'https://stream-fxtrade.oanda.com',
};

const MAJOR_FX_SET = new Set([
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'USDCHF',
  'USDCAD',
  'AUDUSD',
  'NZDUSD',
]);

const ALIAS_TO_OANDA: Record<string, string[]> = {
  XAUUSD: ['XAU_USD'],
  GOLD: ['XAU_USD'],
  XAGUSD: ['XAG_USD'],
  SILVER: ['XAG_USD'],
  US30: ['US30_USD'],
  DJ30: ['US30_USD'],
  WS30: ['US30_USD'],
  NAS100: ['NAS100_USD'],
  USTEC: ['NAS100_USD'],
  NDX: ['NAS100_USD'],
  US100: ['NAS100_USD'],
  US500: ['SPX500_USD'],
  SPX500: ['SPX500_USD'],
  SPX: ['SPX500_USD'],
  GER40: ['DE30_EUR', 'DE40_EUR'],
  DE40: ['DE30_EUR', 'DE40_EUR'],
  DE30: ['DE30_EUR'],
  UK100: ['UK100_GBP'],
  JP225: ['JP225_USD', 'JP225Y_JPY'],
  AUS200: ['AU200_AUD'],
  FR40: ['FR40_EUR'],
  EU50: ['EU50_EUR'],
  HK50: ['HK33_HKD'],
  USOIL: ['WTICO_USD'],
  WTI: ['WTICO_USD'],
  UKOIL: ['BCO_USD'],
  BRENT: ['BCO_USD'],
  NGAS: ['NATGAS_USD'],
  BTCUSD: ['BTC_USD'],
  ETHUSD: ['ETH_USD'],
  LTCUSD: ['LTC_USD'],
  BCHUSD: ['BCH_USD'],
};

const OANDA_TO_CANONICAL: Record<string, string> = {
  XAU_USD: 'XAUUSD',
  XAG_USD: 'XAGUSD',
  US30_USD: 'US30',
  NAS100_USD: 'NAS100',
  SPX500_USD: 'SPX500',
  DE30_EUR: 'GER40',
  DE40_EUR: 'GER40',
  UK100_GBP: 'UK100',
  JP225_USD: 'JP225',
  JP225Y_JPY: 'JP225',
  AU200_AUD: 'AUS200',
  FR40_EUR: 'FR40',
  EU50_EUR: 'EU50',
  HK33_HKD: 'HK50',
  WTICO_USD: 'USOIL',
  BCO_USD: 'UKOIL',
  NATGAS_USD: 'NGAS',
  BTC_USD: 'BTCUSD',
  ETH_USD: 'ETHUSD',
  LTC_USD: 'LTCUSD',
  BCH_USD: 'BCHUSD',
};

export function toCanonicalSymbol(oandaName: string): string {
  const upper = oandaName.trim().toUpperCase();
  if (OANDA_TO_CANONICAL[upper]) return OANDA_TO_CANONICAL[upper];
  if (/^[A-Z]{3}_[A-Z]{3}$/.test(upper)) {
    return upper.replace('_', '');
  }
  return upper.replace(/_/g, '');
}

export function classifyOandaInstrument(raw: any): NormalizedOandaInstrument | null {
  const oandaName = String(raw?.name || '').trim().toUpperCase();
  if (!oandaName) return null;

  const type = String(raw?.type || '').toUpperCase();
  const displayName = String(raw?.displayName || oandaName);
  const canonical = toCanonicalSymbol(oandaName);
  const parts = oandaName.split('_');
  const baseAsset = parts[0] || canonical.slice(0, 3);
  const quoteAsset = parts[1] || 'USD';
  const digits = Math.min(6, Math.max(0, Math.abs(Number(raw?.displayPrecision ?? 5))));
  const pipPosition = Math.min(6, Math.max(0, Math.abs(Number(raw?.pipLocation ?? -4))));

  let category: ChartSymbolCategory = 'Forex - Minor & Cross';
  let lotSize = 100000;

  if (type === 'METAL' || oandaName.startsWith('XAU_') || oandaName.startsWith('XAG_') || oandaName.startsWith('XPT_') || oandaName.startsWith('XPD_')) {
    category = 'Metals';
    lotSize = oandaName.startsWith('XAU_') ? 100 : 5000;
  } else if (
    oandaName.startsWith('BTC_') ||
    oandaName.startsWith('ETH_') ||
    oandaName.startsWith('LTC_') ||
    oandaName.startsWith('BCH_')
  ) {
    category = 'Cryptocurrency';
    lotSize = 1;
  } else if (
    oandaName.includes('WTICO') ||
    oandaName.includes('BCO_') ||
    oandaName.includes('NATGAS') ||
    oandaName.includes('CORN') ||
    oandaName.includes('SOYBN') ||
    oandaName.includes('WHEAT') ||
    oandaName.includes('SUGAR') ||
    oandaName.includes('XCU_')
  ) {
    category = 'Commodities';
    lotSize = 1000;
  } else if (type === 'CFD') {
    category = 'Indices';
    lotSize = 1;
  } else if (type === 'CURRENCY' || /^[A-Z]{3}_[A-Z]{3}$/.test(oandaName)) {
    category = MAJOR_FX_SET.has(canonical) ? 'Forex - Major' : 'Forex - Minor & Cross';
    lotSize = 100000;
  } else {
    return null;
  }

  return {
    symbol: canonical,
    oandaName,
    displayName,
    description: `${displayName} (OANDA)`,
    category,
    digits,
    pipPosition,
    lotSize,
    minVolume: 1000,
    stepVolume: 1000,
    baseAsset,
    quoteAsset,
    available: true,
  };
}

export function resolveOandaInstrumentName(symbol: string, instruments: NormalizedOandaInstrument[]): NormalizedOandaInstrument | null {
  const clean = String(symbol || '').trim().toUpperCase().replace(/\//g, '');
  if (!clean) return null;

  // 1. Direct canonical or OANDA name match
  const exact = instruments.find(
    (i) => i.symbol.toUpperCase() === clean || i.oandaName.toUpperCase() === clean
  );
  if (exact) return exact;

  // 2. Alias map lookup
  const aliases = ALIAS_TO_OANDA[clean] || [];
  for (const candidate of aliases) {
    const found = instruments.find((i) => i.oandaName.toUpperCase() === candidate);
    if (found) return found;
  }

  // 3. 6-char FX -> AAA_BBB
  if (/^[A-Z0-9]{6}$/.test(clean)) {
    const underscore = `${clean.slice(0, 3)}_${clean.slice(3, 6)}`;
    const found = instruments.find((i) => i.oandaName.toUpperCase() === underscore);
    if (found) return found;
  }

  return null;
}

export function mapPeriodToOandaGranularity(periodRaw: string): {
  granularity: string;
  granSec: number;
  resampleMinutes?: number;
} {
  const key = String(periodRaw || '15m').trim();
  const map: Record<string, { granularity: string; granSec: number; resampleMinutes?: number }> = {
    '1m': { granularity: 'M1', granSec: 60 },
    M1: { granularity: 'M1', granSec: 60 },
    '3m': { granularity: 'M1', granSec: 180, resampleMinutes: 3 },
    M3: { granularity: 'M1', granSec: 180, resampleMinutes: 3 },
    '5m': { granularity: 'M5', granSec: 300 },
    M5: { granularity: 'M5', granSec: 300 },
    '15m': { granularity: 'M15', granSec: 900 },
    M15: { granularity: 'M15', granSec: 900 },
    '30m': { granularity: 'M30', granSec: 1800 },
    M30: { granularity: 'M30', granSec: 1800 },
    '1H': { granularity: 'H1', granSec: 3600 },
    H1: { granularity: 'H1', granSec: 3600 },
    '2H': { granularity: 'H2', granSec: 7200 },
    H2: { granularity: 'H2', granSec: 7200 },
    '4H': { granularity: 'H4', granSec: 14400 },
    H4: { granularity: 'H4', granSec: 14400 },
    '1D': { granularity: 'D', granSec: 86400 },
    D1: { granularity: 'D', granSec: 86400 },
    D: { granularity: 'D', granSec: 86400 },
    '1W': { granularity: 'W', granSec: 604800 },
    W1: { granularity: 'W', granSec: 604800 },
    W: { granularity: 'W', granSec: 604800 },
  };
  return map[key] || map[key.toUpperCase()] || { granularity: 'M15', granSec: 900 };
}

export function decodeOandaCandles(rawCandles: any[], digits: number): Array<{
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}> {
  if (!Array.isArray(rawCandles)) return [];
  const safeDigits = Math.min(8, Math.max(0, Number.isFinite(digits) ? digits : 5));
  const out: Array<{ epoch: number; open: number; high: number; low: number; close: number; volume: number }> = [];

  for (const c of rawCandles) {
    if (!c) continue;
    const priceObj = c.mid || c.bid || c.ask;
    if (!priceObj) continue;

    let epochSec = Number(c.time);
    if (!Number.isFinite(epochSec) && typeof c.time === 'string') {
      const parsedMs = Date.parse(c.time);
      if (Number.isFinite(parsedMs)) epochSec = Math.floor(parsedMs / 1000);
    }
    epochSec = Math.floor(epochSec);
    if (!Number.isFinite(epochSec) || epochSec <= 0) continue;

    const open = Number(Number(priceObj.o).toFixed(safeDigits));
    const high = Number(Number(priceObj.h).toFixed(safeDigits));
    const low = Number(Number(priceObj.l).toFixed(safeDigits));
    const close = Number(Number(priceObj.c).toFixed(safeDigits));
    if (![open, high, low, close].every((n) => Number.isFinite(n) && n > 0)) continue;

    out.push({
      epoch: epochSec,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(Number(c.volume)) ? Number(c.volume) : 0,
    });
  }
  return out;
}

export function resampleMinutesCandles(
  bars: Array<{ epoch: number; open: number; high: number; low: number; close: number; volume: number }>,
  bucketMinutes: number
) {
  const bucketSec = bucketMinutes * 60;
  const buckets = new Map<number, { epoch: number; open: number; high: number; low: number; close: number; volume: number }>();
  for (const c of bars) {
    const key = Math.floor(c.epoch / bucketSec) * bucketSec;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...c, epoch: key });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.epoch - b.epoch);
}

async function fetchOandaJson(url: string, token: string, timeoutMs = 12000): Promise<{ ok: boolean; status: number; data: any }> {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Accept-Datetime-Format': 'UNIX',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function resolveOandaServerConfig(): Promise<
  { ok: true; config: OandaConfig } | { ok: false; status: number; error: string }
> {
  const token = (process.env.OANDA_API_TOKEN || '').trim();
  if (!token) {
    return {
      ok: false,
      status: 503,
      error: 'OANDA_API_TOKEN is not configured on the server.',
    };
  }

  const envExplicit = (process.env.OANDA_ENVIRONMENT || '').trim().toLowerCase();
  const explicitAccountId = (process.env.OANDA_ACCOUNT_ID || '').trim();

  const resolved = await cachedSingleFlight<{ environment: OandaEnvironment; accountId: string } | null>(
    `oanda:config:${token.slice(0, 8)}:${envExplicit}:${explicitAccountId}`,
    300_000,
    900_000,
    async () => {
      const candidateEnvs: OandaEnvironment[] =
        envExplicit === 'live'
          ? ['live']
          : envExplicit === 'practice'
            ? ['practice']
            : ['practice', 'live'];

      for (const env of candidateEnvs) {
        try {
          const base = REST_URLS[env];
          const accRes = await fetchOandaJson(`${base}/v3/accounts`, token, 8000);
          if (accRes.ok && Array.isArray(accRes.data?.accounts) && accRes.data.accounts.length > 0) {
            const matched = explicitAccountId
              ? accRes.data.accounts.find((a: any) => String(a.id) === explicitAccountId)
              : accRes.data.accounts[0];
            if (matched?.id) {
              return { environment: env, accountId: String(matched.id) };
            }
            if (explicitAccountId) {
              return { environment: env, accountId: explicitAccountId };
            }
          }
        } catch {
          // Try next environment
        }
      }
      return null;
    },
    { isValid: (v) => Boolean(v && v.accountId) }
  );

  if (!resolved) {
    return {
      ok: false,
      status: 401,
      error: 'Unable to authenticate with OANDA v20 API. Verify OANDA_API_TOKEN, OANDA_ACCOUNT_ID, and OANDA_ENVIRONMENT.',
    };
  }

  return {
    ok: true,
    config: {
      token,
      environment: resolved.environment,
      accountId: resolved.accountId,
      restBaseUrl: REST_URLS[resolved.environment],
      streamBaseUrl: STREAM_URLS[resolved.environment],
    },
  };
}

export async function getOandaInstrumentsBundle(config: OandaConfig): Promise<NormalizedOandaInstrument[]> {
  return cachedSingleFlight(
    `oanda:instruments:${config.environment}:${config.accountId}`,
    5 * 60_000,
    15 * 60_000,
    async () => {
      const url = `${config.restBaseUrl}/v3/accounts/${encodeURIComponent(config.accountId)}/instruments`;
      const res = await fetchOandaJson(url, config.token, 12000);
      if (!res.ok) {
        throw new Error(res.data?.errorMessage || `OANDA instruments returned HTTP ${res.status}`);
      }
      const list = Array.isArray(res.data?.instruments) ? res.data.instruments : [];
      const bySymbol = new Map<string, NormalizedOandaInstrument>();
      const aliasRank = (inst: NormalizedOandaInstrument): number => {
        const aliases = ALIAS_TO_OANDA[inst.symbol];
        if (aliases) {
          const idx = aliases.indexOf(inst.oandaName);
          if (idx >= 0) return idx;
        }
        return inst.oandaName.endsWith('_USD') ? 50 : 100;
      };
      for (const raw of list) {
        const mapped = classifyOandaInstrument(raw);
        if (!mapped) continue;
        const existing = bySymbol.get(mapped.symbol);
        if (!existing || aliasRank(mapped) < aliasRank(existing)) {
          bySymbol.set(mapped.symbol, mapped);
        }
      }
      return Array.from(bySymbol.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
    },
    { isValid: (arr) => Array.isArray(arr) && arr.length > 0 }
  );
}

/**
 * GET /api/oanda/status
 * Checks server-side OANDA_API_TOKEN connectivity without exposing secrets.
 */
export const oandaStatusHandler = async (_req: Request, res: Response) => {
  const hasToken = Boolean((process.env.OANDA_API_TOKEN || '').trim());
  if (!hasToken) {
    return res.json({
      configured: false,
      connected: false,
      environment: null,
      instrumentCount: 0,
    });
  }

  const resolved = await resolveOandaServerConfig();
  if (resolved.ok === false) {
    return res.json({
      configured: true,
      connected: false,
      environment: null,
      instrumentCount: 0,
      error: resolved.error,
    });
  }

  try {
    const instruments = await getOandaInstrumentsBundle(resolved.config);
    return res.json({
      configured: true,
      connected: true,
      environment: resolved.config.environment,
      instrumentCount: instruments.length,
    });
  } catch (err: any) {
    return res.json({
      configured: true,
      connected: false,
      environment: resolved.config.environment,
      instrumentCount: 0,
      error: err?.message || 'Failed to load OANDA instruments',
    });
  }
};

/**
 * GET /api/oanda/instruments
 */
export const oandaInstrumentsHandler = async (_req: Request, res: Response) => {
  const resolved = await resolveOandaServerConfig();
  if (resolved.ok === false) {
    return res.status(resolved.status).json({
      connected: false,
      error: resolved.error,
      symbols: [],
    });
  }

  try {
    const symbols = await getOandaInstrumentsBundle(resolved.config);
    return res.json({
      connected: true,
      environment: resolved.config.environment,
      totalCount: symbols.length,
      symbols,
    });
  } catch (err: any) {
    return res.status(502).json({
      connected: false,
      error: err?.message || 'Failed to fetch OANDA instruments.',
      symbols: [],
    });
  }
};

/**
 * GET /api/oanda/candles
 * Fetches up to 60 months (5 years) of paginated OHLC candles from OANDA v20 REST API.
 */
export const oandaCandlesHandler = async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol || '').trim();
  const period = String(req.query.period || '15m').trim();
  if (!symbol) {
    return res.status(400).json({ error: 'Missing required parameter: symbol', candles: [] });
  }

  const resolved = await resolveOandaServerConfig();
  if (resolved.ok === false) {
    return res.status(resolved.status).json({
      error: resolved.error,
      needsAuth: resolved.status === 401 || resolved.status === 503,
      candles: [],
    });
  }

  const { granularity, granSec, resampleMinutes } = mapPeriodToOandaGranularity(period);
  const fetchGranSec = resampleMinutes ? 60 : granSec;
  const reqToMs = req.query.toTimestamp ? Number(req.query.toTimestamp) : Date.now();
  const reqFromMs = req.query.fromTimestamp ? Number(req.query.fromTimestamp) : undefined;
  const reqMonths = req.query.months ? Math.min(60, Math.max(1, Number(req.query.months))) : undefined;
  const reqCount = req.query.count ? Math.min(150000, Math.max(10, Number(req.query.count))) : undefined;

  let targetFromMs: number;
  if (reqFromMs && Number.isFinite(reqFromMs)) {
    targetFromMs = reqFromMs;
  } else if (reqMonths) {
    targetFromMs = reqToMs - reqMonths * 30.44 * 86400_000;
  } else if (reqCount) {
    targetFromMs = reqToMs - reqCount * granSec * 1000 * 1.48;
  } else {
    // Default lookbacks: up to 5 years on >=1H, fast initial depth on lower timeframes (+History pages deeper)
    if (granSec >= 3600) {
      targetFromMs = reqToMs - 60 * 30.44 * 86400_000; // 60 months (5 years)
    } else if (granSec >= 1800) {
      targetFromMs = reqToMs - 24 * 30.44 * 86400_000; // 24 months (2 years)
    } else if (granSec >= 900) {
      targetFromMs = reqToMs - 12 * 30.44 * 86400_000; // 12 months (1 year)
    } else if (granSec === 300) {
      targetFromMs = reqToMs - 60 * 86400_000;
    } else if (granSec === 180) {
      targetFromMs = reqToMs - 30 * 86400_000;
    } else {
      targetFromMs = reqToMs - 14 * 86400_000;
    }
  }

  const cacheKey = `oanda:candles:${resolved.config.environment}:${symbol}:${period}:${Math.floor(targetFromMs / 60000)}:${Math.floor(reqToMs / 60000)}:${reqCount || 'win'}`;

  try {
    const result = await cachedSingleFlight(cacheKey, 8000, 30000, async () => {
      const instruments = await getOandaInstrumentsBundle(resolved.config);
      const spec = resolveOandaInstrumentName(symbol, instruments);
      if (!spec) {
        return { notFound: true as const };
      }

      // OANDA allows max 5000 candles per request; cap each calendar window to 4400 * fetchGranSec so even holiday-free/24h periods stay safely under 5000.
      const chunkSpanMs = Math.max(6 * 3600_000, fetchGranSec * 1000 * 4400);
      const maxChunks = 45; // Covers 5 full years even on 15m (~41 chunks)
      const batchSize = 4;
      const barMap = new Map<number, { epoch: number; open: number; high: number; low: number; close: number; volume: number }>();

      const windows: Array<{ fromSec: number; toSec: number }> = [];
      let cursorToMs = Math.min(reqToMs, Date.now());
      for (let i = 0; i < maxChunks && cursorToMs > targetFromMs; i++) {
        const chunkFromMs = Math.max(targetFromMs, cursorToMs - chunkSpanMs);
        const fromSec = Math.floor(chunkFromMs / 1000);
        const toSec = Math.floor(cursorToMs / 1000);
        if (toSec <= fromSec) break;
        windows.push({ fromSec, toSec });
        cursorToMs = chunkFromMs - 1000;
      }

      let exhausted = false;
      for (let start = 0; start < windows.length; start += batchSize) {
        const batch = windows.slice(start, start + batchSize);
        const batchResults = await Promise.all(
          batch.map(async (w) => {
            const url = new URL(
              `${resolved.config.restBaseUrl}/v3/instruments/${encodeURIComponent(spec.oandaName)}/candles`
            );
            url.searchParams.set('granularity', granularity);
            url.searchParams.set('price', 'M');
            url.searchParams.set('from', String(w.fromSec));
            url.searchParams.set('to', String(w.toSec));
            url.searchParams.set('includeFirst', 'true');

            const resp = await fetchOandaJson(url.toString(), resolved.config.token, 12000);
            if (!resp.ok) {
              if (resp.status === 400 && String(resp.data?.errorMessage || '').toLowerCase().includes('future')) {
                return { future: true as const, bars: [] as ReturnType<typeof decodeOandaCandles> };
              }
              throw new Error(resp.data?.errorMessage || `OANDA candles returned HTTP ${resp.status}`);
            }
            return { future: false as const, bars: decodeOandaCandles(resp.data?.candles, spec.digits) };
          })
        );

        let batchBarCount = 0;
        for (const r of batchResults) {
          for (const bar of r.bars) {
            barMap.set(bar.epoch, bar);
            batchBarCount += 1;
          }
        }
        if (batchBarCount === 0) {
          exhausted = true;
          break;
        }
      }

      let candles = Array.from(barMap.values()).sort((a, b) => a.epoch - b.epoch);
      if (resampleMinutes && resampleMinutes > 1) {
        candles = resampleMinutesCandles(candles, resampleMinutes);
      }
      if (reqCount && candles.length > reqCount && !reqFromMs && !reqMonths) {
        candles = candles.slice(-reqCount);
      }

      return {
        notFound: false as const,
        candles,
        symbol: spec.symbol,
        oandaInstrument: spec.oandaName,
        digits: spec.digits,
        pipPosition: spec.pipPosition,
        lotSize: spec.lotSize,
        hasMore: !exhausted && candles.length > 0,
        earliestEpoch: candles.length > 0 ? candles[0].epoch : null,
        source: 'oanda',
        volumeAvailable: candles.some((c) => c.volume > 0),
      };
    });

    if (result.notFound) {
      return res.status(404).json({
        error: `Symbol ${symbol} is not available on this OANDA ${resolved.config.environment} account.`,
        candles: [],
      });
    }

    return res.json(result);
  } catch (err: any) {
    return res.status(502).json({
      error: err?.message || 'Failed to fetch historical candles from OANDA v20.',
      candles: [],
    });
  }
};

/**
 * GET /api/oanda/probe
 * Verifies exact available instruments (EURUSD, XAUUSD, US30, NAS100, BTCUSD) & deepest 1H / 1D date for this account.
 */
export const oandaProbeHandler = async (_req: Request, res: Response) => {
  const resolved = await resolveOandaServerConfig();
  if (resolved.ok === false) {
    return res.status(resolved.status).json({
      connected: false,
      error: resolved.error,
    });
  }

  try {
    const instruments = await getOandaInstrumentsBundle(resolved.config);
    const probeSymbols = ['EURUSD', 'XAUUSD', 'US30', 'NAS100', 'BTCUSD'];
    const checks: Record<string, any> = {};

    for (const sym of probeSymbols) {
      const spec = resolveOandaInstrumentName(sym, instruments);
      if (!spec) {
        checks[sym] = { available: false, reason: 'Not permitted on this OANDA account jurisdiction' };
        continue;
      }

      // Check 2-year and 5-year 1H depth & max 1D depth
      const twoYearsAgoSec = Math.floor((Date.now() - 730 * 86400_000) / 1000);
      const twoYearsPlus10dSec = twoYearsAgoSec + 10 * 86400;
      const fiveYearsAgoSec = Math.floor((Date.now() - 1826 * 86400_000) / 1000);
      const fiveYearsPlus10dSec = fiveYearsAgoSec + 10 * 86400;

      const [h1Resp, h1FiveResp, d1Resp] = await Promise.all([
        fetchOandaJson(
          `${resolved.config.restBaseUrl}/v3/instruments/${spec.oandaName}/candles?granularity=H1&price=M&from=${twoYearsAgoSec}&to=${twoYearsPlus10dSec}`,
          resolved.config.token,
          8000
        ),
        fetchOandaJson(
          `${resolved.config.restBaseUrl}/v3/instruments/${spec.oandaName}/candles?granularity=H1&price=M&from=${fiveYearsAgoSec}&to=${fiveYearsPlus10dSec}`,
          resolved.config.token,
          8000
        ),
        fetchOandaJson(
          `${resolved.config.restBaseUrl}/v3/instruments/${spec.oandaName}/candles?granularity=D&price=M&count=5000`,
          resolved.config.token,
          8000
        ),
      ]);
      const h1Bars = decodeOandaCandles(h1Resp.data?.candles, spec.digits);
      const h1FiveBars = decodeOandaCandles(h1FiveResp.data?.candles, spec.digits);
      const d1Bars = decodeOandaCandles(d1Resp.data?.candles, spec.digits);

      checks[sym] = {
        available: true,
        oandaName: spec.oandaName,
        twoYearH1Available: h1Bars.length > 0,
        h1SampleAt2Years: h1Bars.length > 0 ? new Date(h1Bars[0].epoch * 1000).toISOString() : null,
        fiveYearH1Available: h1FiveBars.length > 0,
        h1SampleAt5Years: h1FiveBars.length > 0 ? new Date(h1FiveBars[0].epoch * 1000).toISOString() : null,
        dailyBarsMaxCount: d1Bars.length,
        earliestDailyDate: d1Bars.length > 0 ? new Date(d1Bars[0].epoch * 1000).toISOString() : null,
      };
    }

    return res.json({
      connected: true,
      environment: resolved.config.environment,
      totalInstruments: instruments.length,
      checks,
    });
  } catch (err: any) {
    return res.status(502).json({
      connected: false,
      error: err?.message || 'OANDA probe failed.',
    });
  }
};

/**
 * GET /api/oanda/pricing
 * Returns the latest live bid/ask/mid quote for a symbol from OANDA v20 REST API.
 * Used as an automatic low-latency fallback whenever the /ws/oanda stream drops or is blocked by a proxy.
 */
export const oandaPricingHandler = async (req: Request, res: Response) => {
  const symbol = String(req.query.symbol || '').trim();
  if (!symbol) {
    return res.status(400).json({ error: 'Missing required parameter: symbol' });
  }

  const resolved = await resolveOandaServerConfig();
  if (resolved.ok === false) {
    return res.status(resolved.status).json({
      error: resolved.error,
      needsAuth: resolved.status === 401 || resolved.status === 503,
    });
  }

  try {
    const instruments = await getOandaInstrumentsBundle(resolved.config);
    const spec = resolveOandaInstrumentName(symbol, instruments);
    if (!spec) {
      return res.status(404).json({
        error: `Symbol ${symbol} is not available on this OANDA ${resolved.config.environment} account.`,
      });
    }

    const quote = await cachedSingleFlight(
      `oanda:pricing:${resolved.config.environment}:${spec.oandaName}`,
      1000,
      3000,
      async () => {
        const url = `${resolved.config.restBaseUrl}/v3/accounts/${encodeURIComponent(
          resolved.config.accountId
        )}/pricing?instruments=${encodeURIComponent(spec.oandaName)}`;
        const resp = await fetchOandaJson(url, resolved.config.token, 8000);
        if (!resp.ok) {
          throw new Error(resp.data?.errorMessage || `OANDA pricing returned HTTP ${resp.status}`);
        }
        const entry = Array.isArray(resp.data?.prices) ? resp.data.prices[0] : null;
        if (!entry) {
          throw new Error(`No pricing quote returned for ${spec.oandaName}`);
        }

        const bidRaw =
          Array.isArray(entry.bids) && entry.bids[0]
            ? Number(entry.bids[0].price)
            : Number(entry.closeoutBid);
        const askRaw =
          Array.isArray(entry.asks) && entry.asks[0]
            ? Number(entry.asks[0].price)
            : Number(entry.closeoutAsk);

        const bid = Number.isFinite(bidRaw) ? Number(bidRaw.toFixed(spec.digits)) : undefined;
        const ask = Number.isFinite(askRaw) ? Number(askRaw.toFixed(spec.digits)) : undefined;
        const mid =
          bid !== undefined && ask !== undefined
            ? Number(((bid + ask) / 2).toFixed(spec.digits))
            : bid ?? ask;

        let tsMs = Date.now();
        if (entry.time !== undefined) {
          const n = Number(entry.time);
          if (Number.isFinite(n) && n > 1e9) {
            tsMs = Math.floor(n * 1000);
          } else if (typeof entry.time === 'string') {
            const p = Date.parse(entry.time);
            if (Number.isFinite(p)) tsMs = p;
          }
        }

        return {
          symbol: spec.symbol,
          symbolName: spec.oandaName,
          digits: spec.digits,
          pipPosition: spec.pipPosition,
          bid,
          ask,
          mid,
          spread:
            bid !== undefined && ask !== undefined
              ? Number((ask - bid).toFixed(spec.digits))
              : undefined,
          tradeable: entry.tradeable !== false,
          timestamp: tsMs,
          environment: resolved.config.environment,
        };
      },
      { isValid: (q) => q && q.mid !== undefined && Number.isFinite(q.mid) }
    );

    res.set('Cache-Control', 'no-store');
    return res.json(quote);
  } catch (err: any) {
    return res.status(502).json({
      error: err?.message || 'Failed to fetch live pricing from OANDA v20.',
    });
  }
};

/**
 * WebSocket handler for `/ws/oanda`
 * Streams real-time OANDA v20 bid/ask ticks from the server-side stream endpoint without exposing tokens to the browser.
 */
export async function handleOandaWebSocketClient(ws: any) {
  let streamAbort: AbortController | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stopStream = () => {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (streamAbort) {
      try {
        streamAbort.abort();
      } catch {}
      streamAbort = null;
    }
  };

  ws.on('close', () => {
    closed = true;
    stopStream();
  });

  ws.on('error', () => {
    closed = true;
    stopStream();
  });

  ws.on('message', async (raw: any) => {
    if (closed) return;
    let cmd: any;
    try {
      cmd = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (cmd?.type === 'unsubscribe') {
      stopStream();
      return;
    }

    if (cmd?.type === 'subscribe') {
      stopStream();
      const symbol = String(cmd.symbol || '').trim();
      if (!symbol) return;

      const resolved = await resolveOandaServerConfig();
      if (resolved.ok === false) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', error: resolved.error, needsAuth: true }));
        }
        return;
      }

      try {
        const instruments = await getOandaInstrumentsBundle(resolved.config);
        const spec = resolveOandaInstrumentName(symbol, instruments);
        if (!spec) {
          if (ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: 'error',
                error: `Symbol ${symbol} is not supported on this OANDA ${resolved.config.environment} account.`,
              })
            );
          }
          return;
        }

        const controller = new AbortController();
        streamAbort = controller;

        const streamUrl = `${resolved.config.streamBaseUrl}/v3/accounts/${encodeURIComponent(
          resolved.config.accountId
        )}/pricing/stream?instruments=${encodeURIComponent(spec.oandaName)}`;

        const upstream = await fetch(streamUrl, {
          headers: {
            Authorization: `Bearer ${resolved.config.token}`,
            'Accept-Datetime-Format': 'UNIX',
          },
          signal: controller.signal,
        });

        if (!upstream.ok || !upstream.body) {
          const text = await upstream.text().catch(() => '');
          if (!closed && ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: 'error',
                error: `OANDA pricing stream returned HTTP ${upstream.status}: ${text.slice(0, 120)}`,
              })
            );
            try {
              ws.close(1011, 'OANDA upstream error');
            } catch {}
          }
          return;
        }

        if (!closed && ws.readyState === 1) {
          ws.send(
            JSON.stringify({
              type: 'subscribed',
              symbol,
              symbolName: spec.oandaName,
              digits: spec.digits,
              pipPosition: spec.pipPosition,
              lotSize: spec.lotSize,
              environment: resolved.config.environment,
            })
          );
        }

        let lastUpstreamByteAt = Date.now();
        watchdogTimer = setInterval(() => {
          if (closed || controller.signal.aborted) {
            if (watchdogTimer) {
              clearInterval(watchdogTimer);
              watchdogTimer = null;
            }
            return;
          }
          // OANDA emits HEARTBEAT frames roughly every 5s; abort hung TCP streams after 25s
          if (Date.now() - lastUpstreamByteAt > 25_000) {
            try {
              controller.abort();
            } catch {}
          }
        }, 5000);

        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let streamEndedUnexpectedly = false;

        while (!closed && !controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) {
            streamEndedUnexpectedly = true;
            break;
          }
          lastUpstreamByteAt = Date.now();
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let msg: any;
            try {
              msg = JSON.parse(trimmed);
            } catch {
              continue;
            }

            if (msg.type === 'HEARTBEAT' && ws.readyState === 1) {
              ws.send(JSON.stringify({ type: 'heartbeat', timestamp: Date.now() }));
              continue;
            }

            if (msg.type === 'PRICE' && ws.readyState === 1) {
              const bidRaw = Array.isArray(msg.bids) && msg.bids[0] ? Number(msg.bids[0].price) : undefined;
              const askRaw = Array.isArray(msg.asks) && msg.asks[0] ? Number(msg.asks[0].price) : undefined;
              const bid = bidRaw !== undefined && Number.isFinite(bidRaw) ? Number(bidRaw.toFixed(spec.digits)) : undefined;
              const ask = askRaw !== undefined && Number.isFinite(askRaw) ? Number(askRaw.toFixed(spec.digits)) : undefined;
              const mid =
                bid !== undefined && ask !== undefined
                  ? Number(((bid + ask) / 2).toFixed(spec.digits))
                  : bid ?? ask;

              let tsMs = Date.now();
              if (msg.time !== undefined) {
                const n = Number(msg.time);
                if (Number.isFinite(n) && n > 1e9) {
                  tsMs = Math.floor(n * 1000);
                } else if (typeof msg.time === 'string') {
                  const p = Date.parse(msg.time);
                  if (Number.isFinite(p)) tsMs = p;
                }
              }

              if (mid !== undefined) {
                ws.send(
                  JSON.stringify({
                    type: 'spot',
                    symbol,
                    symbolName: spec.oandaName,
                    digits: spec.digits,
                    bid,
                    ask,
                    mid,
                    spread:
                      bid !== undefined && ask !== undefined
                        ? Number((ask - bid).toFixed(spec.digits))
                        : undefined,
                    timestamp: tsMs,
                  })
                );
              }
            }
          }
        }

        if (streamAbort === controller) {
          stopStream();
          if (!closed && (streamEndedUnexpectedly || controller.signal.aborted) && ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                type: 'status',
                status: 'RECONNECTING',
                error: 'OANDA pricing stream ended; reconnecting.',
              })
            );
            try {
              ws.close(1012, 'OANDA stream reset');
            } catch {}
          }
        }
      } catch (err: any) {
        stopStream();
        if (!closed && ws.readyState === 1) {
          ws.send(
            JSON.stringify({
              type: 'error',
              error: err?.message || 'OANDA pricing stream disconnected.',
            })
          );
          try {
            ws.close(1011, 'OANDA stream disconnected');
          } catch {}
        }
      }
    }
  });
}
