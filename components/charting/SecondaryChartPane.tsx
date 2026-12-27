import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  ChevronDown,
  Search,
  Maximize2,
  X,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import {
  fetchChartHistoricalCandles,
  getTimeframeSpec,
  startChartLiveFeed,
} from '../../services/chartDataGateway';
import {
  getBiQuoteChartCatalogue,
  groupChartInstrumentsByCategory,
  isCryptoChartSymbol,
  normalizeChartSymbolInput,
} from '../../services/chartInstrumentCatalog';
import { computeGreyAlphaCustomOverlays } from '../../utils/chartCustomIndicators';
import { ChartCanvas, type ChartCanvasHandle } from './ChartCanvas';
import {
  CHART_TIMEFRAMES,
  type ChartAppearanceSettings,
  type ChartCandle,
  type ChartDrawing,
  type ChartFeedStatus,
  type ChartInstrumentSpec,
  type ChartMarketProvider,
  type ChartPaneConfig,
  type ChartTimeframeId,
  type ChartVisualFrame,
  type DrawingToolType,
  type GreyAlphaCustomIndicatorId,
  type TechnicalIndicatorConfig,
  type VisibleRangeSnapshot,
} from '../../types/charting';

interface SecondaryChartPaneProps {
  paneIndex: number;
  config: ChartPaneConfig;
  isActive: boolean;
  isLight: boolean;
  oandaCatalog: ChartInstrumentSpec[];
  binanceCryptoCatalog: ChartInstrumentSpec[];
  appearance: ChartAppearanceSettings;
  indicators: TechnicalIndicatorConfig[];
  customIndicators: Record<GreyAlphaCustomIndicatorId, boolean>;
  accountBalance: number;
  accountCurrency: string;
  riskPercent: number;
  drawings: ChartDrawing[];
  activeTool: DrawingToolType;
  selectedDrawingId: string | null;
  onFocus: () => void;
  onUpdateConfig: (next: ChartPaneConfig) => void;
  onMaximize: () => void;
  onClose?: () => void;
  onSelectDrawing: (id: string | null) => void;
  onAddDrawing: (symbol: string, drawing: ChartDrawing) => void;
  onUpdateDrawing: (symbol: string, drawing: ChartDrawing) => void;
  onDeleteDrawing: (symbol: string, id: string) => void;
  onToolComplete: () => void;
  onRegisterCapture?: (paneIndex: number, fn: (() => ChartVisualFrame | null) | null) => void;
  syncedCrosshairTime?: number | null;
  onCrosshairTimeChange?: (timeSec: number | null) => void;
}

