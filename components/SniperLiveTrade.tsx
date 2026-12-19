
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Target, 
  Send, 
  ArrowLeft, 
  TrendingUp, 
  TrendingDown, 
  Zap, 
  Shield, 
  ShieldCheck,
  BarChart3,
  Copy,
  CheckCircle2,
  AlertCircle,
  Activity,
  Lock,
  Clock,
  Moon,
  Sun,
  Trash2,
  User,
  Bot,
  ChevronDown,
  ChevronUp,
  Check,
  Bell,
  BellOff,
  Settings,
  X,
  Save,
  RotateCw,
  Layers,
  Database,
  Eye,
  EyeOff
} from 'lucide-react';
import { QuantEnginePipeline, MarketSeries, MarketBar } from '../utils/advancedExecutionEngines';
import { generateSniperLiveSignal, generateQuantitativeFallbackSignal, formatPrice } from '../services/geminiService';
import { TradingStyle, SignalData, UserMetadata, UserSettings, Ema200FilterSummary } from '../types';
import { SNIPER_MODELS, SNIPER_MODEL_CONFIGS, findSniperModelConfig } from '../services/retryUtils';
import { Loader } from './Loader';
import { TimingCalibrationWidget } from './TimingCalibrationWidget';
import { saveAnalysis } from '../services/historyService';
import {
  clearStoredCTraderTokens,
  isCTraderTokenNearExpiry,
  persistRefreshedCTraderTokens,
  readStoredCTraderAuth,
  refreshCTraderAccessToken,
} from '../services/chartInstrumentCatalog';
import { fetchBiQuoteLevel1Backup } from '../services/sniperDataStreamService';
import { providerRouting } from '../services/providerRoutingService';
import { generateLessonFromTradeLog, getLearnedStrategies } from '../services/learningService';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { analyzeSMC, computeEma200TrendFilter } from '../utils/quantEngine';
import { 
  doc, 
  updateDoc, 
  collection, 
  query as firestoreQuery, 
  orderBy, 
  onSnapshot, 
  addDoc, 
  deleteDoc, 
  getDocs, 
  writeBatch,
  setDoc,
  limitToLast
} from 'firebase/firestore';
import { AgentAnalysisLoader } from './AgentAnalysisLoader';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { LiquidityHeatmapChart } from './LiquidityHeatmapChart';
import { SignalCountdownTimer } from './SignalCountdownTimer';
import { DynamicRRCalibrator } from './DynamicRRCalibrator';
import { SniperDataStreamHUD } from './SniperDataStreamHUD';
import { 
  flushMasterStream, 
  flushLevel1Stream, 
  flushLevel2Stream, 
  pingLevel2StreamWithRetries,
  MasterStreamFlushResult, 
  Level1StreamData, 
  Level2StreamData, 
  normalizeStreamAsset 
} from '../services/sniperDataStreamService';
import {
  checkCanUseAi,
  recordAiUsage,
  getDailyAiUsageSummary
} from '../services/dailyAiUsageService';

