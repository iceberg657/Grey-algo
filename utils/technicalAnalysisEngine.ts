import type { Level1StreamData } from '../services/sniperDataStreamService';
import { getPipMultiplier } from '../services/level1DataProcessor';
import { computeFullTechnicalFoundation } from './analyticsFoundation';

export type TechnicalTimeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1D' | '1W' | '1M';

export interface TimeframeOption {
  id: TechnicalTimeframe;
  label: string;
  granularitySec: number;
  confirmGranSec: number;
  htfGranSec: number;
  candleCount: number;
}

export const TECHNICAL_TIMEFRAMES: TimeframeOption[] = [
  { id: '1m', label: '1m', granularitySec: 60, confirmGranSec: 300, htfGranSec: 900, candleCount: 700 },
  { id: '5m', label: '5m', granularitySec: 300, confirmGranSec: 900, htfGranSec: 3600, candleCount: 700 },
  { id: '15m', label: '15m', granularitySec: 900, confirmGranSec: 3600, htfGranSec: 14400, candleCount: 700 },
  { id: '30m', label: '30m', granularitySec: 1800, confirmGranSec: 3600, htfGranSec: 14400, candleCount: 700 },
  { id: '1h', label: '1h', granularitySec: 3600, confirmGranSec: 14400, htfGranSec: 86400, candleCount: 700 },
  { id: '4h', label: '4h', granularitySec: 14400, confirmGranSec: 86400, htfGranSec: 604800, candleCount: 700 },
  { id: '1D', label: '1D', granularitySec: 86400, confirmGranSec: 604800, htfGranSec: 2592000, candleCount: 700 },
  { id: '1W', label: '1W', granularitySec: 604800, confirmGranSec: 2592000, htfGranSec: 2592000, candleCount: 500 },
  { id: '1M', label: '1M', granularitySec: 2592000, confirmGranSec: 2592000, htfGranSec: 2592000, candleCount: 400 }
];

export type SignalAction = 'Buy' | 'Sell' | 'Neutral';
export type RatingLabel = 'Strong Sell' | 'Sell' | 'Neutral' | 'Buy' | 'Strong Buy';

export interface OHLCVCandle {
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MovingAverageRow {
  period: 10 | 20 | 30 | 50 | 100 | 200;
  emaValue: number | null;
  emaAction: SignalAction;
  smaValue: number | null;
  smaAction: SignalAction;
}

export interface StructureSignalRow {
  name: string;
  value: string;
  action: SignalAction;
}

export interface OscillatorRow {
  name: string;
  value: number | null;
  formattedValue: string;
  action: SignalAction;
}

export interface VolumeAnalysisResult {
  available: boolean;
  volumeSource: 'EXCHANGE_VOLUME' | 'TICK_VOLUME' | 'L2_DEPTH' | 'NONE';
  unavailableReason?: string;
  rvol: number;
  avgVolume20: number;
  latestVolume: number;
  obvDirection: 'Accumulation' | 'Distribution' | 'Flat';
  obvAction: SignalAction;
  mfi14: number | null;
  mfiAction: SignalAction;
  cmf20: number | null;
  cmfAction: SignalAction;
  vwap: number;
  vwapDeviationPct: number;
  vwapAction: SignalAction;
  l1TickVelocity: number;
  l1MicroImbalancePct: number;
  l1SpreadPips: number;
  l1SpreadBps: number;
  l1LiquidityState: 'TIGHT' | 'NORMAL' | 'WIDE' | 'VOLATILE';
  overallAction: SignalAction;
}

export interface PivotMatrix {
  r3: number;
  r2: number;
  r1: number;
  pivot: number;
  s1: number;
  s2: number;
  s3: number;
}

export interface StructuralLevel {
  label: string;
  price: number;
  distancePct: number;
  distancePips: number;
  touches: number;
}

export interface SupportResistanceResult {
  classicPivots: PivotMatrix;
  fibonacciPivots: PivotMatrix;
  resistances: StructuralLevel[];
  supports: StructuralLevel[];
  nearestResistance: number | null;
  nearestSupport: number | null;
  proximityAction: SignalAction;
}

export interface PriceActionResult {
  swingRegime: 'HH / HL (Uptrend)' | 'LH / LL (Downtrend)' | 'Range Consolidation';
  structuralEvent: 'Bullish BOS' | 'Bearish BOS' | 'Bullish CHoCH' | 'Bearish CHoCH' | 'Inside Structure';
  dealingRangeHigh: number;
  dealingRangeLow: number;
  equilibriumMidpoint: number;
  rangePositionPct: number;
  zoneLabel: 'Premium' | 'Equilibrium' | 'Discount';
  atr14: number;
  atrPct: number;
  bodyPct: number;
  upperWickPct: number;
  lowerWickPct: number;
  detectedPattern: string;
  bosTriggerBull: number | null;
  bosTriggerBear: number | null;
  lastSwingHigh?: number | null;
  lastSwingLow?: number | null;
  liquiditySweep?: 'BSL Sweep' | 'SSL Sweep' | 'None';
  liquiditySweepLabel?: string;
  ema200Trend?: 'Bullish' | 'Bearish' | 'Ranging';
  ema200Value?: number | null;
  overallAction: SignalAction;
}

export interface MeterSummary {
  title: string;
  rating: RatingLabel;
  score: number; // -1 to +1
  needleAngle: number; // -75 to +75 degrees
  sellCount: number;
  neutralCount: number;
  buyCount: number;
}

export interface TechnicalAnalysisSnapshot {
  symbol: string;
  timeframe: TechnicalTimeframe;
  precision: number;
  livePrice: number;
  bid: number;
  ask: number;
  candleCount: number;
  source: string;
  flushedAt: number;
  latencyMs: number;
  oscillatorsMeter: MeterSummary;
  summaryMeter: MeterSummary;
  movingAveragesStructureMeter: MeterSummary;
  movingAverages: MovingAverageRow[];
  structureSignals: StructureSignalRow[];
  oscillators: OscillatorRow[];
  volumeAnalysis: VolumeAnalysisResult;
  supportResistance: SupportResistanceResult;
  priceAction: PriceActionResult;
}

// ============================================================================
// MATHEMATICAL HELPERS
// ============================================================================

export function inferPricePrecision(symbol: string, price: number): number {
  const s = symbol.toUpperCase();
  if (s.includes('JPY')) return 3;
  if (s.includes('XAU') || s.includes('GOLD') || s.includes('US30') || s.includes('NAS') || s.includes('SPX') || s.includes('GER') || s.includes('UK100') || s.includes('FRA') || s.includes('JAP') || s.includes('AUS') || s.includes('EUR50') || s.includes('BTC') || s.includes('ETH') || s.includes('BRENT') || s.includes('WTI')) {
    return 2;
  }
  if (s.includes('SILVER') || s.includes('XAG')) return 3;
  if (price > 0 && price < 10) return 5;
  if (price >= 10 && price < 500) return 3;
  return 2;
}

export function formatTechnicalPrice(val: number | null | undefined, precision: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(precision);
}

function calcSMAArray(values: number[], period: number): number[] {
  const out: number[] = [];
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out.push(sum / period);
  }
  return out;
}

