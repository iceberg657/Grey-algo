/**
 * Quantitative Market Structure Engine
 *
 * Performs multi-timeframe algorithmic analysis on real historical OHLC candles
 * up to the current timestamp, computes Current-to-Historic price measurements,
 * evaluates multi-timeframe trend & market structure (BOS / CHoCH / Counter-Trend),
 * and provides AI Auto-Select strategy scoring.
 */

import { computeFullTechnicalFoundation } from './analyticsFoundation.js';

export interface OHLCV {
  open: number;
  high: number;
  low: number;
  close: number;
  epoch: number;
  volume?: number;
  tick_volume?: number;
}

export interface SwingPoint {
  index: number;
  type: 'SWING_HIGH' | 'SWING_LOW';
  price: number;
  epoch: number;
}

export interface TimeframeCandleStructure {
  timeframe: string;
  candleCount: number;
  firstEpoch: number;
  lastEpoch: number;
  periodOpenPrice: number;
  lastClose: number;
  atr14: number;
  ema20: number;
  ema50: number;
  ema200: number;
  aboveEma200: boolean;
  rsi14?: number;
  trend: 'Bullish' | 'Bearish' | 'Ranging';
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
  majorSwingHigh: number;
  majorSwingLow: number;
  nearestResistance: number;
  nearestSupport: number;
  bosDetected?: boolean;
  bosLabel?: string;
  chochDetected?: boolean;
  chochLabel?: string;
  liquiditySweepLabel?: string;
  volumeAvailable?: boolean;
  volumeSummary?: string;
  distanceFromOpenPts: number;
  distanceFromOpenPct: number;
  distanceFromHighPts: number;
  distanceFromHighPct: number;
  distanceFromLowPts: number;
  distanceFromLowPct: number;
  distanceFromEma200Pts: number;
  distanceFromEma200Pct: number;
  rangePositionPct: number;
}

export interface HistoricPriceMeasurements {
  currentPrice: number;
  currentTimestampIso: string;
  execAnchorPrice: number;
  execAnchorIso: string;
  execSpanHours: number;
  execDeltaPts: number;
  execDeltaPct: number;
  macroAnchorPrice: number;
  macroAnchorIso: string;
  macroSpanDays: number;
  macroDeltaPts: number;
  macroDeltaPct: number;
  historicHigh: number;
  historicHighDeltaPts: number;
  historicHighDeltaPct: number;
  historicLow: number;
  historicLowDeltaPts: number;
  historicLowDeltaPct: number;
  equilibriumMidpoint: number;
  rangePositionPct: number;
  zoneClassification: 'Premium' | 'Equilibrium' | 'Discount';
  ema200Macro: number;
  ema200DeltaPts: number;
  ema200DeltaPct: number;
  nearestResistance: number;
  nearestResistanceDeltaPts: number;
  nearestResistanceDeltaPct: number;
  nearestSupport: number;
  nearestSupportDeltaPts: number;
  nearestSupportDeltaPct: number;
}

export interface AiAutoSelectRecommendation {
  chosenConcept:
    | 'ICT / SMC Order Blocks'
    | 'Supply & Demand'
    | 'Breakout & Retest'
    | 'Wyckoff Accumulation'
    | 'Trendline & Liquidity Sweeps'
    | 'Support & Resistance';
  confidence: number;
  regimeDetected: string;
  directionalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  selectionRationale: string;
}

export interface QuantitativeMarketStructure {
  asset: string;
  currentPrice: number;
  precision: number;
  execTimeframe: string;
  scannedAtEpoch: number;
  scannedAtIso: string;
  htfMacroLabel: string;
  htfMacro: TimeframeCandleStructure;
  intermediateLabel: string;
  intermediate: TimeframeCandleStructure;
  execCandleStructure: TimeframeCandleStructure;
  dailyStructure?: TimeframeCandleStructure;
  overallMacroTrend: 'Bullish' | 'Bearish' | 'Ranging';
  formingMacroStructure: string;
  isCounterTrendShift: boolean;
  bosBuyTrigger: number;
  bosSellTrigger: number;
  chochLevel: number;
  atrVolatilityExec: number;
  rsiExec?: number;
  bosSummary?: string;
  chochSummary?: string;
  liquiditySweepSummary?: string;
  volumeAvailable?: boolean;
  volumeSummary?: string;
  recommendedBuyEntry: number;
  recommendedBuySL: number;
  recommendedSellEntry: number;
  recommendedSellSL: number;
  historicMeasurements: HistoricPriceMeasurements;
  aiAutoSelect: AiAutoSelectRecommendation;
}

