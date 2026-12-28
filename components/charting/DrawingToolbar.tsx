import React, { useState } from 'react';
import {
  MousePointer,
  Crosshair,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
  SeparatorVertical,
  TrendingUp,
  MoveUpRight,
  Square,
  GitCommitHorizontal,
  GitFork,
  Type,
  Tag,
  Trash2,
  Eraser,
  Lock,
  Unlock,
  PlayCircle,
  Palette,
  SlidersHorizontal,
  BarChartHorizontal,
} from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import {
  DEFAULT_FIB_EXTENSION_LEVELS,
  DEFAULT_FIB_RETRACEMENT_LEVELS,
  type ChartDrawing,
  type ChartInstrumentSpec,
  type DrawingToolType,
  type FibLevelItem,
} from '../../types/charting';
import { computePositionMetrics } from '../../utils/positionSizingMath';

interface DrawingToolbarProps {
  activeTool: DrawingToolType;
  onSelectTool: (tool: DrawingToolType) => void;
  selectedDrawing: ChartDrawing | null;
  onDeleteSelected: () => void;
  onClearAllDrawings: () => void;
  drawingCount: number;
}

export const TOOL_ITEMS: Array<{
  id: DrawingToolType;
  label: string;
  shortcut: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  accentClass?: string;
}> = [
  { id: 'cursor', label: 'Select / Move', shortcut: 'V', icon: MousePointer },
  { id: 'crosshair', label: 'Crosshair', shortcut: 'C', icon: Crosshair },
  { id: 'long_position', label: 'Long Position (R:R & Size)', shortcut: 'U', icon: ArrowUpRight, accentClass: 'text-emerald-400' },
  { id: 'short_position', label: 'Short Position (R:R & Size)', shortcut: 'D', icon: ArrowDownRight, accentClass: 'text-rose-400' },
  { id: 'horizontal_line', label: 'Horizontal Line', shortcut: 'H', icon: Minus },
  { id: 'vertical_line', label: 'Vertical Line', shortcut: 'L', icon: SeparatorVertical },
  { id: 'trendline', label: 'Trendline', shortcut: 'T', icon: TrendingUp },
  { id: 'ray', label: 'Ray Line', shortcut: 'R', icon: MoveUpRight },
  { id: 'rectangle', label: 'Rectangle Zone', shortcut: 'B', icon: Square },
  { id: 'fib_retracement', label: 'Fib Retracement', shortcut: 'F', icon: GitCommitHorizontal },
  { id: 'fib_extension', label: 'Fib Extension', shortcut: 'E', icon: GitFork },
  { id: 'volume_profile', label: 'Volume Profile (Range)', shortcut: 'W', icon: BarChartHorizontal, accentClass: 'text-cyan-400' },
  { id: 'text', label: 'Text Annotation', shortcut: 'X', icon: Type },
  { id: 'price_label', label: 'Price Label', shortcut: 'P', icon: Tag },
];

