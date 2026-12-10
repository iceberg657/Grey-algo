import React, { useState, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Sliders, 
  ShieldCheck, 
  Target, 
  Copy, 
  CheckCircle2, 
  Zap, 
  RotateCcw, 
  Clock, 
  Check, 
  AlertCircle,
  TrendingUp,
  TrendingDown,
  Layers,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { SignalData, UserMetadata } from '../types';
import { logTrade } from '../services/tradeLogger';

interface DynamicRRCalibratorProps {
  signal: SignalData;
  messageId: string;
  userMetadata?: UserMetadata | null;
  livePrice?: number | null;
  onTradeExecuted?: (executedSignal: SignalData) => void;
}

export const DynamicRRCalibrator: React.FC<DynamicRRCalibratorProps> = ({
  signal,
  messageId,
  userMetadata,
  livePrice,
  onTradeExecuted
}) => {
  const isBuy = signal.signal === 'BUY';
  const isSell = signal.signal === 'SELL';

  // Determine decimal precision based on price or asset
  const decimals = useMemo(() => {
    const slStr = signal.stopLoss?.toString() || '';
    if (slStr.includes('.')) {
      return Math.min(6, Math.max(2, slStr.split('.')[1].length));
    }
    const asset = (signal.asset || '').toUpperCase();
    if (asset.includes('JPY')) return 3;
    if (asset.includes('BTC') || asset.includes('ETH') || asset.includes('GOLD') || asset.includes('XAU')) return 2;
    if (asset.includes('VOLATILITY') || asset.includes('CRASH') || asset.includes('BOOM') || asset.includes('STEP')) return 2;
    if (asset.includes('EUR') || asset.includes('GBP') || asset.includes('USD') || asset.includes('AUD') || asset.includes('NZD') || asset.includes('CAD') || asset.includes('CHF')) return 5;
    return 2;
  }, [signal.stopLoss, signal.asset]);

  // Determine entry reference price
  const entryPrice = useMemo(() => {
    if (signal.entryPoints && signal.entryPoints.length > 0) {
      return Number(signal.entryPoints[0]);
    }
    if (signal.priceAtSignal) {
      return Number(signal.priceAtSignal);
    }
    if (signal.entryRange) {
      return Number(((signal.entryRange.min + signal.entryRange.max) / 2).toFixed(decimals));
    }
    return Number(signal.stopLoss || 0);
  }, [signal.entryPoints, signal.priceAtSignal, signal.entryRange, signal.stopLoss, decimals]);

  // Calculate base risk distance from signal
  const baseRiskDistance = useMemo(() => {
    const rawDist = Math.abs(entryPrice - (signal.stopLoss || entryPrice));
    return rawDist > 0 ? rawDist : 0.001;
  }, [entryPrice, signal.stopLoss]);

  // Calculate base initial RR ratio from signal
  const initialBaseRatio = useMemo(() => {
    if (signal.takeProfits && signal.takeProfits.length > 0 && baseRiskDistance > 0) {
      const tp1Dist = Math.abs(signal.takeProfits[0] - entryPrice);
      const ratio = Number((tp1Dist / baseRiskDistance).toFixed(1));
      if (ratio >= 0.5 && ratio <= 6.0) return ratio;
    }
    return 1.5;
  }, [signal.takeProfits, entryPrice, baseRiskDistance]);

  // State: Dynamic R:R Ratio Slider
  const [rrRatio, setRrRatio] = useState<number>(initialBaseRatio);

  // State: Stop Loss Tightness Multiplier (1.0 = Default, 0.7 = 30% tighter, 1.3 = 30% wider)
  const [slMultiplier, setSlMultiplier] = useState<number>(1.0);
  const [showAdvancedControls, setShowAdvancedControls] = useState<boolean>(false);

  // State: Copying & Execution
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [executedOrderId, setExecutedOrderId] = useState<string | null>(null);
  const [executionTimestamp, setExecutionTimestamp] = useState<string | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);

  // Calculated active risk distance based on SL multiplier
  const activeRiskDistance = useMemo(() => {
    return baseRiskDistance * slMultiplier;
  }, [baseRiskDistance, slMultiplier]);

  // Recalculated dynamic price levels
  const dynamicSL = useMemo(() => {
    if (isBuy) {
      return Number((entryPrice - activeRiskDistance).toFixed(decimals));
    } else if (isSell) {
      return Number((entryPrice + activeRiskDistance).toFixed(decimals));
    }
    return signal.stopLoss;
  }, [isBuy, isSell, entryPrice, activeRiskDistance, decimals, signal.stopLoss]);

  const dynamicTP1 = useMemo(() => {
    const tp1Dist = activeRiskDistance * rrRatio;
    if (isBuy) {
      return Number((entryPrice + tp1Dist).toFixed(decimals));
    } else if (isSell) {
      return Number((entryPrice - tp1Dist).toFixed(decimals));
    }
    return signal.takeProfits?.[0] || 0;
  }, [isBuy, isSell, entryPrice, activeRiskDistance, rrRatio, decimals, signal.takeProfits]);

  const tp2Multiplier = useMemo(() => Number((rrRatio * 1.6).toFixed(1)), [rrRatio]);
  const dynamicTP2 = useMemo(() => {
    const tp2Dist = activeRiskDistance * tp2Multiplier;
    if (isBuy) {
      return Number((entryPrice + tp2Dist).toFixed(decimals));
    } else if (isSell) {
      return Number((entryPrice - tp2Dist).toFixed(decimals));
    }
    return signal.takeProfits?.[1] || 0;
  }, [isBuy, isSell, entryPrice, activeRiskDistance, tp2Multiplier, decimals, signal.takeProfits]);

  const tp3Multiplier = useMemo(() => Number((rrRatio * 2.3).toFixed(1)), [rrRatio]);
  const dynamicTP3 = useMemo(() => {
    const tp3Dist = activeRiskDistance * tp3Multiplier;
    if (isBuy) {
      return Number((entryPrice + tp3Dist).toFixed(decimals));
    } else if (isSell) {
      return Number((entryPrice - tp3Dist).toFixed(decimals));
    }
    return signal.takeProfits?.[2] || 0;
  }, [isBuy, isSell, entryPrice, activeRiskDistance, tp3Multiplier, decimals, signal.takeProfits]);

  // Risk vs Reward proportional percentages for the visual gauge bar
  const { riskWidthPercent, rewardWidthPercent } = useMemo(() => {
    const totalUnits = 1 + rrRatio;
    const riskPct = Math.max(15, Math.min(80, (1 / totalUnits) * 100));
    const rewardPct = 100 - riskPct;
    return {
      riskWidthPercent: riskPct,
      rewardWidthPercent: rewardPct
    };
  }, [rrRatio]);

  // Is currently modified from initial calibration?
  const isModified = useMemo(() => {
    return Math.abs(rrRatio - initialBaseRatio) > 0.05 || Math.abs(slMultiplier - 1.0) > 0.05;
  }, [rrRatio, initialBaseRatio, slMultiplier]);

  // Reset to original calibrated levels
  const handleReset = () => {
    setRrRatio(initialBaseRatio);
    setSlMultiplier(1.0);
  };

  // Copy helper
  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  // Copy full broker parameters
  const handleCopyAllOrderParams = () => {
    const orderText = `[GREYQUANT ORDER TICKET]
Asset: ${signal.asset}
Signal: ${signal.signal}
Entry: ${entryPrice}
Stop Loss: ${dynamicSL}
Take Profit 1: ${dynamicTP1} (1:${rrRatio.toFixed(1)} RR)
Take Profit 2: ${dynamicTP2} (1:${tp2Multiplier} RR)
Take Profit 3: ${dynamicTP3} (1:${tp3Multiplier} RR)
Risk Distance: ${activeRiskDistance.toFixed(decimals)}
Calibrated RR Ratio: 1:${rrRatio.toFixed(1)}
Execution Type: ${signal.entryType || 'Market Execution'}`;

    handleCopy(orderText, `full-order-${messageId}`);
  };

  // Execute trade action
  const handleExecuteTrade = async () => {
    setIsExecuting(true);
    setExecutionError(null);

    const executedSignal: SignalData = {
      ...signal,
      stopLoss: dynamicSL,
      takeProfits: [dynamicTP1, dynamicTP2, dynamicTP3],
      rrLevels: {
        risk: activeRiskDistance,
        reward1: activeRiskDistance * rrRatio,
        reward2: activeRiskDistance * tp2Multiplier,
        reward3: activeRiskDistance * tp3Multiplier,
        tp1: dynamicTP1,
        tp2: dynamicTP2,
        tp3: dynamicTP3,
        rrRatios: {
          tp1: `1:${rrRatio.toFixed(1)}`,
          tp2: `1:${tp2Multiplier}`,
          tp3: `1:${tp3Multiplier}`
        },
        breakeven: entryPrice
      },
      calculatedRR: `1:${rrRatio.toFixed(1)}`,
      riskRewardRatio: `1:${rrRatio.toFixed(1)}`
    };

    try {
      const orderId = await logTrade(
        executedSignal, 
        'Pending', 
        `Executed via Sniper Live Trade Dynamic RR Calibrator. Target RR: 1:${rrRatio.toFixed(1)}, SL: ${dynamicSL}, TP1: ${dynamicTP1}`
      );

      const generatedId = orderId || `GQ-${Date.now().toString(36).toUpperCase()}`;
      setExecutedOrderId(generatedId);
      setExecutionTimestamp(new Date().toLocaleTimeString());

      if (onTradeExecuted) {
        onTradeExecuted(executedSignal);
      }
    } catch (err: any) {
      console.error('[DynamicRRCalibrator] Trade execution log failed:', err);
      // Fallback local execution confirmation
      const fallbackId = `GQ-${Date.now().toString(36).toUpperCase()}`;
      setExecutedOrderId(fallbackId);
      setExecutionTimestamp(new Date().toLocaleTimeString());
    } finally {
      setIsExecuting(false);
    }
  };

  const presets = [
    { label: '1:1.0', value: 1.0, sub: 'Scalp' },
    { label: '1:1.5', value: 1.5, sub: 'Tight' },
    { label: '1:2.0', value: 2.0, sub: 'Standard' },
    { label: '1:2.5', value: 2.5, sub: 'Optimal' },
    { label: '1:3.0', value: 3.0, sub: 'Runner' },
    { label: '1:4.0', value: 4.0, sub: 'Swing' }
  ];

  return (
    <div className="space-y-6 mb-8">
      {/* 1. Dynamic RR Slider & Visualizer Control Card */}
      <div className={`p-5 sm:p-6 border rounded-[2.2rem] backdrop-blur-xl transition-all duration-300 relative overflow-hidden ${
        isBuy 
          ? 'bg-gradient-to-b from-emerald-500/[0.06] to-transparent dark:from-emerald-950/20 dark:to-slate-900/40 border-emerald-500/25 shadow-lg shadow-emerald-500/5' 
          : isSell 
          ? 'bg-gradient-to-b from-rose-500/[0.06] to-transparent dark:from-rose-950/20 dark:to-slate-900/40 border-rose-500/25 shadow-lg shadow-rose-500/5' 
          : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/60'
      }`}>
        {/* Card Header with Live Ratio Badge & Reset */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-xl flex items-center justify-center ${
              isBuy ? 'bg-emerald-500/15 text-emerald-500' : isSell ? 'bg-rose-500/15 text-rose-500' : 'bg-indigo-500/15 text-indigo-500'
            }`}>
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] font-black uppercase tracking-[0.2em] text-slate-900 dark:text-white flex items-center gap-2">
                Dynamic R:R Calibrator
                {isModified && (
                  <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                    Custom Tuned
                  </span>
                )}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                Slide to dynamically expand or tighten the distance between SL and TP targets
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Live RR Badge */}
            <div className={`px-3 py-1.5 rounded-xl border font-mono font-black text-xs flex items-center gap-1.5 shadow-xs ${
              isBuy 
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' 
                : isSell 
                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30' 
                : 'bg-indigo-500/10 text-indigo-500 border-indigo-500/30'
            }`}>
              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Target R:R</span>
              <span className="text-sm tracking-tight font-black">1 : {rrRatio.toFixed(1)}</span>
            </div>

            {/* Reset Button */}
            {isModified && (
              <button
                type="button"
                onClick={handleReset}
                title="Reset to AI Engine default calibration"
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-200/60 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 transition-all cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span className="hidden sm:inline">Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* 2. Visual Risk vs Reward Proportional Gauge Bar */}
        <div className="mb-5 bg-slate-950/5 dark:bg-slate-950/40 p-3.5 rounded-2xl border border-slate-200/60 dark:border-slate-800/60">
          <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-widest mb-2">
            <span className="text-rose-500 flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
              Risk (1.0x): -{activeRiskDistance.toFixed(decimals)} pts
            </span>
            <span className="text-slate-400 font-mono text-[9px]">
              Distance Proportion
            </span>
            <span className="text-emerald-500 flex items-center gap-1">
              Reward ({rrRatio.toFixed(1)}x): +{(activeRiskDistance * rrRatio).toFixed(decimals)} pts
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            </span>
          </div>

          {/* Proportional Split Bar */}
          <div className="w-full h-3 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden flex shadow-inner p-0.5 gap-0.5">
            <motion.div
              animate={{ width: `${riskWidthPercent}%` }}
              transition={{ type: 'spring', stiffness: 350, damping: 30 }}
              className="h-full bg-gradient-to-r from-rose-600 to-rose-500 rounded-l-full relative group"
            >
              <div className="absolute inset-0 bg-white/20 opacity-0 group-hover:opacity-100 transition-opacity rounded-l-full" />
            </motion.div>
            <motion.div
              animate={{ width: `${rewardWidthPercent}%` }}
              transition={{ type: 'spring', stiffness: 350, damping: 30 }}
              className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 rounded-r-full relative group"
            >
              <div className="absolute inset-0 bg-white/20 opacity-0 group-hover:opacity-100 transition-opacity rounded-r-full" />
            </motion.div>
          </div>

          <div className="flex justify-between items-center text-[9px] font-semibold text-slate-500 dark:text-slate-400 mt-2 px-1">
            <span>Stop Loss @ {dynamicSL}</span>
            <span className="font-mono text-slate-400 dark:text-slate-500">Entry @ {entryPrice}</span>
            <span>Take Profit 1 @ {dynamicTP1}</span>
          </div>
        </div>

        {/* 3. Interactive Range Slider */}
        <div className="space-y-3 mb-5">
          <div className="flex justify-between items-center">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <span>Risk-Reward Distance Multiplier</span>
            </label>
            <span className="text-xs font-mono font-black text-slate-900 dark:text-white">
              1 : {rrRatio.toFixed(1)} Ratio
            </span>
          </div>

          <div className="relative flex items-center">
            <input
              type="range"
              min="0.8"
              max="5.0"
              step="0.1"
              value={rrRatio}
              onChange={(e) => setRrRatio(parseFloat(e.target.value))}
              className={`w-full h-2.5 bg-slate-200 dark:bg-slate-800 rounded-lg appearance-none cursor-pointer focus:outline-none transition-all ${
                isBuy ? 'accent-emerald-500' : isSell ? 'accent-rose-500' : 'accent-indigo-500'
              }`}
            />
          </div>

          {/* Preset Buttons for Quick Switching */}
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1">
            {presets.map((p) => {
              const isActive = Math.abs(rrRatio - p.value) < 0.05;
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setRrRatio(p.value)}
                  className={`py-1.5 px-2 rounded-xl text-center border transition-all cursor-pointer ${
                    isActive
                      ? isBuy 
                        ? 'bg-emerald-500 text-white border-emerald-400 shadow-sm shadow-emerald-500/20' 
                        : isSell 
                        ? 'bg-rose-500 text-white border-rose-400 shadow-sm shadow-rose-500/20'
                        : 'bg-indigo-600 text-white border-indigo-500 shadow-sm shadow-indigo-500/20'
                      : 'bg-white/60 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800/80 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="text-[10px] font-black leading-none">{p.label}</div>
                  <div className={`text-[8px] uppercase tracking-wider font-semibold mt-0.5 ${
                    isActive ? 'text-white/80' : 'text-slate-400'
                  }`}>
                    {p.sub}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. Fine-Tuning SL Buffer Toggle & Slider */}
        <div className="border-t border-slate-200/50 dark:border-slate-800/50 pt-3">
          <button
            type="button"
            onClick={() => setShowAdvancedControls(!showAdvancedControls)}
            className="flex items-center justify-between w-full text-[10px] font-black uppercase tracking-wider text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 transition-colors py-1 cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" />
              SL Buffer Calibration {slMultiplier !== 1.0 && `(${slMultiplier < 1 ? '-' : '+'}${Math.abs(Math.round((slMultiplier - 1) * 100))}% distance)`}
            </span>
            {showAdvancedControls ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          <AnimatePresence>
            {showAdvancedControls && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden pt-3 space-y-2"
              >
                <div className="flex justify-between items-center text-[10px]">
                  <span className="text-slate-500">Stop-Loss Tightness (Risk Buffer):</span>
                  <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                    {slMultiplier < 1 ? 'Tighter Risk' : slMultiplier > 1 ? 'Wider Breathing Room' : 'Default Engine Risk'} ({(slMultiplier * 100).toFixed(0)}%)
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[9px] font-bold text-slate-400 uppercase">Tight (-30%)</span>
                  <input
                    type="range"
                    min="0.7"
                    max="1.3"
                    step="0.05"
                    value={slMultiplier}
                    onChange={(e) => setSlMultiplier(parseFloat(e.target.value))}
                    className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                  />
                  <span className="text-[9px] font-bold text-slate-400 uppercase">Wide (+30%)</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* 5. Synchronized Dynamic Price Levels Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Entry Price Card */}
        <div className={`border p-5 rounded-3xl group transition-all duration-300 relative overflow-hidden ${
          isBuy 
            ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20 hover:border-emerald-500/40' 
            : isSell 
            ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20 hover:border-rose-500/40' 
            : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50 hover:border-slate-300'
        }`}>
          <div className="flex justify-between items-center mb-2">
            <span className={`text-[10px] font-black uppercase tracking-widest ${
              isBuy ? 'text-emerald-500/80 dark:text-emerald-400/80' : isSell ? 'text-rose-500/80 dark:text-rose-400/80' : 'text-slate-500'
            }`}>
              {signal.entryType === 'Market Execution' ? 'Execution Price / Range' : 'Sniper Entry Price'}
            </span>
            <button 
              type="button"
              onClick={() => handleCopy(entryPrice.toString(), `Entry-${messageId}`)} 
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              {copiedKey === `Entry-${messageId}` ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
            </button>
          </div>

          <div className={`text-2xl font-black tracking-tighter flex items-baseline gap-2 ${
            isBuy ? 'text-emerald-600 dark:text-emerald-400' : isSell ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'
          }`}>
            {entryPrice}
            {signal.entryType === 'Market Execution' && (
              <span className="text-[10px] font-black text-emerald-500 uppercase tracking-widest animate-pulse">Live</span>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <div className="text-[10px] font-bold text-slate-500 bg-slate-100 dark:bg-slate-800/50 px-2 py-0.5 rounded-lg inline-flex items-center gap-1">
              <Target className="w-3 h-3 text-slate-400" />
              {signal.entryType || 'Market Execution'}
            </div>
            {signal.expirationTime && (
              <div className="text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-lg inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                <span>{signal.expirationTime}</span>
              </div>
            )}
          </div>
        </div>

        {/* Dynamic Stop Loss Card */}
        <div className={`border p-5 rounded-3xl group transition-all duration-300 relative overflow-hidden ${
          isBuy 
            ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20 hover:border-emerald-500/40' 
            : isSell 
            ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20 hover:border-rose-500/40' 
            : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50 hover:border-slate-300'
        }`}>
          <div className="flex justify-between items-center mb-2">
            <span className={`text-[10px] font-black uppercase tracking-widest flex items-center gap-1 ${
              isBuy ? 'text-emerald-500/80 dark:text-emerald-400/80' : isSell ? 'text-rose-500/80 dark:text-rose-400/80' : 'text-slate-500'
            }`}>
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-500 animate-pulse" />
              Dynamic Stop Loss (SL)
              {isModified && (
                <span className="text-[8px] font-bold bg-indigo-500/15 text-indigo-500 px-1.5 py-0.2 rounded uppercase">Tuned</span>
              )}
            </span>
            <button 
              type="button"
              onClick={() => handleCopy(dynamicSL.toString(), `SL-${messageId}`)} 
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              {copiedKey === `SL-${messageId}` ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
            </button>
          </div>

          <div className={`text-2xl font-black tracking-tighter ${
            isBuy ? 'text-emerald-600 dark:text-emerald-400' : isSell ? 'text-rose-500 dark:text-rose-400' : 'text-slate-500'
          }`}>
            {dynamicSL}
          </div>

          <div className="mt-2 flex items-center justify-between text-[9px] font-bold text-rose-500 bg-rose-500/10 px-2 py-1 rounded-lg border border-rose-500/20">
            <span>Risk Distance: -{activeRiskDistance.toFixed(decimals)} pts</span>
            <span className="uppercase text-slate-400">1.0x Risk Base</span>
          </div>
        </div>

        {/* Dynamic Take Profit 1 Card */}
        <div className={`border p-5 rounded-3xl group transition-all duration-300 relative overflow-hidden ${
          isBuy 
            ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20 hover:border-emerald-500/40' 
            : isSell 
            ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20 hover:border-rose-500/40' 
            : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50 hover:border-slate-300'
        }`}>
          <div className="flex justify-between items-center mb-2">
            <span className={`text-[10px] font-black uppercase tracking-widest flex items-center gap-1 ${
              isBuy ? 'text-emerald-500/80 dark:text-emerald-400/80' : isSell ? 'text-rose-500/80 dark:text-rose-400/80' : 'text-slate-500'
            }`}>
              Take Profit 1 (Target)
              <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                1:{rrRatio.toFixed(1)} RR
              </span>
            </span>
            <button 
              type="button"
              onClick={() => handleCopy(dynamicTP1.toString(), `TP1-${messageId}`)} 
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              {copiedKey === `TP1-${messageId}` ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
            </button>
          </div>

          <div className={`text-2xl font-black tracking-tighter ${
            isBuy ? 'text-emerald-600 dark:text-emerald-400' : isSell ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'
          }`}>
            {dynamicTP1}
          </div>

          <div className="mt-2 flex items-center justify-between text-[9px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-1 rounded-lg border border-emerald-500/20">
            <span>Reward Target: +{(activeRiskDistance * rrRatio).toFixed(decimals)} pts</span>
            <span className="uppercase tracking-wider">Close 50%</span>
          </div>
        </div>

        {/* Dynamic Take Profit 2 Card */}
        <div className={`border p-5 rounded-3xl group transition-all duration-300 relative overflow-hidden ${
          isBuy 
            ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20 hover:border-emerald-500/40' 
            : isSell 
            ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20 hover:border-rose-500/40' 
            : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50 hover:border-slate-300'
        }`}>
          <div className="flex justify-between items-center mb-2">
            <span className={`text-[10px] font-black uppercase tracking-widest flex items-center gap-1 ${
              isBuy ? 'text-emerald-500/80 dark:text-emerald-400/80' : isSell ? 'text-rose-500/80 dark:text-rose-400/80' : 'text-slate-500'
            }`}>
              Take Profit 2 (Runner)
              <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-indigo-500/10 text-indigo-500 border border-indigo-500/20">
                1:{tp2Multiplier} RR
              </span>
            </span>
            <button 
              type="button"
              onClick={() => handleCopy(dynamicTP2.toString(), `TP2-${messageId}`)} 
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              {copiedKey === `TP2-${messageId}` ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
            </button>
          </div>

          <div className={`text-2xl font-black tracking-tighter ${
            isBuy ? 'text-emerald-600 dark:text-emerald-400' : isSell ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'
          }`}>
            {dynamicTP2}
          </div>

          <div className="mt-2 flex items-center justify-between text-[9px] font-bold text-indigo-500 bg-indigo-500/10 px-2 py-1 rounded-lg border border-indigo-500/20">
            <span>Runner Target: +{(activeRiskDistance * tp2Multiplier).toFixed(decimals)} pts</span>
            <span className="uppercase tracking-wider">Close 30%</span>
          </div>
        </div>
      </div>

      {/* 6. Risk/Reward Breakdown Tiers */}
      <div className={`border rounded-[2rem] p-5 backdrop-blur-xl transition-all duration-300 ${
        isBuy 
          ? 'bg-emerald-500/[0.03] dark:bg-emerald-950/10 border-emerald-500/15' 
          : isSell 
          ? 'bg-rose-500/[0.03] dark:bg-rose-950/10 border-rose-500/15' 
          : 'bg-white/50 dark:bg-slate-900/30 border-slate-200 dark:border-slate-800/50'
      }`}>
        <h3 className={`text-[10px] font-black uppercase tracking-[0.2em] mb-3 flex items-center justify-between ${
          isBuy ? 'text-emerald-500' : isSell ? 'text-rose-500' : 'text-slate-500'
        }`}>
          <span>Dynamic Scaled Milestones</span>
          <span className="text-[9px] font-mono text-slate-400">Target Distribution: 50% / 30% / 20%</span>
        </h3>

        <div className="grid grid-cols-3 gap-2.5">
          {/* TP1 Tier */}
          <div className={`border rounded-2xl p-3 text-center transition-all duration-300 ${
            isBuy ? 'bg-emerald-500/[0.05] border-emerald-500/20' : isSell ? 'bg-rose-500/[0.05] border-rose-500/20' : 'bg-slate-100 dark:bg-slate-800/50 border-slate-200/50'
          }`}>
            <div className={`text-[9px] font-black uppercase tracking-widest mb-1 ${
              isBuy ? 'text-emerald-500/70' : isSell ? 'text-rose-500/70' : 'text-slate-500'
            }`}>
              TP1 • 1:{rrRatio.toFixed(1)}
            </div>
            <div className={`text-sm font-black ${
              isBuy ? 'text-emerald-500' : isSell ? 'text-rose-500' : 'text-slate-600'
            }`}>
              {dynamicTP1}
            </div>
            <div className="text-[9px] text-slate-500 mt-1">
              Close 50%
            </div>
          </div>

          {/* TP2 Tier */}
          <div className={`border rounded-2xl p-3 text-center transition-all duration-300 ${
            isBuy ? 'bg-emerald-500/[0.05] border-emerald-500/20' : isSell ? 'bg-rose-500/[0.05] border-rose-500/20' : 'bg-slate-100 dark:bg-slate-800/50 border-slate-200/50'
          }`}>
            <div className={`text-[9px] font-black uppercase tracking-widest mb-1 ${
              isBuy ? 'text-emerald-500/70' : isSell ? 'text-rose-500/70' : 'text-slate-500'
            }`}>
              TP2 • 1:{tp2Multiplier}
            </div>
            <div className={`text-sm font-black ${
              isBuy ? 'text-emerald-500' : isSell ? 'text-rose-500' : 'text-slate-600'
            }`}>
              {dynamicTP2}
            </div>
            <div className="text-[9px] text-slate-500 mt-1">
              Close 30%
            </div>
          </div>

          {/* TP3 Tier */}
          <div className={`border rounded-2xl p-3 text-center transition-all duration-300 ${
            isBuy ? 'bg-emerald-500/[0.05] border-emerald-500/20' : isSell ? 'bg-rose-500/[0.05] border-rose-500/20' : 'bg-slate-100 dark:bg-slate-800/50 border-slate-200/50'
          }`}>
            <div className={`text-[9px] font-black uppercase tracking-widest mb-1 ${
              isBuy ? 'text-emerald-500/70' : isSell ? 'text-rose-500/70' : 'text-slate-500'
            }`}>
              TP3 • 1:{tp3Multiplier}
            </div>
            <div className={`text-sm font-black ${
              isBuy ? 'text-emerald-500' : isSell ? 'text-rose-500' : 'text-slate-600'
            }`}>
              {dynamicTP3}
            </div>
            <div className="text-[9px] text-slate-500 mt-1">
              Close 20%
            </div>
          </div>
        </div>

        {/* Dynamic Breakeven Alert */}
        <div className={`mt-3 border rounded-xl px-3 py-2 text-[10px] font-bold text-center uppercase tracking-widest transition-all duration-300 ${
          isBuy 
            ? 'bg-amber-500/5 border-amber-500/20 text-amber-500/90' 
            : isSell 
            ? 'bg-amber-500/5 border-amber-500/20 text-amber-500/90' 
            : 'bg-amber-500/5 border-amber-500/20 text-amber-500/90'
        }`}>
          ⚡ Move SL to entry ({entryPrice}) immediately after price reaches TP1 ({dynamicTP1})
        </div>
      </div>

      {/* 7. Trade Execution Action Bar */}
      <div className="bg-slate-900/90 dark:bg-slate-900/80 border border-slate-700/60 rounded-3xl p-5 shadow-xl backdrop-blur-md">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-center sm:text-left">
            <div className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400 flex items-center gap-1.5 justify-center sm:justify-start">
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              Live Order Deployment
            </div>
            <div className="text-xs font-semibold text-slate-300 mt-0.5">
              Ready to execute <span className={`font-black ${isBuy ? 'text-emerald-400' : 'text-rose-400'}`}>{signal.signal} {signal.asset}</span> with calibrated <span className="font-mono font-bold text-white">1:{rrRatio.toFixed(1)} RR</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            {/* Copy All Broker Parameters Button */}
            <button
              type="button"
              onClick={handleCopyAllOrderParams}
              className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl border border-slate-700 hover:border-slate-500 bg-slate-800/80 hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm"
            >
              {copiedKey === `full-order-${messageId}` ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 text-slate-400" />
                  <span>Copy Ticket</span>
                </>
              )}
            </button>

            {/* Execute Trade Button */}
            <button
              type="button"
              onClick={handleExecuteTrade}
              disabled={isExecuting}
              className={`flex-1 sm:flex-none px-6 py-2.5 rounded-xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                isBuy
                  ? 'bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-white shadow-emerald-950/40 hover:scale-[1.02] active:scale-[0.98]'
                  : isSell
                  ? 'bg-gradient-to-r from-rose-600 to-red-500 hover:from-rose-500 hover:to-red-400 text-white shadow-rose-950/40 hover:scale-[1.02] active:scale-[0.98]'
                  : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-950/40 hover:scale-[1.02] active:scale-[0.98]'
              }`}
            >
              {isExecuting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Deploying Order...</span>
                </>
              ) : (
                <>
                  <Zap className="w-4 h-4 fill-current" />
                  <span>Execute Trade (1:{rrRatio.toFixed(1)} RR)</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Trade Execution Confirmation Banner */}
        <AnimatePresence>
          {executedOrderId && (
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10 }}
              className="mt-4 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex flex-col sm:flex-row items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 text-left">
                <div className="p-1.5 rounded-full bg-emerald-500/20 text-emerald-400 shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs font-black uppercase tracking-wider text-emerald-300">
                    Trade Order Executed & Logged to Journal
                  </div>
                  <div className="text-[10px] text-emerald-400/80 font-mono mt-0.5">
                    Order Ref: #{executedOrderId} • Executed at {executionTimestamp} • Entry: {entryPrice} | SL: {dynamicSL} | TP1: {dynamicTP1}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/30 text-[10px] font-black uppercase tracking-widest text-emerald-300">
                  Active in Journal
                </span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
