
import React, { useState, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
    MessageSquare, 
    Zap, 
    Target, 
    ShieldAlert, 
    Calculator, 
    BookOpen, 
    Package, 
    History, 
    Book, 
    LogOut,
    Settings,
    Activity,
    Compass,
    Bell,
    ExternalLink,
    ChevronRight,
    TrendingUp,
    ArrowUpRight,
    ArrowDownRight,
    Layers,
    Globe,
    CandlestickChart
} from 'lucide-react';
import { useDesktopTerminalCapability } from '../utils/deviceCapability';
import { SignalGeneratorForm } from './SignalGeneratorForm';
import { AgentAnalysisLoader } from './AgentAnalysisLoader';
import { Loader } from './Loader';
import { ErrorMessage } from './ErrorMessage';
import { generateTradingSignal } from '../services/geminiService';
import type { SignalData, AnalysisRequest, UserSettings, UserMetadata, Broadcast } from '../types';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { MarketOverview } from './MarketOverview';
import { getAnalysisCount, incrementAnalysisCount, resetAnalysisCount } from '../services/analysisCountService';
import { RiskCalculator } from './RiskCalculator';
import { CheatSheet } from './CheatSheet';
import { SettingsModal } from './SettingsModal';
import { ServiceStatusIndicator } from './ServiceStatusIndicator';
import { resetNeuralLanes } from '../services/retryUtils';
import { getLearnedStrategies } from '../services/learningService';
import { fetchMarketData } from '../services/twelveDataService';
import { analyzeRCA } from '../utils/rcaEngine';
import { QuantEnginePipeline, MarketSeries } from '../utils/advancedExecutionEngines';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { collection, query, where, orderBy, limit, onSnapshot, updateDoc, doc, deleteDoc } from 'firebase/firestore';
import { checkCanUseAi, recordAiUsage } from '../services/dailyAiUsageService';

interface HomePageProps {
    onLogout: () => void;
    onAnalysisComplete: (data: Omit<SignalData, 'id' | 'timestamp'>, primaryImageDataUrl: string) => void;
    onNavigateToHistory: () => void;
    onNavigateToChat: () => void;
    onNavigateToProducts: () => void; 
    onNavigateToJournal: () => void;
    onNavigateToAdmin: () => void;
    onNavigateToAutoTrade: () => void;
    onNavigateToSniper: () => void;
    onNavigateToSetups?: () => void;
    onNavigateToBlueprint: () => void;
    onNavigateToEvent?: () => void;
    onNavigateToChart?: () => void;
    onOpenSettings?: () => void;
    onAssetSelect?: (asset: string) => void;
    userMetadata: UserMetadata | null;
    systemSettings: any | null;
}

const NavButton: React.FC<{
    onClick: () => void;
    'aria-label': string;
    icon: React.ReactNode;
    label: string;
    index: number;
    highlight?: boolean;
    isLocked?: boolean;
}> = ({ onClick, 'aria-label': ariaLabel, icon, label, index, highlight, isLocked }) => (
    <motion.button
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: index * 0.02, duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
        onClick={onClick}
        aria-label={ariaLabel}
        className={`group relative flex flex-col items-center justify-center gap-1.5 p-2.5 sm:p-3 rounded-2xl transition-all duration-300 border backdrop-blur-2xl hover:-translate-y-0.5 hover:scale-[1.02] active:scale-95 shadow-xs ${
            highlight 
                ? 'bg-emerald-500/85 text-white border-emerald-400/50 hover:bg-emerald-500/95 shadow-emerald-500/20' 
                : 'text-slate-600 dark:text-slate-300 bg-white/60 dark:bg-slate-800/40 border-slate-200/60 dark:border-white/10 hover:bg-white/90 dark:hover:bg-slate-700/60 hover:text-emerald-500 dark:hover:text-emerald-400'
        }`}
    >
        {isLocked && (
            <div className="absolute -top-1 -right-1 bg-rose-500 text-white rounded-full p-0.5 shadow-md z-20 border border-white/20">
                <ShieldAlert size={9} />
            </div>
        )}
        <div className={`transition-transform duration-300 group-hover:scale-110 ${highlight ? 'text-white' : 'text-slate-400 group-hover:text-emerald-500'}`}>
            {icon}
        </div>
        <span className="text-[9px] sm:text-[10px] font-bold uppercase tracking-wider leading-none mt-0.5 whitespace-nowrap">{label}</span>
        
        {highlight && (
            <div className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-1/3 h-0.5 bg-white/40 rounded-full blur-xs" />
        )}
    </motion.button>
);

