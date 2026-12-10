import React, { useMemo } from 'react';
import { PieChart, Pie, Cell, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Trade } from '../types';

interface PerformanceDashboardProps {
    trades: Trade[];
}

export const PerformanceDashboard: React.FC<PerformanceDashboardProps> = ({ trades }) => {
    const stats = useMemo(() => {
        const completed = trades.filter(t => t.outcome === 'Win' || t.outcome === 'Loss');
        const wins = completed.filter(t => t.outcome === 'Win').length;
        const losses = completed.filter(t => t.outcome === 'Loss').length;
        const winRate = completed.length > 0 ? (wins / completed.length) * 100 : 0;

        const hasDollarPnl = completed.some(t => typeof t.pnl === 'number');
        let grossProfit = 0;
        let grossLoss = 0;
        let cumulativeDollar = 0;
        let cumulativeUnits = 0;

        const chronological = [...completed].reverse();
        const pnlData = chronological.map((t, index) => {
            const tradeDollar = typeof t.pnl === 'number'
                ? t.pnl
                : (t.outcome === 'Win' ? 1 : -1);

            if (typeof t.pnl === 'number') {
                if (t.pnl > 0) grossProfit += t.pnl;
                else if (t.pnl < 0) grossLoss += Math.abs(t.pnl);
                cumulativeDollar += t.pnl;
            }
            cumulativeUnits += (t.outcome === 'Win' ? 1 : -1);

            return {
                name: `#${index + 1} ${t.asset}`,
                pnl: Number((hasDollarPnl ? cumulativeDollar : cumulativeUnits).toFixed(2)),
                outcome: t.outcome
            };
        });

        const netDollarPnl = Number(cumulativeDollar.toFixed(2));
        const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? '∞' : '0.00';

        return {
            wins,
            losses,
            winRate,
            hasDollarPnl,
            netDollarPnl,
            profitFactor,
            pnlData,
            pieData: [
                { name: 'Wins', value: wins, color: '#10b981' },
                { name: 'Losses', value: losses, color: '#ef4444' }
            ]
        };
    }, [trades]);

    const netVal = stats.hasDollarPnl
        ? `${stats.netDollarPnl >= 0 ? '+' : '-'}$${Math.abs(stats.netDollarPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : `${stats.pnlData.length && stats.pnlData[stats.pnlData.length - 1].pnl > 0 ? '+' : ''}${stats.pnlData.length ? stats.pnlData[stats.pnlData.length - 1].pnl : 0}`;

    const isPositive = stats.hasDollarPnl
        ? stats.netDollarPnl >= 0
        : (stats.pnlData.length ? stats.pnlData[stats.pnlData.length - 1].pnl >= 0 : true);

    return (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
            {/* KPI Summary Row */}
            <div className="col-span-1 md:col-span-3 grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
                <div className="liquid-glass p-3.5 sm:p-4 rounded-2xl">
                    <p className="text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400 mb-1">Win Rate</p>
                    <p className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums">{stats.winRate.toFixed(1)}%</p>
                </div>
                <div className="liquid-glass p-3.5 sm:p-4 rounded-2xl">
                    <p className="text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400 mb-1">Closed Trades</p>
                    <p className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums">{stats.wins + stats.losses}</p>
                </div>
                <div className="liquid-glass p-3.5 sm:p-4 rounded-2xl">
                    <p className="text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400 mb-1">Profit Factor</p>
                    <p className="text-xl sm:text-2xl font-black text-emerald-500 tabular-nums">{stats.profitFactor}</p>
                </div>
                <div className="liquid-glass p-3.5 sm:p-4 rounded-2xl">
                    <p className="text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400 mb-1">
                        {stats.hasDollarPnl ? 'Net Profit / Loss' : 'Net PnL (Units)'}
                    </p>
                    <p className={`text-xl sm:text-2xl font-black tabular-nums ${isPositive ? 'text-emerald-500' : 'text-rose-500'}`}>
                        {netVal}
                    </p>
                </div>
            </div>

            {/* Win/Loss Pie Chart */}
            <div className="col-span-1 liquid-glass p-4 rounded-2xl h-56 sm:h-64 flex flex-col">
                <p className="text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400 mb-2">Win / Loss Distribution</p>
                <div className="flex-grow flex items-center justify-center">
                    {stats.wins + stats.losses === 0 ? (
                        <p className="text-slate-400 text-xs font-medium">No closed trades journaled yet</p>
                    ) : (
                        <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                                <Pie
                                    data={stats.pieData}
                                    cx="50%"
                                    cy="50%"
                                    innerRadius={52}
                                    outerRadius={72}
                                    paddingAngle={5}
                                    dataKey="value"
                                >
                                    {stats.pieData.map((entry, index) => (
                                        <Cell key={`cell-${index}`} fill={entry.color} stroke="transparent" />
                                    ))}
                                </Pie>
                                <Tooltip
                                    contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.92)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '10px', color: '#fff', fontSize: '12px' }}
                                    itemStyle={{ color: '#fff' }}
                                />
                            </PieChart>
                        </ResponsiveContainer>
                    )}
                </div>
            </div>

            {/* Equity Curve Line Chart */}
            <div className="col-span-1 md:col-span-2 liquid-glass p-4 rounded-2xl h-56 sm:h-64 flex flex-col">
                <p className="text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400 mb-2">
                    {stats.hasDollarPnl ? 'Cumulative Equity Curve ($)' : 'Cumulative Performance (Units)'}
                </p>
                <div className="flex-grow flex items-center justify-center">
                    {stats.pnlData.length === 0 ? (
                        <p className="text-slate-400 text-xs font-medium">Journal trades with Profit / Loss values to plot your equity curve</p>
                    ) : (
                        <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={stats.pnlData} margin={{ top: 5, right: 16, bottom: 5, left: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.18)" vertical={false} />
                                <XAxis dataKey="name" stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} />
                                <YAxis stroke="#64748b" fontSize={10} tickLine={false} axisLine={false} />
                                <Tooltip
                                    contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.92)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '10px', color: '#fff', fontSize: '12px' }}
                                    itemStyle={{ color: '#fff' }}
                                />
                                <Line
                                    type="monotone"
                                    dataKey="pnl"
                                    stroke="#10b981"
                                    strokeWidth={2.5}
                                    dot={{ fill: '#10b981', strokeWidth: 2, r: 4, stroke: '#fff' }}
                                    activeDot={{ r: 6, strokeWidth: 0 }}
                                />
                            </LineChart>
                        </ResponsiveContainer>
                    )}
                </div>
            </div>
        </div>
    );
};
