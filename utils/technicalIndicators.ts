import { computeAlignedEMA, detectRealVolumeAvailability } from './analyticsFoundation';
import type { ChartCandle, TechnicalIndicatorConfig } from '../types/charting';

export interface SeriesPoint {
  time: number;
  value: number;
}

export interface BollingerOutput {
  upper: SeriesPoint[];
  middle: SeriesPoint[];
  lower: SeriesPoint[];
  latest: { upper: number; middle: number; lower: number } | null;
}

export interface MacdOutput {
  macd: SeriesPoint[];
  signal: SeriesPoint[];
  histogram: Array<{ time: number; value: number; color: string }>;
  latest: { macd: number; signal: number; histogram: number } | null;
}

export interface VolumeHistogramOutput {
  available: boolean;
  reason: string;
  bars: Array<{ time: number; value: number; color: string }>;
}

export interface ComputedIndicatorSnapshot {
  id: string;
  kind: TechnicalIndicatorConfig['kind'];
  name: string;
  latestValueText: string;
  numericValues: Record<string, number>;
}

export function computeEmaSeriesPoints(candles: ChartCandle[], period: number): SeriesPoint[] {
  if (!candles || candles.length === 0) return [];
  const safePeriod = Math.max(1, Math.min(500, Math.round(period || 20)));
  const closes = candles.map((c) => c.close);
  const { series } = computeAlignedEMA(closes, safePeriod);
  return candles.map((c, idx) => ({
    time: c.time,
    value: series[idx],
  }));
}

export function computeSmaSeriesPoints(candles: ChartCandle[], period: number): SeriesPoint[] {
  if (!candles || candles.length === 0) return [];
  const p = Math.max(1, Math.min(500, Math.round(period || 20)));
  const out: SeriesPoint[] = [];
  let rolling = 0;
  for (let i = 0; i < candles.length; i++) {
    rolling += candles[i].close;
    if (i >= p) {
      rolling -= candles[i - p].close;
    }
    if (i >= p - 1) {
      out.push({ time: candles[i].time, value: rolling / p });
    }
  }
  return out;
}

export function computeBollingerSeries(
  candles: ChartCandle[],
  period: number = 20,
  stdDevMult: number = 2
): BollingerOutput {
  const p = Math.max(2, Math.min(200, Math.round(period)));
  const mult = Math.max(0.5, Math.min(5, stdDevMult));
  if (!candles || candles.length < p) {
    return { upper: [], middle: [], lower: [], latest: null };
  }

  const upper: SeriesPoint[] = [];
  const middle: SeriesPoint[] = [];
  const lower: SeriesPoint[] = [];

  for (let i = p - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - p + 1; j <= i; j++) {
      sum += candles[j].close;
    }
    const mean = sum / p;
    let sqDiff = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sqDiff += diff * diff;
    }
    const sd = Math.sqrt(sqDiff / p);
    const t = candles[i].time;
    middle.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + sd * mult });
    lower.push({ time: t, value: mean - sd * mult });
  }

  const lastIdx = middle.length - 1;
  return {
    upper,
    middle,
    lower,
    latest:
      lastIdx >= 0
        ? {
            upper: upper[lastIdx].value,
            middle: middle[lastIdx].value,
            lower: lower[lastIdx].value,
          }
        : null,
  };
}

export function computeRsiSeriesPoints(candles: ChartCandle[], period: number = 14): SeriesPoint[] {
  const p = Math.max(2, Math.min(100, Math.round(period)));
  if (!candles || candles.length <= p) return [];

  const out: SeriesPoint[] = [];
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= p; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= p;
  avgLoss /= p;

  const firstRs = avgLoss === 0 ? (avgGain === 0 ? 1 : 100) : avgGain / avgLoss;
  const firstRsi = avgLoss === 0 && avgGain === 0 ? 50 : 100 - 100 / (1 + firstRs);
  out.push({ time: candles[p].time, value: Number(firstRsi.toFixed(2)) });

  for (let i = p + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    const rs = avgLoss === 0 ? (avgGain === 0 ? 1 : 100) : avgGain / avgLoss;
    const rsi = avgLoss === 0 && avgGain === 0 ? 50 : 100 - 100 / (1 + rs);
    out.push({ time: candles[i].time, value: Number(rsi.toFixed(2)) });
  }
  return out;
}

