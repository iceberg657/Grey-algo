import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  ArrowLeft,
  Search,
  ChevronDown,
  Sliders,
  Activity,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  PanelRightClose,
  RefreshCw,
  AlertTriangle,
  Wifi,
  WifiOff,
  History,
  Database,
  Info,
  Lock,
  LayoutGrid,
  Crosshair,
  CandlestickChart,
  Check,
  SlidersHorizontal,
  ChevronUp,
} from 'lucide-react';
import {
  fetchBinanceCryptoCatalogue,
  fetchOandaCatalogue,
  getBiQuoteChartCatalogue,
  groupChartInstrumentsByCategory,
  isCryptoChartSymbol,
  isSyntheticChartSymbolBlocked,
  normalizeChartSymbolInput,
} from '../services/chartInstrumentCatalog';
import { fetchBiQuoteLatestBatch } from '../services/biquoteService';
import {
  fetchChartHistoricalCandles,
  getTimeframeSpec,
  startChartLiveFeed,
} from '../services/chartDataGateway';
import {
  DEFAULT_SECONDARY_PANES,
  hydrateChartPreferencesFromCloud,
  hydrateDrawingsFromCloud,
  loadLocalChartPreferences,
  loadLocalDrawingsMap,
  saveChartPreferences,
  saveDrawingsForSymbol,
  type ChartWorkspacePreferences,
} from '../services/chartStorageService';
import { detectRealVolumeAvailability } from '../utils/analyticsFoundation';
import { computeGreyAlphaCustomOverlays } from '../utils/chartCustomIndicators';
import { buildStructuredChartContext } from '../utils/chartContextBuilder';
import { CHART_TYPE_OPTIONS, getChartTypeMeta, resolveChartType } from '../utils/chartSeriesTransforms';
import { computePositionMetrics } from '../utils/positionSizingMath';
import {
  computeBacktestStats,
  computeTradePnl,
  evaluateSimulatedTradesOnBar,
  evaluateSimulatedTradesOnTick,
} from '../utils/barReplayEngine';
import { ChartCanvas, type ChartCanvasHandle } from './charting/ChartCanvas';
import { SecondaryChartPane } from './charting/SecondaryChartPane';
import { DrawingToolbar, SelectedDrawingBar } from './charting/DrawingToolbar';
import { IndicatorManagerModal } from './charting/IndicatorManagerModal';
import { ChartSettingsModal } from './charting/ChartSettingsModal';
import { ChartAiPanel } from './charting/ChartAiPanel';
import { BarReplayControls } from './charting/BarReplayControls';
import { MobileChartControls } from './charting/MobileChartControls';
import { useTheme } from './contexts/ThemeContext';
import { ThemeToggleButton } from './ThemeToggleButton';
import {
  CHART_TIMEFRAMES,
  getMultiChartPaneCount,
  isLightColor,
  type ChartCandle,
  type ChartDataSourceType,
  type ChartDrawing,
  type ChartFeedStatus,
  type ChartHistoricalTick,
  type ChartInstrumentSpec,
  type ChartMarketProvider,
  type ChartPaneConfig,
  type ChartTimeframeId,
  type ChartVisualFrame,
  type DrawingToolType,
  type GreyAlphaCustomIndicatorId,
  type MultiChartLayout,
  type ReplayGranularityMode,
  type ReplaySpeed,
  type SimulatedReplayTrade,
  type VisibleRangeSnapshot,
} from '../types/charting';
import type { UserMetadata } from '../types';

interface ChartingTerminalPageProps {
  onBack: () => void;
  userMetadata?: UserMetadata | null;
  isLocked?: boolean;
}

function getInstrumentPrecision(
  symbol: string,
  spec?: ChartInstrumentSpec | null,
  lastPrice?: number | null
): number {
  if (spec && Number.isFinite(spec.digits)) return spec.digits;
  const s = symbol.toUpperCase();
  if (s.includes('JPY')) return 3;
  if (s.includes('XAU')) return 2;
  if (s.includes('XAG')) return 3;
  if (/^(US30|US500|SPX|NAS100|USTEC|GER40|DE40|UK100|JP225|AUS200)/.test(s)) return 2;
  if (/^(EUR|GBP|AUD|NZD|USD|CAD|CHF){2}/.test(s.replace('/', ''))) return 5;
  if (lastPrice !== undefined && lastPrice !== null && lastPrice < 5) return 5;
  if (lastPrice !== undefined && lastPrice !== null && lastPrice < 50) return 3;
  return 2;
}

