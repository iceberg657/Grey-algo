import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  Coordinate,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import {
  DEFAULT_FIB_EXTENSION_LEVELS,
  DEFAULT_FIB_RETRACEMENT_LEVELS,
  type ChartCandle,
  type ChartDrawing,
  type ChartInstrumentSpec,
  type ChartTypeId,
  type DrawingAnchorPoint,
} from '../types/charting';
import { computePositionMetrics } from './positionSizingMath';
import type { CustomOverlayZoneSpec, CustomVolumeProfileSpec } from './chartCustomIndicators';
import {
  computeFootprintBar,
  computeRangeVolumeProfile,
  formatCompactVolume,
  type RangeVolumeProfileResult,
} from './chartSeriesTransforms';

export interface PixelPoint {
  x: number;
  y: number;
}

export function hexToRgba(hex: string, alpha: number): string {
  if (!hex) return `rgba(16, 185, 129, ${alpha})`;
  if (hex.startsWith('rgba') || hex.startsWith('rgb')) return hex;
  const clean = hex.trim().replace('#', '');
  let r = 0;
  let g = 0;
  let b = 0;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length === 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return `rgba(16, 185, 129, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface DrawingHitResult {
  drawingId: string;
  handleIndex: number | null; // null = body hit (move whole drawing), 0..N = specific anchor handle
}

/**
 * Resolves any UTC unix timestamp (seconds) to canvas X coordinate,
 * falling back to linear candle-index interpolation when time is between bars or in future whitespace.
 */
export function resolveTimeToX(
  chart: IChartApi,
  candles: ChartCandle[],
  granularitySec: number,
  time: number
): number | null {
  const ts = chart.timeScale();
  const direct = ts.timeToCoordinate(time as Time);
  if (direct !== null) return direct;
  if (!candles || candles.length < 2) return null;

  const first = candles[0].time;
  const last = candles[candles.length - 1].time;

  if (time <= first) {
    const x0 = ts.logicalToCoordinate(0 as any);
    const x1 = ts.logicalToCoordinate(1 as any);
    if (x0 === null || x1 === null) return null;
    const barPx = Math.max(1, x1 - x0);
    const barsBefore = (first - time) / Math.max(1, granularitySec);
    return x0 - barsBefore * barPx;
  }

  if (time >= last) {
    const lastIdx = candles.length - 1;
    const xLast = ts.logicalToCoordinate(lastIdx as any);
    const xPrev = ts.logicalToCoordinate((lastIdx - 1) as any);
    if (xLast === null || xPrev === null) return null;
    const barPx = Math.max(1, xLast - xPrev);
    const barsAfter = (time - last) / Math.max(1, granularitySec);
    return xLast + barsAfter * barPx;
  }

  // Binary search nearest candle
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time === time) {
      return ts.logicalToCoordinate(mid as any);
    }
    if (candles[mid].time < time) lo = mid + 1;
    else hi = mid - 1;
  }
  const idxA = Math.max(0, hi);
  const idxB = Math.min(candles.length - 1, lo);
  const xA = ts.logicalToCoordinate(idxA as any);
  const xB = ts.logicalToCoordinate(idxB as any);
  if (xA === null || xB === null) return null;
  if (idxA === idxB || candles[idxB].time === candles[idxA].time) return xA;
  const ratio = (time - candles[idxA].time) / (candles[idxB].time - candles[idxA].time);
  return xA + ratio * (xB - xA);
}

/**
 * Converts canvas X coordinate to UTC unix timestamp (seconds),
 * handling future whitespace and off-candle positions smoothly.
 */
export function resolveXToTime(
  chart: IChartApi,
  candles: ChartCandle[],
  granularitySec: number,
  x: number
): number | null {
  if (!candles || candles.length === 0) return null;
  const ts = chart.timeScale();
  const direct = ts.coordinateToTime(x as Coordinate);
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;

  const logical = ts.coordinateToLogical(x as Coordinate);
  if (logical === null) return null;

  const lastIdx = candles.length - 1;
  if (logical <= 0) {
    return Math.round(candles[0].time + logical * granularitySec);
  }
  if (logical >= lastIdx) {
    return Math.round(candles[lastIdx].time + (logical - lastIdx) * granularitySec);
  }
  const floorIdx = Math.floor(logical);
  const frac = logical - floorIdx;
  const t0 = candles[floorIdx].time;
  const t1 = candles[Math.min(lastIdx, floorIdx + 1)].time;
  return Math.round(t0 + frac * (t1 - t0));
}

function pointToSegmentDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointToRayDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, ((px - x1) * dx + (py - y1) * dy) / lenSq);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function hexWithAlpha(color: string, alpha: number): string {
  if (!color.startsWith('#')) return color;
  const clean = color.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length !== 6) return color;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawVolumeProfileHistogram(
  ctx: CanvasRenderingContext2D,
  series: ISeriesApi<SeriesType, Time>,
  profile: RangeVolumeProfileResult | CustomVolumeProfileSpec,
  anchorX: number,
  maxWidth: number,
  alignRight: boolean,
  precision: number,
  options?: {
    showBox?: boolean;
    boxLeft?: number;
    boxWidth?: number;
    boxColor?: string;
    label?: string;
    labelBelowPoc?: boolean;
  }
): void {
  if (!profile.bins || profile.bins.length === 0 || profile.maxBinVolume <= 0) return;

  const yMin = series.priceToCoordinate(profile.vah);
  const yMax = series.priceToCoordinate(profile.val);
  const yTopAll = series.priceToCoordinate(profile.bins[profile.bins.length - 1].priceTop);
  const yBotAll = series.priceToCoordinate(profile.bins[0].priceBottom);

  if (options?.showBox && yTopAll !== null && yBotAll !== null && options.boxLeft !== undefined && options.boxWidth !== undefined) {
    const bt = Math.min(yTopAll, yBotAll);
    const bh = Math.max(4, Math.abs(yBotAll - yTopAll));
    ctx.save();
    ctx.fillStyle = hexToRgba(options.boxColor || '#06b6d4', 0.06);
    ctx.fillRect(options.boxLeft, bt, options.boxWidth, bh);
    ctx.strokeStyle = hexToRgba(options.boxColor || '#06b6d4', 0.35);
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(options.boxLeft, bt, options.boxWidth, bh);
    ctx.restore();
  }

  ctx.save();
  for (let i = 0; i < profile.bins.length; i++) {
    const bin = profile.bins[i];
    if (bin.totalVolume <= 0) continue;
    const yt = series.priceToCoordinate(bin.priceTop);
    const yb = series.priceToCoordinate(bin.priceBottom);
    if (yt === null || yb === null) continue;

    const top = Math.min(yt, yb);
    const barH = Math.max(1.5, Math.abs(yb - yt) - 1);
    const totalW = Math.max(1, (bin.totalVolume / profile.maxBinVolume) * maxWidth);
    const buyW = (bin.buyVolume / bin.totalVolume) * totalW;
    const sellW = Math.max(0, totalW - buyW);
    const alpha = bin.inValueArea ? 0.56 : 0.24;

    if (alignRight) {
      // Bars grow leftward from anchorX
      const sellX = anchorX - sellW;
      const buyX = sellX - buyW;
      ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
      ctx.fillRect(sellX, top, sellW, barH);
      ctx.fillStyle = `rgba(16, 185, 129, ${alpha})`;
      ctx.fillRect(buyX, top, buyW, barH);
    } else {
      // Bars grow rightward from anchorX
      ctx.fillStyle = `rgba(16, 185, 129, ${alpha})`;
      ctx.fillRect(anchorX, top, buyW, barH);
      ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
      ctx.fillRect(anchorX + buyW, top, sellW, barH);
    }
  }

  // Value Area High / Low dotted markers
  const lineStart = alignRight ? anchorX - maxWidth : anchorX;
  const lineEnd = options?.boxLeft !== undefined && options?.boxWidth !== undefined && !alignRight
    ? options.boxLeft + options.boxWidth
    : alignRight
      ? anchorX
      : anchorX + maxWidth;

  if (yMin !== null) {
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.72)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(lineStart, yMin);
    ctx.lineTo(lineEnd, yMin);
    ctx.stroke();
  }
  if (yMax !== null) {
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.72)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(lineStart, yMax);
    ctx.lineTo(lineEnd, yMax);
    ctx.stroke();
  }

  // POC solid highlight line
  const yPoc = series.priceToCoordinate(profile.poc);
  if (yPoc !== null) {
    ctx.strokeStyle = '#06b6d4';
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(lineStart, yPoc);
    ctx.lineTo(lineEnd, yPoc);
    ctx.stroke();

    const pocTag = `${options?.label ? `${options.label} • ` : ''}POC ${profile.poc.toFixed(precision)}${profile.isVolumeReal ? '' : ' (Est)'}`;
    ctx.font = '600 10px "JetBrains Mono", monospace';
    const tw = ctx.measureText(pocTag).width + 10;
    const tagX = alignRight ? Math.max(4, anchorX - tw - 4) : lineStart + 4;
    const tagY = options?.labelBelowPoc ? yPoc + 3 : yPoc - 18;
    ctx.fillStyle = 'rgba(8, 145, 178, 0.9)';
    ctx.fillRect(tagX, tagY, tw, 15);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(pocTag, tagX + 5, tagY + 11);
  }
  ctx.restore();
}

class ChartDrawingPaneRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly getState: () => {
      drawings: ChartDrawing[];
      draftDrawing: ChartDrawing | null;
      selectedId: string | null;
      customZones: CustomOverlayZoneSpec[];
      customVolumeProfiles: CustomVolumeProfileSpec[];
      chartType: ChartTypeId;
      chart: IChartApi | null;
      series: ISeriesApi<SeriesType, Time> | null;
      candles: ChartCandle[];
      granularitySec: number;
      precision: number;
      instrument: ChartInstrumentSpec | null;
    }
  ) {}

  draw(target: CanvasRenderingTarget2D): void {
    const state = this.getState();
    const {
      chart,
      series,
      candles,
      granularitySec,
      precision,
      drawings,
      draftDrawing,
      selectedId,
      instrument,
      customZones,
      customVolumeProfiles,
      chartType,
    } = state;
    if (!chart || !series) return;

    const list = draftDrawing ? [...drawings, draftDrawing] : drawings;
    const hasCustomOverlays =
      (customZones && customZones.length > 0) ||
      (customVolumeProfiles && customVolumeProfiles.length > 0) ||
      chartType === 'footprint' ||
      chartType === 'volume_profile';
    if (list.length === 0 && !hasCustomOverlays) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const width = mediaSize.width;
      const height = mediaSize.height;

      const toPx = (pt: DrawingAnchorPoint): PixelPoint | null => {
        const y = series.priceToCoordinate(pt.price);
        if (y === null) return null;
        const x = resolveTimeToX(chart, candles, granularitySec, pt.time);
        if (x === null) return null;
        return { x, y };
      };

      const applyLineStyle = (style: ChartDrawing['lineStyle']) => {
        if (style === 'dashed') ctx.setLineDash([6, 4]);
        else if (style === 'dotted') ctx.setLineDash([2, 4]);
        else ctx.setLineDash([]);
      };

      // Render indicator zones (e.g. 0 to 0.236 Entry/Momentum Zone) beneath user drawings
      if (customZones && customZones.length > 0) {
        for (const z of customZones) {
          const x1 = resolveTimeToX(chart, candles, granularitySec, z.fromTime);
          const x2 = resolveTimeToX(chart, candles, granularitySec, z.toTime + granularitySec * 2);
          const yTop = series.priceToCoordinate(z.topPrice);
          const yBot = series.priceToCoordinate(z.bottomPrice);
          if (x1 === null || x2 === null || yTop === null || yBot === null) continue;

          const zx = Math.min(x1, x2);
          const zw = Math.max(40, Math.abs(x2 - x1));
          const zy = Math.min(yTop, yBot);
          const zh = Math.max(2, Math.abs(yBot - yTop));

          ctx.save();
          ctx.fillStyle = hexToRgba(z.fillColor, z.fillOpacity ?? 0.1);
          ctx.fillRect(zx, zy, zw, zh);

          if (z.label) {
            ctx.font = '600 10px "JetBrains Mono", monospace';
            const tw = ctx.measureText(z.label).width + 10;
            const badgeY = zy + 4;
            ctx.fillStyle = hexToRgba(z.borderColor || z.fillColor, 0.85);
            ctx.fillRect(zx + 6, badgeY, tw, 15);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(z.label, zx + 11, badgeY + 11);
          }
          ctx.restore();
        }
      }

      // Render auto-anchored GreyAlpha Custom Volume Profile histograms
      if (customVolumeProfiles && customVolumeProfiles.length > 0 && candles.length > 0) {
        for (const vp of customVolumeProfiles) {
          const x1 = resolveTimeToX(chart, candles, granularitySec, vp.fromTime);
          const x2 = resolveTimeToX(chart, candles, granularitySec, vp.toTime);
          if (x1 === null || x2 === null) continue;
          const left = Math.min(x1, x2);
          const spanPx = Math.max(80, Math.abs(x2 - x1));
          const maxBarW = Math.min(Math.max(48, width * 0.18), spanPx * 0.42);
          drawVolumeProfileHistogram(ctx, series, vp, Math.max(4, left), maxBarW, false, precision, {
            showBox: true,
            boxLeft: left,
            boxWidth: spanPx,
            boxColor: '#06b6d4',
            label: vp.label || 'Auto VP',
          });
        }
      }

      // Integrated Volume Profile chart mode (visible-range right-edge histogram)
      if (chartType === 'volume_profile' && candles.length > 0) {
        const logicalRange = chart.timeScale().getVisibleLogicalRange();
        const fromIdx = logicalRange ? Math.max(0, Math.floor(logicalRange.from)) : Math.max(0, candles.length - 120);
        const toIdx = logicalRange ? Math.min(candles.length - 1, Math.ceil(logicalRange.to)) : candles.length - 1;
        if (toIdx >= fromIdx) {
          const visibleSlice = candles.slice(fromIdx, toIdx + 1);
          const vp = computeRangeVolumeProfile(visibleSlice, 32);
          if (vp) {
            const maxBarW = Math.max(56, Math.min(180, width * 0.22));
            drawVolumeProfileHistogram(ctx, series, vp, width - 4, maxBarW, true, precision, {
              label: `VP (${visibleSlice.length}b)`,
              labelBelowPoc: false,
            });
          }
        }
      }

      // Footprint chart mode (OHLCV-derived price-bin buy/sell delta bars)
      if (chartType === 'footprint' && candles.length > 0) {
        const logicalRange = chart.timeScale().getVisibleLogicalRange();
        const fromIdx = logicalRange ? Math.max(0, Math.floor(logicalRange.from) - 1) : Math.max(0, candles.length - 80);
        const toIdx = logicalRange ? Math.min(candles.length - 1, Math.ceil(logicalRange.to) + 1) : candles.length - 1;

        let barSpacingPx = 12;
        if (toIdx > fromIdx) {
          const firstX = resolveTimeToX(chart, candles, granularitySec, candles[fromIdx].time);
          const lastX = resolveTimeToX(chart, candles, granularitySec, candles[toIdx].time);
          if (firstX !== null && lastX !== null) {
            barSpacingPx = Math.abs(lastX - firstX) / Math.max(1, toIdx - fromIdx);
          }
        }

        const cellHalfW = Math.max(2, Math.min(44, barSpacingPx * 0.44));
        const showNumbers = barSpacingPx >= 44;
        const binsPerBar = barSpacingPx >= 64 ? 8 : barSpacingPx >= 36 ? 6 : 5;
        let sawRealVol = false;

        ctx.save();
        for (let i = fromIdx; i <= toIdx; i++) {
          const c = candles[i];
          const cx = resolveTimeToX(chart, candles, granularitySec, c.time);
          if (cx === null || cx < -cellHalfW - 4 || cx > width + cellHalfW + 4) continue;
          const yHigh = series.priceToCoordinate(c.high);
          const yLow = series.priceToCoordinate(c.low);
          const yOpen = series.priceToCoordinate(c.open);
          const yClose = series.priceToCoordinate(c.close);
          if (yHigh === null || yLow === null || yOpen === null || yClose === null) continue;

          const fp = computeFootprintBar(c, binsPerBar);
          if (fp.isVolumeReal) sawRealVol = true;
          const bullBar = c.close >= c.open;

          // Center wick backbone
          ctx.strokeStyle = bullBar ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(cx, yHigh);
          ctx.lineTo(cx, yLow);
          ctx.stroke();

          if (barSpacingPx < 12) {
            // Compact delta bar when zoomed far out
            const bodyTop = Math.min(yOpen, yClose);
            const bodyH = Math.max(2, Math.abs(yClose - yOpen));
            ctx.fillStyle = fp.barDelta >= 0 ? 'rgba(16, 185, 129, 0.8)' : 'rgba(239, 68, 68, 0.8)';
            ctx.fillRect(cx - cellHalfW, bodyTop, cellHalfW * 2, bodyH);
            continue;
          }

          // Price-bin footprint cells
          for (const cell of fp.cells) {
            const ct = series.priceToCoordinate(cell.priceTop);
            const cb = series.priceToCoordinate(cell.priceBottom);
            if (ct === null || cb === null) continue;
            const y0 = Math.min(ct, cb);
            const h = Math.max(1.5, Math.abs(cb - ct) - 0.5);
            const intensity = fp.maxCellVolume > 0 ? cell.totalVolume / fp.maxCellVolume : 0.4;
            const isPos = cell.delta >= 0;

            if (showNumbers && h >= 10) {
              // Dual bid/ask column cell
              const sellAlpha = Math.max(0.16, Math.min(0.68, (cell.sellVolume / Math.max(1e-6, fp.maxCellVolume)) * 0.85));
              const buyAlpha = Math.max(0.16, Math.min(0.68, (cell.buyVolume / Math.max(1e-6, fp.maxCellVolume)) * 0.85));
              ctx.fillStyle = `rgba(239, 68, 68, ${sellAlpha.toFixed(2)})`;
              ctx.fillRect(cx - cellHalfW, y0, cellHalfW - 0.5, h);
              ctx.fillStyle = `rgba(16, 185, 129, ${buyAlpha.toFixed(2)})`;
              ctx.fillRect(cx + 0.5, y0, cellHalfW - 0.5, h);

              ctx.font = '600 9px "JetBrains Mono", monospace';
              ctx.fillStyle = '#f8fafc';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              const midY = y0 + h / 2;
              ctx.fillText(formatCompactVolume(cell.sellVolume), cx - cellHalfW / 2, midY);
              ctx.fillText(formatCompactVolume(cell.buyVolume), cx + cellHalfW / 2, midY);
              ctx.textAlign = 'start';
              ctx.textBaseline = 'alphabetic';
            } else {
              // Imbalance intensity bar centered on wick
              const barW = Math.max(3, cellHalfW * 2 * Math.max(0.35, intensity));
              ctx.fillStyle = isPos
                ? `rgba(16, 185, 129, ${(0.28 + intensity * 0.52).toFixed(2)})`
                : `rgba(239, 68, 68, ${(0.28 + intensity * 0.52).toFixed(2)})`;
              ctx.fillRect(cx - barW / 2, y0, barW, h);
            }

            if (cell.isPoc) {
              ctx.strokeStyle = 'rgba(250, 204, 21, 0.92)';
              ctx.lineWidth = 1;
              ctx.strokeRect(cx - cellHalfW, y0, cellHalfW * 2, h);
            }
          }

          // Open/Close notch markers so candle direction remains immediately readable
          ctx.strokeStyle = bullBar ? '#34d399' : '#f87171';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx - cellHalfW - 2, yOpen);
          ctx.lineTo(cx - cellHalfW + 2, yOpen);
          ctx.moveTo(cx + cellHalfW - 2, yClose);
          ctx.lineTo(cx + cellHalfW + 2, yClose);
          ctx.stroke();

          // Bar delta badge beneath low when zoomed in
          if (barSpacingPx >= 28 && yLow + 15 < height - 4) {
            const deltaText = `${fp.barDelta >= 0 ? '+' : ''}${formatCompactVolume(fp.barDelta)}`;
            ctx.font = '600 9px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = fp.barDelta >= 0 ? '#34d399' : '#f87171';
            ctx.fillText(deltaText, cx, yLow + 12);
            ctx.textAlign = 'start';
          }
        }

        // Honest footprint attribution note
        const fpNote = sawRealVol
          ? 'Est. OHLCV Footprint (bar-derived split)'
          : 'Est. OHLC Footprint (no feed volume)';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        const nw = ctx.measureText(fpNote).width + 12;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fillRect(8, height - 24, nw, 17);
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(fpNote, 14, height - 12);
        ctx.restore();
      }

      for (const d of list) {
        if (d.visible === false || d.points.length === 0) continue;
        const isSelected = d.id === selectedId;
        const p1 = toPx(d.points[0]);
        const p2 = d.points[1] ? toPx(d.points[1]) : null;
        const p3 = d.points[2] ? toPx(d.points[2]) : null;

        ctx.save();
        ctx.strokeStyle = d.color;
        ctx.fillStyle = d.color;
        ctx.lineWidth = Math.max(1, d.lineWidth || 1.5);
        applyLineStyle(d.lineStyle);

        if ((d.tool === 'long_position' || d.tool === 'short_position') && d.points.length >= 3 && p1 && p2 && p3) {
          const isLong = d.tool === 'long_position';
          const entryPt = d.points[0];
          const slPt = d.points[1];
          const tpPt = d.points[2];
          const windowEndTime = Math.max(slPt.time, tpPt.time);
          const xLeft = Math.min(p1.x, Math.max(p2.x, p3.x));
          const xRight = Math.max(p1.x + 80, p2.x, p3.x);
          const boxW = Math.max(80, xRight - xLeft);

          const yEntry = p1.y;
          const ySl = p2.y;
          const yTp = p3.y;

          const metrics = computePositionMetrics({
            side: isLong ? 'LONG' : 'SHORT',
            entryPrice: entryPt.price,
            stopLossPrice: slPt.price,
            takeProfitPrice: tpPt.price,
            config: d.positionConfig,
            instrument,
          });

          const targetColor = d.targetColor || '#10b981';
          const stopColor = d.stopColor || '#ef4444';
          const fillOpacity = typeof d.fillOpacity === 'number' ? d.fillOpacity : 0.18;
          const showBorder = Boolean(d.showBorder); // Default false: borderlines removed for clean, borderless shading

          // Evaluate TradingView-style price tracking across candles inside [entryPt.time, windowEndTime]
          type TrackStatus = 'PENDING' | 'OPEN' | 'TARGET_HIT' | 'STOPPED' | 'EXITED_WINDOW';
          let trackStatus: TrackStatus = 'PENDING';
          let exitTime = entryPt.time;
          let exitPrice = entryPt.price;
          let lastInWindow: ChartCandle | null = null;
          const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;

          if (candles.length > 0 && latestCandle && latestCandle.time >= entryPt.time) {
            for (let i = 0; i < candles.length; i++) {
              const c = candles[i];
              if (c.time < entryPt.time) continue;
              if (c.time > windowEndTime) break;
              lastInWindow = c;

              // Check TP / SL hits on subsequent candles after entry bar
              if (c.time > entryPt.time) {
                if (isLong) {
                  if (c.low <= slPt.price) {
                    trackStatus = 'STOPPED';
                    exitTime = c.time;
                    exitPrice = slPt.price;
                    break;
                  }
                  if (c.high >= tpPt.price) {
                    trackStatus = 'TARGET_HIT';
                    exitTime = c.time;
                    exitPrice = tpPt.price;
                    break;
                  }
                } else {
                  if (c.high >= slPt.price) {
                    trackStatus = 'STOPPED';
                    exitTime = c.time;
                    exitPrice = slPt.price;
                    break;
                  }
                  if (c.low <= tpPt.price) {
                    trackStatus = 'TARGET_HIT';
                    exitTime = c.time;
                    exitPrice = tpPt.price;
                    break;
                  }
                }
              }
            }

            if (trackStatus === 'PENDING' && lastInWindow) {
              if (latestCandle.time > windowEndTime) {
                trackStatus = 'EXITED_WINDOW';
                exitTime = windowEndTime;
                exitPrice = lastInWindow.close;
              } else {
                trackStatus = 'OPEN';
                exitTime = lastInWindow.time;
                exitPrice = lastInWindow.close;
              }
            }
          }

          const riskDist = Math.abs(entryPt.price - slPt.price);
          const pnlDiff = isLong ? exitPrice - entryPt.price : entryPt.price - exitPrice;
          const rMultiple = riskDist > 0 ? pnlDiff / riskDist : 0;
          const isProfit = trackStatus === 'TARGET_HIT' || (trackStatus !== 'STOPPED' && pnlDiff >= 0);
          const trackColor = isProfit ? targetColor : stopColor;

          // Base Reward zone (Target / Take Profit)
          const rewardTop = Math.min(yEntry, yTp);
          const rewardH = Math.max(2, Math.abs(yTp - yEntry));
          ctx.fillStyle = hexToRgba(targetColor, fillOpacity);
          ctx.fillRect(xLeft, rewardTop, boxW, rewardH);
          if (showBorder) {
            ctx.strokeStyle = hexToRgba(targetColor, 0.85);
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            ctx.strokeRect(xLeft, rewardTop, boxW, rewardH);
          }

          // Base Risk zone (Stop / Stop Loss)
          const riskTop = Math.min(yEntry, ySl);
          const riskH = Math.max(2, Math.abs(ySl - yEntry));
          ctx.fillStyle = hexToRgba(stopColor, fillOpacity);
          ctx.fillRect(xLeft, riskTop, boxW, riskH);
          if (showBorder) {
            ctx.strokeStyle = hexToRgba(stopColor, 0.85);
            ctx.lineWidth = 1;
            ctx.setLineDash([]);
            ctx.strokeRect(xLeft, riskTop, boxW, riskH);
          }

          // TradingView-style live/completed price tracking fill, diagonal path & exit dot
          if (trackStatus !== 'PENDING') {
            const rawExitX = resolveTimeToX(chart, candles, granularitySec, exitTime);
            const rawExitY = series.priceToCoordinate(exitPrice);
            if (rawExitX !== null && rawExitY !== null) {
              const xExit = Math.max(xLeft, Math.min(xLeft + boxW, rawExitX));
              const yExit = rawExitY;
              const trackW = Math.max(1, xExit - xLeft);
              const trackTop = Math.min(yEntry, yExit);
              const trackH = Math.max(1, Math.abs(yExit - yEntry));

              // Highlighted realized/unrealized P&L region up to exit/current candle
              ctx.fillStyle = hexToRgba(trackColor, Math.min(0.42, fillOpacity + 0.14));
              ctx.fillRect(xLeft, trackTop, trackW, trackH);

              // End cap line where price hit TP/SL or exited the right edge
              if (trackStatus !== 'OPEN') {
                ctx.strokeStyle = hexToRgba(trackColor, 0.9);
                ctx.lineWidth = 1.5;
                ctx.setLineDash([]);
                ctx.beginPath();
                ctx.moveTo(xExit, trackTop);
                ctx.lineTo(xExit, trackTop + trackH);
                ctx.stroke();
              }

              // Dashed diagonal tracking trajectory from entry to current/exit price
              ctx.strokeStyle = hexToRgba(trackColor, 0.95);
              ctx.lineWidth = 1.4;
              ctx.setLineDash([4, 3]);
              ctx.beginPath();
              ctx.moveTo(xLeft, yEntry);
              ctx.lineTo(xExit, yExit);
              ctx.stroke();

              // Crisp tracking endpoint dot
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.arc(xExit, yExit, 4, 0, Math.PI * 2);
              ctx.fillStyle = trackColor;
              ctx.fill();
              ctx.lineWidth = 1.5;
              ctx.strokeStyle = '#ffffff';
              ctx.stroke();
            }
          }

          // Dashed entry centerline
          ctx.strokeStyle = '#94a3b8';
          ctx.lineWidth = 1.25;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(xLeft, yEntry);
          ctx.lineTo(xLeft + boxW, yEntry);
          ctx.stroke();

          // Single clean entry readout pill (no separate Stop / Target text banners)
          ctx.setLineDash([]);
          ctx.font = '600 10px "JetBrains Mono", monospace';
          const rSign = rMultiple >= 0 ? '+' : '';
          let statusSegment = `${metrics.lots.toFixed(2)} lots`;
          if (trackStatus === 'OPEN') {
            statusSegment = `OPEN ${rSign}${rMultiple.toFixed(2)}R`;
          } else if (trackStatus === 'TARGET_HIT') {
            statusSegment = `HIT +${Math.abs(rMultiple).toFixed(2)}R`;
          } else if (trackStatus === 'STOPPED') {
            statusSegment = `SL -${Math.abs(rMultiple).toFixed(2)}R`;
          } else if (trackStatus === 'EXITED_WINDOW') {
            statusSegment = `EXIT ${rSign}${rMultiple.toFixed(2)}R`;
          }
          const midLabel = `${metrics.side}  ${statusSegment}  |  R:R ${metrics.riskRewardRatio.toFixed(2)}`;
          const midTw = ctx.measureText(midLabel).width + 12;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
          ctx.fillRect(xLeft + 6, yEntry - 9, midTw, 18);
          ctx.strokeStyle = isSelected
            ? '#60a5fa'
            : trackStatus !== 'PENDING'
              ? hexToRgba(trackColor, 0.75)
              : '#334155';
          ctx.lineWidth = 1;
          ctx.strokeRect(xLeft + 6, yEntry - 9, midTw, 18);
          ctx.fillStyle = '#f8fafc';
          ctx.fillText(midLabel, xLeft + 12, yEntry + 3);
        } else if (d.tool === 'horizontal_line') {
          const y = series.priceToCoordinate(d.points[0].price);
          if (y !== null) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
            ctx.stroke();

            ctx.setLineDash([]);
            const label = d.text ? `${d.text} (${d.points[0].price.toFixed(precision)})` : d.points[0].price.toFixed(precision);
            ctx.font = '600 10px "JetBrains Mono", monospace';
            const tw = ctx.measureText(label).width + 10;
            ctx.fillStyle = d.color;
            ctx.fillRect(8, y - 16, tw, 15);
            ctx.fillStyle = '#080b11';
            ctx.fillText(label, 13, y - 5);
          }
        } else if (d.tool === 'vertical_line') {
          const x = resolveTimeToX(chart, candles, granularitySec, d.points[0].time);
          if (x !== null) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
            ctx.stroke();
          }
        } else if (d.tool === 'trendline' && p1 && p2) {
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        } else if (d.tool === 'ray' && p1 && p2) {
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const len = Math.hypot(dx, dy);
          if (len > 0.5) {
            const scale = ((width + height) * 2) / len;
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p1.x + dx * scale, p1.y + dy * scale);
            ctx.stroke();
          }
        } else if (d.tool === 'rectangle' && p1 && p2) {
          const rx = Math.min(p1.x, p2.x);
          const ry = Math.min(p1.y, p2.y);
          const rw = Math.abs(p2.x - p1.x);
          const rh = Math.abs(p2.y - p1.y);
          ctx.fillStyle = hexWithAlpha(d.color, d.fillOpacity ?? 0.14);
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeRect(rx, ry, rw, rh);
        } else if (d.tool === 'fib_retracement' && p1 && p2) {
          const levels = (d.fibLevels && d.fibLevels.length > 0 ? d.fibLevels : DEFAULT_FIB_RETRACEMENT_LEVELS).filter(
            (l) => l.enabled
          );
          const minX = Math.min(p1.x, p2.x);
          const maxX = Math.max(p1.x, p2.x, minX + 140);
          const priceDiff = d.points[0].price - d.points[1].price;

          ctx.save();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = hexWithAlpha(d.color, 0.5);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
          ctx.restore();

          ctx.font = '600 10px "JetBrains Mono", monospace';
          for (const lvl of levels) {
            const lvlPrice = d.points[1].price + priceDiff * lvl.ratio;
            const ly = series.priceToCoordinate(lvlPrice);
            if (ly === null) continue;
            const c = lvl.color || d.color;
            ctx.strokeStyle = c;
            ctx.lineWidth = lvl.ratio === 0.5 || lvl.ratio === 0.618 ? 1.5 : 1;
            ctx.setLineDash(lvl.ratio === 0 || lvl.ratio === 1 ? [] : [4, 3]);
            ctx.beginPath();
            ctx.moveTo(minX, ly);
            ctx.lineTo(maxX, ly);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = c;
            ctx.fillText(`${lvl.ratio.toFixed(3)} (${lvlPrice.toFixed(precision)})`, minX + 4, ly - 3);
          }
        } else if (d.tool === 'fib_extension' && p1 && p2) {
          const anchorBase = d.points[2] ?? d.points[1];
          const pBase = p3 ?? p2;
          const levels = (d.fibLevels && d.fibLevels.length > 0 ? d.fibLevels : DEFAULT_FIB_EXTENSION_LEVELS).filter(
            (l) => l.enabled
          );
          const impulse = d.points[1].price - d.points[0].price;
          const minX = Math.min(p1.x, p2.x, pBase.x);
          const maxX = Math.max(p1.x, p2.x, pBase.x, minX + 160);

          ctx.save();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = hexWithAlpha(d.color, 0.5);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          if (p3) ctx.lineTo(p3.x, p3.y);
          ctx.stroke();
          ctx.restore();

          ctx.font = '600 10px "JetBrains Mono", monospace';
          for (const lvl of levels) {
            const lvlPrice = anchorBase.price + impulse * lvl.ratio;
            const ly = series.priceToCoordinate(lvlPrice);
            if (ly === null) continue;
            const c = lvl.color || d.color;
            ctx.strokeStyle = c;
            ctx.lineWidth = lvl.ratio === 1.0 || lvl.ratio === 1.618 ? 1.5 : 1;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(minX, ly);
            ctx.lineTo(maxX, ly);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = c;
            ctx.fillText(`EXT ${lvl.ratio.toFixed(3)} (${lvlPrice.toFixed(precision)})`, minX + 4, ly - 3);
          }
        } else if (d.tool === 'volume_profile' && p1 && p2) {
          const minT = Math.min(d.points[0].time, d.points[1].time);
          const maxT = Math.max(d.points[0].time, d.points[1].time);
          const rangeCandles = candles.filter((c) => c.time >= minT && c.time <= maxT);
          const left = Math.min(p1.x, p2.x);
          const right = Math.max(p1.x, p2.x);
          const boxW = Math.max(24, right - left);

          if (rangeCandles.length > 0) {
            const vp = computeRangeVolumeProfile(rangeCandles, 28);
            if (vp) {
              const histW = Math.max(20, Math.min(boxW * 0.65, 190));
              drawVolumeProfileHistogram(ctx, series, vp, left, histW, false, precision, {
                showBox: true,
                boxLeft: left,
                boxWidth: boxW,
                boxColor: d.color || '#06b6d4',
                label: 'FRVP',
              });
            }
          } else {
            // Draft or empty range preview box
            const top = Math.min(p1.y, p2.y);
            const h = Math.max(12, Math.abs(p2.y - p1.y));
            ctx.fillStyle = hexToRgba(d.color || '#06b6d4', 0.08);
            ctx.fillRect(left, top, boxW, h);
            ctx.strokeStyle = hexToRgba(d.color || '#06b6d4', 0.55);
            ctx.setLineDash([4, 3]);
            ctx.strokeRect(left, top, boxW, h);
            ctx.setLineDash([]);
            ctx.font = '600 10px "JetBrains Mono", monospace';
            ctx.fillStyle = d.color || '#06b6d4';
            ctx.fillText('Volume Profile Range', left + 6, top + 14);
          }
        } else if (d.tool === 'text' && p1) {
          ctx.setLineDash([]);
          const label = d.text || 'Annotation';
          ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
          const padX = 8;
          const tw = ctx.measureText(label).width + padX * 2;
          ctx.fillStyle = 'rgba(11, 16, 27, 0.85)';
          ctx.fillRect(p1.x, p1.y - 22, tw, 22);
          ctx.strokeStyle = d.color;
          ctx.strokeRect(p1.x, p1.y - 22, tw, 22);
          ctx.fillStyle = d.color;
          ctx.fillText(label, p1.x + padX, p1.y - 7);
        } else if (d.tool === 'price_label' && p1) {
          ctx.setLineDash([]);
          const priceStr = d.points[0].price.toFixed(precision);
          const label = d.text ? `${d.text} • ${priceStr}` : priceStr;
          ctx.font = '600 11px "JetBrains Mono", monospace';
          const tw = ctx.measureText(label).width + 18;
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p1.x + 12, p1.y - 10);
          ctx.lineTo(p1.x + 12 + tw, p1.y - 10);
          ctx.lineTo(p1.x + 12 + tw, p1.y + 10);
          ctx.lineTo(p1.x + 12, p1.y + 10);
          ctx.closePath();
          ctx.fillStyle = d.color;
          ctx.fill();
          ctx.fillStyle = '#080b11';
          ctx.fillText(label, p1.x + 18, p1.y + 4);
        }

        // Draw interactive selection handles when selected
        if (isSelected) {
          ctx.setLineDash([]);
          const anchorCoords: Array<{ x: number; y: number; stroke: string }> = [];
          for (let hIdx = 0; hIdx < d.points.length; hIdx++) {
            const pt = d.points[hIdx];
            if (d.tool === 'horizontal_line') {
              const y = series.priceToCoordinate(pt.price);
              if (y !== null) anchorCoords.push({ x: Math.min(width - 40, width * 0.5), y, stroke: d.color });
            } else if (d.tool === 'vertical_line') {
              const x = resolveTimeToX(chart, candles, granularitySec, pt.time);
              if (x !== null) anchorCoords.push({ x, y: height * 0.5, stroke: d.color });
            } else if (d.tool === 'long_position' || d.tool === 'short_position') {
              const c = toPx(pt);
              if (c) {
                const handleStroke = hIdx === 1 ? '#ef4444' : hIdx === 2 ? '#10b981' : '#3b82f6';
                anchorCoords.push({ x: c.x, y: c.y, stroke: handleStroke });
              }
            } else {
              const c = toPx(pt);
              if (c) anchorCoords.push({ x: c.x, y: c.y, stroke: d.color });
            }
          }
          for (const a of anchorCoords) {
            ctx.beginPath();
            ctx.arc(a.x, a.y, 5.5, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = a.stroke;
            ctx.stroke();
          }
        }

        ctx.restore();
      }
    });
  }
}

class ChartDrawingPaneView implements IPrimitivePaneView {
  private readonly rendererImpl: ChartDrawingPaneRenderer;

  constructor(getState: ConstructorParameters<typeof ChartDrawingPaneRenderer>[0]) {
    this.rendererImpl = new ChartDrawingPaneRenderer(getState);
  }

  zOrder(): 'top' {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer {
    return this.rendererImpl;
  }
}

export class ChartDrawingPrimitiveManager implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdateFn: (() => void) | null = null;

  private drawings: ChartDrawing[] = [];
  private draftDrawing: ChartDrawing | null = null;
  private selectedId: string | null = null;
  private customZones: CustomOverlayZoneSpec[] = [];
  private customVolumeProfiles: CustomVolumeProfileSpec[] = [];
  private chartType: ChartTypeId = 'candles';
  private candles: ChartCandle[] = [];
  private granularitySec: number = 900;
  private precision: number = 2;
  private instrument: ChartInstrumentSpec | null = null;
  private readonly view: ChartDrawingPaneView;

  constructor() {
    this.view = new ChartDrawingPaneView(() => ({
      drawings: this.drawings,
      draftDrawing: this.draftDrawing,
      selectedId: this.selectedId,
      customZones: this.customZones,
      customVolumeProfiles: this.customVolumeProfiles,
      chartType: this.chartType,
      chart: this.chart,
      series: this.series,
      candles: this.candles,
      granularitySec: this.granularitySec,
      precision: this.precision,
      instrument: this.instrument,
    }));
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series;
    this.requestUpdateFn = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdateFn = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  updateAllViews(): void {}

  setState(params: {
    drawings?: ChartDrawing[];
    draftDrawing?: ChartDrawing | null;
    selectedId?: string | null;
    customZones?: CustomOverlayZoneSpec[];
    customVolumeProfiles?: CustomVolumeProfileSpec[];
    chartType?: ChartTypeId;
    candles?: ChartCandle[];
    granularitySec?: number;
    precision?: number;
    instrument?: ChartInstrumentSpec | null;
  }): void {
    if (params.drawings !== undefined) this.drawings = params.drawings;
    if (params.draftDrawing !== undefined) this.draftDrawing = params.draftDrawing;
    if (params.selectedId !== undefined) this.selectedId = params.selectedId;
    if (params.customZones !== undefined) this.customZones = params.customZones;
    if (params.customVolumeProfiles !== undefined) this.customVolumeProfiles = params.customVolumeProfiles;
    if (params.chartType !== undefined) this.chartType = params.chartType;
    if (params.candles !== undefined) this.candles = params.candles;
    if (params.granularitySec !== undefined) this.granularitySec = params.granularitySec;
    if (params.precision !== undefined) this.precision = params.precision;
    if (params.instrument !== undefined) this.instrument = params.instrument;
    this.requestUpdateFn?.();
  }

  hitTestDrawing(
    x: number,
    y: number,
    containerWidth: number,
    containerHeight: number,
    isTouch: boolean = false
  ): DrawingHitResult | null {
    if (!this.chart || !this.series) return null;
    const threshold = isTouch ? 18 : 10;
    const handlePad = isTouch ? 6 : 2;
    const bodyPad = isTouch ? 10 : 4;

    const toPx = (pt: DrawingAnchorPoint): PixelPoint | null => {
      const py = this.series!.priceToCoordinate(pt.price);
      if (py === null) return null;
      const px = resolveTimeToX(this.chart!, this.candles, this.granularitySec, pt.time);
      if (px === null) return null;
      return { x: px, y: py };
    };

    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i];
      if (d.visible === false || d.points.length === 0) continue;

      if (d.id === this.selectedId) {
        for (let hIdx = 0; hIdx < d.points.length; hIdx++) {
          let hx: number | null = null;
          let hy: number | null = null;
          if (d.tool === 'horizontal_line') {
            hy = this.series.priceToCoordinate(d.points[hIdx].price);
            hx = Math.min(containerWidth - 40, containerWidth * 0.5);
          } else if (d.tool === 'vertical_line') {
            hx = resolveTimeToX(this.chart, this.candles, this.granularitySec, d.points[hIdx].time);
            hy = containerHeight * 0.5;
          } else {
            const p = toPx(d.points[hIdx]);
            if (p) {
              hx = p.x;
              hy = p.y;
            }
          }
          if (hx !== null && hy !== null && Math.hypot(x - hx, y - hy) <= threshold + handlePad) {
            return { drawingId: d.id, handleIndex: hIdx };
          }
        }
      }

      if ((d.tool === 'long_position' || d.tool === 'short_position') && d.points.length >= 3) {
        const p1 = toPx(d.points[0]);
        const p2 = toPx(d.points[1]);
        const p3 = toPx(d.points[2]);
        if (p1 && p2 && p3) {
          const minX = Math.min(p1.x, p2.x, p3.x) - bodyPad;
          const maxX = Math.max(p1.x + 80, p2.x, p3.x) + bodyPad;
          const minY = Math.min(p1.y, p2.y, p3.y) - bodyPad;
          const maxY = Math.max(p1.y, p2.y, p3.y) + bodyPad;
          if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
            return { drawingId: d.id, handleIndex: null };
          }
        }
      } else if (d.tool === 'horizontal_line') {
        const ly = this.series.priceToCoordinate(d.points[0].price);
        if (ly !== null && Math.abs(y - ly) <= threshold) {
          return { drawingId: d.id, handleIndex: null };
        }
      } else if (d.tool === 'vertical_line') {
        const lx = resolveTimeToX(this.chart, this.candles, this.granularitySec, d.points[0].time);
        if (lx !== null && Math.abs(x - lx) <= threshold) {
          return { drawingId: d.id, handleIndex: null };
        }
      } else if (d.tool === 'trendline' && d.points[1]) {
        const p1 = toPx(d.points[0]);
        const p2 = toPx(d.points[1]);
        if (p1 && p2 && pointToSegmentDist(x, y, p1.x, p1.y, p2.x, p2.y) <= threshold) {
          return { drawingId: d.id, handleIndex: null };
        }
      } else if (d.tool === 'ray' && d.points[1]) {
        const p1 = toPx(d.points[0]);
        const p2 = toPx(d.points[1]);
        if (p1 && p2 && pointToRayDist(x, y, p1.x, p1.y, p2.x, p2.y) <= threshold) {
          return { drawingId: d.id, handleIndex: null };
        }
      } else if (d.tool === 'rectangle' && d.points[1]) {
        const p1 = toPx(d.points[0]);
        const p2 = toPx(d.points[1]);
        if (p1 && p2) {
          const minX = Math.min(p1.x, p2.x) - 4;
          const maxX = Math.max(p1.x, p2.x) + 4;
          const minY = Math.min(p1.y, p2.y) - 4;
          const maxY = Math.max(p1.y, p2.y) + 4;
          if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
            return { drawingId: d.id, handleIndex: null };
          }
        }
      } else if ((d.tool === 'fib_retracement' || d.tool === 'fib_extension' || d.tool === 'volume_profile') && d.points[1]) {
        const p1 = toPx(d.points[0]);
        const p2 = toPx(d.points[1]);
        if (p1 && p2) {
          const minX = Math.min(p1.x, p2.x) - 6;
          const maxX = Math.max(p1.x, p2.x, d.tool === 'volume_profile' ? minX + 48 : minX + 140) + 6;
          const minY = Math.min(p1.y, p2.y) - 14;
          const maxY = Math.max(p1.y, p2.y) + 14;
          if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
            return { drawingId: d.id, handleIndex: null };
          }
        }
      } else if ((d.tool === 'text' || d.tool === 'price_label') && d.points[0]) {
        const p1 = toPx(d.points[0]);
        if (p1 && x >= p1.x - 10 && x <= p1.x + 160 && y >= p1.y - 26 && y <= p1.y + 14) {
          return { drawingId: d.id, handleIndex: null };
        }
      }
    }
    return null;
  }
}
