import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Check,
  Crosshair,
  Database,
  History,
  LayoutGrid,
  LogOut,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PenTool,
  Search,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import { groupChartInstrumentsByCategory } from '../../services/chartInstrumentCatalog';
import {
  CHART_TIMEFRAMES,
  type ChartCandle,
  type ChartDrawing,
  type ChartInstrumentSpec,
  type ChartMarketProvider,
  type ChartTimeframeId,
  type ChartTypeId,
  type DrawingToolType,
  type GreyAlphaIndicatorTelemetry,
  type MultiChartLayout,
  type TechnicalIndicatorConfig,
} from '../../types/charting';
import { CHART_TYPE_OPTIONS, resolveChartType } from '../../utils/chartSeriesTransforms';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { TOOL_ITEMS } from './DrawingToolbar';
import { IndicatorLegendChips } from './IndicatorLegendChips';

interface MobileChartControlsProps {
  isLight: boolean;
  symbol: string;
  timeframe: ChartTimeframeId;
  provider: ChartMarketProvider;
  isCryptoBinanceActive: boolean;
  oandaEnvLabel: 'practice' | 'live' | null;
  livePrice: number | null;
  priceDelta: number | null;
  priceDeltaPct: number | null;
  precision: number;
  isMultiChart: boolean;
  layout: MultiChartLayout;
  syncCrosshair: boolean;
  replayActive: boolean;
  canEnterReplay: boolean;
  hasMoreHistory: boolean;
  loadingOlderHistory: boolean;
  isFullscreen: boolean;
  catalog: ChartInstrumentSpec[];
  catalogLoading: boolean;
  activeTool: DrawingToolType;
  selectedDrawing: ChartDrawing | null;
  drawingCount: number;
  candles?: ChartCandle[];
  indicators?: TechnicalIndicatorConfig[];
  customTelemetry?: GreyAlphaIndicatorTelemetry[];
  chartType?: ChartTypeId;
  onSelectChartType?: (chartType: ChartTypeId) => void;
  onBack: () => void;
  onSelectSymbol: (symbol: string) => void;
  onSelectTimeframe: (tf: ChartTimeframeId) => void;
  isTimeframeSupported: (tf: ChartTimeframeId) => boolean;
  onSwitchProvider: (next: ChartMarketProvider) => void;
  onSelectLayout: (layout: MultiChartLayout) => void;
  onToggleSyncCrosshair: () => void;
  onLoadOlderHistory: () => void;
  onToggleReplay: () => void;
  onOpenIndicators: () => void;
  onOpenSettings: () => void;
  onToggleFullscreen: () => void;
  onSelectTool: (tool: DrawingToolType) => void;
  onDeleteSelectedDrawing: () => void;
  onClearAllDrawings: () => void;
}

const LAYOUT_OPTIONS: Array<{ id: MultiChartLayout; label: string; short: string }> = [
  { id: '1', label: 'Single', short: '1' },
  { id: '2h', label: '2 Side', short: '2H' },
  { id: '2v', label: '2 Stack', short: '2V' },
  { id: '3', label: '3 Charts', short: '3' },
  { id: '4', label: '4 (2×2)', short: '4' },
];