export function computeAtrSeriesPoints(candles: ChartCandle[], period: number = 14): SeriesPoint[] {
  const p = Math.max(2, Math.min(100, Math.round(period)));
  if (!candles || candles.length <= p) return [];

  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  if (trs.length < p) return [];

  const out: SeriesPoint[] = [];
  let atr = trs.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out.push({ time: candles[p].time, value: atr });

  for (let i = p; i < trs.length; i++) {
    atr = (atr * (p - 1) + trs[i]) / p;
    out.push({ time: candles[i + 1].time, value: atr });
  }
  return out;
}

export function computeMacdSeries(
  candles: ChartCandle[],
  fastPeriod: number = 12,
  slowPeriod: number = 26,
  signalPeriod: number = 9,
  upColor: string = 'rgba(16, 185, 129, 0.65)',
  downColor: string = 'rgba(239, 68, 68, 0.65)'
): MacdOutput {
  const fast = Math.max(2, Math.min(100, Math.round(fastPeriod)));
  const slow = Math.max(fast + 1, Math.min(200, Math.round(slowPeriod)));
  const sig = Math.max(2, Math.min(50, Math.round(signalPeriod)));

  if (!candles || candles.length < slow) {
    return { macd: [], signal: [], histogram: [], latest: null };
  }

  const closes = candles.map((c) => c.close);
  const fastEma = computeAlignedEMA(closes, fast).series;
  const slowEma = computeAlignedEMA(closes, slow).series;
  const macdRaw = fastEma.map((v, i) => v - slowEma[i]);
  const signalRaw = computeAlignedEMA(macdRaw.slice(slow - 1), sig).series;

  const macd: SeriesPoint[] = [];
  const signal: SeriesPoint[] = [];
  const histogram: Array<{ time: number; value: number; color: string }> = [];

  for (let idx = slow - 1; idx < candles.length; idx++) {
    const t = candles[idx].time;
    const m = macdRaw[idx];
    const s = signalRaw[idx - (slow - 1)] ?? m;
    const h = m - s;
    macd.push({ time: t, value: m });
    signal.push({ time: t, value: s });
    histogram.push({
      time: t,
      value: h,
      color: h >= 0 ? upColor : downColor,
    });
  }

  const last = macd.length - 1;
  return {
    macd,
    signal,
    histogram,
    latest:
      last >= 0
        ? {
            macd: macd[last].value,
            signal: signal[last].value,
            histogram: histogram[last].value,
          }
        : null,
  };
}

export function computeConditionalVolumeHistogram(
  candles: ChartCandle[],
  upColor: string = 'rgba(16, 185, 129, 0.45)',
  downColor: string = 'rgba(239, 68, 68, 0.45)'
): VolumeHistogramOutput {
  const check = detectRealVolumeAvailability(candles);
  if (!check.available) {
    return {
      available: false,
      reason: check.reason,
      bars: [],
    };
  }

  const bars = candles.map((c) => ({
    time: c.time,
    value: Number(c.volume || 0),
    color: c.close >= c.open ? upColor : downColor,
  }));

  return {
    available: true,
    reason: check.reason,
    bars,
  };
}

