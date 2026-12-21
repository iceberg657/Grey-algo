import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
    ArrowLeft, 
    Send, 
    Sparkles, 
    Radio, 
    Layers, 
    Target, 
    ShieldCheck, 
    Clock, 
    Copy, 
    CheckCircle2, 
    TrendingUp, 
    TrendingDown, 
    BookOpen, 
    RefreshCw, 
    Volume2, 
    VolumeX, 
    Zap, 
    ChevronDown, 
    ChevronUp, 
    Compass,
    Trash2,
    ImagePlus,
    X,
    Maximize2,
    Check,
    ArrowRight,
    AlertCircle,
    Search,
    Plus,
    RotateCcw,
    SlidersHorizontal,
    Activity,
    BarChart2
} from 'lucide-react';
import { 
    InstrumentItem, 
    loadUserCustomInstruments,
    saveUserCustomInstruments, 
    findIntelligentInstrumentMatch, 
    searchInstrumentSuggestions, 
    DEFAULT_CUSTOM_INSTRUMENTS 
} from '../services/instrumentCatalog';
import {
    clearStoredCTraderTokens,
    isCTraderTokenNearExpiry,
    persistRefreshedCTraderTokens,
    readStoredCTraderAuth,
    refreshCTraderAccessToken,
} from '../services/chartInstrumentCatalog';
import { derivStream, DerivConnectionStatus } from '../services/derivStreamService';
import { findAssetPrice, normalizeSymbolKey } from '../services/marketDataConstants';
import { 
    StructuralSetup, 
    SetupScenarioPlan,
    SetupChatMessage,
    PreAnalysisScanResult,
    scanMarketStructureBeforeSetup,
    generateStructuralMarketSetup,
    generateStructuralFallbackSetup,
    normalizeStructuralSetup,
    getPrecisionForSymbol,
    formatPrice
} from '../services/structuralSetupService';
import { logTrade } from '../services/tradeLogger';
import { generateAndPlayAudio, stopAudio } from '../services/ttsService';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { checkCanUseAi, recordAiUsage, getDailyAiUsageSummary } from '../services/dailyAiUsageService';
import type { UserMetadata, MarketDataItem } from '../types';

interface StructuralSetupsPageProps {
    onBack: () => void;
    userMetadata?: UserMetadata | null;
    isCTraderLocked?: boolean;
}

interface AttachedImage {
    id: string;
    url: string;
    data: string; // base64 without prefix or with prefix
    mimeType: string;
    name: string;
}

const POPULAR_ASSETS = [
    { symbol: 'VOLATILITY 75', label: 'V75', category: 'Synthetics' },
    { symbol: 'BOOM 1000', label: 'Boom 1000', category: 'Synthetics' },
    { symbol: 'CRASH 1000', label: 'Crash 1000', category: 'Synthetics' },
    { symbol: 'STEP INDEX', label: 'Step Index', category: 'Synthetics' },
    { symbol: 'US30', label: 'Dow Jones (US30)', category: 'Indices' },
    { symbol: 'NAS100', label: 'Nasdaq 100', category: 'Indices' },
    { symbol: 'EUR/USD', label: 'EUR/USD', category: 'Forex' },
    { symbol: 'GBP/USD', label: 'GBP/USD', category: 'Forex' },
    { symbol: 'USD/JPY', label: 'USD/JPY', category: 'Forex' },
    { symbol: 'XAU/USD', label: 'Gold (XAU/USD)', category: 'Metals' },
    { symbol: 'BTC/USD', label: 'Bitcoin', category: 'Crypto' }
];

const TRADING_CONCEPTS = [
    { id: 'Auto Select', label: '⚡ AI Auto-Select', desc: 'AI autonomously analyzes live price action and selects the optimal structural strategy' },
    { id: 'Supply & Demand', label: 'Supply & Demand', desc: 'Fresh institutional imbalances & unmitigated mitigation zones' },
    { id: 'ICT / SMC Order Blocks', label: 'ICT / SMC Order Blocks', desc: 'Fair Value Gaps (FVG), BSL/SSL liquidity sweeps, CHoCH' },
    { id: 'Breakout & Retest', label: 'Breakout & Retest', desc: 'Structural level break with momentum confirmation' },
    { id: 'Wyckoff Accumulation', label: 'Wyckoff Accumulation/Distribution', desc: 'Springs, UTADs, and secondary test entries' },
    { id: 'Trendline & Liquidity Sweeps', label: 'Trendlines & Liquidity', desc: 'Retail trendline trap sweeps and engineered liquidity runs' },
    { id: 'Support & Resistance', label: 'Key S/R Zones', desc: 'Multi-touch structural floors and ceiling rejections' }
];

export const TIMEFRAME_OPTIONS = [
    { id: '1M', label: '1M', badge: 'Scalp', desc: '1-Min Scalp (1.5–4 pips trigger / 4–6 pips SL)' },
    { id: '5M', label: '5M', badge: 'Fast Scalp', desc: '5-Min Intraday (2.5–7 pips trigger / 6–10 pips SL)' },
    { id: '15M', label: '15M', badge: 'Day Trade', desc: '15-Min Intraday (3–8 pips trigger / 8–12 pips SL)' },
    { id: '30M', label: '30M', badge: 'Session', desc: '30-Min Session (4–10 pips trigger / 10–14 pips SL)' },
    { id: '1H', label: '1H', badge: 'Hourly', desc: '1-Hour Swing (5–12 pips trigger / 12–17 pips SL)' },
    { id: '4H', label: '4H', badge: 'Macro', desc: '4-Hour Swing (6–15 pips trigger / 15–22 pips SL)' },
    { id: '1D', label: '1D', badge: 'Daily', desc: 'Daily Swing (8–20 pips trigger / 18–26 pips SL)' }
];

const PRESET_PROMPTS = [
    'Complete Buy and Sell setup from current price',
    'Detect 4H market structure & multi-timeframe alignment',
    'Dual setup: Buy on break above + Sell on break below with Plan B limit',
    'Using Demand and Supply provide dual Buy & Sell setups',
    'ICT Order Block: Complete Buy & Sell triggers + Plan B limit'
];

export const ROTATING_SUGGESTION_PROMPTS = [
    {
        asset: 'VOLATILITY 75',
        prompt: 'Complete Buy and Sell setup from current price with Plan B limit for Volatility 75',
        concept: 'Auto Select'
    },
    {
        asset: 'XAU/USD',
        prompt: 'Institutional ICT Order Block & FVG liquidity sweep dual setup for Gold (XAU/USD)',
        concept: 'ICT / SMC Order Blocks'
    },
    {
        asset: 'US30',
        prompt: 'Dual breakout & retest trigger with Plan B limit order contingency for Dow Jones (US30)',
        concept: 'Breakout & Retest'
    },
    {
        asset: 'BOOM 1000',
        prompt: 'Supply & Demand imbalance dual-trigger execution for Boom 1000 at current price',
        concept: 'Supply & Demand'
    },
    {
        asset: 'BTC/USD',
        prompt: 'Full 5M/15M intraday Buy & Sell triggers + contingency resting limit for Bitcoin (BTC/USD)',
        concept: 'Auto Select'
    },
    {
        asset: 'NAS100',
        prompt: 'Multi-timeframe liquidity sweep & CHoCH dual structural setup for Nasdaq 100',
        concept: 'ICT / SMC Order Blocks'
    },
    {
        asset: 'EUR/USD',
        prompt: 'Key Support & Resistance zone breakout dual scenario for EUR/USD',
        concept: 'Support & Resistance'
    },
    {
        asset: 'CRASH 1000',
        prompt: 'Instant dual trade setup with tight 5M/15M stop loss and TP 1 & 2 for Crash 1000',
        concept: 'Auto Select'
    }
];

/**
 * Cleanly renders trade commentary without markdown clutter (####, ***, >)
 * and highlights key structural components:
 * - Entries in blue writing
 * - Stop Loss in red writing
 * - Take Profits in green writing
 * - Key Zones in purple writing
 */
