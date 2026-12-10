import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw, Activity, TrendingUp, BarChart3, Layers, Compass, Radio } from 'lucide-react';
import { flushLevel1Stream } from '../services/sniperDataStreamService';
import {
  TECHNICAL_TIMEFRAMES,
  TechnicalTimeframe,
  TechnicalAnalysisSnapshot,
  MeterSummary,
  SignalAction,
  RatingLabel,
  computeTechnicalSnapshot,
  formatTechnicalPrice
} from '../utils/technicalAnalysisEngine';

interface BlueprintTechnicalTabProps {
  availableAssets: string[];
}

const ASSET_GROUPS: { label: string; assets: string[] }[] = [
  {
    label: 'Global Indices',
    assets: ['US30', 'NAS100', 'SPX500', 'Europe50', 'Germany40', 'France40', 'Japan225', 'Australia200', 'UK100']
  },
  {
    label: 'Forex Majors & Crosses',
    assets: [
      'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD',
      'GBPJPY', 'EURJPY', 'EURGBP', 'GBPCHF', 'AUDNZD', 'AUDCAD', 'AUDCHF',
      'AUDJPY', 'CADCHF', 'CADJPY', 'CHFJPY', 'EURAUD', 'EURCAD', 'EURCHF',
      'EURNZD', 'GBPAUD', 'GBPCAD', 'GBPNZD', 'NZDCAD', 'NZDCHF', 'NZDJPY'
    ]
  },
  {
    label: 'Commodities',
    assets: ['XAUUSD', 'SILVER', 'BRENT', 'WTI']
  },
  {
    label: 'Cryptocurrency',
    assets: ['BTCUSD', 'ETHUSD', 'LTCUSD']
  }
];

function actionTextClass(action: SignalAction): string {
  if (action === 'Buy') return 'text-blue-600 dark:text-blue-400';
  if (action === 'Sell') return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-500 dark:text-slate-400';
}

function ratingTextClass(rating: RatingLabel): string {
  switch (rating) {
    case 'Strong Buy':
      return 'text-sky-500 dark:text-sky-400';
    case 'Buy':
      return 'text-blue-600 dark:text-blue-400';
    case 'Strong Sell':
      return 'text-rose-600 dark:text-rose-400';
    case 'Sell':
      return 'text-red-500 dark:text-red-400';
    default:
      return 'text-slate-700 dark:text-slate-200 midnight:text-slate-100';
  }
}

function polarToCartesian(cx: number, cy: number, radius: number, angleFromTopDeg: number) {
  const rad = ((angleFromTopDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad)
  };
}

function describeArc(cx: number, cy: number, radius: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, radius, startDeg);
  const end = polarToCartesian(cx, cy, radius, endDeg);
  const largeArcFlag = endDeg - startDeg <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