export function summarizeActiveIndicatorsForContext(
  candles: ChartCandle[],
  indicators: TechnicalIndicatorConfig[],
  precision: number
): ComputedIndicatorSnapshot[] {
  if (!candles || candles.length === 0) return [];
  const snapshots: ComputedIndicatorSnapshot[] = [];

  for (const ind of indicators) {
    if (!ind.enabled || !ind.visible) continue;

    if (ind.kind === 'EMA_9' || ind.kind === 'EMA_20' || ind.kind === 'EMA_50' || ind.kind === 'EMA_200') {
      const period = ind.params.period || (ind.kind === 'EMA_9' ? 9 : ind.kind === 'EMA_20' ? 20 : ind.kind === 'EMA_50' ? 50 : 200);
      const pts = computeEmaSeriesPoints(candles, period);
      const last = pts[pts.length - 1]?.value;
      if (last !== undefined) {
        snapshots.push({
          id: ind.id,
          kind: ind.kind,
          name: ind.name,
          latestValueText: last.toFixed(precision),
          numericValues: { value: Number(last.toFixed(precision)) },
        });
      }
    } else if (ind.kind === 'SMA') {
      const pts = computeSmaSeriesPoints(candles, ind.params.period || 20);
      const last = pts[pts.length - 1]?.value;
      if (last !== undefined) {
        snapshots.push({
          id: ind.id,
          kind: ind.kind,
          name: ind.name,
          latestValueText: last.toFixed(precision),
          numericValues: { value: Number(last.toFixed(precision)) },
        });
      }
    } else if (ind.kind === 'BOLLINGER') {
      const bb = computeBollingerSeries(candles, ind.params.period || 20, ind.params.stdDev || 2);
      if (bb.latest) {
        snapshots.push({
          id: ind.id,
          kind: ind.kind,
          name: ind.name,
          latestValueText: `Upper ${bb.latest.upper.toFixed(precision)} | Mid ${bb.latest.middle.toFixed(precision)} | Lower ${bb.latest.lower.toFixed(precision)}`,
          numericValues: {
            upper: Number(bb.latest.upper.toFixed(precision)),
            middle: Number(bb.latest.middle.toFixed(precision)),
            lower: Number(bb.latest.lower.toFixed(precision)),
          },
        });
      }
    } else if (ind.kind === 'RSI') {
      const pts = computeRsiSeriesPoints(candles, ind.params.period || 14);
      const last = pts[pts.length - 1]?.value;
      if (last !== undefined) {
        snapshots.push({
          id: ind.id,
          kind: ind.kind,
          name: ind.name,
          latestValueText: last.toFixed(2),
          numericValues: { rsi: Number(last.toFixed(2)) },
        });
      }
    } else if (ind.kind === 'MACD') {
      const macd = computeMacdSeries(
        candles,
        ind.params.fastPeriod || 12,
        ind.params.slowPeriod || 26,
        ind.params.signalPeriod || 9
      );
      if (macd.latest) {
        snapshots.push({
          id: ind.id,
          kind: ind.kind,
          name: ind.name,
          latestValueText: `MACD ${macd.latest.macd.toFixed(precision)} | Sig ${macd.latest.signal.toFixed(precision)} | Hist ${macd.latest.histogram.toFixed(precision)}`,
          numericValues: {
            macd: Number(macd.latest.macd.toFixed(precision)),
            signal: Number(macd.latest.signal.toFixed(precision)),
            histogram: Number(macd.latest.histogram.toFixed(precision)),
          },
        });
      }
    } else if (ind.kind === 'ATR') {
      const pts = computeAtrSeriesPoints(candles, ind.params.period || 14);
      const last = pts[pts.length - 1]?.value;
      if (last !== undefined) {
        snapshots.push({
          id: ind.id,
          kind: ind.kind,
          name: ind.name,
          latestValueText: last.toFixed(precision),
          numericValues: { atr: Number(last.toFixed(precision)) },
        });
      }
    } else if (ind.kind === 'VOLUME') {
      const vol = computeConditionalVolumeHistogram(candles);
      snapshots.push({
        id: ind.id,
        kind: ind.kind,
        name: ind.name,
        latestValueText: vol.available && vol.bars.length > 0 ? String(vol.bars[vol.bars.length - 1].value) : `Unavailable (${vol.reason})`,
        numericValues: vol.available && vol.bars.length > 0 ? { volume: vol.bars[vol.bars.length - 1].value } : {},
      });
    }
  }

  return snapshots;
}