export const HighlightedTradeText: React.FC<{ text: string; isUser?: boolean }> = ({ text, isUser }) => {
    if (isUser) {
        return <div className="text-white text-xs sm:text-sm whitespace-pre-wrap">{text}</div>;
    }

    const cleanLines = (text || '').split('\n');

    return (
        <div className="space-y-2 text-xs sm:text-sm text-slate-800 dark:text-slate-200 leading-relaxed font-sans">
            {cleanLines.map((rawLine, idx) => {
                let line = rawLine.trim();
                if (!line) return <div key={idx} className="h-0.5" />;

                // Strip leading markdown hashes or bullets or blockquotes
                line = line.replace(/^[#>\s*•-]+/, '').trim();
                // Strip redundant markdown asterisks and backticks
                line = line.replace(/\*\*\*(.*?)\*\*\*/g, '$1')
                           .replace(/\*\*(.*?)\*\*/g, '$1')
                           .replace(/\*(.*?)\*/g, '$1')
                           .replace(/`([^`]+)`/g, '$1');

                const isBuyHeader = line.toLowerCase().includes('buy-side setup') || line.startsWith('🟢');
                const isSellHeader = line.toLowerCase().includes('sell-side setup') || line.startsWith('🔴');
                const isLimitHeader = line.toLowerCase().includes('plan b') || line.startsWith('🟡');
                const isAlignmentHeader = line.toLowerCase().includes('multi-timeframe') || line.startsWith('📊');
                const isTitle = line.toLowerCase().startsWith('complete dual structural setup') || line.toLowerCase().startsWith('generated fallback');

                if (isTitle) {
                    return (
                        <div key={idx} className="font-black text-xs sm:text-sm text-slate-900 dark:text-white pb-1 border-b border-slate-200/80 dark:border-slate-800/80 mb-1.5 flex items-center gap-1.5">
                            <Sparkles size={13} className="text-emerald-500 shrink-0" />
                            <span>{line}</span>
                        </div>
                    );
                }

                if (isBuyHeader) {
                    return (
                        <div key={idx} className="pt-2 pb-0.5 font-black text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 uppercase text-[11px] sm:text-xs tracking-wider">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                            {line.replace(/^🟢\s*/, '')}
                        </div>
                    );
                }

                if (isSellHeader) {
                    return (
                        <div key={idx} className="pt-2 pb-0.5 font-black text-rose-600 dark:text-rose-400 flex items-center gap-1.5 uppercase text-[11px] sm:text-xs tracking-wider">
                            <span className="w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0" />
                            {line.replace(/^🔴\s*/, '')}
                        </div>
                    );
                }

                if (isLimitHeader) {
                    return (
                        <div key={idx} className="pt-2 pb-0.5 font-black text-amber-600 dark:text-amber-400 flex items-center gap-1.5 uppercase text-[11px] sm:text-xs tracking-wider">
                            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                            {line.replace(/^🟡\s*/, '')}
                        </div>
                    );
                }

                if (isAlignmentHeader) {
                    return (
                        <div key={idx} className="pt-2 pb-0.5 font-black text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5 uppercase text-[11px] sm:text-xs tracking-wider">
                            <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 shrink-0" />
                            {line.replace(/^📊\s*/, '')}
                        </div>
                    );
                }

                const isStructureHeader = line.toLowerCase().includes('market structure detection') || line.startsWith('🔍');
                if (isStructureHeader) {
                    return (
                        <div key={idx} className="pt-2 pb-0.5 font-black text-amber-600 dark:text-amber-400 flex items-center gap-1.5 uppercase text-[11px] sm:text-xs tracking-wider">
                            <Compass size={13} className="text-amber-500 shrink-0" />
                            {line.replace(/^🔍\s*/, '')}
                        </div>
                    );
                }

                // Parse tags like [ENTRY:...], [SL:...], [TP:...], [ZONE:...], [STRUCTURE:...], or inline price patterns
                const renderHighlightedContent = (content: string) => {
                    const parts = content.split(/(\[ENTRY:[^\]]+\]|\[SL:[^\]]+\]|\[TP:[^\]]+\]|\[ZONE:[^\]]+\]|\[TP1:[^\]]+\]|\[TP2:[^\]]+\]|\[STRUCTURE:[^\]]+\])/g);
                    return parts.map((part, pIdx) => {
                        if (part.startsWith('[STRUCTURE:')) {
                            const val = part.replace(/^\[STRUCTURE:/, '').replace(/\]$/, '').trim();
                            return (
                                <span key={pIdx} className="font-mono font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full mx-0.5 inline-flex items-center gap-1">
                                    <Compass size={11} className="shrink-0" />
                                    {val}
                                </span>
                            );
                        }
                        if (part.startsWith('[ENTRY:')) {
                            const val = part.replace(/^\[ENTRY:/, '').replace(/\]$/, '').trim();
                            return (
                                <span key={pIdx} className="font-mono font-bold text-blue-600 dark:text-blue-400 bg-blue-500/10 border border-blue-500/20 px-1.5 py-0.5 rounded mx-0.5 inline-flex items-center">
                                    {val}
                                </span>
                            );
                        }
                        if (part.startsWith('[SL:')) {
                            const val = part.replace(/^\[SL:/, '').replace(/\]$/, '').trim();
                            return (
                                <span key={pIdx} className="font-mono font-bold text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 px-1.5 py-0.5 rounded mx-0.5 inline-flex items-center">
                                    {val}
                                </span>
                            );
                        }
                        if (part.startsWith('[TP:') || part.startsWith('[TP1:') || part.startsWith('[TP2:')) {
                            const val = part.replace(/^\[TP\d*:/, '').replace(/\]$/, '').trim();
                            return (
                                <span key={pIdx} className="font-mono font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded mx-0.5 inline-flex items-center">
                                    {val}
                                </span>
                            );
                        }
                        if (part.startsWith('[ZONE:')) {
                            const val = part.replace(/^\[ZONE:/, '').replace(/\]$/, '').trim();
                            return (
                                <span key={pIdx} className="font-mono font-bold text-purple-600 dark:text-purple-400 bg-purple-500/10 border border-purple-500/20 px-1.5 py-0.5 rounded mx-0.5 inline-flex items-center">
                                    {val}
                                </span>
                            );
                        }

                        // Inline contextual highlighting for untagged text
                        const subParts = part.split(/(Stop Loss(?:\s+at\s+[\d.]+)?|SL(?:\s+at\s+[\d.]+)?|Take Profit\s*\d*(?:\s+at\s+[\d.]+)?|TP\d*(?:\s*:\s*[\d.]+)?|Breakout Zone(?:\s*:\s*[\d.\s-]+)?|Breakdown Zone(?:\s*:\s*[\d.\s-]+)?|Zone(?:\s*:\s*[\d.\s-]+)?|WE BUY|WE SELL|BUY|SELL|Entry(?:\s+Level|\s+at\s+[\d.]+)?)/gi);

                        if (subParts.length <= 1) return part;

                        return (
                            <React.Fragment key={pIdx}>
                                {subParts.map((sub, sIdx) => {
                                    const lower = sub.toLowerCase();
                                    if (lower.startsWith('stop loss') || lower.startsWith('sl')) {
                                        return <span key={sIdx} className="font-bold text-rose-600 dark:text-rose-400">{sub}</span>;
                                    }
                                    if (lower.startsWith('take profit') || lower.startsWith('tp')) {
                                        return <span key={sIdx} className="font-bold text-emerald-600 dark:text-emerald-400">{sub}</span>;
                                    }
                                    if (lower.includes('zone')) {
                                        return <span key={sIdx} className="font-bold text-purple-600 dark:text-purple-400">{sub}</span>;
                                    }
                                    if (lower.includes('buy') || lower.includes('sell') || lower.includes('entry')) {
                                        return <span key={sIdx} className="font-bold text-blue-600 dark:text-blue-400">{sub}</span>;
                                    }
                                    return sub;
                                })}
                            </React.Fragment>
                        );
                    });
                };

                return (
                    <div key={idx} className="flex items-start gap-1.5">
                        <span className="text-slate-400 dark:text-slate-600 select-none shrink-0 mt-0.5">•</span>
                        <div className="flex-1 leading-snug">{renderHighlightedContent(line)}</div>
                    </div>
                );
            })}
        </div>
    );
};

export const StructuralSetupsPage: React.FC<StructuralSetupsPageProps> = ({ onBack, userMetadata, isCTraderLocked }) => {
    // Customizable Instruments State (stored in localStorage)
    const [customInstruments, setCustomInstruments] = useState<InstrumentItem[]>(() => loadUserCustomInstruments());
    const [selectedAsset, setSelectedAsset] = useState<string>(() => {
        const loaded = loadUserCustomInstruments();
        return loaded[0]?.symbol || 'VOLATILITY 75';
    });
    const [isCustomizing, setIsCustomizing] = useState<boolean>(false);
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [autocompleteSuggestion, setAutocompleteSuggestion] = useState<InstrumentItem | null>(null);
    const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
    const [searchNotification, setSearchNotification] = useState<string | null>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    const [selectedConcept, setSelectedConcept] = useState<string | null>('Auto Select');
    const [livePriceItem, setLivePriceItem] = useState<MarketDataItem | null>(null);
    const [derivStatus, setDerivStatus] = useState<DerivConnectionStatus>(() => derivStream.getStatus() || 'STANDBY');
    const [priceFlash, setPriceFlash] = useState<'up' | 'down' | null>(null);
    const [inputPrompt, setInputPrompt] = useState<string>('');
    const [isGenerating, setIsGenerating] = useState<boolean>(false);
    const [isAudioPlaying, setIsAudioPlaying] = useState<boolean>(false);
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [loggedSetups, setLoggedSetups] = useState<Set<string>>(new Set());
    const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
    const [previewModalImg, setPreviewModalImg] = useState<string | null>(null);
    const [showClearConfirm, setShowClearConfirm] = useState<boolean>(false);
    const [rotatingPromptIdx, setRotatingPromptIdx] = useState<number>(0);
    const [isSyncingDeriv, setIsSyncingDeriv] = useState<boolean>(false);
    const [preScanResult, setPreScanResult] = useState<PreAnalysisScanResult | null>(null);
    const [isScanningStructure, setIsScanningStructure] = useState<boolean>(false);
    const [analysisStage, setAnalysisStage] = useState<'idle' | 'scanning_candles' | 'measuring_structure' | 'synthesizing_setup'>('idle');
    const [showPreScanPanel, setShowPreScanPanel] = useState<boolean>(true);

    // Dynamic autocomplete matcher for instrument search
    useEffect(() => {
        if (!searchQuery.trim()) {
            setAutocompleteSuggestion(null);
            return;
        }
        const match = findIntelligentInstrumentMatch(searchQuery);
        setAutocompleteSuggestion(match);
    }, [searchQuery]);

    // Handle selecting and adding an instrument to the user's custom collection
    const handleSelectAndAddInstrument = useCallback((item: InstrumentItem) => {
        setSelectedAsset(item.symbol);
        setCustomInstruments(prev => {
            const exists = prev.some(i => i.symbol === item.symbol);
            if (!exists) {
                const updated = [...prev, item];
                saveUserCustomInstruments(updated);
                return updated;
            }
            return prev;
        });
        setSearchNotification(`Selected ${item.label} (${item.symbol})`);
        setTimeout(() => setSearchNotification(null), 3000);
        setSearchQuery('');
        setAutocompleteSuggestion(null);
        setIsSearchOpen(false);
    }, []);

    // Autocomplete on Enter key press
    const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const target = autocompleteSuggestion || findIntelligentInstrumentMatch(searchQuery);
            if (target) {
                handleSelectAndAddInstrument(target);
            }
        } else if (e.key === 'Escape') {
            setIsSearchOpen(false);
            setSearchQuery('');
            setAutocompleteSuggestion(null);
        }
    };

    // Remove an instrument from customized list
    const handleRemoveInstrument = (symbolToRemove: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setCustomInstruments(prev => {
            if (prev.length <= 1) return prev;
            const updated = prev.filter(i => i.symbol !== symbolToRemove);
            saveUserCustomInstruments(updated);
            if (selectedAsset === symbolToRemove && updated.length > 0) {
                setSelectedAsset(updated[0].symbol);
            }
            return updated;
        });
        setSearchNotification(`Removed ${symbolToRemove} from instruments`);
        setTimeout(() => setSearchNotification(null), 2500);
    };

    // Reset instruments to defaults
    const handleResetInstruments = () => {
        setCustomInstruments(DEFAULT_CUSTOM_INSTRUMENTS);
        saveUserCustomInstruments(DEFAULT_CUSTOM_INSTRUMENTS);
        setSelectedAsset(DEFAULT_CUSTOM_INSTRUMENTS[0].symbol);
        setSearchNotification('Instruments reset to defaults');
        setTimeout(() => setSearchNotification(null), 2500);
        setIsCustomizing(false);
    };
    const [selectedTimeframe, setSelectedTimeframe] = useState<string>(() => {
        try {
            return localStorage.getItem('greyalpha_setup_timeframe') || '5M';
        } catch {
            return '5M';
        }
    });
    const [dataProvider, setDataProvider] = useState<'deriv' | 'ctrader'>(() => {
        try {
            return (localStorage.getItem('greyalpha_setup_data_provider') as 'deriv' | 'ctrader') || 'deriv';
        } catch {
            return 'deriv';
        }
    });
    const [ctraderStatus, setCtraderStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'error'>('disconnected');
    const [l2Depth, setL2Depth] = useState<{ bids: [number, number][]; asks: [number, number][] } | null>(null);
    const [l2Metrics, setL2Metrics] = useState<{ spread?: number; bid?: number; ask?: number } | null>(null);

    const isAdvancedStreamingGranted = Boolean(
        !isCTraderLocked &&
        userMetadata && (
            userMetadata.role === 'admin' ||
            (userMetadata.access?.advancedStreaming ?? userMetadata.access?.premiumUse) === 'granted'
        )
    );
    const [setupsQuota, setSetupsQuota] = useState(() => getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
    useEffect(() => {
        setSetupsQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
    }, [userMetadata]);

    useEffect(() => {
        if (!isAdvancedStreamingGranted && dataProvider === 'ctrader') {
            setDataProvider('deriv');
            setSearchNotification('Level 2 Advanced Streaming restricted by administrator. Switched to Deriv L1.');
            setTimeout(() => setSearchNotification(null), 3000);
        }
    }, [isAdvancedStreamingGranted, dataProvider]);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const ctraderEventSourceRef = useRef<EventSource | null>(null);

    // Persist timeframe preference
    const handleSetTimeframe = (tf: string) => {
        setSelectedTimeframe(tf);
        try {
            localStorage.setItem('greyalpha_setup_timeframe', tf);
        } catch {}
    };

    // Reset stale scan when active instrument or timeframe changes
    useEffect(() => {
        setPreScanResult(null);
    }, [selectedAsset, selectedTimeframe]);

    // Dedicated Pre-Analysis Scan of candle history to current time + Trend & Structure + Historic vs Current measurements
    const handleRunPreScan = useCallback(async () => {
        if (isScanningStructure || isGenerating) return;
        setIsScanningStructure(true);
        setShowPreScanPanel(true);
        try {
            const currentPrice = livePriceItem?.price || 0;
            if (!(currentPrice > 0)) {
                setSearchNotification(`Live price unavailable for ${selectedAsset}. Waiting for verified market feed.`);
                setTimeout(() => setSearchNotification(null), 3500);
                return;
            }
            const scan = await scanMarketStructureBeforeSetup(selectedAsset, currentPrice, selectedTimeframe);
            setPreScanResult(scan);
        } catch (err) {
            console.warn('[StructuralSetupsPage] Pre-analysis scan failed:', err);
        } finally {
            setIsScanningStructure(false);
        }
    }, [selectedAsset, selectedTimeframe, livePriceItem?.price, isScanningStructure, isGenerating]);

    // Persist data provider preference
    const handleSetDataProvider = (provider: 'deriv' | 'ctrader') => {
        if (provider === 'ctrader' && !isAdvancedStreamingGranted) {
            setSearchNotification('Level 2 cTrader streaming is restricted by administrator. Access locked 🔒');
            setTimeout(() => setSearchNotification(null), 3000);
            return;
        }
        setDataProvider(provider);
        try {
            localStorage.setItem('greyalpha_setup_data_provider', provider);
        } catch {}
    };

    // Unified Re-sync action for active data stream (Deriv WS or cTrader L2)
    const handleResyncFeed = () => {
        setIsSyncingDeriv(true);
        if (dataProvider === 'deriv') {
            derivStream.reconnect();
            derivStream.flushAllData();
            const item = derivStream.getLatestPrice(selectedAsset) || findAssetPrice(derivStream.getLatestPrices(), selectedAsset);
            if (item && item.price > 0) {
                setLivePriceItem(item);
                prevPriceRef.current = item.price;
                setPriceFlash('up');
                setTimeout(() => setPriceFlash(null), 800);
            }
        } else {
            // cTrader L2 Re-sync
            if (ctraderEventSourceRef.current) {
                ctraderEventSourceRef.current.close();
                ctraderEventSourceRef.current = null;
            }
            setCtraderStatus('connecting');
            connectCTraderStream();
        }
        setTimeout(() => {
            setIsSyncingDeriv(false);
        }, 1200);
    };

    // Messages history
    const [messages, setMessages] = useState<SetupChatMessage[]>(() => {
        try {
            const saved = localStorage.getItem('greyalpha_structural_setups_chat');
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    return parsed.map((msg: any) => ({
                        ...msg,
                        setup: msg.setup ? normalizeStructuralSetup(msg.setup, msg.setup.asset || msg.activeAsset || 'VOLATILITY 75', msg.setup.livePriceAtCreation || 1000) : undefined
                    }));
                }
            }
        } catch (e) {
            console.warn('[StructuralSetups] Error hydrating cached chat history:', e);
        }

        // Return empty so the clean "Get a trade setup for any instrument" background is shown
        return [];
    });

    // Auto-change suggestion prompt every 5 seconds on empty background
    useEffect(() => {
        if (messages.length > 0) return;
        const timer = setInterval(() => {
            setRotatingPromptIdx((prev) => (prev + 1) % ROTATING_SUGGESTION_PROMPTS.length);
        }, 5000);
        return () => clearInterval(timer);
    }, [messages.length]);

    // Save messages to local storage
    useEffect(() => {
        try {
            if (messages.length === 0) {
                localStorage.removeItem('greyalpha_structural_setups_chat');
            } else {
                localStorage.setItem('greyalpha_structural_setups_chat', JSON.stringify(messages.slice(-25)));
            }
        } catch {}
    }, [messages]);

    const chatEndRef = useRef<HTMLDivElement | null>(null);
    const prevPriceRef = useRef<number>(0);

    // Auto-scroll chat
    const scrollToBottom = () => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    };

    useEffect(() => {
        scrollToBottom();
    }, [messages, isGenerating]);

    // Clean symbol for cTrader mapping
    const cleanSymbol = (raw: string) => {
        let clean = raw.toUpperCase().replace(/[\/\s_-]/g, '');
        if (clean.startsWith('FRX')) clean = clean.substring(3);
        if (clean === 'GOLD') return 'XAUUSD';
        if (clean === 'SILVER') return 'XAGUSD';
        if (clean === 'BITCOIN') return 'BTCUSD';
        if (clean === 'DOWJONES' || clean === 'DOW') return 'US30';
        if (clean === 'NASDAQ') return 'NAS100';
        return clean;
    };

    const fetchCTraderTicksFallback = useCallback(async (activeSymbol: string, targetPrec: number, retried = false) => {
        setCtraderStatus('connecting');
        try {
            let auth = readStoredCTraderAuth();
            if (!retried && auth.token && isCTraderTokenNearExpiry(auth.tokenExpiry) && auth.refreshToken) {
                await refreshCTraderAccessToken();
                auth = readStoredCTraderAuth();
            }
            const token = auth.token;
            const headers: Record<string, string> = {};
            if (token) headers['Authorization'] = `Bearer ${token}`;
            if (auth.refreshToken) headers['X-cTrader-Refresh-Token'] = auth.refreshToken;

            const res = await fetch(`/api/ctrader/ticks?symbol=${activeSymbol}&count=1`, { headers });
            const data = await res.json().catch(() => ({}));
            if (data?.refreshedTokens?.accessToken) {
                persistRefreshedCTraderTokens(data.refreshedTokens);
            }
            if (res.status === 401 && data?.tokenExpired) {
                if (!retried) {
                    const renewed = await refreshCTraderAccessToken(true);
                    if (renewed) {
                        return fetchCTraderTicksFallback(activeSymbol, targetPrec, true);
                    }
                }
                clearStoredCTraderTokens();
            } else if (res.ok && data && (data.bid || data.ask || data.price)) {
                const bid = data.bid;
                const ask = data.ask;
                const price = (bid && ask) ? (bid + ask) / 2 : (bid || ask || data.price);
                const formattedPrice = parseFloat(price.toFixed(targetPrec));
                setLivePriceItem({
                    symbol: selectedAsset,
                    price: formattedPrice,
                    bid: bid ? parseFloat(bid.toFixed(targetPrec)) : undefined,
                    ask: ask ? parseFloat(ask.toFixed(targetPrec)) : undefined,
                    change: data.change || 0,
                    changePercent: data.changePercent || 0,
                    source: 'cTrader L2'
                } as any);
                if (bid && ask) {
                    setL2Metrics({ bid, ask, spread: parseFloat(Math.abs(ask - bid).toFixed(targetPrec)) });
                }
                setCtraderStatus('connected');
                return;
            }
        } catch (e) {
            console.warn('[cTrader L2] Fallback fetch notice:', e);
        }

        // cTrader API not authorized or unavailable — never seed fake baseline prices or spoof connected status
        setCtraderStatus('disconnected');
    }, [selectedAsset]);

    const connectCTraderStream = useCallback((attemptedRefresh = false) => {
        const auth = readStoredCTraderAuth();
        const token = auth.token;
        const accountId = auth.accountId;
        const environment = auth.environment || 'demo';
        const activeSymbol = cleanSymbol(selectedAsset);
        const targetPrec = getPrecisionForSymbol(selectedAsset);

        if (ctraderEventSourceRef.current) {
            ctraderEventSourceRef.current.close();
            ctraderEventSourceRef.current = null;
        }

        if (token && accountId) {
            setCtraderStatus('connecting');
            const url = new URL('/api/ctrader/stream', window.location.origin);
            url.searchParams.set('token', token);
            url.searchParams.set('accountId', accountId);
            url.searchParams.set('environment', environment);
            url.searchParams.set('symbols', activeSymbol);
            if (auth.refreshToken) url.searchParams.set('refreshToken', auth.refreshToken);
            if (auth.clientId) url.searchParams.set('clientId', auth.clientId);
            if (auth.clientSecret) url.searchParams.set('clientSecret', auth.clientSecret);

            const es = new EventSource(url.toString());
            ctraderEventSourceRef.current = es;

            es.onopen = () => {
                setCtraderStatus('connected');
            };

            es.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    if (data?.refreshedTokens?.accessToken) {
                        persistRefreshedCTraderTokens(data.refreshedTokens);
                    }
                    if (data.type === 'connected') {
                        setCtraderStatus('connected');
                    } else if (data.type === 'spot' && data.data) {
                        const spotData = data.data;
                        const bid = spotData.bidDecimal !== undefined ? spotData.bidDecimal : (spotData.bid ? spotData.bid / 100000 : undefined);
                        const ask = spotData.askDecimal !== undefined ? spotData.askDecimal : (spotData.ask ? spotData.ask / 100000 : undefined);
                        const spotPrice = (bid && ask) ? (bid + ask) / 2 : (bid || ask || spotData.price);
                        
                        if (spotPrice && !isNaN(spotPrice) && spotPrice > 0) {
                            const formattedPrice = parseFloat(spotPrice.toFixed(targetPrec));
                            if (prevPriceRef.current > 0 && formattedPrice !== prevPriceRef.current) {
                                setPriceFlash(formattedPrice > prevPriceRef.current ? 'up' : 'down');
                                setTimeout(() => setPriceFlash(null), 800);
                            }
                            prevPriceRef.current = formattedPrice;
                            setLivePriceItem({
                                symbol: selectedAsset,
                                price: formattedPrice,
                                bid: bid ? parseFloat(bid.toFixed(targetPrec)) : undefined,
                                ask: ask ? parseFloat(ask.toFixed(targetPrec)) : undefined,
                                change: 0,
                                changePercent: 0,
                                source: 'cTrader Level 2'
                            } as any);
                            if (bid && ask) {
                                setL2Metrics({ bid, ask, spread: parseFloat(Math.abs(ask - bid).toFixed(targetPrec)) });
                            }
                        }
                    } else if (data.type === 'depth' && data.data) {
                        setL2Depth({
                            bids: data.data.bids || [],
                            asks: data.data.asks || []
                        });
                    } else if (data.type === 'error') {
                        const errStr = String(data.error || '');
                        const isAuthErr = Boolean(
                            data.needsAuth ||
                            data.tokenExpired ||
                            errStr.includes('CH_ACCESS_TOKEN_INVALID') ||
                            errStr.includes('Access token expired')
                        );
                        if (isAuthErr) {
                            es.close();
                            if (!attemptedRefresh) {
                                refreshCTraderAccessToken(true).then((renewed) => {
                                    if (renewed) {
                                        connectCTraderStream(true);
                                    } else {
                                        clearStoredCTraderTokens();
                                        setCtraderStatus('error');
                                    }
                                });
                                return;
                            }
                            clearStoredCTraderTokens();
                            setCtraderStatus('error');
                        }
                    }
                } catch (err) {
                    console.error('[cTrader L2] Parse error:', err);
                }
            };

            es.onerror = () => {
                setCtraderStatus('error');
                es.close();
                fetchCTraderTicksFallback(activeSymbol, targetPrec);
            };
        } else {
            fetchCTraderTicksFallback(activeSymbol, targetPrec);
        }
    }, [selectedAsset, fetchCTraderTicksFallback]);

    // Connect to active data provider (Deriv WebSocket or cTrader L2)
    useEffect(() => {
        if (dataProvider === 'deriv') {
            if (ctraderEventSourceRef.current) {
                ctraderEventSourceRef.current.close();
                ctraderEventSourceRef.current = null;
            }
            derivStream.startStream();
            setDerivStatus(derivStream.getStatus());

            const unsubStatus = derivStream.onStatusChange((status) => {
                setDerivStatus(status);
            });

            // Initial live price only (never seed static fallbacks)
            const initial = derivStream.getLatestPrice(selectedAsset) || 
                findAssetPrice(derivStream.getLatestPrices(), selectedAsset) ||
                null;

            if (initial) {
                setLivePriceItem(initial);
                prevPriceRef.current = initial.price;
            }

            // Subscribe to live tick stream for this specific asset
            const unsubTick = derivStream.subscribeSingle(selectedAsset, (item) => {
                if (item && item.price > 0) {
                    if (prevPriceRef.current > 0 && item.price !== prevPriceRef.current) {
                        setPriceFlash(item.price > prevPriceRef.current ? 'up' : 'down');
                        setTimeout(() => setPriceFlash(null), 800);
                    }
                    prevPriceRef.current = item.price;
                    setLivePriceItem(item);
                }
            });

            return () => {
                unsubStatus();
                unsubTick();
            };
        } else {
            // Connect to cTrader L2 Stream
            connectCTraderStream();
            return () => {
                if (ctraderEventSourceRef.current) {
                    ctraderEventSourceRef.current.close();
                    ctraderEventSourceRef.current = null;
                }
            };
        }
    }, [selectedAsset, dataProvider, connectCTraderStream]);

    // Handle Image Uploads (Up to 5 images)
    const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || files.length === 0) return;

        const remainingSlots = 5 - attachedImages.length;
        if (remainingSlots <= 0) {
            alert('Maximum 5 images allowed per setup inquiry.');
            return;
        }

        const selectedFiles = Array.from(files).slice(0, remainingSlots);

        selectedFiles.forEach(file => {
            const reader = new FileReader();
            reader.onload = (event) => {
                const dataUrl = event.target?.result as string;
                if (!dataUrl) return;

                const isHeic = file.name.toLowerCase().endsWith('.heic') || file.name.toLowerCase().endsWith('.heif');
                const mimeType = isHeic ? 'image/heic' : (file.type || 'image/jpeg');
                const base64Data = dataUrl.split(',')[1];

                const newImg: AttachedImage = {
                    id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    url: dataUrl,
                    data: base64Data,
                    mimeType,
                    name: file.name
                };

                setAttachedImages(prev => [...prev.slice(0, 4), newImg]);
            };
            reader.readAsDataURL(file);
        });

        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };

    const handleRemoveImage = (id: string) => {
        setAttachedImages(prev => prev.filter(img => img.id !== id));
    };

    // Handle pasting images directly into the message bar / form
    const handlePaste = (e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items;
        if (!items) return;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.type.indexOf('image') !== -1) {
                e.preventDefault();
                const file = item.getAsFile();
                if (file) {
                    if (attachedImages.length >= 5) {
                        return;
                    }
                    const reader = new FileReader();
                    reader.onload = (event) => {
                        const dataUrl = event.target?.result as string;
                        if (!dataUrl) return;
                        const mimeType = file.type || 'image/png';
                        const base64Data = dataUrl.includes('base64,') ? dataUrl.split('base64,')[1] : dataUrl;
                        const newImg: AttachedImage = {
                            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                            url: dataUrl,
                            data: base64Data,
                            mimeType,
                            name: file.name || `Pasted Chart ${attachedImages.length + 1}`
                        };
                        setAttachedImages(prev => prev.length < 5 ? [...prev, newImg] : prev);
                    };
                    reader.readAsDataURL(file);
                }
            }
        }
    };

    // Handle user prompt submit
    const handleSubmit = async (textToSend?: string) => {
        const query = (textToSend || inputPrompt).trim();
        if ((!query && attachedImages.length === 0) || isGenerating) return;

        const quotaCheck = checkCanUseAi(userMetadata?.uid, 'setups', userMetadata);
        if (!quotaCheck.allowed) {
            setMessages(prev => [...prev, {
                id: `quota_${Date.now()}`,
                sender: 'assistant',
                text: `🔒 ${quotaCheck.reason || 'Daily AI Limit Reached: Structural Setups AI Scanner is capped at 1 request per day.'}`,
                timestamp: Date.now(),
                activeAsset: selectedAsset
            }]);
            return;
        }

        const effectivePrompt = query || `Analyze the uploaded chart screenshot(s) and formulate a dual structural setup for ${selectedAsset}`;
        const imagesPayload = attachedImages.map(img => ({ mimeType: img.mimeType, data: img.data }));
        const imagePreviews = attachedImages.map(img => img.url);

        setInputPrompt('');
        setAttachedImages([]);

        // 1. Add user message
        const userMsgId = `user_${Date.now()}`;
        const userMsg: SetupChatMessage = {
            id: userMsgId,
            sender: 'user',
            text: effectivePrompt,
            timestamp: Date.now(),
            activeAsset: selectedAsset,
            images: imagePreviews.length > 0 ? imagePreviews : undefined
        };

        setMessages(prev => [...prev, userMsg]);
        setIsGenerating(true);
        setAnalysisStage('scanning_candles');

        try {
            await recordAiUsage(userMetadata?.uid, 'setups', userMetadata);
            setSetupsQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
            const currentPrice = livePriceItem?.price || 0;
            const result = await generateStructuralMarketSetup(
                effectivePrompt, 
                selectedAsset, 
                currentPrice, 
                selectedConcept || undefined,
                imagesPayload,
                selectedTimeframe,
                preScanResult,
                (stage, scan) => {
                    setAnalysisStage(stage);
                    if (scan) {
                        setPreScanResult(scan);
                        setShowPreScanPanel(true);
                    }
                }
            );

            if (result.scanResult) {
                setPreScanResult(result.scanResult);
            }

            const assistantMsg: SetupChatMessage = {
                id: `asst_${Date.now()}`,
                sender: 'assistant',
                text: result.text,
                timestamp: Date.now(),
                setup: result.setup,
                activeAsset: result.setup.asset
            };

            setMessages(prev => [...prev, assistantMsg]);
            if (result.setup.asset !== selectedAsset && normalizeSymbolKey(result.setup.asset) !== normalizeSymbolKey(selectedAsset)) {
                setSelectedAsset(result.setup.asset);
            }
        } catch (err) {
            console.error('[StructuralSetupsPage] Error generating setup:', err);
            const fallbackPrice = livePriceItem?.price || 0;
            if (!(fallbackPrice > 0)) {
                const errorMsg: SetupChatMessage = {
                    id: `asst_${Date.now()}`,
                    sender: 'assistant',
                    text: `Unable to generate a setup for ${selectedAsset} because a live market price is currently unavailable.`,
                    timestamp: Date.now(),
                    activeAsset: selectedAsset
                };
                setMessages(prev => [...prev, errorMsg]);
                return;
            }
            const fallbackSetup = generateStructuralFallbackSetup(
                selectedAsset,
                fallbackPrice,
                undefined,
                selectedConcept || undefined,
                selectedTimeframe,
                preScanResult?.quantStructure
            );
            const errorMsg: SetupChatMessage = {
                id: `asst_${Date.now()}`,
                sender: 'assistant',
                text: `Generated deterministic structural setup for ${selectedAsset} anchored to available market structure levels:`,
                timestamp: Date.now(),
                setup: fallbackSetup,
                activeAsset: selectedAsset
            };
            setMessages(prev => [...prev, errorMsg]);
        } finally {
            setIsGenerating(false);
            setAnalysisStage('idle');
        }
    };

    // Copy formatted ticket for broker
    const handleCopyTicket = (scenario: SetupScenarioPlan, asset: string) => {
        const ticket = `=== GREYALPHA STRUCTURAL TRADE TICKET ===
Instrument: ${asset}
Scenario: ${scenario.name} (${scenario.role})
Order Type: ${scenario.orderType}
Entry Level: ${scenario.limitEntryPrice}
Stop Loss: ${scenario.stopLoss}
Take Profit 1: ${scenario.takeProfit1}
Take Profit 2: ${scenario.takeProfit2}
Take Profit 3: ${scenario.takeProfit3}
Risk/Reward: 1:${scenario.riskRewardRatio}
Trigger: ${scenario.limitActivationCondition}
Invalidation: ${scenario.invalidationCondition}
Created: ${new Date().toUTCString()}`;

        navigator.clipboard.writeText(ticket);
        setCopiedId(scenario.id);
        setTimeout(() => setCopiedId(null), 2500);
    };

    // Copy entire Dual + Plan B Playbook
    const handleCopyFullPlaybook = (setup: StructuralSetup) => {
        const safe = normalizeStructuralSetup(setup, setup.asset, livePriceItem?.price || setup.livePriceAtCreation || 1000);
        const buy = safe.buySetup;
        const sell = safe.sellSetup;
        const limit = safe.contingencyLimitSetup;
        const prec = getPrecisionForSymbol(safe.asset);
        const activeP = (livePriceItem?.price || safe.livePriceAtCreation || 1000).toFixed(prec);

        const playbook = `=== GREYALPHA COMPLETE DUAL STRUCTURAL PLAYBOOK ===
Instrument: ${safe.asset} (Live: ${activeP})
Timeframe: ${safe.timeframeSelected || selectedTimeframe} Execution Precision
Methodology: ${safe.conceptApplied || 'Price Action / Supply & Demand'}

🟢 BUY-SIDE SETUP (Break Above Trigger):
• Rule: At current price (${activeP}), if price breaks above ${buy.zoneRange || buy.limitEntryPrice}, WE BUY with SL at ${buy.stopLoss} and TP1 at ${buy.takeProfit1}, TP2 at ${buy.takeProfit2}.
• Breakout Trigger Level: ${buy.limitEntryPrice} (Zone: ${buy.zoneRange || buy.limitEntryPrice})
• Stop Loss: ${buy.stopLoss}
• Take Profit 1: ${buy.takeProfit1} | TP2: ${buy.takeProfit2} (TP3: ${buy.takeProfit3})
• Risk/Reward: 1:${buy.riskRewardRatio}
• Invalidation: ${buy.invalidationCondition}

🔴 SELL-SIDE SETUP (Break Below Trigger):
• Rule: At current price (${activeP}), if price breaks below ${sell.zoneRange || sell.limitEntryPrice}, WE SELL with SL at ${sell.stopLoss} and TP1 at ${sell.takeProfit1}, TP2 at ${sell.takeProfit2}.
• Breakdown Trigger Level: ${sell.limitEntryPrice} (Zone: ${sell.zoneRange || sell.limitEntryPrice})
• Stop Loss: ${sell.stopLoss}
• Take Profit 1: ${sell.takeProfit1} | TP2: ${sell.takeProfit2} (TP3: ${sell.takeProfit3})
• Risk/Reward: 1:${sell.riskRewardRatio}
• Invalidation: ${sell.invalidationCondition}

🟡 PLAN B: CONTINGENCY LIMIT ORDER SETUP:
• Pending Order: ${limit.orderType} resting at ${limit.limitEntryPrice} (Zone: ${limit.zoneRange || limit.limitEntryPrice})
• Stop Loss: ${limit.stopLoss}
• Take Profit 1: ${limit.takeProfit1} | TP2: ${limit.takeProfit2}
• Risk/Reward: 1:${limit.riskRewardRatio}
• When to Deploy: ${limit.triggerCondition || limit.limitActivationCondition}

Generated: ${new Date().toUTCString()}`;

        navigator.clipboard.writeText(playbook);
        setCopiedId(safe.id + '_all');
        setTimeout(() => setCopiedId(null), 2500);
    };

    // Log setup to journal
    const handleLogToJournal = async (scenario: SetupScenarioPlan, asset: string) => {
        try {
            await logTrade({
                asset,
                direction: scenario.orderType.includes('BUY') ? 'BUY' : 'SELL',
                entryPrice: scenario.limitEntryPrice,
                stopLoss: scenario.stopLoss,
                takeProfit: scenario.takeProfit2,
                status: 'Open',
                notes: `[Structural Desk ${scenario.role}] ${scenario.name} - ${scenario.orderType} @ ${scenario.limitEntryPrice}. Trigger: ${scenario.limitActivationCondition}`,
                rrRatio: `1:${scenario.riskRewardRatio}`,
                isLimitOrder: scenario.orderType.includes('LIMIT')
            } as any);

            setLoggedSetups(prev => new Set(prev).add(scenario.id));
        } catch (e) {
            console.error('Failed to log trade setup to journal:', e);
        }
    };

    // Read setup aloud
    const handleAudioPlayback = async (setup: StructuralSetup) => {
        if (isAudioPlaying) {
            stopAudio();
            setIsAudioPlaying(false);
            return;
        }

        const safe = normalizeStructuralSetup(setup, setup?.asset || 'VOLATILITY 75', setup?.livePriceAtCreation || 1000);
        const buy = safe.buySetup;
        const sell = safe.sellSetup;
        const limit = safe.contingencyLimitSetup;
        const currentP = (livePriceItem?.price || safe.livePriceAtCreation || 1000).toFixed(getPrecisionForSymbol(safe.asset));

        const script = `Complete dual structural trade setup for ${safe.asset} at current price ${currentP}. Buy-side setup: if price breaks above ${buy.limitEntryPrice}, we buy with stop loss ${buy.stopLoss}, take profit 1 at ${buy.takeProfit1}, and take profit 2 at ${buy.takeProfit2}. Sell-side setup: if price breaks below ${sell.limitEntryPrice}, we sell with stop loss ${sell.stopLoss}, take profit 1 at ${sell.takeProfit1}, and take profit 2 at ${sell.takeProfit2}. Plan B contingency limit order: resting ${limit.orderType} at ${limit.limitEntryPrice}.`;
        
        setIsAudioPlaying(true);
        await generateAndPlayAudio(script, () => setIsAudioPlaying(false));
    };

    const handleClearChat = () => {
        setMessages([]);
        try {
            localStorage.removeItem('greyalpha_structural_setups_chat');
        } catch {}
        setShowClearConfirm(false);
    };

    const prec = getPrecisionForSymbol(selectedAsset);

    return (
        <div className="min-h-screen bg-slate-50/20 dark:bg-[#070b14]/50 text-slate-800 dark:text-slate-200 font-sans flex flex-col transition-colors duration-300 pb-28 md:pb-16 backdrop-blur-xl">
            {/* Top Navigation Bar */}
            <div className="sticky top-0 z-[120] bg-white/70 dark:bg-slate-900/70 backdrop-blur-xl border-b border-slate-200/80 dark:border-slate-800/80 px-2.5 py-2 sm:px-6 sm:py-3">
                <div className="w-full max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-4">
                    <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                        <button 
                            onClick={onBack}
                            className="p-1.5 sm:p-2 rounded-xl text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-all flex items-center gap-1.5 text-xs font-bold"
                            aria-label="Back to dashboard"
                        >
                            <ArrowLeft size={16} />
                            <span className="hidden sm:inline">Back</span>
                        </button>
                        <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />
                        <div>
                            <div className="flex items-center gap-2">
                                <h1 className="text-sm sm:text-lg font-black tracking-tight text-slate-900 dark:text-white uppercase">
                                    Structural <span className="text-emerald-500">Setup Desk</span>
                                </h1>
                                <span className="text-[10px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full hidden sm:inline-block">
                                    Dual Scenarios (Plan A & B)
                                </span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:block">
                                Multi-timeframe structure, custom strategies & multi-image vision analysis
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
                        <div className="flex items-center gap-1.5 sm:gap-2.5 overflow-x-auto no-scrollbar min-w-0">
                        {setupsQuota.isAdmin || setupsQuota.isUnlimited ? (
                            <span className="text-[10px] font-mono px-2 py-1 rounded-xl bg-emerald-500/10 text-emerald-500 font-bold border border-emerald-500/20 shrink-0 whitespace-nowrap">
                                {setupsQuota.tierLabel}
                            </span>
                        ) : (
                            <span className={`text-[10px] font-mono px-2 py-1 rounded-xl font-bold border shrink-0 whitespace-nowrap ${
                                setupsQuota.setups >= setupsQuota.maxPerService
                                    ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                                    : 'bg-blue-500/10 text-blue-500 border-blue-500/20'
                            }`}>
                                AI: {setupsQuota.setups}/{setupsQuota.maxPerService} used
                            </span>
                        )}
                        {/* Data Provider Switcher (Deriv L1 vs cTrader L2) */}
                        <div className="flex items-center bg-slate-100 dark:bg-slate-800/80 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700/60 shadow-xs shrink-0">
                            <button
                                onClick={() => handleSetDataProvider('deriv')}
                                className={`px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                                    dataProvider === 'deriv'
                                        ? 'bg-emerald-500 text-white shadow-xs'
                                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                }`}
                                title="Use Deriv WebSocket continuous tick stream (L1)"
                            >
                                <Zap size={11} />
                                <span className="hidden sm:inline">Deriv L1</span>
                                <span className="sm:hidden">Deriv</span>
                            </button>
                            <button
                                onClick={() => handleSetDataProvider('ctrader')}
                                className={`px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                                    !isAdvancedStreamingGranted
                                        ? 'opacity-50 cursor-not-allowed bg-slate-200 dark:bg-slate-800 text-slate-400'
                                        : dataProvider === 'ctrader'
                                        ? 'bg-blue-600 text-white shadow-xs'
                                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                }`}
                                title={!isAdvancedStreamingGranted ? "Locked: cTrader L2 Advanced Streaming restricted by administrator 🔒" : "Use cTrader Open API Level 2 Order Book & Depth data"}
                            >
                                <Layers size={11} />
                                <span className="hidden sm:inline">cTrader L2 {!isAdvancedStreamingGranted ? '🔒' : ''}</span>
                                <span className="sm:hidden">cTrader {!isAdvancedStreamingGranted ? '🔒' : ''}</span>
                            </button>
                        </div>

                        {/* Unified Live status & Re-sync Toggle Action */}
                        <button
                            onClick={handleResyncFeed}
                            disabled={isSyncingDeriv}
                            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700/60 text-xs transition-all cursor-pointer group active:scale-95 shadow-xs shrink-0 whitespace-nowrap"
                            title={`Click to re-sync & reconnect ${dataProvider === 'deriv' ? 'Deriv WebSocket' : 'cTrader L2 stream'}`}
                        >
                            <RefreshCw size={13} className={`text-emerald-500 transition-transform ${
                                isSyncingDeriv ? 'animate-spin text-blue-500' : 'group-hover:rotate-180 duration-500'
                            }`} />
                            <span className="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-300 hidden md:inline">
                                {isSyncingDeriv 
                                    ? 'Re-syncing Feed...' 
                                    : dataProvider === 'deriv'
                                    ? `Deriv WS: ${derivStatus === 'STREAMING' ? 'Live' : 'Standby'}`
                                    : `cTrader L2: ${ctraderStatus === 'connected' ? 'Live' : ctraderStatus === 'connecting' ? 'Connecting' : 'Disconnected'}`}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-300 md:hidden">
                                {isSyncingDeriv ? 'Sync...' : 'Sync'}
                            </span>
                            <span className={`w-2 h-2 rounded-full ${
                                (dataProvider === 'deriv' ? derivStatus === 'STREAMING' : ctraderStatus === 'connected')
                                    ? 'bg-emerald-500 animate-pulse'
                                    : 'bg-amber-500'
                            }`} />
                        </button>

                        {/* Clear History Button */}
                        <button
                            onClick={handleClearChat}
                            className="px-2.5 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/30 transition-all text-xs font-bold flex items-center gap-1 cursor-pointer active:scale-95 shadow-xs shrink-0 whitespace-nowrap"
                            title="Clear conversation & setups history"
                        >
                            <Trash2 size={14} />
                            <span className="hidden sm:inline">Clear History</span>
                        </button>
                        </div>

                        <FullscreenToggleButton />
                        <ThemeToggleButton />
                    </div>
                </div>
            </div>

            <div className="w-full max-w-7xl mx-auto p-2.5 sm:p-5 lg:px-8 flex-grow flex flex-col gap-3 sm:gap-5">
                {/* Real-Time Deriv Asset Monitor & Quick Selector */}
                <div className="relative z-30 bg-white/80 dark:bg-slate-900/60 backdrop-blur-md rounded-2xl border border-slate-200/80 dark:border-slate-800/80 p-3 sm:p-4 shadow-sm">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        {/* Active Asset Info Box */}
                        <div className="flex items-center gap-4">
                            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-emerald-500/20 to-teal-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-500 font-black text-lg">
                                <Layers size={22} />
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <span className="text-xs font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
                                        Active Instrument
                                    </span>
                                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                        dataProvider === 'ctrader'
                                            ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
                                            : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                                    }`}>
                                        {dataProvider === 'ctrader' ? 'cTrader Level 2 Depth Active' : 'Deriv WebSocket Live'}
                                    </span>
                                </div>
                                <div className="flex items-baseline gap-3">
                                    <h2 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                                        {selectedAsset}
                                    </h2>
                                    <div className={`font-mono text-xl sm:text-2xl font-black transition-colors duration-300 ${
                                        priceFlash === 'up' 
                                            ? 'text-emerald-500 scale-105' 
                                            : priceFlash === 'down' 
                                            ? 'text-rose-500 scale-105' 
                                            : 'text-slate-900 dark:text-cyan-300'
                                    }`}>
                                        {livePriceItem?.price ? livePriceItem.price.toFixed(prec) : 'Connecting...'}
                                    </div>
                                    {livePriceItem && (
                                        <div className={`text-xs font-mono font-bold flex items-center gap-0.5 ${
                                            (livePriceItem.change || 0) >= 0 ? 'text-emerald-500' : 'text-rose-500'
                                        }`}>
                                            {(livePriceItem.change || 0) >= 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                                            <span>{livePriceItem.changePercent ? `${livePriceItem.changePercent.toFixed(2)}%` : '0.00%'}</span>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Quick Quote metrics & Level 2 Depth summary */}
                        <div className="flex items-center gap-3 overflow-x-auto pb-1 sm:pb-0">
                            {livePriceItem?.bid !== undefined && (
                                <div className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-800 text-center shrink-0">
                                    <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest block">Bid</span>
                                    <span className="font-mono text-xs font-bold text-slate-700 dark:text-slate-300">{livePriceItem.bid.toFixed(prec)}</span>
                                </div>
                            )}
                            {livePriceItem?.ask !== undefined && (
                                <div className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-800 text-center shrink-0">
                                    <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest block">Ask</span>
                                    <span className="font-mono text-xs font-bold text-slate-700 dark:text-slate-300">{livePriceItem.ask.toFixed(prec)}</span>
                                </div>
                            )}
                            {l2Metrics?.spread !== undefined && (
                                <div className="px-3 py-1.5 rounded-xl bg-blue-500/10 dark:bg-blue-900/30 border border-blue-500/30 text-center shrink-0">
                                    <span className="text-[9px] font-bold text-blue-500 dark:text-blue-300 uppercase tracking-widest block">L2 Spread</span>
                                    <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-300">{l2Metrics.spread.toFixed(prec)}</span>
                                </div>
                            )}
                            {l2Depth && (l2Depth.bids.length > 0 || l2Depth.asks.length > 0) && (
                                <div className="px-3 py-1.5 rounded-xl bg-purple-500/10 dark:bg-purple-900/30 border border-purple-500/30 text-center shrink-0 hidden md:block">
                                    <span className="text-[9px] font-bold text-purple-500 dark:text-purple-300 uppercase tracking-widest block">L2 Depth Nodes</span>
                                    <span className="font-mono text-xs font-bold text-purple-600 dark:text-purple-300">
                                        B: {l2Depth.bids.length} | A: {l2Depth.asks.length}
                                    </span>
                                </div>
                            )}
                            <button
                                onClick={handleRunPreScan}
                                disabled={isScanningStructure || isGenerating}
                                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 font-bold text-xs flex items-center gap-1.5 transition-all shrink-0 cursor-pointer whitespace-nowrap"
                                title="Fetch candle history to current time, scan trend & structure, and measure current vs historic price"
                            >
                                <Activity size={14} className={isScanningStructure ? 'animate-spin text-emerald-500' : 'text-emerald-500'} />
                                <span>{isScanningStructure ? 'Scanning...' : 'Scan Structure'}</span>
                            </button>
                            <button
                                onClick={() => handleSubmit(`Generate a complete full Buy and Sell setup at current price with Plan B limit contingency for ${selectedAsset} using ${selectedConcept === 'Auto Select' ? 'AI Auto-Selected Strategy' : selectedConcept || 'market structure'}`)}
                                disabled={isGenerating}
                                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-2 shadow-md shadow-emerald-500/20 transition-all shrink-0 ml-auto sm:ml-0 cursor-pointer whitespace-nowrap"
                            >
                                <Zap size={14} className={isGenerating ? 'animate-spin' : ''} />
                                <span>Get Full Buy & Sell Setup for {selectedAsset}</span>
                            </button>
                        </div>
                    </div>

                    {/* Customizable Instruments Bar & Intelligent Search */}
                    <div className="mt-4 pt-3 border-t border-slate-200/60 dark:border-slate-800/60 flex flex-col gap-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 shrink-0">
                                    Instruments:
                                </span>
                                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                                    {customInstruments.length} Active
                                </span>
                            </div>

                            {/* Intelligent Search Input & Controls */}
                            <div className="flex items-center gap-2 w-full sm:w-auto">
                                <div className="relative flex-1 sm:w-72">
                                    <div className="relative flex items-center">
                                        <Search size={13} className="absolute left-2.5 text-slate-400 pointer-events-none" />
                                        <input
                                            ref={searchInputRef}
                                            type="text"
                                            value={searchQuery}
                                            onChange={(e) => setSearchQuery(e.target.value)}
                                            onKeyDown={handleSearchKeyDown}
                                            onFocus={() => setIsSearchOpen(true)}
                                            placeholder="Search (e.g. gold, us30, uj, boom, nas)..."
                                            className="w-full pl-7 pr-16 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 focus:border-emerald-500 focus:bg-white dark:focus:bg-slate-900 rounded-xl outline-none font-medium text-slate-800 dark:text-slate-200 transition-all placeholder:text-slate-400 placeholder:text-[11px]"
                                        />
                                        {autocompleteSuggestion && searchQuery && (
                                            <span 
                                                onClick={() => handleSelectAndAddInstrument(autocompleteSuggestion)}
                                                className="absolute right-2 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-500 text-[9px] font-mono font-bold cursor-pointer hover:bg-emerald-500 hover:text-white transition-all flex items-center gap-0.5"
                                                title="Press Enter or click to autocomplete"
                                            >
                                                <span>↵ Enter</span>
                                            </span>
                                        )}
                                    </div>

                                    {/* Autocomplete Suggestion Dropdown */}
                                    <AnimatePresence>
                                        {isSearchOpen && searchQuery.trim() && (
                                            <motion.div
                                                initial={{ opacity: 0, y: 4 }}
                                                animate={{ opacity: 1, y: 0 }}
                                                exit={{ opacity: 0, y: 4 }}
                                                className="absolute left-0 right-0 top-full mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-2 z-50 flex flex-col gap-1 max-h-56 overflow-y-auto"
                                            >
                                                {autocompleteSuggestion && (
                                                    <div className="p-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-between">
                                                        <div className="flex items-center gap-2">
                                                            <Sparkles size={13} className="text-emerald-500" />
                                                            <div className="text-left">
                                                                <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 block leading-tight">
                                                                    {autocompleteSuggestion.label}
                                                                </span>
                                                                <span className="text-[9px] font-mono text-slate-400">
                                                                    {autocompleteSuggestion.symbol} • {autocompleteSuggestion.category}
                                                                </span>
                                                            </div>
                                                        </div>
                                                        <button
                                                            onClick={() => handleSelectAndAddInstrument(autocompleteSuggestion)}
                                                            className="px-2 py-1 bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg text-[10px] font-bold shadow-xs cursor-pointer flex items-center gap-1"
                                                        >
                                                            <span>↵ Enter</span>
                                                        </button>
                                                    </div>
                                                )}

                                                <div className="px-1.5 pt-1 text-[9px] font-bold text-slate-400 uppercase tracking-wider">
                                                    Matched Instruments:
                                                </div>
                                                {searchInstrumentSuggestions(searchQuery, 6).map((item) => {
                                                    const isSelected = selectedAsset === item.symbol;
                                                    return (
                                                        <button
                                                            key={item.symbol}
                                                            onClick={() => handleSelectAndAddInstrument(item)}
                                                            className={`flex items-center justify-between p-2 rounded-xl text-left transition-all cursor-pointer ${
                                                                isSelected 
                                                                    ? 'bg-emerald-500/10 text-emerald-500 font-bold' 
                                                                    : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                                                            }`}
                                                        >
                                                            <div>
                                                                <span className="text-xs font-bold block">{item.label}</span>
                                                                <span className="text-[9px] text-slate-400 font-mono">{item.symbol} • {item.category}</span>
                                                            </div>
                                                            <div className="flex items-center gap-1 text-[10px] text-emerald-500 font-bold">
                                                                <span>Select</span>
                                                                <ArrowRight size={11} />
                                                            </div>
                                                        </button>
                                                    );
                                                })}
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                </div>

                                <button
                                    onClick={() => setIsCustomizing(prev => !prev)}
                                    className={`p-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center gap-1 shrink-0 ${
                                        isCustomizing
                                            ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200'
                                    }`}
                                    title={isCustomizing ? 'Done customizing' : 'Customize instruments (add/remove)'}
                                >
                                    <SlidersHorizontal size={13} />
                                    <span className="hidden md:inline">{isCustomizing ? 'Done' : 'Customize'}</span>
                                </button>

                                {isCustomizing && (
                                    <button
                                        onClick={handleResetInstruments}
                                        className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-rose-500 border border-slate-200 dark:border-slate-700 text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                                        title="Reset instruments to default catalog"
                                    >
                                        <RotateCcw size={13} />
                                        <span className="hidden md:inline">Reset</span>
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Search / Add Notification */}
                        {searchNotification && (
                            <div className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg flex items-center gap-1.5">
                                <Check size={11} />
                                <span>{searchNotification}</span>
                            </div>
                        )}

                        {/* Customizable Instrument Chips List */}
                        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
                            {customInstruments.map((asset) => {
                                const isSelected = selectedAsset === asset.symbol;
                                return (
                                    <div
                                        key={asset.symbol}
                                        className="relative group shrink-0"
                                    >
                                        <button
                                            onClick={() => setSelectedAsset(asset.symbol)}
                                            className={`px-3 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 ${
                                                isSelected
                                                    ? 'bg-emerald-500 text-white shadow-sm'
                                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                                            }`}
                                        >
                                            <span>{asset.label}</span>
                                            {isCustomizing && customInstruments.length > 1 && (
                                                <span
                                                    onClick={(e) => handleRemoveInstrument(asset.symbol, e)}
                                                    className="w-3.5 h-3.5 rounded-full bg-rose-500 text-white hover:bg-rose-600 flex items-center justify-center text-[9px] transition-all ml-0.5"
                                                    title={`Remove ${asset.label}`}
                                                >
                                                    <X size={9} />
                                                </span>
                                            )}
                                        </button>
                                    </div>
                                );
                            })}

                            <button
                                onClick={() => {
                                    setIsSearchOpen(true);
                                    searchInputRef.current?.focus();
                                }}
                                className="px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-emerald-500 border border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 transition-all cursor-pointer flex items-center gap-1 shrink-0"
                                title="Add more instruments"
                            >
                                <Plus size={12} />
                                <span>Add Instrument</span>
                            </button>
                        </div>
                    </div>
                </div>

                {/* Standby & Visual Grounding Banner when Deriv WS is on Standby */}
                {dataProvider === 'deriv' && derivStatus !== 'STREAMING' && (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-xs">
                        <div className="flex items-start sm:items-center gap-2.5">
                            <AlertCircle size={18} className="text-amber-500 shrink-0 mt-0.5 sm:mt-0" />
                            <div>
                                <p className="font-bold text-amber-900 dark:text-amber-200">
                                    Deriv WebSocket Connection is on Standby (Baseline active).
                                </p>
                                <div className="flex items-center gap-2 mt-2">
                                    <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700">
                                    <button
                                        onClick={() => handleSetDataProvider(dataProvider === 'deriv' ? 'ctrader' : 'deriv')}
                                        className={`relative flex items-center w-16 h-7 rounded-full transition-colors duration-300 ${
                                            dataProvider === 'ctrader' ? 'bg-blue-600' : 'bg-emerald-500'
                                        }`}
                                        title={`Currently streaming via ${dataProvider === 'ctrader' ? 'cTrader L2' : 'Deriv'}`}
                                    >
                                        <div className={`absolute left-1 top-1 w-5 h-5 bg-white rounded-full transition-transform duration-300 ${
                                            dataProvider === 'ctrader' ? 'translate-x-9' : 'translate-x-0'
                                        }`} />
                                        <span className={`absolute text-[9px] font-black text-white ${
                                            dataProvider === 'ctrader' ? 'left-2' : 'right-2'
                                        }`}>
                                            {dataProvider === 'ctrader' ? 'CTR' : 'DERIV'}
                                        </span>
                                    </button>
                                    </div>
                                    <span className="text-slate-600 dark:text-slate-400 text-[11px]">or upload a chart screenshot.</span>
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                onClick={handleResyncFeed}
                                disabled={isSyncingDeriv}
                                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm cursor-pointer transition-all disabled:opacity-50"
                            >
                                <RefreshCw size={13} className={isSyncingDeriv ? 'animate-spin' : ''} />
                                <span>{isSyncingDeriv ? 'Re-syncing...' : 'Re-sync WS'}</span>
                            </button>
                            <button
                                onClick={() => handleSetDataProvider('ctrader')}
                                className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm cursor-pointer transition-all"
                            >
                                <Layers size={13} />
                                <span>Switch to cTrader L2</span>
                            </button>
                            <button
                                onClick={() => fileInputRef.current?.click()}
                                className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm cursor-pointer transition-all"
                            >
                                <ImagePlus size={14} />
                                <span>Upload Chart</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* Execution Timeframe Selector Strip */}
                <div className="bg-white/60 dark:bg-slate-900/40 backdrop-blur-md rounded-2xl border border-slate-200/80 dark:border-slate-800/80 p-3 shadow-xs">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                            <Clock size={12} className="text-purple-500" />
                            Execution Timeframe:
                        </span>
                        <span className="text-[10px] font-mono text-purple-600 dark:text-purple-400 font-bold">
                            Active Timeframe: {selectedTimeframe} ({TIMEFRAME_OPTIONS.find(t => t.id === selectedTimeframe)?.badge || 'Scalp/Day Trade'})
                        </span>
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                        {TIMEFRAME_OPTIONS.map((tf) => {
                            const isSelected = selectedTimeframe === tf.id;
                            return (
                                <button
                                    key={tf.id}
                                    onClick={() => handleSetTimeframe(tf.id)}
                                    title={tf.desc}
                                    className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer ${
                                        isSelected
                                            ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-sm border border-purple-400/40'
                                            : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-purple-500/50'
                                    }`}
                                >
                                    {isSelected && <Check size={12} />}
                                    <span>{tf.label}</span>
                                    <span className={`text-[9px] px-1.5 py-0.2 rounded-md ${
                                        isSelected 
                                            ? 'bg-white/20 text-white' 
                                            : 'bg-slate-100 dark:bg-slate-700/80 text-slate-500 dark:text-slate-400'
                                    }`}>
                                        {tf.badge}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Strategy Concept Selector Strip */}
                <div className="bg-white/60 dark:bg-slate-900/40 backdrop-blur-md rounded-2xl border border-slate-200/80 dark:border-slate-800/80 p-3 shadow-xs">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                            <Sparkles size={12} className="text-emerald-500" />
                            Trading Concept / Strategy Method:
                        </span>
                        {selectedConcept && (
                            <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-bold">
                                {selectedConcept === 'Auto Select' && preScanResult?.quantStructure?.aiAutoSelect
                                    ? `AI Auto-Select: ${preScanResult.quantStructure.aiAutoSelect.chosenConcept} (${preScanResult.quantStructure.aiAutoSelect.confidence}% match)`
                                    : `Concept Selected: ${selectedConcept === 'Auto Select' ? 'Auto Select (Scans Trend & Structure)' : selectedConcept}`}
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                        {TRADING_CONCEPTS.map((c) => {
                            const isSelected = selectedConcept === c.id;
                            return (
                                <button
                                    key={c.id}
                                    onClick={() => setSelectedConcept(isSelected ? null : c.id)}
                                    title={c.desc}
                                    className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                                        isSelected
                                            ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm border border-emerald-400/40'
                                            : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-emerald-500/50'
                                    }`}
                                >
                                    {isSelected && <Check size={12} />}
                                    <span>{c.label}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Pre-Analysis Structure & Historic -> Current Price Telemetry Panel */}
                {(preScanResult || isScanningStructure) && (
                    <div className="bg-white/80 dark:bg-slate-900/70 backdrop-blur-md rounded-2xl border border-slate-200/80 dark:border-slate-800/80 p-3.5 sm:p-4 shadow-xs flex flex-col gap-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                <BarChart2 size={15} className="text-emerald-500 shrink-0" />
                                <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                    Pre-Analysis Candle, Structure & Historic Price Scan ({selectedAsset} · {selectedTimeframe})
                                </span>
                            </div>
                            <div className="flex items-center gap-2">
                                {preScanResult?.candleContext && (
                                    <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                        {preScanResult.candleContext.totalBarsAnalyzed || 0} bars synced to {new Date(preScanResult.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                                    </span>
                                )}
                                <button
                                    onClick={() => setShowPreScanPanel((v) => !v)}
                                    className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                                >
                                    <span>{showPreScanPanel ? 'Hide Scan' : 'Show Scan'}</span>
                                    {showPreScanPanel ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                </button>
                            </div>
                        </div>

                        {isScanningStructure && !preScanResult && (
                            <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2 py-2">
                                <RefreshCw size={14} className="animate-spin text-emerald-500" />
                                <span>Fetching {selectedTimeframe}, 1H, 4H & 1D candle history to current timestamp and measuring historic price structure...</span>
                            </div>
                        )}

                        {showPreScanPanel && preScanResult && (() => {
                            const q = preScanResult.quantStructure;
                            const hm = q.historicMeasurements;
                            const auto = q.aiAutoSelect;
                            const scanPrec = q.precision || prec;
                            return (
                                <div className="flex flex-col gap-3 pt-2 border-t border-slate-200/70 dark:border-slate-800/70">
                                    {/* Row 1: Trend & Structure Matrix + AI Auto-Select */}
                                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                                            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block">
                                                Macro HTF ({q.htfMacro.timeframe})
                                            </span>
                                            <span className={`font-bold text-sm font-mono tabular-nums ${
                                                q.htfMacro.trend === 'Bullish'
                                                    ? 'text-emerald-600 dark:text-emerald-400'
                                                    : q.htfMacro.trend === 'Bearish'
                                                    ? 'text-rose-600 dark:text-rose-400'
                                                    : 'text-amber-600 dark:text-amber-400'
                                            }`}>
                                                {q.htfMacro.trend}
                                            </span>
                                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono tabular-nums mt-0.5">
                                                {q.htfMacro.candleCount} bars · {q.htfMacro.aboveEma200 ? 'Above' : 'Below'} 200 EMA
                                            </span>
                                        </div>

                                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                                            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block">
                                                Exec / Intermediate ({q.execCandleStructure.timeframe} / {q.intermediate.timeframe})
                                            </span>
                                            <span className="font-bold text-sm text-slate-900 dark:text-slate-100">
                                                {q.execCandleStructure.trend} / {q.intermediate.trend}
                                            </span>
                                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono tabular-nums mt-0.5">
                                                RSI {(q.rsiExec ?? q.execCandleStructure.rsi14 ?? 50).toFixed(1)} · ATR {(q.atrVolatilityExec ?? q.execCandleStructure.atr14 ?? 0).toFixed(scanPrec)}
                                            </span>
                                        </div>

                                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                                            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block">
                                                Historic Range Position
                                            </span>
                                            <span className="font-bold text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                                {hm.rangePositionPct}% · {hm.zoneClassification}
                                            </span>
                                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-mono tabular-nums mt-0.5">
                                                Low {hm.historicLow.toFixed(scanPrec)} — High {hm.historicHigh.toFixed(scanPrec)}
                                            </span>
                                        </div>

                                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                                            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 block">
                                                AI Auto-Select ({auto.confidence}% match)
                                            </span>
                                            <span className="font-bold text-sm text-emerald-600 dark:text-emerald-400 truncate block">
                                                {auto.chosenConcept}
                                            </span>
                                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block truncate mt-0.5">
                                                {auto.regimeDetected}
                                            </span>
                                        </div>
                                    </div>

                                    {/* Row 2: Current Price -> Triggers & Range Meter */}
                                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                                                Current Price ({hm.currentPrice.toFixed(scanPrec)}) Measured vs Fetched Historic Levels
                                            </span>
                                            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                                Eq (50%): {hm.equilibriumMidpoint.toFixed(scanPrec)}
                                            </span>
                                        </div>

                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
                                            <div>
                                                <span className="text-slate-500 dark:text-slate-400 block text-[10px]">vs {q.execCandleStructure.timeframe} Open ({hm.execSpanHours}h)</span>
                                                <span className={hm.execDeltaPct >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                                                    {hm.execDeltaPts >= 0 ? '+' : ''}{hm.execDeltaPts.toFixed(scanPrec)} ({hm.execDeltaPct >= 0 ? '+' : ''}{hm.execDeltaPct}%)
                                                </span>
                                            </div>
                                            <div>
                                                <span className="text-slate-500 dark:text-slate-400 block text-[10px]">vs {q.htfMacro.timeframe} Open ({hm.macroSpanDays}d)</span>
                                                <span className={hm.macroDeltaPct >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                                                    {hm.macroDeltaPts >= 0 ? '+' : ''}{hm.macroDeltaPts.toFixed(scanPrec)} ({hm.macroDeltaPct >= 0 ? '+' : ''}{hm.macroDeltaPct}%)
                                                </span>
                                            </div>
                                            <div>
                                                <span className="text-slate-500 dark:text-slate-400 block text-[10px]">vs Macro 200 EMA</span>
                                                <span className={hm.ema200DeltaPct >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                                                    {hm.ema200DeltaPts >= 0 ? '+' : ''}{hm.ema200DeltaPts.toFixed(scanPrec)} ({hm.ema200DeltaPct >= 0 ? '+' : ''}{hm.ema200DeltaPct}%)
                                                </span>
                                            </div>
                                            <div>
                                                <span className="text-slate-500 dark:text-slate-400 block text-[10px]">BOS Triggers (+ / -)</span>
                                                <span className="text-slate-800 dark:text-slate-200 font-bold">
                                                    +{hm.nearestResistanceDeltaPts.toFixed(scanPrec)} / -{hm.nearestSupportDeltaPts.toFixed(scanPrec)}
                                                </span>
                                            </div>
                                        </div>

                                        {/* Range Meter */}
                                        <div className="pt-1">
                                            <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden relative">
                                                <div
                                                    className="h-full bg-emerald-500 transition-all duration-300"
                                                    style={{ width: `${Math.max(2, Math.min(100, hm.rangePositionPct))}%` }}
                                                />
                                            </div>
                                        </div>

                                        <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                                            {auto.selectionRationale}
                                        </p>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                )}

                {/* Preset Prompt Pills */}
                <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">
                        Quick Prompts:
                    </span>
                    {PRESET_PROMPTS.map((prompt, idx) => (
                        <button
                            key={idx}
                            onClick={() => handleSubmit(`${prompt} for ${selectedAsset}`)}
                            disabled={isGenerating}
                            className="px-3 py-1 rounded-full text-xs font-medium bg-white/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 text-slate-700 dark:text-slate-300 hover:border-emerald-500/50 hover:text-emerald-500 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shadow-xs cursor-pointer"
                        >
                            {prompt}
                        </button>
                    ))}
                </div>

                {/* Chat Feed */}
                <div className="flex flex-col gap-5 flex-grow">
                    {messages.length === 0 && !isGenerating && (
                        <div className="relative w-full rounded-3xl border border-slate-200/80 dark:border-slate-800/80 overflow-hidden bg-white/70 dark:bg-slate-900/60 backdrop-blur-xl p-6 sm:p-10 flex flex-col items-center justify-center text-center shadow-xs min-h-[460px] my-auto">
                            {/* Ambient subtle glow & grid */}
                            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-emerald-500/15 via-transparent to-transparent pointer-events-none" />
                            <div className="absolute inset-0 bg-[linear-gradient(to_right,#8080800a_1px,transparent_1px),linear-gradient(to_bottom,#8080800a_1px,transparent_1px)] bg-[size:28px_28px] pointer-events-none" />

                            {/* Top Badge */}
                            <div className="relative z-10 flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 text-[10px] font-black uppercase tracking-widest mb-4">
                                <Sparkles size={12} />
                                <span>Autonomous Dual Setup Desk</span>
                            </div>

                            {/* Center Icon */}
                            <div className="relative z-10 mb-4">
                                <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-white shadow-lg shadow-emerald-500/25">
                                    <Zap size={28} />
                                </div>
                            </div>

                            {/* Requested Headline */}
                            <h2 className="relative z-10 text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight text-slate-900 dark:text-white uppercase max-w-xl">
                                Get a trade setup for any instrument
                            </h2>

                            <p className="relative z-10 text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mt-2 font-medium">
                                Instant institutional Buy & Sell breakout triggers with Plan B limit order contingency calibrated to 5M & 15M market structure.
                            </p>

                            {/* Auto-Changing Prompt Box every 5 seconds */}
                            <div className="relative z-10 w-full max-w-2xl mt-8">
                                <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500 mb-2 flex items-center justify-center gap-2">
                                    <Clock size={12} className="text-emerald-500" />
                                    <span>Live Auto-Changing Prompt (Every 5s)</span>
                                </div>

                                {(() => {
                                    const currentPrompt = ROTATING_SUGGESTION_PROMPTS[rotatingPromptIdx] || ROTATING_SUGGESTION_PROMPTS[0];
                                    return (
                                        <div 
                                            onClick={() => {
                                                setSelectedAsset(currentPrompt.asset);
                                                if (currentPrompt.concept) setSelectedConcept(currentPrompt.concept);
                                                handleSubmit(currentPrompt.prompt);
                                            }}
                                            className="group relative bg-white/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/60 dark:hover:border-emerald-500/60 rounded-2xl p-4 sm:p-5 shadow-sm hover:shadow-md transition-all cursor-pointer text-left overflow-hidden"
                                        >
                                            <AnimatePresence mode="wait">
                                                <motion.div
                                                    key={rotatingPromptIdx}
                                                    initial={{ opacity: 0, y: 8 }}
                                                    animate={{ opacity: 1, y: 0 }}
                                                    exit={{ opacity: 0, y: -8 }}
                                                    transition={{ duration: 0.3 }}
                                                    className="flex flex-col gap-2"
                                                >
                                                    <div className="flex items-center justify-between gap-2">
                                                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                                                            {currentPrompt.asset}
                                                        </span>
                                                        <span className="text-[10px] font-mono font-bold text-slate-400 group-hover:text-emerald-500 transition-colors flex items-center gap-1">
                                                            <span>Click to Run</span>
                                                            <ArrowRight size={11} />
                                                        </span>
                                                    </div>

                                                    <p className="text-sm sm:text-base font-bold text-slate-800 dark:text-slate-100 leading-snug">
                                                        "{currentPrompt.prompt}"
                                                    </p>

                                                    <div className="flex items-center gap-2 text-[10px] text-slate-400 font-mono">
                                                        <Sparkles size={11} className="text-amber-500" />
                                                        <span>Strategy: {currentPrompt.concept}</span>
                                                    </div>
                                                </motion.div>
                                            </AnimatePresence>

                                            {/* 5-second progress bar animation */}
                                            <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-100 dark:bg-slate-800">
                                                <motion.div
                                                    key={`progress_${rotatingPromptIdx}`}
                                                    initial={{ width: "0%" }}
                                                    animate={{ width: "100%" }}
                                                    transition={{ duration: 5, ease: "linear" }}
                                                    className="h-full bg-gradient-to-r from-emerald-500 to-teal-400"
                                                />
                                            </div>
                                        </div>
                                    );
                                })()}
                            </div>

                            {/* Quick Start Instruments */}
                            <div className="relative z-10 flex flex-wrap items-center justify-center gap-2 mt-6">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                                    Instant Select:
                                </span>
                                {customInstruments.slice(0, 8).map((asset) => (
                                    <button
                                        key={asset.symbol}
                                        onClick={() => {
                                            setSelectedAsset(asset.symbol);
                                            handleSubmit(`Generate a complete full Buy and Sell setup at current price with Plan B limit contingency for ${asset.symbol}`);
                                        }}
                                        className="px-3 py-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 hover:bg-emerald-500/10 hover:border-emerald-500/40 border border-slate-200 dark:border-slate-700/60 text-slate-700 dark:text-slate-300 text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                                    >
                                        <span>{asset.label}</span>
                                        <ArrowRight size={10} className="text-slate-400" />
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {messages.map((msg) => {
                        const isUser = msg.sender === 'user';
                        return (
                            <div 
                                key={msg.id}
                                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} w-full`}
                            >
                                <div className={`flex items-center gap-2 mb-1.5 px-1 text-[11px] font-bold ${
                                    isUser ? 'text-slate-400' : 'text-emerald-600 dark:text-emerald-400'
                                }`}>
                                    <span>{isUser ? 'You' : 'GreyAlpha Structural Engine'}</span>
                                    <span>•</span>
                                    <span className="font-mono text-[10px] text-slate-400">
                                        {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                </div>

                                <div className={`max-w-4xl w-full rounded-2xl p-4 sm:p-5 ${
                                    isUser 
                                        ? 'bg-emerald-600 text-white ml-auto max-w-xl shadow-md rounded-tr-none'
                                        : 'bg-white/90 dark:bg-slate-900/80 border border-slate-200/90 dark:border-slate-800/90 shadow-sm rounded-tl-none'
                                }`}>
                                    {/* User Attached Images thumbnails */}
                                    {isUser && msg.images && msg.images.length > 0 && (
                                        <div className="flex flex-wrap gap-2 mb-3">
                                            {msg.images.map((imgUrl, idx) => (
                                                <div 
                                                    key={idx}
                                                    onClick={() => setPreviewModalImg(imgUrl)}
                                                    className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border border-white/30 cursor-pointer hover:scale-105 transition-transform"
                                                >
                                                    <img src={imgUrl} alt={`Chart ${idx + 1}`} className="w-full h-full object-cover" />
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    {/* Text Commentary with Colored Level Highlighting & Clean Presentation */}
                                    <div className="max-w-none text-xs sm:text-sm leading-relaxed">
                                        <HighlightedTradeText text={msg.text} isUser={isUser} />
                                    </div>

                                    {/* Render Structural Dual Setup Card if present */}
                                    {msg.setup && (
                                        <div className="mt-5 pt-4 border-t border-slate-200/70 dark:border-slate-800/80">
                                            <StructuralSetupCard 
                                                setup={msg.setup}
                                                livePrice={livePriceItem?.price}
                                                onCopy={handleCopyTicket}
                                                onCopyFullPlaybook={handleCopyFullPlaybook}
                                                copiedId={copiedId}
                                                onLog={handleLogToJournal}
                                                loggedSetups={loggedSetups}
                                                onPlayAudio={() => handleAudioPlayback(msg.setup!)}
                                                isAudioPlaying={isAudioPlaying}
                                            />
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}

                    {isGenerating && (
                        <div className="flex items-center gap-3 p-4 rounded-2xl bg-white/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800/80 max-w-lg">
                            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-500 shrink-0">
                                <Compass size={18} className="animate-spin" />
                            </div>
                            <div>
                                <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                                    {analysisStage === 'scanning_candles'
                                        ? `1/3 Fetching Candle History up to Current Time (${selectedAsset} · ${selectedTimeframe})...`
                                        : analysisStage === 'measuring_structure'
                                        ? '2/3 Scanning Trend, Market Structure & Current vs Historic Price...'
                                        : `3/3 Calibrating Dual Scenarios & Plan B Limit (${selectedConcept === 'Auto Select' && preScanResult?.quantStructure?.aiAutoSelect ? preScanResult.quantStructure.aiAutoSelect.chosenConcept : selectedConcept || 'Market Structure'})...`}
                                </p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                    Syncing historical OHLC structure to live price before synthesizing execution levels
                                </p>
                            </div>
                        </div>
                    )}

                    <div ref={chatEndRef} />
                </div>

                {/* Sticky Chat Input Pinned at Bottom - Does not move up when scrolling */}
                <div className="sticky bottom-0 z-40 bg-white/95 dark:bg-[#070b14]/95 backdrop-blur-xl border-t border-slate-200/80 dark:border-slate-800/80 -mx-3 sm:-mx-5 lg:-mx-6 px-3 sm:px-5 lg:px-6 py-2 pb-6 sm:pb-4 shadow-2xl flex flex-col gap-2">
                    {/* Attached Images Preview Strip */}
                    {attachedImages.length > 0 && (
                        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-300 dark:border-slate-700/80 p-1.5 rounded-xl shadow-lg flex items-center gap-2 overflow-x-auto">
                            <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider shrink-0 px-1">
                                Uploaded ({attachedImages.length}/5):
                            </span>
                            {attachedImages.map((img) => (
                                <div key={img.id} className="relative group shrink-0">
                                    <img 
                                        src={img.url} 
                                        alt={img.name} 
                                        className="w-10 h-10 rounded-lg object-cover border border-slate-300 dark:border-slate-700 shadow-sm"
                                    />
                                    <button
                                        onClick={() => handleRemoveImage(img.id)}
                                        className="absolute -top-1 -right-1 bg-rose-600 text-white rounded-full p-0.5 shadow-md hover:bg-rose-500 cursor-pointer"
                                        title="Remove image"
                                    >
                                        <X size={10} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    <form 
                        onSubmit={(e) => {
                            e.preventDefault();
                            handleSubmit();
                        }}
                        onPaste={handlePaste}
                        className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700/80 p-1.5 sm:p-2 rounded-2xl shadow-xl flex items-center gap-2"
                    >
                        {/* Image Upload Button */}
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={attachedImages.length >= 5 || isGenerating}
                            className={`p-2 rounded-xl border transition-all cursor-pointer flex items-center gap-1 shrink-0 ${
                                attachedImages.length > 0 
                                    ? 'bg-blue-500/10 text-blue-500 border-blue-500/30' 
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white border-slate-200 dark:border-slate-700'
                            }`}
                            title="Upload or paste Chart Screenshots (Max 5, Ctrl+V supported)"
                        >
                            <ImagePlus size={14} />
                            {attachedImages.length > 0 && (
                                <span className="text-[9px] font-bold font-mono">{attachedImages.length}</span>
                            )}
                        </button>

                        <input 
                            type="file" 
                            ref={fileInputRef} 
                            multiple 
                            accept="image/*" 
                            onChange={handleImageSelect} 
                            className="hidden" 
                        />

                        <input
                            type="text"
                            value={inputPrompt}
                            onChange={(e) => setInputPrompt(e.target.value)}
                            onPaste={handlePaste}
                            placeholder={`Inquiry for ${selectedAsset}...`}
                            disabled={isGenerating}
                            className="flex-grow bg-transparent px-2 py-1.5 text-[11px] sm:text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none font-sans"
                        />

                        <button
                            type="submit"
                            disabled={(!inputPrompt.trim() && attachedImages.length === 0) || isGenerating}
                            className="p-2 sm:px-4 sm:py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white font-bold text-[10px] sm:text-xs flex items-center gap-1.5 transition-all shadow-md shadow-emerald-500/20 shrink-0 cursor-pointer"
                        >
                            <Send size={13} />
                            <span className="hidden sm:inline">Submit</span>
                        </button>
                    </form>
                </div>
            </div>

            {/* Modal Image Zoom */}
            <AnimatePresence>
                {previewModalImg && (
                    <motion.div 
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setPreviewModalImg(null)}
                        className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md p-4 flex items-center justify-center cursor-pointer"
                    >
                        <div className="relative max-w-4xl max-h-[90vh] rounded-2xl overflow-hidden shadow-2xl">
                            <img src={previewModalImg} alt="Enlarged chart" className="w-full h-full object-contain" />
                            <button 
                                onClick={() => setPreviewModalImg(null)}
                                className="absolute top-3 right-3 p-2 bg-black/60 rounded-full text-white hover:bg-black/90"
                            >
                                <X size={18} />
                            </button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

interface StructuralSetupCardProps {
    setup: StructuralSetup;
    livePrice?: number;
    onCopy: (scenario: SetupScenarioPlan, asset: string) => void;
    onCopyFullPlaybook: (setup: StructuralSetup) => void;
    copiedId: string | null;
    onLog: (scenario: SetupScenarioPlan, asset: string) => void;
    loggedSetups: Set<string>;
    onPlayAudio: () => void;
    isAudioPlaying: boolean;
}

const StructuralSetupCard: React.FC<StructuralSetupCardProps> = ({
    setup: rawSetup,
    livePrice,
    onCopy,
    onCopyFullPlaybook,
    copiedId,
    onLog,
    loggedSetups,
    onPlayAudio,
    isAudioPlaying
}) => {
    const [activeTab, setActiveTab] = useState<'buy' | 'sell' | 'planB'>('buy');
    const [isBreakdownExpanded, setIsBreakdownExpanded] = useState<boolean>(true);

    const activePrice = livePrice || rawSetup?.livePriceAtCreation || 1000;
    const setup = normalizeStructuralSetup(rawSetup, rawSetup?.asset || 'VOLATILITY 75', activePrice);
    const prec = getPrecisionForSymbol(setup.asset, activePrice);

    const buySetup = setup.buySetup;
    const sellSetup = setup.sellSetup;
    const limitSetup = setup.contingencyLimitSetup;

    const activeScenario = activeTab === 'buy' ? buySetup : activeTab === 'sell' ? sellSetup : limitSetup;
    const isBuy = String(activeScenario?.orderType || 'BUY').toUpperCase().includes('BUY');
    const distancePoints = Math.abs(activePrice - (activeScenario?.limitEntryPrice || activePrice));
    const distancePercent = activePrice > 0 ? (distancePoints / activePrice) * 100 : 0;

    const sSym = (setup.asset || '').toUpperCase().replace(/[\/\s_-]/g, '');
    const isForex5 = prec === 5 || (activePrice > 0 && activePrice < 10 && !sSym.includes('BOOM') && !sSym.includes('CRASH') && !sSym.includes('STEP'));
    const isJpy = sSym.includes('JPY') || prec === 3;
    const distLabel = isForex5
        ? `${(distancePoints * 10000).toFixed(1)} pips`
        : isJpy
        ? `${(distancePoints * 100).toFixed(1)} pips`
        : `${distancePoints.toFixed(prec)} pts`;

    const slDistancePoints = Math.abs(activeScenario.limitEntryPrice - activeScenario.stopLoss);
    const slDistLabel = isForex5
        ? `${(slDistancePoints * 10000).toFixed(1)} pips`
        : isJpy
        ? `${(slDistancePoints * 100).toFixed(1)} pips`
        : `${slDistancePoints.toFixed(prec)} pts`;

    return (
        <div className="bg-slate-50 dark:bg-slate-950/60 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 flex flex-col gap-4">
            {/* Concept and Badges Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200/60 dark:border-slate-800/60">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                        <Zap size={11} />
                        Dual Buy & Sell Desk
                    </span>
                    {setup.timeframeSelected && (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 flex items-center gap-1">
                            <Clock size={11} />
                            Timeframe: {setup.timeframeSelected}
                        </span>
                    )}
                    {setup.candleContext && (
                        <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 flex items-center gap-1 font-mono tabular-nums">
                            <CheckCircle2 size={11} className="text-teal-500" />
                            {setup.candleContext.countExec || setup.candleContext.count1H || 0} {setup.timeframeSelected || '5M'} / {setup.candleContext.count4H || 0} HTF Bars
                        </span>
                    )}
                    {setup.conceptApplied && (
                        <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center gap-1">
                            <Sparkles size={11} />
                            {setup.conceptApplied}
                        </span>
                    )}
                    {setup.imageAnalysisSummary && (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20">
                            Chart Vision Grounded
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-2">
                    <button
                        onClick={() => onCopyFullPlaybook(setup)}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1 transition-all cursor-pointer ${
                            copiedId === setup.id + '_all'
                                ? 'bg-emerald-500 text-white border-emerald-500'
                                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700'
                        }`}
                        title="Copy complete Buy + Sell + Plan B Playbook"
                    >
                        <Sparkles size={13} className="text-amber-500" />
                        <span className="text-[10px] font-bold">{copiedId === setup.id + '_all' ? 'Playbook Copied' : 'Copy Full Playbook'}</span>
                    </button>

                    <button
                        onClick={onPlayAudio}
                        className={`p-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer ${
                            isAudioPlaying
                                ? 'bg-amber-500/20 text-amber-500 border-amber-500/40'
                                : 'bg-white dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white border-slate-200 dark:border-slate-700'
                        }`}
                        title="Read dual setup aloud"
                    >
                        {isAudioPlaying ? <VolumeX size={14} /> : <Volume2 size={14} />}
                        <span className="text-[10px] font-bold">{isAudioPlaying ? 'Mute' : 'Play Narration'}</span>
                    </button>
                </div>
            </div>

            {/* Complete Dual-Sided Playbook Overview (Buy Side vs Sell Side at Current Price) */}
            <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-slate-100/70 dark:via-slate-900/70 to-rose-500/10 border border-slate-200/90 dark:border-slate-800/90 flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                    <span className="font-black uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <Zap size={12} className="text-amber-500" />
                        Dual Execution Playbook @ Live {activePrice.toFixed(prec)}:
                    </span>
                    <span className="text-[10px] font-mono tabular-nums font-bold text-slate-500 dark:text-slate-400 bg-white/70 dark:bg-slate-800/70 px-2 py-0.5 rounded-md border border-slate-200/60 dark:border-slate-700/60">
                        {setup.timeframeSelected || '5M'} Execution Structure
                    </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {/* Buy-Side Quick Card */}
                    <div 
                        onClick={() => setActiveTab('buy')} 
                        className={`p-3 rounded-xl border transition-all cursor-pointer ${
                            activeTab === 'buy' 
                                ? 'bg-emerald-500/15 border-emerald-500 shadow-sm ring-1 ring-emerald-500/40' 
                                : 'bg-white/70 dark:bg-slate-900/70 border-emerald-500/30 hover:border-emerald-500/60'
                        }`}
                    >
                        <div className="flex items-center justify-between mb-1.5">
                            <span className="font-black text-emerald-600 dark:text-emerald-400 uppercase text-[11px] flex items-center gap-1">
                                <TrendingUp size={13} />
                                Buy-Side Setup (Break Above)
                            </span>
                            <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20">
                                Zone: {buySetup.zoneRange || buySetup.limitEntryPrice.toFixed(prec)}
                            </span>
                        </div>
                        <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
                            At current price (<strong>{activePrice.toFixed(prec)}</strong>), if price breaks above <strong className="text-blue-600 dark:text-blue-400 font-mono font-bold">{buySetup.limitEntryPrice.toFixed(prec)}</strong>, <strong>WE BUY</strong> with SL at <strong className="text-rose-600 dark:text-rose-400 font-mono font-bold">{buySetup.stopLoss.toFixed(prec)}</strong> and TP1 at <strong className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">{buySetup.takeProfit1.toFixed(prec)}</strong>, TP2 at <strong className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">{buySetup.takeProfit2.toFixed(prec)}</strong>.
                        </p>
                    </div>

                    {/* Sell-Side Quick Card */}
                    <div 
                        onClick={() => setActiveTab('sell')} 
                        className={`p-3 rounded-xl border transition-all cursor-pointer ${
                            activeTab === 'sell' 
                                ? 'bg-rose-500/15 border-rose-500 shadow-sm ring-1 ring-rose-500/40' 
                                : 'bg-white/70 dark:bg-slate-900/70 border-rose-500/30 hover:border-rose-500/60'
                        }`}
                    >
                        <div className="flex items-center justify-between mb-1.5">
                            <span className="font-black text-rose-600 dark:text-rose-400 uppercase text-[11px] flex items-center gap-1">
                                <TrendingDown size={13} />
                                Sell-Side Setup (Break Below)
                            </span>
                            <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20">
                                Zone: {sellSetup.zoneRange || sellSetup.limitEntryPrice.toFixed(prec)}
                            </span>
                        </div>
                        <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
                            At current price (<strong>{activePrice.toFixed(prec)}</strong>), if price breaks below <strong className="text-blue-600 dark:text-blue-400 font-mono font-bold">{sellSetup.limitEntryPrice.toFixed(prec)}</strong>, <strong>WE SELL</strong> with SL at <strong className="text-rose-600 dark:text-rose-400 font-mono font-bold">{sellSetup.stopLoss.toFixed(prec)}</strong> and TP1 at <strong className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">{sellSetup.takeProfit1.toFixed(prec)}</strong>, TP2 at <strong className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">{sellSetup.takeProfit2.toFixed(prec)}</strong>.
                        </p>
                    </div>
                </div>

                {/* Plan B Contingency Mini Bar */}
                <div 
                    onClick={() => setActiveTab('planB')}
                    className={`p-2 px-3 rounded-xl border text-[11px] flex items-center justify-between transition-all cursor-pointer ${
                        activeTab === 'planB'
                            ? 'bg-amber-500/20 border-amber-500 text-amber-900 dark:text-amber-300 ring-1 ring-amber-500/40'
                            : 'bg-amber-500/5 dark:bg-amber-950/20 border-amber-500/20 text-amber-800 dark:text-amber-400 hover:border-amber-500/40'
                    }`}
                >
                    <div className="flex items-center gap-1.5 truncate">
                        <span className="font-black uppercase text-[10px] bg-amber-500/20 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded shrink-0">
                            Plan B Contingency:
                        </span>
                        <span className="truncate">
                            Resting <strong>{limitSetup.orderType}</strong> @ <strong className="text-blue-600 dark:text-blue-400 font-mono">{limitSetup.limitEntryPrice.toFixed(prec)}</strong> (SL: <span className="text-rose-600 dark:text-rose-400 font-mono font-bold">{limitSetup.stopLoss.toFixed(prec)}</span>, TP1: <span className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">{limitSetup.takeProfit1.toFixed(prec)}</span>, TP2: <span className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">{limitSetup.takeProfit2.toFixed(prec)}</span>) if price sweeps liquidity instead of breaking out.
                        </span>
                    </div>
                    <ArrowRight size={13} className="shrink-0 text-amber-500" />
                </div>
            </div>

            {/* Scenario Navigation Tabs: Buy Setup vs Sell Setup vs Plan B Contingency */}
            <div className="grid grid-cols-3 gap-2 bg-slate-200/60 dark:bg-slate-900 p-1 rounded-2xl border border-slate-200 dark:border-slate-800">
                <button
                    onClick={() => setActiveTab('buy')}
                    className={`py-2 px-2 sm:px-3 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        activeTab === 'buy'
                            ? 'bg-emerald-600 text-white shadow-md'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                >
                    <span className="w-2 h-2 rounded-full bg-emerald-300 shrink-0" />
                    <span className="truncate">Buy-Side Setup</span>
                </button>

                <button
                    onClick={() => setActiveTab('sell')}
                    className={`py-2 px-2 sm:px-3 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        activeTab === 'sell'
                            ? 'bg-rose-600 text-white shadow-md'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                >
                    <span className="w-2 h-2 rounded-full bg-rose-300 shrink-0" />
                    <span className="truncate">Sell-Side Setup</span>
                </button>

                <button
                    onClick={() => setActiveTab('planB')}
                    className={`py-2 px-2 sm:px-3 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        activeTab === 'planB'
                            ? 'bg-amber-600 text-white shadow-md'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                >
                    <span className="w-2 h-2 rounded-full bg-amber-300 shrink-0" />
                    <span className="truncate">Plan B: Contingency</span>
                </button>
            </div>

            {/* Header: Order Type & Ticket Actions for Selected Scenario */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2">
                <div className="flex items-center gap-2.5">
                    <span className={`px-3 py-1 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm ${
                        isBuy 
                            ? 'bg-emerald-500 text-white' 
                            : 'bg-rose-500 text-white'
                    }`}>
                        {isBuy ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                        {activeScenario.orderType}
                    </span>
                    <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md border ${
                        activeTab === 'buy'
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                            : activeTab === 'sell'
                            ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20'
                            : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20'
                    }`}>
                        {activeScenario.role}
                    </span>
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        {activeScenario.name}
                    </span>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        onClick={() => onCopy(activeScenario, setup.asset)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                            copiedId === activeScenario.id
                                ? 'bg-emerald-500 text-white border-emerald-500'
                                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700'
                        }`}
                        title="Copy ticket for this scenario"
                    >
                        {copiedId === activeScenario.id ? <CheckCircle2 size={14} /> : <Copy size={14} />}
                        <span>{copiedId === activeScenario.id ? 'Copied' : 'Copy Ticket'}</span>
                    </button>
                    <button
                        onClick={() => onLog(activeScenario, setup.asset)}
                        disabled={loggedSetups.has(activeScenario.id)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                            loggedSetups.has(activeScenario.id)
                                ? 'bg-indigo-500/20 text-indigo-400 border-indigo-500/40'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600'
                        }`}
                    >
                        <BookOpen size={14} />
                        <span>{loggedSetups.has(activeScenario.id) ? 'In Journal' : 'Log to Journal'}</span>
                    </button>
                </div>
            </div>

            {/* Plan B Contingency Switch Alert Banner */}
            {activeTab === 'planB' && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                    <ArrowRight size={15} className="shrink-0 mt-0.5 text-amber-500" />
                    <div>
                        <strong className="font-bold block mb-0.5">When to Execute Plan B (Contingency Limit):</strong>
                        <span>{activeScenario.triggerCondition || activeScenario.limitActivationCondition}</span>
                    </div>
                </div>
            )}

            {/* Distance Banner */}
            <div className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                isBuy
                    ? 'bg-emerald-500/5 dark:bg-emerald-950/20 border-emerald-500/20 text-emerald-800 dark:text-emerald-300'
                    : 'bg-rose-500/5 dark:bg-rose-950/20 border-rose-500/20 text-rose-800 dark:text-rose-300'
            }`}>
                <div className="flex items-center gap-2">
                    <Clock size={15} className="shrink-0" />
                    <span className="font-semibold">
                        {activeTab === 'planB' ? 'Pending Limit' : 'Breakout Trigger'} is resting <strong>{distLabel}</strong> ({distancePercent.toFixed(2)}%) {activeScenario.limitEntryPrice < activePrice ? 'below' : 'above'} live price.
                    </span>
                </div>
                <div className="font-mono text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    Live Price: {activePrice.toFixed(prec)}
                </div>
            </div>

            {/* Price Levels Grid for Active Scenario */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {/* Entry Price */}
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <span className="text-[10px] font-black uppercase tracking-widest text-blue-500 dark:text-blue-400 block mb-1">
                        Entry Level ({activeScenario.orderType})
                    </span>
                    <span className="text-lg font-black font-mono tracking-tight text-blue-600 dark:text-blue-400">
                        {activeScenario.limitEntryPrice.toFixed(prec)}
                    </span>
                    <span className="text-[10px] text-purple-600 dark:text-purple-400 font-mono font-semibold block mt-0.5">
                        {activeScenario.zoneRange ? `Zone: ${activeScenario.zoneRange}` : 'Execution point'}
                    </span>
                </div>

                {/* Stop Loss */}
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <span className="text-[10px] font-black uppercase tracking-widest text-rose-500 block mb-1">
                        Stop Loss
                    </span>
                    <span className="text-lg font-black font-mono tracking-tight text-rose-600 dark:text-rose-400">
                        {activeScenario.stopLoss.toFixed(prec)}
                    </span>
                    <span className="text-[10px] text-slate-400 block mt-0.5">
                        Distance: {slDistLabel}
                    </span>
                </div>

                {/* TP1 */}
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500 block mb-1">
                        Take Profit 1
                    </span>
                    <span className="text-lg font-black font-mono tracking-tight text-emerald-600 dark:text-emerald-400">
                        {activeScenario.takeProfit1.toFixed(prec)}
                    </span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold block mt-0.5">1:1.2 RR (Fast Profit Lock)</span>
                </div>

                {/* TP2 */}
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500 block mb-1">
                        Take Profit 2
                    </span>
                    <span className="text-lg font-black font-mono tracking-tight text-emerald-600 dark:text-emerald-400">
                        {activeScenario.takeProfit2.toFixed(prec)}
                    </span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold block mt-0.5">1:{activeScenario.riskRewardRatio || 2.0} RR (Main Target)</span>
                </div>
            </div>

            {/* Activation & Invalidation Triggers */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-emerald-500/5 dark:bg-emerald-950/20 border border-emerald-500/20">
                    <span className="font-black uppercase tracking-wider text-[10px] text-emerald-700 dark:text-emerald-400 block mb-1 flex items-center gap-1">
                        <Target size={12} />
                        Execution Trigger Rule
                    </span>
                    <p className="text-slate-700 dark:text-slate-300 leading-snug font-medium">
                        {activeScenario.limitActivationCondition}
                    </p>
                </div>
                <div className="p-3 rounded-xl bg-rose-500/5 dark:bg-rose-950/20 border border-rose-500/20">
                    <span className="font-black uppercase tracking-wider text-[10px] text-rose-700 dark:text-rose-400 block mb-1 flex items-center gap-1">
                        <ShieldCheck size={12} />
                        Invalidation / Cancel Rule
                    </span>
                    <p className="text-slate-700 dark:text-slate-300 leading-snug">
                        {activeScenario.invalidationCondition}
                    </p>
                </div>
            </div>

            {/* Current-to-Historic Price Measurements & AI Auto-Select Summary */}
            {(setup.historicMeasurements || setup.autoSelectDetails) && (
                <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col gap-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                            <Activity size={14} className="text-emerald-500" />
                            Current vs Historic Price Measurements
                        </span>
                        {setup.historicMeasurements && (
                            <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                                Range Position: <strong className="text-slate-900 dark:text-white">{setup.historicMeasurements.rangePositionPct}% ({setup.historicMeasurements.zoneClassification})</strong>
                            </span>
                        )}
                    </div>

                    {setup.historicMeasurements && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums text-[11px]">
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-sans">vs {setup.timeframeSelected || '5M'} Open</span>
                                <span className={setup.historicMeasurements.execDeltaPct >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                                    {setup.historicMeasurements.execDeltaPts >= 0 ? '+' : ''}{setup.historicMeasurements.execDeltaPts.toFixed(prec)} ({setup.historicMeasurements.execDeltaPct >= 0 ? '+' : ''}{setup.historicMeasurements.execDeltaPct}%)
                                </span>
                            </div>
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-sans">vs Macro Open</span>
                                <span className={setup.historicMeasurements.macroDeltaPct >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                                    {setup.historicMeasurements.macroDeltaPts >= 0 ? '+' : ''}{setup.historicMeasurements.macroDeltaPts.toFixed(prec)} ({setup.historicMeasurements.macroDeltaPct >= 0 ? '+' : ''}{setup.historicMeasurements.macroDeltaPct}%)
                                </span>
                            </div>
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-sans">Historic Low / High</span>
                                <span className="text-slate-800 dark:text-slate-200 font-bold">
                                    {setup.historicMeasurements.historicLow.toFixed(prec)} / {setup.historicMeasurements.historicHigh.toFixed(prec)}
                                </span>
                            </div>
                            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-sans">vs 200 EMA</span>
                                <span className={setup.historicMeasurements.ema200DeltaPct >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                                    {setup.historicMeasurements.ema200DeltaPts >= 0 ? '+' : ''}{setup.historicMeasurements.ema200DeltaPts.toFixed(prec)} ({setup.historicMeasurements.ema200DeltaPct >= 0 ? '+' : ''}{setup.historicMeasurements.ema200DeltaPct}%)
                                </span>
                            </div>
                        </div>
                    )}

                    {setup.autoSelectDetails && (
                        <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                            <span className="font-bold text-slate-900 dark:text-white">
                                AI Strategy Fit ({setup.autoSelectDetails.chosenConcept} · {setup.autoSelectDetails.confidence}% confidence):
                            </span>{' '}
                            {setup.autoSelectDetails.selectionRationale}
                        </div>
                    )}
                </div>
            )}

            {/* Timeframe Breakdown Accordion */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <button
                    onClick={() => setIsBreakdownExpanded(!isBreakdownExpanded)}
                    className="w-full px-4 py-2.5 bg-slate-100/60 dark:bg-slate-900/60 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                    <span className="flex items-center gap-2">
                        <Layers size={14} className="text-emerald-500" />
                        Multi-Timeframe Structural Alignment ({setup.timeframeSelected || '5M'} Execution)
                    </span>
                    {isBreakdownExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>

                {isBreakdownExpanded && (
                    <div className="p-3 sm:p-4 divide-y divide-slate-200/60 dark:divide-slate-800/60 flex flex-col gap-3.5 text-xs">
                        {/* Market Structure Detection on Setup Page (Multi-Timeframe Alignment) */}
                        {setup.timeframeBreakdown?.marketStructureDetection && (
                            <div className={`p-3.5 rounded-xl border flex flex-col gap-2.5 transition-all shadow-xs ${
                                setup.timeframeBreakdown.marketStructureDetection.isConflictOrCounterTrend
                                    ? 'bg-amber-500/10 border-amber-500/30 dark:bg-amber-950/20'
                                    : setup.timeframeBreakdown.marketStructureDetection.signalType === 'TREND_ALIGNED_BULLISH'
                                    ? 'bg-emerald-500/10 border-emerald-500/30 dark:bg-emerald-950/20'
                                    : setup.timeframeBreakdown.marketStructureDetection.signalType === 'TREND_ALIGNED_BEARISH'
                                    ? 'bg-rose-500/10 border-rose-500/30 dark:bg-rose-950/20'
                                    : 'bg-slate-500/10 border-slate-500/30 dark:bg-slate-950/20'
                            }`}>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 font-black uppercase text-[10px] tracking-wider text-slate-800 dark:text-slate-200">
                                        <Compass size={13} className="text-amber-500 shrink-0" />
                                        <span>Market Structure Detection ({setup.timeframeBreakdown.marketStructureDetection.detectedTimeframe})</span>
                                    </div>
                                    <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border flex items-center gap-1.5 shadow-xs ${
                                        setup.timeframeBreakdown.marketStructureDetection.isConflictOrCounterTrend
                                            ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40'
                                            : 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                                    }`}>
                                        <span className={`w-1.5 h-1.5 rounded-full ${
                                            setup.timeframeBreakdown.marketStructureDetection.isConflictOrCounterTrend
                                                ? 'bg-amber-500 animate-pulse'
                                                : 'bg-emerald-500'
                                        }`} />
                                        {setup.timeframeBreakdown.marketStructureDetection.badgeLabel}
                                    </span>
                                </div>

                                {/* Macro Trend vs Forming Structure Comparison Grid */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                    <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800/80 flex flex-col gap-0.5 shadow-xs">
                                        <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                                            {setup.timeframeBreakdown.marketStructureDetection.detectedTimeframe} Macro Trend
                                        </span>
                                        <div className="flex items-center gap-1.5">
                                            {setup.timeframeBreakdown.marketStructureDetection.macroTrend.toLowerCase().includes('bull') ? (
                                                <TrendingUp size={14} className="text-emerald-500 shrink-0" />
                                            ) : (
                                                <TrendingDown size={14} className="text-rose-500 shrink-0" />
                                            )}
                                            <span className={`font-black text-xs ${
                                                setup.timeframeBreakdown.marketStructureDetection.macroTrend.toLowerCase().includes('bull')
                                                    ? 'text-emerald-600 dark:text-emerald-400'
                                                    : setup.timeframeBreakdown.marketStructureDetection.macroTrend.toLowerCase().includes('bear')
                                                    ? 'text-rose-600 dark:text-rose-400'
                                                    : 'text-slate-800 dark:text-slate-200'
                                            }`}>
                                                {setup.timeframeBreakdown.marketStructureDetection.macroTrend}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800/80 flex flex-col gap-0.5 shadow-xs">
                                        <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                                            {setup.timeframeBreakdown.marketStructureDetection.detectedTimeframe} Active Structure Forming
                                        </span>
                                        <div className="flex items-center gap-1.5">
                                            {setup.timeframeBreakdown.marketStructureDetection.formingStructure.toLowerCase().includes('bull') ? (
                                                <TrendingUp size={14} className="text-emerald-500 shrink-0" />
                                            ) : (
                                                <TrendingDown size={14} className="text-rose-500 shrink-0" />
                                            )}
                                            <span className={`font-black text-xs ${
                                                setup.timeframeBreakdown.marketStructureDetection.formingStructure.toLowerCase().includes('bull')
                                                    ? 'text-emerald-600 dark:text-emerald-400'
                                                    : setup.timeframeBreakdown.marketStructureDetection.formingStructure.toLowerCase().includes('bear')
                                                    ? 'text-rose-600 dark:text-rose-400'
                                                    : 'text-slate-800 dark:text-slate-200'
                                            }`}>
                                                {setup.timeframeBreakdown.marketStructureDetection.formingStructure}
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                {/* Dynamic Structural Assessment Narrative */}
                                <div className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-300 bg-white/60 dark:bg-slate-900/50 p-2.5 rounded-lg border border-slate-200/60 dark:border-slate-800/60 shadow-xs">
                                    <div className="font-bold text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1 flex items-center gap-1">
                                        <AlertCircle size={11} className={setup.timeframeBreakdown.marketStructureDetection.isConflictOrCounterTrend ? 'text-amber-500' : 'text-emerald-500'} />
                                        <span>Multi-Timeframe Structure Assessment</span>
                                    </div>
                                    <p>{setup.timeframeBreakdown.marketStructureDetection.summary}</p>
                                </div>

                                {/* Key Trigger Levels if available */}
                                {setup.timeframeBreakdown.marketStructureDetection.triggerLevels && (
                                    <div className="flex flex-wrap items-center gap-3 pt-1 text-[10px] font-mono text-slate-600 dark:text-slate-400">
                                        {setup.timeframeBreakdown.marketStructureDetection.triggerLevels.confirmationTrigger && (
                                            <span>BOS Confirmation: <strong className="text-slate-900 dark:text-white font-bold">{setup.timeframeBreakdown.marketStructureDetection.triggerLevels.confirmationTrigger}</strong></span>
                                        )}
                                        {setup.timeframeBreakdown.marketStructureDetection.triggerLevels.confirmationTrigger && setup.timeframeBreakdown.marketStructureDetection.triggerLevels.invalidationTrigger && (
                                            <span>•</span>
                                        )}
                                        {setup.timeframeBreakdown.marketStructureDetection.triggerLevels.invalidationTrigger && (
                                            <span>Invalidation / SL: <strong className="text-slate-900 dark:text-white font-bold">{setup.timeframeBreakdown.marketStructureDetection.triggerLevels.invalidationTrigger}</strong></span>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Higher Timeframe */}
                        <div className="pt-2 first:pt-0">
                            <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                                <span className="font-black uppercase text-[10px] tracking-widest text-indigo-500">
                                    {setup.timeframeBreakdown.higherTimeframe.timeframe} (Higher Timeframe)
                                </span>
                                <div className="flex items-center gap-2">
                                    <span className="font-bold text-[11px] text-slate-700 dark:text-slate-300">
                                        {setup.timeframeBreakdown.higherTimeframe.trend}
                                    </span>
                                    {setup.timeframeBreakdown.higherTimeframe.formingStructure && (
                                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                                            {setup.timeframeBreakdown.higherTimeframe.formingStructure}
                                        </span>
                                    )}
                                </div>
                            </div>
                            <p className="text-slate-600 dark:text-slate-400 leading-relaxed mb-1">
                                {setup.timeframeBreakdown.higherTimeframe.summary}
                            </p>
                            <span className="text-[10px] font-mono text-slate-500">
                                {setup.timeframeBreakdown.higherTimeframe.keyLevels}
                            </span>
                        </div>

                        {/* Intermediate Timeframe */}
                        <div className="pt-3">
                            <div className="flex items-center justify-between mb-1">
                                <span className="font-black uppercase text-[10px] tracking-widest text-emerald-500">
                                    {setup.timeframeBreakdown.intermediateTimeframe.timeframe} (Intermediate Structure)
                                </span>
                                <span className="font-bold text-[11px] text-slate-700 dark:text-slate-300">
                                    {setup.timeframeBreakdown.intermediateTimeframe.structure}
                                </span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                                {setup.timeframeBreakdown.intermediateTimeframe.summary}
                            </p>
                        </div>

                        {/* Lower Timeframe */}
                        <div className="pt-3">
                            <div className="flex items-center justify-between mb-1">
                                <span className="font-black uppercase text-[10px] tracking-widest text-teal-500">
                                    {setup.timeframeBreakdown.lowerTimeframe.timeframe} ({setup.timeframeSelected || '5M'} Execution Trigger)
                                </span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                                {setup.timeframeBreakdown.lowerTimeframe.entryTrigger}
                            </p>
                        </div>
                    </div>
                )}
            </div>

            {/* Structural Analysis Summary */}
            <div className="p-3.5 rounded-xl bg-slate-100/70 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-800/70 text-xs">
                <span className="font-black uppercase tracking-wider text-[10px] text-slate-400 block mb-1.5">
                    Structural Rationale & Price Action
                </span>
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed mb-2">
                    {setup.structuralAnalysis.tradeRationale}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/50 dark:border-slate-800/50 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    <span>Key Support: <strong className="text-slate-800 dark:text-slate-200">{setup.structuralAnalysis.keySupport}</strong></span>
                    <span>•</span>
                    <span>Key Resistance: <strong className="text-slate-800 dark:text-slate-200">{setup.structuralAnalysis.keyResistance}</strong></span>
                    <span>•</span>
                    <span>BOS Reference: <strong className="text-slate-800 dark:text-slate-200">{setup.structuralAnalysis.breakOfStructureLevel}</strong></span>
                </div>
            </div>
        </div>
    );
};
