import React, { useEffect, useRef, useState, useCallback, useImperativeHandle, forwardRef } from 'react';
import { ArrowRightToLine, Check, RotateCcw, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import {
  DEFAULT_FIB_EXTENSION_LEVELS,
  DEFAULT_FIB_RETRACEMENT_LEVELS,
  isLightColor,
  type ChartAppearanceSettings,
  type ChartCandle,
  type ChartDrawing,
  type ChartInstrumentSpec,
  type ChartTimeframeId,
  type ChartVisualFrame,
  type DrawingAnchorPoint,
  type DrawingToolType,
  type TechnicalIndicatorConfig,
  type VisibleRangeSnapshot,
} from '../../types/charting';
import { captureChartSnapshotFromInstance } from '../../utils/chartFrameCapture';
import {
  computeAtrSeriesPoints,
  computeBollingerSeries,
  computeConditionalVolumeHistogram,
  computeEmaSeriesPoints,
  computeMacdSeries,
  computeRsiSeriesPoints,
  computeSmaSeriesPoints,
  computeSupportResistanceLevels,
} from '../../utils/technicalIndicators';
import type { ComputedCustomOverlayBundle } from '../../utils/chartCustomIndicators';
import { ChartDrawingPrimitiveManager, resolveTimeToX, resolveXToTime } from '../../utils/chartDrawingPrimitives';
import { computeHeikinAshiCandles, resolveChartType } from '../../utils/chartSeriesTransforms';
import { IndicatorLegendChips } from './IndicatorLegendChips';

interface ChartCanvasProps {
  symbol: string;
  timeframe: ChartTimeframeId;
  granularitySec: number;
  precision: number;
  instrument: ChartInstrumentSpec | null;
  candles: ChartCandle[];
  seriesRevision: number;
  bid?: number;
  ask?: number;
  defaultAccountBalance: number;
  defaultAccountCurrency: string;
  defaultRiskPercent: number;
  replayActive?: boolean;
  replayPickMode?: boolean;
  onReplaySelectBar?: (barTimeSec: number) => void;
  appearance: ChartAppearanceSettings;
  indicators: TechnicalIndicatorConfig[];
  customOverlays: ComputedCustomOverlayBundle;
  drawings: ChartDrawing[];
  activeTool: DrawingToolType;
  selectedDrawingId: string | null;
  onSelectDrawing: (id: string | null) => void;
  onAddDrawing: (drawing: ChartDrawing) => void;
  onUpdateDrawing: (drawing: ChartDrawing) => void;
  onDeleteDrawing: (id: string) => void;
  onToolComplete: () => void;
  onVisibleRangeChange: (snapshot: VisibleRangeSnapshot) => void;
  compact?: boolean;
  hideTopHud?: boolean;
  syncedCrosshairTime?: number | null;
  onCrosshairTimeChange?: (timeSec: number | null) => void;
}

interface CrosshairOhlcReadout {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

function toLineStyle(style: 'solid' | 'dashed' | 'dotted'): LineStyle {
  if (style === 'dashed') return LineStyle.Dashed;
  if (style === 'dotted') return LineStyle.Dotted;
  return LineStyle.Solid;
}

function formatBarCountdown(
  barTimeSec: number,
  granularitySec: number,
  nowSec: number
): { label: string; isClosed: boolean } | null {
  if (!Number.isFinite(barTimeSec) || !Number.isFinite(granularitySec) || granularitySec <= 0) {
    return null;
  }
  const barCloseSec = barTimeSec + granularitySec;
  const remaining = Math.floor(barCloseSec - nowSec);

  if (remaining < 0) {
    // Allow brief rollover grace before labeling weekend/session closed
    if (-remaining <= Math.max(granularitySec, 120)) {
      return { label: granularitySec >= 3600 ? '00:00:00' : '00:00', isClosed: false };
    }
    return { label: 'Closed', isClosed: true };
  }

  const days = Math.floor(remaining / 86400);
  const hours = Math.floor((remaining % 86400) / 3600);
  const mins = Math.floor((remaining % 3600) / 60);
  const secs = remaining % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  if (days >= 1) {
    return { label: `${days}d ${pad(hours)}:${pad(mins)}`, isClosed: false };
  }
  if (granularitySec >= 3600 || hours > 0) {
    return { label: `${pad(hours)}:${pad(mins)}:${pad(secs)}`, isClosed: false };
  }
  return { label: `${pad(mins)}:${pad(secs)}`, isClosed: false };
}

export interface ChartCanvasHandle {
  captureChartFrame: () => ChartVisualFrame | null;
}

export const ChartCanvas = forwardRef<ChartCanvasHandle, ChartCanvasProps>(({
  symbol,
  timeframe,
  granularitySec,
  precision,
  instrument,
  candles,
  seriesRevision,
  bid,
  ask,
  defaultAccountBalance,
  defaultAccountCurrency,
  defaultRiskPercent,
  replayActive = false,
  replayPickMode = false,
  onReplaySelectBar,
  appearance,
  indicators,
  customOverlays,
  drawings,
  activeTool,
  selectedDrawingId,
  onSelectDrawing,
  onAddDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onToolComplete,
  onVisibleRangeChange,
  compact = false,
  hideTopHud = false,
  syncedCrosshairTime = null,
  onCrosshairTimeChange,
}, ref) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const primitiveRef = useRef<ChartDrawingPrimitiveManager | null>(null);

  const overlaySeriesMapRef = useRef<Map<string, ISeriesApi<SeriesType, Time>[]>>(new Map());
  const overlayPriceLinesMapRef = useRef<Map<string, IPriceLine[]>>(new Map());
  const oscillatorPaneMapRef = useRef<
    Map<string, { pane: IPaneApi<Time>; series: ISeriesApi<SeriesType, Time>[] }>
  >(new Map());
  const customPriceLinesRef = useRef<IPriceLine[]>([]);
  const bidPriceLineRef = useRef<IPriceLine | null>(null);

  const lastDatasetKeyRef = useRef<string>('');
  const renderedDatasetKeyRef = useRef<string>('');
  const lastCandleCountRef = useRef<number>(0);
  const lastFirstBarTimeRef = useRef<number>(0);
  const lastBarTimeRef = useRef<number>(0);
  const snapFrameRef = useRef<number | null>(null);

  const candlesRef = useRef<ChartCandle[]>(candles);
  candlesRef.current = candles;
  const granularityRef = useRef<number>(granularitySec);
  granularityRef.current = granularitySec;
  const precisionRef = useRef<number>(precision);
  precisionRef.current = precision;
  const drawingsRef = useRef<ChartDrawing[]>(drawings);
  drawingsRef.current = drawings;
  const selectedDrawingIdRef = useRef<string | null>(selectedDrawingId);
  selectedDrawingIdRef.current = selectedDrawingId;
  const onCrosshairTimeChangeRef = useRef<((timeSec: number | null) => void) | undefined>(onCrosshairTimeChange);
  onCrosshairTimeChangeRef.current = onCrosshairTimeChange;
  const isApplyingSyncedCrosshairRef = useRef<boolean>(false);
  const chartType = resolveChartType(appearance.chartType);
  const chartTypeRef = useRef(chartType);
  chartTypeRef.current = chartType;

  useImperativeHandle(
    ref,
    () => ({
      captureChartFrame: () =>
        captureChartSnapshotFromInstance(chartRef.current, {
          symbol,
          timeframe,
          precision,
          latestBar: candlesRef.current[candlesRef.current.length - 1] || null,
          bid,
          ask,
          replayActive,
        }),
    }),
    [symbol, timeframe, precision, bid, ask, replayActive]
  );

  const [crosshairReadout, setCrosshairReadout] = useState<CrosshairOhlcReadout | null>(null);
  const [draftDrawing, setDraftDrawing] = useState<ChartDrawing | null>(null);
  const draftDrawingRef = useRef<ChartDrawing | null>(null);
  draftDrawingRef.current = draftDrawing;

  const [navState, setNavState] = useState<{
    hasData: boolean;
    atLatestBar: boolean;
    canZoomIn: boolean;
    canZoomOut: boolean;
  }>({
    hasData: false,
    atLatestBar: true,
    canZoomIn: false,
    canZoomOut: false,
  });

  const syncNavState = useCallback(() => {
    const chart = chartRef.current;
    const data = candlesRef.current;
    if (!chart || !data || data.length === 0) {
      setNavState({
        hasData: false,
        atLatestBar: true,
        canZoomIn: false,
        canZoomOut: false,
      });
      return;
    }

    const timeScale = chart.timeScale();
    const logicalRange = timeScale.getVisibleLogicalRange();
    if (!logicalRange) return;

    const span = logicalRange.to - logicalRange.from;
    const maxSpan = Math.max(data.length + 25, 180);
    const scrollPos = timeScale.scrollPosition();
    const expectedOffset = Math.min(10, Math.max(2, Math.round(span * 0.08)));
    const atLatestBar =
      logicalRange.to >= data.length - 0.5 &&
      scrollPos >= 0.5 &&
      scrollPos <= expectedOffset + 4.5;

    setNavState({
      hasData: true,
      atLatestBar,
      canZoomIn: span > 8.5,
      canZoomOut: span < maxSpan - 1,
    });
  }, []);

  const handleGoToLatestBar = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || candlesRef.current.length === 0) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    const span = range ? Math.max(8, range.to - range.from) : 140;
    const targetRightOffset = Math.min(10, Math.max(2, Math.round(span * 0.08)));
    chart.timeScale().applyOptions({ rightOffset: targetRightOffset });
    chart.timeScale().scrollToRealTime();
  }, []);

  const handleZoom = useCallback(
    (direction: 'in' | 'out') => {
      const chart = chartRef.current;
      const data = candlesRef.current;
      if (!chart || data.length === 0) return;

      const timeScale = chart.timeScale();
      const range = timeScale.getVisibleLogicalRange();
      if (!range) return;

      const currentSpan = Math.max(4, range.to - range.from);
      const minSpan = 8;
      const maxSpan = Math.max(data.length + 25, 180);
      const nextSpan =
        direction === 'in'
          ? Math.max(minSpan, currentSpan * 0.7)
          : Math.min(maxSpan, currentSpan / 0.7);

      if (Math.abs(nextSpan - currentSpan) < 0.25) return;

      const lastIdx = data.length - 1;
      const targetRightGap = Math.max(2, Math.min(10, Math.round(nextSpan * 0.08)));
      // Keep zoom anchored to the live candle whenever near the right edge or zooming out past it
      const nearLatestEdge = range.to >= lastIdx - Math.max(10, currentSpan * 0.15);

      let newFrom: number;
      let newTo: number;

      if (nearLatestEdge) {
        newTo = lastIdx + targetRightGap;
        newFrom = newTo - nextSpan;
        timeScale.applyOptions({ rightOffset: targetRightGap });
      } else {
        const center = (range.from + range.to) / 2;
        newFrom = center - nextSpan / 2;
        newTo = center + nextSpan / 2;
        if (newTo >= lastIdx - 2) {
          newTo = lastIdx + targetRightGap;
          newFrom = newTo - nextSpan;
          timeScale.applyOptions({ rightOffset: targetRightGap });
        } else if (newFrom < -5) {
          newFrom = -5;
          newTo = Math.min(lastIdx + targetRightGap, newFrom + nextSpan);
        }
      }

      timeScale.setVisibleLogicalRange({ from: newFrom, to: newTo });
      syncNavState();
    },
    [syncNavState]
  );

  const handleResetView = useCallback(() => {
    const chart = chartRef.current;
    const data = candlesRef.current;
    if (!chart || data.length === 0) return;

    chart.priceScale('right').applyOptions({ autoScale: true });
    chart.timeScale().applyOptions({ rightOffset: 10 });
    const visibleCount = Math.min(data.length, 140);
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(0, data.length - visibleCount),
      to: data.length + 8,
    });
    syncNavState();
  }, [syncNavState]);

  // Active pointer capture & dragging state for already-selected drawings
  const activePointerIdRef = useRef<number | null>(null);
  const isDraggingPinpointRef = useRef<boolean>(false);
  const pendingTapRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    hitDrawingId: string | null;
    moved: boolean;
    downAt: number;
  } | null>(null);
  const dragStateRef = useRef<{
    drawingId: string;
    handleIndex: number | null;
    startTime: number;
    startPrice: number;
    initialPoints: DrawingAnchorPoint[];
  } | null>(null);

  // Per-object delete badge coordinates synced to the live chart viewport
  const [drawingDeleteBadges, setDrawingDeleteBadges] = useState<
    Array<{ id: string; x: number; y: number; tool: DrawingToolType }>
  >([]);
  const badgeRafRef = useRef<number | null>(null);

  const recomputeDeleteBadges = useCallback(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const list = drawingsRef.current;
    const data = candlesRef.current;
    if (!chart || !candleSeries || list.length === 0) {
      setDrawingDeleteBadges((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    let paneSize = { width: 0, height: 0 };
    try {
      paneSize = chart.paneSize(0);
    } catch {
      return;
    }
    const { width: paneW, height: paneH } = paneSize;
    if (paneW <= 0 || paneH <= 0) return;

    const next: Array<{ id: string; x: number; y: number; tool: DrawingToolType }> = [];
    const gran = granularityRef.current;

    for (const d of list) {
      if (!d.points || d.points.length === 0) continue;

      const x0 = resolveTimeToX(chart, data, gran, d.points[0].time);
      const y0 = candleSeries.priceToCoordinate(d.points[0].price);

      let bx: number | null = null;
      let by: number | null = null;

      if ((d.tool === 'long_position' || d.tool === 'short_position') && d.points.length >= 3) {
        const x1 = resolveTimeToX(chart, data, gran, d.points[1].time);
        const y1 = candleSeries.priceToCoordinate(d.points[1].price);
        const y2 = candleSeries.priceToCoordinate(d.points[2].price);
        if (x0 !== null && x1 !== null && y1 !== null && y2 !== null) {
          const left = Math.min(x0, x1);
          const right = Math.max(x0, x1);
          const top = Math.min(y1, y2);
          const bottom = Math.max(y1, y2);
          if (right >= -20 && left <= paneW + 20 && bottom >= -20 && top <= paneH + 20) {
            bx = Math.max(16, Math.min(paneW - 16, right - 12));
            by = Math.max(16, Math.min(paneH - 16, top + 12));
          }
        }
      } else if (d.tool === 'horizontal_line') {
        if (y0 !== null && y0 >= -10 && y0 <= paneH + 10) {
          bx = Math.max(20, paneW - 32);
          by = Math.max(16, Math.min(paneH - 16, y0 - 14));
        }
      } else if (d.tool === 'vertical_line') {
        if (x0 !== null && x0 >= -10 && x0 <= paneW + 10) {
          bx = Math.max(16, Math.min(paneW - 16, x0 + 14));
          by = Math.max(24, Math.min(paneH - 24, 52));
        }
      } else if (d.tool === 'text' || d.tool === 'price_label') {
        if (x0 !== null && y0 !== null && x0 >= -20 && x0 <= paneW + 20 && y0 >= -20 && y0 <= paneH + 20) {
          bx = Math.max(16, Math.min(paneW - 16, x0 + 18));
          by = Math.max(16, Math.min(paneH - 16, y0 - 16));
        }
      } else if (d.points.length >= 2) {
        const x1 = resolveTimeToX(chart, data, gran, d.points[1].time);
        const y1 = candleSeries.priceToCoordinate(d.points[1].price);
        if (x0 !== null && x1 !== null && y0 !== null && y1 !== null) {
          const left = Math.min(x0, x1);
          const right = Math.max(x0, x1);
          const top = Math.min(y0, y1);
          const bottom = Math.max(y0, y1);
          if (right >= -20 && left <= paneW + 20 && bottom >= -20 && top <= paneH + 20) {
            if (
              d.tool === 'rectangle' ||
              d.tool === 'fib_retracement' ||
              d.tool === 'fib_extension' ||
              d.tool === 'volume_profile'
            ) {
              bx = Math.max(16, Math.min(paneW - 16, right - 12));
              by = Math.max(16, Math.min(paneH - 16, top + 12));
            } else {
              // trendline / ray: place neatly above the second anchor point
              bx = Math.max(16, Math.min(paneW - 16, x1));
              by = Math.max(16, Math.min(paneH - 16, y1 - 18));
            }
          }
        }
      }

      if (bx !== null && by !== null && Number.isFinite(bx) && Number.isFinite(by)) {
        next.push({ id: d.id, x: Math.round(bx), y: Math.round(by), tool: d.tool });
      }
    }

    setDrawingDeleteBadges(next);
  }, []);

  const scheduleDeleteBadgeSync = useCallback(() => {
    if (badgeRafRef.current !== null) return;
    badgeRafRef.current = window.requestAnimationFrame(() => {
      badgeRafRef.current = null;
      recomputeDeleteBadges();
    });
  }, [recomputeDeleteBadges]);

  // Pinpoint crosshair state for Long / Short position placement
  const [positionPinpoint, setPositionPinpoint] = useState<{
    x: number;
    y: number;
    paneW: number;
    paneH: number;
    time: number;
    price: number;
  } | null>(null);
  const positionPinpointRef = useRef(positionPinpoint);
  positionPinpointRef.current = positionPinpoint;

  const isPositionTool = activeTool === 'long_position' || activeTool === 'short_position';

  // Reusable ATR-based 1:2 R:R position placement helper
  const placePositionAtAnchor = useCallback(
    (anchor: DrawingAnchorPoint, tool: 'long_position' | 'short_position') => {
      const now = Date.now();
      const tail = candlesRef.current.slice(-16);
      const avgRange =
        tail.length > 0
          ? tail.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0) / tail.length
          : anchor.price * 0.0025;
      const riskDist = Math.max(avgRange * 1.4, anchor.price * 0.0012);
      const rewardDist = riskDist * 2;
      const isLong = tool === 'long_position';
      const entryPrice = Number(anchor.price.toFixed(precisionRef.current));
      const slPrice = Number((isLong ? entryPrice - riskDist : entryPrice + riskDist).toFixed(precisionRef.current));
      const tpPrice = Number((isLong ? entryPrice + rewardDist : entryPrice - rewardDist).toFixed(precisionRef.current));
      const rightEdgeTime = anchor.time + granularityRef.current * 24;

      const created: ChartDrawing = {
        id: `drw_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        tool,
        points: [
          { time: anchor.time, price: entryPrice },
          { time: rightEdgeTime, price: slPrice },
          { time: rightEdgeTime, price: tpPrice },
        ],
        color: isLong ? '#10b981' : '#ef4444',
        targetColor: '#10b981',
        stopColor: '#ef4444',
        fillOpacity: 0.18,
        showBorder: false,
        lineWidth: 1,
        lineStyle: 'solid',
        positionConfig: {
          accountBalance: defaultAccountBalance,
          accountCurrency: defaultAccountCurrency,
          riskMode: 'percent',
          riskPercent: defaultRiskPercent,
          riskFixedAmount: (defaultAccountBalance * defaultRiskPercent) / 100,
          lotSize: instrument?.lotSize ?? 100000,
          pipPosition: instrument?.pipPosition ?? Math.max(0, precisionRef.current - 1),
          digits: instrument?.digits ?? precisionRef.current,
        },
        createdAt: now,
        updatedAt: now,
      };
      setPositionPinpoint(null);
      isDraggingPinpointRef.current = false;
      onAddDrawing(created);
      onSelectDrawing(null);
      onToolComplete();
    },
    [
      symbol,
      defaultAccountBalance,
      defaultAccountCurrency,
      defaultRiskPercent,
      instrument,
      onAddDrawing,
      onSelectDrawing,
      onToolComplete,
    ]
  );

  // Clear draft if tool switches & initialize pinpoint crosshair at pane center for position tools
  useEffect(() => {
    setDraftDrawing(null);
    isDraggingPinpointRef.current = false;

    if (!isPositionTool) {
      setPositionPinpoint(null);
      return;
    }

    const initCenterPinpoint = () => {
      const chart = chartRef.current;
      const candleSeries = candleSeriesRef.current;
      if (!chart || !candleSeries) return false;
      const paneSize = chart.paneSize(0);
      if (paneSize.width <= 0 || paneSize.height <= 0) return false;
      const cx = Math.round(paneSize.width * 0.5);
      const cy = Math.round(paneSize.height * 0.48);
      const price = candleSeries.coordinateToPrice(cy);
      const time = resolveXToTime(chart, candlesRef.current, granularityRef.current, cx);
      if (price === null || time === null) return false;
      setPositionPinpoint({ x: cx, y: cy, paneW: paneSize.width, paneH: paneSize.height, time, price });
      return true;
    };

    if (!initCenterPinpoint()) {
      const raf = window.requestAnimationFrame(() => {
        initCenterPinpoint();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [activeTool, isPositionTool, symbol, timeframe]);

  // Keyboard shortcuts (Enter / Escape / Delete / Backspace)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.key === 'Enter' && isPositionTool && positionPinpointRef.current) {
        e.preventDefault();
        const pt = positionPinpointRef.current;
        placePositionAtAnchor(
          { time: pt.time, price: pt.price },
          activeTool as 'long_position' | 'short_position'
        );
      } else if (e.key === 'Escape') {
        if (draftDrawingRef.current) {
          setDraftDrawing(null);
        } else {
          setPositionPinpoint(null);
          isDraggingPinpointRef.current = false;
          onSelectDrawing(null);
          onToolComplete();
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingId) {
        e.preventDefault();
        onDeleteDrawing(selectedDrawingId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTool, isPositionTool, placePositionAtAnchor, selectedDrawingId, onDeleteDrawing, onSelectDrawing, onToolComplete]);

  // 1. Initialize Lightweight Charts v5 instance
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isLight = isLightColor(appearance.backgroundColor);
    const chart = createChart(container, {
      width: container.clientWidth || 800,
      height: container.clientHeight || 520,
      layout: {
        attributionLogo: false,
        background: { type: ColorType.Solid, color: appearance.backgroundColor },
        textColor: isLight ? '#334155' : '#94a3b8',
        fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
        fontSize: 11,
        panes: {
          separatorColor: isLight ? 'rgba(203, 213, 225, 0.9)' : 'rgba(51, 65, 85, 0.75)',
          separatorHoverColor: 'rgba(59, 130, 246, 0.65)',
          enableResize: true,
        },
      },
      grid: {
        vertLines: {
          visible: appearance.gridVisible,
          color: appearance.gridColor || (isLight ? 'rgba(100, 116, 139, 0.12)' : 'rgba(148, 163, 184, 0.08)'),
        },
        horzLines: {
          visible: appearance.gridVisible,
          color: appearance.gridColor || (isLight ? 'rgba(100, 116, 139, 0.12)' : 'rgba(148, 163, 184, 0.08)'),
        },
      },
      crosshair: {
        mode: appearance.crosshairMode === 'magnet' ? CrosshairMode.Magnet : CrosshairMode.Normal,
        vertLine: {
          color: isLight ? 'rgba(59, 130, 246, 0.55)' : 'rgba(96, 165, 250, 0.45)',
          labelBackgroundColor: isLight ? '#e2e8f0' : '#1e293b',
        },
        horzLine: {
          color: isLight ? 'rgba(59, 130, 246, 0.55)' : 'rgba(96, 165, 250, 0.45)',
          labelBackgroundColor: isLight ? '#e2e8f0' : '#1e293b',
        },
      },
      rightPriceScale: {
        borderColor: isLight ? 'rgba(203, 213, 225, 0.9)' : 'rgba(51, 65, 85, 0.6)',
        scaleMargins: { top: 0.1, bottom: 0.15 },
      },
      timeScale: {
        borderColor: isLight ? 'rgba(203, 213, 225, 0.9)' : 'rgba(51, 65, 85, 0.6)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        rightBarStaysOnScroll: true,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
        axisDoubleClickReset: true,
      },
    });

    const minMove = Number((1 / Math.pow(10, Math.min(6, Math.max(0, precision)))).toFixed(6));
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: appearance.upColor,
      downColor: appearance.downColor,
      wickUpColor: appearance.wickUpColor,
      wickDownColor: appearance.wickDownColor,
      borderVisible: false,
      priceLineVisible: appearance.showBidAskLine,
      lastValueVisible: true,
      priceFormat: {
        type: 'price',
        precision,
        minMove,
      },
    });

    const lineSeries = chart.addSeries(LineSeries, {
      color: appearance.upColor || '#10b981',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      pointMarkersVisible: false,
      pointMarkersRadius: 3,
      visible: false,
      priceFormat: {
        type: 'price',
        precision,
        minMove,
      },
    });

    const primitive = new ChartDrawingPrimitiveManager();
    candleSeries.attachPrimitive(primitive);
    const markersPlugin = createSeriesMarkers(candleSeries, []);

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    lineSeriesRef.current = lineSeries;
    primitiveRef.current = primitive;
    markersPluginRef.current = markersPlugin;

    // Crosshair OHLC telemetry & optional multi-chart sync listener
    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        setCrosshairReadout(null);
        if (!isApplyingSyncedCrosshairRef.current) {
          onCrosshairTimeChangeRef.current?.(null);
        }
        return;
      }
      const datum = param.seriesData.get(candleSeries) as any;
      if (datum && typeof datum.open === 'number') {
        const t = Number(param.time);
        const match = candlesRef.current.find((c) => c.time === t);
        setCrosshairReadout({
          time: t,
          open: datum.open,
          high: datum.high,
          low: datum.low,
          close: datum.close,
          volume: match?.volume,
        });
        if (!isApplyingSyncedCrosshairRef.current) {
          onCrosshairTimeChangeRef.current?.(t);
        }
      } else if (!isApplyingSyncedCrosshairRef.current) {
        onCrosshairTimeChangeRef.current?.(Number(param.time));
      }
    });

    // Debounced visible range reporting for AI context + instant nav button sync
    let rangeDebounce: number | null = null;
    chart.timeScale().subscribeVisibleLogicalRangeChange((logicalRange) => {
      if (!logicalRange) return;
      syncNavState();
      scheduleDeleteBadgeSync();
      if (rangeDebounce) window.clearTimeout(rangeDebounce);
      rangeDebounce = window.setTimeout(() => {
        const data = candlesRef.current;
        if (!data || data.length === 0) return;
        const fromIdx = Math.max(0, Math.floor(logicalRange.from));
        const toIdx = Math.min(data.length - 1, Math.ceil(logicalRange.to));
        if (toIdx < fromIdx) return;
        let vHigh = -Infinity;
        let vLow = Infinity;
        for (let i = fromIdx; i <= toIdx; i++) {
          if (data[i].high > vHigh) vHigh = data[i].high;
          if (data[i].low < vLow) vLow = data[i].low;
        }
        onVisibleRangeChange({
          fromTime: data[fromIdx].time,
          toTime: data[toIdx].time,
          barsInView: toIdx - fromIdx + 1,
          visibleHigh: Number.isFinite(vHigh) ? vHigh : data[data.length - 1].high,
          visibleLow: Number.isFinite(vLow) ? vLow : data[data.length - 1].low,
        });
      }, 240);
    });

    // ResizeObserver for seamless desktop resize & fullscreen transitions
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          chart.resize(Math.floor(width), Math.floor(height));
          scheduleDeleteBadgeSync();
        }
      }
    });
    resizeObserver.observe(container);

    const overlayMap = overlaySeriesMapRef.current;
    const overlayLinesMap = overlayPriceLinesMapRef.current;
    const oscMap = oscillatorPaneMapRef.current;

    return () => {
      if (rangeDebounce) window.clearTimeout(rangeDebounce);
      resizeObserver.disconnect();
      markersPlugin.detach();
      overlayMap.clear();
      overlayLinesMap.clear();
      oscMap.clear();
      customPriceLinesRef.current = [];
      bidPriceLineRef.current = null;
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      lineSeriesRef.current = null;
      primitiveRef.current = null;
      if (snapFrameRef.current !== null) {
        window.cancelAnimationFrame(snapFrameRef.current);
        snapFrameRef.current = null;
      }
      if (badgeRafRef.current !== null) {
        window.cancelAnimationFrame(badgeRafRef.current);
        badgeRafRef.current = null;
      }
      markersPluginRef.current = null;
    };
  }, []);

  // 1b. Apply externally synchronized crosshair timestamp without feedback loops
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const data = candlesRef.current;
    if (syncedCrosshairTime === null || syncedCrosshairTime === undefined || data.length === 0) {
      isApplyingSyncedCrosshairRef.current = true;
      try {
        chart.clearCrosshairPosition();
        setCrosshairReadout(null);
      } catch {
        // Ignore if chart is disposed mid-frame
      } finally {
        isApplyingSyncedCrosshairRef.current = false;
      }
      return;
    }

    // Binary search for the latest candle with time <= syncedCrosshairTime
    let lo = 0;
    let hi = data.length - 1;
    let matchIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (data[mid].time <= syncedCrosshairTime) {
        matchIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const target = data[matchIdx];
    isApplyingSyncedCrosshairRef.current = true;
    try {
      chart.setCrosshairPosition(target.close, target.time as Time, candleSeries);
      setCrosshairReadout({
        time: target.time,
        open: target.open,
        high: target.high,
        low: target.low,
        close: target.close,
        volume: target.volume,
      });
    } catch {
      // Ignore if time is outside loaded range
    } finally {
      isApplyingSyncedCrosshairRef.current = false;
    }
  }, [syncedCrosshairTime, seriesRevision]);

  // 2. Apply appearance & price precision updates live
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const isLight = isLightColor(appearance.backgroundColor);
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: appearance.backgroundColor },
        textColor: isLight ? '#334155' : '#94a3b8',
        panes: {
          separatorColor: isLight ? 'rgba(203, 213, 225, 0.9)' : 'rgba(51, 65, 85, 0.75)',
          separatorHoverColor: 'rgba(59, 130, 246, 0.65)',
          enableResize: true,
        },
      },
      grid: {
        vertLines: {
          visible: appearance.gridVisible,
          color: appearance.gridColor || (isLight ? 'rgba(100, 116, 139, 0.12)' : 'rgba(148, 163, 184, 0.08)'),
        },
        horzLines: {
          visible: appearance.gridVisible,
          color: appearance.gridColor || (isLight ? 'rgba(100, 116, 139, 0.12)' : 'rgba(148, 163, 184, 0.08)'),
        },
      },
      crosshair: {
        mode: appearance.crosshairMode === 'magnet' ? CrosshairMode.Magnet : CrosshairMode.Normal,
        vertLine: {
          color: isLight ? 'rgba(59, 130, 246, 0.55)' : 'rgba(96, 165, 250, 0.45)',
          labelBackgroundColor: isLight ? '#e2e8f0' : '#1e293b',
        },
        horzLine: {
          color: isLight ? 'rgba(59, 130, 246, 0.55)' : 'rgba(96, 165, 250, 0.45)',
          labelBackgroundColor: isLight ? '#e2e8f0' : '#1e293b',
        },
      },
      rightPriceScale: {
        borderColor: isLight ? 'rgba(203, 213, 225, 0.9)' : 'rgba(51, 65, 85, 0.6)',
      },
      timeScale: {
        borderColor: isLight ? 'rgba(203, 213, 225, 0.9)' : 'rgba(51, 65, 85, 0.6)',
      },
    });

    const minMove = Number((1 / Math.pow(10, Math.min(6, Math.max(0, precision)))).toFixed(6));
    const activeType = resolveChartType(appearance.chartType);
    const isLineMode = activeType === 'line' || activeType === 'line_markers';
    const isFootprintMode = activeType === 'footprint';
    const isHollowMode = activeType === 'hollow_candles';
    const hiddenColor = 'rgba(0, 0, 0, 0)';

    candleSeries.applyOptions({
      upColor: isLineMode || isFootprintMode
        ? hiddenColor
        : isHollowMode
          ? hiddenColor
          : appearance.upColor,
      downColor: isLineMode || isFootprintMode ? hiddenColor : appearance.downColor,
      wickUpColor: isLineMode || isFootprintMode ? hiddenColor : appearance.wickUpColor,
      wickDownColor: isLineMode || isFootprintMode ? hiddenColor : appearance.wickDownColor,
      borderVisible: isHollowMode,
      borderUpColor: isHollowMode ? appearance.upColor : hiddenColor,
      borderDownColor: isHollowMode ? appearance.downColor : hiddenColor,
      priceFormat: {
        type: 'price',
        precision,
        minMove,
      },
    });

    const lineSeries = lineSeriesRef.current;
    if (lineSeries) {
      lineSeries.applyOptions({
        visible: isLineMode,
        color: '#3b82f6',
        lineWidth: 2,
        pointMarkersVisible: activeType === 'line_markers',
        pointMarkersRadius: 3,
        priceFormat: {
          type: 'price',
          precision,
          minMove,
        },
      });
    }
  }, [appearance, precision]);

  // Toggle chart pan/drag depending on whether a drawing tool is active
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const isDrawingTool = activeTool !== 'cursor' && activeTool !== 'crosshair';
    chart.applyOptions({
      handleScroll: isDrawingTool
        ? { mouseWheel: true, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false }
        : { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
    });
  }, [activeTool]);

  // 3. Push Candle Data (Full setData on revision/instrument change/replay truncate/prepend; incremental update on live or replay +1 bar)
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const lineSeries = lineSeriesRef.current;
    const seriesModeKey = chartType === 'heikin_ashi' ? 'ha' : 'std';
    const datasetKey = `${symbol}|${timeframe}|${seriesRevision}|${seriesModeKey}`;
    if (candles.length === 0) {
      candleSeries.setData([]);
      lineSeries?.setData([]);
      lastDatasetKeyRef.current = datasetKey;
      renderedDatasetKeyRef.current = '';
      lastCandleCountRef.current = 0;
      lastFirstBarTimeRef.current = 0;
      lastBarTimeRef.current = 0;
      return;
    }

    const displayBars = chartType === 'heikin_ashi' ? computeHeikinAshiCandles(candles) : candles;
    const firstBar = displayBars[0];
    const latestBar = displayBars[displayBars.length - 1];
    const isHistoryPrepended =
      renderedDatasetKeyRef.current === datasetKey &&
      lastFirstBarTimeRef.current > 0 &&
      firstBar.time < lastFirstBarTimeRef.current;

    const isNewDataset = renderedDatasetKeyRef.current !== datasetKey;
    const isModeOnlySwitch =
      lastDatasetKeyRef.current !== '' &&
      lastDatasetKeyRef.current.split('|').slice(0, 3).join('|') === `${symbol}|${timeframe}|${seriesRevision}` &&
      lastDatasetKeyRef.current !== datasetKey;

    const isFullReset =
      isNewDataset ||
      lastDatasetKeyRef.current !== datasetKey ||
      lastCandleCountRef.current === 0 ||
      displayBars.length < lastCandleCountRef.current ||
      displayBars.length - lastCandleCountRef.current > 1 ||
      latestBar.time < lastBarTimeRef.current ||
      isHistoryPrepended;

    if (isFullReset) {
      candleSeries.setData(
        displayBars.map((c) => ({
          time: c.time as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
      lineSeries?.setData(
        candles.map((c) => ({
          time: c.time as Time,
          value: c.close,
        }))
      );
      if (isNewDataset && !isHistoryPrepended && !isModeOnlySwitch) {
        const snapToCurrent = () => {
          const activeChart = chartRef.current;
          const liveData = candlesRef.current;
          if (!activeChart || liveData.length === 0) return;
          const visibleCount = Math.min(liveData.length, compact ? 90 : 120);
          const rightGap = Math.max(4, Math.min(10, Math.round(visibleCount * 0.08)));
          activeChart.priceScale('right').applyOptions({ autoScale: true });
          activeChart.timeScale().applyOptions({ rightOffset: rightGap });
          activeChart.timeScale().setVisibleLogicalRange({
            from: Math.max(0, liveData.length - visibleCount),
            to: liveData.length - 1 + rightGap,
          });
          syncNavState();
        };
        snapToCurrent();
        if (snapFrameRef.current !== null) window.cancelAnimationFrame(snapFrameRef.current);
        snapFrameRef.current = window.requestAnimationFrame(() => {
          snapFrameRef.current = null;
          snapToCurrent();
        });
      }
      lastDatasetKeyRef.current = datasetKey;
      renderedDatasetKeyRef.current = datasetKey;
    } else {
      candleSeries.update({
        time: latestBar.time as Time,
        open: latestBar.open,
        high: latestBar.high,
        low: latestBar.low,
        close: latestBar.close,
      });
      const rawLatest = candles[candles.length - 1];
      lineSeries?.update({
        time: rawLatest.time as Time,
        value: rawLatest.close,
      });
    }

    lastCandleCountRef.current = displayBars.length;
    lastFirstBarTimeRef.current = firstBar.time;
    lastBarTimeRef.current = latestBar.time;
    syncNavState();
    scheduleDeleteBadgeSync();
  }, [candles, symbol, timeframe, seriesRevision, chartType, compact, syncNavState, scheduleDeleteBadgeSync]);

  // 4. Sync Technical Indicators (Overlays on Pane 0 + Dynamic Oscillator Panes)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const activeOverlays = indicators.filter((i) => i.enabled && i.visible && i.pane === 'overlay');
    const activeOscillators = indicators.filter((i) => i.enabled && i.visible && i.pane === 'oscillator');

    const activeOverlayIds = new Set(activeOverlays.map((i) => i.id));
    const activeOscIds = new Set(activeOscillators.map((i) => i.id));

    // Cleanup removed/hidden overlays
    for (const [id, seriesList] of overlaySeriesMapRef.current.entries()) {
      if (!activeOverlayIds.has(id)) {
        for (const s of seriesList) {
          try {
            chart.removeSeries(s);
          } catch {}
        }
        overlaySeriesMapRef.current.delete(id);
      }
    }

    // Cleanup removed/hidden overlay price lines (e.g., Support & Resistance)
    const activeCandleSeries = candleSeriesRef.current;
    for (const [id, lineList] of overlayPriceLinesMapRef.current.entries()) {
      if (!activeOverlayIds.has(id)) {
        if (activeCandleSeries) {
          for (const pl of lineList) {
            try {
              activeCandleSeries.removePriceLine(pl);
            } catch {}
          }
        }
        overlayPriceLinesMapRef.current.delete(id);
      }
    }

    // Cleanup removed/hidden oscillator panes
    for (const [id, entry] of oscillatorPaneMapRef.current.entries()) {
      if (!activeOscIds.has(id)) {
        try {
          const idx = entry.pane.paneIndex();
          if (idx > 0) chart.removePane(idx);
        } catch {}
        oscillatorPaneMapRef.current.delete(id);
      }
    }

    // Upsert Overlays
    for (const ind of activeOverlays) {
      if (ind.kind === 'SUPPORT_RESISTANCE') {
        if (!activeCandleSeries) continue;
        const prevLines = overlayPriceLinesMapRef.current.get(ind.id);
        if (prevLines) {
          for (const pl of prevLines) {
            try {
              activeCandleSeries.removePriceLine(pl);
            } catch {}
          }
        }
        const sr = computeSupportResistanceLevels(candles, ind.params.period || 5);
        const supportColor = ind.color || '#10b981';
        const resistanceColor = ind.secondaryColor || '#ef4444';
        const createdLines = sr.all.map((lvl) =>
          activeCandleSeries.createPriceLine({
            price: lvl.price,
            color: lvl.role === 'support' ? supportColor : resistanceColor,
            lineWidth: (Math.min(3, Math.max(1, ind.lineWidth || 1)) as any),
            lineStyle: lvl.touches >= 3 ? LineStyle.Solid : LineStyle.Dashed,
            axisLabelVisible: true,
            title: `${lvl.role === 'support' ? 'S' : 'R'}${lvl.touches >= 2 ? ` ×${lvl.touches}` : ''}`,
          })
        );
        overlayPriceLinesMapRef.current.set(ind.id, createdLines);
      } else if (ind.kind === 'VOLUME') {
        const volOut = computeConditionalVolumeHistogram(
          candles,
          `${ind.color}75`,
          `${ind.secondaryColor || '#ef4444'}75`
        );
        if (!volOut.available) {
          const existing = overlaySeriesMapRef.current.get(ind.id);
          if (existing) {
            existing.forEach((s) => {
              try {
                chart.removeSeries(s);
              } catch {}
            });
            overlaySeriesMapRef.current.delete(ind.id);
          }
          continue;
        }
        let seriesList = overlaySeriesMapRef.current.get(ind.id);
        if (!seriesList || seriesList.length === 0) {
          const volSeries = chart.addSeries(HistogramSeries, {
            priceFormat: { type: 'volume' },
            priceScaleId: 'volume',
            lastValueVisible: false,
            priceLineVisible: false,
          });
          chart.priceScale('volume').applyOptions({
            scaleMargins: { top: 0.82, bottom: 0 },
          });
          seriesList = [volSeries];
          overlaySeriesMapRef.current.set(ind.id, seriesList);
        }
        seriesList[0].setData(
          volOut.bars.map((b) => ({ time: b.time as Time, value: b.value, color: b.color }))
        );
      } else if (ind.kind === 'BOLLINGER') {
        const bb = computeBollingerSeries(candles, ind.params.period || 20, ind.params.stdDev || 2);
        let seriesList = overlaySeriesMapRef.current.get(ind.id);
        if (!seriesList || seriesList.length !== 3) {
          if (seriesList) seriesList.forEach((s) => chart.removeSeries(s));
          const upper = chart.addSeries(LineSeries, {
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 1,
            lastValueVisible: false,
            priceLineVisible: false,
          });
          const mid = chart.addSeries(LineSeries, {
            color: ind.secondaryColor || '#64748b',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            lastValueVisible: false,
            priceLineVisible: false,
          });
          const lower = chart.addSeries(LineSeries, {
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 1,
            lastValueVisible: false,
            priceLineVisible: false,
          });
          seriesList = [upper, mid, lower];
          overlaySeriesMapRef.current.set(ind.id, seriesList);
        } else {
          seriesList[0].applyOptions({ color: ind.color, lineWidth: (ind.lineWidth as any) || 1 });
          seriesList[2].applyOptions({ color: ind.color, lineWidth: (ind.lineWidth as any) || 1 });
        }
        seriesList[0].setData(bb.upper.map((p) => ({ time: p.time as Time, value: p.value })));
        seriesList[1].setData(bb.middle.map((p) => ({ time: p.time as Time, value: p.value })));
        seriesList[2].setData(bb.lower.map((p) => ({ time: p.time as Time, value: p.value })));
      } else {
        // EMA or SMA
        const period =
          ind.params.period ||
          (ind.kind === 'EMA_9' ? 9 : ind.kind === 'EMA_20' ? 20 : ind.kind === 'EMA_50' ? 50 : 200);
        const pts =
          ind.kind === 'SMA'
            ? computeSmaSeriesPoints(candles, period)
            : computeEmaSeriesPoints(candles, period);

        let seriesList = overlaySeriesMapRef.current.get(ind.id);
        if (!seriesList || seriesList.length === 0) {
          const line = chart.addSeries(LineSeries, {
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            lastValueVisible: true,
            priceLineVisible: false,
            title: ind.name,
          });
          seriesList = [line];
          overlaySeriesMapRef.current.set(ind.id, seriesList);
        } else {
          seriesList[0].applyOptions({
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            title: ind.name,
          });
        }
        seriesList[0].setData(pts.map((p) => ({ time: p.time as Time, value: p.value })));
      }
    }

    // Upsert Oscillators in separate Lightweight Charts v5 sub-panes
    for (const ind of activeOscillators) {
      if (ind.kind === 'RSI') {
        const rsiPts = computeRsiSeriesPoints(candles, ind.params.period || 14);
        let entry = oscillatorPaneMapRef.current.get(ind.id);
        if (!entry) {
          const pane = chart.addPane();
          pane.setHeight(125);
          const line = pane.addSeries(LineSeries, {
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            title: ind.name,
            priceLineVisible: false,
          });
          line.createPriceLine({
            price: 70,
            color: 'rgba(239, 68, 68, 0.4)',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: '70',
          });
          line.createPriceLine({
            price: 30,
            color: 'rgba(16, 185, 129, 0.4)',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: '30',
          });
          entry = { pane, series: [line] };
          oscillatorPaneMapRef.current.set(ind.id, entry);
        } else {
          entry.series[0].applyOptions({
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            title: ind.name,
          });
        }
        entry.series[0].setData(rsiPts.map((p) => ({ time: p.time as Time, value: p.value })));
      } else if (ind.kind === 'ATR') {
        const atrPts = computeAtrSeriesPoints(candles, ind.params.period || 14);
        let entry = oscillatorPaneMapRef.current.get(ind.id);
        if (!entry) {
          const pane = chart.addPane();
          pane.setHeight(115);
          const line = pane.addSeries(LineSeries, {
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            title: ind.name,
            priceLineVisible: false,
          });
          entry = { pane, series: [line] };
          oscillatorPaneMapRef.current.set(ind.id, entry);
        } else {
          entry.series[0].applyOptions({
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            title: ind.name,
          });
        }
        entry.series[0].setData(atrPts.map((p) => ({ time: p.time as Time, value: p.value })));
      } else if (ind.kind === 'MACD') {
        const macdOut = computeMacdSeries(
          candles,
          ind.params.fastPeriod || 12,
          ind.params.slowPeriod || 26,
          ind.params.signalPeriod || 9
        );
        let entry = oscillatorPaneMapRef.current.get(ind.id);
        if (!entry) {
          const pane = chart.addPane();
          pane.setHeight(135);
          const histSeries = pane.addSeries(HistogramSeries, {
            priceLineVisible: false,
            lastValueVisible: false,
          });
          const macdLine = pane.addSeries(LineSeries, {
            color: ind.color,
            lineWidth: (ind.lineWidth as any) || 2,
            title: 'MACD',
            priceLineVisible: false,
          });
          const sigLine = pane.addSeries(LineSeries, {
            color: ind.secondaryColor || '#f59e0b',
            lineWidth: 1,
            title: 'Signal',
            priceLineVisible: false,
          });
          entry = { pane, series: [histSeries, macdLine, sigLine] };
          oscillatorPaneMapRef.current.set(ind.id, entry);
        } else {
          entry.series[1].applyOptions({ color: ind.color, lineWidth: (ind.lineWidth as any) || 2 });
          entry.series[2].applyOptions({ color: ind.secondaryColor || '#f59e0b' });
        }
        entry.series[0].setData(
          macdOut.histogram.map((b) => ({ time: b.time as Time, value: b.value, color: b.color }))
        );
        entry.series[1].setData(macdOut.macd.map((p) => ({ time: p.time as Time, value: p.value })));
        entry.series[2].setData(macdOut.signal.map((p) => ({ time: p.time as Time, value: p.value })));
      }
    }
  }, [candles, indicators]);

  // 5. Sync GreyAlpha Custom Overlays (PriceLines + Markers)
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const markersPlugin = markersPluginRef.current;
    if (!candleSeries || !markersPlugin) return;

    for (const pl of customPriceLinesRef.current) {
      try {
        candleSeries.removePriceLine(pl);
      } catch {}
    }
    customPriceLinesRef.current = customOverlays.priceLines.map((spec) =>
      candleSeries.createPriceLine({
        price: spec.price,
        color: spec.color,
        lineWidth: spec.lineWidth as any,
        lineStyle: toLineStyle(spec.lineStyle),
        axisLabelVisible: true,
        title: spec.title,
      })
    );

    markersPlugin.setMarkers(customOverlays.markers);
  }, [customOverlays]);

  // 6. Sync Custom Drawing Primitive state, chart type renderer & overlay zones/profiles
  useEffect(() => {
    primitiveRef.current?.setState({
      drawings,
      draftDrawing,
      selectedId: selectedDrawingId,
      customZones: customOverlays.zones,
      customVolumeProfiles: customOverlays.volumeProfiles,
      chartType,
      candles,
      granularitySec,
      precision,
      instrument,
    });
    scheduleDeleteBadgeSync();
  }, [
    drawings,
    draftDrawing,
    selectedDrawingId,
    customOverlays.zones,
    customOverlays.volumeProfiles,
    chartType,
    candles,
    granularitySec,
    precision,
    instrument,
    scheduleDeleteBadgeSync,
  ]);

  // Helper: convert pointer client coords into price/time anchor (with optional edge clamping during active drags)
  const coordsToAnchor = useCallback((clientX: number, clientY: number, clampToPane = false): {
    x: number;
    y: number;
    paneW: number;
    paneH: number;
    anchor: DrawingAnchorPoint;
  } | null => {
    const container = containerRef.current;
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!container || !chart || !candleSeries) return null;

    const rect = container.getBoundingClientRect();
    const paneSize = chart.paneSize(0);
    if (paneSize.width <= 0 || paneSize.height <= 0) return null;

    let x = clientX - rect.left;
    let y = clientY - rect.top;
    if (clampToPane) {
      x = Math.max(2, Math.min(paneSize.width - 2, x));
      y = Math.max(2, Math.min(paneSize.height - 2, y));
    } else if (x < 0 || y < 0 || x > paneSize.width || y > paneSize.height) {
      return null;
    }

    const price = candleSeries.coordinateToPrice(y);
    const time = resolveXToTime(chart, candlesRef.current, granularityRef.current, x);
    if (price === null || time === null) return null;
    return { x, y, paneW: paneSize.width, paneH: paneSize.height, anchor: { time, price } };
  }, []);

  // Capture-phase pointer down intercepts touches before Lightweight Charts' canvas can steal them
  const handlePointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Never hijack clicks/taps on floating buttons or toolbars overlaid on the chart
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button, [role="toolbar"], input, select, textarea')) return;

    const resolved = coordsToAnchor(e.clientX, e.clientY, false);
    if (!resolved) return;

    const { x, y, paneW, paneH, anchor } = resolved;

    if (replayPickMode && onReplaySelectBar) {
      e.stopPropagation();
      e.preventDefault();
      onReplaySelectBar(anchor.time);
      return;
    }

    // Long / Short position precision pinpoint mode: move reticle smoothly with pointer capture
    if (isPositionTool) {
      e.stopPropagation();
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
        activePointerIdRef.current = e.pointerId;
      } catch {}
      isDraggingPinpointRef.current = true;
      setPositionPinpoint({ x, y, paneW, paneH, time: anchor.time, price: anchor.price });
      return;
    }

    if (activeTool === 'cursor' || activeTool === 'crosshair') {
      const hit = primitiveRef.current?.hitTestDrawing(x, y, paneW, paneH, e.pointerType === 'touch');

      // Only drag if this exact drawing is ALREADY selected — never hijack chart scrolling/panning
      if (hit && hit.drawingId === selectedDrawingIdRef.current) {
        const found = drawingsRef.current.find((d) => d.id === hit.drawingId);
        if (found && !found.locked) {
          e.stopPropagation();
          e.preventDefault();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
            activePointerIdRef.current = e.pointerId;
          } catch {}
          chartRef.current?.applyOptions({
            handleScroll: { mouseWheel: true, pressedMouseMove: false, horzTouchDrag: false, vertTouchDrag: false },
            handleScale: { pinch: false },
          });
          dragStateRef.current = {
            drawingId: found.id,
            handleIndex: hit.handleIndex,
            startTime: anchor.time,
            startPrice: anchor.price,
            initialPoints: found.points.map((p) => ({ ...p })),
          };
          pendingTapRef.current = null;
          return;
        }
      }

      // For unselected drawings or empty space: let Lightweight Charts pan/zoom completely freely!
      // Only select/deselect if the user performs a clean stationary tap (not a scroll drag).
      pendingTapRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        hitDrawingId: hit?.drawingId ?? null,
        moved: false,
        downAt: Date.now(),
      };
      return;
    }

    // Active Drawing Tool Placement
    e.stopPropagation();
    e.preventDefault();
    const now = Date.now();

    if (
      activeTool === 'horizontal_line' ||
      activeTool === 'vertical_line' ||
      activeTool === 'text' ||
      activeTool === 'price_label'
    ) {
      const created: ChartDrawing = {
        id: `drw_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        tool: activeTool,
        points: [anchor],
        color:
          activeTool === 'horizontal_line'
            ? '#3b82f6'
            : activeTool === 'vertical_line'
              ? '#64748b'
              : activeTool === 'price_label'
                ? '#10b981'
                : '#e2e8f0',
        lineWidth: 2,
        lineStyle: activeTool === 'vertical_line' ? 'dashed' : 'solid',
        text: activeTool === 'text' ? 'Chart Note' : activeTool === 'price_label' ? 'Level' : undefined,
        createdAt: now,
        updatedAt: now,
      };
      onAddDrawing(created);
      onSelectDrawing(null);
      onToolComplete();
      return;
    }

    // Multi-point tools: 2-point (trendline, ray, rectangle, fib_retracement) & 3-point (fib_extension)
    const currentDraft = draftDrawingRef.current;
    if (!currentDraft) {
      const newDraft: ChartDrawing = {
        id: `drw_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        tool: activeTool,
        points: [anchor, anchor],
        color:
          activeTool === 'fib_retracement' || activeTool === 'fib_extension'
            ? '#eab308'
            : activeTool === 'volume_profile'
              ? '#06b6d4'
              : '#3b82f6',
        lineWidth: 2,
        lineStyle: 'solid',
        fillOpacity: activeTool === 'rectangle' ? 0.14 : undefined,
        fibLevels:
          activeTool === 'fib_retracement'
            ? DEFAULT_FIB_RETRACEMENT_LEVELS.map((l) => ({ ...l }))
            : activeTool === 'fib_extension'
              ? DEFAULT_FIB_EXTENSION_LEVELS.map((l) => ({ ...l }))
              : undefined,
        createdAt: now,
        updatedAt: now,
      };
      setDraftDrawing(newDraft);
    } else if (activeTool === 'fib_extension' && currentDraft.points.length < 3) {
      setDraftDrawing({
        ...currentDraft,
        points: [currentDraft.points[0], anchor, anchor],
      });
    } else {
      const committed: ChartDrawing = {
        ...currentDraft,
        points:
          activeTool === 'fib_extension'
            ? [currentDraft.points[0], currentDraft.points[1], anchor]
            : [currentDraft.points[0], anchor],
        updatedAt: Date.now(),
      };
      setDraftDrawing(null);
      onAddDrawing(committed);
      onSelectDrawing(null);
      onToolComplete();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // Detect scroll/pan movement so pending taps never fire after scrolling across the chart
    if (pendingTapRef.current && pendingTapRef.current.pointerId === e.pointerId) {
      if (!pendingTapRef.current.moved) {
        const dx = e.clientX - pendingTapRef.current.startX;
        const dy = e.clientY - pendingTapRef.current.startY;
        if (Math.hypot(dx, dy) > 8) {
          pendingTapRef.current.moved = true;
        }
      }
      if (pendingTapRef.current.moved && drawingsRef.current.length > 0) {
        scheduleDeleteBadgeSync();
      }
    }

    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    if (isDraggingPinpointRef.current && isPositionTool) {
      e.stopPropagation();
      e.preventDefault();
      const resolved = coordsToAnchor(e.clientX, e.clientY, true);
      if (!resolved) return;
      const { x, y, paneW, paneH, anchor } = resolved;
      setPositionPinpoint({ x, y, paneW, paneH, time: anchor.time, price: anchor.price });
      return;
    }

    if (dragStateRef.current) {
      e.stopPropagation();
      e.preventDefault();
      const resolved = coordsToAnchor(e.clientX, e.clientY, true);
      if (!resolved) return;
      const { anchor } = resolved;
      const drag = dragStateRef.current;
      const target = drawingsRef.current.find((d) => d.id === drag.drawingId);
      if (!target) return;

      let updatedPoints: DrawingAnchorPoint[];
      if (drag.handleIndex !== null) {
        if ((target.tool === 'long_position' || target.tool === 'short_position') && drag.initialPoints.length >= 3) {
          const minTick = Math.pow(10, -Math.max(1, precisionRef.current));
          const p0 = { ...drag.initialPoints[0] };
          const p1 = { ...drag.initialPoints[1] };
          const p2 = { ...drag.initialPoints[2] };
          const isLong = target.tool === 'long_position';

          if (drag.handleIndex === 0) {
            // Dragging entry price/left edge independently while keeping valid side orientation
            p0.time = Math.min(p1.time - granularityRef.current * 4, anchor.time);
            p0.price = isLong
              ? Math.max(p1.price + minTick, Math.min(p2.price - minTick, anchor.price))
              : Math.min(p1.price - minTick, Math.max(p2.price + minTick, anchor.price));
          } else if (drag.handleIndex === 1) {
            // Dragging SL price & right box edge
            const rightT = Math.max(p0.time + granularityRef.current * 4, anchor.time);
            p1.time = rightT;
            p2.time = rightT;
            p1.price = isLong ? Math.min(p0.price - minTick, anchor.price) : Math.max(p0.price + minTick, anchor.price);
          } else if (drag.handleIndex === 2) {
            // Dragging TP price & right box edge
            const rightT = Math.max(p0.time + granularityRef.current * 4, anchor.time);
            p1.time = rightT;
            p2.time = rightT;
            p2.price = isLong ? Math.max(p0.price + minTick, anchor.price) : Math.min(p0.price - minTick, anchor.price);
          }
          updatedPoints = [p0, p1, p2];
        } else {
          updatedPoints = drag.initialPoints.map((pt, idx) =>
            idx === drag.handleIndex ? anchor : { ...pt }
          );
        }
      } else {
        const dt = anchor.time - drag.startTime;
        const dp = anchor.price - drag.startPrice;
        updatedPoints = drag.initialPoints.map((pt) => ({
          time: pt.time + dt,
          price: pt.price + dp,
        }));
      }

      onUpdateDrawing({
        ...target,
        points: updatedPoints,
        updatedAt: Date.now(),
      });
      return;
    }

    if (draftDrawingRef.current) {
      const resolved = coordsToAnchor(e.clientX, e.clientY, true);
      if (!resolved) return;
      const d = draftDrawingRef.current;
      const nextPts = [...d.points];
      nextPts[nextPts.length - 1] = resolved.anchor;
      setDraftDrawing({ ...d, points: nextPts });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    // Handle clean tap-to-select / tap-to-deselect (ignored if the user scrolled or gesture was cancelled)
    if (pendingTapRef.current && pendingTapRef.current.pointerId === e.pointerId) {
      const tap = pendingTapRef.current;
      pendingTapRef.current = null;
      if (e.type !== 'pointercancel' && !tap.moved && Date.now() - tap.downAt < 450) {
        onSelectDrawing(tap.hitDrawingId);
      }
    }

    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    if (activePointerIdRef.current !== null) {
      try {
        if (e.currentTarget.hasPointerCapture(activePointerIdRef.current)) {
          e.currentTarget.releasePointerCapture(activePointerIdRef.current);
        }
      } catch {}
      activePointerIdRef.current = null;
    }

    isDraggingPinpointRef.current = false;

    if (dragStateRef.current) {
      dragStateRef.current = null;
      const isDrawingTool = activeTool !== 'cursor' && activeTool !== 'crosshair';
      if (!isDrawingTool) {
        chartRef.current?.applyOptions({
          handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
          handleScale: { pinch: true },
        });
      }
    }
  };

  // 1-second ticker for live countdown to bar close (paused during bar replay)
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (replayActive || candles.length === 0) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [replayActive, candles.length > 0, granularitySec]);

  const latestBar = candles[candles.length - 1];
  const displayOhlc = crosshairReadout || latestBar;
  const barCountdown =
    !replayActive && latestBar ? formatBarCountdown(latestBar.time, granularitySec, nowSec) : null;
  const isLatestBullish = latestBar ? latestBar.close >= latestBar.open : true;

  const isDrawingMode = activeTool !== 'cursor' && activeTool !== 'crosshair';
  const isLightCanvas = isLightColor(appearance.backgroundColor);

  // Sync unified bid price line with embedded countdown to bar close
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;

    const showUnifiedBidLine = appearance.showBidAskLine && !replayActive && Boolean(latestBar);
    if (!showUnifiedBidLine || !latestBar) {
      if (bidPriceLineRef.current) {
        try {
          candleSeries.removePriceLine(bidPriceLineRef.current);
        } catch {}
        bidPriceLineRef.current = null;
      }
      candleSeries.applyOptions({
        priceLineVisible: replayActive && appearance.showBidAskLine,
        lastValueVisible: Boolean(latestBar),
      });
      return;
    }

    const linePrice = bid !== undefined && Number.isFinite(bid) ? bid : latestBar.close;
    const lineColor = barCountdown?.isClosed
      ? isLightCanvas
        ? '#64748b'
        : '#475569'
      : isLatestBullish
        ? appearance.upColor || '#10b981'
        : appearance.downColor || '#ef4444';
    const options = {
      price: linePrice,
      color: lineColor,
      lineWidth: 1 as const,
      lineStyle: LineStyle.Dashed,
      lineVisible: true,
      axisLabelVisible: true,
      title: barCountdown ? barCountdown.label : '',
      axisLabelColor: lineColor,
      axisLabelTextColor: '#ffffff',
    };

    candleSeries.applyOptions({
      priceLineVisible: false,
      lastValueVisible: false,
    });

    if (bidPriceLineRef.current) {
      bidPriceLineRef.current.applyOptions(options);
    } else {
      bidPriceLineRef.current = candleSeries.createPriceLine(options);
    }
  }, [
    appearance.showBidAskLine,
    appearance.upColor,
    appearance.downColor,
    bid,
    barCountdown?.label,
    barCountdown?.isClosed,
    isLatestBullish,
    isLightCanvas,
    latestBar?.close,
    Boolean(latestBar),
    replayActive,
    seriesRevision,
  ]);

  return (
    <div
      className={`relative w-full h-full overflow-hidden select-none touch-none overscroll-none ${
        isDrawingMode || replayPickMode ? 'cursor-crosshair' : ''
      }`}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Background Watermark */}
      {appearance.showSessionWatermark && (
        <div className={`pointer-events-none absolute inset-0 flex items-center justify-center z-0 ${
          isLightCanvas ? 'opacity-[0.055]' : 'opacity-[0.045]'
        }`}>
          <div className="text-center">
            <div className={`${compact ? 'text-2xl xl:text-3xl' : 'text-5xl xl:text-6xl'} font-black tracking-tight uppercase ${
              isLightCanvas ? 'text-slate-800' : 'text-slate-200'
            }`}>
              {symbol}
            </div>
            <div className={`${compact ? 'text-sm tracking-[0.25em]' : 'text-xl tracking-[0.35em]'} font-mono mt-1 ${
              isLightCanvas ? 'text-blue-600' : 'text-blue-300'
            }`}>{timeframe}</div>
          </div>
        </div>
      )}

      {/* OHLC + Bid/Ask Crosshair HUD + Indicator Telemetry directly below asset name */}
      {!hideTopHud && (
        <div
          className={`pointer-events-none absolute ${
            compact ? 'top-1.5 left-2 max-w-[calc(100%-4.5rem)]' : 'top-2.5 left-3 max-w-[calc(100%-5.5rem)]'
          } z-20 flex flex-col items-start gap-1`}
        >
          <div
            className={`flex flex-wrap items-center gap-y-0.5 rounded-lg border backdrop-blur-sm font-mono tabular-nums shadow-sm ${
              compact ? 'gap-x-2 px-2 py-0.5 text-[10px]' : 'gap-x-3 px-2.5 py-1 text-[11px]'
            } ${
              isLightCanvas
                ? 'bg-white/90 border-slate-300 text-slate-800 shadow-slate-300/30'
                : 'bg-[#080b11]/80 border-slate-800/80 text-slate-200'
            }`}
          >
            <span className={`font-bold ${isLightCanvas ? 'text-slate-900' : 'text-slate-200'}`}>{symbol}</span>
            <span className="text-blue-500 dark:text-blue-400">{timeframe}</span>
            {displayOhlc ? (
              <>
                <span className={isLightCanvas ? 'text-slate-500' : 'text-slate-400'}>
                  O <span className={isLightCanvas ? 'text-slate-900 font-semibold' : 'text-slate-100'}>{displayOhlc.open.toFixed(precision)}</span>
                </span>
                <span className={isLightCanvas ? 'text-slate-500' : 'text-slate-400'}>
                  H <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{displayOhlc.high.toFixed(precision)}</span>
                </span>
                <span className={isLightCanvas ? 'text-slate-500' : 'text-slate-400'}>
                  L <span className="text-rose-600 dark:text-rose-400 font-semibold">{displayOhlc.low.toFixed(precision)}</span>
                </span>
                <span className={isLightCanvas ? 'text-slate-500' : 'text-slate-400'}>
                  C <span className={isLightCanvas ? 'text-slate-900 font-semibold' : 'text-slate-100'}>{displayOhlc.close.toFixed(precision)}</span>
                </span>
                {displayOhlc.volume !== undefined && (
                  <span className={isLightCanvas ? 'text-slate-500' : 'text-slate-400'}>
                    V <span className="text-cyan-600 dark:text-cyan-300 font-semibold">{displayOhlc.volume}</span>
                  </span>
                )}
              </>
            ) : (
              <span className="text-slate-400">Awaiting candles...</span>
            )}
            {!compact && !replayActive && bid !== undefined && ask !== undefined && (
              <span
                className={`pl-2 border-l flex items-center gap-2 ${
                  isLightCanvas ? 'border-slate-300 text-slate-600' : 'border-slate-800 text-slate-400'
                }`}
              >
                <span>
                  Bid <span className="text-rose-500 dark:text-rose-300 font-semibold">{bid.toFixed(precision)}</span>
                </span>
                <span>
                  Ask <span className="text-emerald-600 dark:text-emerald-300 font-semibold">{ask.toFixed(precision)}</span>
                </span>
                <span>
                  Spd{' '}
                  <span className={isLightCanvas ? 'text-slate-900 font-semibold' : 'text-slate-200'}>
                    {Math.max(0, (ask - bid) * Math.pow(10, instrument?.pipPosition ?? Math.max(0, precision - 1))).toFixed(1)}p
                  </span>
                </span>
              </span>
            )}
          </div>

          <IndicatorLegendChips
            candles={candles}
            precision={precision}
            indicators={indicators}
            customTelemetry={customOverlays.telemetry}
            isLight={isLightCanvas}
            compact={compact}
          />
        </div>
      )}

      {/* Replay Start Bar Pick Banner */}
      {replayPickMode && (
        <div className="pointer-events-none absolute top-12 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-lg bg-amber-500/95 text-slate-950 text-xs font-bold shadow-xl">
          Click any historical candle on the chart to start Bar Replay from that bar
        </div>
      )}

      {/* Precision Pinpoint Crosshair Overlay for Long / Short Position Placement */}
      {isPositionTool && positionPinpoint && !replayPickMode && (
        <>
          <div className="pointer-events-none absolute inset-0 z-25 overflow-hidden">
            {/* Horizontal dashed line */}
            <div
              className={`absolute left-0 border-t border-dashed ${
                activeTool === 'long_position' ? 'border-emerald-500/90' : 'border-rose-500/90'
              }`}
              style={{ top: `${positionPinpoint.y}px`, width: `${positionPinpoint.paneW}px` }}
            />
            {/* Vertical dashed line */}
            <div
              className={`absolute top-0 border-l border-dashed ${
                activeTool === 'long_position' ? 'border-emerald-500/90' : 'border-rose-500/90'
              }`}
              style={{ left: `${positionPinpoint.x}px`, height: `${positionPinpoint.paneH}px` }}
            />
            {/* Center target reticle */}
            <div
              className={`absolute w-6 h-6 -ml-3 -mt-3 rounded-full border-2 flex items-center justify-center shadow-lg ${
                activeTool === 'long_position'
                  ? 'border-emerald-400 bg-emerald-500/15'
                  : 'border-rose-400 bg-rose-500/15'
              }`}
              style={{ left: `${positionPinpoint.x}px`, top: `${positionPinpoint.y}px` }}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  activeTool === 'long_position' ? 'bg-emerald-400' : 'bg-rose-400'
                }`}
              />
            </div>
            {/* Exact price readout badge pinned to right edge of pane */}
            <div
              className={`absolute px-1.5 py-0.5 rounded text-[11px] font-mono font-bold tabular-nums text-white shadow-md -translate-y-1/2 ${
                activeTool === 'long_position' ? 'bg-emerald-600' : 'bg-rose-600'
              }`}
              style={{
                left: `${Math.max(4, positionPinpoint.paneW - 4)}px`,
                top: `${Math.max(12, Math.min(positionPinpoint.paneH - 12, positionPinpoint.y))}px`,
                transform: 'translate(-100%, -50%)',
              }}
            >
              {positionPinpoint.price.toFixed(precision)}
            </div>
          </div>

          {/* Floating Confirm Bar */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className={`absolute bottom-20 sm:bottom-22 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-2.5 py-1.5 rounded-xl border backdrop-blur-md shadow-2xl max-w-[calc(100%-1.5rem)] ${
              isLightCanvas
                ? 'bg-white/95 border-slate-300 text-slate-900 shadow-slate-400/30'
                : 'bg-[#080b11]/95 border-slate-700/90 text-slate-100 shadow-black/50'
            }`}
          >
            <div className="flex flex-col leading-tight pl-1 pr-1.5">
              <span className={`text-[10px] font-semibold uppercase tracking-wide ${isLightCanvas ? 'text-slate-500' : 'text-slate-400'}`}>
                Drag crosshair
              </span>
              <span className="text-xs font-mono font-bold tabular-nums">
                @{positionPinpoint.price.toFixed(precision)}
              </span>
            </div>

            <button
              type="button"
              onClick={() =>
                placePositionAtAnchor(
                  { time: positionPinpoint.time, price: positionPinpoint.price },
                  activeTool as 'long_position' | 'short_position'
                )
              }
              className={`min-h-[38px] px-3.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-bold text-white shadow-sm active:scale-95 transition-all cursor-pointer whitespace-nowrap ${
                activeTool === 'long_position'
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : 'bg-rose-600 hover:bg-rose-500'
              }`}
            >
              <Check size={14} strokeWidth={2.5} />
              Place {activeTool === 'long_position' ? 'LONG' : 'SHORT'}
            </button>

            <button
              type="button"
              aria-label="Cancel placement"
              onClick={() => {
                setPositionPinpoint(null);
                isDraggingPinpointRef.current = false;
                onToolComplete();
              }}
              className={`min-h-[38px] min-w-[38px] rounded-lg inline-flex items-center justify-center active:scale-95 transition-all cursor-pointer ${
                isLightCanvas
                  ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              <X size={15} />
            </button>
          </div>
        </>
      )}

      {/* Active Drawing Prompt Hint (hidden during position pinpoint mode to avoid overlap) */}
      {isDrawingMode && !isPositionTool && !replayPickMode && (
        <div className="pointer-events-none absolute bottom-20 left-1/2 -translate-x-1/2 z-20 px-3 py-1 rounded-lg bg-blue-600/90 text-white text-xs font-medium shadow-lg">
          {draftDrawing
            ? draftDrawing.tool === 'fib_extension' && draftDrawing.points.length < 3
              ? 'Click anchor point 2 (impulse end), then point 3 (retracement base)'
              : 'Click on chart to place final anchor point (Esc to cancel)'
            : `Tool: ${activeTool.replace('_', ' ')} — click on chart to draw (Esc to cancel)`}
        </div>
      )}

      {/* Per-object quick delete icon badges for every placed drawing */}
      {drawingDeleteBadges.length > 0 && !isPositionTool && !replayPickMode && (
        <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
          {drawingDeleteBadges.map((badge) => {
            const isSelected = selectedDrawingId === badge.id;
            return (
              <button
                key={badge.id}
                type="button"
                aria-label={`Delete ${badge.tool.replace('_', ' ')}`}
                title={`Delete ${badge.tool.replace('_', ' ')}`}
                onPointerDownCapture={(e) => {
                  e.stopPropagation();
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteDrawing(badge.id);
                }}
                style={{ left: `${badge.x}px`, top: `${badge.y}px` }}
                className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 sm:w-5 sm:h-5 rounded-full inline-flex items-center justify-center border shadow-md backdrop-blur-sm active:scale-90 transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-rose-600 hover:bg-rose-500 border-rose-400 text-white'
                    : isLightCanvas
                      ? 'bg-white/90 hover:bg-rose-600 border-slate-300 hover:border-rose-500 text-rose-500 hover:text-white'
                      : 'bg-[#0d1424]/85 hover:bg-rose-600 border-slate-700/80 hover:border-rose-500 text-rose-400 hover:text-white'
                }`}
              >
                <Trash2 size={11} />
              </button>
            );
          })}
        </div>
      )}

      {/* Lightweight Charts Container */}
      <div ref={containerRef} className="w-full h-full relative z-10 touch-none" />

      {/* Bottom-Left App Icon Mark */}
      {!compact && (
        <div
          className={`pointer-events-none select-none absolute bottom-9 left-3 z-20 inline-flex items-center justify-center p-1 rounded-lg border backdrop-blur-sm shadow-sm ${
            isLightCanvas
              ? 'bg-white/90 border-slate-300 shadow-slate-300/40'
              : 'bg-[#080b11]/75 border-slate-800/60'
          }`}
        >
          <img
            src="/icon.svg"
            alt="GreyAlpha"
            className="w-5 h-5 rounded object-contain shrink-0"
          />
        </div>
      )}

      {/* Bottom-Center Floating Chart Navigation Toolbar */}
      <div
        role="toolbar"
        aria-label="Chart navigation controls"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={`absolute ${compact ? 'bottom-7 scale-90 origin-bottom' : 'bottom-9'} left-1/2 -translate-x-1/2 z-20 flex items-center gap-0.5 px-1.5 py-1 rounded-xl border backdrop-blur-md shadow-xl ${
          isLightCanvas
            ? 'bg-white/95 border-slate-300 text-slate-700 shadow-slate-300/40'
            : 'bg-[#080b11]/90 border-slate-800/90 text-slate-300'
        }`}
      >
        <button
          type="button"
          onClick={handleGoToLatestBar}
          disabled={!navState.hasData || navState.atLatestBar}
          title={navState.atLatestBar ? 'At Latest Bar' : 'Go to Latest Bar'}
          aria-label="Go to Latest Bar"
          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 ${
            isLightCanvas
              ? 'text-slate-700 hover:text-slate-950 hover:bg-slate-100 disabled:hover:bg-transparent disabled:hover:text-slate-400'
              : 'text-slate-300 hover:text-white hover:bg-slate-800/90 disabled:hover:bg-transparent disabled:hover:text-slate-300'
          }`}
        >
          <ArrowRightToLine size={14} />
        </button>

        <div className={`w-px h-4 mx-0.5 ${isLightCanvas ? 'bg-slate-300' : 'bg-slate-800/90'}`} aria-hidden="true" />

        <button
          type="button"
          onClick={() => handleZoom('in')}
          disabled={!navState.hasData || !navState.canZoomIn}
          title="Zoom In (+)"
          aria-label="Zoom In"
          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 ${
            isLightCanvas
              ? 'text-slate-700 hover:text-slate-950 hover:bg-slate-100 disabled:hover:bg-transparent disabled:hover:text-slate-400'
              : 'text-slate-300 hover:text-white hover:bg-slate-800/90 disabled:hover:bg-transparent disabled:hover:text-slate-300'
          }`}
        >
          <ZoomIn size={14} />
        </button>

        <button
          type="button"
          onClick={() => handleZoom('out')}
          disabled={!navState.hasData || !navState.canZoomOut}
          title="Zoom Out (−)"
          aria-label="Zoom Out"
          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 ${
            isLightCanvas
              ? 'text-slate-700 hover:text-slate-950 hover:bg-slate-100 disabled:hover:bg-transparent disabled:hover:text-slate-400'
              : 'text-slate-300 hover:text-white hover:bg-slate-800/90 disabled:hover:bg-transparent disabled:hover:text-slate-300'
          }`}
        >
          <ZoomOut size={14} />
        </button>

        <div className={`w-px h-4 mx-0.5 ${isLightCanvas ? 'bg-slate-300' : 'bg-slate-800/90'}`} aria-hidden="true" />

        <button
          type="button"
          onClick={handleResetView}
          disabled={!navState.hasData}
          title="Reset Chart View"
          aria-label="Reset Chart View"
          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 ${
            isLightCanvas
              ? 'text-slate-700 hover:text-slate-950 hover:bg-slate-100 disabled:hover:bg-transparent disabled:hover:text-slate-400'
              : 'text-slate-300 hover:text-white hover:bg-slate-800/90 disabled:hover:bg-transparent disabled:hover:text-slate-300'
          }`}
        >
          <RotateCcw size={14} />
        </button>
      </div>
    </div>
  );
});

ChartCanvas.displayName = 'ChartCanvas';