export const HomePage: React.FC<HomePageProps> = ({ 
    onLogout, 
    onAnalysisComplete, 
    onNavigateToHistory, 
    onNavigateToChat, 
    onNavigateToProducts, 
    onNavigateToJournal, 
    onNavigateToAdmin, 
    onNavigateToAutoTrade,
    onNavigateToSniper,
    onNavigateToSetups,
    onNavigateToBlueprint,
    onNavigateToEvent,
    onNavigateToChart,
    onOpenSettings,
    onAssetSelect,
    userMetadata,
    systemSettings
}) => {
    const desktopCapability = useDesktopTerminalCapability();
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);
    const [criticalError, setCriticalError] = useState<Error | null>(null);
    const [analysisCount, setAnalysisCount] = useState<number>(0);
    const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
    const [bullishSuggestions, setBullishSuggestions] = useState<MomentumAsset[]>(() => {
        const cached = localStorage.getItem('greyquant_asset_suggestions_v3');
        if (cached) {
            try {
                const parsed = JSON.parse(cached);
                return parsed.data?.bullish || [];
            } catch (e) { return []; }
        }
        return [];
    });
    const [bearishSuggestions, setBearishSuggestions] = useState<MomentumAsset[]>(() => {
        const cached = localStorage.getItem('greyquant_asset_suggestions_v3');
        if (cached) {
            try {
                const parsed = JSON.parse(cached);
                return parsed.data?.bearish || [];
            } catch (e) { return []; }
        }
        return [];
    });
    
    const [userSettings, setUserSettings] = useState<UserSettings>(() => {
        try {
            const saved = localStorage.getItem('greyquant_user_settings');
            return saved ? JSON.parse(saved) : {} as UserSettings;
        } catch { return {} as UserSettings; }
    });

    useEffect(() => {
        const syncSettings = () => {
            try {
                const saved = localStorage.getItem('greyquant_user_settings');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (JSON.stringify(parsed) !== JSON.stringify(userSettings)) {
                        setUserSettings(parsed);
                    }
                }
            } catch (e) {
                console.error('[HomePage] Failed to sync settings', e);
            }
        };

        syncSettings();
        const interval = setInterval(syncSettings, 1000);
        return () => clearInterval(interval);
    }, [userSettings]);

    if (criticalError) throw criticalError;


    const [isTwelveDataConfigured, setIsTwelveDataConfigured] = useState<boolean | null>(null);

    useEffect(() => {
        const checkStatus = () => {
            setIsTwelveDataConfigured(false);
        };

        // Initial check
        checkStatus();
        
        // Remove loop
    }, []);

    useEffect(() => {
        setAnalysisCount(userMetadata?.analysisCount || getAnalysisCount());
    }, [userMetadata]);

    useEffect(() => {
        const path = 'broadcasts';
        const q = query(
            collection(db, 'broadcasts'),
            orderBy('timestamp', 'desc'),
            limit(5)
        );
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const now = Date.now();
            const validBroadcasts: Broadcast[] = [];
            
            snapshot.docs.forEach((docSnap) => {
                const data = docSnap.data() as Broadcast;
                if (!data.active) return;
                const age = now - data.timestamp;
                
                if (age <= 60000) {
                    validBroadcasts.push({ id: docSnap.id, ...data });
                }
            });
            
            setBroadcasts(validBroadcasts.slice(0, 1));
        }, (err) => {
            if (err?.code === 'permission-denied') {
                try {
                    handleFirestoreError(err, OperationType.LIST, path);
                } catch (e) {
                    setCriticalError(e as Error);
                }
            } else {
                console.warn('[HomePage] Broadcast listener notice:', err?.message || err);
            }
        });
        return () => unsubscribe();
    }, []);

    // Timer to clear expired broadcasts from UI and server in real-time
    useEffect(() => {
        if (broadcasts.length === 0) return;
        
        const interval = setInterval(() => {
            const now = Date.now();
            const expired = broadcasts.filter(b => (now - b.timestamp) > 60000);
            
            if (expired.length > 0) {
                const stillValid = broadcasts.filter(b => (now - b.timestamp) <= 60000);
                setBroadcasts(stillValid);
            }
        }, 5000); // Check every 5 seconds
        
        return () => clearInterval(interval);
    }, [broadcasts]);

    const handleResetAnalysisCount = useCallback(() => {
        resetAnalysisCount();
        setAnalysisCount(0);
        if (userMetadata) {
            updateDoc(doc(db, 'users', userMetadata.uid), { analysisCount: 0 });
        }
    }, [userMetadata]);

    const handleReconnect = () => {
        resetNeuralLanes(); // Fixes "Failed to fetch" by clearing retry blocks
        setError(null);
    };

    const handleOpenSettings = () => {
        if (onOpenSettings) onOpenSettings();
    };

    const handleGenerateSignal = useCallback(async (requestData: Omit<AnalysisRequest, 'userSettings' | 'globalContext' | 'learnedStrategies'>, primaryImageFile: File) => {
        const quotaCheck = checkCanUseAi(userMetadata?.uid, 'general', userMetadata);
        if (!quotaCheck.allowed) {
            setError(quotaCheck.reason || 'Daily AI Limit Reached: GreyAlpha AI Analysis is capped at 1 request per day.');
            return;
        }
        setIsLoading(true);
        setError(null);

        const fileToDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
            if (!file) {
                reject(new Error("File is missing or undefined."));
                return;
            }
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = () => reject(new Error("FileReader encountered an error reading the file."));
        });

        try {
            const primaryImageDataUrl = await fileToDataUrl(primaryImageFile);
            const storedSettings = localStorage.getItem('greyquant_user_settings');
            const userSettings = storedSettings ? JSON.parse(storedSettings) as UserSettings : undefined;

            const learnedStrategies = await getLearnedStrategies();
            
            // Find global trend for the asset if it exists in suggestions
            let globalTrend = undefined;
            const rawAsset = requestData.asset?.toUpperCase() || "";
            const cleanAsset = rawAsset.replace(/^FRX|^FX:|^CRY:|^INDEX:|^OTC_/, '').replace('/', '');
            
            if (cleanAsset) {
                const combined = [...bullishSuggestions, ...bearishSuggestions];
                const match = combined.find(a => {
                    const suggSymbol = a.symbol.toUpperCase().replace(/^FX:|^CRY:|^INDEX:/, '').replace('/', '');
                    return suggSymbol === cleanAsset || 
                           cleanAsset.includes(suggSymbol) || 
                           suggSymbol.includes(cleanAsset);
                });
                if (match) {
                    globalTrend = {
                        symbol: match.symbol,
                        momentum: match.momentum,
                        reason: match.reason,
                        trend1Hr: match.trend1Hr || 'Neutral',
                        trend4Hr: match.trend4Hr || 'Neutral'
                    };
                }
            }
            
            // Fetch live market data for confluence
            let marketData = null;
            let rcaData = null;
            let advancedQuantSignal = null;
            if (requestData.asset) {
                // Determine interval based on trading style
                let interval = '1h';
                let derivGranularity = 3600;
                if (requestData.tradingStyle === 'Scalping') { interval = '5min'; derivGranularity = 300; }
                else if (requestData.tradingStyle === 'Day Trading') { interval = '15min'; derivGranularity = 900; }
                else if (requestData.tradingStyle === 'Swing Trading') { interval = '4h'; derivGranularity = 14400; }
                
                // Clean asset name for Twelve Data
                let symbol = requestData.asset.toUpperCase().replace(/\s/g, '');
                if (symbol === 'GOLD' || symbol === 'XAUUSD') symbol = 'XAU/USD';
                else if (symbol === 'US30' || symbol === 'DJI') symbol = 'DJI';
                else if (symbol === 'NAS100' || symbol === 'NDX') symbol = 'NDX';
                else if (symbol === 'SPX500' || symbol === 'SPX') symbol = 'SPX';
                else if (symbol === 'UK100' || symbol === 'FTSE' || symbol === 'FTSE100') symbol = 'FTSE';
                else if (symbol === 'GER40' || symbol === 'DAX') symbol = 'DAX';
                else if (symbol === 'USOIL' || symbol === 'WTI') symbol = 'WTI';
                else if (symbol === 'UKOIL' || symbol === 'BRENT') symbol = 'BRENT';
                else if (symbol.length === 6 && !symbol.includes('/')) {
                    symbol = `${symbol.substring(0, 3)}/${symbol.substring(3, 6)}`;
                }
                
                marketData = await fetchMarketData(symbol, interval);

                // Try to fetch Deriv data for RCA Markov Engine evaluation
                try {
                    // Try to use a Deriv compatible symbol format
                    let derivSymbol = requestData.asset.toUpperCase().replace(/\s|-|\//g, '');
                    if (derivSymbol === 'GOLD' || derivSymbol === 'XAUUSD') derivSymbol = 'frxXAUUSD';
                    else if (derivSymbol === 'FTSE100' || derivSymbol === 'FTSE' || derivSymbol === 'UK100') derivSymbol = 'OTC_FTSE'; // Deriv notation for FTSE
                    
                    const tokenParam = userSettings?.derivApiToken ? `&token=${encodeURIComponent(userSettings.derivApiToken)}` : '';
                    const derivRes = await fetch(`/api/derivData?symbol=${derivSymbol}&history=true&granularity=${derivGranularity}&count=260${tokenParam}`);
                    if (derivRes.ok) {
                        const d = await derivRes.json();
                        if (d && d.candles && d.candles.length >= 50) {
                            rcaData = analyzeRCA(d.candles);
                            
                            try {
                                const pipeline = new QuantEnginePipeline();
                                const mSeries: MarketSeries = {
                                    symbol: derivSymbol,
                                    bars: d.candles.map((c: any) => ({ open: c.open, high: c.high, low: c.low, close: c.close, volume: Number(c.volume ?? c.tick_volume ?? 0), timestamp: new Date(c.epoch * 1000) }))
                                };
                                const isForex = !['US30', 'NAS100', 'SPX500', 'CRASH', 'BOOM', 'OTC_'].some(s => derivSymbol.toUpperCase().includes(s));
                                const assetClass = isForex ? 'FOREX' : 'INDICES';
                                
                                const strategies: ('SMT' | 'STAT_ARB' | 'VELOCITY' | 'INDEX_SMT' | 'INDEX_STAT_ARB' | 'INDEX_LEAD_LAG')[] = isForex 
                                    ? ['SMT', 'STAT_ARB', 'VELOCITY']
                                    : ['INDEX_SMT', 'INDEX_STAT_ARB', 'INDEX_LEAD_LAG'];
                                    
                                const { getStrategyStability } = await import('../utils/backtestEngine');
                                const stableStrategies = strategies.filter(strategyId => 
                                    getStrategyStability(strategyId, assetClass, derivGranularity) === 'STABLE'
                                );

                                const signals = [];
                                for (const strategy of (stableStrategies.length > 0 ? stableStrategies : strategies)) {
                                    try {
                                        const sig = pipeline.processLiveExecution(
                                            strategy, mSeries, mSeries, mSeries,
                                            derivGranularity / 60,
                                            userSettings?.autotrade?.maxRiskPerTrade || 10000
                                        );
                                        if (sig && sig.signal !== 'NEUTRAL') {
                                            signals.push({ strategy, ...sig });
                                        }
                                    } catch (e) {
                                        console.warn(`RCA Quant execution failed for ${strategy}:`, e);
                                    }
                                }

                                if (signals.length > 0) {
                                    signals.sort((a, b) => (b.totalScore || 0) - (a.totalScore || 0));
                                    advancedQuantSignal = signals[0];
                                    console.log(`[RCA] Selected Advanced Signal from ${advancedQuantSignal.strategy}:`, advancedQuantSignal);
                                }
                            } catch (err) {
                                console.error("Advanced Quant Engine error in RCA:", err);
                            }
                        }
                    }
                } catch (e) {
                    console.warn("Deriv RCA fetch failed, continuing without RCA quant data:", e);
                }
            }

            const fullRequest: AnalysisRequest = {
                ...requestData,
                userSettings,
                learnedStrategies,
                twelveDataQuote: marketData,
                quantData: rcaData,
                advancedQuantSignal,
                globalTrend
            };

            let data;
            // RPD Optimization (ALGORITHMIC VETO): Intercept and reject highly probable fakeouts directly locally
            if (rcaData?.confluenceConfidence < 40 && rcaData?.quantMath?.fakeoutProbability > 0.8) {
                console.log('[RCA] ALGORITHMIC VETO TRIGGERED: Skipping AI Execution to save RPD token limit.');
                data = {
                    id: Date.now().toString(),
                    type: 'ai',
                    signal: 'NEUTRAL',
                    asset: requestData.asset,
                    confidence: rcaData.confluenceConfidence,
                    reasoning: [
                        "Analysis auto-blocked locally by Quant Statistics Engine to save your daily AI limits.",
                        "The mathematical footprint displays over 80% statistical probability of a trap/fakeout.",
                        "Machine learning algorithms identified this zone as a statistically poor edge.",
                        "We saved your core account margin. Stay flat."
                    ],
                    entryRange: { min: 0, max: 0 },
                    stopLoss: 0,
                    takeProfits: [0, 0],
                    timestamp: Date.now(),
                    insight: "Algorithmic safety net activated. Market conditions rejected.",
                    recommendedPositions: '0',
                    formattedLotSize: '0.00',
                    grade: 'NO TRADE'
                };
            } else {
                await recordAiUsage(userMetadata?.uid, 'general', userMetadata);
                const resultsContext = await Promise.all([
                    generateTradingSignal(fullRequest),
                    new Promise(resolve => setTimeout(resolve, 12000)) // Minimum 12s thorough analysis
                ]);
                data = resultsContext[0];
            }
            
            const newCount = incrementAnalysisCount();
            setAnalysisCount(newCount);
            
            if (userMetadata) {
                await updateDoc(doc(db, 'users', userMetadata.uid), { analysisCount: newCount });
            }

            onAnalysisComplete(data, primaryImageDataUrl);
        } catch (err) {
            console.error(err);
            setError(err instanceof Error ? err.message : 'An unknown error occurred.');
        } finally {
            setIsLoading(false);
        }
    }, [onAnalysisComplete, userMetadata, bullishSuggestions, bearishSuggestions]);
    
    const iconClasses = "h-5 w-5 group-hover:rotate-12 transition-transform";
    const isAdmin = userMetadata?.role === 'admin';

    const navItems = [
        {
            onClick: onNavigateToChat,
            label: 'Oracle',
            ariaLabel: 'Open Oracle Chat',
            isLocked: systemSettings?.chatLocked && !isAdmin,
            icon: <MessageSquare size={20} />
        },
        {
            onClick: onNavigateToAutoTrade,
            label: 'MT5',
            ariaLabel: 'Open MT5 Connections',
            highlight: true,
            isLocked: Boolean(systemSettings?.autoTradeLocked && !isAdmin),
            icon: <Zap size={20} />
        },
        {
            onClick: onNavigateToSniper,
            label: 'Sniper',
            ariaLabel: 'Open Sniper Live Trade',
            highlight: true,
            isLocked: (systemSettings?.sniperLocked || userMetadata?.access?.sniperLiveTrade === 'locked') && !isAdmin,
            icon: <Target size={20} />
        },
        ...(onNavigateToSetups ? [{
            onClick: onNavigateToSetups,
            label: 'Setups',
            ariaLabel: 'Open Structural Setup Desk',
            highlight: true,
            icon: <Layers size={20} />
        }] : []),
        ...(onNavigateToEvent ? [{
            onClick: onNavigateToEvent,
            label: 'Event',
            ariaLabel: 'Open Economic Events Terminal',
            highlight: true,
            icon: <Globe size={20} />
        }] : []),
        ...(isAdmin ? [{
            onClick: onNavigateToAdmin,
            label: 'Admin',
            ariaLabel: 'Open Admin Control Center',
            icon: <ShieldAlert size={20} />
        }] : []),
        {
            onClick: onNavigateToBlueprint,
            label: 'Blueprint',
            ariaLabel: 'Open Trading Blueprint',
            icon: <Compass size={20} />
        },
        {
            onClick: onNavigateToProducts,
            label: 'Vault',
            ariaLabel: 'Open GreyAlpha Products',
            isLocked: userMetadata?.access?.products === 'locked' && !isAdmin,
            icon: <Package size={20} />
        },
        {
            onClick: onNavigateToHistory,
            label: 'History',
            ariaLabel: 'View analysis history',
            icon: <History size={20} />
        },
        {
            onClick: onNavigateToJournal,
            label: 'Journal',
            ariaLabel: 'Open Performance Journal',
            icon: <Book size={20} />
        },
        {
            onClick: onLogout,
            label: 'Exit',
            ariaLabel: 'Logout',
            icon: <LogOut size={20} />
        },
    ];

    const desktopNavItems = desktopCapability.isDesktopOrLaptop && onNavigateToChart
        ? [
            {
                onClick: onNavigateToChart,
                label: 'GreyAlpha Chart',
                ariaLabel: 'Open GreyAlpha Chart Terminal',
                highlight: true,
                isLocked: (systemSettings?.chartLocked || ((userMetadata?.access?.charting ?? userMetadata?.access?.premiumUse) !== 'granted')) && !isAdmin,
                icon: <CandlestickChart size={20} />
            },
            ...navItems
        ]
        : navItems;

    return (
        <div className="min-h-screen bg-slate-50/15 dark:bg-[#070b14]/50 text-slate-800 dark:text-slate-200 font-sans flex flex-col transition-colors duration-500 pb-28 md:pb-16 overflow-y-auto overflow-x-hidden backdrop-blur-xl">
            
            {/* Broadcast Banner */}
            <AnimatePresence>
                {broadcasts.length > 0 && (
                    <motion.div 
                        initial={{ y: -100 }}
                        animate={{ y: 20 }}
                        exit={{ y: -100 }}
                        className="fixed top-0 left-1/2 -translate-x-1/2 z-[120] bg-emerald-600 text-white py-2 px-6 rounded-full shadow-2xl flex items-center gap-3 border border-emerald-400/30 backdrop-blur-md"
                    >
                        <Bell size={12} className="animate-pulse" />
                        <p className="text-[10px] font-black uppercase tracking-[0.2em] whitespace-nowrap">
                            Neural Broadcast: {broadcasts[0].message}
                        </p>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Neural Agent Analysis Loader Floating Layer */}
            <AnimatePresence>
                {isLoading && (
                    <motion.div 
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-[100] pointer-events-none"
                    >
                        <AgentAnalysisLoader />
                    </motion.div>
                )}
            </AnimatePresence>

            <motion.div 
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: [0.23, 1, 0.32, 1] }}
                className={`w-full max-w-7xl mx-auto px-2.5 py-2 sm:p-5 lg:px-8 lg:py-5 flex-grow flex flex-col transition-all duration-500 ${
                    isLoading ? 'filter blur-md pointer-events-none select-none opacity-75' : ''
                } ${broadcasts.length > 0 ? 'pt-14' : ''}`}
            >
                <header className="flex flex-row items-center justify-between md:justify-center mb-3 sm:mb-7 relative z-50 gap-2">
                    <motion.div 
                        whileHover={{ scale: 1.01 }}
                        className="relative cursor-pointer group text-left md:text-center"
                        onClick={handleOpenSettings}
                    >
                        <div className="hidden md:block absolute inset-0 bg-emerald-500/10 dark:bg-emerald-500/5 blur-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
                        <h1 className="text-xl sm:text-4xl md:text-5xl font-black tracking-tightest text-slate-900 dark:text-white transition-all duration-300 italic uppercase">
                            Grey<span className="text-emerald-500">Alpha</span>
                        </h1>
                        <div className="hidden sm:flex items-center justify-center gap-3 text-slate-400 dark:text-slate-500 mt-1.5">
                            <div className="h-px w-6 bg-slate-200 dark:bg-slate-800" />
                            <p 
                                className="text-[9px] font-bold uppercase tracking-[0.4em] whitespace-nowrap"
                                style={{ fontFamily: 'system-ui', fontStyle: 'normal', textDecorationLine: 'none' }}
                            >
                                Retail Trading Workspace
                            </p>
                            <div className="h-px w-6 bg-slate-200 dark:bg-slate-800" />
                        </div>
                    </motion.div>

                    <div className="relative md:absolute md:top-0 md:right-0 flex items-center justify-end gap-1.5 sm:gap-2.5 z-50 shrink-0">
                        <ServiceStatusIndicator onOpenSettings={handleOpenSettings} />
                        <FullscreenToggleButton />
                        <ThemeToggleButton />
                    </div>
                </header>

                {/* Mobile Quick Action Strip (Compact Thumb-Friendly Navigation) */}
                <div className="md:hidden mb-3 -mx-1 px-1 relative z-10">
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                        {desktopNavItems.map((item) => (
                            <button
                                key={item.label}
                                onClick={item.onClick}
                                aria-label={item.ariaLabel}
                                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap shrink-0 border transition-all active:scale-95 cursor-pointer min-h-[40px] ${
                                    item.highlight
                                        ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm shadow-emerald-500/30'
                                        : 'bg-white/75 dark:bg-slate-800/60 midnight:bg-white/[0.04] text-slate-700 dark:text-slate-200 border-slate-300/60 dark:border-white/[0.08]'
                                }`}
                            >
                                <span className={item.highlight ? 'text-white' : 'text-slate-500 dark:text-slate-400'}>
                                    {item.icon}
                                </span>
                                <span>{item.label}</span>
                                {item.isLocked && (
                                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                                )}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Desktop Full Navigation Grid */}
                <nav className="hidden md:grid md:grid-cols-4 lg:grid-cols-6 gap-2 sm:gap-2.5 mb-6 relative z-10">
                    {desktopNavItems.map((item, idx) => (
                        <NavButton
                            key={item.label}
                            onClick={item.onClick}
                            aria-label={item.ariaLabel}
                            icon={item.icon}
                            label={item.label}
                            index={idx}
                            highlight={item.highlight}
                            isLocked={item.isLocked}
                        />
                    ))}
                </nav>

                <main className="relative z-10 flex-grow">
                    <MarketOverview 
                        analysisCount={analysisCount} 
                        onResetCount={handleResetAnalysisCount} 
                        onAssetSelect={onAssetSelect}
                        bullishSuggestions={bullishSuggestions}
                        bearishSuggestions={bearishSuggestions}
                        onSuggestionsUpdate={(bull, bear) => {
                            setBullishSuggestions(bull);
                            setBearishSuggestions(bear);
                        }}
                        analysisCoreSlot={
                            <motion.div
                                initial={{ opacity: 0, y: 14 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: 0.14 }}
                                className="relative group w-full h-full flex flex-col"
                            >
                                <div className="liquid-glass p-3.5 sm:p-5 lg:p-6 rounded-2xl sm:rounded-3xl relative overflow-hidden transition-all duration-500 hover:shadow-emerald-500/5 flex-grow flex flex-col justify-between">
                                    <div className="absolute top-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-emerald-500/50 to-transparent opacity-30" />
                                    <div className="flex items-center gap-2 mb-3">
                                        <TrendingUp size={14} className="text-emerald-500" />
                                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">Analysis Core</span>
                                    </div>
                                    
                                    {error ? (
                                        <div className="min-h-[260px] flex flex-col items-center justify-center relative z-10 flex-grow">
                                            <div className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-2xl mb-6">
                                                <ErrorMessage message={error} />
                                            </div>
                                            <button
                                                onClick={handleReconnect}
                                                className="px-6 py-3 bg-rose-500 hover:bg-rose-400 text-white text-[11px] font-black uppercase tracking-widest rounded-xl transition-all shadow-lg shadow-rose-500/20 active:scale-95"
                                            >
                                                Restore Neural Link
                                            </button>
                                        </div>
                                    ) : (
                                        <div className="relative z-10 flex-grow">
                                            <SignalGeneratorForm 
                                                onSubmit={(req, file) => handleGenerateSignal(req, file!)} 
                                                isLoading={isLoading}
                                            />
                                        </div>
                                    )}
                                </div>
                            </motion.div>
                        }
                    />
                </main>
            </motion.div>
            
            <footer className="w-full text-center mt-12 px-4 pb-8 text-slate-400 dark:text-slate-600">
                <div className="flex flex-col items-center">
                    <div className="flex items-center gap-4 mb-4">
                        <div className="h-px w-8 bg-slate-200 dark:bg-slate-800" />
                        <Activity size={16} className="opacity-30" />
                        <div className="h-px w-8 bg-slate-200 dark:bg-slate-800" />
                    </div>
                    <p className="max-w-sm mx-auto text-[8px] font-bold uppercase tracking-[0.3em] leading-relaxed opacity-60">
                        Operational parameters within bounds. Terminal status: <span className="text-emerald-500">Synchronized</span>.
                    </p>
                </div>
            </footer>
        </div>
    );
};

export default HomePage;