/**
 * Ensures OHLCV candles are sorted chronologically, deduplicated by epoch,
 * and synced right up to the live spot price and current wall-clock time.
 */
export function normalizeCandlesToCurrentTime(
  rawCandles: OHLCV[],
  currentPrice: number,
  granularitySec: number = 300
): OHLCV[] {
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) return [];

  const dedup = new Map<number, OHLCV>();
  for (const c of rawCandles) {
    const close = Number(c.close);
    const epoch = Number(c.epoch || 0);
    if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(epoch) || epoch <= 0) continue;
    const open = Number.isFinite(Number(c.open)) && Number(c.open) > 0 ? Number(c.open) : close;
    const high = Number.isFinite(Number(c.high)) ? Math.max(Number(c.high), open, close) : Math.max(open, close);
    const low = Number.isFinite(Number(c.low)) ? Math.min(Number(c.low), open, close) : Math.min(open, close);
    dedup.set(epoch, {
      epoch,
      open,
      high,
      low,
      close,
      volume: Number(c.volume ?? c.tick_volume ?? 0)
    });
  }

  const sorted = Array.from(dedup.values()).sort((a, b) => a.epoch - b.epoch);
  if (sorted.length === 0) return [];

  const nowSec = Math.floor(Date.now() / 1000);
  if (Number.isFinite(currentPrice) && currentPrice > 0) {
    const last = sorted[sorted.length - 1];
    const currentBucket = Math.floor(nowSec / granularitySec) * granularitySec;
    if (nowSec - last.epoch <= granularitySec * 2) {
      // Update active forming candle right to live current price
      last.close = currentPrice;
      last.high = Math.max(last.high, currentPrice);
      last.low = Math.min(last.low, currentPrice);
      last.epoch = Math.max(last.epoch, nowSec);
    } else if (last.epoch < currentBucket) {
      // Anchor live candle at current timestamp so measurements always bridge historic -> live price
      sorted.push({
        epoch: nowSec,
        open: last.close,
        high: Math.max(last.close, currentPrice),
        low: Math.min(last.close, currentPrice),
        close: currentPrice,
        volume: Number(last.volume ?? 0)
      });
    }
  }

  return sorted;
}

/**
 * Calculates Volatility-Scaled Stop Loss distance using ATR(14) clamped between minSL and maxSL:
 * Tuned for tighter FX order-to-SL distances across 15M, 30M, 1H, 4H, and 1D.
 */
export function calculateVolatilityScaledSL(
  symbol: string,
  livePrice: number,
  atr14: number,
  execTimeframe: string = '5M'
): { slDistance: number; minSL: number; maxSL: number } {
  const s = symbol.toUpperCase().replace(/[\/\s_-]/g, '');
  const tf = execTimeframe.toUpperCase().trim();
  const k = 1.1;

  let minSL = 0.00055; // 5.5 pips base
  let maxSL = 0.00105; // 10.5 pips base

  if (s.includes('XAU') || s.includes('GOLD')) {
    minSL = 3.00;
    maxSL = 9.00;
  } else if (s.includes('XAG') || s.includes('SILVER')) {
    minSL = 0.12;
    maxSL = 0.45;
  } else if (s.includes('JPY')) {
    minSL = 0.065; // 6.5 pips base
    maxSL = 0.125; // 12.5 pips base
  } else if (livePrice > 0 && livePrice < 10 && !s.includes('BOOM') && !s.includes('CRASH') && !s.includes('STEP')) {
    minSL = 0.00055;
    maxSL = 0.00105;
  } else if (s.includes('US30') || (livePrice > 25000 && !s.includes('BTC'))) {
    minSL = 20.0;
    maxSL = 85.0;
  } else if (s.includes('NAS') || s.includes('GER') || s.includes('DAX') || (livePrice > 10000 && livePrice <= 25000)) {
    minSL = 12.0;
    maxSL = 50.0;
  } else if (s.includes('BTC') || s.includes('BITCOIN')) {
    minSL = 100.0;
    maxSL = 380.0;
  } else if (s.includes('ETH') || s.includes('ETHEREUM')) {
    minSL = 7.0;
    maxSL = 28.0;
  } else if (s.includes('VOLATILITY 75') || s.includes('V75')) {
    minSL = 350.0;
    maxSL = 1400.0;
  } else if (s.includes('SPX') || s.includes('BOOM') || s.includes('CRASH') || s.includes('STEP') || livePrice >= 1000) {
    minSL = 5.0;
    maxSL = 22.0;
  } else {
    minSL = Math.max(livePrice * 0.0015, 0.00055);
    maxSL = Math.max(livePrice * 0.006, 0.0020);
  }

  let tfFactor = 1.0;
  if (tf === '1M') tfFactor = 0.6;
  else if (tf === '15M') tfFactor = 1.2;
  else if (tf === '30M') tfFactor = 1.4;
  else if (tf === '1H') tfFactor = 1.7;
  else if (tf === '4H') tfFactor = 2.2;
  else if (tf === '1D') tfFactor = 2.8;

  const effMinSL = minSL * tfFactor;
  const effMaxSL = maxSL * tfFactor;

  const atrVal = atr14 > 0 ? atr14 : (effMinSL * 1.15);
  const rawVolatilitySL = k * atrVal;
  const clampedSL = Math.max(effMinSL, Math.min(effMaxSL, rawVolatilitySL));

  return {
    slDistance: clampedSL,
    minSL: effMinSL,
    maxSL: effMaxSL
  };
}