export const DrawingToolbar: React.FC<DrawingToolbarProps> = ({
  activeTool,
  onSelectTool,
  selectedDrawing,
  onDeleteSelected,
  onClearAllDrawings,
  drawingCount,
}) => {
  const { theme } = useTheme();
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <aside
      aria-label="Chart Drawing Toolbar"
      className={`w-12 shrink-0 border-r flex flex-col items-center py-2.5 justify-between select-none z-20 transition-colors ${
        theme === 'light'
          ? 'bg-white border-slate-200 text-slate-700 shadow-xs'
          : 'bg-[#0b101b] border-slate-800/80 text-slate-300'
      }`}
    >
      <div className="flex flex-col items-center gap-1 w-full px-1.5 overflow-y-auto no-scrollbar">
        {TOOL_ITEMS.map((item, idx) => {
          const Icon = item.icon;
          const isActive = activeTool === item.id;
          return (
            <React.Fragment key={item.id}>
              {(idx === 2 || idx === 4) && (
                <div className={`w-6 h-px my-1 shrink-0 ${theme === 'light' ? 'bg-slate-200' : 'bg-slate-800'}`} />
              )}
              <button
                type="button"
                onClick={() => onSelectTool(item.id)}
                title={`${item.label} (${item.shortcut})`}
                aria-label={item.label}
                aria-pressed={isActive}
                className={`w-9 h-9 shrink-0 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  isActive
                    ? item.id === 'long_position'
                      ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/30'
                      : item.id === 'short_position'
                        ? 'bg-rose-600 text-white shadow-sm shadow-rose-600/30'
                        : 'bg-blue-600 text-white shadow-sm shadow-blue-600/30'
                    : theme === 'light'
                      ? `${item.accentClass || 'text-slate-600'} hover:text-slate-950 hover:bg-slate-100`
                      : `${item.accentClass || 'text-slate-400'} hover:text-slate-100 hover:bg-slate-800/70`
                }`}
              >
                <Icon size={16} />
              </button>
            </React.Fragment>
          );
        })}
      </div>

      <div className={`flex flex-col items-center gap-1.5 w-full px-1.5 pt-2 border-t relative shrink-0 ${
        theme === 'light' ? 'border-slate-200' : 'border-slate-800/80'
      }`}>
        <button
          type="button"
          onClick={onDeleteSelected}
          disabled={!selectedDrawing}
          title="Delete Selected Drawing (Del)"
          aria-label="Delete Selected Drawing"
          className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
            selectedDrawing
              ? 'text-rose-500 hover:text-rose-600 hover:bg-rose-500/15 cursor-pointer'
              : theme === 'light'
                ? 'text-slate-300 cursor-not-allowed'
                : 'text-slate-700 cursor-not-allowed'
          }`}
        >
          <Trash2 size={15} />
        </button>

        <button
          type="button"
          onClick={() => {
            if (drawingCount === 0) return;
            setConfirmClear((prev) => !prev);
          }}
          disabled={drawingCount === 0}
          title="Clear All Drawings on Symbol"
          aria-label="Clear All Drawings"
          className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
            drawingCount > 0
              ? theme === 'light'
                ? 'text-slate-500 hover:text-amber-600 hover:bg-slate-100 cursor-pointer'
                : 'text-slate-400 hover:text-amber-400 hover:bg-slate-800/70 cursor-pointer'
              : theme === 'light'
                ? 'text-slate-300 cursor-not-allowed'
                : 'text-slate-700 cursor-not-allowed'
          }`}
        >
          <Eraser size={15} />
        </button>

        {confirmClear && (
          <div className={`absolute left-12 bottom-2 z-50 w-52 rounded-xl border p-3 shadow-2xl ${
            theme === 'light' ? 'bg-white border-slate-200 text-slate-800' : 'bg-[#0e1526] border-slate-700/80 text-slate-200'
          }`}>
            <p className="text-xs font-semibold mb-2">
              Clear {drawingCount} drawing{drawingCount === 1 ? '' : 's'} on this chart?
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onClearAllDrawings();
                  setConfirmClear(false);
                }}
                className="flex-1 py-1.5 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
              >
                Clear All
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  theme === 'light' ? 'bg-slate-100 hover:bg-slate-200 text-slate-700' : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                }`}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};

interface SelectedDrawingBarProps {
  drawing: ChartDrawing;
  precision: number;
  instrument: ChartInstrumentSpec | null;
  replayActive?: boolean;
  onSimulatePosition?: (drawing: ChartDrawing) => void;
  onUpdate: (updated: ChartDrawing) => void;
  onDelete: () => void;
}

const SWATCH_COLORS = ['#3b82f6', '#10b981', '#ef4444', '#eab308', '#a855f7', '#06b6d4', '#f97316', '#e2e8f0'];
const TARGET_SWATCHES = ['#10b981', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#eab308'];
const STOP_SWATCHES = ['#ef4444', '#dc2626', '#f97316', '#ec4899', '#9333ea', '#64748b'];

export const SelectedDrawingBar: React.FC<SelectedDrawingBarProps> = ({
  drawing,
  precision,
  instrument,
  replayActive,
  onSimulatePosition,
  onUpdate,
  onDelete,
}) => {
  const { theme } = useTheme();
  const [fibPopoverOpen, setFibPopoverOpen] = useState(false);
  const [colorPopoverOpen, setColorPopoverOpen] = useState(false);
  const [morePopoverOpen, setMorePopoverOpen] = useState(false);
  const [stylePopoverOpen, setStylePopoverOpen] = useState(false);

  const isPosition =
    (drawing.tool === 'long_position' || drawing.tool === 'short_position') && drawing.points.length >= 3;

  if (isPosition) {
    const side = drawing.tool === 'long_position' ? 'LONG' : 'SHORT';
    const entry = drawing.points[0].price;
    const sl = drawing.points[1].price;
    const tp = drawing.points[2].price;
    const targetColor = drawing.targetColor || '#10b981';
    const stopColor = drawing.stopColor || '#ef4444';
    const fillOpacity = typeof drawing.fillOpacity === 'number' ? drawing.fillOpacity : 0.18;
    const showBorder = Boolean(drawing.showBorder);

    const cfg = drawing.positionConfig || {
      accountBalance: 10000,
      accountCurrency: 'USD',
      riskMode: 'percent' as const,
      riskPercent: 1,
      riskFixedAmount: 100,
      lotSize: instrument?.lotSize ?? 100000,
      pipPosition: instrument?.pipPosition ?? Math.max(0, precision - 1),
      digits: precision,
    };

    const metrics = computePositionMetrics({
      side,
      entryPrice: entry,
      stopLossPrice: sl,
      takeProfitPrice: tp,
      config: cfg,
      instrument,
    });

    const updatePointPrice = (index: 0 | 1 | 2, val: string) => {
      const parsed = parseFloat(val);
      if (!Number.isFinite(parsed) || parsed <= 0) return;
      const nextPoints = drawing.points.map((pt, i) => (i === index ? { ...pt, price: parsed } : pt));
      onUpdate({ ...drawing, points: nextPoints, updatedAt: Date.now() });
    };

    const updateRiskConfig = (patch: Partial<typeof cfg>) => {
      onUpdate({
        ...drawing,
        positionConfig: { ...cfg, ...patch },
        updatedAt: Date.now(),
      });
    };

    return (
      <div
        className={`absolute top-14 lg:top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-2 py-1 rounded-xl border shadow-xl backdrop-blur-md text-xs max-w-[95%] ${
          theme === 'light'
            ? 'bg-white/95 border-slate-300 text-slate-800 shadow-slate-300/40'
            : 'bg-[#0d1424]/95 border-slate-700/80 text-slate-200'
        }`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span
          className={`font-mono text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded whitespace-nowrap ${
            side === 'LONG' ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400' : 'bg-rose-500/15 text-rose-500 dark:text-rose-400'
          }`}
        >
          {side}
        </span>

        {/* Color Tab Popover */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setColorPopoverOpen((v) => !v);
              setMorePopoverOpen(false);
            }}
            title="Change Target & Stop colors, opacity, and borders"
            className={`inline-flex items-center gap-1.5 min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
              colorPopoverOpen
                ? 'bg-blue-600/15 border-blue-500/50 text-blue-600 dark:text-blue-300'
                : theme === 'light'
                  ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
            }`}
          >
            <div className="flex items-center -space-x-1">
              <span className="w-2.5 h-2.5 rounded-full border border-black/40" style={{ backgroundColor: targetColor }} />
              <span className="w-2.5 h-2.5 rounded-full border border-black/40" style={{ backgroundColor: stopColor }} />
            </div>
            <Palette size={12} className="text-blue-500 dark:text-blue-400" />
            <span>Color</span>
          </button>

          {colorPopoverOpen && (
            <div
              className={`fixed sm:absolute left-1/2 sm:left-0 -translate-x-1/2 sm:translate-x-0 top-24 sm:top-9 w-[min(18rem,calc(100vw-1.5rem))] rounded-xl border p-3 shadow-2xl space-y-3 z-50 text-xs ${
                theme === 'light'
                  ? 'bg-white border-slate-200 text-slate-800 shadow-slate-300/60'
                  : 'bg-[#0d1424] border-slate-700 text-slate-100'
              }`}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-500/25">
                <span className="font-bold text-[11px] uppercase tracking-wider">Position Colors</span>
                <button
                  type="button"
                  onClick={() => setColorPopoverOpen(false)}
                  className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[11px] flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: targetColor }} />
                    Take Profit (Target)
                  </span>
                  <input
                    type="color"
                    value={targetColor}
                    onChange={(e) => onUpdate({ ...drawing, targetColor: e.target.value, updatedAt: Date.now() })}
                    className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  {TARGET_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdate({ ...drawing, targetColor: c, updatedAt: Date.now() })}
                      className={`w-6 h-6 rounded-full border transition-transform cursor-pointer ${
                        targetColor === c ? 'border-white scale-110 ring-2 ring-emerald-500/50' : 'border-black/30 hover:scale-105'
                      }`}
                      style={{ backgroundColor: c }}
                      aria-label={`Target color ${c}`}
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[11px] flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: stopColor }} />
                    Stop Loss (Risk)
                  </span>
                  <input
                    type="color"
                    value={stopColor}
                    onChange={(e) => onUpdate({ ...drawing, stopColor: e.target.value, updatedAt: Date.now() })}
                    className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  {STOP_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdate({ ...drawing, stopColor: c, updatedAt: Date.now() })}
                      className={`w-6 h-6 rounded-full border transition-transform cursor-pointer ${
                        stopColor === c ? 'border-white scale-110 ring-2 ring-rose-500/50' : 'border-black/30 hover:scale-105'
                      }`}
                      style={{ backgroundColor: c }}
                      aria-label={`Stop color ${c}`}
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="font-semibold text-[11px] block">Zone Opacity</span>
                <div className="flex items-center gap-1">
                  {[0.1, 0.18, 0.25, 0.35, 0.5].map((op) => (
                    <button
                      key={op}
                      type="button"
                      onClick={() => onUpdate({ ...drawing, fillOpacity: op, updatedAt: Date.now() })}
                      className={`flex-1 py-1.5 rounded text-[10px] font-mono font-semibold cursor-pointer ${
                        fillOpacity === op
                          ? 'bg-blue-600 text-white'
                          : theme === 'light'
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {Math.round(op * 100)}%
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between cursor-pointer pt-1.5 border-t border-slate-500/25 text-[11px]">
                <span>Show Borderlines</span>
                <input
                  type="checkbox"
                  checked={showBorder}
                  onChange={(e) => onUpdate({ ...drawing, showBorder: e.target.checked, updatedAt: Date.now() })}
                  className="w-4 h-4 accent-blue-500 cursor-pointer"
                />
              </label>
            </div>
          )}
        </div>

        {/* More Popover (Entry, SL, TP, Balance, Risk%, Lock, Sim Trade) */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setMorePopoverOpen((v) => !v);
              setColorPopoverOpen(false);
            }}
            className={`inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
              morePopoverOpen
                ? 'bg-blue-600/15 border-blue-500/50 text-blue-600 dark:text-blue-300'
                : theme === 'light'
                  ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
            }`}
          >
            <SlidersHorizontal size={12} />
            <span>More</span>
          </button>

          {morePopoverOpen && (
            <div
              className={`fixed sm:absolute left-1/2 sm:left-auto sm:right-0 -translate-x-1/2 sm:translate-x-0 top-24 sm:top-9 w-[min(19rem,calc(100vw-1.5rem))] rounded-xl border p-3 shadow-2xl space-y-3 z-50 text-xs ${
                theme === 'light'
                  ? 'bg-white border-slate-200 text-slate-800 shadow-slate-300/60'
                  : 'bg-[#0d1424] border-slate-700 text-slate-100'
              }`}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-500/25">
                <span className="font-bold text-[11px] uppercase tracking-wider">{side} Levels &amp; Risk</span>
                <button
                  type="button"
                  onClick={() => setMorePopoverOpen(false)}
                  className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-2">
                <label className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-slate-500 dark:text-slate-400">Entry Price</span>
                  <input
                    type="number"
                    step="any"
                    value={Number(entry.toFixed(precision))}
                    onChange={(e) => updatePointPrice(0, e.target.value)}
                    className={`w-28 !px-2 !py-1.5 !text-base sm:!text-xs font-mono tabular-nums !rounded-lg border ${
                      theme === 'light' ? '!bg-slate-50 !border-slate-300 text-slate-900' : '!bg-slate-900 !border-slate-700 text-white'
                    }`}
                  />
                </label>

                <label className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-rose-500 dark:text-rose-400">Stop Loss (SL)</span>
                  <input
                    type="number"
                    step="any"
                    value={Number(sl.toFixed(precision))}
                    onChange={(e) => updatePointPrice(1, e.target.value)}
                    className={`w-28 !px-2 !py-1.5 !text-base sm:!text-xs font-mono tabular-nums !rounded-lg border ${
                      theme === 'light' ? '!bg-rose-50/80 !border-rose-200 text-rose-900' : '!bg-slate-900 !border-slate-700 text-rose-200'
                    }`}
                  />
                </label>

                <label className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-emerald-500 dark:text-emerald-400">Take Profit (TP)</span>
                  <input
                    type="number"
                    step="any"
                    value={Number(tp.toFixed(precision))}
                    onChange={(e) => updatePointPrice(2, e.target.value)}
                    className={`w-28 !px-2 !py-1.5 !text-base sm:!text-xs font-mono tabular-nums !rounded-lg border ${
                      theme === 'light' ? '!bg-emerald-50/80 !border-emerald-200 text-emerald-900' : '!bg-slate-900 !border-slate-700 text-emerald-200'
                    }`}
                  />
                </label>
              </div>

              <div className="pt-2 border-t border-slate-500/25 grid grid-cols-2 gap-2">
                <label className="space-y-1 text-[10px]">
                  <span className="text-slate-500 dark:text-slate-400 font-semibold block">Balance</span>
                  <input
                    type="number"
                    min="10"
                    step="100"
                    value={cfg.accountBalance}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v) && v > 0) updateRiskConfig({ accountBalance: v });
                    }}
                    className={`w-full !px-2 !py-1.5 !text-base sm:!text-xs font-mono tabular-nums !rounded-lg border ${
                      theme === 'light' ? '!bg-slate-50 !border-slate-300 text-slate-900' : '!bg-slate-900 !border-slate-700 text-white'
                    }`}
                  />
                </label>

                <label className="space-y-1 text-[10px]">
                  <span className="text-slate-500 dark:text-slate-400 font-semibold block">Risk %</span>
                  <input
                    type="number"
                    min="0.1"
                    max="50"
                    step="0.25"
                    value={cfg.riskPercent}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v) && v > 0) updateRiskConfig({ riskMode: 'percent', riskPercent: v });
                    }}
                    className={`w-full !px-2 !py-1.5 !text-base sm:!text-xs font-mono tabular-nums !rounded-lg border ${
                      theme === 'light' ? '!bg-slate-50 !border-slate-300 text-slate-900' : '!bg-slate-900 !border-slate-700 text-white'
                    }`}
                  />
                </label>
              </div>

              <div className={`flex items-center justify-between font-mono text-[10px] tabular-nums px-2.5 py-1.5 rounded-lg border ${
                theme === 'light' ? 'bg-slate-100 border-slate-200 text-slate-800' : 'bg-slate-900/90 border-slate-800 text-slate-200'
              }`}>
                <span className="font-bold">{metrics.lots.toFixed(2)} lots</span>
                <span className="text-blue-500 font-bold">{metrics.riskRewardRatio.toFixed(2)}R</span>
                <span className="text-emerald-500 font-semibold">+{metrics.potentialProfit.toFixed(2)}</span>
                <span className="text-rose-500 font-semibold">{metrics.potentialLoss.toFixed(2)}</span>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onUpdate({ ...drawing, locked: !drawing.locked, updatedAt: Date.now() })}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                    drawing.locked
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-500'
                      : theme === 'light'
                        ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700'
                        : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                  }`}
                >
                  {drawing.locked ? <Lock size={12} /> : <Unlock size={12} />}
                  <span>{drawing.locked ? 'Locked' : 'Lock'}</span>
                </button>

                {replayActive && onSimulatePosition && (
                  <button
                    type="button"
                    onClick={() => {
                      onSimulatePosition(drawing);
                      setMorePopoverOpen(false);
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    <PlayCircle size={12} />
                    <span>Sim Trade</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onDelete}
          title="Delete Position"
          aria-label="Delete Position"
          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/20 cursor-pointer"
        >
          <Trash2 size={14} />
        </button>
      </div>
    );
  }

  const isFib = drawing.tool === 'fib_retracement' || drawing.tool === 'fib_extension';
  const defaultFib =
    drawing.tool === 'fib_extension' ? DEFAULT_FIB_EXTENSION_LEVELS : DEFAULT_FIB_RETRACEMENT_LEVELS;
  const activeFibLevels: FibLevelItem[] =
    drawing.fibLevels && drawing.fibLevels.length > 0 ? drawing.fibLevels : defaultFib;

  const toggleFibRatio = (ratio: number) => {
    const updatedLevels = activeFibLevels.map((lvl) =>
      lvl.ratio === ratio ? { ...lvl, enabled: !lvl.enabled } : lvl
    );
    onUpdate({ ...drawing, fibLevels: updatedLevels, updatedAt: Date.now() });
  };

  return (
    <div
      className={`absolute top-14 lg:top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-2.5 py-1 rounded-xl border shadow-xl backdrop-blur-md text-xs max-w-[95%] ${
        theme === 'light'
          ? 'bg-white/95 border-slate-300 text-slate-800 shadow-slate-300/40'
          : 'bg-[#0d1424]/95 border-slate-700/80 text-slate-200'
      }`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-blue-500 dark:text-blue-400 pr-1.5 border-r border-slate-500/25 whitespace-nowrap">
        {drawing.tool.replace('_', ' ')}
      </span>

      {/* Hidden Color / Thickness / Line Style / Fib / Text Popover */}
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            setStylePopoverOpen((v) => !v);
            setFibPopoverOpen(false);
          }}
          title="Style, color, thickness, and options"
          aria-label="Drawing style options"
          className={`inline-flex items-center gap-1.5 min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
            stylePopoverOpen
              ? 'bg-blue-600/15 border-blue-500/50 text-blue-600 dark:text-blue-300'
              : theme === 'light'
                ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
          }`}
        >
          <span
            className="w-2.5 h-2.5 rounded-full border border-black/30 shrink-0"
            style={{ backgroundColor: drawing.color }}
          />
          <SlidersHorizontal size={12} />
          <span>Style</span>
        </button>

        {stylePopoverOpen && (
          <div
            className={`fixed sm:absolute left-1/2 sm:left-0 -translate-x-1/2 sm:translate-x-0 top-24 sm:top-9 w-[min(17.5rem,calc(100vw-1.5rem))] rounded-xl border p-3 shadow-2xl space-y-3 z-50 text-xs ${
              theme === 'light'
                ? 'bg-white border-slate-200 text-slate-800 shadow-slate-300/60'
                : 'bg-[#0d1424] border-slate-700 text-slate-100'
            }`}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-1.5 border-b border-slate-500/25">
              <span className="font-bold text-[11px] uppercase tracking-wider">Drawing Style</span>
              <button
                type="button"
                onClick={() => setStylePopoverOpen(false)}
                className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Color Swatches */}
            <div className="space-y-1.5">
              <span className="font-semibold text-[11px] block">Color</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {SWATCH_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => onUpdate({ ...drawing, color: c, updatedAt: Date.now() })}
                    className={`w-6 h-6 rounded-full border transition-transform cursor-pointer ${
                      drawing.color === c ? 'border-white scale-110 ring-2 ring-blue-500/50' : 'border-black/30 hover:scale-105'
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`Color ${c}`}
                  />
                ))}
              </div>
            </div>

            {/* Thickness (px) */}
            <div className="space-y-1.5">
              <span className="font-semibold text-[11px] block">Thickness</span>
              <div className="flex items-center gap-1.5">
                {[1, 2, 3].map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onUpdate({ ...drawing, lineWidth: w, updatedAt: Date.now() })}
                    className={`flex-1 py-1.5 rounded-lg font-mono text-[11px] font-semibold cursor-pointer ${
                      drawing.lineWidth === w
                        ? 'bg-blue-600 text-white'
                        : theme === 'light'
                          ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          : 'bg-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {w}px
                  </button>
                ))}
              </div>
            </div>

            {/* Line Style */}
            <div className="space-y-1.5">
              <span className="font-semibold text-[11px] block">Line Style</span>
              <div className="flex items-center gap-1.5">
                {(['solid', 'dashed', 'dotted'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => onUpdate({ ...drawing, lineStyle: st, updatedAt: Date.now() })}
                    className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold capitalize cursor-pointer ${
                      drawing.lineStyle === st
                        ? 'bg-blue-600 text-white'
                        : theme === 'light'
                          ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          : 'bg-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {(drawing.tool === 'text' || drawing.tool === 'price_label' || drawing.tool === 'horizontal_line') && (
              <div className="space-y-1.5 pt-1.5 border-t border-slate-500/25">
                <span className="font-semibold text-[11px] block">Label</span>
                <input
                  type="text"
                  value={drawing.text || ''}
                  onChange={(e) => onUpdate({ ...drawing, text: e.target.value, updatedAt: Date.now() })}
                  placeholder="Annotation label..."
                  className={`w-full !px-2.5 !py-1.5 !text-base sm:!text-xs !rounded-lg border ${
                    theme === 'light'
                      ? '!bg-slate-50 !border-slate-300 text-slate-900'
                      : '!bg-slate-900 !border-slate-700 text-white'
                  }`}
                />
              </div>
            )}

            {isFib && (
              <div className="space-y-1.5 pt-1.5 border-t border-slate-500/25">
                <button
                  type="button"
                  onClick={() => setFibPopoverOpen((v) => !v)}
                  className={`w-full py-1.5 px-2.5 rounded-lg text-[11px] font-semibold text-left flex items-center justify-between cursor-pointer ${
                    theme === 'light'
                      ? 'bg-slate-100 hover:bg-slate-200 text-blue-700'
                      : 'bg-slate-800 hover:bg-slate-700 text-blue-300'
                  }`}
                >
                  <span>Fib Ratio Levels</span>
                  <span>{fibPopoverOpen ? '▾' : '▸'}</span>
                </button>
                {fibPopoverOpen && (
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    {activeFibLevels.map((lvl) => (
                      <label
                        key={lvl.ratio}
                        className="flex items-center gap-1.5 text-xs font-mono cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={lvl.enabled}
                          onChange={() => toggleFibRatio(lvl.ratio)}
                          className="accent-blue-500"
                        />
                        <span>{lvl.ratio}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => onUpdate({ ...drawing, locked: !drawing.locked, updatedAt: Date.now() })}
              className={`w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                drawing.locked
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-500'
                  : theme === 'light'
                    ? 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700'
                    : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
              }`}
            >
              {drawing.locked ? <Lock size={12} /> : <Unlock size={12} />}
              <span>{drawing.locked ? 'Locked' : 'Lock Position'}</span>
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onDelete}
        title="Delete Drawing"
        aria-label="Delete Drawing"
        className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/20 cursor-pointer"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
};