const TechnicalGaugeMeter: React.FC<{ meter: MeterSummary; isFocal?: boolean }> = ({ meter, isFocal = false }) => {
  const cx = 120;
  const cy = 108;
  const radius = 82;

  const segments: { rating: RatingLabel; start: number; end: number; color: string }[] = [
    { rating: 'Strong Sell', start: -86, end: -55, color: '#f43f5e' },
    { rating: 'Sell', start: -50, end: -19, color: '#b91c1c' },
    { rating: 'Neutral', start: -14, end: 14, color: '#94a3b8' },
    { rating: 'Buy', start: 19, end: 50, color: '#2563eb' },
    { rating: 'Strong Buy', start: 55, end: 86, color: '#38bdf8' }
  ];

  return (
    <div
      className={`rounded-2xl border p-5 flex flex-col items-center justify-between transition-colors ${
        isFocal
          ? 'bg-white dark:bg-slate-900/95 midnight:bg-[#08090c] border-slate-300/80 dark:border-slate-700/80 midnight:border-white/15'
          : 'bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10'
      }`}
    >
      <div className="w-full max-w-[236px] flex flex-col items-center">
        <svg viewBox="0 0 240 124" className="w-full h-auto overflow-visible" role="img" aria-label={`${meter.title} gauge reading ${meter.rating}`}>
          {/* 5 Segmented Arcs */}
          {segments.map((seg) => {
            const isActive = meter.rating === seg.rating;
            return (
              <path
                key={seg.rating}
                d={describeArc(cx, cy, radius, seg.start, seg.end)}
                fill="none"
                stroke={seg.color}
                strokeWidth={isActive ? 9 : 7.5}
                strokeLinecap="round"
                opacity={isActive ? 1 : 0.72}
              />
            );
          })}

          {/* Inner Subtle Baseline Guide */}
          <path
            d={describeArc(cx, cy, radius - 11, -84, 84)}
            fill="none"
            stroke="currentColor"
            strokeWidth={1}
            strokeDasharray="2 5"
            className="text-slate-300/70 dark:text-slate-700/80"
          />

          {/* Rotating Tapered Pointer Needle */}
          <g
            style={{
              transform: `rotate(${meter.needleAngle}deg)`,
              transformOrigin: `${cx}px ${cy}px`,
              transition: 'transform 550ms cubic-bezier(0.22, 1, 0.36, 1)'
            }}
          >
            <polygon
              points={`${cx - 3.2},${cy} ${cx + 3.2},${cy} ${cx + 0.8},${cy - 68} ${cx - 0.8},${cy - 68}`}
              className="fill-slate-800 dark:fill-slate-100 midnight:fill-white"
            />
            <circle
              cx={cx}
              cy={cy}
              r={5}
              className="fill-slate-900 dark:fill-slate-100 midnight:fill-white"
            />
          </g>
        </svg>

        <div className="text-center -mt-1">
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide">
            {meter.title}
          </div>
          <div className={`text-xl font-bold tracking-tight mt-0.5 ${ratingTextClass(meter.rating)}`}>
            {meter.rating}
          </div>
        </div>
      </div>

      {/* Sell / Neutral / Buy Tally */}
      <div className="w-full max-w-[244px] mt-4 rounded-xl bg-slate-100/90 dark:bg-slate-800/65 midnight:bg-white/[0.04] border border-slate-200/80 dark:border-slate-700/50 midnight:border-white/10 px-4 py-2.5 grid grid-cols-3 text-center">
        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Sell</div>
          <div className="text-sm font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-0.5">
            {meter.sellCount}
          </div>
        </div>
        <div className="border-x border-slate-200/80 dark:border-slate-700/60 midnight:border-white/10">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Neutral</div>
          <div className="text-sm font-mono font-bold tabular-nums text-slate-700 dark:text-slate-200 mt-0.5">
            {meter.neutralCount}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Buy</div>
          <div className="text-sm font-mono font-bold tabular-nums text-blue-600 dark:text-blue-400 mt-0.5">
            {meter.buyCount}
          </div>
        </div>
      </div>
    </div>
  );
};

