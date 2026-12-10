/**
 * Centralized Market Data Normalization Layer (§3, §5, §6)
 *
 * Enforces a consistent internal UTC format across BiQuote, Deriv, and cTrader.
 * Guarantees:
 *  - Explicit source attribution (`BiQuote` | `Deriv` | `cTrader`)
 *  - Never combines OHLC candles from different providers into one series
 *  - Never fabricates missing historical candles
 *  - Separates closed candles vs currently forming open candle
 *  - Exposes explicit `insufficientHistory` & `insufficientForEma200` flags
 */

export type DataProviderId = 'BiQuote' | 'Deriv' | 'cTrader';
export type BiQuoteTimeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d';
export type MarketFreshness = 'FRESH' | 'STALE' | 'MARKET_CLOSED' | 'UNKNOWN';

export const BIQUOTE_DOCUMENTED_ROLLING_LIMITS: Record<BiQuoteTimeframe, number> = {
  '1m': 300,
  '5m': 288,
  '15m': 192,
  '30m': 192,
  '1h': 168,
  '4h': 180,
  '1d': 500,
};

export const TIMEFRAME_SECONDS: Record<BiQuoteTimeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

export interface NormalizedQuote {
  symbol: string;
  providerSymbol: string;
  source: DataProviderId;
  brokerSource?: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  dayDiffPercent?: number;
  direction?: 'UP' | 'DOWN' | 'FLAT';
  timestampUtcMs: number;
  timestampIso: string;
  marketState?: string;
  stale: boolean;
  quoteAgeSeconds: number;
  freshness: MarketFreshness;
  raw?: unknown;
}

export interface NormalizedCandle {
  openTimeUtcMs: number;
  openTimeIso: string;
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tickVolume: number;
  isOpen: boolean;
  timeframe: string;
  source: DataProviderId;
}

export interface NormalizedCandleSeries {
  symbol: string;
  providerSymbol: string;
  timeframe: string;
  intervalSec: number;
  source: DataProviderId;
  /** Validated candles sorted strictly chronologically oldest -> newest */
  candles: NormalizedCandle[];
  /** Strictly closed candles only (excludes current open candle if present) */
  closedCandles: NormalizedCandle[];
  /** Currently forming candle if reported by the provider */
  formingCandle: NormalizedCandle | null;
  requestedCount: number;
  actualCount: number;
  closedCount: number;
  rollingWindowMax?: number;
  insufficientHistory: boolean;
  insufficientForEma200: boolean;
  missingIntervalsCount: number;
  missingIntervalsSample: string[];
  fetchedAtUtcMs: number;
  fetchedAtIso: string;
  raw?: unknown;
}