function getPanePrecision(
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

export const SecondaryChartPane: React.FC<SecondaryChartPaneProps> = ({
  paneIndex,
  config,
  isActive,
  isLight,
  oandaCatalog,
  binanceCryptoCatalog,
  appearance,
  indicators,
  customIndicators,
  accountBalance,
  accountCurrency,
  riskPercent,
  drawings,
  activeTool,
  selectedDrawingId,
  onFocus,
  onUpdateConfig,
  onMaximize,
  onClose,
  onSelectDrawing,
  onAddDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onToolComplete,
  onRegisterCapture,
  syncedCrosshairTime = null,
  onCrosshairTimeChange,
}) => {
  const canvasRef = useRef<ChartCanvasHandle | null>(null);
  const symbol = normalizeChartSymbolInput(config.symbol);
  const provider: ChartMarketProvider = config.provider === 'biquote' ? 'biquote' : 'oanda';
  const timeframe: ChartTimeframeId = config.timeframe;
  const isCryptoBinanceActive = provider === 'oanda' && isCryptoChartSymbol(symbol);
  const tfSpec = useMemo(() => getTimeframeSpec(timeframe), [timeframe]);

  const [candles, setCandles] = useState<ChartCandle[]>([]);
  const [seriesRevision, setSeriesRevision] = useState<number>(1);
  const [feedStatus, setFeedStatus] = useState<ChartFeedStatus>('LOADING');
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyMeta, setHistoryMeta] = useState<{ digits?: number; pipPosition?: number; lotSize?: number } | null>(null);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [liveBid, setLiveBid] = useState<number | undefined>(undefined);
  const [liveAsk, setLiveAsk] = useState<number | undefined>(undefined);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [assetMenuOpen, setAssetMenuOpen] = useState<boolean>(false);
  const [assetQuery, setAssetQuery] = useState<string>('');
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!onRegisterCapture) return;
    onRegisterCapture(paneIndex, () => canvasRef.current?.captureChartFrame() ?? null);
    return () => onRegisterCapture(paneIndex, null);
  }, [paneIndex, onRegisterCapture]);

  useEffect(() => {
    if (!assetMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setAssetMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [assetMenuOpen]);

  const catalog = useMemo<ChartInstrumentSpec[]>(() => {
    const dedupe = (items: ChartInstrumentSpec[]) => {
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
      return dedupe(getBiQuoteChartCatalogue());
    }
    const primary = oandaCatalog.length > 0 ? oandaCatalog : getBiQuoteChartCatalogue();
    if (binanceCryptoCatalog.length === 0) return dedupe(primary);
    const nonCrypto = primary.filter(
      (item) => item.category !== 'Cryptocurrency' && !isCryptoChartSymbol(item.symbol)
    );
    return dedupe([...nonCrypto, ...binanceCryptoCatalog]);
  }, [provider, oandaCatalog, binanceCryptoCatalog]);

  const groupedInstruments = useMemo(
    () => groupChartInstrumentsByCategory(catalog, assetQuery),
    [catalog, assetQuery]
  );

  const instrumentSpec = useMemo(() => {
    const clean = symbol.toUpperCase().replace('/', '');
    const matched =
      catalog.find(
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
    return null;
  }, [catalog, symbol, historyMeta]);

  useEffect(() => {
    let cancelled = false;
    let feedController: { destroy: () => void } | null = null;

    setFeedStatus('LOADING');
    setHistoryError(null);
    setCandles([]);
    setLivePrice(null);
    setLiveBid(undefined);
    setLiveAsk(undefined);
    setHistoryMeta(null);

    fetchChartHistoricalCandles({
      provider,
      symbol,
      timeframe,
      months:
        provider === 'oanda'
          ? isCryptoBinanceActive
            ? tfSpec.granularitySec >= 3600
              ? 12
              : 6
            : tfSpec.granularitySec >= 3600
              ? 24
              : tfSpec.granularitySec >= 1800
                ? 12
                : undefined
          : undefined,
    }).then((res) => {
      if (cancelled) return;
      if (res.candles.length === 0) {
        setCandles([]);
        setFeedStatus(res.needsAuth ? 'AUTH_REQUIRED' : 'UNAVAILABLE');
        setHistoryError(res.error || 'No historical market candles returned.');
        return;
      }
      if (res.digits !== undefined || res.pipPosition !== undefined || res.lotSize !== undefined) {
        setHistoryMeta({
          digits: res.digits,
          pipPosition: res.pipPosition,
          lotSize: res.lotSize,
        });
      }
      setCandles(res.candles);
      setSeriesRevision((r) => r + 1);
      setLivePrice(res.candles[res.candles.length - 1].close);
      setFeedStatus('LIVE');

      feedController = startChartLiveFeed({
        provider,
        symbol,
        timeframe,
        initialCandles: res.candles,
        onStatusChange: (st) => {
          if (!cancelled) setFeedStatus(st);
        },
        onUpdate: (upd) => {
          if (cancelled) return;
          setLivePrice(upd.lastPrice);
          if (upd.bid !== undefined) setLiveBid(upd.bid);
          if (upd.ask !== undefined) setLiveAsk(upd.ask);
          setCandles((prev) => {
            if (prev.length === 0) return [upd.candle];
            const last = prev[prev.length - 1];
            if (upd.candle.time > last.time) return [...prev, upd.candle];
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
  }, [provider, symbol, timeframe, tfSpec.granularitySec, isCryptoBinanceActive, reloadNonce]);

  const precision = useMemo(
    () => getPanePrecision(symbol, instrumentSpec, livePrice),
    [symbol, instrumentSpec, livePrice]
  );

  const customOverlays = useMemo(
    () => computeGreyAlphaCustomOverlays(candles, customIndicators, precision),
    [candles, customIndicators, precision]
  );

  const firstSessionClose =
    candles.length > 1 ? candles[Math.max(0, candles.length - 96)].open : null;
  const priceDelta = livePrice !== null && firstSessionClose !== null ? livePrice - firstSessionClose : null;
  const priceDeltaPct =
    priceDelta !== null && firstSessionClose && firstSessionClose !== 0
      ? (priceDelta / firstSessionClose) * 100
      : null;

  const handleVisibleRangeNoop = useCallback((_snap: VisibleRangeSnapshot) => {}, []);

  const handleSwitchProvider = (nextProvider: ChartMarketProvider) => {
    if (nextProvider === provider) return;
    const spec = getTimeframeSpec(timeframe);
    onUpdateConfig({
      ...config,
      provider: nextProvider,
      timeframe: nextProvider === 'biquote' && !spec.biquoteInterval ? '15m' : timeframe,
    });
  };

  return (
    <div
      onMouseDown={onFocus}
      className={`relative flex flex-col min-w-0 min-h-0 h-full overflow-hidden border transition-colors ${
        isActive
          ? isLight
            ? 'border-blue-500/80 ring-1 ring-inset ring-blue-500/30'
            : 'border-blue-500/75 ring-1 ring-inset ring-blue-500/25'
          : isLight
            ? 'border-slate-300'
            : 'border-slate-800/90'
      } ${isLight ? 'bg-white' : 'bg-[#080b11]'}`}
    >
      {/* Compact Pane Header */}
      <div
        className={`h-8 shrink-0 px-1.5 sm:px-2 flex items-center justify-between gap-1 sm:gap-2 border-b ${
          isLight
            ? 'bg-slate-50 border-slate-200 text-slate-900'
            : 'bg-[#0b101b] border-slate-800/80 text-slate-100'
        }`}
      >
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
          {/* Provider Switch */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleSwitchProvider(provider === 'oanda' ? 'biquote' : 'oanda');
            }}
            title={`Feed: ${provider === 'oanda' ? (isCryptoBinanceActive ? 'Binance' : 'OANDA') : 'BiQuote'} (click to switch)`}
            className={`hidden sm:inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              provider === 'oanda'
                ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 hover:bg-blue-600/25'
                : 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/25'
            }`}
          >
            {provider === 'oanda' ? (isCryptoBinanceActive ? 'Binance' : 'OANDA') : 'BiQuote'}
          </button>

          {/* Symbol Picker */}
          <div className="relative min-w-0 shrink" ref={popoverRef}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onFocus();
                setAssetMenuOpen((o) => !o);
                setAssetQuery('');
              }}
              className={`inline-flex items-center gap-0.5 sm:gap-1 px-1 sm:px-1.5 py-0.5 rounded text-[11px] sm:text-xs font-bold whitespace-nowrap max-w-full cursor-pointer transition-colors ${
                isLight ? 'hover:bg-slate-200/80 text-slate-900' : 'hover:bg-slate-800 text-white'
              }`}
            >
              <span className="truncate">{symbol}</span>
              <ChevronDown size={10} className="text-slate-400 shrink-0" />
            </button>

            {assetMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className={`absolute left-0 top-7 w-[260px] sm:w-[300px] max-w-[85vw] max-h-[300px] sm:max-h-[340px] flex flex-col rounded-xl border overflow-hidden z-50 shadow-2xl ${
                  isLight ? 'bg-white border-slate-300 text-slate-900' : 'bg-[#0d1320] border-slate-700/90 text-white'
                }`}
              >
                <div
                  className={`p-2 border-b flex items-center gap-1.5 ${
                    isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#090e18] border-slate-800'
                  }`}
                >
                  <Search size={12} className="text-slate-400 shrink-0" />
                  <input
                    type="text"
                    autoFocus
                    value={assetQuery}
                    onChange={(e) => setAssetQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && groupedInstruments.length > 0 && groupedInstruments[0].items.length > 0) {
                        onUpdateConfig({ ...config, symbol: groupedInstruments[0].items[0].symbol });
                        setAssetMenuOpen(false);
                      } else if (e.key === 'Escape') {
                        setAssetMenuOpen(false);
                      }
                    }}
                    placeholder="Search symbol..."
                    className={`w-full !px-2 !py-1 !text-xs !rounded-md ${
                      isLight
                        ? '!bg-white !text-slate-900 !border-slate-300 placeholder:!text-slate-400'
                        : '!bg-slate-900 !text-white !border-slate-700 placeholder:!text-slate-500'
                    }`}
                  />
                </div>
                <div className={`overflow-y-auto divide-y ${isLight ? 'divide-slate-200' : 'divide-slate-800/60'}`}>
                  {groupedInstruments.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-400">No matching instruments.</div>
                  ) : (
                    groupedInstruments.map((group) => (
                      <div key={group.category}>
                        <div
                          className={`sticky top-0 px-2.5 py-1 text-[10px] font-mono font-semibold border-b ${
                            isLight
                              ? 'bg-slate-100 text-blue-700 border-slate-200'
                              : 'bg-[#090e18] text-blue-400 border-slate-800/70'
                          }`}
                        >
                          {group.category}
                        </div>
                        {group.items.map((item) => (
                          <button
                            key={item.symbol}
                            type="button"
                            disabled={!item.available}
                            onClick={() => {
                              onUpdateConfig({ ...config, symbol: item.symbol });
                              setAssetMenuOpen(false);
                            }}
                            className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                              isLight ? 'hover:bg-slate-100 text-slate-900' : 'hover:bg-slate-800/70 text-white'
                            } ${item.symbol === symbol ? (isLight ? 'bg-blue-50' : 'bg-blue-600/15') : ''}`}
                          >
                            <span className="font-semibold truncate">{item.symbol}</span>
                            <span className="text-[10px] text-slate-400 truncate max-w-[140px]">{item.description}</span>
                          </button>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Timeframe Selector */}
          <select
            aria-label={`Timeframe for ${symbol}`}
            value={timeframe}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onUpdateConfig({ ...config, timeframe: e.target.value as ChartTimeframeId })}
            className={`px-1 py-0.5 rounded text-[11px] font-mono font-semibold border cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 ${
              isLight
                ? 'bg-white border-slate-300 text-slate-700'
                : 'bg-[#080b11] border-slate-800 text-slate-200'
            }`}
          >
            {CHART_TIMEFRAMES.map((tf) => {
              const supported = provider !== 'biquote' || Boolean(getTimeframeSpec(tf.id).biquoteInterval);
              return (
                <option key={tf.id} value={tf.id} disabled={!supported}>
                  {tf.label}
                </option>
              );
            })}
          </select>

          {/* Live Price & Delta */}
          <div className="hidden sm:flex items-center gap-1.5 pl-1.5 text-[11px] font-mono tabular-nums min-w-0 truncate">
            <span className={`font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>
              {livePrice !== null ? livePrice.toFixed(precision) : '---'}
            </span>
            {priceDeltaPct !== null && (
              <span
                className={
                  priceDelta !== null && priceDelta >= 0
                    ? isLight
                      ? 'text-emerald-600'
                      : 'text-emerald-400'
                    : isLight
                      ? 'text-rose-600'
                      : 'text-rose-400'
                }
              >
                {priceDeltaPct >= 0 ? '+' : ''}
                {priceDeltaPct.toFixed(2)}%
              </span>
            )}
          </div>
        </div>

        {/* Pane Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {isActive && (
            <span className={`hidden xl:inline text-[10px] font-medium px-1 ${isLight ? 'text-blue-600' : 'text-blue-400'}`}>
              Active
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onMaximize();
            }}
            title={`Expand ${symbol} to single chart`}
            aria-label={`Expand ${symbol} to single chart`}
            className={`p-1 rounded cursor-pointer transition-colors ${
              isLight ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-200' : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Maximize2 size={12} />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              title="Close chart pane"
              aria-label={`Close ${symbol} chart pane`}
              className={`p-1 rounded cursor-pointer transition-colors ${
                isLight ? 'text-slate-500 hover:text-rose-600 hover:bg-slate-200' : 'text-slate-400 hover:text-rose-400 hover:bg-slate-800'
              }`}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Pane Chart Body */}
      <div className="relative flex-1 min-h-0">
        {feedStatus === 'LOADING' && candles.length === 0 && (
          <div
            className={`absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 backdrop-blur-xs ${
              isLight ? 'bg-white/85 text-slate-700' : 'bg-[#080b11]/85 text-slate-300'
            }`}
          >
            <RefreshCw size={18} className="text-blue-500 animate-spin" />
            <span className="text-[11px] font-mono">
              Loading {symbol} ({timeframe})
            </span>
          </div>
        )}

        {historyError && candles.length === 0 && (
          <div
            className={`absolute inset-0 z-30 flex items-center justify-center p-4 ${
              isLight ? 'bg-slate-100/90' : 'bg-[#080b11]/95'
            }`}
          >
            <div className="max-w-xs text-center space-y-2.5">
              <AlertTriangle size={20} className="text-amber-500 mx-auto" />
              <p className={`text-[11px] leading-relaxed ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>
                {historyError}
              </p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer"
              >
                <RefreshCw size={11} />
                <span>Retry</span>
              </button>
            </div>
          </div>
        )}

        <ChartCanvas
          ref={canvasRef}
          compact
          symbol={symbol}
          timeframe={timeframe}
          granularitySec={tfSpec.granularitySec}
          precision={precision}
          instrument={instrumentSpec}
          candles={candles}
          seriesRevision={seriesRevision}
          bid={liveBid}
          ask={liveAsk}
          defaultAccountBalance={accountBalance}
          defaultAccountCurrency={accountCurrency}
          defaultRiskPercent={riskPercent}
          appearance={appearance}
          indicators={indicators}
          customOverlays={customOverlays}
          drawings={drawings}
          activeTool={isActive ? activeTool : 'cursor'}
          selectedDrawingId={isActive ? selectedDrawingId : null}
          onSelectDrawing={(id) => {
            onFocus();
            onSelectDrawing(id);
          }}
          onAddDrawing={(d) => onAddDrawing(symbol, d)}
          onUpdateDrawing={(d) => onUpdateDrawing(symbol, d)}
          onDeleteDrawing={(id) => onDeleteDrawing(symbol, id)}
          onToolComplete={onToolComplete}
          onVisibleRangeChange={handleVisibleRangeNoop}
          syncedCrosshairTime={syncedCrosshairTime}
          onCrosshairTimeChange={onCrosshairTimeChange}
        />
      </div>
    </div>
  );
};
