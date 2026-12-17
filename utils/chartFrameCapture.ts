import type { IChartApi } from 'lightweight-charts';
import type { ChartCandle, ChartTimeframeId, ChartVisualFrame } from '../types/charting';

export interface ChartFrameStampMeta {
  symbol: string;
  timeframe: ChartTimeframeId;
  precision: number;
  latestBar?: ChartCandle | null;
  bid?: number;
  ask?: number;
  replayActive?: boolean;
  dataSourceLabel?: string;
}

const MAX_FRAME_WIDTH = 1280;
const JPEG_QUALITY = 0.78;

// Reusable offscreen canvas to prevent repeated allocation/GC pauses during chart vision sync
let reusableCanvas: HTMLCanvasElement | null = null;

function getOffscreenCanvas(width: number, height: number): HTMLCanvasElement {
  if (!reusableCanvas) {
    reusableCanvas = document.createElement('canvas');
  }
  if (reusableCanvas.width !== width) reusableCanvas.width = width;
  if (reusableCanvas.height !== height) reusableCanvas.height = height;
  return reusableCanvas;
}

function computeFastBase64Hash(b64: string, extraTag: string): string {
  const len = b64.length;
  const step = Math.max(1, Math.floor(len / 48));
  let acc = 2166136261;
  for (let i = 0; i < len; i += step) {
    acc ^= b64.charCodeAt(i);
    acc = Math.imul(acc, 16777619);
  }
  return `${len}:${(acc >>> 0).toString(36)}:${extraTag}`;
}

/**
 * Captures a clean, compact JPEG snapshot of the rendered TradingView Lightweight Charts surface
 * (including candlesticks, price/time axes, technical indicators, oscillator panes, GreyAlpha overlays,
 * and all series primitives such as Long/Short Position boxes, trendlines, fibs, and rectangles)
 * and stamps a concise metadata header onto the top-left corner of the frame.
 */
export function captureChartSnapshotFromInstance(
  chart: IChartApi | null,
  meta: ChartFrameStampMeta
): ChartVisualFrame | null {
  if (!chart || typeof document === 'undefined' || !meta.latestBar) return null;

  let srcCanvas: HTMLCanvasElement;
  try {
    // addTopLayer = true includes drawings & Long/Short position boxes; includeCrosshair = false avoids transient cursor noise
    srcCanvas = chart.takeScreenshot(true, false);
  } catch {
    return null;
  }

  if (!srcCanvas || srcCanvas.width < 40 || srcCanvas.height < 40) {
    return null;
  }

  const scale = srcCanvas.width > MAX_FRAME_WIDTH ? MAX_FRAME_WIDTH / srcCanvas.width : 1;
  const targetW = Math.max(320, Math.round(srcCanvas.width * scale));
  const targetH = Math.max(200, Math.round(srcCanvas.height * scale));

  const outCanvas = getOffscreenCanvas(targetW, targetH);
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(srcCanvas, 0, 0, targetW, targetH);

  // Stamp top-left telemetry strip directly inside the transmitted frame so Gemini reads symbol, TF, price & time visually
  const bar = meta.latestBar;
  const p = meta.precision;
  const nowUtc = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  const barTimeUtc = bar ? new Date(bar.time * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : nowUtc;
  const priceText = bar ? bar.close.toFixed(p) : '---';
  const ohlcText = bar
    ? `O:${bar.open.toFixed(p)} H:${bar.high.toFixed(p)} L:${bar.low.toFixed(p)} C:${bar.close.toFixed(p)}`
    : '';
  const bidAskText =
    !meta.replayActive && meta.bid !== undefined && meta.ask !== undefined
      ? ` | Bid ${meta.bid.toFixed(p)} Ask ${meta.ask.toFixed(p)}`
      : '';
  const modeTag = meta.replayActive ? ' | HISTORICAL REPLAY' : '';
  const line1 = `${meta.symbol} · ${meta.timeframe} · Price ${priceText}${bidAskText}${modeTag}`;
  const line2 = `${ohlcText ? `${ohlcText} | ` : ''}Bar ${barTimeUtc}`;

  ctx.save();
  ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  const w1 = ctx.measureText(line1).width;
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
  const w2 = ctx.measureText(line2).width;
  const boxW = Math.min(targetW - 24, Math.ceil(Math.max(w1, w2)) + 20);
  const boxH = 40;

  ctx.fillStyle = 'rgba(8, 11, 17, 0.84)';
  ctx.fillRect(8, 8, boxW, boxH);
  ctx.strokeStyle = meta.replayActive ? 'rgba(245, 158, 11, 0.55)' : 'rgba(59, 130, 246, 0.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(8, 8, boxW, boxH);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(line1, 16, 24, boxW - 16);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(line2, 16, 40, boxW - 16);
  ctx.restore();

  const dataUrl = outCanvas.toDataURL('image/jpeg', JPEG_QUALITY);
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const base64Data = dataUrl.slice(commaIdx + 1);
  if (!base64Data) return null;

  // Exclude fast-ticking wall clock from the diff tag; rely on actual rendered pixel hash + bar/symbol/TF
  const stateTag = `${meta.symbol}:${meta.timeframe}:${meta.replayActive ? 'R' : 'L'}:${bar?.time ?? 0}`;
  return {
    mimeType: 'image/jpeg',
    base64Data,
    width: targetW,
    height: targetH,
    capturedAt: Date.now(),
    hash: computeFastBase64Hash(base64Data, stateTag),
  };
}