export function parseUtcIsoMs(iso?: string | number | null): number {
  if (typeof iso === 'number' && Number.isFinite(iso)) {
    return iso > 1e12 ? iso : iso * 1000;
  }
  if (!iso || typeof iso !== 'string') return NaN;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function granularityToBiQuoteTimeframe(input: number | string): BiQuoteTimeframe | null {
  if (typeof input === 'number') {
    if (input === 60) return '1m';
    if (input === 300) return '5m';
    if (input === 900) return '15m';
    if (input === 1800) return '30m';
    if (input === 3600) return '1h';
    if (input === 14400) return '4h';
    if (input === 86400) return '1d';
    return null;
  }
  const clean = input.trim().toLowerCase();
  if (clean === '1m' || clean === 'm1' || clean === '60') return '1m';
  if (clean === '5m' || clean === 'm5' || clean === '300') return '5m';
  if (clean === '15m' || clean === 'm15' || clean === '900') return '15m';
  if (clean === '30m' || clean === 'm30' || clean === '1800') return '30m';
  if (clean === '1h' || clean === 'h1' || clean === '60m' || clean === '3600') return '1h';
  if (clean === '4h' || clean === 'h4' || clean === '240m' || clean === '14400') return '4h';
  if (clean === '1d' || clean === 'd1' || clean === '86400') return '1d';
  return null;
}

function isWeekendMarketClosure(ms: number): boolean {
  const d = new Date(ms);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  return (day === 5 && hour >= 21) || day === 6 || (day === 0 && hour < 22);
}

/**
 * Computes missing intervals between consecutive candles in a chronologically sorted series.
 * Does NOT fabricate missing candles; purely reports gaps.
 */
function detectMissingIntervals(
  candles: NormalizedCandle[],
  intervalSec: number,
  isCrypto: boolean
): { count: number; sample: string[] } {
  if (candles.length < 2 || intervalSec <= 0) return { count: 0, sample: [] };
  const intervalMs = intervalSec * 1000;
  let missingCount = 0;
  const sample: string[] = [];

  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    const delta = curr.openTimeUtcMs - prev.openTimeUtcMs;
    if (delta > intervalMs * 1.5) {
      // For FX/Metals/Indices, ignore normal weekend FX closure gaps
      if (!isCrypto && (isWeekendMarketClosure(prev.openTimeUtcMs) || isWeekendMarketClosure(prev.openTimeUtcMs + intervalMs))) {
        continue;
      }
      const stepGaps = Math.max(0, Math.round(delta / intervalMs) - 1);
      if (stepGaps > 0) {
        missingCount += stepGaps;
        if (sample.length < 5) {
          sample.push(`${prev.openTimeIso} -> ${curr.openTimeIso} (${stepGaps} missing)`);
        }
      }
    }
  }

  return { count: missingCount, sample };
}

/**
 * Normalizes a raw BiQuote tick/quote payload into `NormalizedQuote`.
 * Strictly uses `timestamp` (UTC) — NEVER MT server `time`.
 * Returns null if bid/ask/mid are completely invalid.
 */
export function normalizeBiQuoteQuote(
  raw: any,
  displaySymbol?: string,
  nowMs: number = Date.now()
): NormalizedQuote | null {
  if (!raw || typeof raw !== 'object' || typeof raw.symbol !== 'string') return null;

  const bid = Number(raw.bid);
  const ask = Number(raw.ask);
  const rawMid = Number(raw.mid);
  const rawLast = Number(raw.last);

  const hasValidBidAsk = Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0;
  const mid =
    Number.isFinite(rawMid) && rawMid > 0
      ? rawMid
      : hasValidBidAsk
        ? (bid + ask) / 2
        : Number.isFinite(rawLast) && rawLast > 0
          ? rawLast
          : NaN;

  if (!Number.isFinite(mid) || mid <= 0) return null;

  const finalBid = Number.isFinite(bid) && bid > 0 ? bid : mid;
  const finalAsk = Number.isFinite(ask) && ask > 0 ? ask : mid;
  const spread =
    Number.isFinite(Number(raw.spread)) && Number(raw.spread) >= 0
      ? Number(raw.spread)
      : Math.max(0, finalAsk - finalBid);

  // Always prefer UTC `timestamp` or `lastQuoteAt`, never MT5 `time`
  const parsedTs = parseUtcIsoMs(raw.timestamp || raw.lastQuoteAt);
  const timestampUtcMs = Number.isFinite(parsedTs) ? parsedTs : nowMs;
  const quoteAgeSeconds =
    typeof raw.quoteAgeSeconds === 'number' && Number.isFinite(raw.quoteAgeSeconds)
      ? Math.max(0, raw.quoteAgeSeconds)
      : Math.max(0, Math.round((nowMs - timestampUtcMs) / 1000));

  const marketState = typeof raw.marketState === 'string' ? raw.marketState.toLowerCase() : undefined;
  const isClosed = marketState === 'closed' || marketState === 'halt';
  const stale = raw.stale === true || (!isClosed && quoteAgeSeconds > 45);
  const freshness: MarketFreshness = isClosed
    ? 'MARKET_CLOSED'
    : stale
      ? 'STALE'
      : 'FRESH';

  const dirRaw = typeof raw.direction === 'string' ? raw.direction.toUpperCase() : 'FLAT';
  const direction: 'UP' | 'DOWN' | 'FLAT' =
    dirRaw === 'UP' || dirRaw === 'DOWN' ? dirRaw : 'FLAT';

  return {
    symbol: displaySymbol || raw.symbol,
    providerSymbol: raw.symbol,
    source: 'BiQuote',
    brokerSource: typeof raw.source === 'string' ? raw.source : undefined,
    bid: finalBid,
    ask: finalAsk,
    mid,
    spread,
    open: Number.isFinite(Number(raw.open)) && Number(raw.open) > 0 ? Number(raw.open) : undefined,
    high: Number.isFinite(Number(raw.high)) && Number(raw.high) > 0 ? Number(raw.high) : undefined,
    low: Number.isFinite(Number(raw.low)) && Number(raw.low) > 0 ? Number(raw.low) : undefined,
    close: mid,
    volume: Number.isFinite(Number(raw.volume)) && Number(raw.volume) > 0 ? Number(raw.volume) : undefined,
    dayDiffPercent: Number.isFinite(Number(raw.dayDiffPercent)) ? Number(raw.dayDiffPercent) : undefined,
    direction,
    timestampUtcMs,
    timestampIso: new Date(timestampUtcMs).toISOString(),
    marketState,
    stale,
    quoteAgeSeconds,
    freshness,
    raw,
  };
}