export function getWideBaselineStopLoss(symbol: string, livePrice: number, execTimeframe: string = '5M'): number {
  return calculateVolatilityScaledSL(symbol, livePrice, 0, execTimeframe).slDistance;
}

export function calculateATR(candles: OHLCV[], period: number = 14): number {
  if (!candles || candles.length < 2) return 0;
  const trs: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const current = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      current.high - current.low,
      Math.abs(current.high - prevClose),
      Math.abs(current.low - prevClose)
    );
    trs.push(tr);
  }

  if (trs.length === 0) return 0;
  if (trs.length < period) {
    return trs.reduce((a, b) => a + b, 0) / trs.length;
  }

  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }

  return atr;
}

export function calculateEMA(candles: OHLCV[], period: number): number {
  if (!candles || candles.length === 0) return 0;
  const closes = candles.map((c) => c.close);
  if (closes.length < period) {
    return closes.reduce((a, b) => a + b, 0) / closes.length;
  }

  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }

  return ema;
}

export function detectPivotSwings(candles: OHLCV[], leftRightWindow: number = 3): { swingHighs: SwingPoint[]; swingLows: SwingPoint[] } {
  const swingHighs: SwingPoint[] = [];
  const swingLows: SwingPoint[] = [];

  if (!candles || candles.length < leftRightWindow * 2 + 1) {
    return { swingHighs, swingLows };
  }

  for (let i = leftRightWindow; i < candles.length - leftRightWindow; i++) {
    const candidate = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - leftRightWindow; j <= i + leftRightWindow; j++) {
      if (j === i) continue;
      if (candles[j].high >= candidate.high) isHigh = false;
      if (candles[j].low <= candidate.low) isLow = false;
    }

    if (isHigh) {
      swingHighs.push({ index: i, type: 'SWING_HIGH', price: candidate.high, epoch: candidate.epoch });
    }
    if (isLow) {
      swingLows.push({ index: i, type: 'SWING_LOW', price: candidate.low, epoch: candidate.epoch });
    }
  }

  return { swingHighs, swingLows };
}