const PriceActionInsightDisplay: React.FC<{ insight: string }> = ({ insight }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  let summary = '';
  let fullContext = '';
  
  const summaryHeaderIndex = insight.indexOf('### EXECUTIVE SUMMARY');
  const dividerIndex = insight.indexOf('---');
  
  if (dividerIndex !== -1) {
    if (summaryHeaderIndex !== -1) {
      summary = insight.substring(summaryHeaderIndex + '### EXECUTIVE SUMMARY'.length, dividerIndex).trim();
    } else {
      summary = insight.substring(0, dividerIndex).trim();
    }
    fullContext = insight.substring(dividerIndex + 3).trim();
  } else {
    if (summaryHeaderIndex !== -1) {
      const parsed = insight.substring(summaryHeaderIndex + '### EXECUTIVE SUMMARY'.length).trim();
      const nextSectionIndex = parsed.indexOf('###');
      if (nextSectionIndex !== -1) {
        summary = parsed.substring(0, nextSectionIndex).trim();
        fullContext = parsed.substring(nextSectionIndex).trim();
      } else {
        summary = parsed;
      }
    } else {
      summary = insight;
    }
  }

  return (
    <div className="mt-4 bg-sky-500/5 dark:bg-sky-500/10 border border-sky-500/20 rounded-[2rem] p-6">
      <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-sky-600 dark:text-sky-400 mb-3 flex items-center gap-2">
        <TrendingUp className="w-3.5 h-3.5" /> Pure Price Action & Structure Report
      </h3>
      
      {/* Dynamic Summary Panel */}
      <div className="text-sm font-semibold text-slate-800 dark:text-slate-100 leading-relaxed whitespace-pre-wrap bg-sky-500/10 dark:bg-sky-500/20 p-4 rounded-2xl border border-sky-500/10">
        {summary}
      </div>

      {fullContext && (
        <div className="mt-3">
          <button 
            onClick={() => setIsExpanded(!isExpanded)} 
            className="flex items-center gap-1.5 text-xs font-bold text-sky-600 dark:text-sky-400 hover:opacity-80 transition cursor-pointer"
          >
            {isExpanded ? 'Hide Full Structure & Trend Breakdown' : 'View Full Structure & Trend Breakdown'}
            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
          </button>
          
          <AnimatePresence initial={false}>
            {isExpanded && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.3, ease: 'easeInOut' }}
                className="overflow-hidden"
              >
                <div className="mt-4 pt-4 border-t border-sky-500/10 text-xs text-slate-600 dark:text-slate-400 whitespace-pre-wrap leading-relaxed space-y-2">
                  {fullContext}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};

export interface GroundedStrategyMatch {
  strategyId: string;
  name: string;
  description: string;
  score: number;
  rationale: string;
}

export function getStrategySuitability(
  strategyId: string,
  asset: string,
  quantData: any,
  style: string
): GroundedStrategyMatch {
  let score = 50; // base baseline score
  let rationale = "Standard single-asset application.";
  let name = strategyId;
  let description = "";

  const isIndex = ['US30', 'NAS100', 'SPX500', 'UK100', 'FTSE', 'DAX', 'GDAXI', 'CAC', 'N225', 'AS51', 'DJI', 'NDX', 'SPC'].some(s => asset.toUpperCase().includes(s));
  const isSynthetic = ['VOLATILITY', 'BOOM', 'CRASH', 'STEP', 'JUMP', 'RANGE', 'R_', 'RB_', 'STP'].some(s => asset.toUpperCase().includes(s));
  const isForex = !isIndex && !isSynthetic && ['EUR', 'GBP', 'USD', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD'].some(cur => asset.toUpperCase().includes(cur));
  const isCrypto = ['BTC', 'ETH', 'LTC', 'SOL'].some(s => asset.toUpperCase().includes(s));

  const trend = quantData?.trend || 'RANGING';
  const noise = quantData?.quantMath?.statisticalNoiseRatio || 0.5;
  const hurst = quantData?.quantMath?.hurstExponentApproximation || 0.5;
  const tickCount = quantData?.ctraderTicks?.length || 0;

  switch (strategyId) {
    case 'INDEX_SMT':
      name = "Index Smart Money Theory (I-SMT)";
      description = "Divergence analysis between major correlated equity indices (DJI vs NDX vs SPX).";
      if (isIndex) {
        score += 40;
        rationale = "High suitability: Asset is a major index. Correlated flows provide institutional SMT footprints.";
      } else {
        score -= 40;
        rationale = "Low suitability: Only applicable to global equity indices.";
      }
      break;

    case 'INDEX_STAT_ARB':
      name = "Index Statistical Spread Arbitrage";
      description = "Mean-reversion trading of statistical price spreads across correlated global index pairs.";
      if (isIndex) {
        score += 35;
        if (trend === 'RANGING') {
          score += 15;
          rationale = "High suitability: Index in ranging state is highly optimal for spread-reversion statistical arbitrage.";
        } else {
          rationale = "Moderate-high suitability: Index-specific spread model, adjusted for active trend.";
        }
      } else {
        score -= 45;
        rationale = "Low suitability: Requires highly cointegrated equity indices.";
      }
      break;

    case 'INDEX_LEAD_LAG':
      name = "Index Predictive Lead-Lag Engine";
      description = "Identifies leadership momentum and lagged execution timing across indices (NDX leading SPX).";
      if (isIndex) {
        score += 35;
        if (trend !== 'RANGING') {
          score += 15;
          rationale = "High suitability: Trending equity indices exhibit highly predictable lead-lag momentum cascades.";
        } else {
          rationale = "Moderate suitability: Ranging indices exhibit reduced lead-lag efficacy.";
        }
      } else {
        score -= 45;
        rationale = "Low suitability: Requires lead-lag index mapping.";
      }
      break;

    case 'SMT':
      name = "Smart Money Divergence Correlation";
      description = "Institutional correlation matrix (e.g., Gold vs Silver, EURUSD vs GBPUSD vs DXY) detecting retail trap sweeps.";
      if (isForex || isCrypto || asset.toUpperCase().includes('GOLD')) {
        score += 30;
        rationale = "High suitability: Forex, Crypto, or Gold exhibits strong correlation with major basket proxies.";
      } else {
        score -= 20;
        rationale = "Low suitability: Prefer specialized index engines for equities.";
      }
      break;

    case 'STAT_ARB':
      name = "Statistical Pairs Arbitrage";
      description = "Examines structural cointegration spreads between correlated assets and fades standard deviations.";
      if (isForex || isCrypto) {
        score += 25;
        if (trend === 'RANGING') {
          score += 15;
          rationale = "High suitability: Ranging forex/crypto pairs are optimal for statistical mean-reversion arbitrage.";
        } else {
          rationale = "Moderate suitability: Pair spread trading adjusted for trend continuation.";
        }
      } else {
        score -= 15;
        rationale = "Low suitability: High-trend or index assets are better matched with momentum or index models.";
      }
      break;

    case 'VELOCITY':
      name = "High-Frequency Velocity & Lag Engine";
      description = "Measures tick density, orderbook sweep velocity, and micro-impulse volume expansion.";
      if (isSynthetic || tickCount > 100) {
        score += 40;
        rationale = "High suitability: Synthetic indices and high-density tick environments require millisecond momentum tracking.";
      } else if (trend !== 'RANGING') {
        score += 15;
        rationale = "Moderate suitability: High-volatility trend continuation.";
      } else {
        score -= 10;
        rationale = "Low-moderate suitability: Low-volatility ranging states are prone to velocity fakeouts.";
      }
      break;

    case 'SINGLE_ASSET_MOMENTUM':
      name = "Single Asset Micro-Momentum Expansion";
      description = "ATR-volatility breakouts, MACD divergence, and RSI strength follow-through.";
      if (trend !== 'RANGING') {
        score += 30;
        if (hurst > 0.6) {
          score += 15;
          rationale = "High suitability: Strong directional persistence (Hurst > 0.60) confirms trend expansion.";
        } else {
          rationale = "Moderate-high suitability: Supported by active trend structure.";
        }
      } else {
        score -= 25;
        rationale = "Low suitability: Ranging environments trigger frequent breakout false-signals.";
      }
      break;

    case 'SINGLE_ASSET_REGIME':
      name = "Single Asset Markov Regime-Switching Reversion";
      description = "Identifies shifts between low-volatility accumulation and high-volatility distribution, optimizing buy-low/sell-high zones.";
      if (trend === 'RANGING') {
        score += 35;
        if (hurst < 0.45) {
          score += 15;
          rationale = "High suitability: Mean-reverting regime (Hurst < 0.45) is optimal for buying low and selling high.";
        } else {
          rationale = "Moderate-high suitability: Perfect for ranging zones.";
        }
      } else {
        score -= 15;
        rationale = "Moderate-low suitability: Trending markets may experience runaway expansion against range boundaries.";
      }
      break;

    case 'SUPPORT_RESISTANCE_POWER':
      name = "Support & Resistance Power Zone";
      description = "Identifies institutional support/resistance pivots, equal high/low retests, and DOM orderbook level defenses.";
      score += 35;
      rationale = "High suitability: Horizontal level testing and structural boundary defense.";
      break;

    case 'SMC_ORDER_BLOCK':
      name = "SMC Order Block & FVG Confluence";
      description = "Institutional displacement tracking, 50% Fair Value Gap (FVG) mitigation, and Order Block entries.";
      score += 38;
      rationale = "High suitability: Institutional Smart Money concept alignment.";
      break;

    case 'LIQUIDITY_SWEEP':
      name = "Liquidity Sweep & Stop-Hunt Counter-Play";
      description = "Captures session liquidity sweeps (Asian/London Highs & Lows) and Level 2 orderbook imbalance traps.";
      score += 36;
      rationale = "High suitability: Liquidity pool sweep and stop-hunt reversal engine.";
      break;
  }

  return {
    strategyId,
    name,
    description,
    score: Math.min(100, Math.max(0, score)),
    rationale
  };
}

interface SniperMessage {
  id: string;
  type: 'user' | 'ai';
  content: string;
  signal?: SignalData;
  timestamp: number;
}

interface SniperLiveTradeProps {
  onBack: () => void;
  userMetadata: UserMetadata | null;
  isLocked?: boolean;
  isCTraderLocked?: boolean;
}

export interface CustomTimeframePrefs {
  entry: number;
  confirm: number;
  htf: number;
  ctEntry: string;
  ctConfirm: string;
  ctHtf: string;
}

const defaultTimeframePrefs: Record<string, CustomTimeframePrefs> = {
  'scalping(1 to 15mins)': { entry: 300, confirm: 900, htf: 3600, ctEntry: 'M5', ctConfirm: 'M15', ctHtf: 'H1' },
  'day trading(1 to 2hrs)': { entry: 900, confirm: 3600, htf: 14400, ctEntry: 'M15', ctConfirm: 'H1', ctHtf: 'H4' },
  'swing trading': { entry: 14400, confirm: 86400, htf: 604800, ctEntry: 'H4', ctConfirm: 'D1', ctHtf: 'W1' }
};

export const SniperLiveTrade: React.FC<SniperLiveTradeProps> = ({ onBack, userMetadata, isLocked, isCTraderLocked }) => {
  const [query, setQuery] = useState('');
  const [style, setStyle] = useState<TradingStyle>('day trading(1 to 2hrs)');
  const [timeframePrefs, setTimeframePrefs] = useState<Record<string, CustomTimeframePrefs>>(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('greyquant_sniper_timeframes');
      if (stored) {
         try { return JSON.parse(stored); } catch(e) {}
      }
    }
    return defaultTimeframePrefs;
  });
  const [showTimeframeSettings, setShowTimeframeSettings] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [messages, setMessages] = useState<SniperMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [livePrice, setLivePrice] = useState<any>(null);
  const [isFetchingPrice, setIsFetchingPrice] = useState(false);
  const [showAssets, setShowAssets] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [userSettings, setUserSettings] = useState<UserSettings | undefined>(undefined);
  const [selectedStreamingMode, setSelectedStreamingMode] = useState<'Standard' | 'Advanced'>('Standard');
  const [selectedModel, setSelectedModel] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('greyquant_sniper_selected_model') || localStorage.getItem('greyquant_selected_model');
      if (saved && SNIPER_MODELS.includes(saved)) {
        return saved;
      }
    }
    return SNIPER_MODELS[0];
  });
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const [ctraderConnectionError, setCTraderConnectionError] = useState<string | null>(null);
  const ctraderDepthRef = React.useRef<{ bids: [number, number][], asks: [number, number][] } | null>(null);
  const [showStreamHUD, setShowStreamHUD] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('greyquant_sniper_show_stream_hud');
      if (stored !== null) return stored === 'true';
    }
    return true;
  });

  const handleToggleStreamHUD = () => {
    setShowStreamHUD((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        localStorage.setItem('greyquant_sniper_show_stream_hud', String(next));
      }
      return next;
    });
  };
  const [isFlushingLiveStream, setIsFlushingLiveStream] = useState<boolean>(false);
  const [lastFlushedTimestamp, setLastFlushedTimestamp] = useState<number>(Date.now());
  const [emaFilterEnabled, setEmaFilterEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('greyquant_sniper_ema200_filter') !== 'false';
    }
    return true;
  });

  const handleToggleEma200Filter = () => {
    setEmaFilterEnabled((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        localStorage.setItem('greyquant_sniper_ema200_filter', String(next));
      }
      return next;
    });
  };

  // Get last analyzed asset
  const lastAnalyzedAsset = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].signal?.asset) {
        return messages[i].signal.asset.replace('/', '').replace('-', '');
      }
    }
    return null;
  }, [messages]);

  const liveEma200Summary = useMemo<Ema200FilterSummary | null>(() => {
    const entryCandles = livePrice?.candles || livePrice?.multiTimeframe?.entry?.candles;
    if (!Array.isArray(entryCandles) || entryCandles.length < 20) return null;
    const summary = computeEma200TrendFilter(
      entryCandles,
      livePrice?.multiTimeframe?.confirm?.candles,
      livePrice?.multiTimeframe?.htf?.candles,
      livePrice?.symbol || lastAnalyzedAsset || query
    );
    return summary ? { ...summary, enabled: emaFilterEnabled } : null;
  }, [livePrice, lastAnalyzedAsset, query, emaFilterEnabled]);
  
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default'
  );
  const notifiedMsgIdsRef = useRef<Set<string>>(new Set());

  // Master Data Stream Flush Handler for Sniper Page
  const handleFlushMarketStream = async (targetAsset?: string): Promise<MasterStreamFlushResult | null> => {
    const assetToFlush = targetAsset || lastAnalyzedAsset || query.split(' ')[0] || 'US30';
    setIsFlushingLiveStream(true);
    try {
      const result = await flushMasterStream(assetToFlush);
      setLivePrice(result.level1.raw || {
        symbol: result.level1.symbol,
        price: result.level1.price,
        bid: result.level1.bid,
        ask: result.level1.ask,
        candles: result.level1.candles,
        multiTimeframe: result.level1.multiTimeframe
      });
      ctraderDepthRef.current = {
        bids: result.level2.bids,
        asks: result.level2.asks
      };
      setLastFlushedTimestamp(Date.now());
      return result;
    } catch (err) {
      console.warn('[SniperLiveTrade] Flush error:', err);
      return null;
    } finally {
      setIsFlushingLiveStream(false);
    }
  };

  const handleStreamHUDFlushComplete = (res: { level1: Level1StreamData; level2: Level2StreamData }) => {
    setLivePrice(res.level1.raw || {
      symbol: res.level1.symbol,
      price: res.level1.price,
      bid: res.level1.bid,
      ask: res.level1.ask,
      candles: res.level1.candles,
      multiTimeframe: res.level1.multiTimeframe
    });
    ctraderDepthRef.current = {
      bids: res.level2.bids,
      asks: res.level2.asks
    };
    setLastFlushedTimestamp(Date.now());
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(event.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelectSniperModel = (modelId: string) => {
    setSelectedModel(modelId);
    if (typeof window !== 'undefined') {
      localStorage.setItem('greyquant_sniper_selected_model', modelId);
      localStorage.setItem('greyquant_selected_model', modelId);
    }
    setIsModelDropdownOpen(false);
  };

  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setNotificationPermission(Notification.permission);
      if (Notification.permission === 'default') {
        Notification.requestPermission().then((permission) => {
          setNotificationPermission(permission);
        });
      }
    }
  }, []);

  const handleToggleNotifications = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      alert("This browser does not support push notifications.");
      return;
    }
    
    if (Notification.permission === 'denied') {
      alert("Notifications are blocked by your browser. Please clear or reset your notification permissions in your browser's site settings to activate signal alerts.");
      return;
    }

    const permission = await Notification.requestPermission();
    setNotificationPermission(permission);

    if (permission === 'granted') {
      try {
        new Notification("Sniper Live Alerts Active", {
          body: "You will receive push notifications for all live trade setups.",
          icon: "/signal_buy_icon.png"
        });
      } catch (e) {
        console.error("Failed to show permission notification", e);
      }
    }
  };

  const showPushNotification = (msg: SniperMessage) => {
    if (!msg.signal) return;
    const s = msg.signal;
    if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') {
      return;
    }

    const isBuy = s.signal === 'BUY';
    const isSell = s.signal === 'SELL';
    if (!isBuy && !isSell) return;

    const emoji = isBuy ? '🟢 [BUY]' : '🔴 [SELL]';
    const title = `${emoji} Sniper Signal: ${s.asset}`;

    const directionWord = isBuy ? 'BUY SETUP' : 'SELL SETUP';
    const entryMin = s.entryRange?.min || s.priceAtSignal || 'Market';
    const entryMax = s.entryRange?.max ? ` - ${s.entryRange.max}` : '';
    const stopLossValue = s.stopLoss || 'None';
    const takeProfitsList = s.takeProfits && s.takeProfits.length > 0 ? s.takeProfits.join(', ') : 'None';

    const options: NotificationOptions = {
      body: `🎯 Direction: ${directionWord}\n💵 Entry zone: ${entryMin}${entryMax}\n🛡️ Stop loss: ${stopLossValue}\n💰 Take Profit(s): ${takeProfitsList}\n🔥 Confidence: ${s.confidence || 0}%`,
      tag: `sniper-${msg.id}`,
      requireInteraction: true
    };

    try {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    } catch (err) {
      console.error("Failed to show web Notification:", err);
    }
  };
  
  const isAdvancedStreamingGranted = Boolean(
    !isCTraderLocked &&
    userMetadata && (
      userMetadata.role === 'admin' ||
      (userMetadata.access?.advancedStreaming ?? userMetadata.access?.premiumUse) === 'granted'
    )
  );
  const [sniperQuota, setSniperQuota] = useState(() => getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
  useEffect(() => {
    setSniperQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
  }, [userMetadata]);

  // Real-time access enforcement: if restricted while in Advanced mode, immediately force-switch to Standard
  useEffect(() => {
    if (!isAdvancedStreamingGranted && selectedStreamingMode === 'Advanced') {
      setSelectedStreamingMode('Standard');
      try {
        const stored = localStorage.getItem('greyquant_user_settings');
        if (stored) {
          const parsed = JSON.parse(stored);
          parsed.streamingMode = 'Standard';
          localStorage.setItem('greyquant_user_settings', JSON.stringify(parsed));
          setUserSettings(parsed);
        }
      } catch (e) {
        console.error("Failed to reset restricted streaming mode", e);
      }
    }
  }, [isAdvancedStreamingGranted, selectedStreamingMode]);

  useEffect(() => {
    // Clear L2 depth cache when switching focus assets
    ctraderDepthRef.current = null;
  }, [lastAnalyzedAsset]);

  // Silent background Level 2 cTrader stream manager
  useEffect(() => {
    if (selectedStreamingMode !== 'Advanced' || !isAdvancedStreamingGranted || !lastAnalyzedAsset) {
      ctraderDepthRef.current = null;
      return;
    }

    let es: EventSource | null = null;
    let reconnectTimeout: any = null;
    let stopped = false;
    let attemptedRefresh = false;

    const connectStream = async () => {
      if (stopped) return;
      try {
        let auth = readStoredCTraderAuth();
        if (auth.token && isCTraderTokenNearExpiry(auth.tokenExpiry) && auth.refreshToken) {
          await refreshCTraderAccessToken();
          auth = readStoredCTraderAuth();
        }

        const token = auth.token;
        const accountId = auth.accountId;
        const environment = auth.environment || 'demo';

        if (!token || !accountId) {
          console.warn("[SniperLiveTrade background L2] cTrader credentials missing.");
          return;
        }

        const cleanSymbol = (raw: string) => {
          let clean = raw.toUpperCase().replace('/', '').replace('-', '');
          if (clean.startsWith('FRX')) {
            clean = clean.substring(3);
          }
          if (clean === 'GOLD') return 'XAUUSD';
          if (clean === 'SILVER') return 'XAGUSD';
          if (clean === 'PLATINUM') return 'XPTUSD';
          if (clean === 'PALLADIUM') return 'XPDUSD';
          return clean;
        };

        const activeSymbol = cleanSymbol(lastAnalyzedAsset);
        const url = new URL('/api/ctrader/stream', window.location.origin);
        url.searchParams.set('token', token);
        url.searchParams.set('accountId', accountId);
        url.searchParams.set('environment', environment);
        url.searchParams.set('symbols', activeSymbol);
        if (auth.refreshToken) url.searchParams.set('refreshToken', auth.refreshToken);
        if (auth.clientId) url.searchParams.set('clientId', auth.clientId);
        if (auth.clientSecret) url.searchParams.set('clientSecret', auth.clientSecret);

        if (stopped) return;
        es = new EventSource(url.toString());

        es.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data?.refreshedTokens?.accessToken) {
              persistRefreshedCTraderTokens(data.refreshedTokens);
            }
            if (data.type === 'depth' && data.data) {
              const parsedDepth = {
                bids: data.data.bids || [],
                asks: data.data.asks || []
              };
              ctraderDepthRef.current = parsedDepth;
            } else if (data.type === 'error') {
              const errStr = String(data.error || '');
              const isAuthErr = Boolean(
                data.needsAuth ||
                data.tokenExpired ||
                errStr.includes('CH_ACCESS_TOKEN_INVALID') ||
                errStr.includes('Access token expired')
              );
              if (isAuthErr) {
                es?.close();
                if (!attemptedRefresh) {
                  attemptedRefresh = true;
                  refreshCTraderAccessToken(true).then((renewed) => {
                    if (stopped) return;
                    if (renewed) {
                      connectStream();
                    } else {
                      stopped = true;
                      clearStoredCTraderTokens();
                    }
                  });
                  return;
                }
                stopped = true;
                clearStoredCTraderTokens();
              }
            }
          } catch (e) {
            console.error("[SniperLiveTrade background L2] Parse error:", e);
          }
        };

        es.onerror = () => {
          if (es) {
            es.close();
          }
          if (stopped) return;
          console.warn("[SniperLiveTrade background L2] Connection lost. Reconnecting in 5s...");
          reconnectTimeout = setTimeout(connectStream, 5000);
        };
      } catch (err) {
        console.error("[SniperLiveTrade background L2] Error establishing stream:", err);
      }
    };

    connectStream();

    return () => {
      stopped = true;
      if (es) {
        es.close();
      }
      if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
      }
      ctraderDepthRef.current = null;
    };
  }, [lastAnalyzedAsset, selectedStreamingMode, isAdvancedStreamingGranted]);

  useEffect(() => {
    const stored = localStorage.getItem('greyquant_user_settings');
    if (stored) {
        try {
            const parsed = JSON.parse(stored);
            setUserSettings(parsed);
            if (parsed.streamingMode) {
                const actualMode = (parsed.streamingMode === 'Advanced' && isAdvancedStreamingGranted) ? 'Advanced' : 'Standard';
                setSelectedStreamingMode(actualMode);
            }
        } catch (e) {
            console.error("Failed to parse user settings", e);
        }
    }
  }, [isAdvancedStreamingGranted]);

  const handleStreamingModeChange = (mode: 'Standard' | 'Advanced') => {
    if (mode === 'Advanced' && !isAdvancedStreamingGranted) {
      return; // Reject setting to Advanced if not granted
    }
    setSelectedStreamingMode(mode);
    try {
      const stored = localStorage.getItem('greyquant_user_settings');
      const parsed = stored ? JSON.parse(stored) : {};
      parsed.streamingMode = mode;
      localStorage.setItem('greyquant_user_settings', JSON.stringify(parsed));
      setUserSettings(parsed);
    } catch (e) {
      console.error("Failed to persist streaming mode", e);
    }
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const accessStatus = isLocked ? 'locked' : (userMetadata?.access?.sniperLiveTrade || 'locked');

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isAnalyzing]);

  useEffect(() => {
    if (!userMetadata?.uid) return;

    const path = `users/${userMetadata.uid}/sniper_messages`;
    const msgRef = collection(db, 'users', userMetadata.uid, 'sniper_messages');
    const q = firestoreQuery(msgRef, orderBy('timestamp', 'asc'), limitToLast(35));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const msgs = snapshot.docs.map(doc => {
        const data = doc.data() as any;
        if (data?.signal) {
          if (Array.isArray(data.signal.checklist)) {
            data.signal.checklist = data.signal.checklist.map((item: any) => 
              typeof item === 'object' && item !== null ? (item.item || item.text || item.name || JSON.stringify(item)) : String(item || '')
            );
          }
          if (Array.isArray(data.signal.reasoning)) {
            data.signal.reasoning = data.signal.reasoning.map((r: any) =>
              typeof r === 'object' && r !== null ? (r.text || r.reason || JSON.stringify(r)) : String(r || '')
            );
          }
          if (Array.isArray(data.signal.candlestickPatterns)) {
            data.signal.candlestickPatterns = data.signal.candlestickPatterns.map((p: any) =>
              typeof p === 'object' && p !== null ? (p.pattern || p.name || JSON.stringify(p)) : String(p || '')
            );
          }
        }
        return {
          ...data,
          id: doc.id
        };
      }) as SniperMessage[];
      
      // Push Notification trigger system for real-time live trading signals
      msgs.forEach((msg) => {
        if (msg.type === 'ai' && msg.signal && (msg.signal.signal === 'BUY' || msg.signal.signal === 'SELL')) {
          const isRecent = Date.now() - (msg.timestamp || 0) < 60000;
          if (isRecent && !notifiedMsgIdsRef.current.has(msg.id)) {
            notifiedMsgIdsRef.current.add(msg.id);
            showPushNotification(msg);
          } else {
            notifiedMsgIdsRef.current.add(msg.id);
          }
        }
      });

      setMessages(msgs);
    }, (err) => {
      handleFirestoreError(err, OperationType.GET, path);
    });

    return () => unsubscribe();
  }, [userMetadata?.uid]);

  const handleClearChat = async () => {
    if (userMetadata?.uid) {
      const path = `users/${userMetadata.uid}/sniper_messages`;
      try {
        const msgRef = collection(db, 'users', userMetadata.uid, 'sniper_messages');
        const snapshot = await getDocs(msgRef);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
          batch.delete(doc.ref);
        });
        await batch.commit();
        setShowDeleteConfirm(false);
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    } else {
      setMessages([]);
      setShowDeleteConfirm(false);
    }
  };

  const handleRequestAccess = async () => {
    if (!userMetadata?.uid) return;
    const path = `users/${userMetadata.uid}`;
    try {
      const userRef = doc(db, 'users', userMetadata.uid);
      await updateDoc(userRef, {
        'access.sniperLiveTrade': 'pending'
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  };

  const getDerivSymbol = (asset: string) => {
    const normalized = asset.toUpperCase().replace(/[^A-Z0-9]/g, '');
    
    // 0. Crypto
    if (normalized === 'BTC' || normalized === 'BTCUSD' || normalized === 'CRYBTCUSD') return 'cryBTCUSD';
    if (normalized === 'ETH' || normalized === 'ETHUSD' || normalized === 'CRYETHUSD') return 'cryETHUSD';
    if (normalized === 'LTC' || normalized === 'LTCUSD' || normalized === 'CRYLTCUSD') return 'cryLTCUSD';

    // 1. Global Indices
    if (normalized === 'US30' || normalized === 'DOWJONES' || normalized === 'OTCUS30' || normalized === 'OTCDJI') return 'OTC_DJI';
    if (normalized === 'US100' || normalized === 'NASDAQ' || normalized === 'NDX' || normalized === 'OTCNDX') return 'OTC_NDX';
    if (normalized === 'US500' || normalized === 'SP500' || normalized === 'SPC' || normalized === 'OTCSPC') return 'OTC_SPC';
    if (normalized === 'UK100' || normalized === 'FTSE' || normalized === 'OTCFTSE') return 'OTC_FTSE';
    if (normalized === 'GERMANY40' || normalized === 'DAX' || normalized === 'OTCDAX' || normalized === 'OTCGDAXI') return 'OTC_GDAXI';
    if (normalized === 'FRANCE40' || normalized === 'CAC' || normalized === 'OTCCAC' || normalized === 'OTCFCHI') return 'OTC_FCHI';
    if (normalized === 'JAPAN225' || normalized === 'NIKKEI' || normalized === 'N225' || normalized === 'OTCN225') return 'OTC_N225';
    if (normalized === 'AUSTRALIA200' || normalized === 'AS51' || normalized === 'OTCAS51') return 'OTC_AS51';

    // 2. Forex (Majors & Minors)
    if (normalized.includes('GOLD') || normalized.includes('XAUUSD')) return 'frxXAUUSD';
    if (normalized.includes('SILVER') || normalized.includes('XAGUSD')) return 'frxXAGUSD';
    if (normalized.includes('PLATINUM') || normalized.includes('XPTUSD')) return 'frxXPTUSD';
    if (normalized.includes('PALLADIUM') || normalized.includes('XPDUSD')) return 'frxXPDUSD';
    if (normalized.includes('BRENT') || normalized.includes('XBRUSD')) return 'frxXBRUSD';
    if (normalized.includes('WTI') || normalized.includes('XTIUSD')) return 'frxXTIUSD';
    if (normalized.startsWith('FRX')) return 'frx' + normalized.substring(3);
    
    const knownForexPairs = [
      'EURUSD', 'GBPUSD', 'GBPJPY', 'EURGBP', 'EURJPY', 'GBPCHF', 'EURCHF', 'AUDJPY', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD',
      'AUDNZD', 'AUDCAD', 'AUDCHF', 'CADCHF', 'CADJPY', 'CHFJPY', 'EURAUD', 'EURCAD', 'EURNZD', 'GBPAUD', 'GBPCAD', 'GBPNZD', 'NZDCAD', 'NZDCHF', 'NZDJPY'
    ];
    for (const pair of knownForexPairs) {
      if (normalized.includes(pair)) return 'frx' + pair;
    }
    // Generic fallback for any 6-character currency pair (e.g., EURNOK, USDSEK, etc.)
    if (/^[A-Z]{6}$/.test(normalized) && !['OTC_DJ', 'OTC_ND', 'OTC_SP', 'CRASH1', 'BOOM10'].some(p => normalized.startsWith(p))) {
      return 'frx' + normalized;
    }
    
    // Volatility Indices (Robust Mapping)
    if (normalized.match(/V(?:OLATILITY)?101S/)) return '1HZ10V';
    if (normalized.match(/V(?:OLATILITY)?251S/)) return '1HZ25V';
    if (normalized.match(/V(?:OLATILITY)?501S/)) return '1HZ50V';
    if (normalized.match(/V(?:OLATILITY)?751S/)) return '1HZ75V';
    if (normalized.match(/V(?:OLATILITY)?1001S/)) return '1HZ100V';
    
    if (normalized === 'V10' || normalized === 'VOLATILITY10') return 'R_10';
    if (normalized === 'V25' || normalized === 'VOLATILITY25') return 'R_25';
    if (normalized === 'V50' || normalized === 'VOLATILITY50') return 'R_50';
    if (normalized === 'V75' || normalized === 'VOLATILITY75') return 'R_75';
    if (normalized === 'V100' || normalized === 'VOLATILITY100') return 'R_100';
    
    // Boom/Crash Robust Mapping
    if (normalized.includes('BOOM')) {
      const match = normalized.match(/BOOM(\d+)/);
      if (match) {
        const num = match[1];
        if (num === '150' || num === '300') return `BOOM${num}N`;
        return `BOOM${num}`;
      }
      return 'BOOM1000';
    }
    if (normalized.includes('CRASH')) {
      const match = normalized.match(/CRASH(\d+)/);
      if (match) {
        const num = match[1];
        if (num === '150' || num === '300') return `CRASH${num}N`;
        return `CRASH${num}`;
      }
      return 'CRASH1000';
    }
    
    // Step
    if (normalized === 'STEP' || normalized === 'STEPINDEX') return 'STP';
    
    // Jump
    if (normalized.startsWith('JUMP')) {
      const num = normalized.replace('JUMP', '');
      return `JDM${num}`;
    }

    // Range Break
    if (normalized === 'RANGE100') return 'RB_100';
    if (normalized === 'RANGE200') return 'RB_200';

    // Forex fallback
    if (normalized.length === 6) {
      return 'frx' + normalized;
    }
    
    return normalized;
  };

  const fetchLivePrice = async (asset: string) => {
    setIsFetchingPrice(true);
    try {
      // Use on-page selected streaming mode
      let isAdvancedStreaming = selectedStreamingMode === 'Advanced';
      let auth = readStoredCTraderAuth();
      if (isAdvancedStreaming && auth.token && isCTraderTokenNearExpiry(auth.tokenExpiry) && auth.refreshToken) {
        await refreshCTraderAccessToken();
        auth = readStoredCTraderAuth();
      }

      let ctToken = auth.token;
      const ctRefresh = auth.refreshToken;
      const ctAccount = auth.accountId;
      const ctEnvironment = auth.environment || 'demo';

      // If Advanced Streaming (Level 2) is active but credentials are missing, set notice and fall back
      if (isAdvancedStreaming && (!ctToken || !ctAccount)) {
         const missingErr = "Level 2 (cTrader) credentials missing. Please enter your cTrader Access Token and Account ID in Settings to enable Level 2 data. Falling back to Standard Level 1 streaming.";
         setCTraderConnectionError(missingErr);
      }

      // Define 3 timeframes based on trading style
      const getTimeframes = (currentStyle: string) => {
        return timeframePrefs[currentStyle] || defaultTimeframePrefs[currentStyle] || defaultTimeframePrefs['day trading(1 to 2hrs)'];
      };

      // Determine required candle depth dynamically based on trading style
      const getCandleCounts = (currentStyle: string) => {
        const s = (currentStyle || '').toLowerCase();
        if (s.includes('scalp')) {
          return { entryCount: 1500, confirmCount: 1000, htfCount: 600 };
        }
        if (s.includes('day')) {
          return { entryCount: 1500, confirmCount: 1000, htfCount: 600 };
        }
        // Swing trading needs deep history across all TFs so 100 & 200 EMAs fully stabilize
        return { entryCount: 1200, confirmCount: 800, htfCount: 600 };
      };
      
      const timeframes = getTimeframes(style);
      const counts = getCandleCounts(style);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort('timeout'), 60000); 

      let entryData, confirmData, htfData;
      let ctraderTicks = null;
      let usedBroker = 'Deriv';

      const getCTraderSymbol = (rawAsset: string) => {
          let clean = rawAsset.toUpperCase().replace('/', '').replace('-', '');
          if (clean.startsWith('FRX')) {
              clean = clean.substring(3);
          }
          if (clean === 'GOLD') return 'XAUUSD';
          if (clean === 'SILVER') return 'XAGUSD';
          if (clean === 'PLATINUM') return 'XPTUSD';
          if (clean === 'PALLADIUM') return 'XPDUSD';
          return clean;
      };

      setCTraderConnectionError(null);

      let level2Success = false;
      if (isAdvancedStreaming && ctToken && ctAccount) {
          usedBroker = 'cTrader Level 2';
          const ctAsset = getCTraderSymbol(asset);
          console.log(`[SniperLiveTrade Level 2] Fetching ${counts.entryCount} Bars Level 2 Data from cTrader for ${ctAsset} (raw: ${asset})...`);

          const fetchCTraderBundle = async (activeToken: string, retried = false): Promise<void> => {
              const reqHeaders: Record<string, string> = { Authorization: `Bearer ${activeToken}` };
              if (ctRefresh) reqHeaders['X-cTrader-Refresh-Token'] = ctRefresh;

              const [entryRes, confirmRes, htfRes, tickRes] = await Promise.all([
                  fetch(`/api/ctrader/trendbars?symbol=${ctAsset}&period=${timeframes.ctEntry}&accountId=${ctAccount}&environment=${ctEnvironment}&count=${counts.entryCount}`, { headers: reqHeaders, signal: controller.signal }),
                  fetch(`/api/ctrader/trendbars?symbol=${ctAsset}&period=${timeframes.ctConfirm}&accountId=${ctAccount}&environment=${ctEnvironment}&count=${counts.confirmCount}`, { headers: reqHeaders, signal: controller.signal }),
                  fetch(`/api/ctrader/trendbars?symbol=${ctAsset}&period=${timeframes.ctHtf}&accountId=${ctAccount}&environment=${ctEnvironment}&count=${counts.htfCount}`, { headers: reqHeaders, signal: controller.signal }),
                  fetch(`/api/ctrader/ticks?symbol=${ctAsset}&type=BID&accountId=${ctAccount}&environment=${ctEnvironment}`, { headers: reqHeaders, signal: controller.signal })
              ]);

              const [eData, cData, hData, tData] = await Promise.all([
                  entryRes.json().catch(() => ({})),
                  confirmRes.json().catch(() => ({})),
                  htfRes.json().catch(() => ({})),
                  tickRes.json().catch(() => ({}))
              ]);

              const refreshed = eData?.refreshedTokens || cData?.refreshedTokens || hData?.refreshedTokens || tData?.refreshedTokens;
              if (refreshed?.accessToken) {
                  persistRefreshedCTraderTokens(refreshed);
              }

              const tokenExpired = [eData, cData, hData, tData].some((d) => d?.tokenExpired) ||
                  [entryRes, confirmRes, htfRes, tickRes].some((r) => r.status === 401);

              if (tokenExpired) {
                  if (!retried) {
                      const renewed = await refreshCTraderAccessToken(true);
                      if (renewed) {
                          ctToken = renewed;
                          return fetchCTraderBundle(renewed, true);
                      }
                  }
                  clearStoredCTraderTokens();
                  throw new Error('cTrader session expired. Please re-authorize in Settings.');
              }

              if (eData.error || cData.error || hData.error) {
                  const errMsg = eData.error || cData.error || hData.error;
                  throw new Error(`cTrader Error: ${errMsg}`);
              }

              entryData = eData;
              confirmData = cData;
              htfData = hData;
              if (tData && tData.ticks) {
                  ctraderTicks = tData.ticks;
              }
              level2Success = true;
          };

          try {
              await fetchCTraderBundle(ctToken, false);
          } catch (ctError: any) {
              console.warn(`[SniperLiveTrade Level 2] cTrader feed unavailable, falling back to Standard Level 1 feed:`, ctError);
              
              let friendlyError = ctError.message || String(ctError);
              if (friendlyError.includes('ECONNRESET') || friendlyError.includes('TLS')) {
                  friendlyError = "TLS connection failed (ECONNRESET) on port 5035.";
              }
              setCTraderConnectionError(`Level 2 Data Stream Notice: ${friendlyError}. Fallback to Standard feed active.`);
          }
      }

      if (!level2Success) {
          // Fallback / Standard Deriv Fetch
          usedBroker = 'Deriv';
          const symbol = getDerivSymbol(asset);
          let clientToken = '';
          try {
            const storedSettings = localStorage.getItem('greyquant_user_settings');
            if (storedSettings) {
              const parsed = JSON.parse(storedSettings);
              if (parsed.derivApiToken) clientToken = parsed.derivApiToken;
            }
          } catch (e) {}
                
          if (!clientToken) {
            // @ts-ignore
            clientToken = import.meta.env.VITE_DERIV_API_TOKEN || import.meta.env.VITE_DERIV_TOKEN || import.meta.env.DERIV_API_TOKEN || import.meta.env.DERIV_TOKEN || '';
          }

          console.log(`[SniperLiveTrade] Fetching ${counts.entryCount} Standard OHLCV Bars from Deriv for ${symbol} (${style})...`);
          let primaryDerivFailed = false;
          try {
              if (providerRouting.shouldAttemptPrimary('SNIPER_PAGE')) {
                  const [entryRes, confirmRes, htfRes] = await Promise.all([
                      fetch(`/api/derivData?symbol=${symbol}&history=true&granularity=${timeframes.entry}&count=${counts.entryCount}${clientToken ? `&token=${encodeURIComponent(clientToken)}` : ''}`, { signal: controller.signal, cache: 'no-store' }),
                      fetch(`/api/derivData?symbol=${symbol}&history=true&granularity=${timeframes.confirm}&count=${counts.confirmCount}${clientToken ? `&token=${encodeURIComponent(clientToken)}` : ''}`, { signal: controller.signal, cache: 'no-store' }),
                      fetch(`/api/derivData?symbol=${symbol}&history=true&granularity=${timeframes.htf}&count=${counts.htfCount}${clientToken ? `&token=${encodeURIComponent(clientToken)}` : ''}`, { signal: controller.signal, cache: 'no-store' })
                  ]);
                  
                  const [eData, cData, hData] = await Promise.all([
                      entryRes.json().catch(() => ({})), 
                      confirmRes.json().catch(() => ({})), 
                      htfRes.json().catch(() => ({}))
                  ]);

                  const unusablePrimary = !entryRes.ok || eData?.isAlgorithmicFallback === true || !eData?.candles?.length;
                  if (unusablePrimary) {
                      primaryDerivFailed = true;
                      providerRouting.recordPrimaryFailure('SNIPER_PAGE', eData?.isAlgorithmicFallback ? 'Primary Deriv algorithmic fallback detected' : `Primary Deriv unavailable (${entryRes.status})`, true);
                  } else {
                      providerRouting.recordPrimarySuccess('SNIPER_PAGE');
                      entryData = eData;
                      confirmData = cData?.candles?.length ? cData : null;
                      htfData = hData?.candles?.length ? hData : null;
                  }
              } else {
                  primaryDerivFailed = true;
              }
          } catch (derivErr: any) {
              primaryDerivFailed = true;
              providerRouting.recordPrimaryFailure('SNIPER_PAGE', derivErr?.message || 'Deriv API fetch error', true);
              console.warn("[SniperLiveTrade] Deriv API fetch error, attempting BiQuote backup before synthetic fallback:", derivErr);
          }

          // Backup: BiQuote (ONLY when primary cTrader & Deriv are unavailable/unusable)
          if (primaryDerivFailed || !entryData || !entryData.candles || entryData.candles.length === 0) {
              try {
                  const bqBackup = await fetchBiQuoteLevel1Backup(asset, {
                      entryCount: counts.entryCount,
                      confirmCount: counts.confirmCount,
                      htfCount: counts.htfCount,
                      granularityEntry: timeframes.entry,
                      granularityConfirm: timeframes.confirm,
                      granularityHtf: timeframes.htf,
                  }, 'SNIPER_PAGE');

                  if (bqBackup && bqBackup.candles && bqBackup.candles.length > 0) {
                      usedBroker = 'BiQuote';
                      entryData = { symbol: bqBackup.symbol, candles: bqBackup.candles, price: bqBackup.price, bid: bqBackup.bid, ask: bqBackup.ask };
                      confirmData = bqBackup.multiTimeframe?.confirm?.candles?.length
                          ? { symbol: bqBackup.symbol, candles: bqBackup.multiTimeframe.confirm.candles }
                          : null;
                      htfData = bqBackup.multiTimeframe?.htf?.candles?.length
                          ? { symbol: bqBackup.symbol, candles: bqBackup.multiTimeframe.htf.candles }
                          : null;
                      console.info(`[SniperLiveTrade] Using BiQuote BACKUP feed for ${asset} (${bqBackup.candles.length} entry bars).`);
                  }
              } catch (bqErr) {
                  console.warn("[SniperLiveTrade] BiQuote backup failed:", bqErr);
              }
          }
          
          if (!entryData || !entryData.candles || entryData.candles.length === 0) {
              // Synthetic baseline market generator for offline/interrupted scenarios
              const basePrice = symbol.includes('BTC') ? 92500 : symbol.includes('ETH') ? 2750 : symbol.includes('JPY') ? 154.50 : symbol.includes('US30') ? 43850 : symbol.includes('XAU') || symbol.includes('GOLD') ? 2890 : 1.0850;
              const genCandles = (count: number, stepSecs: number) => {
                  const arr = [];
                  let curr = basePrice;
                  const nowSec = Math.floor(Date.now() / 1000);
                  for (let i = count; i >= 0; i--) {
                      const delta = (Math.random() - 0.49) * (curr * 0.001);
                      const open = curr;
                      const close = curr + delta;
                      const high = Math.max(open, close) + Math.random() * (curr * 0.0005);
                      const low = Math.min(open, close) - Math.random() * (curr * 0.0005);
                      curr = close;
                      arr.push({ open, high, low, close, epoch: nowSec - (i * stepSecs), volume: Math.floor(Math.random() * 50 + 10) });
                  }
                  return arr;
              };
              entryData = { symbol, candles: genCandles(counts.entryCount, timeframes.entry) };
              confirmData = { symbol, candles: genCandles(counts.confirmCount, timeframes.confirm) };
              htfData = { symbol, candles: genCandles(counts.htfCount, timeframes.htf) };
          }
      }

      clearTimeout(timeoutId);

      // Absolute OHLCV normalization pipeline
      const normalizeCandleList = (rawCandles: any[]) => {
          if (!Array.isArray(rawCandles)) return [];
          return rawCandles
              .map((c: any) => {
                  const open = Number(c.open ?? c.close ?? 0);
                  const high = Number(c.high ?? Math.max(open, Number(c.close ?? 0)));
                  const low = Number(c.low ?? Math.min(open, Number(c.close ?? 0)));
                  const close = Number(c.close ?? open);
                  const epoch = Number(c.epoch ?? (c.datetime ? Math.floor(new Date(c.datetime).getTime() / 1000) : Date.now() / 1000));
                  const volume = Number(c.volume ?? c.tick_volume ?? c.tickVolume ?? 0);

                  return {
                      open,
                      high,
                      low,
                      close,
                      epoch,
                      datetime: c.datetime || new Date(epoch * 1000).toISOString(),
                      volume,
                      tick_volume: Number(c.tick_volume ?? c.tickVolume ?? volume)
                  };
              })
              .sort((a, b) => a.epoch - b.epoch);
      };

      if (entryData && entryData.candles) {
          entryData.candles = normalizeCandleList(entryData.candles);
      }
      if (confirmData && confirmData.candles) {
          confirmData.candles = normalizeCandleList(confirmData.candles);
      }
      if (htfData && htfData.candles) {
          htfData.candles = normalizeCandleList(htfData.candles);
      }
      
      // Parse out live price from the last candle
      const lastCandle = entryData.candles && entryData.candles.length > 0 ? entryData.candles[entryData.candles.length - 1] : null;
      
      if (!lastCandle) {
          throw new Error(`No market data received from ${usedBroker} API.`);
      }

      // Helper to parse timeframe string or number into seconds
      const parseTimeframeSeconds = (tf: string | number): number => {
          if (typeof tf === 'number') return tf;
          if (!tf) return 60;
          const str = String(tf).toUpperCase();
          if (str.startsWith('M')) {
              const mins = parseInt(str.replace('M', ''), 10);
              return (isNaN(mins) ? 1 : mins) * 60;
          }
          if (str.startsWith('H')) {
              const hours = parseInt(str.replace('H', ''), 10);
              return (isNaN(hours) ? 1 : hours) * 3600;
          }
          if (str.startsWith('D')) {
              const days = parseInt(str.replace('D', ''), 10);
              return (isNaN(days) ? 1 : days) * 86400;
          }
          if (str.startsWith('W')) {
              return 7 * 86400;
          }
          const parsed = parseInt(str, 10);
          return isNaN(parsed) ? 60 : parsed;
      };

      if (lastCandle) {
          entryData.price = lastCandle.close;
          entryData.bid = lastCandle.close;
          entryData.ask = lastCandle.close;
      }

      // If cTrader Level 2 ticks or depth are available, use the latest real-time tick price for immediate market execution
      let hasLiveTickData = false;
      if (usedBroker.includes('cTrader')) {
          if (ctraderTicks && ctraderTicks.length > 0) {
              const latestTick = ctraderTicks[ctraderTicks.length - 1];
              const liveTickPrice = latestTick.ask || latestTick.bid || latestTick.price;
              if (liveTickPrice && liveTickPrice > 0) {
                  entryData.price = liveTickPrice;
                  entryData.bid = latestTick.bid || liveTickPrice;
                  entryData.ask = latestTick.ask || liveTickPrice;
                  if (lastCandle) {
                      lastCandle.close = liveTickPrice;
                  }
                  hasLiveTickData = true;
              }
          } else if (ctraderDepthRef.current && (ctraderDepthRef.current.bestBid || ctraderDepthRef.current.bestAsk)) {
              const liveTickPrice = ctraderDepthRef.current.bestAsk || ctraderDepthRef.current.bestBid;
              if (liveTickPrice && liveTickPrice > 0) {
                  entryData.price = liveTickPrice;
                  entryData.bid = ctraderDepthRef.current.bestBid || liveTickPrice;
                  entryData.ask = ctraderDepthRef.current.bestAsk || liveTickPrice;
                  if (lastCandle) {
                      lastCandle.close = liveTickPrice;
                  }
                  hasLiveTickData = true;
              }
          }
      }

      // Staleness Detection (account for candle duration and live tick stream)
      const nowSeconds = Math.floor(Date.now() / 1000);
      const tfSeconds = parseTimeframeSeconds(isAdvancedStreaming ? timeframes.ctEntry : timeframes.entry);
      // A candle starting at lastCandle.epoch is active until (lastCandle.epoch + tfSeconds)
      const candleEndEpoch = lastCandle.epoch + tfSeconds;
      const ageSinceCandleEnd = Math.max(0, nowSeconds - candleEndEpoch);
      const effectiveAge = hasLiveTickData ? 0 : ageSinceCandleEnd;

      const isMajorAsset = ['OTC_DJI', 'OTC_NDX', 'OTC_SPC', 'OTC_FTSE', 'frxXAUUSD', 'frxEURUSD', 'frxGBPUSD', 'cryBTCUSD', 'cryETHUSD'].includes(asset) || asset.includes('US30') || asset.includes('NAS100');
      // Max allowed age buffer beyond candle completion (3600s for majors, 1800s for others)
      const maxAgeBuffer = isMajorAsset ? 3600 : 1800; 

      if (effectiveAge > maxAgeBuffer) {
          const ageMinutes = Math.floor((nowSeconds - lastCandle.epoch) / 60);
          console.warn(`[SniperLiveTrade] STALE DATA DETECTED: Last price bar started ${ageMinutes}m ago.`);
          entryData.isMarketClosed = true;
      } else {
          entryData.isMarketClosed = false;
      }
      
      const combinedData = {
          ...entryData,
          ctraderTicks,
          usedBroker,
          multiTimeframe: {
              entry: {
                  granularity: timeframes.entry,
                  candles: entryData.candles || []
              },
              confirm: {
                  granularity: timeframes.confirm,
                  candles: confirmData.candles || []
              },
              htf: {
                  granularity: timeframes.htf,
                  candles: htfData.candles || []
              }
          }
      };

      setLivePrice(combinedData);
      return combinedData;
    } catch (err: any) {
      console.error('Price Fetch Error:', err);
      throw err;
    } finally {
      setIsFetchingPrice(false);
    }
  };

  const handleAnalyze = async (e?: React.FormEvent, directQuery?: string) => {
    if (e) e.preventDefault();
    const currentQuery = directQuery ? directQuery.trim() : query.trim();
    if (!currentQuery || isAnalyzing) return;

    const quotaCheck = checkCanUseAi(userMetadata?.uid, 'sniper', userMetadata);
    if (!quotaCheck.allowed) {
      const limitMsg = quotaCheck.reason || 'Daily AI Limit Reached: Sniper Live AI Signals are capped at 1 request per day.';
      setError(limitMsg);
      setMessages(prev => [...prev, {
        id: `quota-${Date.now()}`,
        type: 'ai',
        content: `🔒 ${limitMsg}`,
        timestamp: Date.now()
      }]);
      return;
    }

    if (!directQuery) {
      setQuery('');
    }
    setIsAnalyzing(true);
    setError(null);

    // Add user message
    const userMsgId = Date.now().toString();
    const userMsg: SniperMessage = {
      id: userMsgId,
      type: 'user',
      content: currentQuery,
      timestamp: Date.now()
    };
    
    if (userMetadata?.uid) {
      const path = `users/${userMetadata.uid}/sniper_messages/${userMsgId}`;
      try {
        const msgRef = doc(db, 'users', userMetadata.uid, 'sniper_messages', userMsgId);
        await setDoc(msgRef, userMsg);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    } else {
      setMessages(prev => [...prev, userMsg]);
    }

    try {
      // 1. Extract asset from query, or fallback to selectedAsset
      const assetMatch = currentQuery.match(/(otc_dji|otc_ndx|otc_spc|otc_ftse|otc_gdaxi|otc_fchi|otc_n225|otc_as51|us30|dow\s?jones|wall\s?street|us100|nasdaq|ndx|us500|s&p500|sp500|spc|uk100|ftse|germany40|dax|france40|cac|japan225|nikkei|n225|australia200|as51|gold|silver|platinum|palladium|brent|wti|audnzd|audcad|audchf|cadchf|cadjpy|chfjpy|euraud|eurcad|eurnzd|gbpaud|gbpcad|gbpnzd|nzdcad|nzdchf|nzdjpy|eurusd|gbpusd|gbpjpy|usdjpy|eurgbp|eurjpy|gbpchf|eurchf|audjpy|nzdjpy|usdchf|audusd|usdcad|nzdusd|btc(?:usd)?|eth(?:usd)?|ltc(?:usd)?|xauusd|xagusd|xptusd|xpdusd|xbrusd|xtiusd|v(?:olatility)?\s?\d{1,3}(?:\s?1[sS])?|boom\s?\d{1,4}|crash\s?\d{1,4}|step|jump\s?\d{1,3}|range|\b[a-zA-Z]{6}\b)/i);
      let asset = assetMatch ? assetMatch[0].toUpperCase().replace(/\s+/g, '') : null;
      
      if (!asset && selectedAsset) {
        asset = selectedAsset.toUpperCase().replace(/\s+/g, '');
      }

      if (!asset) {
        const aiMsgId = (Date.now() + 1).toString();
        const aiMsg: SniperMessage = {
          id: aiMsgId,
          type: 'ai',
          content: `Asset not available, coming soon.`,
          timestamp: Date.now()
        };
        if (userMetadata?.uid) {
          const path = `users/${userMetadata.uid}/sniper_messages/${aiMsgId}`;
          try {
            const msgRef = doc(db, 'users', userMetadata.uid, 'sniper_messages', aiMsgId);
            await setDoc(msgRef, aiMsg);
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, path);
          }
        } else {
          setMessages(prev => [...prev, aiMsg]);
        }
        setIsAnalyzing(false);
        return;
      }

      // 2. Fetch live price from Deriv API with zero artificial delay
      const derivData = await fetchLivePrice(asset);
      
      if (!derivData) {
        throw new Error(`Failed to fetch live market data for ${asset}. Ensure your Deriv API Token is correct.`);
      }

      // 2.5 Level 2 Stream Validation & Hold-Up Ping Protocol
      // If Level 2 depth is missing or there is a stream hold-up, ping Level 2 stream (2s timeout, up to 3 attempts)
      if (!ctraderDepthRef.current || ctraderDepthRef.current.bids.length === 0) {
        try {
          const l2PingRes = await pingLevel2StreamWithRetries(asset, {
            currentPrice: derivData.price,
            maxAttempts: 3,
            timeoutPerPingMs: 2000,
            onPingUpdate: (attempt, max, status) => {
              console.log(`[SniperLiveTrade L2 Ping] ${status}`);
            }
          });
          if (l2PingRes.level2 && l2PingRes.level2.bids?.length > 0) {
            ctraderDepthRef.current = {
              bids: l2PingRes.level2.bids,
              asks: l2PingRes.level2.asks
            };
          }
        } catch (l2PingErr) {
          console.warn("[SniperLiveTrade] L2 ping completed with Level 1 fallback:", l2PingErr);
        }
      }

      // 3. Generate signal using Gemini 3.1 Flash Lite with Institutional SMC logic
      const quantData = derivData.candles
        ? analyzeSMC(
            derivData.candles,
            derivData.multiTimeframe?.confirm?.candles,
            derivData.multiTimeframe?.htf?.candles,
            asset,
            derivData.usedBroker || 'Deriv',
            ctraderDepthRef.current
          )
        : null;
        
      if (quantData && derivData.ctraderTicks) {
          quantData.ctraderTicks = derivData.ctraderTicks;
      }
      console.log(`[SniperLiveTrade] SMC Quant Engine Results:`, quantData);

      let advancedQuantSignal = null;
      try {
          if (derivData.candles && Array.isArray(derivData.candles)) {
              const pipeline = new QuantEnginePipeline();
              const mSeries: MarketSeries = {
                  symbol: asset,
                  bars: derivData.candles.map((c: any) => ({
                      open: c.open, high: c.high, low: c.low, close: c.close, volume: Number(c.volume ?? c.tick_volume ?? 0), timestamp: new Date(c.epoch * 1000)
                  }))
              };
              
              const isForex = !['US30', 'NAS100', 'SPX500', 'CRASH', 'BOOM', 'OTC_'].some(s => asset.toUpperCase().includes(s));
              const assetClass = isForex ? 'FOREX' : 'INDICES';
              const granularity = derivData.multiTimeframe?.entry?.granularity || 900;
              
              // GROUNDED STRATEGY AUTO-SELECTION SYSTEM
              const allStrategies = [
                  'SMT',
                  'STAT_ARB',
                  'VELOCITY',
                  'INDEX_SMT',
                  'INDEX_STAT_ARB',
                  'INDEX_LEAD_LAG',
                  'SINGLE_ASSET_REGIME',
                  'SINGLE_ASSET_MOMENTUM',
                  'SUPPORT_RESISTANCE_POWER',
                  'SMC_ORDER_BLOCK',
                  'LIQUIDITY_SWEEP'
              ];

              const evaluatedStrategies = allStrategies.map(stratId => {
                  return getStrategySuitability(stratId, asset, quantData, style);
              });

              // Sort by suitability score descending
              evaluatedStrategies.sort((a, b) => b.score - a.score);
              const bestMatch = evaluatedStrategies[0];
              console.log(`[SniperLiveTrade] Grounded Strategy Auto-Selector matched:`, bestMatch);

              try {
                  const sig = pipeline.processLiveExecution(
                      bestMatch.strategyId as any, mSeries, mSeries, mSeries,
                      granularity / 60, // period parameter if applicable
                      userSettings?.autotrade?.maxRiskPerTrade || 10000,
                      ctraderDepthRef.current
                  );
                  if (sig) {
                      advancedQuantSignal = {
                          ...sig,
                          strategy: bestMatch.strategyId,
                          strategyName: bestMatch.name,
                          suitabilityScore: bestMatch.score,
                          suitabilityRationale: bestMatch.rationale,
                          strategyDescription: bestMatch.description
                      };
                      console.log(`[SniperLiveTrade] Auto-Selected Strategy Executed:`, advancedQuantSignal);
                  }
              } catch (e) {
                  console.warn(`Quant execution failed for auto-selected strategy ${bestMatch.strategyId}:`, e);
                  
                  // Fallback: Try SINGLE_ASSET_REGIME or SINGLE_ASSET_MOMENTUM if the complex strategy execution fails
                  const fallbackStrat = quantData?.trend === 'RANGING' ? 'SINGLE_ASSET_REGIME' : 'SINGLE_ASSET_MOMENTUM';
                  try {
                      const sig = pipeline.processLiveExecution(
                          fallbackStrat as any, mSeries, mSeries, mSeries,
                          granularity / 60,
                          userSettings?.autotrade?.maxRiskPerTrade || 10000,
                          ctraderDepthRef.current
                      );
                      if (sig) {
                          const suitability = getStrategySuitability(fallbackStrat, asset, quantData, style);
                          advancedQuantSignal = {
                              ...sig,
                              strategy: fallbackStrat,
                              strategyName: suitability.name,
                              suitabilityScore: suitability.score,
                              suitabilityRationale: `Fallback execution: ${suitability.rationale}`,
                              strategyDescription: suitability.description
                          };
                      }
                  } catch (fallbackErr) {
                      console.error("Fallback strategy execution failed:", fallbackErr);
                  }
              }
          }
      } catch (e) {
          console.error("Advanced Quant Engine Error:", e);
      }

      const lowerPromptText = (currentQuery || '').toLowerCase();
      const explicitlyWantsBuy = /\b(buy|bullish|long)\b/.test(lowerPromptText);
      const explicitlyWantsSell = /\b(sell|bearish|short)\b/.test(lowerPromptText);
      const emaRequiredSignal: 'BUY' | 'SELL' | null = (emaFilterEnabled && quantData?.ema200Filter)
        ? (quantData.ema200Filter.trendBias === 'BULLISH' ? 'BUY' : 'SELL')
        : null;
      const explicitlyDemandsCounterEma = Boolean(
        emaRequiredSignal && (
          (emaRequiredSignal === 'BUY' && explicitlyWantsSell && !explicitlyWantsBuy) ||
          (emaRequiredSignal === 'SELL' && explicitlyWantsBuy && !explicitlyWantsSell)
        )
      );
      if (
        emaRequiredSignal &&
        !explicitlyDemandsCounterEma &&
        advancedQuantSignal?.signal &&
        advancedQuantSignal.signal !== 'NEUTRAL' &&
        advancedQuantSignal.signal !== emaRequiredSignal
      ) {
        console.log(`[SniperLiveTrade] 200 EMA Filter vetoed counter-trend quant override (${advancedQuantSignal.signal} vs required ${emaRequiredSignal}).`);
        advancedQuantSignal = null;
      }

      // RPD Optimization & Sniper Mode Filter (ALGORITHMIC VETO): Intercept and reject highly probable fakeouts locally before AI API call
      let result: SignalData | null = null;
      
      const isSniperMode = userSettings?.tradeMode === 'Sniper';
      let isVetoed = false;
      let vetoReason = '';

      if (quantData) {
          if (isSniperMode) {
              // Strict filters for Sniper Mode
              if (quantData.weightedScore.totalScore < 80) {
                  isVetoed = true;
                  vetoReason = `Sniper Mode Active: Confidence Score (${quantData.weightedScore.totalScore}%) is below the strict 80% threshold for High Probability setups.`;
              } else if (quantData.quantMath?.fakeoutProbability > 0.45) {
                  isVetoed = true;
                  vetoReason = `Sniper Mode Active: Fakeout Probability (${(quantData.quantMath.fakeoutProbability * 100).toFixed(0)}%) exceeds the maximum 45% risk tolerance.`;
              }
          } else {
              // Standard filter
              if (quantData.weightedScore.totalScore < 65 && quantData.quantMath?.fakeoutProbability > 0.8) {
                  isVetoed = true;
                  vetoReason = "System detected over 80% statistical probability of a trap/fakeout with extremely weak confidence.";
              }
          }
      } else if (isSniperMode) {
          isVetoed = true;
          vetoReason = "Sniper Mode Active: Quant Engine structural data was unavailable for verification.";
      }

      const getTfLabel = (g: number) => {
          switch (g) {
              case 60: return 'M1';
              case 300: return 'M5';
              case 900: return 'M15';
              case 1800: return 'M30';
              case 3600: return 'H1';
              case 14400: return 'H4';
              case 86400: return 'D1';
              case 604800: return 'W1';
              default: return 'M15';
          }
      };
      const tfLabel = getTfLabel(derivData?.multiTimeframe?.entry?.granularity || 900);

      const confirmTfLabel = getTfLabel(derivData?.multiTimeframe?.confirm?.granularity || 1800);
      const htfTfLabel = getTfLabel(derivData?.multiTimeframe?.htf?.granularity || 3600);
      const streamedEntryBars = derivData?.multiTimeframe?.entry?.candles?.length || derivData?.candles?.length || 0;
      const streamedConfirmBars = derivData?.multiTimeframe?.confirm?.candles?.length || 0;
      const streamedHtfBars = derivData?.multiTimeframe?.htf?.candles?.length || 0;

      setMessages(prev => {
          const filtered = prev.filter(m => m.signal?.id !== 'loading');
          return [...filtered, {
              id: Date.now().toString() + '-pa-stream',
              type: 'ai',
              content: `📡 Streaming ${asset} (${derivData.usedBroker || 'Deriv'} • ${streamedEntryBars} ${tfLabel} / ${streamedConfirmBars} ${confirmTfLabel} / ${streamedHtfBars} ${htfTfLabel} bars). Analyzing Pure Price Action, Multi-Timeframe Trend & Market Structure (${findSniperModelConfig(selectedModel).label})...`,
              signal: { id: 'loading', asset: asset, timeframe: tfLabel, signal: 'NEUTRAL', entryPoints: [0], entryType: 'Market Execution', stopLoss: 0, takeProfits: [0, 0], confidence: 0, analysisBreakdown: [], formattedLotSize: '0.00', reasoning: [], checklist: [], candlestickPatterns: [], insight: '', grade: 'NO TRADE', timestamp: Date.now() } as SignalData
          }];
      });

      const activeLearnedStrategies = await getLearnedStrategies().catch(() => []);

      const effectiveUserSettings: UserSettings = {
        ...(userSettings || ({} as UserSettings)),
        sniperEma200Filter: emaFilterEnabled
      };

      await recordAiUsage(userMetadata?.uid, 'sniper', userMetadata);
      setSniperQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));

      const finalSignal: SignalData = await generateSniperLiveSignal(
        currentQuery,
        style,
        derivData,
        activeLearnedStrategies,
        quantData,
        advancedQuantSignal,
        effectiveUserSettings,
        undefined,
        undefined,
        selectedModel
      );

      finalSignal.timeframe = tfLabel;

      const streamSpotPrice = derivData?.price || finalSignal.priceAtSignal || finalSignal.entryPoints?.[0] || 0;
      const fmtStreamVal = (val: any) => {
          const num = Number(val);
          return Number.isFinite(num) && num !== 0 ? formatPrice(num, asset) : 'N/A';
      };

      const htfTrend = quantData?.tfConfirmation?.htfTrend || quantData?.trend || 'ALIGNED';
      const confirmTrend = quantData?.tfConfirmation?.confirmTrend || quantData?.trend || 'ALIGNED';
      const entryTrend = quantData?.tfConfirmation?.entryTrend || quantData?.trend || finalSignal.signal;
      const mtfAlignmentText = quantData?.tfConfirmation?.allAligned
          ? `100% Aligned (${htfTrend})`
          : `${htfTfLabel}: ${htfTrend} | ${confirmTfLabel}: ${confirmTrend} | ${tfLabel}: ${entryTrend}`;

      const bosStatus = quantData?.smcStructuresSummary?.bos?.label || (quantData?.bos ? 'Confirmed Break of Structure' : 'Holding Within Structural Leg');
      const chochStatus = quantData?.smcStructuresSummary?.choch?.label || (quantData?.choch ? 'Change of Character Detected' : 'No Counter-Trend Reversal Shift');

      const obList = (quantData?.highClarityOBs || []).slice(0, 3).map((o: any) =>
          `  * [${o.timeframe}] ${o.type}: ${fmtStreamVal(o.low)} – ${fmtStreamVal(o.high)} (50% MT: ${fmtStreamVal(o.meanThreshold)})`
      ).join('\n') || '  * Anchored on nearest live swing supply/demand base';

      const fvgList = (quantData?.highClarityFVGs || []).slice(0, 3).map((f: any) =>
          `  * [${f.timeframe}] ${f.type} FVG: ${fmtStreamVal(f.bottom)} – ${fmtStreamVal(f.top)} (50% CE: ${fmtStreamVal(f.consequentEncroachment)})`
      ).join('\n') || '  * No wide unmitigated imbalance gaps inside immediate range';

      const trendLineSummary = (finalSignal.trendLines && finalSignal.trendLines.length > 0)
          ? finalSignal.trendLines.map((tl: any) =>
              `  * ${tl.name} (${tl.timeframe || tfLabel}, ${tl.slope}): ${fmtStreamVal(tl.priceStart)} → ${fmtStreamVal(tl.priceEnd)}${tl.description ? ` — ${tl.description}` : ''}`
          ).join('\n')
          : '  * Dynamic EMA 20/50/200 & structural swing slope guiding direction';

      const activeEma200: Ema200FilterSummary | undefined = finalSignal.ema200Filter || (quantData?.ema200Filter ? { ...quantData.ema200Filter, enabled: emaFilterEnabled } : undefined);
      const emaSummaryLine = activeEma200
        ? ` 100/200 EMA & Multi-Tool Confluence (${activeEma200.enabled ? 'ACTIVE' : 'ADVISORY'}): ${activeEma200.alignmentLabel} — look for ${activeEma200.allowedDirection === 'BUY_ONLY' ? 'BUYS ONLY' : 'SELLS ONLY'} (${activeEma200.whatToLookFor})`
        : '';

      const executiveSummaryText = `${asset} is streaming at ${fmtStreamVal(streamSpotPrice)} (${derivData?.usedBroker || 'Deriv'}). Multi-Timeframe Trend & Market Structure favor a ${finalSignal.signal} (${finalSignal.entryType}, ${finalSignal.confidence}% confidence) setup: HTF (${htfTfLabel}) is ${htfTrend}, Entry (${tfLabel}) is ${entryTrend}, with ${bosStatus} inside a ${quantData?.currentZone || 'balanced'} zone${quantData?.isInOTE ? ' (inside OTE sweet spot)' : ''}.${emaSummaryLine} Entry is calibrated at ${finalSignal.entryRange ? `${fmtStreamVal(finalSignal.entryRange.min)} – ${fmtStreamVal(finalSignal.entryRange.max)}` : fmtStreamVal(finalSignal.entryPoints?.[0])} with structural SL invalidation at ${fmtStreamVal(finalSignal.stopLoss)}.`;

      const richInsightMarkdown = `# 📈 PURE PRICE ACTION & STRUCTURE ANALYSIS

### EXECUTIVE SUMMARY
${executiveSummaryText}

---

### 📡 STREAMING FEED & MULTI-TIMEFRAME TREND
- **Stream Source**: ${derivData?.usedBroker || 'Deriv'} Live Feed @ ${fmtStreamVal(streamSpotPrice)}
- **Streamed Bars Analyzed**: ${streamedEntryBars} (${tfLabel}) | ${streamedConfirmBars} (${confirmTfLabel}) | ${streamedHtfBars} (${htfTfLabel})
- **MTF Trend Alignment**: ${mtfAlignmentText}
${activeEma200 ? `- **100/200 EMA & Trend Confluence (${activeEma200.enabled ? 'ACTIVE' : 'OFF'})**: ${activeEma200.alignmentLabel} | Price ${activeEma200.pricePosition} 200 EMA (${fmtStreamVal(activeEma200.entryEma200)}) & ${activeEma200.ema100Position || 'N/A'} 100 EMA (${activeEma200.entryEma100 ? fmtStreamVal(activeEma200.entryEma100) : 'N/A'}) | Stack: ${activeEma200.emaStackBias || 'MIXED'} | SuperTrend: ${activeEma200.supertrendBias || 'N/A'} | ADX: ${activeEma200.adx ?? 'N/A'} | **What To Look For**: ${activeEma200.whatToLookFor}\n` : ''}- **Dynamic Trend Structure**: EMA 20: ${fmtStreamVal(quantData?.ema20)} | EMA 50: ${fmtStreamVal(quantData?.ema50)} | EMA 100: ${fmtStreamVal(quantData?.ema100 || activeEma200?.entryEma100)} | EMA 200: ${fmtStreamVal(quantData?.ema200)}
- **Market Regime**: ${quantData?.regime || quantData?.markovRegime?.currentRegime || 'STRUCTURAL_FLOW'}

### 🏛️ MARKET STRUCTURE & LIQUIDITY MAP
- **Swing Range**: Last Swing High ${fmtStreamVal(quantData?.lastSwingHigh)} | Last Swing Low ${fmtStreamVal(quantData?.lastSwingLow)}
- **Break of Structure (BOS)**: ${bosStatus}
- **Change of Character (CHoCH)**: ${chochStatus}
- **Premium / Discount & OTE**: ${quantData?.currentZone || 'EQUILIBRIUM'} ${quantData?.isInOTE ? '(Inside 62%–79% Optimal Trade Entry)' : ''}
- **Strong / Weak Liquidity Targets**:
  * Protected Floor (Strong Low): ${quantData?.strongWeakLevels?.strongLow ? fmtStreamVal(quantData.strongWeakLevels.strongLow.price) : 'N/A'} | Target SSL (Weak Low): ${quantData?.strongWeakLevels?.weakLow ? fmtStreamVal(quantData.strongWeakLevels.weakLow.price) : fmtStreamVal(quantData?.liquidityHeatmap?.nearestSSL?.price)}
  * Protected Ceiling (Strong High): ${quantData?.strongWeakLevels?.strongHigh ? fmtStreamVal(quantData.strongWeakLevels.strongHigh.price) : 'N/A'} | Target BSL (Weak High): ${quantData?.strongWeakLevels?.weakHigh ? fmtStreamVal(quantData.strongWeakLevels.weakHigh.price) : fmtStreamVal(quantData?.liquidityHeatmap?.nearestBSL?.price)}

### 🕯️ PRICE ACTION ZONES & CONFIRMATION
- **Active Order Blocks**:
${obList}
- **Fair Value Gaps (FVG)**:
${fvgList}
- **Candlestick Confirmation**: ${finalSignal.confirmationPattern || 'Structural displacement & wick rejection'}${finalSignal.candlestickPatterns?.length ? ` (${finalSignal.candlestickPatterns.join(', ')})` : ''}
- **Trigger Logic**: ${finalSignal.triggerConditions?.retestLogic || 'Hold structural level and confirm displacement close'}
- **Trendlines & Structural Slopes**:
${trendLineSummary}

### 🎯 STRUCTURAL EXECUTION & INVALIDATION
- **Execution Bias**: ${finalSignal.signal} (${finalSignal.entryType}) | **Grade**: ${finalSignal.grade || 'A'}
- **Entry Zone**: ${finalSignal.entryRange ? `${fmtStreamVal(finalSignal.entryRange.min)} – ${fmtStreamVal(finalSignal.entryRange.max)}` : fmtStreamVal(finalSignal.entryPoints?.[0])}
- **Structural Stop Loss**: ${fmtStreamVal(finalSignal.stopLoss)}
- **Take Profit Targets**: ${finalSignal.takeProfits?.map((tp, idx) => `TP${idx + 1}: ${fmtStreamVal(tp)}`).join(' | ') || 'N/A'}`;

      result = JSON.parse(JSON.stringify({
          ...finalSignal,
          ...(activeEma200 ? { ema200Filter: activeEma200 } : {}),
          usedBroker: derivData?.usedBroker || 'Deriv',
          insight: richInsightMarkdown
      }));
      
      // 3.5 Log the trade into global analysis history for manual Win/Loss tracking
      if (result && result.signal && result.signal !== 'NEUTRAL') {
          try {
              // Strip ID and timestamp to let saveAnalysis re-apply it properly for journal
              const { id, timestamp, ...dataToSave } = result;
              await saveAnalysis(dataToSave);
              
              // Record a neural lesson from the recent trade log asynchronously
              generateLessonFromTradeLog().catch(err => console.error("Failed to generate neural lesson", err));
          } catch (e) {
              console.warn("Failed to log sniper trade to history journal:", e);
          }
      }

      // Add AI message
      const aiMsgId = (Date.now() + 1).toString();
      const aiMsg: SniperMessage = {
        id: aiMsgId,
        type: 'ai',
        content: `Neural analysis complete for ${result.asset}.`,
        signal: result,
        timestamp: Date.now()
      };
      
      if (userMetadata?.uid) {
        const path = `users/${userMetadata.uid}/sniper_messages/${aiMsgId}`;
        try {
          const msgRef = doc(db, 'users', userMetadata.uid, 'sniper_messages', aiMsgId);
          await setDoc(msgRef, JSON.parse(JSON.stringify(aiMsg)));
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, path);
        }
      } else {
        setMessages(prev => [...prev, aiMsg]);
      }
    } catch (err: any) {
      const isGeminiError = err.message?.toLowerCase().includes('gemini') || err.message?.toLowerCase().includes('api key');
      setError(err.message || 'Failed to generate setup. Please try again.');
      // Add error message to chat
      const errorMsgId = (Date.now() + 1).toString();
      const errorMsg: SniperMessage = {
        id: errorMsgId,
        type: 'ai',
        content: `System Anomaly: ${isGeminiError ? 'Gemini AI Key is missing or invalid. Please check your Settings.' : (err.message || 'Neural link failed.')}`,
        timestamp: Date.now()
      };
      
      if (userMetadata?.uid) {
        const path = `users/${userMetadata.uid}/sniper_messages/${errorMsgId}`;
        try {
          const msgRef = doc(db, 'users', userMetadata.uid, 'sniper_messages', errorMsgId);
          await setDoc(msgRef, errorMsg);
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, path);
        }
      } else {
        setMessages(prev => [...prev, errorMsg]);
      }
    } finally {
      setIsAnalyzing(false);
    }
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 2000);
  };

  const tradingStyles: { id: TradingStyle; label: string }[] = [
    { id: 'scalping(1 to 15mins)', label: 'Scalp' },
    { id: 'day trading(1 to 2hrs)', label: 'Day' },
    { id: 'swing trading', label: 'Swing' }
  ];

  const SUPPORTED_ASSETS = [
    { category: 'Global Indices', items: ['US 30 (OTC_DJI)', 'US 100 (OTC_NDX)', 'US 500 (OTC_SPC)', 'Europe 50 (OTC_STOXX50E)', 'Germany 40 (OTC_GDAXI)', 'France 40 (OTC_FCHI)', 'Japan 225 (OTC_N225)', 'Australia 200 (OTC_AS51)'] },
    { category: 'Forex Majors & Commodities', items: ['EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD', 'EURGBP', 'EURJPY', 'GBPCHF', 'XAUUSD (Gold)', 'SILVER', 'BRENT', 'WTI'] },
    { category: 'Forex Minors & Crosses', items: ['AUDNZD', 'AUDCAD', 'AUDCHF', 'AUDJPY', 'CADCHF', 'CADJPY', 'CHFJPY', 'EURAUD', 'EURCAD', 'EURCHF', 'EURNZD', 'GBPAUD', 'GBPCAD', 'GBPNZD', 'NZDCAD', 'NZDCHF', 'NZDJPY'] },
    { category: 'Crypto', items: ['BTCUSD', 'ETHUSD', 'LTCUSD'] },
    { category: 'Volatility Indices', items: ['V10', 'V25', 'V50', 'V75', 'V100', 'V10 (1s)', 'V25 (1s)', 'V50 (1s)', 'V75 (1s)', 'V100 (1s)'] },
    { category: 'Boom/Crash', items: [
      'Boom 1000, 500, 300', 
      'Boom 900, 600, 150, 50', 
      'Crash 1000, 500, 300', 
      'Crash 900, 600, 150, 50'
    ] },
    { category: 'Other', items: ['Step Index', 'Jump 10, 25, 50, 100', 'Range Break 100, 200'] }
  ];

  const renderLocked = () => (
    <div className="flex flex-col items-center justify-center py-20 text-center px-6">
      <div className="w-24 h-24 bg-rose-500/10 rounded-[2.5rem] flex items-center justify-center text-rose-500 mb-8 border border-rose-500/20 shadow-[0_0_30px_rgba(244,63,94,0.1)]">
        <Lock className="w-10 h-10" />
      </div>
      <h2 className="text-3xl font-black text-slate-900 dark:text-white mb-4 uppercase tracking-tighter italic">Sniper Access Restricted</h2>
      <p className="text-slate-400 max-w-md mb-10 text-sm leading-relaxed">
        The Sniper Live Trade engine requires high-level clearance. 
        Request authorization to access institutional-grade setups powered by GreyAlpha's Quantitative Neural Engine.
      </p>
      <button 
        onClick={handleRequestAccess}
        className="px-12 py-4 bg-emerald-500 hover:bg-emerald-400 text-white font-black uppercase tracking-widest rounded-2xl transition-all shadow-lg shadow-emerald-500/20 active:scale-95"
      >
        Request Clearance
      </button>
    </div>
  );

  const renderPending = () => (
    <div className="flex flex-col items-center justify-center py-20 text-center px-6">
      <div className="w-24 h-24 bg-amber-500/10 rounded-[2.5rem] flex items-center justify-center text-amber-500 mb-8 border border-amber-500/20 animate-pulse">
        <Clock className="w-10 h-10" />
      </div>
      <h2 className="text-3xl font-black text-slate-900 dark:text-white mb-4 uppercase tracking-tighter italic">Clearance Pending</h2>
      <p className="text-slate-400 max-w-md mb-10 text-sm leading-relaxed">
        Your request for Sniper access is currently being processed by the Neural Oversight team. 
        Neural links will be established once verification is complete.
      </p>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50/15 dark:bg-[#070b14]/50 text-slate-800 dark:text-slate-200 font-sans selection:bg-emerald-500/30 transition-colors duration-300 relative">
      <div aria-hidden="true" className="fixed inset-0 backdrop-blur-xl pointer-events-none -z-10" />
      {/* Header */}
      <header className="sticky top-0 z-50 bg-white/80 dark:bg-[#020617]/80 backdrop-blur-xl border-b border-slate-200 dark:border-slate-800/50 px-3 py-1.5 sm:px-4 sm:py-2 transition-colors duration-300">
        <div className="w-full max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 lg:px-4">
          <div className="flex items-center justify-between w-full sm:w-auto gap-3">
            <button 
              onClick={onBack}
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800/50 rounded-xl transition-colors group"
            >
              <ArrowLeft className="w-4 h-4 text-slate-500 dark:text-slate-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors" />
            </button>
            <div className="flex items-center gap-1.5 sm:hidden">
              {/* Mobile Model Selector */}
              <div className="relative" ref={modelDropdownRef}>
                {(() => {
                  const activeConfig = findSniperModelConfig(selectedModel);
                  let btnClass = 'bg-emerald-500/10 dark:bg-emerald-950/40 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20';
                  let dotClass = 'bg-emerald-500 shadow-emerald-500/50';
                  let textClass = 'text-emerald-700 dark:text-emerald-300';

                  if (activeConfig.isRed) {
                    btnClass = 'bg-red-500/10 dark:bg-red-950/40 border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20';
                    dotClass = 'bg-red-500 shadow-red-500/50';
                    textClass = 'text-red-700 dark:text-red-300';
                  } else if (activeConfig.isBlue) {
                    btnClass = 'bg-sky-500/10 dark:bg-sky-950/40 border-sky-500/30 text-sky-600 dark:text-sky-400 hover:bg-sky-500/20';
                    dotClass = 'bg-sky-500 shadow-sky-500/50';
                    textClass = 'text-sky-700 dark:text-sky-300';
                  } else if (activeConfig.isPurple) {
                    btnClass = 'bg-purple-500/10 dark:bg-purple-950/40 border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-500/20';
                    dotClass = 'bg-purple-500 shadow-purple-500/50';
                    textClass = 'text-purple-700 dark:text-purple-300';
                  }

                  return (
                    <button
                      onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
                      className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-mono font-bold transition-all ${btnClass}`}
                      title="Select Sniper Model"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full animate-pulse ${dotClass}`} />
                      <span className={textClass}>{activeConfig.label}</span>
                      <ChevronDown className={`w-3 h-3 opacity-60 transition-transform ${isModelDropdownOpen ? 'rotate-180' : ''}`} />
                    </button>
                  );
                })()}

                <AnimatePresence>
                  {isModelDropdownOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 6, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.95 }}
                      transition={{ duration: 0.15 }}
                      className="absolute top-full left-0 mt-2 w-52 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-1.5 z-50 divide-y divide-slate-100 dark:divide-slate-800/60"
                    >
                      <div className="px-2 py-1">
                        <span className="text-[9px] font-mono font-bold tracking-wider text-slate-400 dark:text-slate-500 uppercase">
                          Sniper Model
                        </span>
                      </div>
                      <div className="pt-1 space-y-1">
                        {SNIPER_MODEL_CONFIGS.map((cfg) => {
                          const isSelected = selectedModel === cfg.id;
                          let itemBtnClass = 'hover:bg-emerald-500/10 text-slate-700 dark:text-slate-300';
                          let dotColor = 'bg-emerald-500';
                          let itemTextClass = 'text-slate-700 dark:text-slate-300';
                          let checkColor = 'text-emerald-500';

                          if (cfg.isRed) {
                            itemBtnClass = 'hover:bg-red-500/10 text-slate-700 dark:text-slate-300';
                            dotColor = 'bg-red-500';
                            itemTextClass = 'text-red-600 dark:text-red-400';
                            checkColor = 'text-red-500';
                          } else if (cfg.isBlue) {
                            itemBtnClass = 'hover:bg-sky-500/10 text-slate-700 dark:text-slate-300';
                            dotColor = 'bg-sky-500';
                            itemTextClass = 'text-sky-600 dark:text-sky-400';
                            checkColor = 'text-sky-500';
                          } else if (cfg.isPurple) {
                            itemBtnClass = 'hover:bg-purple-500/10 text-slate-700 dark:text-slate-300';
                            dotColor = 'bg-purple-500';
                            itemTextClass = 'text-purple-600 dark:text-purple-400 font-bold';
                            checkColor = 'text-purple-500';
                          }

                          return (
                            <button
                              key={cfg.id}
                              onClick={() => handleSelectSniperModel(cfg.id)}
                              className={`w-full flex items-center justify-between p-1.5 rounded-lg text-left transition-all ${
                                isSelected ? 'bg-slate-100 dark:bg-slate-800 font-bold' : itemBtnClass
                              }`}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                                <div className="flex flex-col">
                                  <span className={`text-[11px] font-mono font-bold ${itemTextClass}`}>{cfg.label}</span>
                                  {cfg.sublabel ? <span className="text-[8px] text-slate-400 font-mono">{cfg.sublabel}</span> : null}
                                </div>
                              </div>
                              {isSelected && <Check className={`w-3.5 h-3.5 ${checkColor}`} />}
                            </button>
                          );
                        })}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Daily AI Quota Badge (Mobile) */}
              {sniperQuota.isAdmin || sniperQuota.isUnlimited ? (
                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-500 font-bold border border-emerald-500/20">
                  {sniperQuota.isAdmin ? 'Admin' : 'Unlimited'}
                </span>
              ) : (
                <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded font-bold border ${
                  sniperQuota.sniper >= sniperQuota.maxPerService
                    ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                    : 'bg-blue-500/10 text-blue-500 border-blue-500/20'
                }`}>
                  AI: {sniperQuota.sniper}/{sniperQuota.maxPerService}
                </span>
              )}

              {/* Master Stream Flush Trigger (Mobile) */}
              <button
                id="btn-mobile-flush-stream"
                onClick={() => handleFlushMarketStream()}
                disabled={isFlushingLiveStream}
                className={`p-1.5 rounded-lg transition-all border cursor-pointer ${
                  isFlushingLiveStream
                    ? 'bg-emerald-500/20 text-emerald-500 border-emerald-500/40 animate-pulse'
                    : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700/80 text-slate-600 dark:text-slate-300 border-slate-200/60 dark:border-slate-700/60'
                }`}
                title="Flush Live Market Data Streams (L1 Deriv + L2 cTrader Depth)"
                aria-label="Flush Market Stream"
              >
                <RotateCw className={`w-4 h-4 ${isFlushingLiveStream ? 'animate-spin text-emerald-500' : ''}`} />
              </button>

              {typeof window !== 'undefined' && 'Notification' in window && (
                <button
                  onClick={handleToggleNotifications}
                  className={`p-1.5 rounded-lg transition-all group ${
                    notificationPermission === 'granted'
                      ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 hover:bg-emerald-500/20'
                      : notificationPermission === 'denied'
                      ? 'bg-rose-500/10 text-rose-500 border border-rose-500/20 opacity-60'
                      : 'bg-amber-500/10 text-amber-500 border border-amber-500/20 hover:bg-amber-500/20 animate-pulse'
                  }`}
                  title={
                    notificationPermission === 'granted'
                      ? "Notifications Active"
                      : notificationPermission === 'denied'
                      ? "Notifications Blocked"
                      : "Subscribe to Trade Alerts"
                  }
                >
                  {notificationPermission === 'granted' ? (
                    <Bell className="w-4 h-4 text-emerald-500" />
                  ) : (
                    <BellOff className="w-4 h-4" />
                  )}
                </button>
              )}
              {messages.length > 0 && (
                <div className="relative">
                  <AnimatePresence>
                    {showDeleteConfirm && (
                      <motion.div 
                        initial={{ opacity: 0, scale: 0.9, x: 10 }}
                        animate={{ opacity: 1, scale: 1, x: 0 }}
                        exit={{ opacity: 0, scale: 0.9, x: 10 }}
                        className="absolute right-full mr-2 top-0 bottom-0 flex items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 shadow-xl z-10 whitespace-nowrap"
                      >
                        <span className="text-[9px] font-bold text-slate-500 uppercase tracking-widest">Clear History?</span>
                        <button 
                          onClick={handleClearChat}
                          className="text-[9px] font-black text-rose-500 uppercase tracking-widest hover:bg-rose-500/10 px-1.5 py-0.5 rounded transition-colors"
                        >
                          Confirm
                        </button>
                        <button 
                          onClick={() => setShowDeleteConfirm(false)}
                          className="text-[9px] font-black text-slate-400 uppercase tracking-widest hover:bg-slate-100 dark:hover:bg-slate-800 px-1.5 py-0.5 rounded transition-colors"
                        >
                          Cancel
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <button 
                    onClick={() => setShowDeleteConfirm(!showDeleteConfirm)}
                    className={`p-1.5 rounded-lg transition-colors group ${showDeleteConfirm ? 'bg-rose-100 dark:bg-rose-500/20' : 'hover:bg-rose-100 dark:hover:bg-rose-500/10'}`}
                    title="Clear Neural History"
                  >
                    <Trash2 className={`w-4 h-4 transition-colors ${showDeleteConfirm ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400 group-hover:text-rose-500'}`} />
                  </button>
                </div>
              )}
              <ThemeToggleButton />
            </div>
          </div>
          
          <div className="flex items-center gap-2 sm:gap-2.5">
            <div className="w-7 h-7 sm:w-8 sm:h-8 bg-emerald-500/10 rounded-lg sm:rounded-xl flex items-center justify-center border border-emerald-500/20 shadow-[0_0_12px_rgba(16,185,129,0.1)] flex-shrink-0">
              <Target className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-emerald-500" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-bold bg-gradient-to-r from-slate-900 to-slate-600 dark:from-white dark:to-slate-400 bg-clip-text text-transparent">
                Sniper Live Trade
              </h1>
              <div className="flex items-center gap-1.5">
                <span className="flex h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-[8px] sm:text-[9px] font-bold uppercase tracking-widest text-emerald-600 dark:text-emerald-500/70">Live Market Feed</span>
              </div>
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-1.5">
            {/* Desktop Model Selector */}
            <div className="relative" ref={modelDropdownRef}>
              {(() => {
                const activeConfig = findSniperModelConfig(selectedModel);
                let btnClass = 'bg-emerald-500/10 dark:bg-emerald-950/40 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20';
                let dotClass = 'bg-emerald-500 shadow-emerald-500/50';
                let textClass = 'text-emerald-700 dark:text-emerald-300';

                if (activeConfig.isRed) {
                  btnClass = 'bg-red-500/10 dark:bg-red-950/40 border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/20';
                  dotClass = 'bg-red-500 shadow-red-500/50';
                  textClass = 'text-red-700 dark:text-red-300';
                } else if (activeConfig.isBlue) {
                  btnClass = 'bg-sky-500/10 dark:bg-sky-950/40 border-sky-500/30 text-sky-600 dark:text-sky-400 hover:bg-sky-500/20';
                  dotClass = 'bg-sky-500 shadow-sky-500/50';
                  textClass = 'text-sky-700 dark:text-sky-300';
                } else if (activeConfig.isPurple) {
                  btnClass = 'bg-purple-500/10 dark:bg-purple-950/40 border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-500/20';
                  dotClass = 'bg-purple-500 shadow-purple-500/50';
                  textClass = 'text-purple-700 dark:text-purple-300';
                }

                return (
                  <button
                    onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl border transition-all backdrop-blur-md cursor-pointer shadow-xs ${btnClass}`}
                    title="Select Sniper Model"
                    aria-label="Select Intelligence Model"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full animate-pulse shadow-xs ${dotClass}`} />
                    <div className="flex flex-col items-start text-left">
                      <span className={`text-[11px] font-bold tracking-tight uppercase font-mono ${textClass}`}>
                        {activeConfig.label}
                      </span>
                    </div>
                    <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform duration-200 ml-0.5 ${isModelDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>
                );
              })()}

              <AnimatePresence>
                {isModelDropdownOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.96 }}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="absolute top-full right-0 mt-2 w-64 bg-white/95 dark:bg-slate-900/95 backdrop-blur-2xl border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-1.5 z-50 divide-y divide-slate-100 dark:divide-slate-800/60"
                  >
                    <div className="px-2.5 py-1">
                      <span className="text-[9px] font-mono font-bold tracking-wider text-slate-400 dark:text-slate-500 uppercase">
                        Select Sniper Model
                      </span>
                    </div>
                    <div className="pt-1 space-y-1">
                      {SNIPER_MODEL_CONFIGS.map((cfg) => {
                        const isSelected = selectedModel === cfg.id;
                        let btnClasses = 'hover:bg-emerald-500/5 dark:hover:bg-emerald-950/20 text-slate-700 dark:text-slate-300 border border-transparent hover:border-emerald-500/20';
                        let selectedClasses = 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-bold';
                        let dotClass = 'bg-emerald-500';
                        let textClass = '';
                        let checkClass = 'text-emerald-500';

                        if (cfg.isRed) {
                          btnClasses = 'hover:bg-red-500/5 dark:hover:bg-red-950/20 text-slate-700 dark:text-slate-300 border border-transparent hover:border-red-500/20';
                          selectedClasses = 'bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 font-bold';
                          dotClass = 'bg-red-500';
                          textClass = 'text-red-600 dark:text-red-400';
                          checkClass = 'text-red-500';
                        } else if (cfg.isBlue) {
                          btnClasses = 'hover:bg-sky-500/5 dark:hover:bg-sky-950/20 text-slate-700 dark:text-slate-300 border border-transparent hover:border-sky-500/20';
                          selectedClasses = 'bg-sky-500/10 border border-sky-500/30 text-sky-600 dark:text-sky-400 font-bold';
                          dotClass = 'bg-sky-500';
                          textClass = 'text-sky-600 dark:text-sky-400';
                          checkClass = 'text-sky-500';
                        } else if (cfg.isPurple) {
                          btnClasses = 'hover:bg-purple-500/5 dark:hover:bg-purple-950/20 text-slate-700 dark:text-slate-300 border border-transparent hover:border-purple-500/20';
                          selectedClasses = 'bg-purple-500/10 border border-purple-500/30 text-purple-600 dark:text-purple-400 font-bold';
                          dotClass = 'bg-purple-500';
                          textClass = 'text-purple-600 dark:text-purple-400';
                          checkClass = 'text-purple-500';
                        }

                        return (
                          <button
                            key={cfg.id}
                            onClick={() => handleSelectSniperModel(cfg.id)}
                            className={`w-full flex items-center justify-between p-2 rounded-xl text-left transition-all cursor-pointer ${
                              isSelected ? selectedClasses : btnClasses
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <div className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                              <div>
                                <div className="flex items-center gap-1">
                                  <span className={`text-[11px] font-bold font-mono ${isSelected ? '' : textClass}`}>
                                    {cfg.label}
                                  </span>
                                </div>
                                {cfg.sublabel ? (
                                  <span className="text-[9px] text-slate-400 font-mono block">
                                    {cfg.sublabel}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            {isSelected && (
                              <Check className={`w-3.5 h-3.5 ${checkClass}`} />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Daily AI Quota Badge (Desktop) */}
            {sniperQuota.isAdmin || sniperQuota.isUnlimited ? (
              <span className="text-[10px] font-mono px-2 py-1 rounded-xl bg-emerald-500/10 text-emerald-500 font-bold border border-emerald-500/20">
                {sniperQuota.tierLabel}
              </span>
            ) : (
              <span className={`text-[10px] font-mono px-2 py-1 rounded-xl font-bold border ${
                sniperQuota.sniper >= sniperQuota.maxPerService
                  ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                  : 'bg-blue-500/10 text-blue-500 border-blue-500/20'
              }`}>
                AI: {sniperQuota.sniper}/{sniperQuota.maxPerService} used
              </span>
            )}

            {/* Master Stream Flush Trigger (Desktop) */}
            <button
              id="btn-desktop-flush-stream"
              onClick={() => handleFlushMarketStream()}
              disabled={isFlushingLiveStream}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-bold font-mono transition-all cursor-pointer ${
                isFlushingLiveStream
                  ? 'bg-emerald-500/20 text-emerald-500 border-emerald-500/40 animate-pulse'
                  : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-200 border-slate-200/60 dark:border-slate-700/60 hover:text-emerald-500'
              }`}
              title="Flush Live Market Data Streams (L1 Deriv + L2 cTrader Depth)"
              aria-label="Flush Market Streams"
            >
              <RotateCw className={`w-3 h-3 ${isFlushingLiveStream ? 'animate-spin text-emerald-500' : ''}`} />
              <span className="hidden md:inline">{isFlushingLiveStream ? 'Flushing...' : 'Flush Stream'}</span>
            </button>

            {typeof window !== 'undefined' && 'Notification' in window && (
              <button
                onClick={handleToggleNotifications}
                className={`p-1.5 rounded-xl transition-all group ${
                  notificationPermission === 'granted'
                    ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 hover:bg-emerald-500/20'
                    : notificationPermission === 'denied'
                    ? 'bg-rose-500/10 text-rose-500 border border-rose-500/20 opacity-60'
                    : 'bg-amber-500/10 text-amber-500 border border-amber-500/20 hover:bg-amber-500/20 animate-pulse'
                }`}
                title={
                  notificationPermission === 'granted'
                    ? "Trade Alerts Enabled (Active)"
                    : notificationPermission === 'denied'
                    ? "Trade Alerts Blocked"
                    : "Subscribe to Trade Alerts"
                }
              >
                {notificationPermission === 'granted' ? (
                  <Bell className="w-4 h-4 text-emerald-500" />
                ) : (
                  <BellOff className="w-4 h-4" />
                )}
              </button>
            )}
            {messages.length > 0 && (
              <div className="relative">
                <AnimatePresence>
                  {showDeleteConfirm && (
                    <motion.div 
                      initial={{ opacity: 0, scale: 0.9, x: 10 }}
                      animate={{ opacity: 1, scale: 1, x: 0 }}
                      exit={{ opacity: 0, scale: 0.9, x: 10 }}
                      className="absolute right-full mr-2 top-0 bottom-0 flex items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 shadow-xl z-10 whitespace-nowrap"
                    >
                      <span className="text-[9px] font-bold text-slate-500 uppercase tracking-widest">Clear History?</span>
                      <button 
                        onClick={handleClearChat}
                        className="text-[9px] font-black text-rose-500 uppercase tracking-widest hover:bg-rose-500/10 px-1.5 py-0.5 rounded transition-colors"
                      >
                        Confirm
                      </button>
                      <button 
                        onClick={() => setShowDeleteConfirm(false)}
                        className="text-[9px] font-black text-slate-400 uppercase tracking-widest hover:bg-slate-100 dark:hover:bg-slate-800 px-1.5 py-0.5 rounded transition-colors"
                      >
                        Cancel
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
                <button 
                  onClick={() => setShowDeleteConfirm(!showDeleteConfirm)}
                  className={`p-1.5 rounded-xl transition-colors group ${showDeleteConfirm ? 'bg-rose-100 dark:bg-rose-500/20' : 'hover:bg-rose-100 dark:hover:bg-rose-500/10'}`}
                  title="Clear Neural History"
                >
                  <Trash2 className={`w-4 h-4 transition-colors ${showDeleteConfirm ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400 group-hover:text-rose-500'}`} />
                </button>
              </div>
            )}
            <FullscreenToggleButton />
            <ThemeToggleButton />
          </div>
        </div>
      </header>

      <main className="w-full max-w-7xl mx-auto px-2.5 sm:px-6 lg:px-8 py-3 sm:py-4 pb-48 md:pb-32">
        {accessStatus === 'locked' ? renderLocked() : accessStatus === 'pending' ? renderPending() : (
          <>
            {/* Monday/Friday Warning Banner */}
            {([1, 5].includes(new Date().getDay())) && (
              <div className="mb-3 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-bold text-amber-600 dark:text-amber-500 uppercase tracking-widest mb-0.5">Trading Day Warning</h3>
                  <p className="text-[11px] text-amber-700 dark:text-amber-400/80 leading-relaxed">
                    Historical logs restrict high-confidence trading on Mondays and Fridays due to lower profitability and market unpredictability. Capital preservation is priority.
                  </p>
                </div>
              </div>
            )}

            {/* cTrader TLS Connection Fallback Alert */}
            {ctraderConnectionError && (
              <div className="mb-3 p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl flex items-start gap-2.5 relative overflow-hidden">
                <AlertCircle className="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h3 className="text-xs font-bold text-rose-600 dark:text-rose-400 uppercase tracking-widest mb-0.5">
                    ⚡ cTrader Connection Notice
                  </h3>
                  <p className="text-[11px] text-rose-700 dark:text-rose-300/80 leading-relaxed">
                    TLS reset encountered on Open API port 5035. Backup high-fidelity Deriv stream active with full institutional indicators.
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      onClick={() => {
                        setSelectedStreamingMode('Standard');
                        setCTraderConnectionError(null);
                      }}
                      className="px-2.5 py-1 bg-rose-500 hover:bg-rose-600 text-white rounded-lg text-[9px] font-bold uppercase tracking-wider transition-colors cursor-pointer"
                    >
                      Use Standard (Deriv)
                    </button>
                    <button
                      onClick={() => {
                        setCTraderConnectionError(null);
                      }}
                      className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-lg text-[9px] font-bold uppercase tracking-wider transition-colors cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Style Selector */}
            <div className="mb-3.5 sticky top-12 sm:top-14 z-30 bg-slate-50/90 dark:bg-[#020617]/90 backdrop-blur-md py-1.5 transition-colors duration-300">
              <div className="flex items-center justify-between mb-1.5 px-1">
                <label className="text-[9px] font-black uppercase tracking-[0.18em] text-slate-400 dark:text-slate-500">
                  Execution Style
                </label>
                <button 
                  onClick={() => setShowAssets(!showAssets)}
                  className="text-[9px] font-black uppercase tracking-widest text-emerald-500 hover:text-emerald-400 transition-colors flex items-center gap-1"
                >
                  <Activity className="w-2.5 h-2.5" />
                  {showAssets ? 'Hide Assets' : 'Supported Assets'}
                </button>
              </div>
              
              <AnimatePresence>
                {showAssets && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    className="overflow-hidden mb-3"
                  >
                    <div className="bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800/50 rounded-xl p-3 grid grid-cols-2 md:grid-cols-4 gap-3">
                      {SUPPORTED_ASSETS.map((cat) => (
                        <div key={cat.category}>
                          <h4 className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-1">{cat.category}</h4>
                          <ul className="space-y-0.5">
                            {cat.items.map((item) => (
                              <li key={item} className="text-[9px] text-slate-400 dark:text-slate-500 font-medium">{item}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="flex items-center gap-1.5 sm:gap-2">
                <div className="grid grid-cols-3 gap-1 sm:gap-1.5 bg-white dark:bg-slate-900/50 p-1 rounded-xl sm:rounded-2xl border border-slate-200 dark:border-slate-800/50 shadow-xs flex-1">
                  {tradingStyles.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => setStyle(s.id)}
                      className={`py-1.5 sm:py-2 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-bold transition-all ${
                        style === s.id 
                          ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/20' 
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="relative z-50">
                  <button
                    onClick={() => setShowTimeframeSettings(!showTimeframeSettings)}
                    className={`p-1.5 sm:p-2 bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800/50 rounded-xl sm:rounded-2xl transition-colors shadow-xs ${showTimeframeSettings ? 'text-emerald-500 dark:text-emerald-400' : 'text-slate-500 hover:text-emerald-500 dark:text-slate-400 dark:hover:text-emerald-400'}`}
                    title="Configure Timeframes"
                  >
                    <Settings className="w-4 h-4" />
                  </button>

                  <AnimatePresence>
                    {showTimeframeSettings && (
                      <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: -8 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: -8 }}
                        className="absolute right-0 top-full mt-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-4 w-72 max-w-[90vw]"
                      >
                        <div className="flex items-center justify-between mb-3">
                          <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                            <Settings className="w-3.5 h-3.5 text-emerald-500" /> Timeframes
                          </h3>
                          <button onClick={() => setShowTimeframeSettings(false)} className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="space-y-2.5">
                          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                            For: <span className="text-emerald-500">{style}</span>
                          </div>

                          {(['entry', 'confirm', 'htf'] as const).map(tf => {
                            const options = [
                              { label: 'M1', v: 60, ct: 'M1' },
                              { label: 'M5', v: 300, ct: 'M5' },
                              { label: 'M15', v: 900, ct: 'M15' },
                              { label: 'M30', v: 1800, ct: 'M30' },
                              { label: 'H1', v: 3600, ct: 'H1' },
                              { label: 'H4', v: 14400, ct: 'H4' },
                              { label: 'D1', v: 86400, ct: 'D1' },
                              { label: 'W1', v: 604800, ct: 'W1' }
                            ];
                            const currentPref = timeframePrefs[style] || defaultTimeframePrefs[style] || defaultTimeframePrefs['day trading(1 to 2hrs)'];
                            
                            return (
                              <div key={tf} className="flex items-center justify-between gap-2">
                                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 capitalize min-w-[60px]">
                                  {tf === 'htf' ? 'Higher' : tf}
                                </label>
                                <select
                                  value={currentPref[tf]}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    const opt = options.find(o => o.v === val);
                                    if (!opt) return;
                                    
                                    const newPrefs = {
                                      ...timeframePrefs,
                                      [style]: {
                                        ...currentPref,
                                        [tf]: val,
                                        [tf === 'entry' ? 'ctEntry' : tf === 'confirm' ? 'ctConfirm' : 'ctHtf']: opt.ct
                                      }
                                    };
                                    setTimeframePrefs(newPrefs);
                                    if (typeof window !== 'undefined') {
                                      localStorage.setItem('greyquant_sniper_timeframes', JSON.stringify(newPrefs));
                                    }
                                  }}
                                  className="flex-1 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-emerald-500/50"
                                >
                                  {options.map(o => (
                                    <option key={o.v} value={o.v}>{o.label}</option>
                                  ))}
                                </select>
                              </div>
                            );
                          })}
                        </div>
                        
                        <div className="mt-3 flex gap-2">
                          <button
                            onClick={() => {
                              const newPrefs = { ...timeframePrefs };
                              newPrefs[style] = defaultTimeframePrefs[style] || defaultTimeframePrefs['day trading(1 to 2hrs)'];
                              setTimeframePrefs(newPrefs);
                              localStorage.setItem('greyquant_sniper_timeframes', JSON.stringify(newPrefs));
                            }}
                            className="flex-1 py-1.5 text-[9px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                          >
                            Reset Defaults
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>

            {/* Level 1 & Level 2 Real-Time Streaming Ingestion HUD & Master Flush Controls */}
            <div className="mb-4 rounded-2xl bg-white/70 dark:bg-slate-900/60 midnight:bg-[#070b14]/80 border border-slate-200/80 dark:border-white/[0.08] p-3 shadow-xs transition-all">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-500 shrink-0">
                    <Database size={15} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        Data Stream Ingestion & Flush Panel
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 hidden sm:inline">
                        (L1 Deriv · L2 cTrader Depth)
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {/* Quick Flush Stream button accessible even when panel is hidden */}
                  <button
                    onClick={() => handleFlushMarketStream()}
                    disabled={isFlushingLiveStream}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-slate-700 dark:text-slate-300 hover:text-emerald-500 dark:hover:text-emerald-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700/80 border border-slate-200 dark:border-slate-700/60 transition-all cursor-pointer disabled:opacity-50 min-h-[36px]"
                    title="Flush Market Data Streams (L1 + L2)"
                  >
                    <RotateCw className={`w-3.5 h-3.5 ${isFlushingLiveStream ? 'animate-spin text-emerald-500' : ''}`} />
                    <span className="hidden sm:inline">{isFlushingLiveStream ? 'Flushing...' : 'Flush Feed'}</span>
                  </button>

                  {/* Hide / Show Toggle Button */}
                  <button
                    onClick={handleToggleStreamHUD}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700/80 border border-slate-200 dark:border-slate-700/60 transition-all cursor-pointer min-h-[36px]"
                    aria-expanded={showStreamHUD}
                    aria-label={showStreamHUD ? 'Hide Data Stream Ingestion and Flush Panel' : 'Show Data Stream Ingestion and Flush Panel'}
                  >
                    {showStreamHUD ? (
                      <>
                        <EyeOff size={14} className="text-slate-500 dark:text-slate-400" />
                        <span>Hide Panel</span>
                        <ChevronUp size={14} className="text-slate-400" />
                      </>
                    ) : (
                      <>
                        <Eye size={14} className="text-emerald-500" />
                        <span>Show Panel</span>
                        <ChevronDown size={14} className="text-slate-400" />
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Compact Trend Confluence Filter Control integrated inside Data Stream Panel */}
              <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-white/5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <TrendingUp className={`w-3.5 h-3.5 shrink-0 ${
                    !emaFilterEnabled
                      ? 'text-slate-400'
                      : liveEma200Summary?.trendBias === 'BEARISH'
                        ? 'text-rose-500'
                        : 'text-emerald-500'
                  }`} />
                  <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                    Trend Confluence
                  </span>
                  {liveEma200Summary && (
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider shrink-0 ${
                      !emaFilterEnabled
                        ? 'bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                        : liveEma200Summary.trendBias === 'BULLISH'
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                    }`}>
                      {liveEma200Summary.allowedDirection === 'BUY_ONLY' ? 'BUY ONLY' : 'SELL ONLY'}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={emaFilterEnabled}
                  aria-label="Toggle Trend Confluence Filter"
                  onClick={handleToggleEma200Filter}
                  className={`flex items-center gap-2 px-2.5 py-1 rounded-xl text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer shrink-0 ${
                    emaFilterEnabled
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                      : 'bg-slate-100 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700/60 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <span>{emaFilterEnabled ? 'Filter ON' : 'Filter OFF'}</span>
                  <span
                    className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                      emaFilterEnabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                        emaFilterEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>

              {/* Animated Collapsible Ingestion HUD Content */}
              <AnimatePresence>
                {showStreamHUD && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
                    className="overflow-hidden pt-3 border-t border-slate-100 dark:border-white/5 mt-3"
                  >
                    <SniperDataStreamHUD
                      currentAsset={lastAnalyzedAsset || (query ? query.split(' ')[0] : 'US30')}
                      activeModel={selectedModel}
                      onFlushComplete={handleStreamHUDFlushComplete}
                      isAdvancedGranted={isAdvancedStreamingGranted}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Results Area */}
            <div className="space-y-8 min-h-[400px]">
              {messages.length === 0 && !isAnalyzing && (
                <motion.div 
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex flex-col items-center justify-center py-20 text-center"
                >
                  <div className="w-20 h-20 bg-white dark:bg-slate-900 rounded-3xl flex items-center justify-center mb-6 border border-slate-200 dark:border-slate-800 shadow-sm">
                    <Activity className="w-10 h-10 text-slate-300 dark:text-slate-700" />
                  </div>
                  <h2 className="text-xl font-bold text-slate-400 mb-2">Neural Link Ready</h2>
                  <p className="text-slate-500 text-sm max-w-xs">
                    Establish a neural connection by entering an asset name or trade query below.
                  </p>
                </motion.div>
              )}

              <div className="space-y-10">
                {messages.map((msg) => (
                  <motion.div 
                    key={msg.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className={`flex flex-col ${msg.type === 'user' ? 'items-end' : 'items-start'}`}
                  >
                    {msg.type === 'user' ? (
                      <div className="flex items-start gap-3 max-w-[85%]">
                        <div className="bg-emerald-500 text-white px-6 py-3 rounded-2xl rounded-tr-none shadow-lg shadow-emerald-500/10 text-sm font-medium">
                          {msg.content}
                        </div>
                        <div className="w-8 h-8 bg-emerald-500/10 rounded-lg flex items-center justify-center border border-emerald-500/20 flex-shrink-0">
                          <User className="w-4 h-4 text-emerald-500" />
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col items-start gap-4 w-full">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 bg-white dark:bg-slate-900 rounded-lg flex items-center justify-center border border-slate-200 dark:border-slate-800 flex-shrink-0">
                            <Bot className="w-4 h-4 text-emerald-600 dark:text-emerald-500" />
                          </div>
                          <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-500">Neural Response</span>
                        </div>
                        
                        {msg.signal ? (
                          <div className="w-full">
                            {/* Signal Card */}
                            <div className={`relative overflow-hidden rounded-[2.5rem] border p-8 backdrop-blur-xl ${
                              msg.signal.signal === 'BUY' 
                                ? 'bg-emerald-500/5 border-emerald-500/20' 
                                : msg.signal.signal === 'SELL' 
                                ? 'bg-rose-500/5 border-rose-500/20' 
                                : 'bg-slate-500/5 border-slate-500/20'
                            }`}>
                              {/* Background Glow */}
                              <div className={`absolute -top-24 -right-24 w-64 h-64 rounded-full blur-[100px] opacity-20 ${
                                msg.signal.signal === 'BUY' ? 'bg-emerald-500' : msg.signal.signal === 'SELL' ? 'bg-rose-500' : 'bg-slate-500'
                              }`} />

                              <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8">
                                <div className="flex items-center gap-4">
                                  <div className={`w-16 h-16 rounded-2xl flex items-center justify-center border shadow-2xl ${
                                    msg.signal.signal === 'BUY' 
                                      ? 'bg-emerald-500/20 border-emerald-500/30 text-emerald-500' 
                                      : msg.signal.signal === 'SELL' 
                                      ? 'bg-rose-500/20 border-rose-500/30 text-rose-500' 
                                      : 'bg-slate-500/20 border-slate-500/30 text-slate-500'
                                  }`}>
                                    {msg.signal.signal === 'BUY' ? <TrendingUp className="w-8 h-8" /> : msg.signal.signal === 'SELL' ? <TrendingDown className="w-8 h-8" /> : <Activity className="w-8 h-8" />}
                                  </div>
                                  <div>
                                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                                      <span className={`text-[10px] font-black uppercase tracking-[0.3em] ${
                                        msg.signal.signal === 'BUY' ? 'text-emerald-500' : msg.signal.signal === 'SELL' ? 'text-rose-500' : 'text-slate-500'
                                      }`}>
                                        {msg.signal.signal} SIGNAL
                                      </span>
                                      <span className="text-slate-600">•</span>
                                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{msg.signal.timeframe || 'M5'}</span>
                                      <span className="text-slate-600">•</span>
                                      <SignalCountdownTimer 
                                        signal={msg.signal} 
                                        messageTimestamp={msg.timestamp} 
                                        variant="badge" 
                                        onFlushFeed={(asset) => handleFlushMarketStream(asset)}
                                      />
                                    </div>
                                    <div className="flex items-center gap-3">
                                      <h2 className="text-3xl font-black tracking-tighter italic uppercase">{msg.signal.asset}</h2>
                                      {msg.signal.grade && (
                                        <span className={`px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border ${
                                          msg.signal.confidence >= 78 || ['A+', 'A'].includes(msg.signal.grade)
                                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                                            : msg.signal.confidence >= 70 || ['B'].includes(msg.signal.grade)
                                            ? 'bg-blue-500/10 border-blue-500/30 text-blue-600 dark:text-blue-400'
                                            : 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400'
                                        }`}>
                                          GRADE {msg.signal.grade} • {msg.signal.confidence >= 82 ? 'PRIME INSTITUTIONAL' : msg.signal.confidence >= 76 ? 'HIGH PROBABILITY' : msg.signal.confidence >= 70 ? 'SOLID CONFLUENCE' : msg.signal.confidence >= 65 ? 'MODERATE CONFLUENCE' : 'BASELINE PROBABILITY'}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex flex-col items-end">
                                  <span className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mb-1">Confidence</span>
                                  <div className="flex items-center gap-3">
                                    <div className="text-3xl font-black italic tracking-tighter text-slate-900 dark:text-white">{msg.signal.confidence}%</div>
                                    <div className="w-12 h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
                                      <motion.div 
                                        initial={{ width: 0 }}
                                        animate={{ width: `${Math.min(100, Math.max(0, msg.signal.confidence))}%` }}
                                        className={`h-full rounded-full ${msg.signal.signal === 'BUY' ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                      />
                                    </div>
                                  </div>
                                </div>
                              </div>

                              {/* Live Countdown & Freshness HUD with Stream Flushing */}
                              <div className="mb-8">
                                <SignalCountdownTimer 
                                  signal={msg.signal} 
                                  messageTimestamp={msg.timestamp} 
                                  variant="hud" 
                                  onFlushFeed={(asset) => handleFlushMarketStream(asset)}
                                />
                              </div>

                              {/* Dynamic Risk-Reward Ratio Calibrator, Visualizer, Price Levels & Trade Execution */}
                              <DynamicRRCalibrator 
                                signal={msg.signal} 
                                messageId={msg.id} 
                                userMetadata={userMetadata} 
                                livePrice={livePrice} 
                              />



                              {/* Position Management */}
                              {msg.signal.signal !== 'NEUTRAL' && (msg.signal.formattedLotSize || msg.signal.recommendedPositions) && (
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
                                  {msg.signal.formattedLotSize && (
                                    <div className={`border p-4 rounded-3xl transition-all duration-300 ${
                                      msg.signal.signal === 'BUY' 
                                        ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20' 
                                        : msg.signal.signal === 'SELL' 
                                        ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20' 
                                        : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50'
                                    }`}>
                                      <div className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-1 leading-none">Total Lot Size</div>
                                      <div className={`text-xl font-black tracking-tighter uppercase ${
                                        msg.signal.signal === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : msg.signal.signal === 'SELL' ? 'text-rose-500 dark:text-rose-400' : 'text-slate-900 dark:text-white'
                                      }`}>{msg.signal.formattedLotSize}</div>
                                    </div>
                                  )}
                                  {msg.signal.recommendedPositions && (
                                    <div className={`border p-4 rounded-3xl transition-all duration-300 ${
                                      msg.signal.signal === 'BUY' 
                                        ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20' 
                                        : msg.signal.signal === 'SELL' 
                                        ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20' 
                                        : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50'
                                    }`}>
                                      <div className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-1 leading-none">Total Positions</div>
                                      <div className={`text-xl font-black tracking-tighter ${
                                        msg.signal.signal === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : msg.signal.signal === 'SELL' ? 'text-rose-500 dark:text-rose-400' : 'text-slate-900 dark:text-white'
                                      }`}>{msg.signal.recommendedPositions}</div>
                                    </div>
                                  )}
                                  {msg.signal.positionLotSize && (
                                    <div className={`border p-4 rounded-3xl transition-all duration-300 ${
                                      msg.signal.signal === 'BUY' 
                                        ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20' 
                                        : msg.signal.signal === 'SELL' 
                                        ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20' 
                                        : 'bg-white/50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800/50'
                                    }`}>
                                      <div className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-1 leading-none">Size Per Position</div>
                                      <div className={`text-xl font-black tracking-tighter uppercase ${
                                        msg.signal.signal === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : msg.signal.signal === 'SELL' ? 'text-rose-500 dark:text-rose-400' : 'text-slate-900 dark:text-white'
                                      }`}>{msg.signal.positionLotSize}</div>
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Institutional Trade Management Protocols */}
                              {msg.signal.signal !== 'NEUTRAL' && (
                                <div className={`mb-8 p-4 border rounded-3xl transition-all duration-300 ${
                                  msg.signal.signal === 'BUY' 
                                    ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/10 border-emerald-500/20' 
                                    : msg.signal.signal === 'SELL' 
                                    ? 'bg-rose-500/[0.04] dark:bg-rose-950/10 border-rose-500/20' 
                                    : 'bg-slate-500/5 border-slate-500/20'
                                }`}>
                                    <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mb-4 flex items-center gap-2">
                                        <Clock className="w-3 h-3" /> Execution Protocols
                                    </h3>
                                    <div className="space-y-3">
                                        <div className="flex items-start gap-3">
                                            <div className="w-1.5 h-1.5 rounded-full bg-rose-500 mt-1.5 shrink-0" />
                                            <div>
                                                <div className="text-[10px] font-bold text-slate-900 dark:text-white uppercase tracking-widest">5-Minute Invalidation Rule</div>
                                                <div className="text-[10px] text-slate-500 mt-0.5">If price does not exhibit explosive momentum in your direction within 5 minutes of entry, exit immediately. The setup has likely failed.</div>
                                            </div>
                                        </div>
                                        <div className="flex items-start gap-3">
                                            <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                                            <div>
                                                <div className="text-[10px] font-bold text-slate-900 dark:text-white uppercase tracking-widest">50% TP1 Rule (Risk-Free Mode)</div>
                                                <div className="text-[10px] text-slate-500 mt-0.5">When price hits 50% of the distance to TP1 ({msg.signal.takeProfits[0]}), move your Stop Loss to entry price and secure partial profits.</div>
                                            </div>
                                        </div>
                                        <div className="flex items-start gap-3">
                                            <div className="w-1.5 h-1.5 rounded-full bg-amber-500 mt-1.5 shrink-0" />
                                            <div>
                                                <div className="text-[10px] font-bold text-slate-900 dark:text-white uppercase tracking-widest">Daily Limit Cap</div>
                                                <div className="text-[10px] text-slate-500 mt-0.5">Execute 1-3 high probability setups per day maximum. Overtrading degrades edge.</div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                              )}

                              {/* Reasoning */}
                              <div className="space-y-4">
                                <div className="flex items-center justify-between">
                                  <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500">Neural Reasoning</h3>
                                  {msg.signal.triggerConditions?.retestLogic && (
                                    <div className="flex gap-2">
                                      <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">
                                        {msg.signal.triggerConditions.retestLogic}
                                      </span>
                                      <span className="text-[9px] font-bold text-emerald-500/70 uppercase tracking-widest bg-emerald-500/5 dark:bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/10">
                                        STDDEV Active
                                      </span>
                                    </div>
                                  )}
                                </div>
                                <div className="space-y-2">
                                  {msg.signal.reasoning?.map((r: any, i) => {
                                    const rStr = typeof r === 'object' && r !== null ? (r.text || r.reason || JSON.stringify(r)) : String(r || '');
                                    const parts = rStr.split(':');
                                    const title = parts.length > 1 ? parts[0] : '';
                                    const content = parts.length > 1 ? parts.slice(1).join(':').trim() : rStr;
                                    
                                    return (
                                      <div key={i} className="flex items-start gap-3 bg-white/30 dark:bg-slate-900/30 p-3 rounded-2xl border border-slate-200/30 dark:border-slate-800/30">
                                        <div className="w-5 h-5 bg-emerald-500/10 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                          <Zap className="w-3 h-3 text-emerald-500" />
                                        </div>
                                        <div className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                                          {title && <span className="font-bold text-slate-900 dark:text-slate-200 mr-2">{title}:</span>}
                                          {content}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>

                            {/* Pure Price Action & Structure Report */}
                             {msg.signal.insight && (
                               <PriceActionInsightDisplay insight={msg.signal.insight} />
                             )}

                            {/* Quant Engine Live Market Telemetry */}
                            {msg.signal.signal !== 'NEUTRAL' && msg.signal.quantData && (
                              <div className="mt-4 bg-white/50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-800/50 rounded-[2rem] p-6">
                                <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mb-4 flex items-center gap-2">
                                  <Activity className="w-3 h-3" /> Live Market Telemetry (Quant Engine)
                                </h3>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                  <div className="bg-slate-100/50 dark:bg-slate-800/30 p-4 rounded-2xl">
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 block mb-2">Markov Regime Status</span>
                                    <div className="flex items-center justify-between">
                                      <span className="text-xs font-bold text-slate-900 dark:text-white uppercase">
                                        {msg.signal.quantData.markovRegime?.currentRegime || msg.signal.quantData.quantMath?.regimeProbability || 'UNKNOWN'}
                                      </span>
                                      <span className={`text-[10px] font-black px-2 py-1 rounded-lg uppercase tracking-widest ${
                                        (msg.signal.quantData.markovRegime?.transitionProbability || 0) > 0.5 
                                          ? 'bg-amber-500/10 text-amber-500' 
                                          : 'bg-emerald-500/10 text-emerald-500'
                                      }`}>
                                        {((msg.signal.quantData.markovRegime?.transitionProbability || 0) * 100).toFixed(0)}% Shift Risk
                                      </span>
                                    </div>
                                    <p className="text-[10px] text-slate-500 mt-2">
                                      {msg.signal.quantData.quantMath?.regimeProbability === 'MEAN_REVERTING' 
                                        ? 'Price is oscillating in a range. Avoid breakout trades.' 
                                        : 'Market is actively trending. High volume structural shifts detected.'}
                                    </p>
                                  </div>
                                  <div className="bg-slate-100/50 dark:bg-slate-800/30 p-4 rounded-2xl">
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 block mb-2">Volume & Liquidity Imbalance</span>
                                    <div className="flex items-center justify-between">
                                      <span className="text-xs font-bold text-slate-900 dark:text-white uppercase">
                                        {(msg.signal.quantData.orderflowMetrics?.imbalanceRatio || 1) > 1.5 ? 'HIGH CONCENTRATION' : 'BALANCED'}
                                      </span>
                                      <span className={`text-[10px] font-black px-2 py-1 rounded-lg uppercase tracking-widest ${
                                        msg.signal.quantData.volumeProfile?.poc > (msg.signal.priceAtSignal || 0)
                                          ? 'bg-rose-500/10 text-rose-500'
                                          : 'bg-emerald-500/10 text-emerald-500'
                                      }`}>
                                        POC: {msg.signal.quantData.volumeProfile?.poc?.toFixed(5)}
                                      </span>
                                    </div>
                                    <p className="text-[10px] text-slate-500 mt-2">
                                      Institutional orderflow footprint detected. {
                                        (msg.signal.quantData.orderflowMetrics?.buyVolume || 0) > (msg.signal.quantData.orderflowMetrics?.sellVolume || 0) 
                                          ? 'Heavy bullish absorption in the orderbook.' 
                                          : 'Aggressive sell-side supply overwhelming demand.'
                                      }
                                    </p>
                                  </div>
                                  
                                  {msg.signal.quantData.greyModelPrediction && (
                                    <div className="bg-slate-100/50 dark:bg-slate-800/30 p-4 rounded-2xl md:col-span-2 border-l-2 border-indigo-500">
                                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 block mb-2 flex items-center gap-1">
                                        <Bot className="w-3 h-3 text-indigo-500" /> Grey Model GM(1,1)
                                      </span>
                                      <div className="flex flex-col md:flex-row gap-4 justify-between mt-3">
                                        <div className="flex-1">
                                            <span className="text-[10px] font-bold text-slate-900 dark:text-white uppercase">Forward Projection (3 Periods)</span>
                                            <div className="flex items-center gap-2 mt-2">
                                                {msg.signal.quantData.greyModelPrediction.forecast?.map((val: number, i: number) => (
                                                    <span key={i} className="text-xs font-mono bg-indigo-500/10 text-indigo-500 px-2 py-1 rounded-md">
                                                        {val.toFixed(5)}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                        <div className="flex-1 flex flex-col md:items-end justify-center">
                                            <span className="text-[10px] font-bold text-slate-900 dark:text-white uppercase">Model Parameters</span>
                                            <div className="flex items-center gap-2 mt-2 text-xs font-mono text-slate-500">
                                                <span>a: {msg.signal.quantData.greyModelPrediction.a?.toFixed(4)}</span>
                                                <span>b: {msg.signal.quantData.greyModelPrediction.b?.toFixed(4)}</span>
                                            </div>
                                        </div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* 100/200 EMA & Multi-Indicator Trend Confluence Playbook */}
                            {msg.signal.ema200Filter && (
                              <div className={`mt-4 rounded-[2rem] border p-5 ${
                                msg.signal.ema200Filter.trendBias === 'BULLISH'
                                  ? 'bg-emerald-500/[0.06] dark:bg-emerald-500/10 border-emerald-500/25'
                                  : 'bg-rose-500/[0.06] dark:bg-rose-500/10 border-rose-500/25'
                              }`}>
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                  <h3 className={`text-[10px] font-black uppercase tracking-[0.2em] flex items-center gap-2 ${
                                    msg.signal.ema200Filter.trendBias === 'BULLISH'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  }`}>
                                    {msg.signal.ema200Filter.trendBias === 'BULLISH' ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                                    100/200 EMA Trend Confluence ({msg.signal.ema200Filter.enabled ? 'ACTIVE' : 'ADVISORY'})
                                  </h3>
                                  <span className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider ${
                                    msg.signal.ema200Filter.allowedDirection === 'BUY_ONLY'
                                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                      : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                  }`}>
                                    {msg.signal.ema200Filter.allowedDirection === 'BUY_ONLY' ? 'LOOK FOR BUYS ONLY' : 'LOOK FOR SELLS ONLY'} • {msg.signal.ema200Filter.alignmentLabel}
                                  </span>
                                </div>

                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-3">
                                  <div className="bg-white/60 dark:bg-slate-900/50 rounded-xl p-2.5 border border-slate-200/50 dark:border-slate-800/50">
                                    <div className="text-[9px] font-bold uppercase text-slate-400">Entry 100 EMA</div>
                                    <div className="text-xs font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                                      {msg.signal.ema200Filter.entryEma100 ? formatPrice(msg.signal.ema200Filter.entryEma100, msg.signal.asset) : 'N/A'}
                                      {msg.signal.ema200Filter.ema100Slope ? ` (${msg.signal.ema200Filter.ema100Slope})` : ''}
                                    </div>
                                  </div>
                                  <div className="bg-white/60 dark:bg-slate-900/50 rounded-xl p-2.5 border border-slate-200/50 dark:border-slate-800/50">
                                    <div className="text-[9px] font-bold uppercase text-slate-400">Entry 200 EMA</div>
                                    <div className="text-xs font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                                      {formatPrice(msg.signal.ema200Filter.entryEma200, msg.signal.asset)} ({msg.signal.ema200Filter.slope})
                                    </div>
                                  </div>
                                  <div className="bg-white/60 dark:bg-slate-900/50 rounded-xl p-2.5 border border-slate-200/50 dark:border-slate-800/50">
                                    <div className="text-[9px] font-bold uppercase text-slate-400">EMA Stack / SuperTrend</div>
                                    <div className="text-xs font-black text-slate-900 dark:text-white mt-0.5">
                                      {msg.signal.ema200Filter.emaStackBias?.replace('_', ' ') || msg.signal.ema200Filter.pricePosition} • {msg.signal.ema200Filter.supertrendBias || 'N/A'}
                                    </div>
                                  </div>
                                  <div className="bg-white/60 dark:bg-slate-900/50 rounded-xl p-2.5 border border-slate-200/50 dark:border-slate-800/50">
                                    <div className="text-[9px] font-bold uppercase text-slate-400">ADX (14) / History</div>
                                    <div className="text-xs font-black text-slate-900 dark:text-white mt-0.5">
                                      ADX {msg.signal.ema200Filter.adx ?? 'N/A'} • {msg.signal.ema200Filter.barsAnalyzed || 'Deep'} bars
                                    </div>
                                  </div>
                                </div>

                                {msg.signal.ema200Filter.toolsBreakdown && msg.signal.ema200Filter.toolsBreakdown.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5 mb-3">
                                    {msg.signal.ema200Filter.toolsBreakdown.map((tool) => (
                                      <span
                                        key={tool.name}
                                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-semibold border ${
                                          tool.bias === 'BULLISH'
                                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20'
                                            : tool.bias === 'BEARISH'
                                              ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20'
                                              : 'bg-white/60 dark:bg-slate-900/50 text-slate-600 dark:text-slate-300 border-slate-200/60 dark:border-slate-800/60'
                                        }`}
                                      >
                                        <span className="font-black">{tool.name}:</span>
                                        <span>{tool.detail}</span>
                                      </span>
                                    ))}
                                  </div>
                                )}

                                <div className="bg-white/70 dark:bg-slate-950/40 rounded-xl px-3.5 py-2.5 border border-slate-200/50 dark:border-slate-800/50 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-2">What To Look For:</span>
                                  {msg.signal.ema200Filter.whatToLookFor}
                                </div>
                              </div>
                            )}

                            {/* Enhanced Institutional Price Action & SMC Structure Analysis */}
                            {msg.signal.quantData && (
                              <div className="mt-4 bg-white/50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-800/50 rounded-[2rem] p-6 space-y-4">
                                <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 flex items-center gap-2">
                                  <Zap className="w-3.5 h-3.5 text-amber-500" /> Institutional Price Action & SMC Structures
                                </h3>

                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                  {/* 1. Strong vs Weak Highs & Lows */}
                                  <div className="bg-slate-100/50 dark:bg-slate-800/30 p-4 rounded-2xl border border-slate-200/40 dark:border-slate-800/40">
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 block mb-2">
                                      Strong vs Weak Swing Levels
                                    </span>
                                    <div className="space-y-2 text-xs">
                                      {msg.signal.quantData.strongWeakLevels?.strongLow && (
                                        <div className="p-2 bg-emerald-500/10 rounded-xl border border-emerald-500/20">
                                          <div className="flex items-center justify-between text-emerald-500 font-bold">
                                            <span>STRONG LOW (FLOOR)</span>
                                            <span>{msg.signal.quantData.strongWeakLevels.strongLow.price.toFixed(5)}</span>
                                          </div>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.strongWeakLevels.strongLow.reason}
                                          </p>
                                        </div>
                                      )}
                                      {msg.signal.quantData.strongWeakLevels?.weakLow && (
                                        <div className="p-2 bg-rose-500/10 rounded-xl border border-rose-500/20">
                                          <div className="flex items-center justify-between text-rose-500 font-bold">
                                            <span>WEAK LOW (TARGET SSL)</span>
                                            <span>{msg.signal.quantData.strongWeakLevels.weakLow.price.toFixed(5)}</span>
                                          </div>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.strongWeakLevels.weakLow.reason}
                                          </p>
                                        </div>
                                      )}
                                      {msg.signal.quantData.strongWeakLevels?.strongHigh && (
                                        <div className="p-2 bg-indigo-500/10 rounded-xl border border-indigo-500/20">
                                          <div className="flex items-center justify-between text-indigo-500 font-bold">
                                            <span>STRONG HIGH (CEILING)</span>
                                            <span>{msg.signal.quantData.strongWeakLevels.strongHigh.price.toFixed(5)}</span>
                                          </div>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.strongWeakLevels.strongHigh.reason}
                                          </p>
                                        </div>
                                      )}
                                      {msg.signal.quantData.strongWeakLevels?.weakHigh && (
                                        <div className="p-2 bg-amber-500/10 rounded-xl border border-amber-500/20">
                                          <div className="flex items-center justify-between text-amber-500 font-bold">
                                            <span>WEAK HIGH (TARGET BSL)</span>
                                            <span>{msg.signal.quantData.strongWeakLevels.weakHigh.price.toFixed(5)}</span>
                                          </div>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.strongWeakLevels.weakHigh.reason}
                                          </p>
                                        </div>
                                      )}
                                      {!msg.signal.quantData.strongWeakLevels?.strongLow &&
                                       !msg.signal.quantData.strongWeakLevels?.weakLow &&
                                       !msg.signal.quantData.strongWeakLevels?.strongHigh &&
                                       !msg.signal.quantData.strongWeakLevels?.weakHigh && (
                                         <p className="text-[10px] text-slate-400 italic">No extreme swing asymmetry detected in current range.</p>
                                      )}
                                    </div>
                                  </div>

                                  {/* 2. SMC Structural Patterns (BOS, CHoCH, High-Clarity FVGs & Order Blocks) */}
                                  <div className="bg-slate-100/50 dark:bg-slate-800/30 p-4 rounded-2xl border border-slate-200/40 dark:border-slate-800/40">
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 block mb-2">
                                      Multi-Timeframe SMC Structures
                                    </span>
                                    <div className="space-y-2 text-xs">
                                      <div className="p-2 bg-slate-200/50 dark:bg-slate-900/50 rounded-xl flex items-center justify-between">
                                        <span className="font-bold text-slate-600 dark:text-slate-300">200 EMA Primary Trend</span>
                                        <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                                          (msg.signal.quantData.trend200Ema || msg.signal.quantData.trend) === 'BULLISH'
                                            ? 'bg-emerald-500/20 text-emerald-500'
                                            : (msg.signal.quantData.trend200Ema || msg.signal.quantData.trend) === 'BEARISH'
                                            ? 'bg-rose-500/20 text-rose-500'
                                            : 'bg-slate-500/10 text-slate-400'
                                        }`}>
                                          {msg.signal.quantData.trend200Ema || msg.signal.quantData.trend || 'NEUTRAL'}
                                        </span>
                                      </div>

                                      <div className="p-2 bg-slate-200/50 dark:bg-slate-900/50 rounded-xl flex items-center justify-between">
                                        <span className="font-bold text-slate-600 dark:text-slate-300">Break of Structure (BOS)</span>
                                        <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                                          msg.signal.quantData.bos ? 'bg-emerald-500/20 text-emerald-500' : 'bg-slate-500/10 text-slate-400'
                                        }`}>
                                          {msg.signal.quantData.smcStructuresSummary?.bos?.label || (msg.signal.quantData.bos ? 'DETECTED' : 'NONE')}
                                        </span>
                                      </div>

                                      <div className="p-2 bg-slate-200/50 dark:bg-slate-900/50 rounded-xl flex items-center justify-between">
                                        <span className="font-bold text-slate-600 dark:text-slate-300">Change of Character (CHoCH)</span>
                                        <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                                          msg.signal.quantData.choch ? 'bg-indigo-500/20 text-indigo-500' : 'bg-slate-500/10 text-slate-400'
                                        }`}>
                                          {msg.signal.quantData.smcStructuresSummary?.choch?.label || (msg.signal.quantData.choch ? 'DETECTED' : 'NONE')}
                                        </span>
                                      </div>

                                      <div className="p-2 bg-slate-200/50 dark:bg-slate-900/50 rounded-xl flex items-center justify-between">
                                        <span className="font-bold text-slate-600 dark:text-slate-300">Liquidity Sweep</span>
                                        <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                                          msg.signal.quantData.liquiditySweep || msg.signal.quantData.liquidityPrediction?.imminentSweep
                                            ? 'bg-amber-500/20 text-amber-500'
                                            : 'bg-slate-500/10 text-slate-400'
                                        }`}>
                                          {msg.signal.quantData.liquiditySweep || (msg.signal.quantData.liquidityPrediction?.nextTarget ? `TARGET ${msg.signal.quantData.liquidityPrediction.nextTarget}` : 'NONE')}
                                        </span>
                                      </div>

                                      {/* High-Clarity FVGs with 50% CE */}
                                      <div className="p-2 bg-slate-200/50 dark:bg-slate-900/50 rounded-xl">
                                        <div className="flex items-center justify-between mb-1">
                                          <span className="text-[10px] font-bold text-slate-500">High-Clarity FVGs (Non-Choppy)</span>
                                          <span className="text-[9px] font-bold text-amber-500 uppercase">50% CE Target</span>
                                        </div>
                                        {msg.signal.quantData.highClarityFVGs && msg.signal.quantData.highClarityFVGs.length > 0 ? (
                                          <div className="space-y-1">
                                            {msg.signal.quantData.highClarityFVGs.slice(0, 3).map((fvg: any, idx: number) => (
                                              <div key={idx} className="flex items-center justify-between text-[10px] font-mono p-1 rounded bg-slate-300/30 dark:bg-slate-800/40">
                                                <span className={`font-bold flex items-center gap-1 ${fvg.type === 'BULLISH' ? 'text-emerald-500' : 'text-rose-500'}`}>
                                                  <span className="px-1 bg-amber-500/20 text-amber-500 text-[8px] rounded">{fvg.timeframe}</span>
                                                  {fvg.type} FVG
                                                </span>
                                                <span className="text-slate-400 text-[9px]">
                                                  [{fvg.bottom.toFixed(5)} - {fvg.top.toFixed(5)}] | CE: {fvg.consequentEncroachment?.toFixed(5)}
                                                </span>
                                              </div>
                                            ))}
                                          </div>
                                        ) : (
                                          <span className="text-[10px] text-slate-400 italic">No unmitigated high-clarity gaps nearby.</span>
                                        )}
                                      </div>

                                      {/* High-Clarity Order Blocks with Body Break & Close Confirmation */}
                                      <div className="p-2 bg-slate-200/50 dark:bg-slate-900/50 rounded-xl">
                                        <div className="flex items-center justify-between mb-1">
                                          <span className="text-[10px] font-bold text-slate-500">Body-Confirmed Order Blocks</span>
                                          <span className="text-[9px] font-bold text-emerald-500 uppercase">Body Close ✓</span>
                                        </div>
                                        {msg.signal.quantData.highClarityOBs && msg.signal.quantData.highClarityOBs.length > 0 ? (
                                          <div className="space-y-1">
                                            {msg.signal.quantData.highClarityOBs.slice(0, 3).map((ob: any, idx: number) => (
                                              <div key={idx} className="flex items-center justify-between text-[10px] font-mono p-1 rounded bg-slate-300/30 dark:bg-slate-800/40">
                                                <span className={`font-bold flex items-center gap-1 ${ob.type === 'BULLISH_OB' ? 'text-emerald-500' : 'text-rose-500'}`}>
                                                  <span className="px-1 bg-indigo-500/20 text-indigo-400 text-[8px] rounded">{ob.timeframe}</span>
                                                  {ob.type.replace('_OB', '')} OB
                                                </span>
                                                <span className="text-slate-400 text-[9px]">
                                                  [{ob.low.toFixed(5)} - {ob.high.toFixed(5)}] | 50% MT: {ob.meanThreshold?.toFixed(5)}
                                                </span>
                                              </div>
                                            ))}
                                          </div>
                                        ) : (
                                          <span className="text-[10px] text-slate-400 italic">No valid body-confirmed order blocks nearby.</span>
                                        )}
                                      </div>

                                      {/* Active MTF Reaction Zone */}
                                      {msg.signal.quantData.mtfReactionZones?.activeAnchorZone && (
                                        <div className="p-2 bg-indigo-500/10 border border-indigo-500/20 rounded-xl text-[10px]">
                                          <span className="font-black text-indigo-400 uppercase block mb-0.5">🎯 Active MTF Reaction Anchor Zone</span>
                                          <span className="text-slate-400 font-mono text-[9px]">
                                            {msg.signal.quantData.mtfReactionZones.activeAnchorZone}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  </div>

                                  {/* 3. Volume Voids & Fading Momentum Reversals */}
                                  <div className="bg-slate-100/50 dark:bg-slate-800/30 p-4 rounded-2xl border border-slate-200/40 dark:border-slate-800/40">
                                    <div className="flex items-center justify-between mb-2">
                                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">
                                        Volume Telemetry & Voids
                                      </span>
                                      <span className={`text-[8px] font-bold px-1.5 py-0.5 rounded ${
                                        msg.signal.quantData.volumeAvailable !== false && msg.signal.quantData.volumeNodesAnalysis?.volumeAvailable !== false
                                          ? 'bg-emerald-500/10 text-emerald-500'
                                          : 'bg-amber-500/10 text-amber-500'
                                      }`}>
                                        {msg.signal.quantData.volumeAvailable !== false && msg.signal.quantData.volumeNodesAnalysis?.volumeAvailable !== false
                                          ? 'REAL VOL ACTIVE'
                                          : 'NO RAW VOL'}
                                      </span>
                                    </div>
                                    <div className="space-y-2 text-xs">
                                      {(msg.signal.quantData.volumeAvailable === false || msg.signal.quantData.volumeNodesAnalysis?.volumeAvailable === false) && (
                                        <div className="p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-xl">
                                          <span className="text-[10px] font-black text-amber-500 uppercase block">
                                            Volume Telemetry Unavailable on Current Feed
                                          </span>
                                          <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                                            Scoring is strictly re-normalized across 200 EMA trend, RSI(14), ATR(14), and Market Structure (BOS, CHoCH, Swings & Sweeps). Synthetic volume is never fabricated.
                                          </p>
                                        </div>
                                      )}

                                      {msg.signal.quantData.volumeNodesAnalysis?.momentumFading?.isFading && (
                                        <div className="p-2 bg-amber-500/10 border border-amber-500/30 rounded-xl">
                                          <span className="text-[10px] font-black text-amber-500 uppercase block">
                                            ⚠️ Momentum Fading Reversal Warning
                                          </span>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.volumeNodesAnalysis.momentumFading.text}
                                          </p>
                                        </div>
                                      )}

                                      {msg.signal.quantData.volumeNodesAnalysis?.weakVolumeVoids?.length > 0 && (
                                        <div className="p-2 bg-purple-500/10 border border-purple-500/20 rounded-xl">
                                          <span className="text-[10px] font-black text-purple-400 uppercase block">
                                            ⚡ Weak Volume Void (Fast Acceleration)
                                          </span>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.volumeNodesAnalysis.weakVolumeVoids[0].description}
                                          </p>
                                        </div>
                                      )}

                                      {msg.signal.quantData.volumeNodesAnalysis?.reversalVolumeNodes?.length > 0 && (
                                        <div className="p-2 bg-blue-500/10 border border-blue-500/20 rounded-xl">
                                          <span className="text-[10px] font-black text-blue-400 uppercase block">
                                            🛡️ High Volume Absorption Level
                                          </span>
                                          <p className="text-[10px] text-slate-500 mt-1">
                                            {msg.signal.quantData.volumeNodesAnalysis.reversalVolumeNodes[0].description}
                                          </p>
                                        </div>
                                      )}

                                      {msg.signal.quantData.volumeAvailable !== false &&
                                       msg.signal.quantData.volumeNodesAnalysis?.volumeAvailable !== false &&
                                       !msg.signal.quantData.volumeNodesAnalysis?.momentumFading?.isFading &&
                                       !msg.signal.quantData.volumeNodesAnalysis?.weakVolumeVoids?.length && (
                                        <p className="text-[10px] text-slate-400 italic">Volume distribution is balanced across price tiers.</p>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            )}

                            {/* Checklist */}
                            <div className="mt-4 bg-white/50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-800/50 rounded-[2rem] p-6">
                              <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mb-4 flex items-center gap-2">
                                <Shield className="w-3 h-3" /> Institutional Checklist
                              </h3>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                {msg.signal.checklist?.map((item: any, i: number) => {
                                  const itemText = typeof item === 'object' && item !== null ? (item.item || item.text || item.name || JSON.stringify(item)) : String(item || '');
                                  const isPassed = typeof item === 'object' && item !== null && 'passed' in item ? Boolean(item.passed) : true;
                                  return (
                                    <div key={i} className="flex items-center gap-3 text-xs text-slate-500">
                                      <CheckCircle2 className={`w-4 h-4 ${isPassed ? 'text-emerald-500/80' : 'text-slate-400'}`} />
                                      <span className={isPassed ? 'text-slate-700 dark:text-slate-300 font-medium' : 'text-slate-400 line-through'}>{itemText}</span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Timing Calibration Engine */}
                            {msg.signal.timingCalibration && (
                              <div className="mt-4">
                                <TimingCalibrationWidget data={msg.signal.timingCalibration} variant="sniper" />
                              </div>
                            )}

                            {/* Pattern Recognition Layer */}
                            {((msg.signal.candlestickPatterns && msg.signal.candlestickPatterns.length > 0) || msg.signal.confirmationPattern) && (
                              <div className="mt-4 bg-white/50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-800/50 rounded-[2rem] p-6">
                                <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mb-4 flex items-center gap-2">
                                  <Activity className="w-3 h-3 text-emerald-500" /> Neural Pattern Recognition
                                </h3>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                  {/* Candlestick Patterns */}
                                  <div>
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 block mb-2">Detected Candlestick Patterns</span>
                                    {msg.signal.candlestickPatterns && msg.signal.candlestickPatterns.length > 0 ? (
                                      <div className="flex flex-wrap gap-2">
                                        {msg.signal.candlestickPatterns?.map((pattern: any, idx: number) => {
                                          const patternText = typeof pattern === 'object' && pattern !== null ? (pattern.pattern || pattern.name || JSON.stringify(pattern)) : String(pattern || '');
                                          return (
                                            <span 
                                              key={idx} 
                                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/15"
                                            >
                                              <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
                                              {patternText}
                                            </span>
                                          );
                                        })}
                                      </div>
                                    ) : (
                                      <span className="text-xs text-slate-400 font-medium italic">No distinct candlestick patterns detected in the current micro-session.</span>
                                    )}
                                  </div>

                                  {/* Confirmation Pattern */}
                                  {msg.signal.confirmationPattern && (
                                    <div>
                                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 block mb-2">Trigger Confirmation</span>
                                      <div className="bg-white/40 dark:bg-slate-900/40 p-3 rounded-2xl border border-slate-200/50 dark:border-slate-800/50 text-xs font-black text-emerald-500 flex items-center gap-2">
                                        <Zap className="w-3.5 h-3.5 text-emerald-500" />
                                        <span>{msg.signal.confirmationPattern}</span>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                            
                            {/* Trendline & Multi-Entry Scaling Section */}
                            {msg.signal.signal !== 'NEUTRAL' && (msg.signal.trendLines || msg.signal.scalingEntries) && (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                                {/* Trend Line Analysis */}
                                {msg.signal.trendLines && msg.signal.trendLines.length > 0 && (
                                  <div className={`border rounded-[2rem] p-6 transition-all duration-300 ${
                                    msg.signal.signal === 'BUY' 
                                      ? 'bg-emerald-500/[0.03] dark:bg-emerald-950/10 border-emerald-500/10' 
                                      : msg.signal.signal === 'SELL' 
                                      ? 'bg-rose-500/[0.03] dark:bg-rose-950/10 border-rose-500/10' 
                                      : 'bg-white/50 dark:bg-slate-900/30 border-slate-200 dark:border-slate-800/50'
                                  }`}>
                                    <h3 className={`text-[10px] font-black uppercase tracking-[0.2em] mb-4 flex items-center gap-2 ${
                                      msg.signal.signal === 'BUY' ? 'text-emerald-500' : 'text-rose-500'
                                    }`}>
                                      <TrendingUp className="w-3.5 h-3.5" /> Trend Line Dynamics
                                    </h3>
                                    <div className="space-y-4">
                                      {msg.signal.trendLines.map((line, idx) => (
                                        <div key={idx} className={`p-4 rounded-2xl border relative overflow-hidden group transition-all duration-300 ${
                                          msg.signal.signal === 'BUY' 
                                            ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20 hover:border-emerald-500/40' 
                                            : msg.signal.signal === 'SELL' 
                                            ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20 hover:border-rose-500/40' 
                                            : 'bg-white/40 dark:bg-slate-950/40 border-slate-200/50 dark:border-slate-800/60'
                                        }`}>
                                          <div className="flex justify-between items-start mb-2">
                                            <div className="flex items-center gap-1.5">
                                              <span className={`w-2 h-2 rounded-full ${line.type === 'major' ? 'bg-indigo-500' : (msg.signal.signal === 'BUY' ? 'bg-emerald-500' : 'bg-rose-500')}`} />
                                              <span className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-tight">
                                                {line.name}
                                              </span>
                                            </div>
                                            <span className="text-[9px] font-black uppercase tracking-widest bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full text-slate-500">
                                              {line.timeframe}
                                            </span>
                                          </div>
                                          
                                          <div className="grid grid-cols-2 gap-2 my-2 text-xs font-mono">
                                            <div className={`p-2 rounded-xl transition-all duration-300 ${
                                              msg.signal.signal === 'BUY' ? 'bg-emerald-500/[0.08] dark:bg-emerald-950/40' : 'bg-rose-500/[0.08] dark:bg-rose-950/40'
                                            }`}>
                                              <span className={`text-[9px] font-black uppercase tracking-wider block ${
                                                msg.signal.signal === 'BUY' ? 'text-emerald-500/70' : 'text-rose-500/70'
                                              }`}>Start boundary</span>
                                              <span className="text-slate-800 dark:text-slate-300 font-bold">{line.priceStart}</span>
                                            </div>
                                            <div className={`p-2 rounded-xl transition-all duration-300 ${
                                              msg.signal.signal === 'BUY' ? 'bg-emerald-500/[0.08] dark:bg-emerald-950/40' : 'bg-rose-500/[0.08] dark:bg-rose-950/40'
                                            }`}>
                                              <span className={`text-[9px] font-black uppercase tracking-wider block ${
                                                msg.signal.signal === 'BUY' ? 'text-emerald-500/70' : 'text-rose-500/70'
                                              }`}>Projected end</span>
                                              <span className="text-slate-800 dark:text-slate-300 font-bold">{line.priceEnd}</span>
                                            </div>
                                          </div>

                                          <div className="flex items-center justify-between text-[10px] mt-2 border-t border-slate-200/40 dark:border-slate-800/40 pt-2 text-slate-500">
                                            <span className="flex items-center gap-1 capitalize font-semibold">
                                              {line.slope === 'ascending' ? (
                                                <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                                              ) : line.slope === 'descending' ? (
                                                <TrendingDown className="w-3.5 h-3.5 text-rose-500" />
                                              ) : (
                                                <Activity className="w-3.5 h-3.5 text-indigo-400" />
                                              )}
                                              {line.slope} Slope
                                            </span>
                                            <span className="text-[9px] font-bold uppercase text-slate-400">{line.type} Structure</span>
                                          </div>
                                          <p className="text-[10px] text-slate-500 mt-2 leading-relaxed italic">
                                            "{line.description}"
                                          </p>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Multi-Entry Scale-In Blueprint */}
                                {msg.signal.scalingEntries && msg.signal.scalingEntries.length > 0 && (
                                  <div className={`border rounded-[2rem] p-6 transition-all duration-300 ${
                                    msg.signal.signal === 'BUY' 
                                      ? 'bg-emerald-500/[0.03] dark:bg-emerald-950/10 border-emerald-500/10' 
                                      : msg.signal.signal === 'SELL' 
                                      ? 'bg-rose-500/[0.03] dark:bg-rose-950/10 border-rose-500/10' 
                                      : 'bg-white/50 dark:bg-slate-900/30 border-slate-200 dark:border-slate-800/50'
                                  }`}>
                                    <h3 className={`text-[10px] font-black uppercase tracking-[0.2em] mb-4 flex items-center gap-2 ${
                                      msg.signal.signal === 'BUY' ? 'text-emerald-500' : 'text-rose-500'
                                    }`}>
                                      <Zap className="w-3.5 h-3.5" /> Multi-Entry Scaling Blueprint
                                    </h3>
                                    <div className="space-y-4">
                                      {msg.signal.scalingEntries.map((entry, idx) => (
                                        <div key={idx} className={`p-4 rounded-2xl border relative overflow-hidden group transition-all duration-300 ${
                                          msg.signal.signal === 'BUY' 
                                            ? 'bg-emerald-500/[0.04] dark:bg-emerald-950/20 border-emerald-500/20 hover:border-emerald-500/40' 
                                            : msg.signal.signal === 'SELL' 
                                            ? 'bg-rose-500/[0.04] dark:bg-rose-950/20 border-rose-500/20 hover:border-rose-500/40' 
                                            : 'bg-white/40 dark:bg-slate-950/40 border-slate-200/50 dark:border-slate-800/60'
                                        }`}>
                                          <div className="flex justify-between items-center mb-2">
                                            <span className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-tight flex items-center gap-1">
                                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-black ${
                                                msg.signal.signal === 'BUY' 
                                                  ? 'bg-emerald-500/10 text-emerald-500' 
                                                  : 'bg-rose-500/10 text-rose-500'
                                              }`}>
                                                +{entry.lotSizePercentage}%
                                              </span>
                                              {entry.levelName}
                                            </span>
                                            <button 
                                              onClick={() => copyToClipboard(entry.triggerPrice.toString(), `scale-${idx}-${msg.id}`)} 
                                              className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors"
                                            >
                                              {copied === `scale-${idx}-${msg.id}` ? (
                                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                                              ) : (
                                                <Copy className="w-3.5 h-3.5 text-slate-500" />
                                              )}
                                            </button>
                                          </div>

                                          <div className={`text-xl font-black font-mono tracking-tight my-1 ${
                                            msg.signal.signal === 'BUY' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                                          }`}>
                                            {entry.triggerPrice}
                                          </div>

                                          <div className="grid grid-cols-2 gap-2 my-2 text-[10px] font-semibold uppercase tracking-tight">
                                            <div className="bg-rose-500/5 border border-rose-500/10 px-2 py-1.5 rounded-xl text-center">
                                              <span className="text-[8px] font-black text-rose-500/60 block">Scale SL</span>
                                              <span className="font-mono text-rose-500">{entry.stopLoss}</span>
                                            </div>
                                            <div className="bg-emerald-500/5 border border-emerald-500/10 px-2 py-1.5 rounded-xl text-center">
                                              <span className="text-[8px] font-black text-emerald-500/60 block">Scale TP</span>
                                              <span className="font-mono text-emerald-500">{entry.takeProfit}</span>
                                            </div>
                                          </div>

                                          <p className="text-[10px] text-slate-500 leading-relaxed mt-2 border-t border-slate-200/40 dark:border-slate-800/40 pt-2">
                                            {entry.reasoning}
                                          </p>
                                        </div>
                                      ))}
                                      <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl px-3 py-2 text-[9px] font-bold text-amber-500/80 text-center uppercase tracking-wide">
                                        ⚠️ Only scale in when the trade structure continues to print HL/LH in direction of targets
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Demand Zones / Liquidity Heatmap */}
                            {msg.signal.heatmapData && msg.signal.heatmapData.length > 0 && (
                                <div className="mt-4 bg-white/50 dark:bg-slate-900/30 border border-slate-200 dark:border-slate-800/50 rounded-[2rem] p-6">
                                    <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-500 mb-4 flex items-center gap-2">
                                        <BarChart3 className="w-3 h-3" /> Orderbook Liquidity Depth Map
                                    </h3>
                                    <LiquidityHeatmapChart 
                                        data={msg.signal.heatmapData} 
                                        currentPrice={msg.signal.priceAtSignal || livePrice} 
                                        height={180} 
                                        poc={msg.signal.quantData?.volumeProfile?.poc}
                                        vah={msg.signal.quantData?.volumeProfile?.vah}
                                        val={msg.signal.quantData?.volumeProfile?.val}
                                        stopClusters={msg.signal.quantData?.stopClusters}
                                    />
                                    <p className="text-[9px] text-slate-500 uppercase tracking-widest text-center mt-3">
                                        D3.js Visualization of Liquidity Zones detected by Quant Engine
                                    </p>
                                </div>
                            )}

                            {/* Data Streaming Technology Identifier */}
                            <div className="mt-4 flex items-center justify-between bg-slate-100/40 dark:bg-slate-900/40 border border-slate-200/50 dark:border-slate-800/50 rounded-2xl px-5 py-3 text-xs font-medium">
                                <span className="text-slate-500 dark:text-slate-400">Analysis Engine Protocol:</span>
                                {(!msg.signal.usedBroker || msg.signal.usedBroker.toLowerCase() === 'deriv') ? (
                                    <div className="flex items-center gap-2">
                                        <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                                        <span className="text-emerald-600 dark:text-emerald-400 font-bold uppercase tracking-widest text-[10px]">Standard Streaming (Deriv)</span>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2">
                                        <div className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse" />
                                        <span className="text-indigo-600 dark:text-indigo-400 font-bold uppercase tracking-widest text-[10px]">Advanced Streaming (cTrader)</span>
                                    </div>
                                )}
                            </div>

                            {/* Execution Neural Model Badge - Displayed below Order Book Liquidity Depth Map at the end of analysis */}
                            {(() => {
                                const activeConfig = findSniperModelConfig(msg.signal.model || selectedModel);
                                return (
                                    <div className="mt-4 bg-indigo-500/10 dark:bg-indigo-950/30 border border-indigo-500/30 rounded-2xl px-5 py-3.5 flex items-center justify-between text-xs font-mono shadow-sm">
                                        <div className="flex items-center gap-2.5">
                                            <span className="relative flex h-2.5 w-2.5">
                                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                                                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-indigo-500"></span>
                                            </span>
                                            <span className="text-slate-600 dark:text-slate-300 font-bold uppercase tracking-wider text-[11px]">
                                                Neural Execution Model
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <span className="font-mono text-xs font-black text-indigo-600 dark:text-indigo-300 bg-indigo-500/20 px-3 py-1 rounded-xl border border-indigo-500/30">
                                                {activeConfig.label}
                                            </span>
                                        </div>
                                    </div>
                                );
                            })()}
                          </div>
                        ) : (
                          <div className="bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800/50 px-6 py-4 rounded-2xl rounded-tl-none shadow-sm text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                            {msg.content}
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                ))}
              </div>

              {isAnalyzing && (
                <motion.div 
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="flex flex-col items-start gap-4 mb-4 w-full"
                >
                  <AgentAnalysisLoader inline={true} />
                  {userSettings?.deepThinking && (
                    <motion.div 
                      initial={{ opacity: 0, y: 5 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 1 }}
                      className="flex items-center gap-2.5 p-3 px-4 bg-violet-500/15 dark:bg-violet-500/10 border border-violet-500/30 rounded-xl shadow-lg border-dashed w-full max-w-xl animate-pulse"
                    >
                      <div className="relative flex h-2.5 w-2.5 flex-shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-violet-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-violet-500"></span>
                      </div>
                      <span className="text-xs font-bold text-violet-700 dark:text-violet-300">
                        🧠 AI Deep Thinking Active: Scanning order flow, checking unmitigated sweeps, and mapping stop-loss buffers...
                      </span>
                    </motion.div>
                  )}
                </motion.div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </>
        )}
      </main>

      {/* Input Area */}
      {accessStatus === 'granted' && (
        <div className="fixed bottom-[calc(3.75rem+max(0.75rem,env(safe-area-inset-bottom,0.75rem)))] md:bottom-0 left-0 right-0 bg-gradient-to-t from-slate-50 via-slate-50/95 dark:from-[#020617] dark:via-[#020617]/95 to-transparent pt-3 sm:pt-4 pb-2.5 sm:pb-3 px-2.5 sm:px-3 transition-colors duration-300 z-[35]">
          <div className="w-full max-w-7xl mx-auto lg:px-4">
            {/* Streaming Protocol Selection Control (Icon Only: L1 green & L2 purple) */}
            <div className="flex items-center justify-end gap-1 mb-2 px-1">
              <div className="bg-white/90 dark:bg-slate-900/90 border border-slate-200/60 dark:border-slate-800/65 rounded-xl p-1 flex items-center gap-1.5 shadow-xs backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => handleStreamingModeChange('Standard')}
                  title="L1 Standard Streaming (Deriv)"
                  aria-label="L1 Standard Streaming (Deriv)"
                  className={`p-1.5 rounded-lg font-mono text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                    selectedStreamingMode === 'Standard'
                      ? 'bg-emerald-500 text-white shadow-sm'
                      : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span className="text-[9px] font-extrabold">L1</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (isAdvancedStreamingGranted) {
                      handleStreamingModeChange('Advanced');
                    }
                  }}
                  disabled={!isAdvancedStreamingGranted}
                  title={isAdvancedStreamingGranted ? "L2 Advanced Streaming (cTrader)" : "L2 Advanced Streaming restricted. Contact admin for access."}
                  aria-label="L2 Advanced Streaming (cTrader)"
                  className={`p-1.5 rounded-lg font-mono text-[10px] font-bold transition-all flex items-center gap-1 ${
                    !isAdvancedStreamingGranted
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700/60 opacity-40 cursor-not-allowed select-none'
                      : selectedStreamingMode === 'Advanced'
                        ? 'bg-purple-600 text-white shadow-sm cursor-pointer'
                        : 'bg-purple-500/10 text-purple-600 dark:text-purple-400 hover:bg-purple-500/20 cursor-pointer'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span className="text-[9px] font-extrabold">L2</span>
                  {!isAdvancedStreamingGranted && <span className="text-[8px] leading-none">🔒</span>}
                </button>
              </div>
            </div>

            <form 
              onSubmit={handleAnalyze}
              className="relative group"
            >
              <input
                id="sniper-query-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Asset + Broker Price (e.g. US30 @ 39550 or EURUSD)"
                className="w-full bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800/80 rounded-xl py-2.5 pl-4 pr-12 text-xs focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/20 transition-all placeholder:text-slate-400 dark:placeholder:text-slate-500 backdrop-blur-xl shadow-md text-slate-900 dark:text-slate-100 font-medium"
                disabled={isAnalyzing}
              />
              <button
                type="submit"
                disabled={!query.trim() || isAnalyzing}
                className="absolute right-1.5 top-1.5 bottom-1.5 px-3 bg-emerald-500 hover:bg-emerald-600 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-600 text-white rounded-lg transition-all shadow-xs flex items-center justify-center cursor-pointer"
              >
                {isAnalyzing ? (
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
              </button>
            </form>
            <p className="text-[9px] text-center text-slate-400 dark:text-slate-500 mt-1.5 font-medium uppercase tracking-wider">
              Powered by GreyAlpha Neural Matrix & Live Feeds
            </p>
          </div>
        </div>
      )}
      
    </div>
  );
};