/**
 * Normalizes raw BiQuote OHLC bars (`GET /api/{symbol}/ohlc`) into a validated,
 * deduplicated, chronologically sorted ascending UTC `NormalizedCandleSeries`.
 */
export function normalizeBiQuoteOhlcSeries(
  rawBars: any[],
  displaySymbol: string,
  biquoteSymbol: string,
  timeframe: BiQuoteTimeframe,
  requestedCount: number,
  rawResponse?: unknown
): NormalizedCandleSeries {
  const intervalSec = TIMEFRAME_SECONDS[timeframe];
  const byBucketMs = new Map<number, NormalizedCandle>();

  if (Array.isArray(rawBars)) {
    for (const bar of rawBars) {
      if (!bar || typeof bar !== 'object') continue;
      const openTimeMs = parseUtcIsoMs(bar.openTime);
      const open = Number(bar.open);
      const high = Number(bar.high);
      const low = Number(bar.low);
      const close = Number(bar.close);
      const volume = Number(bar.volume ?? 0);
      const tickVolume = Number(bar.tickVolume ?? bar.tick_volume ?? volume ?? 0);

      if (
        !Number.isFinite(openTimeMs) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        open <= 0 ||
        high <= 0 ||
        low <= 0 ||
        close <= 0 ||
        high < low
      ) {
        continue; // Reject malformed candle without guessing
      }

      const candidate: NormalizedCandle = {
        openTimeUtcMs: openTimeMs,
        openTimeIso: new Date(openTimeMs).toISOString(),
        epoch: Math.floor(openTimeMs / 1000),
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
        tickVolume: Number.isFinite(tickVolume) && tickVolume >= 0 ? tickVolume : 0,
        isOpen: Boolean(bar.isOpen),
        timeframe,
        source: 'BiQuote',
      };

      const existing = byBucketMs.get(openTimeMs);
      // Prefer finalized (closed) bar if duplicate timestamp arrives, else latest
      if (!existing || (existing.isOpen && !candidate.isOpen)) {
        byBucketMs.set(openTimeMs, candidate);
      }
    }
  }

  const candles = Array.from(byBucketMs.values()).sort(
    (a, b) => a.openTimeUtcMs - b.openTimeUtcMs
  );
  const closedCandles = candles.filter((c) => !c.isOpen);
  const openBars = candles.filter((c) => c.isOpen);
  const formingCandle = openBars.length > 0 ? openBars[openBars.length - 1] : null;

  const isCrypto =
    biquoteSymbol.includes('BTC') ||
    biquoteSymbol.includes('ETH') ||
    biquoteSymbol.includes('SOL') ||
    biquoteSymbol.includes('LTC') ||
    biquoteSymbol.includes('XRP') ||
    biquoteSymbol.includes('BNB');

  const gaps = detectMissingIntervals(candles, intervalSec, isCrypto);
  const rollingMax = BIQUOTE_DOCUMENTED_ROLLING_LIMITS[timeframe];
  const insufficientHistory = candles.length < requestedCount;
  const insufficientForEma200 = closedCandles.length < 200;
  const nowMs = Date.now();

  return {
    symbol: displaySymbol,
    providerSymbol: biquoteSymbol,
    timeframe,
    intervalSec,
    source: 'BiQuote',
    candles,
    closedCandles,
    formingCandle,
    requestedCount,
    actualCount: candles.length,
    closedCount: closedCandles.length,
    rollingWindowMax: rollingMax,
    insufficientHistory,
    insufficientForEma200,
    missingIntervalsCount: gaps.count,
    missingIntervalsSample: gaps.sample,
    fetchedAtUtcMs: nowMs,
    fetchedAtIso: new Date(nowMs).toISOString(),
    raw: rawResponse,
  };
}