export const ChartingTerminalPage: React.FC<ChartingTerminalPageProps> = ({
  onBack,
  userMetadata,
  isLocked,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const chartCanvasRef = useRef<ChartCanvasHandle | null>(null);

  const isChartingGranted = Boolean(
    !isLocked &&
    userMetadata && (
      userMetadata.role === 'admin' ||
      (userMetadata.access?.charting ?? userMetadata.access?.premiumUse) === 'granted'
    )
  );

  // Workspace preferences (OANDA default provider, persisted local + Firestore)
  const [prefs, setPrefs] = useState<ChartWorkspacePreferences>(() => loadLocalChartPreferences());
  const [drawingsBySymbol, setDrawingsBySymbol] = useState<Record<string, ChartDrawing[]>>(() =>
    loadLocalDrawingsMap()
  );

  const { theme } = useTheme();
  const isLight = theme === 'light';

  // Automatically synchronize canvas background when user switches global theme
  const prevThemeRef = useRef(theme);
  useEffect(() => {
    if (prevThemeRef.current !== theme) {
      const wasLight = prevThemeRef.current === 'light';
      const nowLight = theme === 'light';
      prevThemeRef.current = theme;

      if (nowLight && !wasLight) {
        if (!isLightColor(prefs.appearance.backgroundColor)) {
          setPrefs((p) => ({
            ...p,
            appearance: {
              ...p.appearance,
              backgroundColor: '#ffffff',
            },
          }));
        }
      } else if (!nowLight && wasLight) {
        if (isLightColor(prefs.appearance.backgroundColor)) {
          setPrefs((p) => ({
            ...p,
            appearance: {
              ...p.appearance,
              backgroundColor: theme === 'midnight' ? '#05080f' : '#080b11',
            },
          }));
        }
      }
    }
  }, [theme, prefs.appearance.backgroundColor]);

  useEffect(() => {
    hydrateChartPreferencesFromCloud().then((cloudPrefs) => {
      if (cloudPrefs) setPrefs(cloudPrefs);
    });
    hydrateDrawingsFromCloud().then((cloudDrawings) => {
      if (cloudDrawings) setDrawingsBySymbol(cloudDrawings);
    });
  }, []);

  useEffect(() => {
    saveChartPreferences(prefs);
  }, [prefs]);

  const provider: ChartMarketProvider = prefs.provider === 'biquote' ? 'biquote' : 'oanda';
  const symbol = normalizeChartSymbolInput(prefs.symbol);
  const isCryptoBinanceActive = provider === 'oanda' && isCryptoChartSymbol(symbol);
  const timeframe = prefs.timeframe;
  const tfSpec = useMemo(() => getTimeframeSpec(timeframe), [timeframe]);
  const layout: MultiChartLayout = prefs.multiChartLayout || '1';
  const secondaryPanes = useMemo<ChartPaneConfig[]>(
    () =>
      Array.isArray(prefs.secondaryPanes) && prefs.secondaryPanes.length >= 3
        ? prefs.secondaryPanes
        : DEFAULT_SECONDARY_PANES,
    [prefs.secondaryPanes]
  );
  const visibleSecondaryCount = Math.max(0, getMultiChartPaneCount(layout) - 1);
  const isMultiChart = layout !== '1';
  const syncCrosshair = Boolean(prefs.syncCrosshair);

  // Reactive mobile/tablet viewport detection (matches Tailwind lg: breakpoint)
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(max-width: 1023px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  // Optional synchronized crosshair state across multi-chart panes
  const [crosshairSync, setCrosshairSync] = useState<{ time: number | null; sourcePane: number }>({
    time: null,
    sourcePane: -1,
  });

  useEffect(() => {
    if (!syncCrosshair || !isMultiChart) {
      setCrosshairSync({ time: null, sourcePane: -1 });
    }
  }, [syncCrosshair, isMultiChart]);

  const handleToggleSyncCrosshair = useCallback(() => {
    setPrefs((p) => ({ ...p, syncCrosshair: !p.syncCrosshair }));
  }, []);

  const handleCrosshairTimeChange = useCallback(
    (paneIndex: number, timeSec: number | null) => {
      if (!syncCrosshair || !isMultiChart) return;
      setCrosshairSync((prev) => {
        if (prev.time === timeSec && prev.sourcePane === paneIndex) return prev;
        return { time: timeSec, sourcePane: paneIndex };
      });
    },
    [syncCrosshair, isMultiChart]
  );

  const handlePrimaryCrosshairChange = useCallback(
    (timeSec: number | null) => handleCrosshairTimeChange(0, timeSec),
    [handleCrosshairTimeChange]
  );

  // Dynamic Instrument Catalogue
  const [oandaCatalog, setOandaCatalog] = useState<ChartInstrumentSpec[]>([]);
  const [oandaConnected, setOandaConnected] = useState<boolean>(false);
  const [oandaEnvLabel, setOandaEnvLabel] = useState<'practice' | 'live' | null>(null);
  const [binanceCryptoCatalog, setBinanceCryptoCatalog] = useState<ChartInstrumentSpec[]>([]);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);
  const [biquoteQuotesSnapshot, setBiquoteQuotesSnapshot] = useState<Record<string, { bid: number; ask: number; spread: number }>>({});
  const [historyMeta, setHistoryMeta] = useState<{ digits?: number; pipPosition?: number; lotSize?: number } | null>(null);

  useEffect(() => {
    let active = true;
    fetchBinanceCryptoCatalogue().then((items) => {
      if (active && items.length > 0) {
        setBinanceCryptoCatalog(items);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (provider === 'oanda') {
      setCatalogLoading(true);
      fetchOandaCatalogue().then((res) => {
        if (!active) return;
        setCatalogLoading(false);
        setOandaConnected(res.connected);
        setOandaEnvLabel(res.environment);
        if (res.connected && res.symbols.length > 0) {
          setOandaCatalog(res.symbols);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [provider]);

  const baseCatalog = useMemo<ChartInstrumentSpec[]>(() => {
    const dedupeBySymbol = (items: ChartInstrumentSpec[]) => {
      const seen = new Set<string>();
      const out: ChartInstrumentSpec[] = [];
      for (const item of items) {
        const key = item.symbol.toUpperCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
      return out;
    };

    if (provider === 'biquote') {
      return dedupeBySymbol(
        getBiQuoteChartCatalogue().map((item) => {
          const q = biquoteQuotesSnapshot[item.symbol];
          return q ? { ...item, bid: q.bid, ask: q.ask, spread: q.spread } : item;
        })
      );
    }

    const primary = oandaCatalog.length > 0 ? oandaCatalog : getBiQuoteChartCatalogue();
    if (binanceCryptoCatalog.length === 0) {
      return dedupeBySymbol(primary);
    }

    // Only when OANDA is selected, serve Binance Public API as the Cryptocurrency catalogue
    const nonCrypto = primary.filter((item) => item.category !== 'Cryptocurrency' && !isCryptoChartSymbol(item.symbol));
    return dedupeBySymbol([...nonCrypto, ...binanceCryptoCatalog]);
  }, [provider, oandaCatalog, biquoteQuotesSnapshot, binanceCryptoCatalog]);

  const activeInstrumentSpec = useMemo(() => {
    const clean = symbol.toUpperCase().replace('/', '');
    const matched =
      baseCatalog.find(
        (i) => i.symbol.toUpperCase() === symbol.toUpperCase() || i.symbol.toUpperCase().replace('/', '') === clean
      ) || null;
    if (matched) {
      return historyMeta
        ? {
            ...matched,
            digits: historyMeta.digits ?? matched.digits,
            pipPosition: historyMeta.pipPosition ?? matched.pipPosition,
            lotSize: historyMeta.lotSize ?? matched.lotSize,
          }
        : matched;
    }
    if (historyMeta && historyMeta.digits !== undefined) {
      return {
        symbol,
        displayName: symbol,
        description: `${symbol} Market Feed`,
        category: 'Forex - Major' as const,
        digits: historyMeta.digits,
        pipPosition: historyMeta.pipPosition ?? Math.max(0, historyMeta.digits - 1),
        lotSize: historyMeta.lotSize ?? 100000,
        available: true,
        provider,
      };
    }
    return null;
  }, [baseCatalog, symbol, historyMeta, provider]);

  // Live & Historical Market Data state
  const [candles, setCandles] = useState<ChartCandle[]>([]);
  const [seriesRevision, setSeriesRevision] = useState<number>(1);
  const [dataSource, setDataSource] = useState<ChartDataSourceType>('oanda');
  const [feedStatus, setFeedStatus] = useState<ChartFeedStatus>('LOADING');
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [needsOandaAuth, setNeedsOandaAuth] = useState<boolean>(false);
  const [hasMoreHistory, setHasMoreHistory] = useState<boolean>(false);
  const [loadingOlderHistory, setLoadingOlderHistory] = useState<boolean>(false);
  const [volumeAvailable, setVolumeAvailable] = useState<boolean>(false);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [liveBid, setLiveBid] = useState<number | undefined>(undefined);
  const [liveAsk, setLiveAsk] = useState<number | undefined>(undefined);
  const [visibleRange, setVisibleRange] = useState<VisibleRangeSnapshot | null>(null);

  // Bar Replay State (strictly isolated from live market state during replay)
  const [replayActive, setReplayActive] = useState<boolean>(false);
  const [replayDataset, setReplayDataset] = useState<ChartCandle[]>([]);
  const [replayStartIndex, setReplayStartIndex] = useState<number>(0);
  const [replayIndex, setReplayIndex] = useState<number>(0);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);
  const [replayPickMode, setReplayPickMode] = useState<boolean>(false);
  const [replaySpeed, setReplaySpeed] = useState<ReplaySpeed>(1);
  const [replayGranularity, setReplayGranularity] = useState<ReplayGranularityMode>('candles');
  const [replayTicks, setReplayTicks] = useState<ChartHistoricalTick[]>([]);
  const [replayTickCursor, setReplayTickCursor] = useState<number>(0);
  const [replayTickFormingBar, setReplayTickFormingBar] = useState<ChartCandle | null>(null);
  const [replayTickLoading, setReplayTickLoading] = useState<boolean>(false);
  const [replayTickNote, setReplayTickNote] = useState<string | null>(null);
  const [replayTrades, setReplayTrades] = useState<SimulatedReplayTrade[]>([]);

  // Drawing & Modal UI state
  const [activeTool, setActiveTool] = useState<DrawingToolType>('cursor');
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [showIndicatorModal, setShowIndicatorModal] = useState<boolean>(false);
  const [showSettingsModal, setShowSettingsModal] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Multi-Chart Layout & Active Pane State
  const [activePaneIndex, setActivePaneIndex] = useState<number>(0);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState<boolean>(false);
  const layoutPopoverRef = useRef<HTMLDivElement | null>(null);
  const [chartTypeMenuOpen, setChartTypeMenuOpen] = useState<boolean>(false);
  const chartTypePopoverRef = useRef<HTMLDivElement | null>(null);
  const [toolsDrawerOpen, setToolsDrawerOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('greyalpha_desktop_tools_drawer_open') === 'true';
    } catch {
      return false;
    }
  });
  const toggleToolsDrawer = useCallback(() => {
    setToolsDrawerOpen((prev) => {
      const next = !prev;
      setChartTypeMenuOpen(false);
      setLayoutMenuOpen(false);
      try {
        localStorage.setItem('greyalpha_desktop_tools_drawer_open', String(next));
      } catch {}
      return next;
    });
  }, []);
  const secondaryCaptureRefs = useRef<Record<number, (() => ChartVisualFrame | null) | null>>({});

  // Instrument Search Popover
  const [assetMenuOpen, setAssetMenuOpen] = useState<boolean>(false);
  const [assetQuery, setAssetQuery] = useState<string>('');
  const assetPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (assetPopoverRef.current && !assetPopoverRef.current.contains(e.target as Node)) {
        setAssetMenuOpen(false);
      }
      if (layoutPopoverRef.current && !layoutPopoverRef.current.contains(e.target as Node)) {
        setLayoutMenuOpen(false);
      }
      if (chartTypePopoverRef.current && !chartTypePopoverRef.current.contains(e.target as Node)) {
        setChartTypeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (activePaneIndex > visibleSecondaryCount) {
      setActivePaneIndex(0);
    }
  }, [activePaneIndex, visibleSecondaryCount]);

  useEffect(() => {
    if (!assetMenuOpen || provider !== 'biquote') return;
    const syms = getBiQuoteChartCatalogue()
      .slice(0, 28)
      .map((s) => s.symbol);
    fetchBiQuoteLatestBatch(syms)
      .then((res) => {
        const next: Record<string, { bid: number; ask: number; spread: number }> = {};
        for (const [k, q] of Object.entries(res.quotesByBiQuoteSymbol || {})) {
          next[k] = { bid: q.bid, ask: q.ask, spread: q.spread };
        }
        setBiquoteQuotesSnapshot(next);
      })
      .catch(() => {});
  }, [assetMenuOpen, provider]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Drawing toolbar single-key shortcuts matching DrawingToolbar tooltips
  useEffect(() => {
    const SHORTCUT_MAP: Record<string, DrawingToolType> = {
      v: 'cursor',
      c: 'crosshair',
      u: 'long_position',
      d: 'short_position',
      h: 'horizontal_line',
      l: 'vertical_line',
      t: 'trendline',
      r: 'ray',
      b: 'rectangle',
      f: 'fib_retracement',
      e: 'fib_extension',
      w: 'volume_profile',
      x: 'text',
      p: 'price_label',
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      const mapped = SHORTCUT_MAP[e.key.toLowerCase()];
      if (mapped) {
        e.preventDefault();
        setActiveTool(mapped);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        const el = rootRef.current || document.documentElement;
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
  };

  // Fetch Historical Data & Attach Live Feed (Automatically paused/detached while replayActive === true)
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  useEffect(() => {
    if (replayActive) return;
    if (isSyntheticChartSymbolBlocked(symbol)) {
      setPrefs((p) => ({ ...p, symbol: 'XAUUSD' }));
      return;
    }

    let cancelled = false;
    let feedController: { destroy: () => void } | null = null;

    setFeedStatus('LOADING');
    setHistoryError(null);
    setNeedsOandaAuth(false);
    setCandles([]);
    setLivePrice(null);
    setLiveBid(undefined);
    setLiveAsk(undefined);
    setHistoryMeta(null);
    setSelectedDrawingId(null);

    fetchChartHistoricalCandles({
      provider,
      symbol,
      timeframe,
      months:
        provider === 'oanda'
          ? isCryptoBinanceActive
            ? tfSpec.granularitySec >= 3600
              ? 24
              : tfSpec.granularitySec >= 900
                ? 12
                : undefined
            : tfSpec.granularitySec >= 3600
              ? 60
              : tfSpec.granularitySec >= 1800
                ? 24
                : tfSpec.granularitySec >= 900
                  ? 12
                  : undefined
          : undefined,
    }).then((res) => {
      if (cancelled) return;

      if (res.candles.length === 0) {
        setCandles([]);
        setDataSource(res.source);
        setVolumeAvailable(false);
        setHasMoreHistory(false);
        setNeedsOandaAuth(Boolean(res.needsAuth));
        setFeedStatus(res.needsAuth ? 'AUTH_REQUIRED' : 'UNAVAILABLE');
        setHistoryError(res.error || 'No historical market candles returned for this instrument.');
        return;
      }

      if (res.digits !== undefined || res.pipPosition !== undefined || res.lotSize !== undefined) {
        setHistoryMeta({
          digits: res.digits,
          pipPosition: res.pipPosition,
          lotSize: res.lotSize,
        });
      }
      const volCheck = detectRealVolumeAvailability(res.candles);
      setCandles(res.candles);
      setSeriesRevision((r) => r + 1);
      setDataSource(res.source);
      setHasMoreHistory(res.hasMore);
      setVolumeAvailable(res.volumeAvailable || volCheck.available);
      setLivePrice(res.candles[res.candles.length - 1].close);
      setFeedStatus('LIVE');

      feedController = startChartLiveFeed({
        provider,
        symbol,
        timeframe,
        initialCandles: res.candles,
        onStatusChange: (st) => {
          if (!cancelled) {
            setFeedStatus(st);
            if (st === 'AUTH_REQUIRED') {
              setNeedsOandaAuth(true);
            }
          }
        },
        onUpdate: (upd) => {
          if (cancelled) return;
          setLivePrice(upd.lastPrice);
          if (upd.bid !== undefined) setLiveBid(upd.bid);
          if (upd.ask !== undefined) setLiveAsk(upd.ask);
          setDataSource(upd.source);
          setCandles((prev) => {
            if (prev.length === 0) return [upd.candle];
            const last = prev[prev.length - 1];
            if (upd.candle.time > last.time) {
              return [...prev, upd.candle];
            }
            if (upd.candle.time === last.time) {
              const next = prev.slice();
              next[next.length - 1] = upd.candle;
              return next;
            }
            return prev;
          });
        },
        onGapRecovery: (recoveredCandles) => {
          if (cancelled || recoveredCandles.length === 0) return;
          setCandles((prev) => {
            const map = new Map<number, ChartCandle>();
            for (const c of prev) map.set(c.time, c);
            for (const c of recoveredCandles) map.set(c.time, c);
            return Array.from(map.values()).sort((a, b) => a.time - b.time);
          });
          setSeriesRevision((r) => r + 1);
        },
      });
    });

    return () => {
      cancelled = true;
      feedController?.destroy();
    };
  }, [provider, symbol, timeframe, tfSpec.granularitySec, reloadNonce, replayActive]);

  // Load earlier historical chunks (up to 5+ years for OANDA; keeps Binance crypto chunk sizes separate)
  const handleLoadOlderHistory = async () => {
    if (replayActive || loadingOlderHistory || candles.length === 0 || provider !== 'oanda') return;
    setLoadingOlderHistory(true);
    try {
      const earliestMs = candles[0].time * 1000 - 1000;
      const chunkDays = isCryptoBinanceActive
        ? tfSpec.granularitySec >= 3600
          ? 180
          : tfSpec.granularitySec >= 900
            ? 90
            : tfSpec.granularitySec >= 300
              ? 45
              : 14
        : tfSpec.granularitySec >= 3600
          ? 365
          : tfSpec.granularitySec >= 900
            ? 180
            : tfSpec.granularitySec >= 300
              ? 60
              : 14;
      const fromMs = earliestMs - chunkDays * 86400_000;
      const res = await fetchChartHistoricalCandles({
        provider,
        symbol,
        timeframe,
        fromTimestampMs: fromMs,
        toTimestampMs: earliestMs,
      });
      if (res.candles.length > 0) {
        setCandles((prev) => {
          const map = new Map<number, ChartCandle>();
          for (const c of res.candles) map.set(c.time, c);
          for (const c of prev) map.set(c.time, c);
          return Array.from(map.values()).sort((a, b) => a.time - b.time);
        });
        setHasMoreHistory(res.hasMore);
      } else {
        setHasMoreHistory(false);
      }
    } finally {
      setLoadingOlderHistory(false);
    }
  };

  // --- Historical Bar Replay Controllers ---
  const enterReplayMode = () => {
    if (candles.length < 10) return;
    const snapshot = candles.map((c) => ({ ...c }));
    const defaultStart = Math.max(20, snapshot.length - Math.min(120, Math.floor(snapshot.length * 0.4)));
    setReplayDataset(snapshot);
    setReplayStartIndex(defaultStart);
    setReplayIndex(defaultStart);
    setReplayPlaying(false);
    setReplayPickMode(false);
    setReplayGranularity('candles');
    setReplayTicks([]);
    setReplayTickCursor(0);
    setReplayTickFormingBar(null);
    setReplayTickNote(null);
    setReplayTrades([]);
    setActivePaneIndex(0);
    setReplayActive(true);
    setSeriesRevision((r) => r + 1);
  };

  const exitReplayMode = () => {
    setReplayPlaying(false);
    setReplayPickMode(false);
    setReplayActive(false);
    setReplayDataset([]);
    setReplayTicks([]);
    setReplayTickFormingBar(null);
    setReplayTrades([]);
    setReloadNonce((n) => n + 1);
  };

  const stepReplayForward = useCallback(() => {
    if (!replayActive) return;

    // Tick-level stepping inside upcoming bar
    if (replayGranularity === 'ticks' && replayTicks.length > 0 && replayIndex < replayDataset.length - 1) {
      const nextBar = replayDataset[replayIndex + 1];
      const barStartMs = nextBar.time * 1000;
      const barEndMs = barStartMs + tfSpec.granularitySec * 1000;

      // Find next tick in current nextBar window
      let ptr = replayTickCursor;
      while (ptr < replayTicks.length && replayTicks[ptr].timestamp < barStartMs) {
        ptr += 1;
      }

      if (ptr < replayTicks.length && replayTicks[ptr].timestamp < barEndMs) {
        const tick = replayTicks[ptr];
        setReplayTickCursor(ptr + 1);
        setReplayTickFormingBar((prevBar) => {
          if (!prevBar || prevBar.time !== nextBar.time) {
            return {
              time: nextBar.time,
              open: tick.price,
              high: tick.price,
              low: tick.price,
              close: tick.price,
            };
          }
          return {
            time: nextBar.time,
            open: prevBar.open,
            high: Math.max(prevBar.high, tick.price),
            low: Math.min(prevBar.low, tick.price),
            close: tick.price,
          };
        });
        setReplayTrades((prevTrades) => evaluateSimulatedTradesOnTick(prevTrades, tick));
        return;
      }
      // Finished ticks for this bar -> advance full candle cleanly
      setReplayTickFormingBar(null);
    }

    setReplayIndex((prev) => {
      if (prev >= replayDataset.length - 1) {
        setReplayPlaying(false);
        return prev;
      }
      const nextIdx = prev + 1;
      const revealedBar = replayDataset[nextIdx];
      setReplayTrades((prevTrades) => evaluateSimulatedTradesOnBar(prevTrades, revealedBar));
      if (nextIdx >= replayDataset.length - 1) {
        setReplayPlaying(false);
      }
      return nextIdx;
    });
  }, [replayActive, replayGranularity, replayTicks, replayIndex, replayDataset, replayTickCursor, tfSpec.granularitySec]);

  const stepReplayBackward = useCallback(() => {
    if (!replayActive) return;
    setReplayPlaying(false);
    setReplayTickFormingBar(null);
    setReplayTickCursor(0);
    setReplayIndex((prev) => Math.max(1, prev - 1));
  }, [replayActive]);

  const handleSelectReplayStartBar = useCallback(
    (barTimeSec: number) => {
      if (!replayActive || replayDataset.length === 0) return;
      let nearestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < replayDataset.length; i++) {
        const diff = Math.abs(replayDataset[i].time - barTimeSec);
        if (diff < bestDiff) {
          bestDiff = diff;
          nearestIdx = i;
        }
      }
      const clamped = Math.max(5, Math.min(replayDataset.length - 2, nearestIdx));
      setReplayPlaying(false);
      setReplayPickMode(false);
      setReplayTickFormingBar(null);
      setReplayTickCursor(0);
      setReplayStartIndex(clamped);
      setReplayIndex(clamped);
      setReplayTrades([]);
      setSeriesRevision((r) => r + 1);
    },
    [replayActive, replayDataset]
  );

  // Replay autoplay loop
  useEffect(() => {
    if (!replayActive || !replayPlaying) return;
    const baseMs = replayGranularity === 'ticks' && replayTicks.length > 0 ? 180 : 650;
    const intervalMs = Math.max(45, Math.round(baseMs / replaySpeed));
    const timer = window.setInterval(() => {
      stepReplayForward();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [replayActive, replayPlaying, replaySpeed, replayGranularity, replayTicks.length, stepReplayForward]);

  const handleToggleReplayGranularity = async (mode: ReplayGranularityMode) => {
    setReplayPlaying(false);
    setReplayTickFormingBar(null);
    if (mode === 'candles') {
      setReplayGranularity('candles');
      setReplayTickNote(null);
      return;
    }

    setReplayGranularity('candles');
    setReplayTickNote('Historical tick replay is unavailable on OANDA / BiQuote; using Candle Replay.');
  };

  // Displayed candles strictly enforce replay isolation!
  const displayedCandles = useMemo(() => {
    if (!replayActive) return candles;
    const sliced = replayDataset.slice(0, replayIndex + 1);
    if (replayTickFormingBar && sliced.length > 0 && replayTickFormingBar.time > sliced[sliced.length - 1].time) {
      return [...sliced, replayTickFormingBar];
    }
    return sliced;
  }, [replayActive, candles, replayDataset, replayIndex, replayTickFormingBar]);

  const activeCurrentBar = displayedCandles[displayedCandles.length - 1] || null;
  const activePrice = replayActive ? activeCurrentBar?.close ?? null : livePrice;
  const precision = useMemo(
    () => getInstrumentPrecision(symbol, activeInstrumentSpec, activePrice),
    [symbol, activeInstrumentSpec, activePrice]
  );

  // Drawings for current symbol
  const currentDrawings = useMemo(() => drawingsBySymbol[symbol] || [], [drawingsBySymbol, symbol]);
  const selectedDrawing = useMemo(
    () => currentDrawings.find((d) => d.id === selectedDrawingId) || null,
    [currentDrawings, selectedDrawingId]
  );

  const persistSymbolDrawings = useCallback(
    (nextList: ChartDrawing[]) => {
      setDrawingsBySymbol((prev) => ({ ...prev, [symbol]: nextList }));
      saveDrawingsForSymbol(symbol, nextList);
    },
    [symbol]
  );

  const handleAddDrawing = useCallback(
    (drawing: ChartDrawing) => {
      persistSymbolDrawings([...currentDrawings, drawing]);
    },
    [currentDrawings, persistSymbolDrawings]
  );

  const handleUpdateDrawing = useCallback(
    (updated: ChartDrawing) => {
      persistSymbolDrawings(currentDrawings.map((d) => (d.id === updated.id ? updated : d)));
    },
    [currentDrawings, persistSymbolDrawings]
  );

  const handleDeleteDrawing = useCallback(
    (id: string) => {
      persistSymbolDrawings(currentDrawings.filter((d) => d.id !== id));
      if (selectedDrawingId === id) setSelectedDrawingId(null);
    },
    [currentDrawings, persistSymbolDrawings, selectedDrawingId]
  );

  const handleClearAllDrawings = useCallback(() => {
    persistSymbolDrawings([]);
    setSelectedDrawingId(null);
  }, [persistSymbolDrawings]);

  const handleAddDrawingForSymbol = useCallback(
    (targetSymbol: string, drawing: ChartDrawing) => {
      setDrawingsBySymbol((prev) => {
        const nextList = [...(prev[targetSymbol] || []), drawing];
        saveDrawingsForSymbol(targetSymbol, nextList);
        return { ...prev, [targetSymbol]: nextList };
      });
    },
    []
  );

  const handleUpdateDrawingForSymbol = useCallback(
    (targetSymbol: string, updated: ChartDrawing) => {
      setDrawingsBySymbol((prev) => {
        const nextList = (prev[targetSymbol] || []).map((d) => (d.id === updated.id ? updated : d));
        saveDrawingsForSymbol(targetSymbol, nextList);
        return { ...prev, [targetSymbol]: nextList };
      });
    },
    []
  );

  const handleDeleteDrawingForSymbol = useCallback(
    (targetSymbol: string, id: string) => {
      setDrawingsBySymbol((prev) => {
        const nextList = (prev[targetSymbol] || []).filter((d) => d.id !== id);
        saveDrawingsForSymbol(targetSymbol, nextList);
        return { ...prev, [targetSymbol]: nextList };
      });
      if (selectedDrawingId === id) setSelectedDrawingId(null);
    },
    [selectedDrawingId]
  );

  const handleRegisterSecondaryCapture = useCallback(
    (paneIndex: number, fn: (() => ChartVisualFrame | null) | null) => {
      secondaryCaptureRefs.current[paneIndex] = fn;
    },
    []
  );

  const handleSelectLayout = useCallback((nextLayout: MultiChartLayout) => {
    setPrefs((p) => ({ ...p, multiChartLayout: nextLayout }));
    if (nextLayout === '1') {
      setActivePaneIndex(0);
    }
    setLayoutMenuOpen(false);
  }, []);

  const handleUpdateSecondaryPane = useCallback((slotIndex: number, nextConfig: ChartPaneConfig) => {
    setPrefs((p) => {
      const current =
        Array.isArray(p.secondaryPanes) && p.secondaryPanes.length >= 3
          ? [...p.secondaryPanes]
          : DEFAULT_SECONDARY_PANES.map((pane) => ({ ...pane }));
      current[slotIndex] = nextConfig;
      return { ...p, secondaryPanes: current };
    });
  }, []);

  const handleMaximizeSecondaryPane = useCallback((slotIndex: number) => {
    setPrefs((p) => {
      const current =
        Array.isArray(p.secondaryPanes) && p.secondaryPanes.length >= 3
          ? [...p.secondaryPanes]
          : DEFAULT_SECONDARY_PANES.map((pane) => ({ ...pane }));
      const target = current[slotIndex];
      if (!target) return { ...p, multiChartLayout: '1' };
      const prevPrimary = { provider: p.provider, symbol: p.symbol, timeframe: p.timeframe };
      current[slotIndex] = { ...target, ...prevPrimary };
      return {
        ...p,
        provider: target.provider,
        symbol: target.symbol,
        timeframe: target.timeframe,
        multiChartLayout: '1',
        secondaryPanes: current,
      };
    });
    setActivePaneIndex(0);
    setSelectedDrawingId(null);
  }, []);

  const handleCloseSecondaryPane = useCallback((slotIndex: number) => {
    setPrefs((p) => {
      const currentLayout: MultiChartLayout = p.multiChartLayout || '1';
      const nextLayout: MultiChartLayout =
        currentLayout === '4'
          ? '3'
          : currentLayout === '3'
            ? '2h'
            : '1';
      const current =
        Array.isArray(p.secondaryPanes) && p.secondaryPanes.length >= 3
          ? [...p.secondaryPanes]
          : DEFAULT_SECONDARY_PANES.map((pane) => ({ ...pane }));
      const [removed] = current.splice(slotIndex, 1);
      if (removed) current.push(removed);
      return { ...p, multiChartLayout: nextLayout, secondaryPanes: current };
    });
    setActivePaneIndex(0);
  }, []);

  // Simulated Replay Orders (from transport buttons or Position drawing)
  const placeSimulatedReplayTrade = useCallback(
    (side: 'LONG' | 'SHORT', customEntry?: number, customSl?: number, customTp?: number) => {
      if (!activeCurrentBar) return;
      const entry = customEntry ?? activeCurrentBar.close;
      const tail = displayedCandles.slice(-14);
      const atr =
        tail.length > 0
          ? tail.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0) / tail.length
          : entry * 0.002;
      const dist = Math.max(atr * 1.4, entry * 0.0012);
      const sl = customSl ?? (side === 'LONG' ? entry - dist : entry + dist);
      const tp = customTp ?? (side === 'LONG' ? entry + dist * 2 : entry - dist * 2);

      const metrics = computePositionMetrics({
        side,
        entryPrice: entry,
        stopLossPrice: sl,
        takeProfitPrice: tp,
        config: {
          accountBalance: prefs.accountBalance,
          accountCurrency: prefs.accountCurrency,
          riskMode: 'percent',
          riskPercent: prefs.riskPercent,
        },
        instrument: activeInstrumentSpec,
      });

      const trade: SimulatedReplayTrade = {
        id: `sim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        symbol,
        side,
        entryTime: activeCurrentBar.time,
        entryPrice: Number(entry.toFixed(precision)),
        stopLoss: Number(sl.toFixed(precision)),
        takeProfit: Number(tp.toFixed(precision)),
        lots: metrics.lots,
        riskAmount: metrics.riskAmount,
        pipPosition: activeInstrumentSpec?.pipPosition ?? Math.max(0, precision - 1),
        lotSize: activeInstrumentSpec?.lotSize ?? 100000,
        quoteToAccountRate: metrics.quoteToAccountRate,
        status: 'OPEN',
      };
      setReplayTrades((prev) => [...prev, trade]);
    },
    [activeCurrentBar, displayedCandles, prefs.accountBalance, prefs.accountCurrency, prefs.riskPercent, activeInstrumentSpec, symbol, precision]
  );

  const handleSimulateFromDrawing = useCallback(
    (drawing: ChartDrawing) => {
      if ((drawing.tool !== 'long_position' && drawing.tool !== 'short_position') || drawing.points.length < 3) return;
      placeSimulatedReplayTrade(
        drawing.tool === 'long_position' ? 'LONG' : 'SHORT',
        drawing.points[0].price,
        drawing.points[1].price,
        drawing.points[2].price
      );
    },
    [placeSimulatedReplayTrade]
  );

  const handleCloseOpenReplayTrade = useCallback(
    (tradeId: string) => {
      if (!activeCurrentBar) return;
      setReplayTrades((prev) =>
        prev.map((t) => {
          if (t.id !== tradeId || t.status !== 'OPEN') return t;
          const res = computeTradePnl(t, activeCurrentBar.close);
          return {
            ...t,
            status: 'CLOSED_MANUAL',
            exitTime: activeCurrentBar.time,
            exitPrice: activeCurrentBar.close,
            pnl: res.pnl,
            rMultiple: res.rMultiple,
          };
        })
      );
    },
    [activeCurrentBar]
  );

  const replayStats = useMemo(
    () => computeBacktestStats(replayTrades, prefs.accountBalance, activePrice ?? undefined),
    [replayTrades, prefs.accountBalance, activePrice]
  );

  // GreyAlpha Custom Overlays & Telemetry (computed strictly on displayedCandles!)
  const customOverlays = useMemo(
    () => computeGreyAlphaCustomOverlays(displayedCandles, prefs.customIndicators, precision),
    [displayedCandles, prefs.customIndicators, precision]
  );

  // Structured Context for Gemini 4 Live & Text Chat (strictly isolated to replay cursor during Replay!)
  const chartContext = useMemo(
    () =>
      buildStructuredChartContext({
        symbol,
        timeframe,
        dataSource,
        candles: displayedCandles,
        livePrice: activePrice,
        precision,
        instrument: activeInstrumentSpec,
        indicators: prefs.indicators,
        customTelemetry: customOverlays.telemetry,
        drawings: currentDrawings,
        visibleRange,
        replayActive,
        replayCursorTimeSec: activeCurrentBar?.time ?? null,
      }),
    [
      symbol,
      timeframe,
      dataSource,
      displayedCandles,
      activePrice,
      precision,
      activeInstrumentSpec,
      prefs.indicators,
      customOverlays.telemetry,
      currentDrawings,
      visibleRange,
      replayActive,
      activeCurrentBar?.time,
    ]
  );

  const handleForceRefreshContext = useCallback(() => chartContext, [chartContext]);
  const handleCaptureChartFrame = useCallback(() => {
    if (isMultiChart && activePaneIndex > 0) {
      return (
        secondaryCaptureRefs.current[activePaneIndex]?.() ??
        chartCanvasRef.current?.captureChartFrame() ??
        null
      );
    }
    return chartCanvasRef.current?.captureChartFrame() ?? null;
  }, [isMultiChart, activePaneIndex]);
  const visualLayoutKey = useMemo(
    () =>
      [
        chartContext.fingerprint,
        visibleRange ? `${visibleRange.fromTime}:${visibleRange.toTime}:${visibleRange.barsInView}` : 'no-range',
        prefs.appearance.backgroundColor,
        prefs.appearance.upColor,
        prefs.appearance.downColor,
        prefs.appearance.gridVisible ? 'g1' : 'g0',
        prefs.indicators.map((i) => `${i.id}:${i.visible ? 1 : 0}:${JSON.stringify(i.params)}`).join(','),
        JSON.stringify(prefs.customIndicators),
      ].join('|'),
    [chartContext.fingerprint, visibleRange, prefs.appearance, prefs.indicators, prefs.customIndicators]
  );

  const groupedInstruments = useMemo(
    () => groupChartInstrumentsByCategory(baseCatalog, assetQuery),
    [baseCatalog, assetQuery]
  );

  // Price movement metrics
  const firstSessionClose =
    displayedCandles.length > 1 ? displayedCandles[Math.max(0, displayedCandles.length - 96)].open : null;
  const priceDelta = activePrice !== null && firstSessionClose !== null ? activePrice - firstSessionClose : null;
  const priceDeltaPct =
    priceDelta !== null && firstSessionClose && firstSessionClose !== 0
      ? (priceDelta / firstSessionClose) * 100
      : null;

  const toggleCustomIndicator = (id: GreyAlphaCustomIndicatorId, enabled: boolean) => {
    setPrefs((prev) => ({
      ...prev,
      customIndicators: { ...prev.customIndicators, [id]: enabled },
    }));
  };

  const isTimeframeSupported = (tfId: ChartTimeframeId) => {
    if (provider === 'biquote') {
      const spec = getTimeframeSpec(tfId);
      return Boolean(spec.biquoteInterval);
    }
    return true;
  };

  return (
    <div
      ref={rootRef}
      className={`h-[100dvh] w-screen overflow-hidden flex flex-col overscroll-none touch-manipulation ${isLight ? 'bg-slate-100 text-slate-900' : 'bg-[#080b11] text-slate-100'} select-none`}
    >
      {/* Top Terminal Header (desktop only — mobile uses floating reference header + bottom bar) */}
      {!isMobileViewport && (
      <header className={`h-14 shrink-0 ${isLight ? 'bg-white border-b border-slate-200 shadow-xs' : 'bg-[#0b101b] border-b border-slate-800/80'} px-3 flex items-center justify-between gap-2.5 z-40`}>
        {/* Left: Brand Back + Provider Toggle + Categorized Asset Selector + Live Quote */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg ${isLight ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700 hover:text-slate-900' : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300 hover:text-white'} border text-xs font-semibold cursor-pointer shrink-0 transition-colors whitespace-nowrap`}
            title="Return to GreyAlpha Hub"
          >
            <ArrowLeft size={14} />
            <span className="hidden xl:inline font-black tracking-tight uppercase italic">
              Grey<span className="text-blue-500">Alpha</span>
            </span>
          </button>

          {/* Compact Market Data Provider Toggle: OANDA (blue) & BiQuote (green) */}
          <div
            className={`inline-flex items-center gap-0.5 ${isLight ? 'bg-slate-100 border-slate-300' : 'bg-[#080b11] border-slate-800'} p-0.5 rounded-md border shrink-0`}
            title={`Market Data Feed: OANDA${oandaEnvLabel ? ` (${oandaEnvLabel.toUpperCase()})` : ''} or BiQuote`}
          >
            <button
              type="button"
              disabled={replayActive}
              title={`Switch to OANDA v20 feed${oandaEnvLabel ? ` (${oandaEnvLabel.toUpperCase()})` : ''} (up to 5 years history)`}
              onClick={() => setPrefs((p) => ({ ...p, provider: 'oanda' }))}
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold leading-tight tracking-tight transition-colors whitespace-nowrap ${
                provider === 'oanda'
                  ? 'bg-blue-600 text-white cursor-pointer shadow-xs'
                  : isLight
                    ? 'text-slate-600 hover:text-blue-600 cursor-pointer'
                    : 'text-slate-400 hover:text-blue-400 cursor-pointer'
              } ${replayActive ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              OANDA
            </button>
            <button
              type="button"
              disabled={replayActive}
              title="Switch to BiQuote REST & SignalR live feed"
              onClick={() =>
                setPrefs((p) => {
                  const spec = getTimeframeSpec(p.timeframe);
                  return {
                    ...p,
                    provider: 'biquote',
                    timeframe: spec.biquoteInterval ? p.timeframe : '15m',
                  };
                })
              }
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold leading-tight tracking-tight transition-colors whitespace-nowrap ${
                provider === 'biquote'
                  ? 'bg-emerald-600 text-white cursor-pointer shadow-xs'
                  : isLight
                    ? 'text-slate-600 hover:text-emerald-600 cursor-pointer'
                    : 'text-slate-400 hover:text-emerald-400 cursor-pointer'
              } ${replayActive ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              BiQuote
            </button>
          </div>

          {/* Categorized Instrument Selector */}
          <div className="relative shrink-0" ref={assetPopoverRef}>
            <button
              type="button"
              disabled={replayActive}
              onClick={() => {
                setAssetMenuOpen((o) => !o);
                setAssetQuery('');
              }}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg ${isLight ? 'bg-slate-50 hover:bg-slate-100 border-slate-300 text-slate-900' : 'bg-[#0e1526] hover:bg-[#131d33] border-slate-700/80 text-white'} disabled:opacity-60 border text-sm font-bold cursor-pointer transition-colors whitespace-nowrap`}
            >
              <span>{symbol}</span>
              <ChevronDown size={14} className={isLight ? 'text-slate-500' : 'text-slate-400'} />
            </button>

            {assetMenuOpen && (
              <div className={`absolute left-0 top-11 w-[420px] max-h-[500px] flex flex-col rounded-xl ${isLight ? 'bg-white border-slate-300 text-slate-900 shadow-2xl' : 'bg-[#0d1320] border-slate-700/90 text-white shadow-2xl'} border overflow-hidden z-50`}>
                <div className={`p-2.5 border-b ${isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#090e18] border-slate-800'} flex items-center gap-2`}>
                  <Search size={14} className={isLight ? 'text-slate-500 shrink-0' : 'text-slate-400 shrink-0'} />
                  <input
                    type="text"
                    autoFocus
                    value={assetQuery}
                    onChange={(e) => setAssetQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && groupedInstruments.length > 0 && groupedInstruments[0].items.length > 0) {
                        setPrefs((p) => ({ ...p, symbol: groupedInstruments[0].items[0].symbol }));
                        setAssetMenuOpen(false);
                      } else if (e.key === 'Escape') {
                        setAssetMenuOpen(false);
                      }
                    }}
                    placeholder="Search EURUSD, XAUUSD, US30, BTCUSD, USOIL..."
                    className={`w-full !px-2 !py-1 !text-xs !rounded-lg ${isLight ? '!bg-white !text-slate-900 !border-slate-300 placeholder:!text-slate-400' : '!bg-slate-900 !text-white !border-slate-700 placeholder:!text-slate-500'}`}
                  />
                  <span className={`text-[10px] font-mono ${isLight ? 'text-slate-500' : 'text-slate-400'} whitespace-nowrap`}>
                    {catalogLoading
                      ? 'Sync...'
                      : provider === 'oanda' && oandaConnected
                        ? `${baseCatalog.length} OANDA`
                        : provider === 'oanda'
                          ? 'OANDA'
                          : 'BiQuote'}
                  </span>
                </div>

                <div className={`overflow-y-auto divide-y ${isLight ? 'divide-slate-200' : 'divide-slate-800/60'}`}>
                  {groupedInstruments.length === 0 ? (
                    <div className={`p-5 text-center text-xs ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
                      No matching conventional instruments available on {provider === 'oanda' ? 'OANDA' : 'BiQuote'}.
                    </div>
                  ) : (
                    groupedInstruments.map((group) => (
                      <div key={group.category}>
                        <div className={`sticky top-0 ${isLight ? 'bg-slate-100/95 text-blue-700 border-slate-200' : 'bg-[#090e18]/95 text-blue-400 border-slate-800/70'} backdrop-blur-xs px-3 py-1.5 text-[10px] font-mono font-bold uppercase tracking-wider border-b`}>
                          {group.category} ({group.items.length})
                        </div>
                        <div className={`divide-y ${isLight ? 'divide-slate-100' : 'divide-slate-800/40'}`}>
                          {group.items.map((item) => (
                            <button
                              key={item.symbol}
                              type="button"
                              disabled={!item.available}
                              onClick={() => {
                                setPrefs((p) => ({ ...p, symbol: item.symbol }));
                                setAssetMenuOpen(false);
                              }}
                              className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 ${isLight ? 'hover:bg-slate-100 text-slate-900' : 'hover:bg-slate-800/70 text-white'} transition-colors cursor-pointer ${
                                item.symbol === symbol ? (isLight ? 'bg-blue-50' : 'bg-blue-600/15') : ''
                              }`}
                            >
                              <div className="min-w-0">
                                <div className={`text-xs font-bold ${isLight ? 'text-slate-900' : 'text-white'} truncate flex items-center gap-2`}>
                                  <span>{item.symbol}</span>
                                  {item.displayName !== item.symbol && (
                                    <span className={`text-[10px] font-normal ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>{item.displayName}</span>
                                  )}
                                </div>
                                <div className={`text-[11px] ${isLight ? 'text-slate-500' : 'text-slate-400'} truncate`}>{item.description}</div>
                              </div>
                              <div className="text-right font-mono tabular-nums shrink-0">
                                {item.bid !== undefined && item.ask !== undefined ? (
                                  <div className={`text-[11px] ${isLight ? 'text-slate-800' : 'text-slate-200'}`}>
                                    {item.bid.toFixed(item.digits)} / {item.ask.toFixed(item.digits)}
                                  </div>
                                ) : (
                                  <div className={`text-[10px] ${isLight ? 'text-slate-400' : 'text-slate-500'}`}>{item.digits}d spec</div>
                                )}
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Current Price, Movement & Connection */}
          <div className={`flex items-center gap-2 pl-2 border-l ${isLight ? 'border-slate-300' : 'border-slate-800/80'} min-w-0`}>
            <div className={`font-mono tabular-nums text-sm font-bold ${isLight ? 'text-slate-900' : 'text-white'} whitespace-nowrap`}>
              {activePrice !== null ? activePrice.toFixed(precision) : '---'}
            </div>
            {priceDelta !== null && priceDeltaPct !== null && (
              <div
                className={`font-mono tabular-nums text-xs font-semibold whitespace-nowrap ${
                  priceDelta >= 0 ? (isLight ? 'text-emerald-600' : 'text-emerald-400') : (isLight ? 'text-rose-600' : 'text-rose-400')
                }`}
              >
                {priceDelta >= 0 ? '+' : ''}
                {priceDelta.toFixed(precision)} ({priceDeltaPct >= 0 ? '+' : ''}
                {priceDeltaPct.toFixed(2)}%)
              </div>
            )}
            <span
              className={`hidden 2xl:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono border whitespace-nowrap ${
                replayActive
                  ? isLight ? 'bg-amber-100 border-amber-300 text-amber-800' : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : feedStatus === 'LIVE' || feedStatus === 'CONNECTED_REST'
                    ? isLight ? 'bg-emerald-100 border-emerald-300 text-emerald-800' : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : feedStatus === 'LOADING' || feedStatus === 'RECONNECTING'
                      ? isLight ? 'bg-amber-100 border-amber-300 text-amber-800' : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                      : isLight ? 'bg-rose-100 border-rose-300 text-rose-800' : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              }`}
            >
              {replayActive ? (
                <History size={10} />
              ) : feedStatus === 'UNAVAILABLE' || feedStatus === 'STALE' || feedStatus === 'AUTH_REQUIRED' ? (
                <WifiOff size={10} />
              ) : (
                <Wifi size={10} />
              )}
              <span>
                {replayActive
                  ? 'REPLAY'
                  : feedStatus === 'CONNECTED_REST'
                    ? 'REST SYNC'
                    : `${isCryptoBinanceActive ? 'BINANCE' : provider.toUpperCase()} ${feedStatus}`}
              </span>
            </span>
          </div>
        </div>

        {/* Center: Timeframes */}
        <div className={`flex items-center gap-0.5 ${isLight ? 'bg-slate-100 border-slate-300' : 'bg-[#080b11] border-slate-800/80'} p-1 rounded-lg border shrink-0`}>
          {CHART_TIMEFRAMES.map((tf) => {
            const supported = isTimeframeSupported(tf.id);
            const active = timeframe === tf.id;
            return (
              <button
                key={tf.id}
                type="button"
                disabled={!supported || replayActive}
                title={
                  replayActive
                    ? 'Exit Bar Replay to change timeframe'
                    : supported
                      ? `Switch timeframe to ${tf.label}`
                      : `${tf.label} requires OANDA feed`
                }
                onClick={() => setPrefs((p) => ({ ...p, timeframe: tf.id }))}
                className={`px-2 py-1 rounded text-xs font-mono font-semibold transition-colors whitespace-nowrap ${
                  !supported || replayActive
                    ? isLight ? 'text-slate-400 cursor-not-allowed' : 'text-slate-700 cursor-not-allowed'
                    : active
                      ? 'bg-blue-600 text-white cursor-pointer shadow-xs'
                      : isLight
                        ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/80 cursor-pointer'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800/70 cursor-pointer'
                }`}
              >
                {tf.label}
              </button>
            );
          })}
        </div>

        {/* Right: Settings & Tools drawer toggle, Theme, Info, Fullscreen, AI Toggle */}
        <div className="flex items-center gap-1.5 shrink-0">
          {(() => {
            const hasActiveToolState =
              replayActive ||
              isMultiChart ||
              resolveChartType(prefs.appearance.chartType) !== 'candles';
            return (
              <button
                type="button"
                onClick={toggleToolsDrawer}
                aria-expanded={toolsDrawerOpen}
                aria-controls="desktop-settings-tools-drawer"
                title={toolsDrawerOpen ? 'Collapse Settings & Tools drawer' : 'Expand Settings & Tools drawer'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                  toolsDrawerOpen || hasActiveToolState
                    ? 'bg-blue-600/15 border-blue-500/50 text-blue-600 dark:text-blue-400'
                    : isLight
                      ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700'
                      : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-200'
                }`}
              >
                <SlidersHorizontal size={14} className="shrink-0" />
                <span>Settings &amp; Tools</span>
                {hasActiveToolState && !toolsDrawerOpen && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      replayActive ? 'bg-amber-400' : 'bg-blue-500'
                    }`}
                  />
                )}
                {toolsDrawerOpen ? (
                  <ChevronUp size={13} className="opacity-75 shrink-0" />
                ) : (
                  <ChevronDown size={13} className="opacity-75 shrink-0" />
                )}
              </button>
            );
          })()}

          {/* Theme Selector Toggle Button */}
          <ThemeToggleButton />

          <a
            href="https://www.tradingview.com/"
            target="_blank"
            rel="noopener noreferrer"
            className={`p-2 rounded-lg ${isLight ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-500 hover:text-slate-800' : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-400 hover:text-slate-200'} border cursor-pointer transition-colors`}
            title="Charting library: TradingView Lightweight Charts™ (Apache License 2.0)"
            aria-label="Chart engine attribution: TradingView Lightweight Charts"
          >
            <Info size={14} />
          </a>

          <button
            type="button"
            onClick={toggleFullscreen}
            className={`p-2 rounded-lg ${isLight ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700 hover:text-slate-900' : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-300 hover:text-white'} border cursor-pointer transition-colors`}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Terminal'}
            aria-label="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          {prefs.aiPanelCollapsed ? (
            <button
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, aiPanelCollapsed: false }))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap shadow-xs"
            >
              <PanelRightOpen size={14} />
              <span>Gemini 4 Live</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, aiPanelCollapsed: true }))}
              className={`p-2 rounded-lg ${isLight ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700 hover:text-slate-900' : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-300 hover:text-white'} border cursor-pointer transition-colors`}
              title="Hide AI Panel"
              aria-label="Hide AI Panel"
            >
              <PanelRightClose size={14} />
            </button>
          )}
        </div>
      </header>
      )}

      {/* Desktop Expandable / Collapsible Settings & Tools Drawer */}
      {!isMobileViewport && toolsDrawerOpen && (
        <div
          id="desktop-settings-tools-drawer"
          role="region"
          aria-label="Settings and Tools Drawer"
          className={`shrink-0 border-b px-3 py-2 flex items-center justify-between gap-3 z-30 transition-colors ${
            isLight
              ? 'bg-slate-50 border-slate-200 text-slate-800'
              : 'bg-[#0a0f1a] border-slate-800/80 text-slate-200'
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`text-[10px] font-bold uppercase tracking-wider pr-2 border-r whitespace-nowrap ${
                isLight ? 'text-slate-500 border-slate-300' : 'text-slate-400 border-slate-700'
              }`}
            >
              Settings &amp; Tools
            </span>

            {/* Bar Replay */}
            <button
              type="button"
              onClick={replayActive ? exitReplayMode : enterReplayMode}
              disabled={!replayActive && candles.length < 10}
              title="Historical Bar Replay & Backtesting"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                replayActive
                  ? isLight ? 'bg-amber-100 border-amber-300 text-amber-800 hover:bg-amber-200' : 'bg-amber-500/20 border-amber-500/50 text-amber-300 hover:bg-amber-500/30'
                  : isLight
                    ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700 disabled:opacity-40'
                    : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-200 disabled:opacity-40'
              }`}
            >
              <History size={14} className={replayActive ? (isLight ? 'text-amber-700' : 'text-amber-300') : 'text-blue-500'} />
              <span>{replayActive ? 'Replay On' : 'Bar Replay'}</span>
            </button>

            {/* Candles / Chart Type Dropdown */}
            <div className="relative shrink-0" ref={chartTypePopoverRef}>
              <button
                type="button"
                onClick={() => setChartTypeMenuOpen((o) => !o)}
                title="Change chart type"
                aria-label="Chart type"
                aria-expanded={chartTypeMenuOpen}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                  resolveChartType(prefs.appearance.chartType) !== 'candles'
                    ? 'bg-blue-600/15 border-blue-500/50 text-blue-600 dark:text-blue-400'
                    : isLight
                      ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
                      : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-200'
                }`}
              >
                <CandlestickChart size={14} className="text-blue-500 shrink-0" />
                <span>{getChartTypeMeta(resolveChartType(prefs.appearance.chartType)).shortLabel}</span>
                <ChevronDown size={12} className="opacity-70 shrink-0" />
              </button>

              {chartTypeMenuOpen && (
                <div
                  className={`absolute left-0 top-10 w-64 rounded-xl border p-1.5 z-50 shadow-2xl ${
                    isLight
                      ? 'bg-white border-slate-300 text-slate-900'
                      : 'bg-[#0d1320] border-slate-700/90 text-slate-100'
                  }`}
                >
                  <div className={`px-2 py-1 text-[11px] font-medium ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
                    Chart type
                  </div>
                  {CHART_TYPE_OPTIONS.map((opt) => {
                    const active = resolveChartType(prefs.appearance.chartType) === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setPrefs((p) => ({
                            ...p,
                            appearance: { ...p.appearance, chartType: opt.id },
                          }));
                          setChartTypeMenuOpen(false);
                        }}
                        className={`w-full px-2.5 py-2 rounded-lg flex items-start justify-between gap-2 text-left cursor-pointer transition-colors ${
                          active
                            ? isLight
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-blue-600/20 text-blue-300'
                            : isLight
                              ? 'hover:bg-slate-100 text-slate-700'
                              : 'hover:bg-slate-800/80 text-slate-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                          <div className={`text-[10px] leading-snug mt-0.5 ${active ? 'opacity-80' : isLight ? 'text-slate-500' : 'text-slate-400'}`}>
                            {opt.description}
                          </div>
                        </div>
                        {active && <Check size={14} className="shrink-0 mt-0.5" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Indicators */}
            <button
              type="button"
              onClick={() => setShowIndicatorModal(true)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                isLight
                  ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
                  : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-200'
              }`}
            >
              <Activity size={14} className="text-blue-500" />
              <span>Indicators</span>
            </button>

            {/* Multi-Chart Layout */}
            <div className="relative shrink-0" ref={layoutPopoverRef}>
              <button
                type="button"
                onClick={() => setLayoutMenuOpen((o) => !o)}
                title="Multi-chart layout (up to 4 charts)"
                aria-label="Multi-chart layout"
                aria-expanded={layoutMenuOpen}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                  isMultiChart
                    ? 'bg-blue-600/15 border-blue-500/50 text-blue-600 dark:text-blue-400'
                    : isLight
                      ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
                      : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-200'
                }`}
              >
                <LayoutGrid size={14} className={isMultiChart ? 'text-blue-500' : (isLight ? 'text-slate-600' : 'text-slate-400')} />
                <span>Layout</span>
                <span className="font-mono tabular-nums opacity-80">{getMultiChartPaneCount(layout)}</span>
                <ChevronDown size={12} className="opacity-70 shrink-0" />
              </button>

              {layoutMenuOpen && (
                <div
                  className={`absolute left-0 top-10 w-56 rounded-xl border p-1.5 z-50 shadow-2xl ${
                    isLight
                      ? 'bg-white border-slate-300 text-slate-900'
                      : 'bg-[#0d1320] border-slate-700/90 text-slate-100'
                  }`}
                >
                  <div className={`px-2 py-1 text-[11px] font-medium ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
                    Chart layout
                  </div>
                  {(
                    [
                      { id: '1' as MultiChartLayout, label: 'Single chart', count: '1' },
                      { id: '2h' as MultiChartLayout, label: '2 side by side', count: '2' },
                      { id: '2v' as MultiChartLayout, label: '2 stacked', count: '2' },
                      { id: '3' as MultiChartLayout, label: '3 charts', count: '3' },
                      { id: '4' as MultiChartLayout, label: '4 charts (2×2)', count: '4' },
                    ]
                  ).map((opt) => {
                    const selected = layout === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSelectLayout(opt.id)}
                        className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-xs font-medium cursor-pointer transition-colors ${
                          selected
                            ? isLight
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-blue-600/20 text-blue-300'
                            : isLight
                              ? 'hover:bg-slate-100 text-slate-700'
                              : 'hover:bg-slate-800/80 text-slate-200'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 whitespace-nowrap">
                          <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true" className="shrink-0">
                            {opt.id === '1' && (
                              <rect x="1" y="1" width="18" height="12" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                            )}
                            {opt.id === '2h' && (
                              <>
                                <rect x="1" y="1" width="8" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="11" y="1" width="8" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                              </>
                            )}
                            {opt.id === '2v' && (
                              <>
                                <rect x="1" y="1" width="18" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="1" y="8" width="18" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                              </>
                            )}
                            {opt.id === '3' && (
                              <>
                                <rect x="1" y="1" width="8" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="11" y="1" width="8" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="11" y="8" width="8" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                              </>
                            )}
                            {opt.id === '4' && (
                              <>
                                <rect x="1" y="1" width="8" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="11" y="1" width="8" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="1" y="8" width="8" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                                <rect x="11" y="8" width="8" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                              </>
                            )}
                          </svg>
                          <span>{opt.label}</span>
                        </span>
                        <span className={`font-mono tabular-nums text-[11px] ${selected ? '' : 'text-slate-400'}`}>
                          {opt.count}
                        </span>
                      </button>
                    );
                  })}
                  <div className={`mt-1 pt-1.5 border-t ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                    <button
                      type="button"
                      onClick={handleToggleSyncCrosshair}
                      className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-xs font-medium cursor-pointer transition-colors ${
                        syncCrosshair
                          ? isLight
                            ? 'bg-blue-50 text-blue-700'
                            : 'bg-blue-600/20 text-blue-300'
                          : isLight
                            ? 'hover:bg-slate-100 text-slate-700'
                            : 'hover:bg-slate-800/80 text-slate-200'
                      }`}
                    >
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        <Crosshair size={13} className={syncCrosshair ? 'text-blue-500' : 'text-slate-400'} />
                        <span>Sync crosshair</span>
                      </span>
                      <span
                        className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                          syncCrosshair
                            ? 'bg-blue-600 text-white'
                            : isLight
                              ? 'bg-slate-200 text-slate-600'
                              : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {syncCrosshair ? 'ON' : 'OFF'}
                      </span>
                    </button>
                    <div className={`px-2 pt-1.5 pb-0.5 text-[10px] leading-snug ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
                      Theme, indicators, and per-symbol drawings sync across panes.
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Chart Settings */}
            <button
              type="button"
              onClick={() => setShowSettingsModal(true)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                isLight
                  ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700 hover:text-slate-900'
                  : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-200 hover:text-white'
              }`}
              title="Chart Settings"
            >
              <Sliders size={14} className="text-blue-500" />
              <span>Chart Settings</span>
            </button>

            {provider === 'oanda' && hasMoreHistory && !replayActive && (
              <button
                type="button"
                onClick={handleLoadOlderHistory}
                disabled={loadingOlderHistory}
                title={isCryptoBinanceActive ? 'Load earlier historical candles (Binance Public API)' : 'Load earlier historical candles (up to 5+ years OANDA history)'}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono cursor-pointer whitespace-nowrap ${
                  isLight
                    ? 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
                    : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-300'
                }`}
              >
                <Database size={12} className={loadingOlderHistory ? 'animate-pulse text-blue-500' : (isLight ? 'text-slate-500' : 'text-slate-400')} />
                <span>{loadingOlderHistory ? 'Loading...' : '+History'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={toggleToolsDrawer}
            title="Collapse Settings & Tools drawer"
            aria-label="Collapse Settings and Tools drawer"
            className={`p-1.5 rounded-lg border cursor-pointer transition-colors shrink-0 ${
              isLight
                ? 'bg-white hover:bg-slate-200 border-slate-300 text-slate-600'
                : 'bg-[#0e1526] hover:bg-slate-800 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <ChevronUp size={14} />
          </button>
        </div>
      )}

      {/* Main Workspace Flex Row */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {!isMobileViewport && (
          <DrawingToolbar
            activeTool={activeTool}
            onSelectTool={setActiveTool}
            selectedDrawing={selectedDrawing}
            onDeleteSelected={() => selectedDrawingId && handleDeleteDrawing(selectedDrawingId)}
            onClearAllDrawings={handleClearAllDrawings}
            drawingCount={currentDrawings.length}
          />
        )}

        {/* Center Chart Viewport + Replay Dock */}
        <div className={`flex-1 min-w-0 h-full flex flex-col ${isLight ? 'bg-slate-50' : 'bg-[#080b11]'}`}>
          <main
            className={`flex-1 min-h-0 relative ${
              layout === '2h'
                ? `grid grid-cols-2 grid-rows-1 gap-px ${isLight ? 'bg-slate-300' : 'bg-slate-800'}`
                : layout === '2v'
                  ? `grid grid-cols-1 grid-rows-2 gap-px ${isLight ? 'bg-slate-300' : 'bg-slate-800'}`
                  : layout === '3'
                    ? `grid grid-cols-2 grid-rows-2 gap-px ${isLight ? 'bg-slate-300' : 'bg-slate-800'}`
                    : layout === '4'
                      ? `grid grid-cols-2 grid-rows-2 gap-px ${isLight ? 'bg-slate-300' : 'bg-slate-800'}`
                      : ''
            }`}
          >
            {/* Primary Chart Pane (kept mounted across layout switches to preserve live feed & replay) */}
            <div
              onMouseDown={() => setActivePaneIndex(0)}
              className={
                isMultiChart
                  ? `relative flex flex-col min-w-0 min-h-0 h-full overflow-hidden border transition-colors ${
                      layout === '3' ? 'row-span-2' : ''
                    } ${
                      activePaneIndex === 0
                        ? isLight
                          ? 'border-blue-500/80 ring-1 ring-inset ring-blue-500/30'
                          : 'border-blue-500/75 ring-1 ring-inset ring-blue-500/25'
                        : isLight
                          ? 'border-slate-300'
                          : 'border-slate-800/90'
                    } ${isLight ? 'bg-white' : 'bg-[#080b11]'}`
                  : 'relative w-full h-full'
              }
            >
              {isMultiChart && (
                <div
                  className={`h-8 shrink-0 px-1.5 sm:px-2 flex items-center justify-between gap-1 sm:gap-2 border-b ${
                    isLight
                      ? 'bg-slate-50 border-slate-200 text-slate-900'
                      : 'bg-[#0b101b] border-slate-800/80 text-slate-100'
                  }`}
                >
                  <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 text-[11px] sm:text-xs">
                    <span
                      className={`hidden sm:inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none whitespace-nowrap shrink-0 ${
                        provider === 'oanda'
                          ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400'
                          : 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {provider === 'oanda' ? (isCryptoBinanceActive ? 'Binance' : 'OANDA') : 'BiQuote'}
                    </span>
                    <span className="font-bold whitespace-nowrap">{symbol}</span>
                    <span className="font-mono text-[11px] text-slate-400">{timeframe}</span>
                    <span className={`hidden sm:inline font-mono tabular-nums text-[11px] font-semibold ${isLight ? 'text-slate-800' : 'text-slate-200'}`}>
                      {activePrice !== null ? activePrice.toFixed(precision) : '---'}
                    </span>
                    {priceDeltaPct !== null && (
                      <span
                        className={`hidden sm:inline font-mono tabular-nums text-[11px] ${
                          priceDelta !== null && priceDelta >= 0
                            ? isLight ? 'text-emerald-600' : 'text-emerald-400'
                            : isLight ? 'text-rose-600' : 'text-rose-400'
                        }`}
                      >
                        {priceDeltaPct >= 0 ? '+' : ''}
                        {priceDeltaPct.toFixed(2)}%
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`hidden xl:inline text-[10px] font-medium ${activePaneIndex === 0 ? (isLight ? 'text-blue-600' : 'text-blue-400') : 'text-slate-400'}`}>
                      {activePaneIndex === 0 ? 'Primary · Active' : 'Primary'}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectLayout('1');
                      }}
                      title="Expand primary chart to single view"
                      aria-label="Expand primary chart to single view"
                      className={`p-1 rounded cursor-pointer transition-colors ${
                        isLight ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-200' : 'text-slate-400 hover:text-white hover:bg-slate-800'
                      }`}
                    >
                      <Maximize2 size={12} />
                    </button>
                  </div>
                </div>
              )}

              <div className="relative flex-1 min-h-0 w-full h-full">
                {selectedDrawing && (!isMultiChart || activePaneIndex === 0) && (
                  <SelectedDrawingBar
                    drawing={selectedDrawing}
                    precision={precision}
                    instrument={activeInstrumentSpec}
                    replayActive={replayActive}
                    onSimulatePosition={handleSimulateFromDrawing}
                    onUpdate={handleUpdateDrawing}
                    onDelete={() => handleDeleteDrawing(selectedDrawing.id)}
                  />
                )}

                {feedStatus === 'LOADING' && displayedCandles.length === 0 && (
                  <div className={`absolute inset-0 z-30 flex flex-col items-center justify-center ${isLight ? 'bg-white/85 text-slate-700' : 'bg-[#080b11]/85 text-slate-300'} backdrop-blur-xs gap-3`}>
                    <RefreshCw size={24} className="text-blue-500 animate-spin" />
                    <p className={`text-xs font-mono ${isLight ? 'text-slate-700' : 'text-slate-300'}`}>
                      Loading {symbol} ({timeframe}) from {isCryptoBinanceActive ? 'Binance Public API' : provider === 'oanda' ? 'OANDA v20 API' : 'BiQuote'}...
                    </p>
                  </div>
                )}

                {historyError && displayedCandles.length === 0 && (
                  <div className={`absolute inset-0 z-30 flex items-center justify-center ${isLight ? 'bg-slate-100/90' : 'bg-[#080b11]/95'} p-6`}>
                    <div className={`max-w-md w-full rounded-2xl ${isLight ? 'bg-white border-slate-200 shadow-xl' : 'bg-[#0e1526] border-slate-800 shadow-2xl'} border p-6 text-center space-y-4`}>
                      <AlertTriangle size={28} className="text-amber-500 mx-auto" />
                      <div>
                        <h3 className={`text-sm font-bold ${isLight ? 'text-slate-900' : 'text-white'} mb-1`}>
                          {needsOandaAuth && !isCryptoBinanceActive ? 'OANDA Server Token Required' : 'Market Feed Unavailable'}
                        </h3>
                        <p className={`text-xs ${isLight ? 'text-slate-600' : 'text-slate-400'} leading-relaxed`}>{historyError}</p>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => setReloadNonce((n) => n + 1)}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer shadow-xs"
                        >
                          <RefreshCw size={13} />
                          <span>Retry {isCryptoBinanceActive ? 'Binance' : provider === 'oanda' ? 'OANDA' : 'BiQuote'}</span>
                        </button>
                        {provider === 'oanda' && (
                          <button
                            type="button"
                            onClick={() =>
                              setPrefs((p) => {
                                const spec = getTimeframeSpec(p.timeframe);
                                return {
                                  ...p,
                                  provider: 'biquote',
                                  timeframe: spec.biquoteInterval ? p.timeframe : '15m',
                                };
                              })
                            }
                            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg ${isLight ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'} border text-xs font-semibold cursor-pointer`}
                          >
                            <span>Switch to BiQuote Feed</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                <ChartCanvas
                  ref={chartCanvasRef}
                  compact={isMultiChart}
                  symbol={symbol}
                  timeframe={timeframe}
                  granularitySec={tfSpec.granularitySec}
                  precision={precision}
                  instrument={activeInstrumentSpec}
                  candles={displayedCandles}
                  seriesRevision={seriesRevision}
                  bid={liveBid}
                  ask={liveAsk}
                  defaultAccountBalance={prefs.accountBalance}
                  defaultAccountCurrency={prefs.accountCurrency}
                  defaultRiskPercent={prefs.riskPercent}
                  replayActive={replayActive}
                  replayPickMode={replayPickMode}
                  onReplaySelectBar={handleSelectReplayStartBar}
                  appearance={prefs.appearance}
                  indicators={prefs.indicators}
                  customOverlays={customOverlays}
                  drawings={currentDrawings}
                  activeTool={!isMultiChart || activePaneIndex === 0 ? activeTool : 'cursor'}
                  selectedDrawingId={!isMultiChart || activePaneIndex === 0 ? selectedDrawingId : null}
                  onSelectDrawing={(id) => {
                    setActivePaneIndex(0);
                    setSelectedDrawingId(id);
                  }}
                  onAddDrawing={handleAddDrawing}
                  onUpdateDrawing={handleUpdateDrawing}
                  onDeleteDrawing={handleDeleteDrawing}
                  onToolComplete={() => setActiveTool('cursor')}
                  onVisibleRangeChange={setVisibleRange}
                  hideTopHud={isMobileViewport && !isMultiChart}
                  syncedCrosshairTime={
                    syncCrosshair && isMultiChart && crosshairSync.sourcePane !== 0
                      ? crosshairSync.time
                      : null
                  }
                  onCrosshairTimeChange={handlePrimaryCrosshairChange}
                />
              </div>
            </div>

            {/* Independent Secondary Chart Panes (up to 3 additional panes for 4-chart grid) */}
            {visibleSecondaryCount > 0 &&
              secondaryPanes.slice(0, visibleSecondaryCount).map((paneCfg, slotIdx) => {
                const paneIndex = slotIdx + 1;
                const paneSymbol = normalizeChartSymbolInput(paneCfg.symbol);
                return (
                  <SecondaryChartPane
                    key={paneCfg.id}
                    paneIndex={paneIndex}
                    config={paneCfg}
                    isActive={activePaneIndex === paneIndex}
                    isLight={isLight}
                    oandaCatalog={oandaCatalog}
                    binanceCryptoCatalog={binanceCryptoCatalog}
                    appearance={prefs.appearance}
                    indicators={prefs.indicators}
                    customIndicators={prefs.customIndicators}
                    accountBalance={prefs.accountBalance}
                    accountCurrency={prefs.accountCurrency}
                    riskPercent={prefs.riskPercent}
                    drawings={drawingsBySymbol[paneSymbol] || []}
                    activeTool={activeTool}
                    selectedDrawingId={selectedDrawingId}
                    onFocus={() => setActivePaneIndex(paneIndex)}
                    onUpdateConfig={(nextCfg) => handleUpdateSecondaryPane(slotIdx, nextCfg)}
                    onMaximize={() => handleMaximizeSecondaryPane(slotIdx)}
                    onClose={() => handleCloseSecondaryPane(slotIdx)}
                    onSelectDrawing={setSelectedDrawingId}
                    onAddDrawing={handleAddDrawingForSymbol}
                    onUpdateDrawing={handleUpdateDrawingForSymbol}
                    onDeleteDrawing={handleDeleteDrawingForSymbol}
                    onToolComplete={() => setActiveTool('cursor')}
                    onRegisterCapture={handleRegisterSecondaryCapture}
                    syncedCrosshairTime={
                      syncCrosshair && isMultiChart && crosshairSync.sourcePane !== paneIndex
                        ? crosshairSync.time
                        : null
                    }
                    onCrosshairTimeChange={(t) => handleCrosshairTimeChange(paneIndex, t)}
                  />
                );
              })}
          </main>

          {replayActive && (
            <BarReplayControls
              symbol={symbol}
              precision={precision}
              accountCurrency={prefs.accountCurrency}
              isPlaying={replayPlaying}
              pickStartMode={replayPickMode}
              speed={replaySpeed}
              granularityMode={replayGranularity}
              tickLoading={replayTickLoading}
              tickStatusNote={replayTickNote}
              currentIndex={replayIndex}
              startIndex={replayStartIndex}
              totalBars={replayDataset.length}
              currentBarTimeSec={activeCurrentBar?.time ?? null}
              currentPrice={activePrice}
              trades={replayTrades}
              stats={replayStats}
              canStepBack={replayIndex > 1}
              canStepForward={replayIndex < replayDataset.length - 1 || Boolean(replayTickFormingBar)}
              onTogglePickStart={() => setReplayPickMode((p) => !p)}
              onTogglePlay={() => setReplayPlaying((p) => !p)}
              onStepForward={stepReplayForward}
              onStepBackward={stepReplayBackward}
              onRestart={() => {
                setReplayPlaying(false);
                setReplayTickFormingBar(null);
                setReplayTickCursor(0);
                setReplayIndex(replayStartIndex);
                setReplayTrades([]);
                setSeriesRevision((r) => r + 1);
              }}
              onExit={exitReplayMode}
              onChangeSpeed={setReplaySpeed}
              onToggleGranularityMode={handleToggleReplayGranularity}
              onPlaceSimulatedOrder={(side) => placeSimulatedReplayTrade(side)}
              onCloseOpenTrade={handleCloseOpenReplayTrade}
              onResetBacktest={() => setReplayTrades([])}
            />
          )}
        </div>

        {/* Right AI Panel (Desktop only — strictly omitted on mobile) */}
        {!isMobileViewport && !prefs.aiPanelCollapsed && (
          <ChartAiPanel
            symbol={symbol}
            timeframe={timeframe}
            chartContext={chartContext}
            visualLayoutKey={visualLayoutKey}
            onForceRefreshContext={handleForceRefreshContext}
            onCaptureChartFrame={handleCaptureChartFrame}
            onCollapse={() => setPrefs((p) => ({ ...p, aiPanelCollapsed: true }))}
            userMetadata={userMetadata}
          />
        )}
      </div>

      {/* Mobile Floating Controls, Bottom Bar & Collapsible Sheets (no AI controls on mobile) */}
      {isMobileViewport && (
        <MobileChartControls
          isLight={isLight}
          symbol={symbol}
          timeframe={timeframe}
          provider={provider}
          isCryptoBinanceActive={isCryptoBinanceActive}
          oandaEnvLabel={oandaEnvLabel}
          livePrice={activePrice}
          priceDelta={priceDelta}
          priceDeltaPct={priceDeltaPct}
          precision={precision}
          isMultiChart={isMultiChart}
          layout={layout}
          syncCrosshair={syncCrosshair}
          replayActive={replayActive}
          canEnterReplay={candles.length >= 10}
          hasMoreHistory={hasMoreHistory}
          loadingOlderHistory={loadingOlderHistory}
          isFullscreen={isFullscreen}
          catalog={baseCatalog}
          catalogLoading={catalogLoading}
          activeTool={activeTool}
          selectedDrawing={selectedDrawing}
          drawingCount={currentDrawings.length}
          candles={displayedCandles}
          indicators={prefs.indicators}
          customTelemetry={customOverlays.telemetry}
          chartType={resolveChartType(prefs.appearance.chartType)}
          onSelectChartType={(nextType) =>
            setPrefs((p) => ({
              ...p,
              appearance: { ...p.appearance, chartType: nextType },
            }))
          }
          onBack={onBack}
          onSelectSymbol={(nextSymbol) => setPrefs((p) => ({ ...p, symbol: nextSymbol }))}
          onSelectTimeframe={(nextTf) => setPrefs((p) => ({ ...p, timeframe: nextTf }))}
          isTimeframeSupported={isTimeframeSupported}
          onSwitchProvider={(nextProvider) =>
            setPrefs((p) => {
              const spec = getTimeframeSpec(p.timeframe);
              return {
                ...p,
                provider: nextProvider,
                timeframe: nextProvider === 'biquote' && !spec.biquoteInterval ? '15m' : p.timeframe,
              };
            })
          }
          onSelectLayout={handleSelectLayout}
          onToggleSyncCrosshair={handleToggleSyncCrosshair}
          onLoadOlderHistory={handleLoadOlderHistory}
          onToggleReplay={replayActive ? exitReplayMode : enterReplayMode}
          onOpenIndicators={() => setShowIndicatorModal(true)}
          onOpenSettings={() => setShowSettingsModal(true)}
          onToggleFullscreen={toggleFullscreen}
          onSelectTool={setActiveTool}
          onDeleteSelectedDrawing={() => selectedDrawingId && handleDeleteDrawing(selectedDrawingId)}
          onClearAllDrawings={handleClearAllDrawings}
        />
      )}

      {/* Modals */}
      {showIndicatorModal && (
        <IndicatorManagerModal
          indicators={prefs.indicators}
          onChangeIndicators={(next) => setPrefs((p) => ({ ...p, indicators: next }))}
          customFlags={prefs.customIndicators}
          onToggleCustomFlag={toggleCustomIndicator}
          customTelemetry={customOverlays.telemetry}
          volumeAvailable={volumeAvailable}
          onClose={() => setShowIndicatorModal(false)}
        />
      )}

      {showSettingsModal && (
        <ChartSettingsModal
          settings={prefs.appearance}
          onChange={(next) => setPrefs((p) => ({ ...p, appearance: next }))}
          onClose={() => setShowSettingsModal(false)}
        />
      )}

      {/* Charting Page Access Gate Overlay (blurred preview when ungranted or locked) */}
      {!isChartingGranted && (
        <div className="absolute inset-0 z-50 flex items-center justify-center p-6 bg-slate-950/75 backdrop-blur-md">
          <div className={`max-w-md w-full p-8 rounded-3xl ${isLight ? 'bg-white border-slate-200' : 'bg-[#0d1320] border-slate-700/80'} border shadow-2xl text-center space-y-4 animate-in fade-in zoom-in-95 duration-200`}>
            <div className="w-14 h-14 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center mx-auto shadow-lg">
              <Lock size={26} />
            </div>
            <div>
              <h3 className={`text-base font-black uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-white'}`}>
                Charting Terminal Access Required
              </h3>
              <p className={`text-xs ${isLight ? 'text-slate-600' : 'text-slate-400'} mt-1.5 leading-relaxed`}>
                The Native Charting Terminal is currently locked. Accounts require <strong>Charting Page</strong> access to use this workspace.
              </p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={onBack}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-all shadow-md cursor-pointer"
              >
                Return to GreyAlpha Hub
              </button>
              <p className="text-[10px] text-slate-500">
                Contact your administrator to grant Charting Page access.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
