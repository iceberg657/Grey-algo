/**
 * Canonical Quantitative Analytics Foundation
 *
 * Standardized, shared pure computation layer across all scanners, quant engines,
 * backend setup planners, AI prompts, and UI components:
 * 1. Trend Detection: 200 EMA across timeframes (with safe handling when < 200 bars)
 * 2. Momentum & Volatility: Wilder RSI(14), ATR(14), and Conditional Volume Analysis
 *    (strictly gating volume logic on genuine feed telemetry — zero fabricated volume)
 * 3. Price Action & Market Structure: Swing Highs/Lows, BOS, CHoCH, Liquidity Sweeps
 */

export interface CandleLike {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
  tick_volume?: number | null;
  tickVolume?: number | null;
  epoch?: number;
  time?: number;
  timestamp?: number | Date | string;
}

export interface VolumeAvailabilityResult {
  available: boolean;
  source: 'EXCHANGE_VOLUME' | 'TICK_VOLUME' | 'L2_DEPTH' | 'NONE';
  reason: string;
  avgVolume20: number | null;
  latestVolume: number | null;
  rvol: number | null;
  volumeTrend: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
}

export interface Ema200Evaluation {
  ema200: number | null;
  ema200Prev: number | null;
  ema100: number | null;
  ema100Prev: number | null;
  ema100Relation: 'ABOVE' | 'BELOW' | 'AT_EMA';
  ema100Slope: 'RISING' | 'FALLING' | 'FLAT';
  ema50: number | null;
  ema20: number | null;
  emaStackBias: 'BULLISH_STACK' | 'BEARISH_STACK' | 'MIXED';
  isTrue200EMA: boolean;
  barsEvaluated: number;
  currentPrice: number;
  priceRelation: 'ABOVE' | 'BELOW' | 'AT_EMA';
  distancePct: number;
  slopePct: number;
  slopeDirection: 'RISING' | 'FALLING' | 'FLAT';
  trendBias: 'BULLISH' | 'BEARISH' | 'RANGING';
  htfEma200?: number | null;
  htfTrendBias?: 'BULLISH' | 'BEARISH' | 'RANGING' | 'UNAVAILABLE';
  confirmEma200?: number | null;
  confirmTrendBias?: 'BULLISH' | 'BEARISH' | 'RANGING' | 'UNAVAILABLE';
  mtfAligned: boolean;
  alignmentSummary: string;
}

export interface RsiAtrResult {
  rsi14: number;
  prevRsi14: number;
  rsiSeries: number[];
  rsiState: 'OVERBOUGHT' | 'BULLISH_MOMENTUM' | 'NEUTRAL' | 'BEARISH_MOMENTUM' | 'OVERSOLD';
  atr14: number;
  atrPct: number;
  atrSeries: number[];
  volatilityRegime: 'HIGH_VOLATILITY' | 'NORMAL_VOLATILITY' | 'LOW_VOLATILITY';
}

export interface SwingPoint {
  index: number;
  price: number;
  time: number;
}

export interface StructuralBreakEvent {
  detected: boolean;
  direction: 'BULLISH' | 'BEARISH' | 'NONE';
  level: number | null;
  barIndex: number;
  label: string;
}

export interface LiquiditySweepEvent {
  detected: boolean;
  type: 'BSL_SWEEP' | 'SSL_SWEEP' | 'NONE';
  sweptLevel: number | null;
  barIndex: number;
  reclaimed: boolean;
  label: string;
}

export interface MarketStructureMetrics {
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
  lastSwingHigh: number | null;
  prevSwingHigh: number | null;
  lastSwingLow: number | null;
  prevSwingLow: number | null;
  swingRegime: 'HH/HL UPTREND' | 'LH/LL DOWNTREND' | 'CONSOLIDATION';
  bos: StructuralBreakEvent;
  choch: StructuralBreakEvent;
  liquiditySweep: LiquiditySweepEvent;
  latestEventLabel: string;
}

export interface FullTechnicalFoundation {
  ema200: Ema200Evaluation;
  momentum: RsiAtrResult;
  volume: VolumeAvailabilityResult;
  volumeAvailable: boolean;
  structure: MarketStructureMetrics;
}

/**
 * Extracts raw numeric volume from a candle without fabricating default numbers.
 */
