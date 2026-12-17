import React, { useState } from 'react';
import {
  Play,
  Pause,
  SkipForward,
  SkipBack,
  RotateCcw,
  Crosshair,
  X,
  BarChart3,
  TrendingUp,
  TrendingDown,
  Activity,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import type {
  ReplayGranularityMode,
  ReplaySpeed,
  SimulatedReplayTrade,
} from '../../types/charting';
import type { ReplayBacktestStats } from '../../utils/barReplayEngine';

interface BarReplayControlsProps {
  symbol: string;
  precision: number;
  accountCurrency: string;
  isPlaying: boolean;
  pickStartMode: boolean;
  speed: ReplaySpeed;
  granularityMode: ReplayGranularityMode;
  tickLoading: boolean;
  tickStatusNote: string | null;
  currentIndex: number;
  startIndex: number;
  totalBars: number;
  currentBarTimeSec: number | null;
  currentPrice: number | null;
  trades: SimulatedReplayTrade[];
  stats: ReplayBacktestStats;
  canStepBack: boolean;
  canStepForward: boolean;
  onTogglePickStart: () => void;
  onTogglePlay: () => void;
  onStepForward: () => void;
  onStepBackward: () => void;
  onRestart: () => void;
  onExit: () => void;
  onChangeSpeed: (s: ReplaySpeed) => void;
  onToggleGranularityMode: (mode: ReplayGranularityMode) => void;
  onPlaceSimulatedOrder: (side: 'LONG' | 'SHORT') => void;
  onCloseOpenTrade: (tradeId: string) => void;
  onResetBacktest: () => void;
}

const SPEEDS: ReplaySpeed[] = [0.5, 1, 2, 5, 10, 20];

export const BarReplayControls: React.FC<BarReplayControlsProps> = ({
  symbol,
  precision,
  accountCurrency,
  isPlaying,
  pickStartMode,
  speed,
  granularityMode,
  tickLoading,
  tickStatusNote,
  currentIndex,
  totalBars,
  currentBarTimeSec,
  currentPrice,
  trades,
  stats,
  canStepBack,
  canStepForward,
  onTogglePickStart,
  onTogglePlay,
  onStepForward,
  onStepBackward,
  onRestart,
  onExit,
  onChangeSpeed,
  onToggleGranularityMode,
  onPlaceSimulatedOrder,
  onCloseOpenTrade,
  onResetBacktest,
}) => {
  const [statsDrawerOpen, setStatsDrawerOpen] = useState(false);

  const cursorLabel = currentBarTimeSec
    ? new Date(currentBarTimeSec * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
    : 'Select bar';

  return (
    <div className="shrink-0 bg-[#0d1322] border-t border-amber-500/35 z-30 select-none">
      {/* Optional Expandable Simulated Backtesting Drawer */}
      {statsDrawerOpen && (
        <div className="border-b border-slate-800/80 bg-[#090e18] px-4 py-3 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                Simulated Backtest Ledger (Local Only — Zero Live Orders)
              </span>
              {tickStatusNote && (
                <span className="text-[11px] font-mono text-slate-400">{tickStatusNote}</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onResetBacktest}
                disabled={trades.length === 0}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] text-slate-300 cursor-pointer whitespace-nowrap"
              >
                Clear Trades
              </button>
              <button
                type="button"
                onClick={() => setStatsDrawerOpen(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <ChevronDown size={14} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-2 font-mono text-xs tabular-nums">
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Equity</div>
              <div className="font-bold text-white">
                {stats.currentEquity.toFixed(2)} {accountCurrency}
              </div>
            </div>
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Net P&L</div>
              <div className={`font-bold ${stats.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {stats.netPnl >= 0 ? '+' : ''}
                {stats.netPnl.toFixed(2)} ({stats.returnPct >= 0 ? '+' : ''}
                {stats.returnPct.toFixed(2)}%)
              </div>
            </div>
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Win Rate</div>
              <div className="font-bold text-slate-100">
                {stats.winRatePct.toFixed(1)}% ({stats.wins}W/{stats.losses}L)
              </div>
            </div>
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Profit Factor</div>
              <div className="font-bold text-blue-300">
                {stats.profitFactor === null ? '---' : stats.profitFactor.toFixed(2)}
              </div>
            </div>
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Max Drawdown</div>
              <div className="font-bold text-rose-300">
                -{stats.maxDrawdownAbs.toFixed(2)} ({stats.maxDrawdownPct.toFixed(2)}%)
              </div>
            </div>
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Avg R</div>
              <div className={`font-bold ${stats.avgRMultiple >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {stats.avgRMultiple >= 0 ? '+' : ''}
                {stats.avgRMultiple.toFixed(2)}R
              </div>
            </div>
            <div className="bg-[#0e1526] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Trades</div>
              <div className="font-bold text-slate-200">
                {stats.closedTrades} closed / {stats.openTrades} open
              </div>
            </div>
          </div>

          {trades.length > 0 && (
            <div className="max-h-32 overflow-y-auto rounded-lg border border-slate-800/80 divide-y divide-slate-800/60 font-mono text-[11px] tabular-nums">
              {trades
                .slice()
                .reverse()
                .map((t) => (
                  <div key={t.id} className="px-3 py-1.5 flex items-center justify-between gap-3 bg-[#0b101b]">
                    <div className="flex items-center gap-3">
                      <span
                        className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                          t.side === 'LONG' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {t.side}
                      </span>
                      <span className="text-slate-300">
                        {t.lots.toFixed(2)} lots @ {t.entryPrice.toFixed(precision)}
                      </span>
                      <span className="text-slate-500">
                        SL {t.stopLoss.toFixed(precision)} | TP {t.takeProfit.toFixed(precision)}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span
                        className={
                          t.status === 'OPEN'
                            ? 'text-blue-400'
                            : (t.pnl ?? 0) >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                        }
                      >
                        {t.status === 'OPEN'
                          ? 'OPEN'
                          : `${t.status.replace('CLOSED_', '')} ${(t.pnl ?? 0) >= 0 ? '+' : ''}${(t.pnl ?? 0).toFixed(2)} (${(t.rMultiple ?? 0) >= 0 ? '+' : ''}${(t.rMultiple ?? 0).toFixed(2)}R)`}
                      </span>
                      {t.status === 'OPEN' && (
                        <button
                          type="button"
                          onClick={() => onCloseOpenTrade(t.id)}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] cursor-pointer"
                        >
                          Close @ Market
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* Main Replay Transport Bar */}
      <div className="h-12 px-3 flex items-center justify-between gap-3 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-2 shrink-0">
          <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 font-mono text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
            HISTORICAL REPLAY MODE
          </span>

          <button
            type="button"
            onClick={onTogglePickStart}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
              pickStartMode
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-[#0e1526] hover:bg-slate-800 border-slate-700 text-slate-200'
            }`}
            title="Click a candle on the chart to jump replay start here"
          >
            <Crosshair size={13} />
            <span>{pickStartMode ? 'Click Chart Bar...' : 'Select Start Bar'}</span>
          </button>

          <div className="flex items-center gap-1 bg-[#080b11] p-1 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={onRestart}
              title="Restart Replay to Start Bar"
              className="p-1.5 rounded hover:bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
            >
              <RotateCcw size={13} />
            </button>
            <button
              type="button"
              onClick={onStepBackward}
              disabled={!canStepBack}
              title="Step Back 1 Bar"
              className="p-1.5 rounded hover:bg-slate-800 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer disabled:cursor-not-allowed"
            >
              <SkipBack size={13} />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              disabled={!canStepForward}
              title={isPlaying ? 'Pause Replay' : 'Play Replay'}
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white cursor-pointer flex items-center gap-1 text-xs font-semibold whitespace-nowrap"
            >
              {isPlaying ? <Pause size={13} /> : <Play size={13} />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              onClick={onStepForward}
              disabled={!canStepForward}
              title="Step Forward 1 Bar"
              className="p-1.5 rounded hover:bg-slate-800 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer disabled:cursor-not-allowed"
            >
              <SkipForward size={13} />
            </button>
          </div>

          {/* Speed Selector */}
          <div className="flex items-center gap-0.5 bg-[#080b11] p-1 rounded-lg border border-slate-800">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onChangeSpeed(s)}
                className={`px-1.5 py-0.5 rounded font-mono text-[11px] cursor-pointer whitespace-nowrap ${
                  speed === s ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {s}x
              </button>
            ))}
          </div>

          {/* Granularity Mode: Honest distinction between Candle Replay vs cTrader Tick Data Feed */}
          <button
            type="button"
            onClick={() => onToggleGranularityMode(granularityMode === 'candles' ? 'ticks' : 'candles')}
            title="Toggle between Candle Replay and Historical Tick Data (cTrader Data Feed)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono cursor-pointer whitespace-nowrap ${
              granularityMode === 'ticks'
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#0e1526] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity size={12} />
            <span>{tickLoading ? 'Loading Ticks...' : granularityMode === 'ticks' ? 'Tick Data Mode' : 'Candle Replay'}</span>
          </button>
        </div>

        {/* Center/Right: Progress + Simulated Orders + Stats Toggle + Exit */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="font-mono text-[11px] tabular-nums text-slate-400 whitespace-nowrap pr-2 border-r border-slate-800">
            <span className="text-slate-200 font-semibold">
              {currentIndex + 1}/{totalBars}
            </span>{' '}
            • {cursorLabel}
            {currentPrice !== null ? ` • ${symbol} ${currentPrice.toFixed(precision)}` : ''}
          </div>

          <button
            type="button"
            onClick={() => onPlaceSimulatedOrder('LONG')}
            disabled={currentPrice === null}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <TrendingUp size={12} />
            <span>Sim Long</span>
          </button>

          <button
            type="button"
            onClick={() => onPlaceSimulatedOrder('SHORT')}
            disabled={currentPrice === null}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600/90 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <TrendingDown size={12} />
            <span>Sim Short</span>
          </button>

          <button
            type="button"
            onClick={() => setStatsDrawerOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0e1526] hover:bg-slate-800 border border-slate-700 text-xs font-mono text-slate-200 cursor-pointer whitespace-nowrap"
          >
            <BarChart3 size={13} className="text-blue-400" />
            <span>
              Stats ({stats.closedTrades}) {stats.netPnl >= 0 ? '+' : ''}
              {stats.netPnl.toFixed(0)}
            </span>
            {statsDrawerOpen ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
          </button>

          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <X size={13} />
            <span>Exit Replay</span>
          </button>
        </div>
      </div>
    </div>
  );
};
