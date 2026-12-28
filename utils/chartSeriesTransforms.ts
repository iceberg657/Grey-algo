import type { ChartCandle, ChartTypeId } from '../types/charting';

export interface ChartTypeOption {
  id: ChartTypeId;
  label: string;
  shortLabel: string;
  description: string;
}

export const CHART_TYPE_OPTIONS: ChartTypeOption[] = [
  {
    id: 'candles',
    label: 'Candles',
    shortLabel: 'Candles',
    description: 'Standard OHLC candlesticks.',
  },
  {
    id: 'hollow_candles',
    label: 'Hollow Candles',
    shortLabel: 'Hollow',
    description: 'Hollow bullish bodies and filled bearish bodies.',
  },
  {
    id: 'heikin_ashi',
    label: 'Heikin Ashi',
    shortLabel: 'Heikin Ashi',
    description: 'Smoothed trend candles averaged from OHLC.',
  },
  {
    id: 'line',
    label: 'Line',
    shortLabel: 'Line',
    description: 'Clean closing-price line chart.',
  },
  {
    id: 'line_markers',
    label: 'Line with Markers',
    shortLabel: 'Line + Dots',
    description: 'Closing-price line with data-point markers.',
  },
  {
    id: 'footprint',
    label: 'Footprint',
    shortLabel: 'Footprint',
    description: 'Estimated OHLCV price-bin buy/sell delta per bar.',
  },
  {
    id: 'volume_profile',
    label: 'Volume Profile',
    shortLabel: 'Vol Profile',
    description: 'Candles with integrated visible-range volume profile.',
  },
];

export function resolveChartType(raw?: ChartTypeId | string | null): ChartTypeId {
  switch (raw) {
    case 'hollow_candles':
    case 'heikin_ashi':
    case 'line':
    case 'line_markers':
    case 'footprint':
    case 'volume_profile':
    case 'candles':
      return raw;
    default:
      return 'candles';
  }
}

export function getChartTypeMeta(chartType: ChartTypeId): ChartTypeOption {
  return CHART_TYPE_OPTIONS.find((opt) => opt.id === chartType) || CHART_TYPE_OPTIONS[0];
}

/**
 * Standard Heikin Ashi transform preserving exact bar timestamps and volume.
 */
export function computeHeikinAshiCandles(candles: ChartCandle[]): ChartCandle[] {
  if (candles.length === 0) return [];
  const out: ChartCandle[] = new Array(candles.length);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen =
      i === 0 ? (c.open + c.close) / 2 : (out[i - 1].open + out[i - 1].close) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);
    out[i] = {
      time: c.time,
      open: haOpen,
      high: haHigh,
      low: haLow,
      close: haClose,
      volume: c.volume,
    };
  }
  return out;
}

export interface VolumeProfileBin {
  priceBottom: number;
  priceTop: number;
  priceMid: number;
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  inValueArea: boolean;
}

export interface RangeVolumeProfileResult {
  fromTime: number;
  toTime: number;
  minPrice: number;
  maxPrice: number;
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
  maxBinVolume: number;
  isVolumeReal: boolean;
  bins: VolumeProfileBin[];
}

/**
 * Computes a horizontal price-level Volume Profile histogram (POC, 70% Value Area VAH/VAL,
 * buy/sell volume split) across a slice of candles.
 *
 * When real feed volume is absent or zero across the range, `isVolumeReal` is set to `false`
 * and an OHLC range-weighted activity proxy is used only for visual range profiling tools
 * so callers can disclose the source honestly.
 */