export function analyzeTimeframeCandles(
  candles: OHLCV[],
  tfLabel: string,
  currentPrice: number,
  prec: number
): TimeframeCandleStructure {
  const nowSec = Math.floor(Date.now() / 1000);
  if (!candles || candles.length === 0) {
    return {
      timeframe: tfLabel,
      candleCount: 0,
      firstEpoch: nowSec,
      lastEpoch: nowSec,
      periodOpenPrice: currentPrice,
      lastClose: currentPrice,
      atr14: 0,
      ema20: currentPrice,
      ema50: currentPrice,
      ema200: currentPrice,
      aboveEma200: true,
      trend: 'Ranging',
      swingHighs: [],
      swingLows: [],
      majorSwingHigh: currentPrice * 1.01,
      majorSwingLow: currentPrice * 0.99,
      nearestResistance: currentPrice * 1.005,
      nearestSupport: currentPrice * 0.995,
      distanceFromOpenPts: 0,
      distanceFromOpenPct: 0,
      distanceFromHighPts: 0,
      distanceFromHighPct: 0,
      distanceFromLowPts: 0,
      distanceFromLowPct: 0,
      distanceFromEma200Pts: 0,
      distanceFromEma200Pct: 0,
      rangePositionPct: 50
    };
  }

  const foundation = computeFullTechnicalFoundation(candles);
  const firstCandle = candles[0];
  const lastCandle = candles[candles.length - 1];
  const periodOpenPrice = firstCandle.open || firstCandle.close || currentPrice;
  const lastClose = currentPrice > 0 ? currentPrice : (lastCandle.close || currentPrice);
  const atr14 = foundation.momentum.atr14 > 0 ? foundation.momentum.atr14 : calculateATR(candles, 14);
  const ema20 = foundation.ema200.ema20 ?? calculateEMA(candles, Math.min(20, candles.length));
  const ema50 = foundation.ema200.ema50 ?? calculateEMA(candles, Math.min(50, candles.length));
  const ema200 = foundation.ema200.ema200 ?? calculateEMA(candles, Math.min(200, candles.length));
  const aboveEma200 = lastClose >= ema200;

  const window = candles.length > 50 ? 3 : 2;
  const { swingHighs, swingLows } = detectPivotSwings(candles, window);

  // Primary Trend strictly anchored on 200 EMA + structural swing confirmation
  const emaBias = foundation.ema200.trendBias;
  let trend: 'Bullish' | 'Bearish' | 'Ranging' =
    emaBias === 'BULLISH' ? 'Bullish' : emaBias === 'BEARISH' ? 'Bearish' : 'Ranging';

  const maxHigh = Math.max(...candles.map((c) => c.high));
  const minLow = Math.min(...candles.map((c) => c.low));

  const resistancesAbove = swingHighs.map((s) => s.price).filter((p) => p > currentPrice);
  const nearestResistance = resistancesAbove.length > 0 ? Math.min(...resistancesAbove) : Math.max(currentPrice * 1.003, maxHigh);

  const supportsBelow = swingLows.map((s) => s.price).filter((p) => p < currentPrice);
  const nearestSupport = supportsBelow.length > 0 ? Math.max(...supportsBelow) : Math.min(currentPrice * 0.997, minLow);

  const span = Math.max(maxHigh - minLow, 1e-9);
  const rangePositionPct = Number(Math.max(0, Math.min(100, ((lastClose - minLow) / span) * 100)).toFixed(1));

  const distanceFromOpenPts = parseFloat((lastClose - periodOpenPrice).toFixed(prec));
  const distanceFromOpenPct = periodOpenPrice > 0 ? Number((((lastClose - periodOpenPrice) / periodOpenPrice) * 100).toFixed(3)) : 0;

  const distanceFromHighPts = parseFloat((lastClose - maxHigh).toFixed(prec));
  const distanceFromHighPct = maxHigh > 0 ? Number((((lastClose - maxHigh) / maxHigh) * 100).toFixed(3)) : 0;

  const distanceFromLowPts = parseFloat((lastClose - minLow).toFixed(prec));
  const distanceFromLowPct = minLow > 0 ? Number((((lastClose - minLow) / minLow) * 100).toFixed(3)) : 0;

  const distanceFromEma200Pts = parseFloat((lastClose - ema200).toFixed(prec));
  const distanceFromEma200Pct = ema200 > 0 ? Number((((lastClose - ema200) / ema200) * 100).toFixed(3)) : 0;

  return {
    timeframe: tfLabel,
    candleCount: candles.length,
    firstEpoch: firstCandle.epoch,
    lastEpoch: lastCandle.epoch,
    periodOpenPrice: parseFloat(periodOpenPrice.toFixed(prec)),
    lastClose: parseFloat(lastClose.toFixed(prec)),
    atr14: parseFloat(atr14.toFixed(prec)),
    ema20: parseFloat(ema20.toFixed(prec)),
    ema50: parseFloat(ema50.toFixed(prec)),
    ema200: parseFloat(ema200.toFixed(prec)),
    aboveEma200,
    rsi14: foundation.momentum.rsi14,
    trend,
    swingHighs,
    swingLows,
    majorSwingHigh: parseFloat(maxHigh.toFixed(prec)),
    majorSwingLow: parseFloat(minLow.toFixed(prec)),
    nearestResistance: parseFloat(nearestResistance.toFixed(prec)),
    nearestSupport: parseFloat(nearestSupport.toFixed(prec)),
    bosDetected: foundation.structure.bos.detected,
    bosLabel: foundation.structure.bos.label,
    chochDetected: foundation.structure.choch.detected,
    chochLabel: foundation.structure.choch.label,
    liquiditySweepLabel: foundation.structure.liquiditySweep.label,
    volumeAvailable: foundation.volume.available,
    volumeSummary: foundation.volume.reason,
    distanceFromOpenPts,
    distanceFromOpenPct,
    distanceFromHighPts,
    distanceFromHighPct,
    distanceFromLowPts,
    distanceFromLowPct,
    distanceFromEma200Pts,
    distanceFromEma200Pct,
    rangePositionPct
  };
}

