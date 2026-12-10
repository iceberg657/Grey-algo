import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Zap, 
  RotateCw, 
  Layers, 
  Activity, 
  Database, 
  ArrowUpRight, 
  ArrowDownRight, 
  CheckCircle2, 
  Clock, 
  Flame, 
  ShieldCheck, 
  Sparkles, 
  ChevronDown, 
  ChevronUp, 
  Cpu, 
  Radio, 
  BarChart3,
  Sliders,
  Settings,
  RefreshCw,
  TrendingUp,
  TrendingDown
} from 'lucide-react';
import { 
  Level1StreamData, 
  Level2StreamData, 
  MasterStreamFlushResult, 
  flushLevel1Stream, 
  flushLevel2Stream, 
  flushMasterStream, 
  pingLevel2StreamWithRetries,
  normalizeStreamAsset 
} from '../services/sniperDataStreamService';
import { modelHealthService, ModelHealthReport } from '../services/modelHealthService';
import { findSniperModelConfig } from '../services/retryUtils';

interface SniperDataStreamHUDProps {
  currentAsset: string;
  activeModel?: string;
  onFlushComplete?: (result: { level1: Level1StreamData; level2: Level2StreamData }) => void;
  className?: string;
  isAdvancedGranted?: boolean;
}

const WATCHLIST_ASSETS = [
  { id: 'US30', label: 'US30', category: 'Indices' },
  { id: 'NAS100', label: 'NAS100', category: 'Indices' },
  { id: 'SPX500', label: 'SPX500', category: 'Indices' },
  { id: 'EURUSD', label: 'EUR/USD', category: 'Forex' },
  { id: 'GBPUSD', label: 'GBP/USD', category: 'Forex' },
  { id: 'XAUUSD', label: 'GOLD (XAU)', category: 'Metals' },
  { id: 'BTCUSD', label: 'BTC/USD', category: 'Crypto' },
  { id: 'R_75', label: 'Vol 75', category: 'Synthetics' }
];

