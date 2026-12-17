import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
    Calendar, 
    Globe, 
    Filter, 
    Search, 
    RefreshCw, 
    Zap, 
    AlertTriangle, 
    Clock, 
    TrendingUp, 
    TrendingDown, 
    ArrowLeft, 
    Bot, 
    CheckCircle2, 
    X, 
    Copy, 
    Share2, 
    ShieldAlert, 
    Layers, 
    Sparkles, 
    ChevronRight,
    ExternalLink,
    Info,
    ArrowUpRight,
    ArrowDownRight
} from 'lucide-react';
import { fetchLiveEconomicEvents, analyzeEconomicEvent, EconomicEvent, EventAnalysisResult, EventAnalysisQueueStatus } from '../services/economicEventService';
import { findChatModelConfig } from '../services/retryUtils';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { Loader } from './Loader';
import { useAuthContext } from './contexts/AuthContext';
import { checkCanUseAi, recordAiUsage } from '../services/dailyAiUsageService';

interface EventPageProps {
    onBack: () => void;
    onNavigateToChat?: (initialQuery?: string) => void;
}

const CURRENCIES = [
    { code: 'ALL', label: 'All Currencies', flag: '🌐' },
    { code: 'USD', label: 'USD (US Dollar)', flag: '🇺🇸' },
    { code: 'EUR', label: 'EUR (Euro)', flag: '🇪🇺' },
    { code: 'GBP', label: 'GBP (British Pound)', flag: '🇬🇧' },
    { code: 'JPY', label: 'JPY (Japanese Yen)', flag: '🇯🇵' },
    { code: 'AUD', label: 'AUD (Australian Dollar)', flag: '🇦🇺' },
    { code: 'CAD', label: 'CAD (Canadian Dollar)', flag: '🇨🇦' },
    { code: 'NZD', label: 'NZD (New Zealand Dollar)', flag: '🇳🇿' },
    { code: 'CHF', label: 'CHF (Swiss Franc)', flag: '🇨🇭' },
    { code: 'CNY', label: 'CNY (Chinese Yuan)', flag: '🇨🇳' }
];