export function getTimeframeHierarchy(execTimeframe: string = '5M'): { htfMacroLabel: string; intermediateLabel: string; execLabel: string } {
  const tf = execTimeframe.toUpperCase().trim();
  switch (tf) {
    case '1M':
    case '5M':
      return { htfMacroLabel: '4H / 1D', intermediateLabel: '15M / 1H', execLabel: tf };
    case '15M':
    case '30M':
      return { htfMacroLabel: '4H / Daily', intermediateLabel: '1H / 4H', execLabel: tf };
    case '1H':
      return { htfMacroLabel: 'Daily (1D)', intermediateLabel: '4H Structure', execLabel: '1H Execution' };
    case '4H':
      return { htfMacroLabel: 'Weekly (W1)', intermediateLabel: 'Daily (1D)', execLabel: '4H Execution' };
    case '1D':
      return { htfMacroLabel: 'Monthly (MN)', intermediateLabel: 'Weekly (W1)', execLabel: 'Daily Execution' };
    default:
      return { htfMacroLabel: '4H / Daily', intermediateLabel: '1H / 30M', execLabel: tf };
  }
}

/**
 * Streamlined AI Auto-Select Strategy Recommender
 * Uses HTF vs Execution trend alignment and range depth to choose a clean strategy.
 */
export function computeAiAutoSelectStrategy(
  htfMacro: TimeframeCandleStructure,
  intermediate: TimeframeCandleStructure,
  exec: TimeframeCandleStructure,
  historicMeasurements: HistoricPriceMeasurements
): AiAutoSelectRecommendation {
  const macroTrend = htfMacro.trend;
  const execTrend = exec.trend;
  const rangePos = historicMeasurements.rangePositionPct;
  const isCounterTrend =
    (macroTrend === 'Bearish' && execTrend === 'Bullish') ||
    (macroTrend === 'Bullish' && execTrend === 'Bearish');

  if (isCounterTrend) {
    const directionalBias = execTrend === 'Bullish' ? 'BULLISH' : 'BEARISH';
    return {
      chosenConcept: 'ICT / SMC Order Blocks',
      confidence: 87,
      regimeDetected: `Counter-Trend ${execTrend} Shift vs ${macroTrend} HTF`,
      directionalBias,
      selectionRationale: `${exec.timeframe} turned ${execTrend} against ${htfMacro.timeframe} ${macroTrend} flow; focusing on tight order block triggers and sweep protection.`
    };
  }

  if (macroTrend === execTrend && macroTrend !== 'Ranging') {
    const directionalBias = macroTrend === 'Bullish' ? 'BULLISH' : 'BEARISH';
    const isRangeBreak = rangePos >= 35 && rangePos <= 65;
    return {
      chosenConcept: isRangeBreak ? 'Breakout & Retest' : 'Supply & Demand',
      confidence: 90,
      regimeDetected: `Aligned ${macroTrend} Continuation (${htfMacro.timeframe} + ${exec.timeframe})`,
      directionalBias,
      selectionRationale: `${htfMacro.timeframe}, ${intermediate.timeframe}, and ${exec.timeframe} are aligned ${macroTrend}; tight ${exec.timeframe} breakout and pullback triggers follow the active flow.`
    };
  }

  return {
    chosenConcept: 'Support & Resistance',
    confidence: 83,
    regimeDetected: 'Range Consolidation',
    directionalBias: rangePos < 50 ? 'BULLISH' : 'BEARISH',
    selectionRationale: `Price sits at ${rangePos}% range depth between ${historicMeasurements.nearestSupport} and ${historicMeasurements.nearestResistance}; favoring tight S/R breakout levels.`
  };
}