export const BlueprintTechnicalTab: React.FC<BlueprintTechnicalTabProps> = ({ availableAssets }) => {
  const [selectedAsset, setSelectedAsset] = useState<string>('XAUUSD');
  const [selectedTf, setSelectedTf] = useState<TechnicalTimeframe>('15m');
  const [pivotMode, setPivotMode] = useState<'classic' | 'fibonacci'>('classic');
  const [autoStream, setAutoStream] = useState<boolean>(true);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<TechnicalAnalysisSnapshot | null>(null);

  const activeRequestId = useRef<number>(0);

  const groupedAssetList = useMemo(() => {
    const known = new Set(ASSET_GROUPS.flatMap(g => g.assets));
    const extra = availableAssets.filter(a => !known.has(a));
    if (extra.length === 0) return ASSET_GROUPS;
    return [...ASSET_GROUPS, { label: 'Other Assets', assets: extra }];
  }, [availableAssets]);

  const fetchL1Technicals = useCallback(
    async (asset: string, tf: TechnicalTimeframe, silent: boolean = false) => {
      const reqId = ++activeRequestId.current;
      const tfConfig = TECHNICAL_TIMEFRAMES.find(t => t.id === tf) || TECHNICAL_TIMEFRAMES[2];

      if (!silent) setIsLoading(true);
      else setIsRefreshing(true);
      setError(null);

      try {
        const l1 = await flushLevel1Stream(asset, {
          granularityEntry: tfConfig.granularitySec,
          granularityConfirm: tfConfig.confirmGranSec,
          granularityHtf: tfConfig.htfGranSec,
          entryCount: tfConfig.candleCount,
          confirmCount: 250,
          htfCount: 250
        }, 'TECHNICALS_PAGE');

        if (reqId !== activeRequestId.current) return;

        if (!l1 || (!l1.candles?.length && (!l1.price || l1.price <= 0))) {
          setError(`Unable to synchronize L1 feed for ${asset} on ${tf}.`);
        } else {
          const computed = computeTechnicalSnapshot(asset, tf, l1);
          setSnapshot(computed);
        }
      } catch (err: any) {
        if (reqId !== activeRequestId.current) return;
        setError(err?.message || `L1 stream interruption for ${asset}`);
      } finally {
        if (reqId === activeRequestId.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    []
  );

  // Initial & selection change fetch
  useEffect(() => {
    fetchL1Technicals(selectedAsset, selectedTf, false);
  }, [selectedAsset, selectedTf, fetchL1Technicals]);

  // Real-time L1 refresh loop when Auto Stream is active
  useEffect(() => {
    if (!autoStream) return;
    const interval = setInterval(() => {
      fetchL1Technicals(selectedAsset, selectedTf, true);
    }, 15000);
    return () => clearInterval(interval);
  }, [autoStream, selectedAsset, selectedTf, fetchL1Technicals]);

  const activePivots = useMemo(() => {
    if (!snapshot) return null;
    return pivotMode === 'classic'
      ? snapshot.supportResistance.classicPivots
      : snapshot.supportResistance.fibonacciPivots;
  }, [snapshot, pivotMode]);

  return (
    <div className="flex flex-col gap-5 w-full pb-12">
      {/* Control Deck: Asset Selector, L1 BBO Price Strip, Timeframe Bar */}
      <section className="rounded-2xl bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10 p-4 flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Left: Asset Picker + Live L1 Quote */}
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-col gap-1">
              <label htmlFor="tech-asset-select" className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Instrument (L1 Stream)
              </label>
              <select
                id="tech-asset-select"
                value={selectedAsset}
                onChange={(e) => setSelectedAsset(e.target.value)}
                className="bg-slate-100 dark:bg-slate-800 midnight:bg-neutral-900 border border-slate-200 dark:border-slate-700 midnight:border-white/15 rounded-xl px-3.5 py-2 text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/50 cursor-pointer min-w-[160px]"
              >
                {groupedAssetList.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.assets.map((asset) => (
                      <option key={asset} value={asset}>
                        {asset}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            {snapshot && (
              <div className="flex flex-wrap items-center gap-5 pl-0 sm:pl-4 sm:border-l border-slate-200 dark:border-slate-800 midnight:border-white/10">
                <div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">L1 Spot</div>
                  <div className="text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatTechnicalPrice(snapshot.livePrice, snapshot.precision)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Bid / Ask</div>
                  <div className="text-xs font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-300 mt-1">
                    {formatTechnicalPrice(snapshot.bid, snapshot.precision)} / {formatTechnicalPrice(snapshot.ask, snapshot.precision)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Spread</div>
                  <div className="text-xs font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-300 mt-1">
                    {snapshot.volumeAnalysis.l1SpreadPips} pips ({snapshot.volumeAnalysis.l1LiquidityState})
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Bars Analyzed</div>
                  <div className="text-xs font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-300 mt-1">
                    {snapshot.candleCount} · {snapshot.source}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right: Live Stream Toggle & Manual Refresh */}
          <div className="flex items-center gap-2.5 self-start lg:self-center">
            <button
              type="button"
              onClick={() => setAutoStream(prev => !prev)}
              className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                autoStream
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                  : 'bg-slate-100 dark:bg-slate-800 midnight:bg-neutral-900 border-slate-200 dark:border-slate-700 midnight:border-white/10 text-slate-600 dark:text-slate-400'
              }`}
              title="Toggle 15-second L1 streaming updates"
            >
              <span className={`w-2 h-2 rounded-full ${autoStream ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
              <Radio size={13} />
              <span>{autoStream ? 'L1 Auto 15s' : 'L1 Paused'}</span>
            </button>

            <button
              type="button"
              onClick={() => fetchL1Technicals(selectedAsset, selectedTf, true)}
              disabled={isLoading || isRefreshing}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Timeframe Segmented Strip (1m to 1M) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 pt-2 border-t border-slate-200/70 dark:border-slate-800/70 midnight:border-white/10 scrollbar-none">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-2 shrink-0">
            Timeframe
          </span>
          {TECHNICAL_TIMEFRAMES.map((tf) => {
            const isActive = selectedTf === tf.id;
            return (
              <button
                key={tf.id}
                type="button"
                onClick={() => setSelectedTf(tf.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800/80 midnight:bg-neutral-900 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {tf.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Error State */}
      {error && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 flex items-center justify-between gap-4 text-sm text-rose-600 dark:text-rose-400">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => fetchL1Technicals(selectedAsset, selectedTf, false)}
            className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 cursor-pointer shrink-0"
          >
            Retry Stream
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {isLoading && !snapshot && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-[245px] rounded-2xl bg-white/80 dark:bg-slate-900/70 midnight:bg-[#050608] border border-slate-200 dark:border-slate-800 midnight:border-white/10 animate-pulse p-6 flex flex-col items-center justify-center gap-3"
            >
              <div className="w-40 h-20 rounded-t-full bg-slate-200 dark:bg-slate-800" />
              <div className="w-28 h-4 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="w-48 h-10 rounded-xl bg-slate-200 dark:bg-slate-800" />
            </div>
          ))}
        </div>
      )}

      {snapshot && (
        <>
          {/* THREE METERS ROW: [1: Oscillators] | [2: Summary] | [3: Moving Averages & Structure] */}
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <TechnicalGaugeMeter meter={snapshot.oscillatorsMeter} />
            <TechnicalGaugeMeter meter={snapshot.summaryMeter} isFocal />
            <TechnicalGaugeMeter meter={snapshot.movingAveragesStructureMeter} />
          </section>

          {/* PILLARS ROW 1: Moving Averages & Structure + Oscillators */}
          <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Pillar 1: Trend — Moving Averages (EMA/SMA 10-200) & Market Structure */}
            <div className="rounded-2xl bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10 p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingUp size={16} className="text-blue-500" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                    Moving Averages & Structure
                  </h2>
                </div>
                <span className={`text-xs font-bold ${ratingTextClass(snapshot.movingAveragesStructureMeter.rating)}`}>
                  {snapshot.movingAveragesStructureMeter.rating}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 midnight:border-white/10 text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-semibold">Period</th>
                      <th className="py-2 px-3 font-semibold text-right">EMA Value</th>
                      <th className="py-2 px-3 font-semibold text-right">EMA Signal</th>
                      <th className="py-2 px-3 font-semibold text-right">SMA Value</th>
                      <th className="py-2 pl-3 font-semibold text-right">SMA Signal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 midnight:divide-white/5">
                    {snapshot.movingAverages.map((row) => (
                      <tr key={row.period} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 midnight:hover:bg-white/[0.02]">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800 dark:text-slate-200">
                          MA ({row.period})
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                          {formatTechnicalPrice(row.emaValue, snapshot.precision)}
                        </td>
                        <td className={`py-2.5 px-3 font-semibold text-right ${row.emaValue !== null ? actionTextClass(row.emaAction) : 'text-slate-400'}`}>
                          {row.emaValue !== null ? row.emaAction : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                          {formatTechnicalPrice(row.smaValue, snapshot.precision)}
                        </td>
                        <td className={`py-2.5 pl-3 font-semibold text-right ${row.smaValue !== null ? actionTextClass(row.smaAction) : 'text-slate-400'}`}>
                          {row.smaValue !== null ? row.smaAction : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Combined Market Structure Alignment Rows */}
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 midnight:border-white/10">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                  Combined Structural Signals
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 midnight:divide-white/5 text-xs">
                  {snapshot.structureSignals.map((sig) => (
                    <div key={sig.name} className="py-2 flex items-center justify-between gap-3">
                      <span className="text-slate-700 dark:text-slate-300 font-medium">{sig.name}</span>
                      <div className="flex items-center gap-4 text-right">
                        <span className="font-mono text-slate-600 dark:text-slate-400">{sig.value}</span>
                        <span className={`font-semibold w-14 text-right ${actionTextClass(sig.action)}`}>{sig.action}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Pillar 2: Oscillators */}
            <div className="rounded-2xl bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10 p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity size={16} className="text-indigo-500" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                    Oscillators
                  </h2>
                </div>
                <span className={`text-xs font-bold ${ratingTextClass(snapshot.oscillatorsMeter.rating)}`}>
                  {snapshot.oscillatorsMeter.rating}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 midnight:border-white/10 text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-semibold">Indicator</th>
                      <th className="py-2 px-3 font-semibold text-right">Value</th>
                      <th className="py-2 pl-3 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 midnight:divide-white/5">
                    {snapshot.oscillators.map((osc) => (
                      <tr key={osc.name} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 midnight:hover:bg-white/[0.02]">
                        <td className="py-2.5 pr-3 font-medium text-slate-800 dark:text-slate-200">
                          {osc.name}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300">
                          {osc.formattedValue}
                        </td>
                        <td className={`py-2.5 pl-3 font-semibold text-right ${actionTextClass(osc.action)}`}>
                          {osc.action}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* PILLARS ROW 2: Volume Analysis | Support & Resistance | Price Action Calculation */}
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Pillar 3: Volume Analysis & L1 Flow */}
            <div className="rounded-2xl bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10 p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BarChart3 size={16} className="text-emerald-500" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                    Volume Analysis
                  </h2>
                </div>
                {snapshot.volumeAnalysis.available ? (
                  <span className={`text-xs font-bold ${actionTextClass(snapshot.volumeAnalysis.overallAction)}`}>
                    {snapshot.volumeAnalysis.overallAction} Flow
                  </span>
                ) : (
                  <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">
                    Unavailable on Feed
                  </span>
                )}
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800/70 midnight:divide-white/5 text-xs">
                {!snapshot.volumeAnalysis.available ? (
                  <>
                    <div className="p-3 my-1 rounded-xl bg-slate-100/60 dark:bg-slate-800/40 border border-slate-200/50 dark:border-slate-700/50 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                      <div className="font-semibold text-slate-700 dark:text-slate-300 mb-0.5">Synthetic Volume Filter Active</div>
                      Volume telemetry is omitted on this feed. Indicators are 100% normalized across 200 EMA trend, RSI/ATR volatility & market structure.
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">L1 Micro Order Imbalance</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        {snapshot.volumeAnalysis.l1MicroImbalancePct >= 0 ? '+' : ''}
                        {snapshot.volumeAnalysis.l1MicroImbalancePct}%
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">L1 Tick Velocity / Bps</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        {snapshot.volumeAnalysis.l1TickVelocity}/s · {snapshot.volumeAnalysis.l1SpreadBps} bps
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">L1 Spread Pips</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        {snapshot.volumeAnalysis.l1SpreadPips.toFixed(1)} pips
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">Relative Volume (RVOL)</span>
                      <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        {snapshot.volumeAnalysis.rvol.toFixed(2)}x
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">OBV Volume Trend</span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-slate-700 dark:text-slate-300">{snapshot.volumeAnalysis.obvDirection}</span>
                        <span className={`font-semibold w-12 text-right ${actionTextClass(snapshot.volumeAnalysis.obvAction)}`}>
                          {snapshot.volumeAnalysis.obvAction}
                        </span>
                      </div>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">Money Flow Index (14)</span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {snapshot.volumeAnalysis.mfi14 !== null ? snapshot.volumeAnalysis.mfi14.toFixed(1) : '—'}
                        </span>
                        <span className={`font-semibold w-12 text-right ${actionTextClass(snapshot.volumeAnalysis.mfiAction)}`}>
                          {snapshot.volumeAnalysis.mfiAction}
                        </span>
                      </div>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">Chaikin Money Flow (20)</span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {snapshot.volumeAnalysis.cmf20 !== null ? snapshot.volumeAnalysis.cmf20.toFixed(3) : '—'}
                        </span>
                        <span className={`font-semibold w-12 text-right ${actionTextClass(snapshot.volumeAnalysis.cmfAction)}`}>
                          {snapshot.volumeAnalysis.cmfAction}
                        </span>
                      </div>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">Session VWAP (Dev %)</span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatTechnicalPrice(snapshot.volumeAnalysis.vwap, snapshot.precision)} (
                          {snapshot.volumeAnalysis.vwapDeviationPct >= 0 ? '+' : ''}
                          {snapshot.volumeAnalysis.vwapDeviationPct}%)
                        </span>
                        <span className={`font-semibold w-12 text-right ${actionTextClass(snapshot.volumeAnalysis.vwapAction)}`}>
                          {snapshot.volumeAnalysis.vwapAction}
                        </span>
                      </div>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">L1 Micro Order Imbalance</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        {snapshot.volumeAnalysis.l1MicroImbalancePct >= 0 ? '+' : ''}
                        {snapshot.volumeAnalysis.l1MicroImbalancePct}%
                      </span>
                    </div>
                    <div className="py-2.5 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400">L1 Tick Velocity / Bps</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        {snapshot.volumeAnalysis.l1TickVelocity}/s · {snapshot.volumeAnalysis.l1SpreadBps} bps
                      </span>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Pillar 4: Support & Resistance */}
            <div className="rounded-2xl bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10 p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers size={16} className="text-amber-500" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                    Support & Resistance
                  </h2>
                </div>
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 midnight:bg-neutral-900 p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setPivotMode('classic')}
                    className={`px-2 py-1 rounded-md transition-colors cursor-pointer ${
                      pivotMode === 'classic'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Classic
                  </button>
                  <button
                    type="button"
                    onClick={() => setPivotMode('fibonacci')}
                    className={`px-2 py-1 rounded-md transition-colors cursor-pointer ${
                      pivotMode === 'fibonacci'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Fibonacci
                  </button>
                </div>
              </div>

              {activePivots && (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 midnight:divide-white/5 text-xs">
                  {[
                    { label: 'R3', val: activePivots.r3, tone: 'text-rose-500 dark:text-rose-400' },
                    { label: 'R2', val: activePivots.r2, tone: 'text-rose-500 dark:text-rose-400' },
                    { label: 'R1', val: activePivots.r1, tone: 'text-rose-500 dark:text-rose-400' },
                    { label: 'Pivot (P)', val: activePivots.pivot, tone: 'text-amber-600 dark:text-amber-400 font-bold' },
                    { label: 'S1', val: activePivots.s1, tone: 'text-blue-600 dark:text-blue-400' },
                    { label: 'S2', val: activePivots.s2, tone: 'text-blue-600 dark:text-blue-400' },
                    { label: 'S3', val: activePivots.s3, tone: 'text-blue-600 dark:text-blue-400' }
                  ].map((lvl) => (
                    <div key={lvl.label} className="py-1.5 flex items-center justify-between">
                      <span className={`font-semibold ${lvl.tone}`}>{lvl.label}</span>
                      <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {formatTechnicalPrice(lvl.val, snapshot.precision)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Structural Swing Levels */}
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 midnight:border-white/10">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                  Nearest Structural Levels
                </div>
                <div className="space-y-1.5 text-xs">
                  {snapshot.supportResistance.resistances.slice(0, 2).map((r) => (
                    <div key={r.label} className="flex items-center justify-between">
                      <span className="text-rose-500 dark:text-rose-400 font-semibold">{r.label}</span>
                      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatTechnicalPrice(r.price, snapshot.precision)}{' '}
                        <span className="text-slate-400">(+{r.distancePct}%)</span>
                      </span>
                    </div>
                  ))}
                  {snapshot.supportResistance.supports.slice(0, 2).map((s) => (
                    <div key={s.label} className="flex items-center justify-between">
                      <span className="text-blue-600 dark:text-blue-400 font-semibold">{s.label}</span>
                      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatTechnicalPrice(s.price, snapshot.precision)}{' '}
                        <span className="text-slate-400">({s.distancePct}%)</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Pillar 5: Price Action Calculation */}
            <div className="rounded-2xl bg-white/90 dark:bg-slate-900/85 midnight:bg-[#050608] border border-slate-200/80 dark:border-slate-800/80 midnight:border-white/10 p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Compass size={16} className="text-sky-500" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                    Price Action Calculation
                  </h2>
                </div>
                <span className={`text-xs font-bold ${actionTextClass(snapshot.priceAction.overallAction)}`}>
                  {snapshot.priceAction.overallAction}
                </span>
              </div>

              {/* Dealing Range Premium / Discount Progress */}
              <div className="rounded-xl bg-slate-100/80 dark:bg-slate-800/50 midnight:bg-white/[0.03] border border-slate-200/70 dark:border-slate-700/50 midnight:border-white/10 p-3">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-500 dark:text-slate-400 font-medium">Dealing Range Zone</span>
                  <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {snapshot.priceAction.zoneLabel} ({snapshot.priceAction.rangePositionPct}%)
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      snapshot.priceAction.rangePositionPct > 55
                        ? 'bg-rose-500'
                        : snapshot.priceAction.rangePositionPct < 45
                        ? 'bg-blue-500'
                        : 'bg-slate-400'
                    }`}
                    style={{ width: `${snapshot.priceAction.rangePositionPct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1.5">
                  <span>Low {formatTechnicalPrice(snapshot.priceAction.dealingRangeLow, snapshot.precision)}</span>
                  <span>Eq {formatTechnicalPrice(snapshot.priceAction.equilibriumMidpoint, snapshot.precision)}</span>
                  <span>High {formatTechnicalPrice(snapshot.priceAction.dealingRangeHigh, snapshot.precision)}</span>
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800/70 midnight:divide-white/5 text-xs">
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">200 EMA Primary Trend</span>
                  <span className={`font-semibold tabular-nums ${
                    snapshot.priceAction.ema200Trend === 'Bullish'
                      ? 'text-blue-600 dark:text-blue-400'
                      : snapshot.priceAction.ema200Trend === 'Bearish'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}>
                    {snapshot.priceAction.ema200Trend || 'Neutral'}
                    {snapshot.priceAction.ema200Value != null && ` (${formatTechnicalPrice(snapshot.priceAction.ema200Value, snapshot.precision)})`}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Swing Regime</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {snapshot.priceAction.swingRegime}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Structure Event</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {snapshot.priceAction.structuralEvent}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Liquidity Sweep</span>
                  <span className={`font-semibold ${
                    snapshot.priceAction.liquiditySweep === 'BSL Sweep'
                      ? 'text-rose-600 dark:text-rose-400'
                      : snapshot.priceAction.liquiditySweep === 'SSL Sweep'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}>
                    {snapshot.priceAction.liquiditySweepLabel || snapshot.priceAction.liquiditySweep || 'None (Orderly Flow)'}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Detected Pattern</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {snapshot.priceAction.detectedPattern}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">ATR (14) Volatility</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                    {formatTechnicalPrice(snapshot.priceAction.atr14, snapshot.precision)} ({snapshot.priceAction.atrPct}%)
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Candle Anatomy (B/U/L)</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {snapshot.priceAction.bodyPct}% / {snapshot.priceAction.upperWickPct}% / {snapshot.priceAction.lowerWickPct}%
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">BOS Triggers (Bull / Bear)</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {formatTechnicalPrice(snapshot.priceAction.bosTriggerBull, snapshot.precision)} /{' '}
                    {formatTechnicalPrice(snapshot.priceAction.bosTriggerBear, snapshot.precision)}
                  </span>
                </div>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