export const EventPage: React.FC<EventPageProps> = ({ onBack, onNavigateToChat }) => {
    const { userMetadata } = useAuthContext();
    const [events, setEvents] = useState<EconomicEvent[]>([]);
    const [isLoadingEvents, setIsLoadingEvents] = useState<boolean>(true);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [selectedCurrency, setSelectedCurrency] = useState<string>('ALL');
    const [selectedImpact, setSelectedImpact] = useState<string>('ALL');
    const [selectedTimeframe, setSelectedTimeframe] = useState<'ALL' | 'TODAY' | 'TOMORROW' | 'UPCOMING' | 'RELEASED'>('ALL');
    const [searchQuery, setSearchQuery] = useState<string>('');

    // AI Analysis State
    const [activeEventForAnalysis, setActiveEventForAnalysis] = useState<EconomicEvent | null>(null);
    const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
    const [analysisResult, setAnalysisResult] = useState<EventAnalysisResult | null>(null);
    const [analysisError, setAnalysisError] = useState<string | null>(null);
    const [queuedEventStatuses, setQueuedEventStatuses] = useState<Record<string, EventAnalysisQueueStatus>>({});
    const [copied, setCopied] = useState<boolean>(false);
    const activeEventRef = React.useRef<EconomicEvent | null>(null);

    useEffect(() => {
        activeEventRef.current = activeEventForAnalysis;
    }, [activeEventForAnalysis]);

    const loadEvents = useCallback(async () => {
        setIsLoadingEvents(true);
        setFetchError(null);
        try {
            const data = await fetchLiveEconomicEvents('USD,EUR,GBP,JPY,AUD,CAD,NZD,CHF,CNY', 'high,medium,low', 7);
            setEvents(data);
        } catch (err: any) {
            console.error('[EventPage] Failed to fetch events:', err);
            setFetchError(err.message || 'Failed to load live economic calendar events');
        } finally {
            setIsLoadingEvents(false);
        }
    }, []);

    useEffect(() => {
        loadEvents();
    }, [loadEvents]);

    // Filter Logic
    const filteredEvents = useMemo(() => {
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const endOfToday = startOfToday + 24 * 60 * 60 * 1000 - 1;
        const endOfTomorrow = endOfToday + 24 * 60 * 60 * 1000;

        return events.filter(evt => {
            // Currency
            if (selectedCurrency !== 'ALL' && evt.currency !== selectedCurrency) return false;

            // Impact
            if (selectedImpact !== 'ALL' && evt.impact !== selectedImpact.toLowerCase()) return false;

            // Search Query
            if (searchQuery.trim().length > 0) {
                const q = searchQuery.toLowerCase().trim();
                const matchesTitle = evt.title.toLowerCase().includes(q);
                const matchesCurrency = evt.currency.toLowerCase().includes(q);
                if (!matchesTitle && !matchesCurrency) return false;
            }

            // Timeframe
            const evtTime = new Date(evt.time).getTime();
            if (selectedTimeframe === 'TODAY') {
                if (evtTime < startOfToday || evtTime > endOfToday) return false;
            } else if (selectedTimeframe === 'TOMORROW') {
                if (evtTime <= endOfToday || evtTime > endOfTomorrow) return false;
            } else if (selectedTimeframe === 'UPCOMING') {
                if (evtTime < Date.now()) return false;
            } else if (selectedTimeframe === 'RELEASED') {
                if (evt.actual === 'Pending' && evtTime > Date.now()) return false;
            }

            return true;
        });
    }, [events, selectedCurrency, selectedImpact, selectedTimeframe, searchQuery]);

    const handleRunAnalysis = async (evt: EconomicEvent) => {
        const quotaCheck = checkCanUseAi(userMetadata?.uid, 'general', userMetadata);
        if (!quotaCheck.allowed) {
            setActiveEventForAnalysis(evt);
            activeEventRef.current = evt;
            setAnalysisResult(null);
            setAnalysisError(quotaCheck.reason || 'Daily AI Limit Reached: Event AI Analysis is capped at 1 request per day.');
            setIsAnalyzing(false);
            return;
        }
        setActiveEventForAnalysis(evt);
        activeEventRef.current = evt;
        setIsAnalyzing(true);
        setAnalysisResult(null);
        setAnalysisError(null);

        try {
            await recordAiUsage(userMetadata?.uid, 'general', userMetadata);
            const res = await analyzeEconomicEvent(evt, undefined, (queueStatus) => {
                setQueuedEventStatuses((prev) => ({
                    ...prev,
                    [evt.id]: queueStatus,
                }));
            });
            if (activeEventRef.current?.id === evt.id) {
                setAnalysisResult(res);
            }
        } catch (err: any) {
            console.error('[EventPage] AI Event analysis error:', err);
            if (activeEventRef.current?.id === evt.id) {
                setAnalysisError(err.message || 'Failed to generate AI fundamental event analysis');
            }
        } finally {
            setQueuedEventStatuses((prev) => {
                const next = { ...prev };
                delete next[evt.id];
                return next;
            });
            if (activeEventRef.current?.id === evt.id) {
                setIsAnalyzing(false);
            }
        }
    };

    const getFlag = (code: string) => {
        const match = CURRENCIES.find(c => c.code === code);
        return match ? match.flag : '🌐';
    };

    const formatEventTime = (isoString: string) => {
        try {
            const d = new Date(isoString);
            if (isNaN(d.getTime())) return isoString;
            
            const hours = d.getHours().toString().padStart(2, '0');
            const mins = d.getMinutes().toString().padStart(2, '0');
            const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            
            return `${dateStr} @ ${hours}:${mins} Local`;
        } catch {
            return isoString;
        }
    };

    const getTimeCountdown = (isoString: string) => {
        const diffMs = new Date(isoString).getTime() - Date.now();
        if (diffMs < 0) return { label: 'Released / Past', isPast: true };

        const totalMins = Math.floor(diffMs / (1000 * 60));
        const hours = Math.floor(totalMins / 60);
        const mins = totalMins % 60;

        if (hours > 24) {
            const days = Math.floor(hours / 24);
            return { label: `In ${days}d ${hours % 24}h`, isPast: false };
        }
        if (hours > 0) {
            return { label: `In ${hours}h ${mins}m`, isPast: false };
        }
        return { label: `In ${mins} mins`, isPast: false, isImminent: mins < 30 };
    };

    const copyAnalysisToClipboard = () => {
        if (!analysisResult) return;
        const buyList = (analysisResult.assetsToBuy || []).map(a => `  - BUY ${a.symbol}: ${a.reason}`).join('\n');
        const sellList = (analysisResult.assetsToSell || []).map(a => `  - SELL ${a.symbol}: ${a.reason}`).join('\n');
        const rulesList = (analysisResult.pairOutcomeRules || []).map(r => `  * ${r}`).join('\n');
        const reasonsList = Array.isArray(analysisResult.fundamentalReasons)
            ? analysisResult.fundamentalReasons.map(r => `  * ${r}`).join('\n')
            : (analysisResult.fundamentalReasons || '');

        const text = `
=== GREYALPHA AI FUNDAMENTAL EVENT ANALYSIS ===
Event: ${analysisResult.eventTitle} (${analysisResult.currency})
Impact: ${analysisResult.impactRating}

OVERVIEW:
${analysisResult.overview}

PRIMARY DIRECTIONAL BIAS: ${analysisResult.directionalBias || 'BULLISH'} ${analysisResult.biasHeadline ? `(${analysisResult.biasHeadline})` : ''}

DIRECT CURRENCY PAIR RULES:
${rulesList || 'N/A'}

ASSETS TO BUY:
${buyList || 'None specified'}

ASSETS TO SELL:
${sellList || 'None specified'}

INSTITUTIONAL FUNDAMENTAL REASONS:
${reasonsList}

VOLATILITY ADVISORY:
${analysisResult.volatilityWarning}
`.trim();

        navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    return (
        <div className="min-h-screen bg-[#f4f6fa] dark:bg-[#090d16] midnight:bg-black text-slate-900 dark:text-slate-100 flex flex-col font-sans relative overflow-x-hidden transition-colors duration-300">
            {/* Top Navigation Header */}
            <header className="sticky top-0 z-50 bg-white/95 dark:bg-[#0d1322]/90 midnight:bg-black/95 backdrop-blur-xl border-b border-slate-200/80 dark:border-slate-800/80 midnight:border-white/15 px-2.5 sm:px-8 py-2.5 sm:py-3.5 shadow-sm dark:shadow-lg">
              <div className="w-full max-w-7xl mx-auto flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 sm:gap-4 min-w-0">
                    <button
                        onClick={onBack}
                        className="p-1.5 sm:p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/70 dark:hover:bg-slate-700/80 midnight:bg-black midnight:hover:bg-zinc-900 text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-all duration-200 border border-slate-200 dark:border-slate-700/50 midnight:border-white/15 cursor-pointer flex items-center gap-1.5 text-xs font-semibold shrink-0"
                    >
                        <ArrowLeft size={16} />
                        <span className="hidden sm:inline">Back to Hub</span>
                    </button>
                    <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 midnight:bg-white/15 hidden sm:block" />
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="p-1.5 sm:p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hidden sm:block">
                            <Globe size={18} />
                        </div>
                        <div className="min-w-0">
                            <h1 className="text-sm sm:text-lg font-black tracking-tight text-slate-900 dark:text-white flex items-center gap-2 truncate">
                                Economic Event Terminal
                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 dark:border-emerald-500/40 hidden sm:inline">
                                    ShowMyTrades API
                                </span>
                            </h1>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:block">
                                Real-time global financial calendar & AI fundamental pair impact engine
                            </p>
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                    <button
                        onClick={loadEvents}
                        disabled={isLoadingEvents}
                        className="p-1.5 sm:p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700 midnight:bg-black midnight:hover:bg-zinc-900 text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-all border border-slate-200 dark:border-slate-700/60 midnight:border-white/15 cursor-pointer flex items-center gap-1.5 text-xs font-semibold"
                        title="Refresh Economic Calendar"
                    >
                        <RefreshCw size={14} className={isLoadingEvents ? 'animate-spin text-emerald-500 dark:text-emerald-400' : ''} />
                        <span className="hidden md:inline">Refresh Data</span>
                    </button>
                    <FullscreenToggleButton />
                    <ThemeToggleButton />
                </div>
              </div>
            </header>

            {/* Main Content Area */}
            <main className="flex-1 w-full max-w-7xl mx-auto p-2.5 sm:p-6 lg:px-8 flex flex-col gap-4 sm:gap-6 pb-24 md:pb-8">
                {/* Search & Filters Toolbar */}
                <div className="bg-white dark:bg-[#0f172a]/80 midnight:bg-black backdrop-blur-xl border border-slate-200 dark:border-slate-800 midnight:border-white/15 rounded-2xl p-4 sm:p-5 flex flex-col gap-4 shadow-sm dark:shadow-xl">
                    <div className="flex flex-col md:flex-row items-center justify-between gap-3">
                        {/* Search Input */}
                        <div className="relative w-full md:w-80">
                            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                placeholder="Search events (e.g. CPI, NFP, FOMC)..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="w-full pl-10 pr-4 py-2 bg-slate-50 dark:bg-slate-900/90 midnight:bg-black border border-slate-200 dark:border-slate-700/80 midnight:border-white/15 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition-all"
                            />
                            {searchQuery && (
                                <button 
                                    onClick={() => setSearchQuery('')}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                                >
                                    <X size={14} />
                                </button>
                            )}
                        </div>

                        {/* Timeframe Filter Tabs */}
                        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900/90 midnight:bg-black rounded-xl border border-slate-200 dark:border-slate-800/80 midnight:border-white/15 w-full md:w-auto overflow-x-auto">
                            {[
                                { key: 'ALL', label: 'All 7 Days' },
                                { key: 'TODAY', label: 'Today' },
                                { key: 'TOMORROW', label: 'Tomorrow' },
                                { key: 'UPCOMING', label: 'Upcoming' },
                                { key: 'RELEASED', label: 'Released' }
                            ].map((tf) => (
                                <button
                                    key={tf.key}
                                    onClick={() => setSelectedTimeframe(tf.key as any)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap cursor-pointer ${
                                        selectedTimeframe === tf.key
                                            ? 'bg-emerald-500 text-white shadow-md'
                                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-white dark:hover:bg-slate-800/60 midnight:hover:bg-zinc-900'
                                    }`}
                                >
                                    {tf.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Secondary Filter Row: Currency & Impact */}
                    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-slate-800/80 midnight:border-white/15">
                        {/* Currency Filter Pills */}
                        <div className="flex items-center gap-1.5 overflow-x-auto w-full pb-1 sm:pb-0 no-scrollbar">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 shrink-0 mr-1 flex items-center gap-1">
                                <Filter size={11} /> Currency:
                            </span>
                            {CURRENCIES.map((curr) => (
                                <button
                                    key={curr.code}
                                    onClick={() => setSelectedCurrency(curr.code)}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all shrink-0 cursor-pointer flex items-center gap-1.5 border ${
                                        selectedCurrency === curr.code
                                            ? 'bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 dark:border-emerald-500/50 shadow-xs'
                                            : 'bg-slate-100 dark:bg-slate-900/60 midnight:bg-black text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 midnight:border-white/15 hover:bg-slate-200 dark:hover:bg-slate-800 midnight:hover:bg-zinc-900 hover:text-slate-900 dark:hover:text-slate-200'
                                    }`}
                                >
                                    <span>{curr.flag}</span>
                                    <span>{curr.code}</span>
                                </button>
                            ))}
                        </div>

                        {/* Impact Filter Pills */}
                        <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mr-1">
                                Impact:
                            </span>
                            {[
                                { code: 'ALL', label: 'All', style: 'bg-slate-200 text-slate-900 border-slate-300 dark:bg-slate-800 dark:text-white dark:border-slate-700 midnight:bg-zinc-900 midnight:text-white midnight:border-white/25' },
                                { code: 'HIGH', label: 'High', style: 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40' },
                                { code: 'MEDIUM', label: 'Medium', style: 'bg-amber-500/15 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40' },
                                { code: 'LOW', label: 'Low', style: 'bg-blue-500/15 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 border-blue-500/40' }
                            ].map((imp) => (
                                <button
                                    key={imp.code}
                                    onClick={() => setSelectedImpact(imp.code)}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider transition-all border cursor-pointer ${
                                        selectedImpact === imp.code
                                            ? `${imp.style} font-black shadow-xs`
                                            : 'bg-slate-100 dark:bg-slate-900/60 midnight:bg-black text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 midnight:border-white/15 hover:bg-slate-200 dark:hover:bg-slate-800 midnight:hover:bg-zinc-900 hover:text-slate-900 dark:hover:text-slate-200'
                                    }`}
                                >
                                    {imp.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>

                {/* Events Feed List */}
                <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between px-1">
                        <span className="text-xs font-bold uppercase tracking-widest text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                            <Calendar size={14} className="text-emerald-600 dark:text-emerald-400" />
                            Events Stream ({filteredEvents.length} events found)
                        </span>
                        {selectedCurrency !== 'ALL' || selectedImpact !== 'ALL' || selectedTimeframe !== 'ALL' || searchQuery ? (
                            <button
                                onClick={() => {
                                    setSelectedCurrency('ALL');
                                    setSelectedImpact('ALL');
                                    setSelectedTimeframe('ALL');
                                    setSearchQuery('');
                                }}
                                className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                            >
                                Reset All Filters
                            </button>
                        ) : null}
                    </div>

                    {isLoadingEvents ? (
                        <div className="p-12 bg-white dark:bg-[#0f172a]/60 midnight:bg-black border border-slate-200 dark:border-slate-800 midnight:border-white/15 rounded-2xl flex flex-col items-center justify-center gap-3 shadow-sm">
                            <Loader />
                            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Fetching live economic calendar from ShowMyTrades API...</p>
                        </div>
                    ) : fetchError ? (
                        <div className="p-8 bg-rose-500/10 border border-rose-500/30 rounded-2xl flex flex-col items-center justify-center text-center gap-3">
                            <AlertTriangle size={28} className="text-rose-500 dark:text-rose-400" />
                            <div>
                                <h3 className="text-sm font-bold text-rose-700 dark:text-rose-300">Failed to Load Calendar Data</h3>
                                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-md">{fetchError}</p>
                            </div>
                            <button
                                onClick={loadEvents}
                                className="px-4 py-2 bg-rose-500/15 dark:bg-rose-500/20 hover:bg-rose-500/25 dark:hover:bg-rose-500/30 text-rose-700 dark:text-rose-300 border border-rose-500/40 rounded-xl text-xs font-bold transition-all cursor-pointer"
                            >
                                Retry Connection
                            </button>
                        </div>
                    ) : filteredEvents.length === 0 ? (
                        <div className="p-12 bg-white dark:bg-[#0f172a]/40 midnight:bg-black border border-slate-200 dark:border-slate-800/80 midnight:border-white/15 rounded-2xl flex flex-col items-center justify-center text-center gap-3 shadow-sm">
                            <Info size={28} className="text-slate-400 dark:text-slate-500" />
                            <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">No events matched your current filter criteria.</p>
                            <p className="text-xs text-slate-500">Try adjusting your currency, impact, or search terms.</p>
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 gap-3">
                            {filteredEvents.map((evt) => {
                                const countdown = getTimeCountdown(evt.time);
                                const isHigh = evt.impact === 'high';
                                const isMed = evt.impact === 'medium';

                                return (
                                    <motion.div
                                        key={evt.id}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ duration: 0.2 }}
                                        className={`group relative bg-white hover:bg-slate-50/90 dark:bg-[#0f172a]/80 dark:hover:bg-[#131d35] midnight:bg-black midnight:hover:bg-zinc-950 border transition-all duration-200 rounded-2xl p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-sm dark:shadow-md ${
                                            isHigh 
                                                ? 'border-rose-500/30 hover:border-rose-500/60 midnight:border-rose-500/30 midnight:hover:border-rose-500/50' 
                                                : isMed 
                                                ? 'border-amber-500/30 hover:border-amber-500/60 midnight:border-amber-500/30 midnight:hover:border-amber-500/50' 
                                                : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700 midnight:border-white/15 midnight:hover:border-white/30'
                                        }`}
                                    >
                                        {/* Left Info Column */}
                                        <div className="flex items-start gap-3.5 flex-1 min-w-0">
                                            {/* Flag & Currency Avatar */}
                                            <div className="flex flex-col items-center justify-center p-2.5 bg-slate-100 dark:bg-slate-900 midnight:bg-black rounded-xl border border-slate-200 dark:border-slate-800 midnight:border-white/15 shrink-0 w-14 h-14">
                                                <span className="text-2xl leading-none">{getFlag(evt.currency)}</span>
                                                <span className="text-[10px] font-black uppercase text-slate-700 dark:text-slate-300 mt-0.5">{evt.currency}</span>
                                            </div>

                                            {/* Event Details */}
                                            <div className="flex flex-col gap-1 min-w-0">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    {/* Impact Badge */}
                                                    <span className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border ${
                                                        isHigh 
                                                            ? 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-400 border-rose-500/30 dark:border-rose-500/40' 
                                                            : isMed 
                                                            ? 'bg-amber-500/15 dark:bg-amber-500/20 text-amber-700 dark:text-amber-400 border-amber-500/30 dark:border-amber-500/40' 
                                                            : 'bg-blue-500/15 dark:bg-blue-500/20 text-blue-700 dark:text-blue-400 border-blue-500/30 dark:border-blue-500/40'
                                                    }`}>
                                                        {evt.impact} Impact
                                                    </span>

                                                    {/* Countdown / Status Badge */}
                                                    <span className={`px-2 py-0.5 rounded-md text-[9px] font-bold border flex items-center gap-1 ${
                                                        countdown.isImminent 
                                                            ? 'bg-rose-500/20 dark:bg-rose-500/30 text-rose-700 dark:text-rose-300 border-rose-500/40 dark:border-rose-500/50 animate-pulse' 
                                                            : countdown.isPast 
                                                            ? 'bg-slate-100 dark:bg-slate-800/80 midnight:bg-black text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 midnight:border-white/15' 
                                                            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                                                    }`}>
                                                        <Clock size={10} />
                                                        {countdown.label}
                                                    </span>

                                                    {/* Time Format */}
                                                    <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                                                        {formatEventTime(evt.time)}
                                                    </span>
                                                </div>

                                                <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors truncate">
                                                    {evt.title}
                                                </h3>

                                                {/* Figures Bar: Previous / Forecast / Actual */}
                                                <div className="flex items-center gap-4 text-xs mt-1 text-slate-700 dark:text-slate-300 font-mono">
                                                    <div>
                                                        <span className="text-[10px] text-slate-500 uppercase font-sans mr-1">Forecast:</span>
                                                        <span className="font-bold text-emerald-600 dark:text-emerald-400">{evt.forecast || '-'}</span>
                                                    </div>
                                                    <div className="w-px h-3 bg-slate-200 dark:bg-slate-800 midnight:bg-white/15" />
                                                    <div>
                                                        <span className="text-[10px] text-slate-500 uppercase font-sans mr-1">Previous:</span>
                                                        <span className="font-medium text-slate-700 dark:text-slate-300">{evt.previous || '-'}</span>
                                                    </div>
                                                    <div className="w-px h-3 bg-slate-200 dark:bg-slate-800 midnight:bg-white/15" />
                                                    <div>
                                                        <span className="text-[10px] text-slate-500 uppercase font-sans mr-1">Actual:</span>
                                                        <span className={`font-bold ${
                                                            evt.actual !== 'Pending' && evt.actual 
                                                                ? 'text-amber-600 dark:text-amber-400 font-black' 
                                                                : 'text-slate-500 italic'
                                                        }`}>
                                                            {evt.actual || 'Pending'}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Right Action Button Column */}
                                        <div className="shrink-0 w-full md:w-auto flex items-center justify-end pt-2 md:pt-0 border-t md:border-t-0 border-slate-200/80 dark:border-slate-800/80 midnight:border-white/15">
                                            {(() => {
                                                const eventQueue = queuedEventStatuses[evt.id];
                                                const isEventQueued = Boolean(
                                                    eventQueue &&
                                                    (eventQueue.status === 'queued' || eventQueue.status === 'running' || eventQueue.status === 'waiting_retry')
                                                );
                                                return (
                                                    <button
                                                        onClick={() => handleRunAnalysis(evt)}
                                                        className={`w-full md:w-auto px-4 py-2.5 rounded-xl font-bold text-xs transition-all cursor-pointer flex items-center justify-center gap-2 ${
                                                            isEventQueued
                                                                ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/40 shadow-sm'
                                                                : 'bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white shadow-lg shadow-emerald-500/20 hover:shadow-emerald-500/40'
                                                        }`}
                                                    >
                                                        {isEventQueued ? (
                                                            <>
                                                                <RefreshCw size={14} className="animate-spin text-amber-500" />
                                                                <span>
                                                                    {eventQueue.status === 'waiting_retry'
                                                                        ? `Queued (Model 7 • Retry #${eventQueue.attempt + 1})`
                                                                        : `Queued (Model 7 • Try #${eventQueue.attempt})`}
                                                                </span>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <Sparkles size={14} className="text-emerald-100" />
                                                                <span>Analyze Event with AI</span>
                                                            </>
                                                        )}
                                                    </button>
                                                );
                                            })()}
                                        </div>
                                    </motion.div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </main>

                {/* AI Event Analysis Modal / Drawer */}
                <AnimatePresence>
                    {(activeEventForAnalysis || isAnalyzing) && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-slate-900/50 dark:bg-black/80 midnight:bg-black/90 backdrop-blur-md">
                            <motion.div
                                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                                animate={{ opacity: 1, scale: 1, y: 0 }}
                                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                                transition={{ duration: 0.2 }}
                                className="bg-white dark:bg-[#0f172a] midnight:bg-black border border-slate-200 dark:border-slate-800 midnight:border-white/20 rounded-3xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
                            >
                                {/* Modal Header */}
                                <div className="px-6 py-4 bg-slate-50 dark:bg-slate-900/90 midnight:bg-black border-b border-slate-200 dark:border-slate-800 midnight:border-white/15 flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-600 dark:text-emerald-400">
                                            <Bot size={20} />
                                        </div>
                                        <div>
                                            <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                                                AI Fundamental Analysis
                                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 dark:border-emerald-500/40">
                                                    {findChatModelConfig(analysisResult?.modelUsed || 'gemini-4-hydrogen').label}
                                                </span>
                                            </h2>
                                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-md">
                                                {activeEventForAnalysis?.title} ({activeEventForAnalysis?.currency})
                                            </p>
                                        </div>
                                    </div>

                                    <button
                                        onClick={() => {
                                            setActiveEventForAnalysis(null);
                                            setAnalysisResult(null);
                                        }}
                                        className="p-2 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-800 midnight:bg-black midnight:hover:bg-zinc-900 border border-slate-200 dark:border-transparent midnight:border-white/15 rounded-xl cursor-pointer"
                                    >
                                        <X size={16} />
                                    </button>
                                </div>

                                {/* Modal Body */}
                                <div className="p-6 overflow-y-auto flex-1 flex flex-col gap-5 text-xs text-slate-700 dark:text-slate-200">
                                    {isAnalyzing ? (() => {
                                        const activeQueue = activeEventForAnalysis ? queuedEventStatuses[activeEventForAnalysis.id] : null;
                                        const isWaitingRetry = activeQueue?.status === 'waiting_retry';
                                        const retrySeconds = activeQueue?.nextRetryInMs
                                            ? Math.max(1, Math.ceil(activeQueue.nextRetryInMs / 1000))
                                            : 5;

                                        return (
                                            <div className="py-16 flex flex-col items-center justify-center text-center gap-4">
                                                <Loader />
                                                <div>
                                                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                                                        {isWaitingRetry
                                                            ? 'Model 7 Unavailable — Saved in Queue'
                                                            : 'Analyzing Economic Impact with Model 7...'}
                                                    </h3>
                                                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">
                                                        {isWaitingRetry
                                                            ? `Your request is saved in the queue (no duplicates). Waiting ${retrySeconds}s before auto-retry #${(activeQueue?.attempt || 1) + 1} until Model 7 completes it.`
                                                            : `Calculating currency pair directions and structural rules for ${activeEventForAnalysis?.currency} news release${activeQueue?.attempt && activeQueue.attempt > 1 ? ` (Attempt #${activeQueue.attempt})` : ''}.`}
                                                    </p>
                                                    {activeQueue && (
                                                        <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                                            <Clock size={11} />
                                                            <span>
                                                                Queue Status: {isWaitingRetry ? `Auto-Retry in ${retrySeconds}s` : `Active (Try #${activeQueue.attempt})`}
                                                            </span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })() : analysisError ? (
                                        <div className="p-6 bg-rose-500/10 border border-rose-500/30 rounded-2xl flex flex-col items-center text-center gap-3">
                                            <AlertTriangle size={28} className="text-rose-500 dark:text-rose-400" />
                                            <p className="text-sm font-bold text-rose-700 dark:text-rose-300">{analysisError}</p>
                                            <button
                                                onClick={() => activeEventForAnalysis && handleRunAnalysis(activeEventForAnalysis)}
                                                className="px-4 py-2 bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/40 rounded-xl font-bold cursor-pointer hover:bg-rose-500/25 dark:hover:bg-rose-500/30 transition-all"
                                            >
                                                Retry AI Analysis
                                            </button>
                                        </div>
                                    ) : analysisResult ? (
                                        <>
                                            {/* Event Overview Box */}
                                            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 midnight:bg-black border border-slate-200 dark:border-slate-800 midnight:border-white/15 flex flex-col gap-2">
                                                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                                                    <Info size={12} /> Macroeconomic Significance & Context
                                                </span>
                                                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed font-medium">
                                                    {analysisResult.overview}
                                                </p>
                                            </div>

                                            {/* 1. Primary Directional Bias & Pair Rules */}
                                            {(() => {
                                                const rules = analysisResult.pairOutcomeRules || 
                                                    analysisResult.bullishScenario?.pairOutcomeRules || 
                                                    analysisResult.bearishScenario?.pairOutcomeRules || [];
                                                const isBullish = String(analysisResult.directionalBias || '').toUpperCase().includes('BULL');

                                                return (
                                                    <div className={`p-4 rounded-2xl border flex flex-col gap-3.5 ${
                                                        isBullish 
                                                            ? 'bg-emerald-500/10 border-emerald-500/30' 
                                                            : 'bg-rose-500/10 border-rose-500/30'
                                                    }`}>
                                                        <div className="flex items-center justify-between flex-wrap gap-2">
                                                            <span className={`px-3 py-1 rounded-lg text-[11px] font-black uppercase tracking-wider border flex items-center gap-1.5 ${
                                                                isBullish 
                                                                    ? 'bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40' 
                                                                    : 'bg-rose-500/15 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40'
                                                            }`}>
                                                                {isBullish ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                                                                PRIMARY DIRECTIONAL BIAS: {analysisResult.directionalBias || (isBullish ? 'BULLISH' : 'BEARISH')}
                                                            </span>
                                                            {analysisResult.biasHeadline && (
                                                                <span className="text-[11px] text-slate-700 dark:text-slate-300 font-bold font-mono">
                                                                    {analysisResult.biasHeadline}
                                                                </span>
                                                            )}
                                                        </div>

                                                        {rules.length > 0 && (
                                                            <div className="flex flex-col gap-2 bg-white/80 dark:bg-slate-950/70 midnight:bg-black p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 midnight:border-white/15">
                                                                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                                                    DIRECT CURRENCY PAIR RULES:
                                                                </span>
                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                                    {rules.map((rule, idx) => (
                                                                        <div key={idx} className={`flex items-center gap-2 font-mono font-bold text-xs p-2 rounded-lg bg-slate-50 dark:bg-slate-900 midnight:bg-black border ${
                                                                            isBullish ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'border-rose-500/30 text-rose-700 dark:text-rose-300'
                                                                        }`}>
                                                                            {isBullish ? <ArrowUpRight size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" /> : <ArrowDownRight size={14} className="text-rose-600 dark:text-rose-400 shrink-0" />}
                                                                            <span>{rule}</span>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })()}

                                            {/* 2. Assets to BUY & Assets to SELL Grid */}
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                {/* ASSETS TO BUY */}
                                                <div className="p-4 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 midnight:bg-black border border-emerald-500/30 flex flex-col gap-3">
                                                    <div className="flex items-center gap-2 border-b border-emerald-500/20 pb-2">
                                                        <TrendingUp size={16} className="text-emerald-600 dark:text-emerald-400" />
                                                        <h4 className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                                                            Assets to BUY
                                                        </h4>
                                                    </div>

                                                    {analysisResult.assetsToBuy && analysisResult.assetsToBuy.length > 0 ? (
                                                        <div className="flex flex-col gap-2.5">
                                                            {analysisResult.assetsToBuy.map((item, idx) => (
                                                                <div key={idx} className="p-3 bg-white dark:bg-slate-900/90 midnight:bg-black rounded-xl border border-emerald-500/30 flex flex-col gap-1">
                                                                    <div className="flex items-center justify-between">
                                                                        <span className="px-2.5 py-0.5 rounded text-[10px] font-black uppercase bg-emerald-500 text-white font-mono">
                                                                            BUY {item.symbol}
                                                                        </span>
                                                                        <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">BULLISH OUTLOOK</span>
                                                                    </div>
                                                                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug mt-1">
                                                                        {item.reason}
                                                                    </p>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">No direct BUY pairings for this release posture.</p>
                                                    )}
                                                </div>

                                                {/* ASSETS TO SELL */}
                                                <div className="p-4 rounded-2xl bg-rose-50/70 dark:bg-rose-950/30 midnight:bg-black border border-rose-500/30 flex flex-col gap-3">
                                                    <div className="flex items-center gap-2 border-b border-rose-500/20 pb-2">
                                                        <TrendingDown size={16} className="text-rose-600 dark:text-rose-400" />
                                                        <h4 className="text-xs font-black uppercase tracking-wider text-rose-700 dark:text-rose-300">
                                                            Assets to SELL
                                                        </h4>
                                                    </div>

                                                    {analysisResult.assetsToSell && analysisResult.assetsToSell.length > 0 ? (
                                                        <div className="flex flex-col gap-2.5">
                                                            {analysisResult.assetsToSell.map((item, idx) => (
                                                                <div key={idx} className="p-3 bg-white dark:bg-slate-900/90 midnight:bg-black rounded-xl border border-rose-500/30 flex flex-col gap-1">
                                                                    <div className="flex items-center justify-between">
                                                                        <span className="px-2.5 py-0.5 rounded text-[10px] font-black uppercase bg-rose-500 text-white font-mono">
                                                                            SELL {item.symbol}
                                                                        </span>
                                                                        <span className="text-[10px] text-rose-600 dark:text-rose-400 font-bold">BEARISH OUTLOOK</span>
                                                                    </div>
                                                                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug mt-1">
                                                                        {item.reason}
                                                                    </p>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">No direct SELL pairings for this release posture.</p>
                                                    )}
                                                </div>
                                            </div>

                                            {/* 3. Institutional Fundamental Reasons */}
                                            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 midnight:bg-black border border-slate-200 dark:border-slate-800 midnight:border-white/15 flex flex-col gap-3">
                                                <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 midnight:border-white/15 pb-2">
                                                    <Sparkles size={16} className="text-amber-500 dark:text-amber-400" />
                                                    <h4 className="text-xs font-black uppercase tracking-wider text-amber-700 dark:text-amber-300">
                                                        Institutional Fundamental Reasons
                                                    </h4>
                                                </div>

                                                {Array.isArray(analysisResult.fundamentalReasons) ? (
                                                    <ul className="flex flex-col gap-2">
                                                        {analysisResult.fundamentalReasons.map((reason, idx) => (
                                                            <li key={idx} className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                                                                <span className="flex items-center justify-center w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-800 midnight:bg-zinc-900 text-amber-600 dark:text-amber-400 font-mono font-bold text-[10px] shrink-0 mt-0.5">
                                                                    {idx + 1}
                                                                </span>
                                                                <span>{reason}</span>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                ) : (
                                                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed font-medium">
                                                        {analysisResult.fundamentalReasons || analysisResult.expectedOutcome || 'Analysis generated based on central bank posture and macro consensus forecast.'}
                                                    </p>
                                                )}
                                            </div>

                                            {/* Volatility & Execution Warning */}
                                            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
                                                <ShieldAlert size={18} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                                <div className="flex flex-col gap-0.5">
                                                    <span className="text-[10px] font-black uppercase text-amber-700 dark:text-amber-300 tracking-wider">
                                                        Execution & Volatility Protection
                                                    </span>
                                                    <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
                                                        {analysisResult.volatilityWarning}
                                                    </p>
                                                </div>
                                            </div>
                                        </>
                                    ) : null}
                                </div>

                                {/* Modal Footer Actions */}
                                {analysisResult && (
                                    <div className="px-6 py-4 bg-slate-50 dark:bg-slate-900/90 midnight:bg-black border-t border-slate-200 dark:border-slate-800 midnight:border-white/15 flex items-center justify-between gap-3">
                                        <button
                                            onClick={copyAnalysisToClipboard}
                                            className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 midnight:bg-black midnight:hover:bg-zinc-900 text-slate-900 dark:text-white font-bold text-xs transition-all border border-slate-300 dark:border-slate-700 midnight:border-white/15 cursor-pointer flex items-center gap-2"
                                        >
                                            {copied ? <CheckCircle2 size={14} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={14} />}
                                            <span>{copied ? 'Copied Analysis!' : 'Copy Summary'}</span>
                                        </button>

                                        {onNavigateToChat && (
                                            <button
                                                onClick={() => {
                                                    const q = `Analyze the upcoming ${analysisResult.eventTitle} (${analysisResult.currency}) news event in detail with technical chart levels.`;
                                                    onNavigateToChat(q);
                                                }}
                                                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white font-bold text-xs transition-all shadow-md shadow-emerald-500/20 cursor-pointer flex items-center gap-2"
                                            >
                                                <Bot size={14} />
                                                <span>Discuss in AI Chat</span>
                                            </button>
                                        )}
                                    </div>
                                )}
                            </motion.div>
                        </div>
                    )}
                </AnimatePresence>
            </div>
        );
    };