export function getExecGranularitySec(execTimeframe: string = '5M'): number {
  const tf = execTimeframe.toUpperCase().trim();
  if (tf === '1M') return 60;
  if (tf === '5M') return 300;
  if (tf === '15M') return 900;
  if (tf === '30M') return 1800;
  if (tf === '1H') return 3600;
  if (tf === '4H') return 14400;
  if (tf === '1D') return 86400;
  return 300;
}

/**
 * Formulates complete multi-timeframe quantitative market structure from real candle feeds
 * synced right up to the current time, plus exact Current-to-Historic price measurements.
 */
export function analyzeMultiTimeframeMarketStructure(
  candles1D: OHLCV[],
  candles4H: OHLCV[],
  candles1H: OHLCV[],
  candlesExec: OHLCV[],
  asset: string,
  currentPrice: number,
  precision: number = 2,
  execTimeframe: string = '5M',
  candles1W: OHLCV[] = [],
  candles1M: OHLCV[] = []
): QuantitativeMarketStructure {
  const prec = precision;
  const hierarchy = getTimeframeHierarchy(execTimeframe);
  const execGran = getExecGranularitySec(execTimeframe);

  // Sync every timeframe stream strictly up to live current price & current time
  const normExec = normalizeCandlesToCurrentTime(candlesExec, currentPrice, execGran);
  const norm1H = normalizeCandlesToCurrentTime(candles1H, currentPrice, 3600);
  const norm4H = normalizeCandlesToCurrentTime(candles4H, currentPrice, 14400);
  const norm1D = normalizeCandlesToCurrentTime(candles1D, currentPrice, 86400);
  const norm1W = normalizeCandlesToCurrentTime(candles1W, currentPrice, 604800);
  const norm1M = normalizeCandlesToCurrentTime(candles1M, currentPrice, 2592000);

  const tfMonthly = analyzeTimeframeCandles(norm1M, '1M', currentPrice, prec);
  const tfWeekly = analyzeTimeframeCandles(norm1W, '1W', currentPrice, prec);
  const tfDaily = analyzeTimeframeCandles(norm1D, '1D', currentPrice, prec);
  const tf4H = analyzeTimeframeCandles(norm4H, '4H', currentPrice, prec);
  const tf1H = analyzeTimeframeCandles(norm1H, '1H', currentPrice, prec);
  const tfExec = analyzeTimeframeCandles(normExec, execTimeframe, currentPrice, prec);

  let htfMacro = tf4H;
  let intermediate = tf1H;

  const upperTf = execTimeframe.toUpperCase().trim();
  if (upperTf === '1M' || upperTf === '5M' || upperTf === '15M' || upperTf === '30M') {
    htfMacro = tf4H.candleCount > 0 ? tf4H : tfDaily;
    intermediate = tf1H.candleCount > 0 ? tf1H : tfExec;
  } else if (upperTf === '1H') {
    htfMacro = tfDaily.candleCount > 0 ? tfDaily : tf4H;
    intermediate = tf4H.candleCount > 0 ? tf4H : tf1H;
  } else if (upperTf === '4H') {
    htfMacro = tfWeekly.candleCount > 10 ? tfWeekly : tfDaily;
    intermediate = tfDaily.candleCount > 0 ? tfDaily : tf4H;
  } else if (upperTf === '1D') {
    htfMacro = tfMonthly.candleCount > 10 ? tfMonthly : (tfWeekly.candleCount > 10 ? tfWeekly : tfDaily);
    intermediate = tfWeekly.candleCount > 10 ? tfWeekly : tfDaily;
  }

  const overallMacroTrend = htfMacro.trend;
  const isCounterTrendShift =
    (htfMacro.trend === 'Bearish' && tfExec.trend === 'Bullish') ||
    (htfMacro.trend === 'Bullish' && tfExec.trend === 'Bearish');

  let formingMacroStructure = 'Trend Continuation';
  if (htfMacro.trend === 'Bearish' && tfExec.trend === 'Bullish') {
    formingMacroStructure = `Counter-Trend Bullish Structure Forming on ${htfMacro.timeframe} (Bearish Regime Below 200 EMA)`;
  } else if (htfMacro.trend === 'Bullish' && tfExec.trend === 'Bearish') {
    formingMacroStructure = `Counter-Trend Bearish Pullback Forming on ${htfMacro.timeframe} (Bullish Regime Above 200 EMA)`;
  } else if (htfMacro.trend === 'Bearish') {
    formingMacroStructure = `Bearish BOS Continuation Forming on ${htfMacro.timeframe} (Below 200 EMA)`;
  } else if (htfMacro.trend === 'Bullish') {
    formingMacroStructure = `Bullish BOS Continuation Forming on ${htfMacro.timeframe} (Above 200 EMA)`;
  }

  // Volatility-Scaled SL using tighter ATR clamping + execution-timeframe triggers
  const volatility = calculateVolatilityScaledSL(asset, currentPrice, tfExec.atr14, execTimeframe);
  const slDist = volatility.slDistance;
  const minTriggerDist = Math.min(slDist * 0.30, volatility.minSL * 0.45);
  const maxBreakoutDist = Math.min(slDist * 0.75, volatility.maxSL * 0.75);
  const idealBreakoutDist = Math.min(slDist * 0.48, maxBreakoutDist);

  // Anchor triggers directly to execution timeframe swings within tight proximity of live spot
  const execRes = tfExec.nearestResistance > currentPrice ? tfExec.nearestResistance : (currentPrice + idealBreakoutDist);
  const rawBuyGap = execRes - currentPrice;
  const buyTriggerPrice = (rawBuyGap >= minTriggerDist && rawBuyGap <= maxBreakoutDist)
    ? execRes
    : (currentPrice + idealBreakoutDist);
  const bosBuyTrigger = parseFloat(buyTriggerPrice.toFixed(prec));

  const execSup = tfExec.nearestSupport < currentPrice ? tfExec.nearestSupport : (currentPrice - idealBreakoutDist);
  const rawSellGap = currentPrice - execSup;
  const sellTriggerPrice = (rawSellGap >= minTriggerDist && rawSellGap <= maxBreakoutDist)
    ? execSup
    : (currentPrice - idealBreakoutDist);
  const bosSellTrigger = parseFloat(sellTriggerPrice.toFixed(prec));

  let buySLCandidate = bosBuyTrigger - slDist;
  if (
    tfExec.nearestSupport < bosBuyTrigger &&
    (bosBuyTrigger - tfExec.nearestSupport) >= volatility.minSL &&
    (bosBuyTrigger - tfExec.nearestSupport) <= slDist * 1.15
  ) {
    buySLCandidate = tfExec.nearestSupport;
  }

  let sellSLCandidate = bosSellTrigger + slDist;
  if (
    tfExec.nearestResistance > bosSellTrigger &&
    (tfExec.nearestResistance - bosSellTrigger) >= volatility.minSL &&
    (tfExec.nearestResistance - bosSellTrigger) <= slDist * 1.15
  ) {
    sellSLCandidate = tfExec.nearestResistance;
  }

  const recBuySL = parseFloat(buySLCandidate.toFixed(prec));
  const recSellSL = parseFloat(sellSLCandidate.toFixed(prec));
  const chochLevel = htfMacro.trend === 'Bearish' ? tfExec.nearestResistance : tfExec.nearestSupport;

  // Explicit Current Price -> Historic Price Measurements
  const nowEpoch = Math.floor(Date.now() / 1000);
  const execAnchorEpoch = tfExec.firstEpoch || nowEpoch;
  const macroAnchorEpoch = htfMacro.firstEpoch || nowEpoch;
  const execSpanHours = Math.max(0, Number(((nowEpoch - execAnchorEpoch) / 3600).toFixed(1)));
  const macroSpanDays = Math.max(0, Number(((nowEpoch - macroAnchorEpoch) / 86400).toFixed(1)));

  const historicHigh = parseFloat(Math.max(htfMacro.majorSwingHigh, tfExec.majorSwingHigh).toFixed(prec));
  const historicLow = parseFloat(Math.min(htfMacro.majorSwingLow, tfExec.majorSwingLow).toFixed(prec));
  const equilibriumMidpoint = parseFloat(((historicHigh + historicLow) / 2).toFixed(prec));
  const histSpan = Math.max(historicHigh - historicLow, 1e-9);
  const rangePositionPct = Number(Math.max(0, Math.min(100, ((currentPrice - historicLow) / histSpan) * 100)).toFixed(1));
  const zoneClassification: HistoricPriceMeasurements['zoneClassification'] =
    rangePositionPct > 55 ? 'Premium' : rangePositionPct < 45 ? 'Discount' : 'Equilibrium';

  const safePct = (delta: number, base: number) => (base > 0 ? Number(((delta / base) * 100).toFixed(3)) : 0);

  const execDeltaPts = parseFloat((currentPrice - tfExec.periodOpenPrice).toFixed(prec));
  const macroDeltaPts = parseFloat((currentPrice - htfMacro.periodOpenPrice).toFixed(prec));
  const historicHighDeltaPts = parseFloat((currentPrice - historicHigh).toFixed(prec));
  const historicLowDeltaPts = parseFloat((currentPrice - historicLow).toFixed(prec));
  const ema200DeltaPts = parseFloat((currentPrice - htfMacro.ema200).toFixed(prec));
  const resDeltaPts = parseFloat((bosBuyTrigger - currentPrice).toFixed(prec));
  const supDeltaPts = parseFloat((currentPrice - bosSellTrigger).toFixed(prec));

  const historicMeasurements: HistoricPriceMeasurements = {
    currentPrice: parseFloat(currentPrice.toFixed(prec)),
    currentTimestampIso: new Date(nowEpoch * 1000).toISOString(),
    execAnchorPrice: tfExec.periodOpenPrice,
    execAnchorIso: new Date(execAnchorEpoch * 1000).toISOString(),
    execSpanHours,
    execDeltaPts,
    execDeltaPct: safePct(execDeltaPts, tfExec.periodOpenPrice),
    macroAnchorPrice: htfMacro.periodOpenPrice,
    macroAnchorIso: new Date(macroAnchorEpoch * 1000).toISOString(),
    macroSpanDays,
    macroDeltaPts,
    macroDeltaPct: safePct(macroDeltaPts, htfMacro.periodOpenPrice),
    historicHigh,
    historicHighDeltaPts,
    historicHighDeltaPct: safePct(historicHighDeltaPts, historicHigh),
    historicLow,
    historicLowDeltaPts,
    historicLowDeltaPct: safePct(historicLowDeltaPts, historicLow),
    equilibriumMidpoint,
    rangePositionPct,
    zoneClassification,
    ema200Macro: htfMacro.ema200,
    ema200DeltaPts,
    ema200DeltaPct: safePct(ema200DeltaPts, htfMacro.ema200),
    nearestResistance: bosBuyTrigger,
    nearestResistanceDeltaPts: resDeltaPts,
    nearestResistanceDeltaPct: safePct(resDeltaPts, currentPrice),
    nearestSupport: bosSellTrigger,
    nearestSupportDeltaPts: supDeltaPts,
    nearestSupportDeltaPct: safePct(supDeltaPts, currentPrice)
  };

  const aiAutoSelect = computeAiAutoSelectStrategy(htfMacro, intermediate, tfExec, historicMeasurements);

  return {
    asset,
    currentPrice,
    precision: prec,
    execTimeframe,
    scannedAtEpoch: nowEpoch,
    scannedAtIso: new Date(nowEpoch * 1000).toISOString(),
    htfMacroLabel: hierarchy.htfMacroLabel,
    htfMacro,
    intermediateLabel: hierarchy.intermediateLabel,
    intermediate,
    execCandleStructure: tfExec,
    dailyStructure: tfDaily,
    overallMacroTrend,
    formingMacroStructure,
    isCounterTrendShift,
    bosBuyTrigger,
    bosSellTrigger,
    chochLevel,
    atrVolatilityExec: tfExec.atr14,
    rsiExec: tfExec.rsi14,
    bosSummary: tfExec.bosDetected ? tfExec.bosLabel : (htfMacro.bosDetected ? htfMacro.bosLabel : 'None active'),
    chochSummary: tfExec.chochDetected ? tfExec.chochLabel : (htfMacro.chochDetected ? htfMacro.chochLabel : 'None active'),
    liquiditySweepSummary: tfExec.liquiditySweepLabel !== 'None' ? tfExec.liquiditySweepLabel : htfMacro.liquiditySweepLabel,
    volumeAvailable: tfExec.volumeAvailable,
    volumeSummary: tfExec.volumeSummary,
    recommendedBuyEntry: bosBuyTrigger,
    recommendedBuySL: recBuySL,
    recommendedSellEntry: bosSellTrigger,
    recommendedSellSL: recSellSL,
    historicMeasurements,
    aiAutoSelect
  };
}