export function extractRawCandleVolume(candle: CandleLike | undefined | null): number {
  if (!candle) return 0;
  const raw = candle.volume ?? candle.tick_volume ?? candle.tickVolume ?? 0;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * Detects whether candles contain genuine market volume telemetry.
 * Rejects empty/zero feeds and constant synthetic padding (e.g., every candle padded to `1` or `10` or `100`).
 */
export function detectRealVolumeAvailability(
  candles: CandleLike[],
  options?: { isRealL2Active?: boolean }
): VolumeAvailabilityResult {
  if (!Array.isArray(candles) || candles.length < 5) {
    if (options?.isRealL2Active) {
      return {
        available: true,
        source: 'L2_DEPTH',
        reason: 'Live Level 2 orderbook depth telemetry active',
        avgVolume20: null,
        latestVolume: null,
        rvol: null,
        volumeTrend: 'FLAT',
      };
    }
    return {
      available: false,
      source: 'NONE',
      reason: 'Insufficient bars for volume telemetry',
      avgVolume20: null,
      latestVolume: null,
      rvol: null,
      volumeTrend: 'UNAVAILABLE',
    };
  }

  const recent = candles.slice(-Math.min(50, candles.length));
  const vols = recent.map(extractRawCandleVolume);
  const positiveVols = vols.filter((v) => v > 0);
  const positiveRatio = positiveVols.length / vols.length;

  // Check if feed explicitly provides tick_volume vs exchange volume
  const hasExchangeVol = recent.some((c) => Number(c.volume) > 0);
  const hasTickVol = recent.some((c) => Number(c.tick_volume ?? c.tickVolume) > 0);

  if (positiveRatio < 0.3 || positiveVols.length < 3) {
    if (options?.isRealL2Active) {
      return {
        available: true,
        source: 'L2_DEPTH',
        reason: 'Real Level 2 orderbook depth active (OHLC candle volume absent)',
        avgVolume20: null,
        latestVolume: null,
        rvol: null,
        volumeTrend: 'FLAT',
      };
    }
    return {
      available: false,
      source: 'NONE',
      reason: 'Volume data unavailable on this market feed (zero/empty volume bars)',
      avgVolume20: null,
      latestVolume: null,
      rvol: null,
      volumeTrend: 'UNAVAILABLE',
    };
  }

  // Constant synthetic-fill detector: if every positive volume equals the exact same placeholder
  // (e.g., all 1, all 10, all 50, all 100), it is fake padding rather than genuine telemetry.
  const distinctPositive = new Set(positiveVols.map((v) => Number(v.toFixed(6))));
  const meanPos = positiveVols.reduce((a, b) => a + b, 0) / positiveVols.length;
  const variancePos =
    positiveVols.reduce((acc, v) => acc + Math.pow(v - meanPos, 2), 0) / positiveVols.length;
  const isConstantSyntheticPadding = distinctPositive.size <= 1 || variancePos === 0;

  if (isConstantSyntheticPadding) {
    if (options?.isRealL2Active) {
      return {
        available: true,
        source: 'L2_DEPTH',
        reason: 'Live Level 2 orderbook depth telemetry active',
        avgVolume20: null,
        latestVolume: null,
        rvol: null,
        volumeTrend: 'FLAT',
      };
    }
    return {
      available: false,
      source: 'NONE',
      reason: 'Volume data unavailable (feed uses uniform constant placeholder bars)',
      avgVolume20: null,
      latestVolume: null,
      rvol: null,
      volumeTrend: 'UNAVAILABLE',
    };
  }

  const window20 = vols.slice(-Math.min(20, vols.length));
  const avgVolume20 = window20.reduce((a, b) => a + b, 0) / window20.length;
  const latestVolume = vols[vols.length - 1];
  const rvol = avgVolume20 > 0 ? Number((latestVolume / avgVolume20).toFixed(2)) : 1;

  const last5 = vols.slice(-Math.min(5, vols.length));
  const prior15 = vols.slice(-Math.min(20, vols.length), -Math.min(5, vols.length));
  const avg5 = last5.reduce((a, b) => a + b, 0) / last5.length;
  const avgPrior = prior15.length > 0 ? prior15.reduce((a, b) => a + b, 0) / prior15.length : avgVolume20;

  let volumeTrend: VolumeAvailabilityResult['volumeTrend'] = 'FLAT';
  if (avgPrior > 0) {
    if (avg5 >= avgPrior * 1.15) volumeTrend = 'RISING';
    else if (avg5 <= avgPrior * 0.85) volumeTrend = 'FALLING';
  }

  return {
    available: true,
    source: hasExchangeVol ? 'EXCHANGE_VOLUME' : hasTickVol ? 'TICK_VOLUME' : 'EXCHANGE_VOLUME',
    reason: hasExchangeVol
      ? 'Real exchange volume telemetry active'
      : 'Real broker tick-volume telemetry active',
    avgVolume20: Number(avgVolume20.toFixed(2)),
    latestVolume: Number(latestVolume.toFixed(2)),
    rvol,
    volumeTrend,
  };
}

/**
 * Computes aligned EMA array over `values` where output index `i` matches input index `i`.
 * Uses SMA seed over `effectivePeriod = Math.min(period, values.length)`.
 */
export function computeAlignedEMA(values: number[], period: number): {
  series: number[];
  isExactPeriod: boolean;
  periodUsed: number;
} {
  if (!Array.isArray(values) || values.length === 0) {
    return { series: [], isExactPeriod: false, periodUsed: 0 };
  }

  const isExactPeriod = values.length >= period;
  const periodUsed = Math.max(1, Math.min(period, values.length));
  const k = 2 / (periodUsed + 1);
  const series = new Array<number>(values.length);

  let seedSum = 0;
  for (let i = 0; i < periodUsed; i++) {
    seedSum += values[i];
    series[i] = seedSum / (i + 1);
  }

  let ema = seedSum / periodUsed;
  series[periodUsed - 1] = ema;

  for (let i = periodUsed; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    series[i] = ema;
  }

  return { series, isExactPeriod, periodUsed };
}

function computeSimpleAtr(candles: CandleLike[], period: number = 14): number {
  if (!Array.isArray(candles) || candles.length < 3) return 0;
  const start = Math.max(1, candles.length - period);
  let sum = 0;
  let count = 0;
  for (let i = start; i < candles.length; i++) {
    const h = Number(candles[i].high);
    const l = Number(candles[i].low);
    const pc = Number(candles[i - 1].close);
    if (Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(pc)) {
      sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

function classifySingleTfEma200(candles?: CandleLike[]): {
  ema200: number | null;
  ema200Prev: number | null;
  ema100: number | null;
  ema100Prev: number | null;
  ema100Relation: 'ABOVE' | 'BELOW' | 'AT_EMA';
  ema100Slope: 'RISING' | 'FALLING' | 'FLAT';
  isTrue200EMA: boolean;
  slopePct: number;
  slopeDirection: 'RISING' | 'FALLING' | 'FLAT';
  priceRelation: 'ABOVE' | 'BELOW' | 'AT_EMA';
  distancePct: number;
  trendBias: 'BULLISH' | 'BEARISH' | 'RANGING';
} {
  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      ema200: null,
      ema200Prev: null,
      ema100: null,
      ema100Prev: null,
      ema100Relation: 'AT_EMA',
      ema100Slope: 'FLAT',
      isTrue200EMA: false,
      slopePct: 0,
      slopeDirection: 'FLAT',
      priceRelation: 'AT_EMA',
      distancePct: 0,
      trendBias: 'RANGING',
    };
  }

  const ordered = [...candles].sort((a, b) => {
    const ta = Number(a?.epoch ?? a?.time ?? 0);
    const tb = Number(b?.epoch ?? b?.time ?? 0);
    return ta && tb ? ta - tb : 0;
  });

  const closes = ordered.map((c) => Number(c.close)).filter((v) => Number.isFinite(v));
  if (closes.length === 0) {
    return {
      ema200: null,
      ema200Prev: null,
      ema100: null,
      ema100Prev: null,
      ema100Relation: 'AT_EMA',
      ema100Slope: 'FLAT',
      isTrue200EMA: false,
      slopePct: 0,
      slopeDirection: 'FLAT',
      priceRelation: 'AT_EMA',
      distancePct: 0,
      trendBias: 'RANGING',
    };
  }

  const currentPrice = closes[closes.length - 1];
  const atr = computeSimpleAtr(ordered, 14);
  const { series, isExactPeriod } = computeAlignedEMA(closes, 200);
  const { series: series100 } = computeAlignedEMA(closes, 100);

  const ema200 = series[series.length - 1] ?? currentPrice;
  const lookbackBars = Math.min(12, Math.max(1, series.length - 1));
  const lookbackIdx = Math.max(0, series.length - 1 - lookbackBars);
  const ema200Prev = series[lookbackIdx] ?? ema200;

  const ema100 = series100[series100.length - 1] ?? currentPrice;
  const lookbackIdx100 = Math.max(0, series100.length - 1 - lookbackBars);
  const ema100Prev = series100[lookbackIdx100] ?? ema100;

  const slopePct = ema200Prev > 0 ? ((ema200 - ema200Prev) / ema200Prev) * 100 : 0;
  const distancePct = ema200 > 0 ? ((currentPrice - ema200) / ema200) * 100 : 0;
  const slope100Pct = ema100Prev > 0 ? ((ema100 - ema100Prev) / ema100Prev) * 100 : 0;
  const dist100Pct = ema100 > 0 ? ((currentPrice - ema100) / ema100) * 100 : 0;

  // ATR-normalized slope threshold prevents false FLAT/opposite readings across low-vol FX and high-vol Crypto
  const slopeThreshold200 = atr > 0 ? Math.max(atr * 0.06, ema200Prev * 0.00003) : ema200Prev * 0.00004;
  const ema200Delta = ema200 - ema200Prev;
  const slopeDirection: 'RISING' | 'FALLING' | 'FLAT' =
    ema200Delta > slopeThreshold200 || slopePct > 0.008
      ? 'RISING'
      : ema200Delta < -slopeThreshold200 || slopePct < -0.008
        ? 'FALLING'
        : 'FLAT';

  const slopeThreshold100 = atr > 0 ? Math.max(atr * 0.08, ema100Prev * 0.00004) : ema100Prev * 0.00005;
  const ema100Delta = ema100 - ema100Prev;
  const ema100Slope: 'RISING' | 'FALLING' | 'FLAT' =
    ema100Delta > slopeThreshold100 || slope100Pct > 0.01
      ? 'RISING'
      : ema100Delta < -slopeThreshold100 || slope100Pct < -0.01
        ? 'FALLING'
        : 'FLAT';

  const priceRelation: 'ABOVE' | 'BELOW' | 'AT_EMA' =
    distancePct > 0.015 ? 'ABOVE' : distancePct < -0.015 ? 'BELOW' : 'AT_EMA';
  const ema100Relation: 'ABOVE' | 'BELOW' | 'AT_EMA' =
    dist100Pct > 0.015 ? 'ABOVE' : dist100Pct < -0.015 ? 'BELOW' : 'AT_EMA';

  // Composite EMA 100 + EMA 200 bias so sloping EMAs are never contradicted
  let bullPts = 0;
  let bearPts = 0;
  if (currentPrice >= ema200) bullPts += 2; else bearPts += 2;
  if (slopeDirection === 'RISING') bullPts += 1.5; else if (slopeDirection === 'FALLING') bearPts += 1.5;
  if (currentPrice >= ema100) bullPts += 1.5; else bearPts += 1.5;
  if (ema100Slope === 'RISING') bullPts += 1.5; else if (ema100Slope === 'FALLING') bearPts += 1.5;
  if (ema100 > ema200) bullPts += 1; else if (ema100 < ema200) bearPts += 1;

  let trendBias: 'BULLISH' | 'BEARISH' | 'RANGING' = 'RANGING';
  if (currentPrice >= ema200 && slopeDirection === 'RISING' && (currentPrice >= ema100 || ema100Slope !== 'FALLING')) {
    trendBias = 'BULLISH';
  } else if (currentPrice < ema200 && slopeDirection === 'FALLING' && (currentPrice < ema100 || ema100Slope !== 'RISING')) {
    trendBias = 'BEARISH';
  } else if (Math.abs(bullPts - bearPts) < 1 && slopeDirection === 'FLAT' && ema100Slope === 'FLAT') {
    trendBias = 'RANGING';
  } else {
    trendBias = bullPts >= bearPts ? 'BULLISH' : 'BEARISH';
  }

  return {
    ema200,
    ema200Prev,
    ema100,
    ema100Prev,
    ema100Relation,
    ema100Slope,
    isTrue200EMA: isExactPeriod,
    slopePct: Number(slopePct.toFixed(4)),
    slopeDirection,
    priceRelation,
    distancePct: Number(distancePct.toFixed(3)),
    trendBias,
  };
}

/**
 * Evaluates 100 & 200 EMA trend detection across primary, confirmation, and higher timeframes.
 * Uses strict 200 EMA anchor whenever >= 200 bars exist and flags exactness otherwise.
 */
export function evaluateEma200Trend(
  candles: CandleLike[],
  confirmCandles?: CandleLike[],
  htfCandles?: CandleLike[]
): Ema200Evaluation {
  const ordered = Array.isArray(candles)
    ? [...candles].sort((a, b) => {
        const ta = Number(a?.epoch ?? a?.time ?? 0);
        const tb = Number(b?.epoch ?? b?.time ?? 0);
        return ta && tb ? ta - tb : 0;
      })
    : [];
  const closes = ordered.map((c) => Number(c.close)).filter((v) => Number.isFinite(v));
  const currentPrice = closes.length > 0 ? closes[closes.length - 1] : 0;

  const primary = classifySingleTfEma200(ordered);
  const ema50Res = computeAlignedEMA(closes, 50);
  const ema20Res = computeAlignedEMA(closes, 20);
  const ema50 = ema50Res.series.length > 0 ? ema50Res.series[ema50Res.series.length - 1] : null;
  const ema20 = ema20Res.series.length > 0 ? ema20Res.series[ema20Res.series.length - 1] : null;

  let emaStackBias: 'BULLISH_STACK' | 'BEARISH_STACK' | 'MIXED' = 'MIXED';
  if (ema50 !== null && primary.ema100 !== null && primary.ema200 !== null) {
    if (ema50 > primary.ema100 && primary.ema100 > primary.ema200 && currentPrice >= primary.ema100) {
      emaStackBias = 'BULLISH_STACK';
    } else if (ema50 < primary.ema100 && primary.ema100 < primary.ema200 && currentPrice <= primary.ema100) {
      emaStackBias = 'BEARISH_STACK';
    }
  }

  const confirmEval = confirmCandles && confirmCandles.length >= 20 ? classifySingleTfEma200(confirmCandles) : null;
  const htfEval = htfCandles && htfCandles.length >= 20 ? classifySingleTfEma200(htfCandles) : null;

  const confirmTrendBias = confirmEval ? confirmEval.trendBias : 'UNAVAILABLE';
  const htfTrendBias = htfEval ? htfEval.trendBias : 'UNAVAILABLE';

  const activeBiases = [primary.trendBias, confirmEval?.trendBias, htfEval?.trendBias].filter(
    (b): b is 'BULLISH' | 'BEARISH' | 'RANGING' => Boolean(b && b !== 'RANGING')
  );
  const bullVotes = activeBiases.filter((b) => b === 'BULLISH').length;
  const bearVotes = activeBiases.filter((b) => b === 'BEARISH').length;

  let mtfAligned = true;
  if (confirmEval && htfEval) {
    mtfAligned =
      primary.trendBias === confirmEval.trendBias &&
      primary.trendBias === htfEval.trendBias &&
      primary.trendBias !== 'RANGING';
  } else if (htfEval) {
    mtfAligned = primary.trendBias === htfEval.trendBias && primary.trendBias !== 'RANGING';
  } else if (confirmEval) {
    mtfAligned = primary.trendBias === confirmEval.trendBias && primary.trendBias !== 'RANGING';
  } else {
    mtfAligned = primary.trendBias !== 'RANGING';
  }

  let alignmentSummary = `${primary.trendBias} (${primary.priceRelation} 200 EMA${primary.isTrue200EMA ? '' : '*'}, ${emaStackBias.replace('_', ' ')})`;
  if (htfEval && confirmEval) {
    if (mtfAligned) {
      alignmentSummary = `Full MTF ${primary.trendBias} alignment across 100/200 EMA (${emaStackBias.replace('_', ' ')})`;
    } else if (bullVotes > 0 && bearVotes > 0) {
      alignmentSummary = `Mixed MTF 100/200 EMA: Entry=${primary.trendBias}, Confirm=${confirmEval.trendBias}, HTF=${htfEval.trendBias}`;
    }
  }

  return {
    ema200: primary.ema200,
    ema200Prev: primary.ema200Prev,
    ema100: primary.ema100,
    ema100Prev: primary.ema100Prev,
    ema100Relation: primary.ema100Relation,
    ema100Slope: primary.ema100Slope,
    ema50,
    ema20,
    emaStackBias,
    isTrue200EMA: primary.isTrue200EMA,
    barsEvaluated: closes.length,
    currentPrice,
    priceRelation: primary.priceRelation,
    distancePct: primary.distancePct,
    slopePct: primary.slopePct,
    slopeDirection: primary.slopeDirection,
    trendBias: primary.trendBias,
    htfEma200: htfEval?.ema200 ?? null,
    htfTrendBias,
    confirmEma200: confirmEval?.ema200 ?? null,
    confirmTrendBias,
    mtfAligned,
    alignmentSummary,
  };
}

/**
 * Computes Wilder-smoothed RSI(14) and ATR(14) safely for any candle array length.
 */
export function computeRsiAndAtr(candles: CandleLike[], period: number = 14): RsiAtrResult {
  if (!Array.isArray(candles) || candles.length < 3) {
    return {
      rsi14: 50,
      prevRsi14: 50,
      rsiSeries: [],
      rsiState: 'NEUTRAL',
      atr14: 0,
      atrPct: 0,
      atrSeries: [],
      volatilityRegime: 'NORMAL_VOLATILITY',
    };
  }

  const closes = candles.map((c) => Number(c.close));
  const highs = candles.map((c) => Number(c.high));
  const lows = candles.map((c) => Number(c.low));
  const effectivePeriod = Math.max(2, Math.min(period, candles.length - 1));

  // RSI (Wilder)
  const rsiSeries: number[] = [];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= effectivePeriod; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= effectivePeriod;
  avgLoss /= effectivePeriod;
  const firstRs = avgLoss === 0 ? (avgGain === 0 ? 1 : 100) : avgGain / avgLoss;
  rsiSeries.push(avgLoss === 0 && avgGain === 0 ? 50 : 100 - 100 / (1 + firstRs));

  for (let i = effectivePeriod + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (effectivePeriod - 1) + gain) / effectivePeriod;
    avgLoss = (avgLoss * (effectivePeriod - 1) + loss) / effectivePeriod;
    const rs = avgLoss === 0 ? (avgGain === 0 ? 1 : 100) : avgGain / avgLoss;
    rsiSeries.push(avgLoss === 0 && avgGain === 0 ? 50 : 100 - 100 / (1 + rs));
  }

  const rsi14 = Number((rsiSeries[rsiSeries.length - 1] ?? 50).toFixed(2));
  const prevRsi14 = Number((rsiSeries[rsiSeries.length - 2] ?? rsi14).toFixed(2));

  let rsiState: RsiAtrResult['rsiState'] = 'NEUTRAL';
  if (rsi14 >= 70) rsiState = 'OVERBOUGHT';
  else if (rsi14 <= 30) rsiState = 'OVERSOLD';
  else if (rsi14 > 55) rsiState = 'BULLISH_MOMENTUM';
  else if (rsi14 < 45) rsiState = 'BEARISH_MOMENTUM';

  // ATR (Wilder True Range)
  const trSeries: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    trSeries.push(Number.isFinite(tr) ? tr : 0);
  }

  const atrSeries: number[] = [];
  if (trSeries.length > 0) {
    const atrPeriod = Math.min(effectivePeriod, trSeries.length);
    let atrVal = trSeries.slice(0, atrPeriod).reduce((a, b) => a + b, 0) / atrPeriod;
    atrSeries.push(atrVal);
    for (let i = atrPeriod; i < trSeries.length; i++) {
      atrVal = (atrVal * (atrPeriod - 1) + trSeries[i]) / atrPeriod;
      atrSeries.push(atrVal);
    }
  }

  const lastClose = closes[closes.length - 1] || 1;
  const atr14 = atrSeries.length > 0 ? atrSeries[atrSeries.length - 1] : 0;
  const atrPct = lastClose > 0 ? Number(((atr14 / lastClose) * 100).toFixed(4)) : 0;

  let volatilityRegime: RsiAtrResult['volatilityRegime'] = 'NORMAL_VOLATILITY';
  if (atrSeries.length >= 10) {
    const baselineSlice = atrSeries.slice(-Math.min(50, atrSeries.length));
    const avgAtr = baselineSlice.reduce((a, b) => a + b, 0) / baselineSlice.length;
    if (avgAtr > 0) {
      if (atr14 >= avgAtr * 1.25) volatilityRegime = 'HIGH_VOLATILITY';
      else if (atr14 <= avgAtr * 0.78) volatilityRegime = 'LOW_VOLATILITY';
    }
  }

  return {
    rsi14,
    prevRsi14,
    rsiSeries,
    rsiState,
    atr14,
    atrPct,
    atrSeries,
    volatilityRegime,
  };
}