/**
 * Normalizes Deriv / cTrader candles into the exact same canonical format.
 * Never mixes candles from different providers.
 */
export function normalizeExternalCandleSeries(
  rawCandles: any[],
  displaySymbol: string,
  providerSymbol: string,
  timeframe: string,
  intervalSec: number,
  source: 'Deriv' | 'cTrader',
  requestedCount: number,
  rawResponse?: unknown
): NormalizedCandleSeries {
  const byBucketMs = new Map<number, NormalizedCandle>();

  if (Array.isArray(rawCandles)) {
    for (const c of rawCandles) {
      if (!c || typeof c !== 'object') continue;
      const openTimeMs = c.epoch !== undefined
        ? parseUtcIsoMs(Number(c.epoch))
        : parseUtcIsoMs(c.datetime || c.openTime);
      const open = Number(c.open);
      const high = Number(c.high);
      const low = Number(c.low);
      const close = Number(c.close);
      const volume = Number(c.volume ?? 0);
      const tickVolume = Number(c.tick_volume ?? c.tickVolume ?? volume ?? 0);

      if (
        !Number.isFinite(openTimeMs) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        open <= 0 ||
        high <= 0 ||
        low <= 0 ||
        close <= 0 ||
        high < low
      ) {
        continue;
      }

      byBucketMs.set(openTimeMs, {
        openTimeUtcMs: openTimeMs,
        openTimeIso: new Date(openTimeMs).toISOString(),
        epoch: Math.floor(openTimeMs / 1000),
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
        tickVolume: Number.isFinite(tickVolume) && tickVolume >= 0 ? tickVolume : 0,
        isOpen: Boolean(c.isOpen),
        timeframe,
        source,
      });
    }
  }

  const candles = Array.from(byBucketMs.values()).sort(
    (a, b) => a.openTimeUtcMs - b.openTimeUtcMs
  );
  const closedCandles = candles.filter((c) => !c.isOpen);
  const formingCandle = candles.find((c) => c.isOpen) ?? null;
  const isCrypto = providerSymbol.toUpperCase().includes('BTC') || providerSymbol.toUpperCase().includes('ETH');
  const gaps = detectMissingIntervals(candles, intervalSec, isCrypto);
  const nowMs = Date.now();

  return {
    symbol: displaySymbol,
    providerSymbol,
    timeframe,
    intervalSec,
    source,
    candles,
    closedCandles,
    formingCandle,
    requestedCount,
    actualCount: candles.length,
    closedCount: closedCandles.length,
    insufficientHistory: candles.length < requestedCount,
    insufficientForEma200: closedCandles.length < 200,
    missingIntervalsCount: gaps.count,
    missingIntervalsSample: gaps.sample,
    fetchedAtUtcMs: nowMs,
    fetchedAtIso: new Date(nowMs).toISOString(),
    raw: rawResponse,
  };
}