export const SniperDataStreamHUD: React.FC<SniperDataStreamHUDProps> = ({
  currentAsset,
  activeModel = 'gemini-4-hydrogen',
  onFlushComplete,
  className = '',
  isAdvancedGranted = true
}) => {
  const [selectedAsset, setSelectedAsset] = useState<string>(() => normalizeStreamAsset(currentAsset || 'US30'));
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [isFlushingL1, setIsFlushingL1] = useState<boolean>(false);
  const [isFlushingL2, setIsFlushingL2] = useState<boolean>(false);
  const [isFlushingMaster, setIsFlushingMaster] = useState<boolean>(false);
  
  const [l1Data, setL1Data] = useState<Level1StreamData | null>(null);
  const [l2Data, setL2Data] = useState<Level2StreamData | null>(null);
  const [lastMasterFlush, setLastMasterFlush] = useState<MasterStreamFlushResult | null>(null);

  // Gemini Model Health & Traffic Hold-Up Monitor
  const [modelHealth, setModelHealth] = useState<ModelHealthReport | null>(() => 
    modelHealthService.getLatestReport(activeModel)
  );
  const [isTesting2K, setIsTesting2K] = useState<boolean>(false);
  
  const [autoFlushInterval, setAutoFlushInterval] = useState<number>(0); // 0 = off, 10 = 10s, 30 = 30s, 60 = 60s
  const [timeUntilNextFlush, setTimeUntilNextFlush] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string>('Streaming engine idle and ready for ingestion.');

  // Subscribe to model health reports & trigger passive probe if needed
  useEffect(() => {
    const unsub = modelHealthService.subscribe((report) => {
      if (!activeModel || !report.model || report.model === activeModel || activeModel.includes(report.model) || report.model.includes(activeModel)) {
        setModelHealth(report);
      }
    });

    if (!modelHealthService.getLatestReport()) {
      modelHealthService.run2KTokenDataTest(activeModel, false).catch(() => {});
    }

    return unsub;
  }, [activeModel]);

  const handleRun2KTest = async () => {
    if (isTesting2K) return;
    setIsTesting2K(true);
    setStatusMessage(`Running 2K token neural pipeline test for ${activeModel}...`);
    try {
      const res = await modelHealthService.run2KTokenDataTest(activeModel, true);
      setModelHealth(res);
      const upperStatus = res.status?.toUpperCase();
      const tp = res.tokensPerSec ?? res.throughput ?? 0;
      if (upperStatus === 'OPTIMAL') {
        setStatusMessage(`Neural pipeline verified: ${res.latencyMs}ms (${tp} tok/s) - zero traffic hold-up.`);
      } else if (upperStatus === 'MODERATE') {
        setStatusMessage(`Neural pipeline stable: ${res.latencyMs}ms (${tp} tok/s).`);
      } else if (upperStatus === 'HOLD_UP' || upperStatus === 'CONGESTED') {
        setStatusMessage(`Traffic hold-up alert: latency is ${res.latencyMs}ms on ${activeModel}.`);
      } else {
        setStatusMessage(`Model ping status: ${res.summary || 'Pipeline offline'}`);
      }
    } catch (e: any) {
      setStatusMessage(`2K test error: ${e.message || 'Probe failed'}`);
    } finally {
      setIsTesting2K(false);
    }
  };

  // Sync selected asset with external currentAsset prop if it changes
  useEffect(() => {
    if (currentAsset) {
      const norm = normalizeStreamAsset(currentAsset);
      if (norm !== selectedAsset) {
        setSelectedAsset(norm);
      }
    }
  }, [currentAsset]);

  // Initial passive stream probe
  useEffect(() => {
    handleMasterFlush(false);
  }, [selectedAsset]);

  // Auto-flush interval timer
  useEffect(() => {
    if (autoFlushInterval <= 0) {
      setTimeUntilNextFlush(0);
      return;
    }

    setTimeUntilNextFlush(autoFlushInterval);
    const intervalTimer = setInterval(() => {
      setTimeUntilNextFlush((prev) => {
        if (prev <= 1) {
          handleMasterFlush(true);
          return autoFlushInterval;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(intervalTimer);
  }, [autoFlushInterval, selectedAsset]);

  // Flush Level 1 (Top-of-Book BBO + Multi-Timeframe OHLCV)
  const handleFlushL1 = async () => {
    if (isFlushingL1 || isFlushingMaster) return;
    setIsFlushingL1(true);
    setStatusMessage(`Flushing Level 1 top-of-book feed for ${selectedAsset}...`);
    try {
      const res = await flushLevel1Stream(selectedAsset);
      setL1Data(res);
      setStatusMessage(`Level 1 flush complete: Ingested ${res.candlesCount.entry} entry bars in ${res.latencyMs}ms.`);
      if (onFlushComplete && l2Data) {
        onFlushComplete({ level1: res, level2: l2Data });
      }
    } catch (e: any) {
      setStatusMessage(`Level 1 flush warning: ${e.message || 'Stream timeout'}`);
    } finally {
      setIsFlushingL1(false);
    }
  };

  // Flush Level 2 (Depth-of-Market + Absorptions with Hold-Up Ping Protocol)
  const handleFlushL2 = async () => {
    if (!isAdvancedGranted) {
      setStatusMessage('Level 2 stream is restricted: Contact administrator for cTrader L2 access.');
      return;
    }
    if (isFlushingL2 || isFlushingMaster) return;
    setIsFlushingL2(true);
    setStatusMessage(`Pinging Level 2 orderbook stream for ${selectedAsset}...`);
    try {
      const { level2, fellBackToL1, attemptsMade } = await pingLevel2StreamWithRetries(selectedAsset, {
        currentPrice: l1Data?.price,
        maxAttempts: 3,
        timeoutPerPingMs: 2000,
        onPingUpdate: (_attempt, _max, msg) => {
          setStatusMessage(msg);
        }
      });
      setL2Data(level2);
      if (fellBackToL1) {
        setStatusMessage(`L2 ping timed out after ${attemptsMade} attempts (2s each) • Switched to Level 1 stream.`);
      } else {
        setStatusMessage(`Level 2 ping acquired: ${level2.depthLevelsCount.bids + level2.depthLevelsCount.asks} DOM levels synced in ${level2.latencyMs}ms.`);
      }
      if (onFlushComplete && l1Data) {
        onFlushComplete({ level1: l1Data, level2 });
      }
    } catch (e: any) {
      setStatusMessage(`Level 2 stream notice: ${e.message || 'Stream fallback applied'}`);
    } finally {
      setIsFlushingL2(false);
    }
  };

  // Master Synchronized Flush (L1 + L2 simultaneous)
  const handleMasterFlush = async (isBackground = false) => {
    if (isFlushingMaster) return;
    if (!isAdvancedGranted) {
      // If L2 is restricted, only flush L1 feed
      return handleFlushL1();
    }
    if (!isBackground) setIsFlushingMaster(true);
    setStatusMessage(`Pumping & Flushing Dual-Level (L1 + L2) streams for ${selectedAsset}...`);
    try {
      const res = await flushMasterStream(selectedAsset);
      setL1Data(res.level1);
      setL2Data(res.level2);
      setLastMasterFlush(res);
      setStatusMessage(`Master Stream Sync OK: Ingested L1 (${res.level1.latencyMs}ms) & L2 DOM (${res.level2.latencyMs}ms) • Total ${res.totalLatencyMs}ms`);
      
      if (onFlushComplete) {
        onFlushComplete({ level1: res.level1, level2: res.level2 });
      }
    } catch (e: any) {
      setStatusMessage(`Master flush error: ${e.message || 'Pipeline failed'}`);
    } finally {
      if (!isBackground) setIsFlushingMaster(false);
    }
  };

  const isFlushing = isFlushingL1 || isFlushingL2 || isFlushingMaster;

  return (
    <div
      id="sniper-data-stream-hud"
      className={`rounded-2xl border border-slate-200 dark:border-slate-800/80 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl shadow-lg transition-all duration-300 overflow-hidden ${className}`}
    >
      {/* Top Banner Header / Trigger Bar */}
      <div className="px-3 py-2 sm:px-3.5 sm:py-2.5 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 dark:border-slate-800/60 bg-gradient-to-r from-slate-50/80 via-emerald-500/[0.02] to-indigo-500/[0.02] dark:from-slate-900/80 dark:via-emerald-950/20 dark:to-indigo-950/20">
        <div className="flex items-center gap-2.5">
          <div className="relative">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-gradient-to-br from-emerald-500/20 to-teal-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-xs">
              <Radio className={`w-3.5 h-3.5 ${isFlushing ? 'animate-spin text-emerald-400' : 'animate-pulse'}`} />
            </div>
            {isFlushing && (
              <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
            )}
          </div>

          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] sm:text-xs font-black uppercase tracking-wider bg-gradient-to-r from-slate-900 to-slate-600 dark:from-white dark:to-slate-300 bg-clip-text text-transparent">
                Data Stream Ingestion & Flush
              </span>
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[8px] font-mono font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                <Activity className="w-2 h-2" />
                L1 + L2 ACTIVE
              </span>
              {lastMasterFlush && (
                <span className="text-[9px] font-mono font-medium text-slate-400">
                  {lastMasterFlush.totalLatencyMs}ms ping
                </span>
              )}
            </div>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-tight mt-0.5">
              {statusMessage}
            </p>
          </div>
        </div>

        {/* Quick Action Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Master Flush Button */}
          <button
            id="btn-master-stream-flush"
            onClick={() => handleMasterFlush(false)}
            disabled={isFlushing}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg sm:rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 disabled:bg-slate-700 text-white text-[11px] font-bold font-mono tracking-wide shadow-sm shadow-emerald-500/20 transition-all cursor-pointer"
            title="Flush and sync both Level 1 and Level 2 streams simultaneously"
          >
            <RotateCw className={`w-3 h-3 ${isFlushingMaster ? 'animate-spin' : ''}`} />
            <span>{isFlushingMaster ? 'FLUSHING...' : 'MASTER FLUSH'}</span>
          </button>

          {/* Expand/Collapse Toggle */}
          <button
            id="btn-toggle-stream-hud-expand"
            onClick={() => setIsExpanded(!isExpanded)}
            className="p-1 rounded-lg sm:rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
            title={isExpanded ? 'Collapse Streaming Console' : 'Expand Streaming Console'}
          >
            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Asset Watchlist Pill Strip */}
      <div className="px-3 py-1.5 border-b border-slate-100 dark:border-slate-800/60 bg-slate-50/50 dark:bg-slate-900/40 flex items-center gap-1 overflow-x-auto no-scrollbar">
        <span className="text-[8px] font-mono font-bold uppercase tracking-widest text-slate-400 shrink-0 mr-1">
          Target:
        </span>
        {WATCHLIST_ASSETS.map((ast) => {
          const isSelected = selectedAsset === normalizeStreamAsset(ast.id);
          return (
            <button
              key={ast.id}
              onClick={() => setSelectedAsset(normalizeStreamAsset(ast.id))}
              className={`px-2 py-0.5 rounded-md text-[9px] font-mono font-bold uppercase tracking-wider transition-all shrink-0 cursor-pointer ${
                isSelected
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                  : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700/60 text-slate-600 dark:text-slate-300 hover:border-emerald-500/40'
              }`}
            >
              {ast.label}
            </button>
          );
        })}
      </div>

      {/* Primary Telemetry Badges (Always Visible Mini-Gauges) */}
      <div className="p-2.5 sm:p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5 bg-white/40 dark:bg-slate-900/40">
        {/* L1 Spot Price */}
        <div className="p-2 rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-950/60 shadow-xs">
          <div className="flex items-center justify-between text-[8px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-0.5">
            <span className="flex items-center gap-1">
              <Zap className="w-2 h-2 text-emerald-500" />
              L1 Spot Price
            </span>
            <span className="text-emerald-500 font-bold">{l1Data?.source || 'Deriv'}</span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-sm sm:text-base font-mono font-black text-slate-900 dark:text-white">
              {typeof l1Data?.price === 'number' ? l1Data.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 5 }) : '---'}
            </span>
            <span className={`text-[9px] font-mono font-bold ${
              (l1Data?.microImbalance || 0) >= 0 ? 'text-emerald-500' : 'text-rose-500'
            }`}>
              {(l1Data?.microImbalance || 0) >= 0 ? '▲' : '▼'} {l1Data?.spreadPips || 0} p
            </span>
          </div>
        </div>

        {/* L1 Velocity & Flow */}
        <div className="p-2 rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-950/60 shadow-xs">
          <div className="flex items-center justify-between text-[8px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-0.5">
            <span className="flex items-center gap-1">
              <Activity className="w-2 h-2 text-teal-500" />
              Tick Velocity
            </span>
            <span className="text-teal-500">{l1Data?.liquidityState || 'NORMAL'}</span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-sm sm:text-base font-mono font-black text-slate-900 dark:text-white">
              {l1Data?.tickVelocity ?? 1.2} <span className="text-[9px] font-normal text-slate-400">tps</span>
            </span>
            <span className="text-[9px] font-mono text-slate-400 font-semibold">
              {l1Data?.candlesCount.entry || 0} bars
            </span>
          </div>
        </div>

        {/* L2 DOM Liquidity Skew */}
        <div className="p-2 rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-950/60 shadow-xs">
          <div className="flex items-center justify-between text-[8px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-0.5">
            <span className="flex items-center gap-1">
              <Layers className="w-2 h-2 text-indigo-500" />
              L2 Orderbook Skew
            </span>
            <span className="text-indigo-500 font-bold">{l2Data?.source || 'cTrader DOM'}</span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className={`text-[11px] sm:text-xs font-mono font-black uppercase ${
              l2Data?.skew === 'BULLISH_SUPPORT' 
                ? 'text-emerald-500' 
                : l2Data?.skew === 'BEARISH_RESISTANCE' 
                ? 'text-rose-500' 
                : 'text-slate-600 dark:text-slate-300'
            }`}>
              {l2Data?.skew ? l2Data.skew.replace('_', ' ') : 'BALANCED'}
            </span>
            <span className="text-[9px] font-mono text-indigo-400 font-bold">
              {l2Data?.imbalanceRatio ?? 1.0}x
            </span>
          </div>
        </div>

        {/* Stream Health & Pipeline Ingestion */}
        <div className="p-2 rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-950/60 shadow-xs">
          <div className="flex items-center justify-between text-[8px] font-mono font-bold uppercase tracking-wider text-slate-400 mb-0.5">
            <span className="flex items-center gap-1">
              <Cpu className="w-2 h-2 text-amber-500" />
              Pipeline Health
            </span>
            <span className="text-emerald-500 font-bold">{lastMasterFlush?.healthScore ?? 98}%</span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-[11px] sm:text-xs font-mono font-black text-emerald-600 dark:text-emerald-400">
              OPTIMAL
            </span>
            <span className="text-[8px] font-mono text-slate-400">
              {l1Data?.flushedAt ? new Date(l1Data.flushedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Ready'}
            </span>
          </div>
        </div>
      </div>

      {/* Real-Time Neural Model Network Traffic & 2K Token Data Flow Strip */}
      <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-800/60 bg-gradient-to-r from-slate-50/90 via-slate-50/40 to-indigo-50/30 dark:from-slate-900/90 dark:via-slate-900/40 dark:to-indigo-950/30 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          {(() => {
            const rawStatus = (modelHealth?.status || '').toUpperCase();
            const isOptimal = rawStatus === 'OPTIMAL';
            const isModerate = rawStatus === 'MODERATE';
            const isHoldUp = rawStatus === 'HOLD_UP' || rawStatus === 'CONGESTED' || modelHealth?.trafficHoldUp;
            const isOffline = rawStatus === 'OFFLINE';

            let dotColor = 'bg-slate-400';
            let badgeBg = 'text-slate-500 bg-slate-100 dark:bg-slate-800';
            let label = 'IDLE';

            if (isOptimal) {
              dotColor = 'bg-emerald-500 shadow-xs shadow-emerald-500/50 animate-pulse';
              badgeBg = 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20';
              label = 'OPTIMAL FLOW (NO HOLD-UP)';
            } else if (isModerate) {
              dotColor = 'bg-amber-500 shadow-xs shadow-amber-500/50';
              badgeBg = 'text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20';
              label = 'MODERATE LATENCY';
            } else if (isHoldUp) {
              dotColor = 'bg-red-500 shadow-xs shadow-red-500/50 animate-ping';
              badgeBg = 'text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/30';
              label = 'DATA FLOW HOLD-UP';
            } else if (isOffline) {
              dotColor = 'bg-rose-600';
              badgeBg = 'text-rose-500 bg-rose-500/10 border border-rose-500/30';
              label = 'OFFLINE / ERROR';
            }

            const throughputVal = modelHealth?.tokensPerSec ?? modelHealth?.throughput ?? (modelHealth?.latencyMs ? Math.round(2048 / (modelHealth.latencyMs / 1000)) : 0);

            return (
              <>
                <div className="flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                  <span className="text-[10px] font-mono font-bold tracking-wider uppercase text-slate-700 dark:text-slate-300">
                    Network Traffic:
                  </span>
                  <span className={`text-[10px] font-mono font-black uppercase px-1.5 py-0.5 rounded ${badgeBg}`}>
                    {label}
                  </span>
                </div>

                {modelHealth && (
                  <div className="flex items-center gap-2 text-[9px] font-mono text-slate-500 dark:text-slate-400">
                    <span>Ping: <strong className="text-slate-800 dark:text-slate-200">{modelHealth.latencyMs ?? 0}ms</strong></span>
                    <span>•</span>
                    <span>Throughput: <strong className="text-slate-800 dark:text-slate-200">{Number(throughputVal || 0).toLocaleString()} tok/s</strong></span>
                    <span>•</span>
                    <span className="text-slate-400 font-mono truncate max-w-[120px]" title={findSniperModelConfig(modelHealth.model || activeModel).label}>
                      {findSniperModelConfig(modelHealth.model || activeModel).label}
                    </span>
                  </div>
                )}
              </>
            );
          })()}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            id="btn-run-2k-test"
            onClick={handleRun2KTest}
            disabled={isTesting2K}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 text-[10px] font-mono font-bold tracking-wider transition-all cursor-pointer disabled:opacity-50"
            title="Execute ~2K token data test to verify neural pipeline speed, check for traffic hold-up, and ensure model is online"
          >
            <Zap className={`w-3 h-3 ${isTesting2K ? 'animate-bounce text-amber-500' : 'text-indigo-500'}`} />
            <span>{isTesting2K ? 'TESTING 2K TOKENS...' : '2K TOKEN DATA TEST'}</span>
          </button>
        </div>
      </div>

      {/* Expanded Control & Diagnostics Console */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="border-t border-slate-200 dark:border-slate-800 p-3 bg-slate-50/70 dark:bg-slate-950/70 space-y-3"
          >
            {/* Split Level 1 vs Level 2 Flush Controllers */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Level 1 Stream Box */}
              <div className="p-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.03] dark:bg-emerald-950/10 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-emerald-500" />
                      <span className="text-[11px] font-black uppercase tracking-wider text-slate-800 dark:text-slate-200">
                        Level 1 Top-of-Book Stream
                      </span>
                    </div>
                    <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                      {l1Data?.latencyMs ?? 0}ms
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed mb-2">
                    Flushes live bid/ask quotes, multi-timeframe OHLCV bar history (M5, M15, H1), spread slippage buffers, and micro-order flow imbalance.
                  </p>

                  <div className="grid grid-cols-2 gap-1.5 text-[9px] font-mono text-slate-600 dark:text-slate-300 mb-2.5 bg-white/60 dark:bg-slate-900/60 p-2 rounded-lg border border-slate-200/50 dark:border-slate-800/50">
                    <div>Bid: <strong className="text-emerald-500">{l1Data?.bid ?? '---'}</strong></div>
                    <div>Ask: <strong className="text-rose-500">{l1Data?.ask ?? '---'}</strong></div>
                    <div>Spread: <strong>{l1Data?.spreadPips ?? 0} pips</strong></div>
                    <div>Imbalance: <strong>{((l1Data?.microImbalance ?? 0) * 100).toFixed(0)}%</strong></div>
                  </div>
                </div>

                <button
                  id="btn-flush-level1"
                  onClick={handleFlushL1}
                  disabled={isFlushing}
                  className="w-full flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-[11px] font-mono font-bold tracking-wider transition-all cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isFlushingL1 ? 'animate-spin' : ''}`} />
                  <span>{isFlushingL1 ? 'FLUSHING L1 FEED...' : 'FORCE FLUSH LEVEL 1 FEED'}</span>
                </button>
              </div>

              {/* Level 2 Stream Box */}
              <div className={`p-2.5 rounded-xl border flex flex-col justify-between transition-all ${
                !isAdvancedGranted
                  ? 'border-slate-300 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/40 opacity-50 grayscale'
                  : 'border-indigo-500/20 bg-indigo-500/[0.03] dark:bg-indigo-950/10'
              }`}>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-1.5">
                      <Layers className={`w-3.5 h-3.5 ${!isAdvancedGranted ? 'text-slate-400' : 'text-indigo-500'}`} />
                      <span className="text-[11px] font-black uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1">
                        Level 2 Depth-of-Market (DOM)
                        {!isAdvancedGranted && <span className="text-[9px] text-amber-500 font-bold">🔒 LOCKED</span>}
                      </span>
                    </div>
                    <span className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-full border ${
                      !isAdvancedGranted
                        ? 'bg-slate-200 dark:bg-slate-800 text-slate-500 border-slate-300 dark:border-slate-700'
                        : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'
                    }`}>
                      {!isAdvancedGranted ? 'RESTRICTED' : `${l2Data?.latencyMs ?? 0}ms`}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed mb-2">
                    {!isAdvancedGranted 
                      ? 'Level 2 Depth-of-Market streaming is restricted by administrator. Contact admin to unlock access.'
                      : 'Flushes cTrader Open API depth levels, order absorption nodes, stop liquidity clusters, and orderbook bid/ask volume ratios.'}
                  </p>

                  <div className="grid grid-cols-2 gap-1.5 text-[9px] font-mono text-slate-600 dark:text-slate-300 mb-2.5 bg-white/60 dark:bg-slate-900/60 p-2 rounded-lg border border-slate-200/50 dark:border-slate-800/50">
                    <div>Bid Depth: <strong className={!isAdvancedGranted ? 'text-slate-400' : 'text-emerald-500'}>{!isAdvancedGranted ? 'Locked' : `${l2Data?.totalBidDepth ?? 0} lots`}</strong></div>
                    <div>Ask Depth: <strong className={!isAdvancedGranted ? 'text-slate-400' : 'text-rose-500'}>{!isAdvancedGranted ? 'Locked' : `${l2Data?.totalAskDepth ?? 0} lots`}</strong></div>
                    <div>DOM Levels: <strong>{!isAdvancedGranted ? 'Locked' : (l2Data ? l2Data.depthLevelsCount.bids + l2Data.depthLevelsCount.asks : 20)}</strong></div>
                    <div>Absorptions: <strong>{!isAdvancedGranted ? 'Locked' : `${l2Data?.absorptions?.length ?? 0} detected`}</strong></div>
                  </div>
                </div>

                <button
                  id="btn-flush-level2"
                  onClick={handleFlushL2}
                  disabled={isFlushing || !isAdvancedGranted}
                  title={!isAdvancedGranted ? 'Level 2 streaming restricted by admin' : undefined}
                  className={`w-full flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-bold tracking-wider transition-all ${
                    !isAdvancedGranted
                      ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border-slate-300 dark:border-slate-700 cursor-not-allowed opacity-60'
                      : 'bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border-indigo-500/30 cursor-pointer'
                  }`}
                >
                  <RefreshCw className={`w-3 h-3 ${isFlushingL2 ? 'animate-spin' : ''}`} />
                  <span>{!isAdvancedGranted ? 'L2 STREAM RESTRICTED (LOCKED)' : isFlushingL2 ? 'FLUSHING L2 DEPTH...' : 'FORCE FLUSH LEVEL 2 DEPTH'}</span>
                </button>
              </div>
            </div>

            {/* Auto-Flush Schedule Configuration */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800/70">
              <div className="flex items-center gap-2">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                <div>
                  <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200 block">
                    Auto-Flush Frequency
                  </span>
                  <span className="text-[9px] text-slate-500">
                    Continuously flushes and ingests fresh Level 1 & Level 2 packets in background
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                {[
                  { label: 'Manual', val: 0 },
                  { label: 'Every 10s', val: 10 },
                  { label: 'Every 30s', val: 30 },
                  { label: 'Every 60s', val: 60 }
                ].map((opt) => (
                  <button
                    key={opt.val}
                    onClick={() => setAutoFlushInterval(opt.val)}
                    className={`px-2 py-0.5 rounded-md text-[9px] font-mono font-bold transition-all cursor-pointer ${
                      autoFlushInterval === opt.val
                        ? 'bg-emerald-500 text-white shadow-xs'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Active Auto-Flush Timer Strip */}
            {autoFlushInterval > 0 && (
              <div className="flex items-center justify-between px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[9px] font-mono text-emerald-600 dark:text-emerald-400">
                <span className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                  Auto-Flush Hot Mode Active: Next flush in <strong>{timeUntilNextFlush}s</strong>
                </span>
                <span>Interval: {autoFlushInterval}s</span>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