export const MobileChartControls: React.FC<MobileChartControlsProps> = ({
  isLight,
  symbol,
  timeframe,
  provider,
  isCryptoBinanceActive,
  oandaEnvLabel,
  livePrice,
  priceDelta,
  priceDeltaPct,
  precision,
  isMultiChart,
  layout,
  syncCrosshair,
  replayActive,
  canEnterReplay,
  hasMoreHistory,
  loadingOlderHistory,
  isFullscreen,
  catalog,
  catalogLoading,
  activeTool,
  selectedDrawing,
  drawingCount,
  candles = [],
  indicators = [],
  customTelemetry = [],
  chartType = 'candles',
  onSelectChartType,
  onBack,
  onSelectSymbol,
  onSelectTimeframe,
  isTimeframeSupported,
  onSwitchProvider,
  onSelectLayout,
  onToggleSyncCrosshair,
  onLoadOlderHistory,
  onToggleReplay,
  onOpenIndicators,
  onOpenSettings,
  onToggleFullscreen,
  onSelectTool,
  onDeleteSelectedDrawing,
  onClearAllDrawings,
}) => {
  const [activeSheet, setActiveSheet] = useState<null | 'asset' | 'timeframe' | 'drawing' | 'settings'>(null);
  const [assetQuery, setAssetQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const groupedInstruments = useMemo(
    () => groupChartInstrumentsByCategory(catalog, assetQuery),
    [catalog, assetQuery]
  );

  const activeToolMeta = useMemo(
    () => TOOL_ITEMS.find((t) => t.id === activeTool) || TOOL_ITEMS[0],
    [activeTool]
  );

  const isDrawingActive = activeTool !== 'cursor' && activeTool !== 'crosshair';

  const closeSheet = () => {
    setActiveSheet(null);
    setConfirmClear(false);
  };

  const pillSurface = isLight
    ? 'bg-white/95 text-slate-900 border-slate-200/90 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.18)]'
    : 'bg-[#0e1522]/95 text-slate-100 border-white/[0.12] shadow-[0_10px_28px_-6px_rgba(0,0,0,0.65)]';

  const sheetSurface = isLight
    ? 'bg-white text-slate-900 border-slate-200'
    : 'bg-[#0b101b] text-slate-100 border-slate-800';

  const rowSurface = isLight
    ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800'
    : 'bg-slate-900/70 hover:bg-slate-800/80 border-slate-800 text-slate-100';

  const mutedText = isLight ? 'text-slate-500' : 'text-slate-400';

  return (
    <>
      {/* Minimal Top-Left Mobile Header Overlay (single-chart view; multi-chart panes show their own headers) */}
      {!isMultiChart && (
        <div className="pointer-events-none fixed top-0 left-0 right-0 z-30 px-2.5 pt-[max(0.5rem,env(safe-area-inset-top))] flex flex-col items-start gap-1">
          <div
            className={`pointer-events-auto inline-flex items-center gap-2 rounded-2xl border backdrop-blur-md px-1.5 py-1 max-w-[85vw] ${
              isLight
                ? 'bg-white/85 border-slate-200/90 text-slate-900 shadow-sm'
                : 'bg-[#080b11]/80 border-white/[0.1] text-slate-100 shadow-md'
            }`}
          >
            <button
              type="button"
              onClick={onBack}
              aria-label="Exit Charting Page"
              className={`min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center shrink-0 transition-colors active:scale-95 ${
                isLight
                  ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  : 'bg-slate-900/90 text-slate-200 hover:bg-slate-800'
              }`}
            >
              <ArrowLeft size={18} />
            </button>

            <div className="min-w-0 pr-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[13px] font-bold tracking-tight truncate">{symbol}</span>
                <span className={`text-[10px] font-mono ${isLight ? 'text-blue-600' : 'text-blue-400'}`}>
                  {timeframe}
                </span>
                {replayActive && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-500">
                    Replay
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums leading-tight">
                <span className="font-semibold">
                  {livePrice !== null ? livePrice.toFixed(precision) : '---'}
                </span>
                {priceDelta !== null && priceDeltaPct !== null && (
                  <span
                    className={
                      priceDelta >= 0
                        ? isLight
                          ? 'text-emerald-600'
                          : 'text-emerald-400'
                        : isLight
                          ? 'text-rose-600'
                          : 'text-rose-400'
                    }
                  >
                    {priceDelta >= 0 ? '+' : ''}
                    {priceDelta.toFixed(precision)} ({priceDeltaPct >= 0 ? '+' : ''}
                    {priceDeltaPct.toFixed(2)}%)
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="max-w-[88vw]">
            <IndicatorLegendChips
              candles={candles}
              precision={precision}
              indicators={indicators}
              customTelemetry={customTelemetry}
              isLight={isLight}
              compact
            />
          </div>
        </div>
      )}

      {/* Active Drawing Tool Collapse Indicator (when drawing panel is collapsed with an active tool) */}
      {isDrawingActive && activeSheet !== 'drawing' && (
        <div className="fixed bottom-[calc(4.6rem+env(safe-area-inset-bottom))] left-3 z-30 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveSheet('drawing')}
            className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-full border backdrop-blur-md text-xs font-semibold shadow-lg ${
              isLight
                ? 'bg-blue-50/95 border-blue-300 text-blue-700'
                : 'bg-blue-950/90 border-blue-500/50 text-blue-300'
            }`}
          >
            <activeToolMeta.icon size={14} />
            <span className="truncate max-w-[140px]">{activeToolMeta.label.split(' (')[0]}</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectTool('cursor')}
            aria-label="Reset to cursor tool"
            className={`min-h-[38px] min-w-[38px] rounded-full border backdrop-blur-md flex items-center justify-center shadow-lg ${pillSurface}`}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Bottom Floating Navigation Bar (reference-inspired: left Asset+Timeframe pill, right Pen / Indicators / 3-Dots pill) */}
      <div
        className={`shrink-0 z-30 px-3 pt-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-2 border-t touch-manipulation ${
          isLight
            ? 'bg-slate-100/95 border-slate-200'
            : 'bg-[#05080d] border-slate-900'
        }`}
      >
        {/* Left Pill: Always-visible Asset Symbol + Timeframe */}
        <div className={`inline-flex items-center rounded-full border backdrop-blur-md px-1 min-h-[46px] min-w-0 max-w-[60%] ${pillSurface}`}>
          {isMultiChart && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Exit Charting Page"
              className={`min-h-[40px] min-w-[36px] pl-1.5 pr-1 flex items-center justify-center shrink-0 rounded-l-full active:scale-95 transition-colors ${
                isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-300 hover:text-white'
              }`}
            >
              <ArrowLeft size={16} />
            </button>
          )}
          <button
            type="button"
            disabled={replayActive}
            onClick={() => {
              setAssetQuery('');
              setActiveSheet(activeSheet === 'asset' ? null : 'asset');
            }}
            className={`min-h-[42px] pl-2.5 pr-2 inline-flex items-center gap-2 text-sm font-bold tracking-tight min-w-0 active:scale-[0.98] transition-transform disabled:opacity-50 ${
              isMultiChart ? 'pl-1' : ''
            }`}
            aria-label="Select Asset"
          >
            <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">
              {symbol.slice(0, 2)}
            </span>
            <span className="truncate">{symbol}</span>
          </button>

          <div className={`h-5 w-px shrink-0 ${isLight ? 'bg-slate-200' : 'bg-white/10'}`} />

          <button
            type="button"
            disabled={replayActive}
            onClick={() => setActiveSheet(activeSheet === 'timeframe' ? null : 'timeframe')}
            className="min-h-[42px] px-3 inline-flex items-center text-sm font-mono font-semibold whitespace-nowrap shrink-0 active:scale-[0.98] transition-transform disabled:opacity-50"
            aria-label="Select Timeframe"
          >
            {timeframe}
          </button>
        </div>

        {/* Right Pill: Pen (Drawing Tools) + Indicators + 3-Dots (Settings & More) */}
        <div className={`inline-flex items-center rounded-full border backdrop-blur-md px-1 min-h-[46px] shrink-0 ${pillSurface}`}>
          <button
            type="button"
            onClick={() => setActiveSheet(activeSheet === 'drawing' ? null : 'drawing')}
            aria-label="Drawing Tools"
            aria-expanded={activeSheet === 'drawing'}
            className={`min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors active:scale-95 ${
              activeSheet === 'drawing' || isDrawingActive
                ? isLight
                  ? 'bg-blue-600 text-white'
                  : 'bg-blue-500/25 text-blue-400'
                : isLight
                  ? 'text-slate-800 hover:bg-slate-100'
                  : 'text-slate-100 hover:bg-white/10'
            }`}
          >
            <PenTool size={18} />
          </button>

          <button
            type="button"
            onClick={() => {
              closeSheet();
              onOpenIndicators();
            }}
            aria-label="Indicators"
            className={`min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors active:scale-95 ${
              isLight
                ? 'text-slate-800 hover:bg-slate-100'
                : 'text-slate-100 hover:bg-white/10'
            }`}
          >
            <Activity size={18} />
          </button>

          <button
            type="button"
            onClick={() => setActiveSheet(activeSheet === 'settings' ? null : 'settings')}
            aria-label="More Tools and Settings"
            aria-expanded={activeSheet === 'settings'}
            className={`min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors active:scale-95 ${
              activeSheet === 'settings'
                ? isLight
                  ? 'bg-slate-200 text-slate-900'
                  : 'bg-white/15 text-white'
                : isLight
                  ? 'text-slate-800 hover:bg-slate-100'
                  : 'text-slate-100 hover:bg-white/10'
            }`}
          >
            <MoreHorizontal size={20} />
          </button>
        </div>
      </div>

      {/* Collapsible Bottom Sheets / Drawers */}
      {activeSheet && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/55 backdrop-blur-[2px]"
            onClick={closeSheet}
            aria-hidden="true"
          />

          {/* 1. Asset Picker Sheet */}
          {activeSheet === 'asset' && (
            <div className={`relative w-full max-h-[78dvh] flex flex-col rounded-t-3xl border-t shadow-2xl pb-[max(0.75rem,env(safe-area-inset-bottom))] ${sheetSurface}`}>
              <div className="w-10 h-1 rounded-full bg-slate-500/40 mx-auto mt-2.5 mb-1 shrink-0" />
              <div className={`px-4 py-2.5 flex items-center justify-between border-b shrink-0 ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                <h2 className="text-sm font-bold">Select Asset</h2>
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Close asset picker"
                  className={`min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center ${rowSurface} border`}
                >
                  <X size={18} />
                </button>
              </div>
              <div className={`p-3 border-b shrink-0 ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                <div className="relative flex items-center">
                  <Search size={15} className={`absolute left-3 ${mutedText}`} />
                  <input
                    type="text"
                    value={assetQuery}
                    onChange={(e) => setAssetQuery(e.target.value)}
                    placeholder="Search EURUSD, XAUUSD, BTCUSD, US30..."
                    className={`w-full pl-9 pr-3 py-2.5 rounded-xl border text-base sm:text-sm ${
                      isLight
                        ? 'bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400'
                        : 'bg-slate-900 border-slate-700 text-white placeholder:text-slate-500'
                    }`}
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-500/15">
                {catalogLoading && groupedInstruments.length === 0 ? (
                  <div className={`p-6 text-center text-xs ${mutedText}`}>Loading instruments...</div>
                ) : groupedInstruments.length === 0 ? (
                  <div className={`p-6 text-center text-xs ${mutedText}`}>No matching instruments.</div>
                ) : (
                  groupedInstruments.map((group) => (
                    <div key={group.category}>
                      <div
                        className={`sticky top-0 px-4 py-1.5 text-[11px] font-mono font-semibold border-b ${
                          isLight
                            ? 'bg-slate-100 text-blue-700 border-slate-200'
                            : 'bg-[#080c15] text-blue-400 border-slate-800'
                        }`}
                      >
                        {group.category} ({group.items.length})
                      </div>
                      {group.items.map((item) => {
                        const selected = item.symbol === symbol;
                        return (
                          <button
                            key={item.symbol}
                            type="button"
                            disabled={!item.available}
                            onClick={() => {
                              onSelectSymbol(item.symbol);
                              closeSheet();
                            }}
                            className={`w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
                              selected
                                ? isLight
                                  ? 'bg-blue-50 text-blue-700'
                                  : 'bg-blue-600/15 text-blue-300'
                                : isLight
                                  ? 'hover:bg-slate-50'
                                  : 'hover:bg-slate-900/70'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-bold truncate">{item.symbol}</div>
                              <div className={`text-[11px] truncate ${mutedText}`}>{item.description}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {item.bid !== undefined && (
                                <span className={`text-xs font-mono tabular-nums ${mutedText}`}>
                                  {item.bid.toFixed(item.digits)}
                                </span>
                              )}
                              {selected && <Check size={16} className="text-blue-500" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* 2. Timeframe Picker Sheet */}
          {activeSheet === 'timeframe' && (
            <div className={`relative w-full rounded-t-3xl border-t shadow-2xl pb-[max(1rem,env(safe-area-inset-bottom))] ${sheetSurface}`}>
              <div className="w-10 h-1 rounded-full bg-slate-500/40 mx-auto mt-2.5 mb-1" />
              <div className={`px-4 py-2.5 flex items-center justify-between border-b ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                <h2 className="text-sm font-bold">Timeframe</h2>
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Close timeframe picker"
                  className={`min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center ${rowSurface} border`}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="p-4 grid grid-cols-4 gap-2.5">
                {CHART_TIMEFRAMES.map((tf) => {
                  const supported = isTimeframeSupported(tf.id);
                  const active = tf.id === timeframe;
                  return (
                    <button
                      key={tf.id}
                      type="button"
                      disabled={!supported || replayActive}
                      onClick={() => {
                        onSelectTimeframe(tf.id);
                        closeSheet();
                      }}
                      className={`min-h-[48px] rounded-2xl border text-sm font-mono font-bold transition-colors disabled:opacity-35 ${
                        active
                          ? 'bg-blue-600 border-blue-500 text-white'
                          : rowSurface
                      }`}
                    >
                      {tf.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Collapsible Drawing Tools Panel (opened via Pen icon OR 3-dots menu) */}
          {activeSheet === 'drawing' && (
            <div className={`relative w-full max-h-[75dvh] flex flex-col rounded-t-3xl border-t shadow-2xl pb-[max(1rem,env(safe-area-inset-bottom))] ${sheetSurface}`}>
              <div className="w-10 h-1 rounded-full bg-slate-500/40 mx-auto mt-2.5 mb-1 shrink-0" />
              <div className={`px-4 py-2.5 flex items-center justify-between border-b shrink-0 ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                <div className="flex items-center gap-2">
                  <PenTool size={16} className="text-blue-500" />
                  <h2 className="text-sm font-bold">Drawing Tools</h2>
                </div>
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Collapse drawing tools"
                  className={`min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center ${rowSurface} border`}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="p-4 overflow-y-auto space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  {TOOL_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const active = activeTool === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectTool(item.id);
                          closeSheet();
                        }}
                        className={`min-h-[60px] px-2 py-2.5 rounded-2xl border flex flex-col items-center justify-center gap-1.5 text-center transition-colors active:scale-[0.98] ${
                          active
                            ? 'bg-blue-600 border-blue-500 text-white'
                            : rowSurface
                        }`}
                      >
                        <Icon size={18} className={!active ? item.accentClass : undefined} />
                        <span className="text-[11px] font-semibold leading-tight line-clamp-1">
                          {item.label.split(' (')[0]}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {(selectedDrawing || drawingCount > 0) && (
                  <div className={`pt-3 border-t flex flex-wrap items-center gap-2 ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                    {selectedDrawing && (
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteSelectedDrawing();
                          closeSheet();
                        }}
                        className="flex-1 min-h-[44px] px-3 rounded-xl bg-rose-500/15 text-rose-500 border border-rose-500/30 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <Trash2 size={14} />
                        <span>Delete Selected</span>
                      </button>
                    )}
                    {drawingCount > 0 && !confirmClear && (
                      <button
                        type="button"
                        onClick={() => setConfirmClear(true)}
                        className={`flex-1 min-h-[44px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${rowSurface}`}
                      >
                        <Trash2 size={14} />
                        <span>Clear All ({drawingCount})</span>
                      </button>
                    )}
                    {confirmClear && (
                      <div className="w-full flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onClearAllDrawings();
                            closeSheet();
                          }}
                          className="flex-1 min-h-[44px] px-3 rounded-xl bg-rose-600 text-white text-xs font-bold"
                        >
                          Confirm Clear ({drawingCount})
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClear(false)}
                          className={`flex-1 min-h-[44px] px-3 rounded-xl border text-xs font-semibold ${rowSurface}`}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. 3-Dots Settings & Tools Bottom Sheet */}
          {activeSheet === 'settings' && (
            <div className={`relative w-full max-h-[82dvh] flex flex-col rounded-t-3xl border-t shadow-2xl pb-[max(1rem,env(safe-area-inset-bottom))] ${sheetSurface}`}>
              <div className="w-10 h-1 rounded-full bg-slate-500/40 mx-auto mt-2.5 mb-1 shrink-0" />
              <div className={`px-4 py-2.5 flex items-center justify-between border-b shrink-0 ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                <h2 className="text-sm font-bold">Chart Tools &amp; Settings</h2>
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Close settings menu"
                  className={`min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center ${rowSurface} border`}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-4 overflow-y-auto space-y-4">
                {/* Multi-Chart Window Layout */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className={`text-xs font-semibold flex items-center gap-1.5 ${mutedText}`}>
                      <LayoutGrid size={14} />
                      <span>Multi-Chart Layout</span>
                    </span>
                    <span className={`text-[11px] font-mono ${mutedText}`}>{layout === '1' ? '1 window' : `${layout.toUpperCase()} grid`}</span>
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    {LAYOUT_OPTIONS.map((opt) => {
                      const active = layout === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onSelectLayout(opt.id)}
                          className={`min-h-[44px] rounded-xl border text-[11px] font-semibold flex flex-col items-center justify-center transition-colors ${
                            active
                              ? 'bg-blue-600 border-blue-500 text-white'
                              : rowSurface
                          }`}
                        >
                          <span className="font-mono font-bold leading-none">{opt.short}</span>
                          <span className={`text-[9px] mt-1 leading-none ${active ? 'text-blue-100' : mutedText}`}>
                            {opt.id === '1' ? 'Single' : opt.id === '2h' ? 'Side' : opt.id === '2v' ? 'Stack' : opt.id === '3' ? '3-up' : '2×2'}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Optional Synchronized Crosshair Toggle */}
                  <button
                    type="button"
                    onClick={onToggleSyncCrosshair}
                    className={`w-full min-h-[48px] px-3.5 rounded-2xl border flex items-center justify-between gap-3 transition-colors ${
                      syncCrosshair
                        ? isLight
                          ? 'bg-blue-50 border-blue-300 text-blue-700'
                          : 'bg-blue-600/15 border-blue-500/40 text-blue-300'
                        : rowSurface
                    }`}
                  >
                    <div className="flex items-center gap-2.5 text-left min-w-0">
                      <Crosshair size={16} className={syncCrosshair ? 'text-blue-500 shrink-0' : 'shrink-0'} />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">Synchronized Crosshair</div>
                        <div className={`text-[10px] truncate ${syncCrosshair ? (isLight ? 'text-blue-600/80' : 'text-blue-300/80') : mutedText}`}>
                          Align timestamps across multi-chart windows
                        </div>
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-md shrink-0 ${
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
                </div>

                {/* Data Feed Provider */}
                <div className="space-y-2">
                  <div className={`text-xs font-semibold ${mutedText}`}>
                    Market Data Feed{provider === 'oanda' && oandaEnvLabel ? ` (${oandaEnvLabel.toUpperCase()})` : ''}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={replayActive}
                      onClick={() => onSwitchProvider('oanda')}
                      className={`min-h-[44px] rounded-xl border text-xs font-bold transition-colors disabled:opacity-50 ${
                        provider === 'oanda'
                          ? 'bg-blue-600 border-blue-500 text-white'
                          : rowSurface
                      }`}
                    >
                      {isCryptoBinanceActive ? 'OANDA / Binance' : 'OANDA v20'}
                    </button>
                    <button
                      type="button"
                      disabled={replayActive}
                      onClick={() => onSwitchProvider('biquote')}
                      className={`min-h-[44px] rounded-xl border text-xs font-bold transition-colors disabled:opacity-50 ${
                        provider === 'biquote'
                          ? 'bg-emerald-600 border-emerald-500 text-white'
                          : rowSurface
                      }`}
                    >
                      BiQuote Live
                    </button>
                  </div>
                </div>

                {/* Chart Type */}
                {onSelectChartType && (
                  <div className="space-y-2">
                    <div className={`text-xs font-semibold ${mutedText}`}>Chart Type</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {CHART_TYPE_OPTIONS.map((opt) => {
                        const active = resolveChartType(chartType) === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => onSelectChartType(opt.id)}
                            className={`min-h-[40px] px-2.5 rounded-xl border text-xs font-semibold transition-colors ${
                              active
                                ? 'bg-blue-600 border-blue-500 text-white'
                                : rowSurface
                            }`}
                          >
                            {opt.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Tools & Settings Actions */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveSheet('drawing')}
                    className={`min-h-[48px] px-3 rounded-2xl border flex items-center gap-2.5 text-xs font-semibold ${rowSurface}`}
                  >
                    <PenTool size={16} className="text-blue-500 shrink-0" />
                    <span className="truncate">Drawing Tools</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      closeSheet();
                      onOpenIndicators();
                    }}
                    className={`min-h-[48px] px-3 rounded-2xl border flex items-center gap-2.5 text-xs font-semibold ${rowSurface}`}
                  >
                    <Activity size={16} className="text-blue-500 shrink-0" />
                    <span className="truncate">Indicators</span>
                  </button>

                  <button
                    type="button"
                    disabled={!replayActive && !canEnterReplay}
                    onClick={() => {
                      closeSheet();
                      onToggleReplay();
                    }}
                    className={`min-h-[48px] px-3 rounded-2xl border flex items-center gap-2.5 text-xs font-semibold disabled:opacity-40 ${
                      replayActive
                        ? 'bg-amber-500/20 border-amber-500/50 text-amber-500'
                        : rowSurface
                    }`}
                  >
                    <History size={16} className="shrink-0" />
                    <span className="truncate">{replayActive ? 'Exit Replay' : 'Bar Replay'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      closeSheet();
                      onOpenSettings();
                    }}
                    className={`min-h-[48px] px-3 rounded-2xl border flex items-center gap-2.5 text-xs font-semibold ${rowSurface}`}
                  >
                    <Sliders size={16} className="text-blue-500 shrink-0" />
                    <span className="truncate">Chart Settings</span>
                  </button>

                  {provider === 'oanda' && hasMoreHistory && !replayActive && (
                    <button
                      type="button"
                      disabled={loadingOlderHistory}
                      onClick={() => {
                        onLoadOlderHistory();
                        closeSheet();
                      }}
                      className={`min-h-[48px] px-3 rounded-2xl border flex items-center gap-2.5 text-xs font-semibold ${rowSurface}`}
                    >
                      <Database size={16} className="text-blue-500 shrink-0" />
                      <span className="truncate">{loadingOlderHistory ? 'Loading...' : 'Load History'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onToggleFullscreen();
                      closeSheet();
                    }}
                    className={`min-h-[48px] px-3 rounded-2xl border flex items-center gap-2.5 text-xs font-semibold ${rowSurface}`}
                  >
                    {isFullscreen ? <Minimize2 size={16} className="shrink-0" /> : <Maximize2 size={16} className="shrink-0" />}
                    <span className="truncate">{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
                  </button>
                </div>

                {/* Theme + Exit Navigation */}
                <div className={`pt-3 border-t flex items-center justify-between gap-2 ${isLight ? 'border-slate-200' : 'border-slate-800'}`}>
                  <div className={`inline-flex items-center gap-2 px-3 min-h-[44px] rounded-xl border ${rowSurface}`}>
                    <span className="text-xs font-semibold">Theme</span>
                    <ThemeToggleButton />
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      closeSheet();
                      onBack();
                    }}
                    className="flex-1 min-h-[44px] px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-500 text-xs font-bold inline-flex items-center justify-center gap-2"
                  >
                    <LogOut size={15} />
                    <span>Exit Charting Page</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};