export function computeRangeVolumeProfile(
  candles: ChartCandle[],
  numBins: number = 28
): RangeVolumeProfileResult | null {
  if (!candles || candles.length === 0) return null;

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  let positiveVolCount = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
    if (typeof c.volume === 'number' && Number.isFinite(c.volume) && c.volume > 0) {
      positiveVolCount++;
    }
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) return null;
  const span = maxPrice - minPrice;
  if (span <= 0) return null;

  const isVolumeReal = positiveVolCount > 0;
  const binCount = Math.max(8, Math.min(64, Math.floor(numBins)));
  const binSize = span / binCount;

  const bins: VolumeProfileBin[] = new Array(binCount);
  for (let b = 0; b < binCount; b++) {
    const priceBottom = minPrice + b * binSize;
    const priceTop = b === binCount - 1 ? maxPrice : priceBottom + binSize;
    bins[b] = {
      priceBottom,
      priceTop,
      priceMid: (priceBottom + priceTop) / 2,
      totalVolume: 0,
      buyVolume: 0,
      sellVolume: 0,
      inValueArea: false,
    };
  }

  let totalVolume = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const barRange = Math.max(c.high - c.low, binSize * 0.1);
    const vol = isVolumeReal
      ? Math.max(0, Number(c.volume || 0))
      : Math.max(1e-6, c.high - c.low);
    if (vol <= 0) continue;

    // Estimate directional volume share cleanly from close position within candle range
    const closeRatio = Math.max(0, Math.min(1, (c.close - c.low) / barRange));
    const buyShare = c.close >= c.open
      ? 0.5 + 0.35 * Math.max(0, closeRatio - 0.3)
      : 0.5 - 0.35 * Math.max(0, 0.7 - closeRatio);
    const clampedBuy = Math.max(0.15, Math.min(0.85, buyShare));

    const startBin = Math.max(0, Math.min(binCount - 1, Math.floor((c.low - minPrice) / binSize)));
    const endBin = Math.max(0, Math.min(binCount - 1, Math.floor((c.high - minPrice) / binSize)));

    if (startBin === endBin) {
      bins[startBin].totalVolume += vol;
      bins[startBin].buyVolume += vol * clampedBuy;
      bins[startBin].sellVolume += vol * (1 - clampedBuy);
      totalVolume += vol;
      continue;
    }

    // Distribute volume proportionally to bar overlap inside each price bin
    let overlapSum = 0;
    for (let b = startBin; b <= endBin; b++) {
      const ov = Math.min(c.high, bins[b].priceTop) - Math.max(c.low, bins[b].priceBottom);
      if (ov > 0) overlapSum += ov;
    }
    const denom = overlapSum > 0 ? overlapSum : endBin - startBin + 1;
    for (let b = startBin; b <= endBin; b++) {
      const ov = overlapSum > 0
        ? Math.max(0, Math.min(c.high, bins[b].priceTop) - Math.max(c.low, bins[b].priceBottom))
        : 1;
      const portion = vol * (ov / denom);
      bins[b].totalVolume += portion;
      bins[b].buyVolume += portion * clampedBuy;
      bins[b].sellVolume += portion * (1 - clampedBuy);
      totalVolume += portion;
    }
  }

  if (totalVolume <= 0) return null;

  let pocIdx = 0;
  let maxBinVolume = 0;
  for (let b = 0; b < binCount; b++) {
    if (bins[b].totalVolume > maxBinVolume) {
      maxBinVolume = bins[b].totalVolume;
      pocIdx = b;
    }
  }

  // Standard 70% Value Area expansion around POC
  const targetArea = totalVolume * 0.7;
  let areaVol = bins[pocIdx].totalVolume;
  bins[pocIdx].inValueArea = true;
  let lowIdx = pocIdx;
  let highIdx = pocIdx;

  while (areaVol < targetArea && (lowIdx > 0 || highIdx < binCount - 1)) {
    const downVol = lowIdx > 0 ? bins[lowIdx - 1].totalVolume : -1;
    const upVol = highIdx < binCount - 1 ? bins[highIdx + 1].totalVolume : -1;
    if (upVol >= downVol && highIdx < binCount - 1) {
      highIdx++;
      bins[highIdx].inValueArea = true;
      areaVol += bins[highIdx].totalVolume;
    } else if (lowIdx > 0) {
      lowIdx--;
      bins[lowIdx].inValueArea = true;
      areaVol += bins[lowIdx].totalVolume;
    } else {
      break;
    }
  }

  return {
    fromTime: candles[0].time,
    toTime: candles[candles.length - 1].time,
    minPrice,
    maxPrice,
    poc: bins[pocIdx].priceMid,
    vah: bins[highIdx].priceTop,
    val: bins[lowIdx].priceBottom,
    totalVolume,
    maxBinVolume,
    isVolumeReal,
    bins,
  };
}