/**
 * Pure Price Action Market Structure analyzer:
 * Detects fractal Swing Highs / Swing Lows, Break of Structure (BOS),
 * Change of Character (CHoCH), and Buy-Side / Sell-Side Liquidity Sweeps.
 */
export function detectMarketStructureMetrics(
  candles: CandleLike[],
  swingRadius: number = 2
): MarketStructureMetrics {
  if (!Array.isArray(candles) || candles.length < 10) {
    return {
      swingHighs: [],
      swingLows: [],
      lastSwingHigh: null,
      prevSwingHigh: null,
      lastSwingLow: null,
      prevSwingLow: null,
      swingRegime: 'CONSOLIDATION',
      bos: { detected: false, direction: 'NONE', level: null, barIndex: -1, label: 'None' },
      choch: { detected: false, direction: 'NONE', level: null, barIndex: -1, label: 'None' },
      liquiditySweep: { detected: false, type: 'NONE', sweptLevel: null, barIndex: -1, reclaimed: false, label: 'None' },
      latestEventLabel: 'CONSOLIDATION',
    };
  }

  const radius = Math.max(2, Math.min(4, swingRadius));
  const swingHighs: SwingPoint[] = [];
  const swingLows: SwingPoint[] = [];

  for (let i = radius; i < candles.length - radius; i++) {
    const h = Number(candles[i].high);
    const l = Number(candles[i].low);
    const t = Number(candles[i].epoch ?? candles[i].time ?? i);

    let isHigh = true;
    let isLow = true;
    for (let k = i - radius; k <= i + radius; k++) {
      if (k === i) continue;
      if (Number(candles[k].high) > h) isHigh = false;
      if (Number(candles[k].low) < l) isLow = false;
    }

    if (isHigh) {
      swingHighs.push({ index: i, price: h, time: t });
    }
    if (isLow) {
      swingLows.push({ index: i, price: l, time: t });
    }
  }

  const lastSwingHigh = swingHighs.length > 0 ? swingHighs[swingHighs.length - 1].price : null;
  const prevSwingHigh = swingHighs.length > 1 ? swingHighs[swingHighs.length - 2].price : null;
  const lastSwingLow = swingLows.length > 0 ? swingLows[swingLows.length - 1].price : null;
  const prevSwingLow = swingLows.length > 1 ? swingLows[swingLows.length - 2].price : null;

  let swingRegime: MarketStructureMetrics['swingRegime'] = 'CONSOLIDATION';
  if (lastSwingHigh !== null && prevSwingHigh !== null && lastSwingLow !== null && prevSwingLow !== null) {
    if (lastSwingHigh > prevSwingHigh && lastSwingLow > prevSwingLow) {
      swingRegime = 'HH/HL UPTREND';
    } else if (lastSwingHigh < prevSwingHigh && lastSwingLow < prevSwingLow) {
      swingRegime = 'LH/LL DOWNTREND';
    }
  }

  // Chronological BOS & CHoCH tracker across swing history
  let structuralState: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  let latestBos: StructuralBreakEvent = { detected: false, direction: 'NONE', level: null, barIndex: -1, label: 'None' };
  let latestChoch: StructuralBreakEvent = { detected: false, direction: 'NONE', level: null, barIndex: -1, label: 'None' };

  let shPtr = 0;
  let slPtr = 0;
  let activeSh: SwingPoint | null = null;
  let activeSl: SwingPoint | null = null;
  let brokenShIdx = -1;
  let brokenSlIdx = -1;

  for (let i = 0; i < candles.length; i++) {
    while (shPtr < swingHighs.length && swingHighs[shPtr].index + radius <= i) {
      activeSh = swingHighs[shPtr];
      shPtr++;
    }
    while (slPtr < swingLows.length && swingLows[slPtr].index + radius <= i) {
      activeSl = swingLows[slPtr];
      slPtr++;
    }

    const close = Number(candles[i].close);

    if (activeSh && activeSh.index !== brokenShIdx && close > activeSh.price) {
      if (structuralState === 'BEARISH') {
        latestChoch = {
          detected: true,
          direction: 'BULLISH',
          level: activeSh.price,
          barIndex: i,
          label: `Bullish CHoCH @ ${activeSh.price}`,
        };
      } else {
        latestBos = {
          detected: true,
          direction: 'BULLISH',
          level: activeSh.price,
          barIndex: i,
          label: `Bullish BOS @ ${activeSh.price}`,
        };
      }
      structuralState = 'BULLISH';
      brokenShIdx = activeSh.index;
    }

    if (activeSl && activeSl.index !== brokenSlIdx && close < activeSl.price) {
      if (structuralState === 'BULLISH') {
        latestChoch = {
          detected: true,
          direction: 'BEARISH',
          level: activeSl.price,
          barIndex: i,
          label: `Bearish CHoCH @ ${activeSl.price}`,
        };
      } else {
        latestBos = {
          detected: true,
          direction: 'BEARISH',
          level: activeSl.price,
          barIndex: i,
          label: `Bearish BOS @ ${activeSl.price}`,
        };
      }
      structuralState = 'BEARISH';
      brokenSlIdx = activeSl.index;
    }
  }

  // Filter recency: BOS/CHoCH within the last 35 bars is considered active structural telemetry
  const recentWindowStart = Math.max(0, candles.length - 35);
  if (latestBos.barIndex < recentWindowStart) {
    latestBos = { detected: false, direction: 'NONE', level: latestBos.level, barIndex: -1, label: 'None' };
  }
  if (latestChoch.barIndex < recentWindowStart) {
    latestChoch = { detected: false, direction: 'NONE', level: latestChoch.level, barIndex: -1, label: 'None' };
  }

  // Liquidity Sweep detection across recent 15 bars against prior confirmed swing points
  let liquiditySweep: LiquiditySweepEvent = {
    detected: false,
    type: 'NONE',
    sweptLevel: null,
    barIndex: -1,
    reclaimed: false,
    label: 'None',
  };

  const sweepLookbackStart = Math.max(radius + 2, candles.length - 15);
  for (let i = candles.length - 1; i >= sweepLookbackStart; i--) {
    const c = candles[i];
    const h = Number(c.high);
    const l = Number(c.low);
    const close = Number(c.close);

    const priorHigh = [...swingHighs].reverse().find((s) => s.index < i - 1);
    const priorLow = [...swingLows].reverse().find((s) => s.index < i - 1);

    if (priorHigh && h > priorHigh.price && close < priorHigh.price) {
      liquiditySweep = {
        detected: true,
        type: 'BSL_SWEEP',
        sweptLevel: priorHigh.price,
        barIndex: i,
        reclaimed: true,
        label: `BSL Sweep (Buy-Side Liquidity raided @ ${priorHigh.price})`,
      };
      break;
    }

    if (priorLow && l < priorLow.price && close > priorLow.price) {
      liquiditySweep = {
        detected: true,
        type: 'SSL_SWEEP',
        sweptLevel: priorLow.price,
        barIndex: i,
        reclaimed: true,
        label: `SSL Sweep (Sell-Side Liquidity raided @ ${priorLow.price})`,
      };
      break;
    }
  }

  const latestEventLabel = latestChoch.detected && latestChoch.barIndex >= latestBos.barIndex
    ? latestChoch.label
    : latestBos.detected
      ? latestBos.label
      : liquiditySweep.detected
        ? liquiditySweep.label
        : swingRegime;

  return {
    swingHighs,
    swingLows,
    lastSwingHigh,
    prevSwingHigh,
    lastSwingLow,
    prevSwingLow,
    swingRegime,
    bos: latestBos,
    choch: latestChoch,
    liquiditySweep,
    latestEventLabel,
  };
}

/**
 * Convenience aggregator returning all 4 requested analytical pillars for a candle stream.
 */
export function computeFullTechnicalFoundation(
  candles: CandleLike[],
  options?: {
    confirmCandles?: CandleLike[];
    htfCandles?: CandleLike[];
    isRealL2Active?: boolean;
  }
): FullTechnicalFoundation {
  const vol = detectRealVolumeAvailability(candles, { isRealL2Active: options?.isRealL2Active });
  return {
    ema200: evaluateEma200Trend(candles, options?.confirmCandles, options?.htfCandles),
    momentum: computeRsiAndAtr(candles, 14),
    volume: vol,
    volumeAvailable: vol.available,
    structure: detectMarketStructureMetrics(candles),
  };
}
