/**
 * BiQuote REST Market Data Service (§1, §5)
 *
 * Strictly follows verified https://biquote.io/docs/ & /swagger/v1/swagger.json contracts:
 *  - GET /health
 *  - GET /api/{symbol}?allowStale=true|false
 *  - GET /api/latest?symbols=A&symbols=B&allowStale=true|false
 *  - GET /api/{symbol}/history?count=1..1000
 *  - GET /api/{symbol}/ohlc?interval=1m|5m|15m|30m|1h|4h|1d&limit=1..1000&from=...&to=...
 *
 * Returns normalized UTC structures without fabricating missing candles or silently substituting assets.
 */

import {
  resolveBiQuoteInstrument,
  getVerifiedBiQuoteWatchlistSymbols,
} from './biquoteInstrumentMap';
import {
  BiQuoteTimeframe,
  NormalizedCandleSeries,
  NormalizedQuote,
  granularityToBiQuoteTimeframe,
  normalizeBiQuoteOhlcSeries,
  normalizeBiQuoteQuote,
} from './marketDataNormalizer';

export const BIQUOTE_BASE_URL = 'https://biquote.io';
const DEFAULT_TIMEOUT_MS = 10000;

export interface BiQuoteHealthStatus {
  healthy: boolean;
  status: string;
  timestampIso?: string;
  signalRConnections?: number;
  latencyMs: number;
  error?: string;
}

export interface BiQuoteOhlcOptions {
  limit?: number;
  from?: string | number | Date;
  to?: string | number | Date;
  timeoutMs?: number;
}