export interface FootprintCell {
  priceBottom: number;
  priceTop: number;
  priceMid: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  totalVolume: number;
  isPoc: boolean;
}

export interface FootprintBarData {
  time: number;
  totalVolume: number;
  barDelta: number;
  isVolumeReal: boolean;
  maxCellVolume: number;
  cells: FootprintCell[];
}

/**
 * Computes deterministic OHLCV-derived footprint cells for a single candle.
 * Because historical broker candles do not carry raw Level-2 tick prints,
 * buy/sell volume splits are estimated from candle geometry (close/body/wicks).
 */
export function computeFootprintBar(
  candle: ChartCandle,
  binsPerBar: number = 6
): FootprintBarData {
  const span = candle.high - candle.low;
  const hasRealVol =
    typeof candle.volume === 'number' && Number.isFinite(candle.volume) && candle.volume > 0;
  const baseVol = hasRealVol ? Number(candle.volume) : 100;

  if (span <= 0) {
    const buy = candle.close >= candle.open ? baseVol * 0.6 : baseVol * 0.4;
    const sell = baseVol - buy;
    return {
      time: candle.time,
      totalVolume: baseVol,
      barDelta: buy - sell,
      isVolumeReal: hasRealVol,
      maxCellVolume: baseVol,
      cells: [
        {
          priceBottom: candle.low,
          priceTop: candle.high,
          priceMid: candle.close,
          buyVolume: buy,
          sellVolume: sell,
          delta: buy - sell,
          totalVolume: baseVol,
          isPoc: true,
        },
      ],
    };
  }

  const count = Math.max(3, Math.min(10, binsPerBar));
  const step = span / count;
  const bodyLow = Math.min(candle.open, candle.close);
  const bodyHigh = Math.max(candle.open, candle.close);
  const bullish = candle.close >= candle.open;
  const closePos = (candle.close - candle.low) / span;

  const weights = new Array<number>(count);
  let weightSum = 0;

  for (let b = 0; b < count; b++) {
    const bot = candle.low + b * step;
    const top = b === count - 1 ? candle.high : bot + step;
    const mid = (bot + top) / 2;
    const inBody = mid >= bodyLow && mid <= bodyHigh;
    // Higher activity inside body and near close; lighter on outer wick tails
    const distFromClose = Math.abs((mid - candle.low) / span - closePos);
    const w = (inBody ? 1.45 : 0.75) * (1.2 - Math.min(0.65, distFromClose * 0.7));
    weights[b] = w;
    weightSum += w;
  }

  const cells: FootprintCell[] = new Array(count);
  let maxCellVolume = 0;
  let pocIdx = 0;
  let barDelta = 0;

  for (let b = 0; b < count; b++) {
    const bot = candle.low + b * step;
    const top = b === count - 1 ? candle.high : bot + step;
    const mid = (bot + top) / 2;
    const cellVol = (weights[b] / weightSum) * baseVol;
    const relPos = (mid - candle.low) / span;

    // Upper wick shows selling rejection, lower wick shows buying defense, body aligns with bar close bias
    let buyRatio = bullish ? 0.54 + (relPos - 0.5) * 0.24 : 0.44 - (relPos - 0.5) * 0.24;
    if (mid > bodyHigh) {
      buyRatio -= 0.14;
    } else if (mid < bodyLow) {
      buyRatio += 0.14;
    }
    buyRatio = Math.max(0.12, Math.min(0.88, buyRatio));

    const buyVolume = cellVol * buyRatio;
    const sellVolume = cellVol - buyVolume;
    const delta = buyVolume - sellVolume;
    barDelta += delta;

    if (cellVol > maxCellVolume) {
      maxCellVolume = cellVol;
      pocIdx = b;
    }

    cells[b] = {
      priceBottom: bot,
      priceTop: top,
      priceMid: mid,
      buyVolume,
      sellVolume,
      delta,
      totalVolume: cellVol,
      isPoc: false,
    };
  }

  if (cells[pocIdx]) cells[pocIdx].isPoc = true;

  return {
    time: candle.time,
    totalVolume: baseVol,
    barDelta,
    isVolumeReal: hasRealVol,
    maxCellVolume,
    cells,
  };
}

export function formatCompactVolume(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return `${sign}${Math.round(abs)}`;
}
