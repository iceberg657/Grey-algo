import type { ChartCandle, ChartHistoricalTick, SimulatedReplayTrade } from '../types/charting';

export interface ReplayBacktestStats {
  totalTrades: number;
  closedTrades: number;
  openTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnl: number;
  returnPct: number;
  profitFactor: number | null;
  maxDrawdownAbs: number;
  maxDrawdownPct: number;
  avgRMultiple: number;
  currentEquity: number;
}

export function computeTradePnl(
  trade: SimulatedReplayTrade,
  exitPrice: number
): { pnl: number; rMultiple: number } {
  const diff = trade.side === 'LONG' ? exitPrice - trade.entryPrice : trade.entryPrice - exitPrice;
  const pnl = diff * trade.lots * trade.lotSize * trade.quoteToAccountRate;
  const rMultiple = trade.riskAmount > 1e-8 ? pnl / trade.riskAmount : 0;
  return {
    pnl: Number(pnl.toFixed(2)),
    rMultiple: Number(rMultiple.toFixed(2)),
  };
}

/**
 * Advances simulated trades chronologically on a newly revealed replay candle.
 * Uses conservative SL-first ordering if both SL and TP sit inside the same bar range.
 */
export function evaluateSimulatedTradesOnBar(
  trades: SimulatedReplayTrade[],
  bar: ChartCandle
): SimulatedReplayTrade[] {
  return trades.map((t) => {
    if (t.status !== 'OPEN') return t;
    if (bar.time <= t.entryTime) return t;

    if (t.side === 'LONG') {
      const hitSl = bar.low <= t.stopLoss;
      const hitTp = bar.high >= t.takeProfit;
      if (hitSl) {
        const res = computeTradePnl(t, t.stopLoss);
        return {
          ...t,
          status: 'CLOSED_SL',
          exitTime: bar.time,
          exitPrice: t.stopLoss,
          pnl: res.pnl,
          rMultiple: res.rMultiple,
        };
      }
      if (hitTp) {
        const res = computeTradePnl(t, t.takeProfit);
        return {
          ...t,
          status: 'CLOSED_TP',
          exitTime: bar.time,
          exitPrice: t.takeProfit,
          pnl: res.pnl,
          rMultiple: res.rMultiple,
        };
      }
    } else {
      const hitSl = bar.high >= t.stopLoss;
      const hitTp = bar.low <= t.takeProfit;
      if (hitSl) {
        const res = computeTradePnl(t, t.stopLoss);
        return {
          ...t,
          status: 'CLOSED_SL',
          exitTime: bar.time,
          exitPrice: t.stopLoss,
          pnl: res.pnl,
          rMultiple: res.rMultiple,
        };
      }
      if (hitTp) {
        const res = computeTradePnl(t, t.takeProfit);
        return {
          ...t,
          status: 'CLOSED_TP',
          exitTime: bar.time,
          exitPrice: t.takeProfit,
          pnl: res.pnl,
          rMultiple: res.rMultiple,
        };
      }
    }
    return t;
  });
}

/**
 * Evaluates simulated trades on an exact chronological historical tick (Tick Replay Mode).
 */
export function evaluateSimulatedTradesOnTick(
  trades: SimulatedReplayTrade[],
  tick: ChartHistoricalTick
): SimulatedReplayTrade[] {
  const tickSec = Math.floor(tick.timestamp / 1000);
  return trades.map((t) => {
    if (t.status !== 'OPEN') return t;
    if (tickSec < t.entryTime) return t;

    if (t.side === 'LONG') {
      if (tick.price <= t.stopLoss) {
        const res = computeTradePnl(t, t.stopLoss);
        return { ...t, status: 'CLOSED_SL', exitTime: tickSec, exitPrice: t.stopLoss, ...res };
      }
      if (tick.price >= t.takeProfit) {
        const res = computeTradePnl(t, t.takeProfit);
        return { ...t, status: 'CLOSED_TP', exitTime: tickSec, exitPrice: t.takeProfit, ...res };
      }
    } else {
      if (tick.price >= t.stopLoss) {
        const res = computeTradePnl(t, t.stopLoss);
        return { ...t, status: 'CLOSED_SL', exitTime: tickSec, exitPrice: t.stopLoss, ...res };
      }
      if (tick.price <= t.takeProfit) {
        const res = computeTradePnl(t, t.takeProfit);
        return { ...t, status: 'CLOSED_TP', exitTime: tickSec, exitPrice: t.takeProfit, ...res };
      }
    }
    return t;
  });
}

export function computeBacktestStats(
  trades: SimulatedReplayTrade[],
  startingBalance: number,
  markPrice?: number
): ReplayBacktestStats {
  const base = Math.max(1, startingBalance);
  const closed = trades.filter((t) => t.status !== 'OPEN');
  const open = trades.filter((t) => t.status === 'OPEN');

  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let sumR = 0;

  let equity = base;
  let peak = base;
  let maxDdAbs = 0;
  let maxDdPct = 0;

  for (const t of closed) {
    const pnl = t.pnl ?? 0;
    const r = t.rMultiple ?? 0;
    sumR += r;
    if (pnl >= 0) {
      wins += 1;
      grossProfit += pnl;
    } else {
      losses += 1;
      grossLoss += Math.abs(pnl);
    }

    equity += pnl;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDdAbs) {
      maxDdAbs = dd;
      maxDdPct = peak > 0 ? (dd / peak) * 100 : 0;
    }
  }

  let unrealized = 0;
  if (markPrice !== undefined && Number.isFinite(markPrice)) {
    for (const o of open) {
      unrealized += computeTradePnl(o, markPrice).pnl;
    }
  }

  const closedNetPnl = closed.reduce((acc, t) => acc + (t.pnl ?? 0), 0);
  const totalNet = closedNetPnl + unrealized;

  return {
    totalTrades: trades.length,
    closedTrades: closed.length,
    openTrades: open.length,
    wins,
    losses,
    winRatePct: closed.length > 0 ? (wins / closed.length) * 100 : 0,
    netPnl: Number(totalNet.toFixed(2)),
    returnPct: Number(((totalNet / base) * 100).toFixed(2)),
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : null,
    maxDrawdownAbs: Number(maxDdAbs.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    avgRMultiple: closed.length > 0 ? Number((sumR / closed.length).toFixed(2)) : 0,
    currentEquity: Number((base + totalNet).toFixed(2)),
  };
}