function calcEMAArray(values: number[], period: number): number[] {
  const out: number[] = [];
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out.push(ema);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

function calcRSISeries(closes: number[], period: number = 14): number[] {
  const out: number[] = [];
  if (closes.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  }
  return out;
}

function calcATR(candles: OHLCVCandle[], period: number = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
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

function buildMeter(title: string, actions: SignalAction[]): MeterSummary {
  let buyCount = 0;
  let sellCount = 0;
  let neutralCount = 0;

  for (const a of actions) {
    if (a === 'Buy') buyCount++;
    else if (a === 'Sell') sellCount++;
    else neutralCount++;
  }

  const total = buyCount + sellCount + neutralCount;
  const score = total > 0 ? (buyCount - sellCount) / total : 0;

  let rating: RatingLabel = 'Neutral';
  if (score >= 0.45) rating = 'Strong Buy';
  else if (score >= 0.12) rating = 'Buy';
  else if (score <= -0.45) rating = 'Strong Sell';
  else if (score <= -0.12) rating = 'Sell';

  // Map score [-1, +1] linearly into gauge semicircle needle range [-74deg, +74deg]
  const clampedAngle = Math.max(-76, Math.min(76, score * 78));

  return {
    title,
    rating,
    score: Number(score.toFixed(3)),
    needleAngle: Number(clampedAngle.toFixed(1)),
    sellCount,
    neutralCount,
    buyCount
  };
}

// ============================================================================
// CORE TECHNICAL ENGINE
// ============================================================================

export function computeTechnicalSnapshot(
  symbol: string,
  timeframe: TechnicalTimeframe,
  l1Data: Level1StreamData
): TechnicalAnalysisSnapshot {
  const rawCandles = l1Data?.multiTimeframe?.entry?.candles || l1Data?.candles || [];
  const candles: OHLCVCandle[] = rawCandles
    .filter((c: any) => Number.isFinite(Number(c.close)) && Number(c.close) > 0)
    .map((c: any) => ({
      epoch: Number(c.epoch || 0),
      open: Number(c.open ?? c.close),
      high: Number(c.high ?? Math.max(c.open ?? 0, c.close)),
      low: Number(c.low ?? Math.min(c.open ?? 0, c.close)),
      close: Number(c.close),
      volume: Number(c.volume ?? c.tick_volume ?? c.tickVolume ?? 0)
    }));

  const foundation = computeFullTechnicalFoundation(candles, {
    confirmCandles: l1Data?.multiTimeframe?.confirm?.candles,
    htfCandles: l1Data?.multiTimeframe?.htf?.candles
  });

  const closes = candles.map(c => c.close);
  const livePrice =
    l1Data.price && Number.isFinite(l1Data.price) && l1Data.price > 0
      ? l1Data.price
      : closes.length > 0
      ? closes[closes.length - 1]
      : 0;
  const bid = l1Data.bid && l1Data.bid > 0 ? l1Data.bid : livePrice;
  const ask = l1Data.ask && l1Data.ask > 0 ? l1Data.ask : livePrice;
  const precision = inferPricePrecision(symbol, livePrice);
  const pipMultiplier = getPipMultiplier(symbol);

  // --------------------------------------------------------------------------
  // 1. MOVING AVERAGES: EMA (10,20,30,50,100,200) & SMA (10,20,30,50,100,200)
  // --------------------------------------------------------------------------
  const maPeriods: (10 | 20 | 30 | 50 | 100 | 200)[] = [10, 20, 30, 50, 100, 200];
  const neutralBand = Math.max(livePrice * 0.00025, 1e-7);

  const evaluateMA = (maVal: number | null): SignalAction => {
    if (maVal === null || !Number.isFinite(maVal) || livePrice <= 0) return 'Neutral';
    const diff = livePrice - maVal;
    if (Math.abs(diff) <= neutralBand) return 'Neutral';
    return diff > 0 ? 'Buy' : 'Sell';
  };

  const emaLookup = new Map<number, number | null>();
  const smaLookup = new Map<number, number | null>();

  const movingAverages: MovingAverageRow[] = maPeriods.map(period => {
    const emaArr = calcEMAArray(closes, period);
    const smaArr = calcSMAArray(closes, period);
    const emaValue = emaArr.length > 0 ? emaArr[emaArr.length - 1] : null;
    const smaValue = smaArr.length > 0 ? smaArr[smaArr.length - 1] : null;
    emaLookup.set(period, emaValue);
    smaLookup.set(period, smaValue);

    return {
      period,
      emaValue,
      emaAction: evaluateMA(emaValue),
      smaValue,
      smaAction: evaluateMA(smaValue)
    };
  });

  // --------------------------------------------------------------------------
  // 2. PRICE ACTION & MARKET STRUCTURE
  // --------------------------------------------------------------------------
  const atr14 = calcATR(candles, 14);
  const atrPct = livePrice > 0 ? (atr14 / livePrice) * 100 : 0;

  // Pivot Swing Highs / Lows (fractal lookback 3)
  const swingHighs: { idx: number; price: number }[] = [];
  const swingLows: { idx: number; price: number }[] = [];
  const wing = 3;
  for (let i = wing; i < candles.length - wing; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - wing; j <= i + wing; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) swingHighs.push({ idx: i, price: candles[i].high });
    if (isLow) swingLows.push({ idx: i, price: candles[i].low });
  }

  const lastTwoHighs = swingHighs.slice(-2);
  const lastTwoLows = swingLows.slice(-2);
  const prevHigh = lastTwoHighs.length === 2 ? lastTwoHighs[0].price : null;
  const recentHigh = lastTwoHighs.length >= 1 ? lastTwoHighs[lastTwoHighs.length - 1].price : null;
  const prevLow = lastTwoLows.length === 2 ? lastTwoLows[0].price : null;
  const recentLow = lastTwoLows.length >= 1 ? lastTwoLows[lastTwoLows.length - 1].price : null;

  let swingRegime: PriceActionResult['swingRegime'] = 'Range Consolidation';
  if (prevHigh && recentHigh && prevLow && recentLow) {
    if (recentHigh > prevHigh && recentLow > prevLow) {
      swingRegime = 'HH / HL (Uptrend)';
    } else if (recentHigh < prevHigh && recentLow < prevLow) {
      swingRegime = 'LH / LL (Downtrend)';
    }
  }

  let structuralEvent: PriceActionResult['structuralEvent'] = 'Inside Structure';
  let structureEventAction: SignalAction = 'Neutral';

  if (recentHigh && livePrice > recentHigh) {
    structuralEvent = swingRegime === 'LH / LL (Downtrend)' ? 'Bullish CHoCH' : 'Bullish BOS';
    structureEventAction = 'Buy';
  } else if (recentLow && livePrice < recentLow) {
    structuralEvent = swingRegime === 'HH / HL (Uptrend)' ? 'Bearish CHoCH' : 'Bearish BOS';
    structureEventAction = 'Sell';
  } else if (swingRegime === 'HH / HL (Uptrend)') {
    structuralEvent = 'Bullish BOS';
    structureEventAction = 'Buy';
  } else if (swingRegime === 'LH / LL (Downtrend)') {
    structuralEvent = 'Bearish BOS';
    structureEventAction = 'Sell';
  }

  const windowSlice = candles.slice(-50);
  const dealingRangeHigh = windowSlice.length > 0 ? Math.max(...windowSlice.map(c => c.high)) : livePrice;
  const dealingRangeLow = windowSlice.length > 0 ? Math.min(...windowSlice.map(c => c.low)) : livePrice;
  const equilibriumMidpoint = (dealingRangeHigh + dealingRangeLow) / 2;
  const span = dealingRangeHigh - dealingRangeLow;
  const rangePositionPct = span > 0 ? Math.max(0, Math.min(100, ((livePrice - dealingRangeLow) / span) * 100)) : 50;
  const zoneLabel: PriceActionResult['zoneLabel'] =
    rangePositionPct > 55 ? 'Premium' : rangePositionPct < 45 ? 'Discount' : 'Equilibrium';

  // Candle Anatomy & Pattern Recognition
  const latestBar = candles[candles.length - 1];
  const prevBar = candles[candles.length - 2];
  const prevBar2 = candles[candles.length - 3];

  let bodyPct = 0;
  let upperWickPct = 0;
  let lowerWickPct = 0;
  let detectedPattern = 'Balanced Price Action';
  let patternAction: SignalAction = 'Neutral';

  if (latestBar) {
    const barRange = Math.max(latestBar.high - latestBar.low, 1e-9);
    const body = Math.abs(latestBar.close - latestBar.open);
    const upperWick = latestBar.high - Math.max(latestBar.open, latestBar.close);
    const lowerWick = Math.min(latestBar.open, latestBar.close) - latestBar.low;
    bodyPct = Number(((body / barRange) * 100).toFixed(1));
    upperWickPct = Number(((upperWick / barRange) * 100).toFixed(1));
    lowerWickPct = Number(((lowerWick / barRange) * 100).toFixed(1));

    const isBull = latestBar.close > latestBar.open;
    const isBear = latestBar.close < latestBar.open;

    if (prevBar) {
      const prevBull = prevBar.close > prevBar.open;
      const prevBear = prevBar.close < prevBar.open;
      const prevBody = Math.abs(prevBar.close - prevBar.open);

      if (isBull && prevBear && latestBar.close >= prevBar.open && latestBar.open <= prevBar.close && body > prevBody * 0.9) {
        detectedPattern = 'Bullish Engulfing';
        patternAction = 'Buy';
      } else if (isBear && prevBull && latestBar.close <= prevBar.open && latestBar.open >= prevBar.close && body > prevBody * 0.9) {
        detectedPattern = 'Bearish Engulfing';
        patternAction = 'Sell';
      } else if (lowerWick >= body * 2 && lowerWickPct >= 55) {
        detectedPattern = 'Bullish Pin Bar / Hammer';
        patternAction = 'Buy';
      } else if (upperWick >= body * 2 && upperWickPct >= 55) {
        detectedPattern = 'Shooting Star / Rejection Wick';
        patternAction = 'Sell';
      } else if (latestBar.high <= prevBar.high && latestBar.low >= prevBar.low) {
        detectedPattern = 'Inside Bar Compression';
        patternAction = 'Neutral';
      } else if (bodyPct <= 14) {
        detectedPattern = 'Doji Indecision';
        patternAction = 'Neutral';
      } else if (prevBar2 && isBull && bodyPct >= 65) {
        detectedPattern = 'Bullish Momentum Expansion';
        patternAction = 'Buy';
      } else if (prevBar2 && isBear && bodyPct >= 65) {
        detectedPattern = 'Bearish Momentum Expansion';
        patternAction = 'Sell';
      }
    }
  }

  const priceActionOverall: SignalAction =
    structureEventAction !== 'Neutral'
      ? structureEventAction
      : patternAction !== 'Neutral'
      ? patternAction
      : swingRegime === 'HH / HL (Uptrend)'
      ? 'Buy'
      : swingRegime === 'LH / LL (Downtrend)'
      ? 'Sell'
      : 'Neutral';

  const ema200ValForPa = emaLookup.get(200) ?? foundation.ema200.ema200 ?? null;
  const liquiditySweepTag: PriceActionResult['liquiditySweep'] =
    foundation.structure.liquiditySweep.type === 'BSL_SWEEP'
      ? 'BSL Sweep'
      : foundation.structure.liquiditySweep.type === 'SSL_SWEEP'
      ? 'SSL Sweep'
      : 'None';

  let refinedStructuralEvent: PriceActionResult['structuralEvent'] = structuralEvent;
  if (foundation.structure.choch.detected) {
    refinedStructuralEvent = foundation.structure.choch.direction === 'BULLISH' ? 'Bullish CHoCH' : 'Bearish CHoCH';
  } else if (foundation.structure.bos.detected && refinedStructuralEvent === 'Inside Structure') {
    refinedStructuralEvent = foundation.structure.bos.direction === 'BULLISH' ? 'Bullish BOS' : 'Bearish BOS';
  }

  const priceAction: PriceActionResult = {
    swingRegime,
    structuralEvent: refinedStructuralEvent,
    dealingRangeHigh,
    dealingRangeLow,
    equilibriumMidpoint,
    rangePositionPct: Number(rangePositionPct.toFixed(1)),
    zoneLabel,
    atr14,
    atrPct: Number(atrPct.toFixed(2)),
    bodyPct,
    upperWickPct,
    lowerWickPct,
    detectedPattern,
    bosTriggerBull: foundation.structure.lastSwingHigh ?? recentHigh,
    bosTriggerBear: foundation.structure.lastSwingLow ?? recentLow,
    lastSwingHigh: foundation.structure.lastSwingHigh ?? recentHigh,
    lastSwingLow: foundation.structure.lastSwingLow ?? recentLow,
    liquiditySweep: liquiditySweepTag,
    liquiditySweepLabel: foundation.structure.liquiditySweep.label,
    ema200Trend: foundation.ema200.trendBias === 'BULLISH' ? 'Bullish' : foundation.ema200.trendBias === 'BEARISH' ? 'Bearish' : 'Ranging',
    ema200Value: ema200ValForPa,
    overallAction: priceActionOverall
  };

  // Structure signals (Combined with 12 Moving Averages into Meter 3)
  const ema10 = emaLookup.get(10) ?? null;
  const ema20 = emaLookup.get(20) ?? null;
  const ema50 = emaLookup.get(50) ?? null;
  const ema200 = emaLookup.get(200) ?? foundation.ema200.ema200 ?? null;

  let ribbonText = 'Mixed / Transitioning';
  let ribbonAction: SignalAction = 'Neutral';
  if (ema10 !== null && ema20 !== null && ema50 !== null) {
    if (ema10 > ema20 && ema20 > ema50) {
      ribbonText = 'Bullish Stack (10 > 20 > 50)';
      ribbonAction = 'Buy';
    } else if (ema10 < ema20 && ema20 < ema50) {
      ribbonText = 'Bearish Stack (10 < 20 < 50)';
      ribbonAction = 'Sell';
    }
  }

  const macroBiasAction: SignalAction =
    foundation.ema200.trendBias === 'BULLISH' ? 'Buy' : foundation.ema200.trendBias === 'BEARISH' ? 'Sell' : 'Neutral';

  const swingAction: SignalAction =
    swingRegime === 'HH / HL (Uptrend)' ? 'Buy' : swingRegime === 'LH / LL (Downtrend)' ? 'Sell' : 'Neutral';

  const sweepAction: SignalAction =
    liquiditySweepTag === 'SSL Sweep' ? 'Buy' : liquiditySweepTag === 'BSL Sweep' ? 'Sell' : 'Neutral';

  const structureSignals: StructureSignalRow[] = [
    {
      name: '200 EMA Primary Trend',
      value: ema200 !== null ? `${foundation.ema200.trendBias} (${livePrice >= ema200 ? 'Above' : 'Below'} 200 EMA)` : 'Insufficient Bars',
      action: macroBiasAction
    },
    { name: 'Swing Market Structure', value: swingRegime, action: swingAction },
    { name: 'Structural Break (BOS/CHoCH)', value: refinedStructuralEvent, action: structureEventAction },
    { name: 'Liquidity Sweep (BSL/SSL)', value: foundation.structure.liquiditySweep.detected ? foundation.structure.liquiditySweep.label : 'No Active Sweep', action: sweepAction },
    { name: 'EMA Ribbon Alignment', value: ribbonText, action: ribbonAction }
  ];

  // --------------------------------------------------------------------------
  // 3. OSCILLATORS (11 INSTITUTIONAL OSCILLATORS -> METER 1)
  // --------------------------------------------------------------------------
  const rsiSeries = calcRSISeries(closes, 14);
  const rsi14 = rsiSeries.length > 0 ? rsiSeries[rsiSeries.length - 1] : null;
  const rsiAction: SignalAction =
    rsi14 === null ? 'Neutral' : rsi14 < 30 ? 'Buy' : rsi14 > 70 ? 'Sell' : 'Neutral';

  // Stochastic %K(14, 3, 3)
  const rawKValues: number[] = [];
  if (candles.length >= 14) {
    for (let i = 13; i < candles.length; i++) {
      const slice = candles.slice(i - 13, i + 1);
      const hh = Math.max(...slice.map(c => c.high));
      const ll = Math.min(...slice.map(c => c.low));
      rawKValues.push(hh === ll ? 50 : ((candles[i].close - ll) / (hh - ll)) * 100);
    }
  }
  const slowKArr = calcSMAArray(rawKValues, 3);
  const slowDArr = calcSMAArray(slowKArr, 3);
  const stochK = slowKArr.length > 0 ? slowKArr[slowKArr.length - 1] : null;
  const stochD = slowDArr.length > 0 ? slowDArr[slowDArr.length - 1] : null;
  const stochAction: SignalAction =
    stochK === null
      ? 'Neutral'
      : stochK < 20 && (stochD === null || stochK >= stochD)
      ? 'Buy'
      : stochK > 80 && (stochD === null || stochK <= stochD)
      ? 'Sell'
      : stochK < 20
      ? 'Buy'
      : stochK > 80
      ? 'Sell'
      : 'Neutral';

  // CCI (20)
  let cci20: number | null = null;
  if (candles.length >= 20) {
    const slice = candles.slice(-20);
    const tps = slice.map(c => (c.high + c.low + c.close) / 3);
    const meanTp = tps.reduce((a, b) => a + b, 0) / 20;
    const meanDev = tps.reduce((a, b) => a + Math.abs(b - meanTp), 0) / 20;
    cci20 = meanDev === 0 ? 0 : (tps[tps.length - 1] - meanTp) / (0.015 * meanDev);
  }
  const cciAction: SignalAction =
    cci20 === null ? 'Neutral' : cci20 < -100 ? 'Buy' : cci20 > 100 ? 'Sell' : 'Neutral';

  // ADX (14) + DI+ / DI-
  let adx14: number | null = null;
  let plusDI = 0;
  let minusDI = 0;
  if (candles.length >= 29) {
    const trList: number[] = [];
    const plusDMList: number[] = [];
    const minusDMList: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const upMove = candles[i].high - candles[i - 1].high;
      const downMove = candles[i - 1].low - candles[i].low;
      plusDMList.push(upMove > downMove && upMove > 0 ? upMove : 0);
      minusDMList.push(downMove > upMove && downMove > 0 ? downMove : 0);
      trList.push(
        Math.max(
          candles[i].high - candles[i].low,
          Math.abs(candles[i].high - candles[i - 1].close),
          Math.abs(candles[i].low - candles[i - 1].close)
        )
      );
    }
    let smoothTR = trList.slice(0, 14).reduce((a, b) => a + b, 0);
    let smoothPlusDM = plusDMList.slice(0, 14).reduce((a, b) => a + b, 0);
    let smoothMinusDM = minusDMList.slice(0, 14).reduce((a, b) => a + b, 0);
    const dxArr: number[] = [];

    for (let i = 14; i < trList.length; i++) {
      smoothTR = smoothTR - smoothTR / 14 + trList[i];
      smoothPlusDM = smoothPlusDM - smoothPlusDM / 14 + plusDMList[i];
      smoothMinusDM = smoothMinusDM - smoothMinusDM / 14 + minusDMList[i];
      plusDI = smoothTR > 0 ? (smoothPlusDM / smoothTR) * 100 : 0;
      minusDI = smoothTR > 0 ? (smoothMinusDM / smoothTR) * 100 : 0;
      const diSum = plusDI + minusDI;
      dxArr.push(diSum > 0 ? (Math.abs(plusDI - minusDI) / diSum) * 100 : 0);
    }
    if (dxArr.length >= 14) {
      let adx = dxArr.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
      for (let i = 14; i < dxArr.length; i++) {
        adx = (adx * 13 + dxArr[i]) / 14;
      }
      adx14 = adx;
    }
  }
  const adxAction: SignalAction =
    adx14 === null ? 'Neutral' : adx14 > 20 ? (plusDI > minusDI ? 'Buy' : minusDI > plusDI ? 'Sell' : 'Neutral') : 'Neutral';

  // Awesome Oscillator (SMA5 median - SMA34 median)
  let aoVal: number | null = null;
  let aoPrev: number | null = null;
  if (candles.length >= 35) {
    const medians = candles.map(c => (c.high + c.low) / 2);
    const sma5 = calcSMAArray(medians, 5);
    const sma34 = calcSMAArray(medians, 34);
    const offset = sma5.length - sma34.length;
    if (sma34.length >= 2) {
      aoVal = sma5[sma34.length - 1 + offset] - sma34[sma34.length - 1];
      aoPrev = sma5[sma34.length - 2 + offset] - sma34[sma34.length - 2];
    }
  }
  const aoAction: SignalAction =
    aoVal === null || aoPrev === null
      ? 'Neutral'
      : aoVal > 0 && aoVal > aoPrev
      ? 'Buy'
      : aoVal < 0 && aoVal < aoPrev
      ? 'Sell'
      : 'Neutral';

  // Momentum (10)
  const mom10 = closes.length > 10 ? closes[closes.length - 1] - closes[closes.length - 11] : null;
  const momPrev = closes.length > 11 ? closes[closes.length - 2] - closes[closes.length - 12] : null;
  const momAction: SignalAction =
    mom10 === null
      ? 'Neutral'
      : mom10 > 0 && (momPrev === null || mom10 >= momPrev)
      ? 'Buy'
      : mom10 < 0 && (momPrev === null || mom10 <= momPrev)
      ? 'Sell'
      : 'Neutral';

  // MACD (12, 26, 9)
  let macdLevel: number | null = null;
  let macdSignal: number | null = null;
  if (closes.length >= 35) {
    const ema12 = calcEMAArray(closes, 12);
    const ema26 = calcEMAArray(closes, 26);
    const offset = ema12.length - ema26.length;
    const macdLine = ema26.map((val, idx) => ema12[idx + offset] - val);
    const sigArr = calcEMAArray(macdLine, 9);
    if (sigArr.length > 0) {
      macdLevel = macdLine[macdLine.length - 1];
      macdSignal = sigArr[sigArr.length - 1];
    }
  }
  const macdAction: SignalAction =
    macdLevel === null || macdSignal === null
      ? 'Neutral'
      : macdLevel > macdSignal
      ? 'Buy'
      : macdLevel < macdSignal
      ? 'Sell'
      : 'Neutral';

  // Stochastic RSI Fast (3, 3, 14, 14)
  let stochRsi: number | null = null;
  if (rsiSeries.length >= 14) {
    const kRsiRaw: number[] = [];
    for (let i = 13; i < rsiSeries.length; i++) {
      const sl = rsiSeries.slice(i - 13, i + 1);
      const maxR = Math.max(...sl);
      const minR = Math.min(...sl);
      kRsiRaw.push(maxR === minR ? 50 : ((rsiSeries[i] - minR) / (maxR - minR)) * 100);
    }
    const kSmooth = calcSMAArray(kRsiRaw, 3);
    if (kSmooth.length > 0) stochRsi = kSmooth[kSmooth.length - 1];
  }
  const stochRsiAction: SignalAction =
    stochRsi === null ? 'Neutral' : stochRsi < 20 ? 'Buy' : stochRsi > 80 ? 'Sell' : 'Neutral';

  // Williams %R (14)
  let williamsR: number | null = null;
  if (candles.length >= 14) {
    const sl = candles.slice(-14);
    const hh = Math.max(...sl.map(c => c.high));
    const ll = Math.min(...sl.map(c => c.low));
    williamsR = hh === ll ? -50 : ((hh - sl[sl.length - 1].close) / (hh - ll)) * -100;
  }
  const williamsAction: SignalAction =
    williamsR === null ? 'Neutral' : williamsR < -80 ? 'Buy' : williamsR > -20 ? 'Sell' : 'Neutral';

  // Bull / Bear Power (13)
  let bullBearPower: number | null = null;
  if (candles.length >= 14) {
    const ema13 = calcEMAArray(closes, 13);
    if (ema13.length > 0 && latestBar) {
      const e13 = ema13[ema13.length - 1];
      const bullPower = latestBar.high - e13;
      const bearPower = latestBar.low - e13;
      bullBearPower = bullPower + bearPower;
    }
  }
  const bullBearAction: SignalAction =
    bullBearPower === null
      ? 'Neutral'
      : bullBearPower > 0 && (ema10 === null || livePrice > ema10)
      ? 'Buy'
      : bullBearPower < 0 && (ema10 === null || livePrice < ema10)
      ? 'Sell'
      : 'Neutral';

  // Ultimate Oscillator (7, 14, 28)
  let ultimateOsc: number | null = null;
  if (candles.length >= 29) {
    const bps: number[] = [];
    const trs: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const bp = candles[i].close - Math.min(candles[i].low, candles[i - 1].close);
      const tr = Math.max(candles[i].high, candles[i - 1].close) - Math.min(candles[i].low, candles[i - 1].close);
      bps.push(bp);
      trs.push(tr);
    }
    const avgRatio = (len: number) => {
      const bpSum = bps.slice(-len).reduce((a, b) => a + b, 0);
      const trSum = trs.slice(-len).reduce((a, b) => a + b, 0);
      return trSum > 0 ? bpSum / trSum : 0.5;
    };
    const uo = (100 * (4 * avgRatio(7) + 2 * avgRatio(14) + avgRatio(28))) / 7;
    ultimateOsc = uo;
  }
  const uoAction: SignalAction =
    ultimateOsc === null ? 'Neutral' : ultimateOsc < 30 ? 'Buy' : ultimateOsc > 70 ? 'Sell' : 'Neutral';

  const oscillators: OscillatorRow[] = [
    { name: 'Relative Strength Index (14)', value: rsi14, formattedValue: rsi14 !== null ? rsi14.toFixed(2) : '—', action: rsiAction },
    { name: 'Stochastic %K (14, 3, 3)', value: stochK, formattedValue: stochK !== null ? stochK.toFixed(2) : '—', action: stochAction },
    { name: 'Commodity Channel Index (20)', value: cci20, formattedValue: cci20 !== null ? cci20.toFixed(2) : '—', action: cciAction },
    { name: 'Average Directional Index (14)', value: adx14, formattedValue: adx14 !== null ? adx14.toFixed(2) : '—', action: adxAction },
    { name: 'Awesome Oscillator', value: aoVal, formattedValue: aoVal !== null ? aoVal.toFixed(precision) : '—', action: aoAction },
    { name: 'Momentum (10)', value: mom10, formattedValue: mom10 !== null ? mom10.toFixed(precision) : '—', action: momAction },
    { name: 'MACD Level (12, 26)', value: macdLevel, formattedValue: macdLevel !== null ? macdLevel.toFixed(precision) : '—', action: macdAction },
    { name: 'Stochastic RSI Fast (3, 3, 14, 14)', value: stochRsi, formattedValue: stochRsi !== null ? stochRsi.toFixed(2) : '—', action: stochRsiAction },
    { name: 'Williams Percent Range (14)', value: williamsR, formattedValue: williamsR !== null ? williamsR.toFixed(2) : '—', action: williamsAction },
    { name: 'Bull Bear Power', value: bullBearPower, formattedValue: bullBearPower !== null ? bullBearPower.toFixed(precision) : '—', action: bullBearAction },
    { name: 'Ultimate Oscillator (7, 14, 28)', value: ultimateOsc, formattedValue: ultimateOsc !== null ? ultimateOsc.toFixed(2) : '—', action: uoAction }
  ];

  // --------------------------------------------------------------------------
  // 4. VOLUME ANALYSIS & L1 MICROSTRUCTURE FLOW (GATED BY REAL VOLUME TELEMETRY)
  // --------------------------------------------------------------------------
  const volumeAvailable = foundation.volume.available;
  let volumeAnalysis: VolumeAnalysisResult;

  if (!volumeAvailable) {
    volumeAnalysis = {
      available: false,
      volumeSource: foundation.volume.source,
      unavailableReason: foundation.volume.reason,
      rvol: 0,
      avgVolume20: 0,
      latestVolume: 0,
      obvDirection: 'Flat',
      obvAction: 'Neutral',
      mfi14: null,
      mfiAction: 'Neutral',
      cmf20: null,
      cmfAction: 'Neutral',
      vwap: livePrice,
      vwapDeviationPct: 0,
      vwapAction: 'Neutral',
      l1TickVelocity: l1Data.tickVelocity || 0.5,
      l1MicroImbalancePct: Math.round((l1Data.microImbalance || 0) * 100),
      l1SpreadPips: l1Data.spreadPips || 0,
      l1SpreadBps: l1Data.spreadBps || 0,
      l1LiquidityState: l1Data.liquidityState || 'NORMAL',
      overallAction: 'Neutral'
    };
  } else {
    const volSlice = candles.slice(-21, -1);
    const avgVolume20 = volSlice.length > 0 ? volSlice.reduce((a, b) => a + b.volume, 0) / volSlice.length : 0;
    const latestVolume = latestBar ? latestBar.volume : avgVolume20;
    const rvol = avgVolume20 > 0 ? Number((latestVolume / avgVolume20).toFixed(2)) : 1.0;

    // On-Balance Volume (OBV)
    const obvSeries: number[] = [0];
    for (let i = 1; i < candles.length; i++) {
      const prevObv = obvSeries[obvSeries.length - 1];
      if (candles[i].close > candles[i - 1].close) obvSeries.push(prevObv + candles[i].volume);
      else if (candles[i].close < candles[i - 1].close) obvSeries.push(prevObv - candles[i].volume);
      else obvSeries.push(prevObv);
    }
    const obvEma10 = calcEMAArray(obvSeries, 10);
    const obvLatest = obvSeries[obvSeries.length - 1];
    const obvSignal = obvEma10.length > 0 ? obvEma10[obvEma10.length - 1] : obvLatest;
    const obvAction: SignalAction =
      obvLatest > obvSignal * 1.0001 ? 'Buy' : obvLatest < obvSignal * 0.9999 ? 'Sell' : 'Neutral';
    const obvDirection: VolumeAnalysisResult['obvDirection'] =
      obvAction === 'Buy' ? 'Accumulation' : obvAction === 'Sell' ? 'Distribution' : 'Flat';

    // Money Flow Index (MFI 14)
    let mfi14: number | null = null;
    if (candles.length >= 15) {
      let posFlow = 0;
      let negFlow = 0;
      for (let i = candles.length - 14; i < candles.length; i++) {
        const tp = (candles[i].high + candles[i].low + candles[i].close) / 3;
        const prevTp = (candles[i - 1].high + candles[i - 1].low + candles[i - 1].close) / 3;
        const rmf = tp * candles[i].volume;
        if (tp > prevTp) posFlow += rmf;
        else if (tp < prevTp) negFlow += rmf;
      }
      mfi14 = negFlow === 0 ? 100 : Number((100 - 100 / (1 + posFlow / negFlow)).toFixed(2));
    }
    const mfiAction: SignalAction =
      mfi14 === null ? 'Neutral' : mfi14 < 25 ? 'Buy' : mfi14 > 75 ? 'Sell' : 'Neutral';

    // Chaikin Money Flow (CMF 20)
    let cmf20: number | null = null;
    if (candles.length >= 20) {
      const sl = candles.slice(-20);
      let mfvSum = 0;
      let volSum = 0;
      for (const c of sl) {
        const hl = c.high - c.low;
        const mfm = hl > 0 ? (c.close - c.low - (c.high - c.close)) / hl : 0;
        mfvSum += mfm * c.volume;
        volSum += c.volume;
      }
      cmf20 = volSum > 0 ? Number((mfvSum / volSum).toFixed(3)) : 0;
    }
    const cmfAction: SignalAction =
      cmf20 === null ? 'Neutral' : cmf20 > 0.05 ? 'Buy' : cmf20 < -0.05 ? 'Sell' : 'Neutral';

    // Window VWAP (Last 30 bars)
    const vwapSlice = candles.slice(-30);
    let pvSum = 0;
    let vSum = 0;
    for (const c of vwapSlice) {
      const tp = (c.high + c.low + c.close) / 3;
      pvSum += tp * c.volume;
      vSum += c.volume;
    }
    const vwap = vSum > 0 ? pvSum / vSum : livePrice;
    const vwapDeviationPct = vwap > 0 ? Number((((livePrice - vwap) / vwap) * 100).toFixed(3)) : 0;
    const vwapAction: SignalAction =
      vwap > 0 ? (livePrice > vwap + neutralBand ? 'Buy' : livePrice < vwap - neutralBand ? 'Sell' : 'Neutral') : 'Neutral';

    const volVotes = [obvAction, mfiAction, cmfAction, vwapAction];
    const volBuy = volVotes.filter(v => v === 'Buy').length;
    const volSell = volVotes.filter(v => v === 'Sell').length;
    const volOverall: SignalAction = volBuy > volSell ? 'Buy' : volSell > volBuy ? 'Sell' : 'Neutral';

    volumeAnalysis = {
      available: true,
      volumeSource: foundation.volume.source,
      rvol,
      avgVolume20: Math.round(avgVolume20),
      latestVolume: Math.round(latestVolume),
      obvDirection,
      obvAction,
      mfi14,
      mfiAction,
      cmf20,
      cmfAction,
      vwap,
      vwapDeviationPct,
      vwapAction,
      l1TickVelocity: l1Data.tickVelocity || 0.5,
      l1MicroImbalancePct: Math.round((l1Data.microImbalance || 0) * 100),
      l1SpreadPips: l1Data.spreadPips || 0,
      l1SpreadBps: l1Data.spreadBps || 0,
      l1LiquidityState: l1Data.liquidityState || 'NORMAL',
      overallAction: volOverall
    };
  }

  // --------------------------------------------------------------------------
  // 5. SUPPORT & RESISTANCE (CLASSIC PIVOTS, FIB PIVOTS, SWING LEVELS)
  // --------------------------------------------------------------------------
  const refBar = candles.length >= 2 ? candles[candles.length - 2] : latestBar;
  const ph = refBar ? refBar.high : livePrice;
  const pl = refBar ? refBar.low : livePrice;
  const pc = refBar ? refBar.close : livePrice;
  const pPivot = (ph + pl + pc) / 3;
  const pRange = ph - pl;

  const classicPivots: PivotMatrix = {
    r3: ph + 2 * (pPivot - pl),
    r2: pPivot + pRange,
    r1: 2 * pPivot - pl,
    pivot: pPivot,
    s1: 2 * pPivot - ph,
    s2: pPivot - pRange,
    s3: pl - 2 * (ph - pPivot)
  };

  const fibonacciPivots: PivotMatrix = {
    r3: pPivot + 1.0 * pRange,
    r2: pPivot + 0.618 * pRange,
    r1: pPivot + 0.382 * pRange,
    pivot: pPivot,
    s1: pPivot - 0.382 * pRange,
    s2: pPivot - 0.618 * pRange,
    s3: pPivot - 1.0 * pRange
  };

  // Cluster swing highs & lows above/below spot
  const tol = atr14 > 0 ? atr14 * 0.45 : livePrice * 0.002;
  const buildLevels = (candidates: number[], direction: 'RES' | 'SUP'): StructuralLevel[] => {
    const filtered = candidates
      .filter(p => (direction === 'RES' ? p > livePrice : p < livePrice))
      .sort((a, b) => (direction === 'RES' ? a - b : b - a));

    const clusters: { sum: number; count: number; rep: number }[] = [];
    for (const p of filtered) {
      const match = clusters.find(c => Math.abs(c.rep - p) <= tol);
      if (match) {
        match.sum += p;
        match.count += 1;
        match.rep = match.sum / match.count;
      } else {
        clusters.push({ sum: p, count: 1, rep: p });
      }
    }

    return clusters.slice(0, 3).map((c, idx) => ({
      label: direction === 'RES' ? `R${idx + 1} Structural` : `S${idx + 1} Structural`,
      price: c.rep,
      distancePct: livePrice > 0 ? Number((((c.rep - livePrice) / livePrice) * 100).toFixed(2)) : 0,
      distancePips: Number((Math.abs(c.rep - livePrice) * pipMultiplier).toFixed(1)),
      touches: c.count
    }));
  };

  const resistances = buildLevels(
    swingHighs.map(s => s.price),
    'RES'
  );
  const supports = buildLevels(
    swingLows.map(s => s.price),
    'SUP'
  );

  const nearestResistance = resistances[0]?.price ?? classicPivots.r1;
  const nearestSupport = supports[0]?.price ?? classicPivots.s1;

  // S/R proximity signal
  const distToRes = nearestResistance ? Math.abs(nearestResistance - livePrice) : Infinity;
  const distToSup = nearestSupport ? Math.abs(livePrice - nearestSupport) : Infinity;
  const srProximityAction: SignalAction =
    livePrice > pPivot && distToSup < distToRes
      ? 'Buy'
      : livePrice < pPivot && distToRes < distToSup
      ? 'Sell'
      : 'Neutral';

  const supportResistance: SupportResistanceResult = {
    classicPivots,
    fibonacciPivots,
    resistances,
    supports,
    nearestResistance,
    nearestSupport,
    proximityAction: srProximityAction
  };

  // --------------------------------------------------------------------------
  // 6. THREE TRADINGVIEW-STYLE METERS AGGREGATION
  // --------------------------------------------------------------------------
  // Meter 1: Oscillators
  const oscActions = oscillators.map(o => o.action);
  const oscillatorsMeter = buildMeter('Oscillators', oscActions);

  // Meter 3: Moving Averages & Structure Combined
  const maActions: SignalAction[] = [];
  for (const row of movingAverages) {
    if (row.emaValue !== null) maActions.push(row.emaAction);
    if (row.smaValue !== null) maActions.push(row.smaAction);
  }
  const structureActions = structureSignals.map(s => s.action);
  const maStructureCombinedActions = [...maActions, ...structureActions];
  const movingAveragesStructureMeter = buildMeter(
    'Moving Averages & Structure',
    maStructureCombinedActions
  );

  // Meter 2: Composite Summary (Oscillators + Moving Averages & Structure + S/R + Price Action + Conditional Volume)
  const compositeActions: SignalAction[] = [
    ...oscActions,
    ...maStructureCombinedActions,
    ...(volumeAnalysis.available ? [volumeAnalysis.obvAction, volumeAnalysis.cmfAction, volumeAnalysis.vwapAction] : []),
    supportResistance.proximityAction,
    priceAction.overallAction
  ];
  const summaryMeter = buildMeter('Summary', compositeActions);

  return {
    symbol,
    timeframe,
    precision,
    livePrice,
    bid,
    ask,
    candleCount: candles.length,
    source: l1Data.source || 'Deriv',
    flushedAt: l1Data.flushedAt || Date.now(),
    latencyMs: l1Data.latencyMs || 0,
    oscillatorsMeter,
    summaryMeter,
    movingAveragesStructureMeter,
    movingAverages,
    structureSignals,
    oscillators,
    volumeAnalysis,
    supportResistance,
    priceAction
  };
}