async function fetchBiQuoteJson<T = unknown>(
  path: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data?: T; error?: string; retryAfterSec?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);

  try {
    const response = await fetch(`${BIQUOTE_BASE_URL}${path}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (response.status === 429) {
      const retryHeader = response.headers.get('Retry-After');
      const retryAfterSec = retryHeader ? Math.max(1, parseInt(retryHeader, 10) || 5) : 5;
      return {
        ok: false,
        status: 429,
        retryAfterSec,
        error: `BiQuote rate limit exceeded (429). Retry after ${retryAfterSec}s.`,
      };
    }

    const rawText = await response.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const snippet = rawText.trim().slice(0, 80);
      return {
        ok: false,
        status: response.status,
        error: `Malformed non-JSON response from BiQuote (${response.status}): ${snippet}`,
      };
    }

    if (!response.ok) {
      const msg =
        parsed && typeof parsed === 'object' && 'error' in (parsed as any)
          ? String((parsed as any).error)
          : `HTTP ${response.status}`;
      return { ok: false, status: response.status, error: msg };
    }

    return { ok: true, status: response.status, data: parsed as T };
  } catch (err: any) {
    clearTimeout(timer);
    return {
      ok: false,
      status: 0,
      error: err?.name === 'AbortError' ? 'BiQuote request timed out' : err?.message || 'Network failure',
    };
  }
}

export async function fetchBiQuoteHealth(timeoutMs: number = 5000): Promise<BiQuoteHealthStatus> {
  const start = Date.now();
  const res = await fetchBiQuoteJson<any>('/health', timeoutMs);
  const latencyMs = Date.now() - start;

  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      healthy: false,
      status: 'unhealthy',
      latencyMs,
      error: res.error || 'Health check failed',
    };
  }

  return {
    healthy: String(res.data.status).toLowerCase() === 'healthy',
    status: String(res.data.status || 'unknown'),
    timestampIso: res.data.timestamp,
    signalRConnections: res.data.signalR?.connectionCount,
    latencyMs,
  };
}

/**
 * Fetches current quote for a single instrument via `GET /api/{symbol}`.
 */
export async function fetchBiQuoteQuote(
  symbolOrDisplay: string,
  allowStale: boolean = true
): Promise<NormalizedQuote | null> {
  const mapped = resolveBiQuoteInstrument(symbolOrDisplay);
  if (!mapped || !mapped.supportsBiQuote || !mapped.biquoteSymbol) {
    return null;
  }

  const res = await fetchBiQuoteJson<any>(
    `/api/${encodeURIComponent(mapped.biquoteSymbol)}?allowStale=${allowStale ? 'true' : 'false'}`
  );
  if (!res.ok || !res.data) return null;

  return normalizeBiQuoteQuote(res.data, mapped.displaySymbol);
}

/**
 * Fetches batch latest quotes via `GET /api/latest?symbols=...&symbols=...`.
 * Strictly repeats `symbols=` query param (comma-separated is not supported by BiQuote).
 * Parses the documented object map (`{ [biquoteSymbol]: QuoteDto }`) safely.
 */
export async function fetchBiQuoteLatestBatch(
  symbolsOrDisplays?: string[],
  allowStale: boolean = true
): Promise<{ quotesByBiQuoteSymbol: Record<string, NormalizedQuote>; quotesByDisplay: Record<string, NormalizedQuote> }> {
  const bqSet = new Set<string>();
  const displayHintByBq: Record<string, string> = {};

  const inputs = symbolsOrDisplays && symbolsOrDisplays.length > 0
    ? symbolsOrDisplays
    : getVerifiedBiQuoteWatchlistSymbols();

  for (const input of inputs) {
    const mapped = resolveBiQuoteInstrument(input);
    if (mapped && mapped.supportsBiQuote && mapped.biquoteSymbol) {
      bqSet.add(mapped.biquoteSymbol);
      if (!displayHintByBq[mapped.biquoteSymbol]) {
        displayHintByBq[mapped.biquoteSymbol] = mapped.displaySymbol;
      }
    }
  }

  const bqSymbols = Array.from(bqSet);
  if (bqSymbols.length === 0) {
    return { quotesByBiQuoteSymbol: {}, quotesByDisplay: {} };
  }

  const params = bqSymbols.map((s) => `symbols=${encodeURIComponent(s)}`).join('&');
  const res = await fetchBiQuoteJson<Record<string, any>>(
    `/api/latest?${params}&allowStale=${allowStale ? 'true' : 'false'}`
  );

  const quotesByBiQuoteSymbol: Record<string, NormalizedQuote> = {};
  const quotesByDisplay: Record<string, NormalizedQuote> = {};

  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { quotesByBiQuoteSymbol, quotesByDisplay };
  }

  // Handle both object dictionary (actual BiQuote response) and potential array safely
  const rows: any[] = Array.isArray(res.data) ? res.data : Object.values(res.data);

  for (const rawRow of rows) {
    if (!rawRow || typeof rawRow !== 'object' || typeof rawRow.symbol !== 'string') continue;
    const bqSym = rawRow.symbol.toUpperCase();
    const mapped = resolveBiQuoteInstrument(bqSym);
    const displaySym = displayHintByBq[bqSym] || mapped?.displaySymbol || bqSym;
    const normalized = normalizeBiQuoteQuote(rawRow, displaySym);
    if (normalized) {
      quotesByBiQuoteSymbol[bqSym] = normalized;
      quotesByDisplay[displaySym] = normalized;
    }
  }

  return { quotesByBiQuoteSymbol, quotesByDisplay };
}

/**
 * Fetches recent tick history (`GET /api/{symbol}/history?count=...`), useful for SignalR reconnect recovery.
 */
export async function fetchBiQuoteTickHistory(
  symbolOrDisplay: string,
  count: number = 100
): Promise<NormalizedQuote[]> {
  const mapped = resolveBiQuoteInstrument(symbolOrDisplay);
  if (!mapped || !mapped.supportsBiQuote || !mapped.biquoteSymbol) return [];

  const clamped = Math.max(1, Math.min(1000, Math.floor(count)));
  const res = await fetchBiQuoteJson<any[]>(
    `/api/${encodeURIComponent(mapped.biquoteSymbol)}/history?count=${clamped}`
  );

  if (!res.ok || !Array.isArray(res.data)) return [];

  const out: NormalizedQuote[] = [];
  for (const item of res.data) {
    const q = normalizeBiQuoteQuote(item, mapped.displaySymbol);
    if (q) out.push(q);
  }
  return out.sort((a, b) => a.timestampUtcMs - b.timestampUtcMs);
}

function toIsoQueryParam(v?: string | number | Date): string | null {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) {
    return Number.isFinite(v.getTime()) ? v.toISOString() : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : v * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

/**
 * Retrieves normalized OHLC candles from BiQuote (`GET /api/{symbol}/ohlc`).
 * Respects BiQuote's actual limits (1..1000 request cap, and rolling Redis window per timeframe),
 * sorts oldest -> newest, deduplicates, detects gaps, and flags `insufficientHistory` cleanly.
 */
export async function fetchBiQuoteOhlc(
  symbolOrDisplay: string,
  intervalOrGranularity: BiQuoteTimeframe | number | string,
  options: BiQuoteOhlcOptions = {}
): Promise<{ ok: boolean; series: NormalizedCandleSeries | null; error?: string }> {
  const mapped = resolveBiQuoteInstrument(symbolOrDisplay);
  if (!mapped || !mapped.supportsBiQuote || !mapped.biquoteSymbol) {
    return {
      ok: false,
      series: null,
      error: mapped
        ? `${mapped.displaySymbol} is not supported on BiQuote (${mapped.note || 'unsupported category'}).`
        : `Unrecognized symbol for BiQuote: ${symbolOrDisplay}`,
    };
  }

  const tf = granularityToBiQuoteTimeframe(intervalOrGranularity);
  if (!tf) {
    return {
      ok: false,
      series: null,
      error: `Timeframe '${String(intervalOrGranularity)}' is not supported by BiQuote OHLC (supported: 1m, 5m, 15m, 30m, 1h, 4h, 1d).`,
    };
  }

  const requestedCount = Math.max(1, Math.floor(options.limit ?? 250));
  const apiLimit = Math.min(1000, requestedCount);

  const query = new URLSearchParams();
  query.set('interval', tf);
  query.set('limit', String(apiLimit));

  const fromIso = toIsoQueryParam(options.from);
  const toIso = toIsoQueryParam(options.to);
  if (fromIso) query.set('from', fromIso);
  if (toIso) query.set('to', toIso);

  const res = await fetchBiQuoteJson<any>(
    `/api/${encodeURIComponent(mapped.biquoteSymbol)}/ohlc?${query.toString()}`,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      ok: false,
      series: null,
      error: res.error || `BiQuote OHLC request failed for ${mapped.biquoteSymbol}`,
    };
  }

  const bars = Array.isArray(res.data.bars) ? res.data.bars : [];
  const series = normalizeBiQuoteOhlcSeries(
    bars,
    mapped.displaySymbol,
    mapped.biquoteSymbol,
    tf,
    requestedCount,
    res.data
  );

  return { ok: true, series };
}
