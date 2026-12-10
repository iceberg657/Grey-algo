import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
    Book,
    TrendingUp,
    Clock,
    DollarSign,
    Plus,
    Edit3,
    Trash2,
    Activity,
    ArrowUpRight,
    ArrowDownRight,
    Award,
    Search,
    ChevronLeft,
    BarChart3,
    Download,
    Check,
    X,
    LogOut
} from 'lucide-react';
import { Trade, SignalData } from '../types';
import { logTrade, updateTradeOutcome } from '../services/tradeLogger';
import { generateLessonFromTradeLog } from '../services/learningService';
import { useAuth } from '../hooks/useAuth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { collection, query, orderBy, limit, onSnapshot, doc, deleteDoc } from 'firebase/firestore';
import { PerformanceDashboard } from './PerformanceDashboard';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';

interface TradeJournalProps {
    onBack?: () => void;
    onLogout?: () => void;
}

export const TradeJournal: React.FC<TradeJournalProps> = ({ onBack, onLogout }) => {
    const { userMetadata } = useAuth();
    const [trades, setTrades] = useState<Trade[]>([]);
    const [filter, setFilter] = useState<'ALL' | 'Win' | 'Loss' | 'Pending' | 'No Trade'>('ALL');
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [showAnalytics, setShowAnalytics] = useState<boolean>(true);
    const [editingTradeId, setEditingTradeId] = useState<string | null>(null);
    const [savingId, setSavingId] = useState<string | null>(null);
    const [savedFeedbackId, setSavedFeedbackId] = useState<string | null>(null);

    // Journal form state for the active edited trade
    const [editOutcome, setEditOutcome] = useState<Trade['outcome']>('Win');
    const [editPnl, setEditPnl] = useState<string>('');
    const [editPips, setEditPips] = useState<string>('');
    const [editEntryPrice, setEditEntryPrice] = useState<string>('');
    const [editExitPrice, setEditExitPrice] = useState<string>('');
    const [editLotSize, setEditLotSize] = useState<string>('');
    const [editNotes, setEditNotes] = useState<string>('');

    // Manual trade modal/drawer state
    const [isCreatingManual, setIsCreatingManual] = useState<boolean>(false);
    const [manualAsset, setManualAsset] = useState<string>('EURUSD');
    const [manualSignal, setManualSignal] = useState<'BUY' | 'SELL'>('BUY');
    const [manualOutcome, setManualOutcome] = useState<Trade['outcome']>('Pending');
    const [manualEntry, setManualEntry] = useState<string>('');
    const [manualExit, setManualExit] = useState<string>('');
    const [manualSl, setManualSl] = useState<string>('');
    const [manualTp, setManualTp] = useState<string>('');
    const [manualLotSize, setManualLotSize] = useState<string>('');
    const [manualPnl, setManualPnl] = useState<string>('');
    const [manualPips, setManualPips] = useState<string>('');
    const [manualNotes, setManualNotes] = useState<string>('');

    useEffect(() => {
        if (!userMetadata?.uid) {
            setTrades([]);
            return;
        }

        const path = `users/${userMetadata.uid}/trades`;
        const tradesRef = collection(db, 'users', userMetadata.uid, 'trades');
        const q = query(tradesRef, orderBy('timestamp', 'desc'), limit(150));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const fetchedTrades: Trade[] = [];
                snapshot.forEach((docSnap) => {
                    fetchedTrades.push({ id: docSnap.id, ...docSnap.data() } as Trade);
                });
                setTrades(fetchedTrades);
            },
            (err) => {
                handleFirestoreError(err, OperationType.LIST, path);
            }
        );

        return () => unsubscribe();
    }, [userMetadata?.uid]);

    const openEditForm = (trade: Trade) => {
        setEditingTradeId(trade.id || null);
        setEditOutcome(trade.outcome);
        setEditPnl(trade.pnl !== undefined ? String(trade.pnl) : '');
        setEditPips(trade.pips !== undefined ? String(trade.pips) : '');
        setEditEntryPrice(
            trade.entryPrice !== undefined
                ? String(trade.entryPrice)
                : trade.signalData?.entryPoints?.[0] !== undefined
                ? String(trade.signalData.entryPoints[0])
                : ''
        );
        setEditExitPrice(trade.exitPrice !== undefined ? String(trade.exitPrice) : '');
        setEditLotSize(trade.lotSize !== undefined ? String(trade.lotSize) : '');
        setEditNotes(trade.notes || '');
    };

    const handleOutcomeToggle = (nextOutcome: Trade['outcome']) => {
        setEditOutcome(nextOutcome);
        if (editPnl.trim() !== '') {
            const num = parseFloat(editPnl);
            if (!Number.isNaN(num)) {
                if (nextOutcome === 'Loss' && num > 0) setEditPnl(String(-Math.abs(num)));
                else if (nextOutcome === 'Win' && num < 0) setEditPnl(String(Math.abs(num)));
                else if (nextOutcome === 'No Trade') setEditPnl('0');
            }
        }
    };

    const handleSaveEdit = async (tradeId: string) => {
        setSavingId(tradeId);
        try {
            let pnlNum = editPnl.trim() !== '' ? parseFloat(editPnl) : undefined;
            if (pnlNum !== undefined && !Number.isNaN(pnlNum)) {
                if (editOutcome === 'Loss' && pnlNum > 0) pnlNum = -Math.abs(pnlNum);
                if (editOutcome === 'Win' && pnlNum < 0) pnlNum = Math.abs(pnlNum);
            }
            const pipsNum = editPips.trim() !== '' ? parseFloat(editPips) : undefined;
            const entryNum = editEntryPrice.trim() !== '' ? parseFloat(editEntryPrice) : undefined;
            const exitNum = editExitPrice.trim() !== '' ? parseFloat(editExitPrice) : undefined;
            const lotNum = editLotSize.trim() !== '' ? parseFloat(editLotSize) : undefined;

            await updateTradeOutcome(tradeId, editOutcome, editNotes, {
                pnl: pnlNum,
                pips: pipsNum,
                entryPrice: entryNum,
                exitPrice: exitNum,
                lotSize: lotNum,
            });

            generateLessonFromTradeLog().catch((err) => console.error('Failed to generate neural lesson', err));
            setEditingTradeId(null);
            setSavedFeedbackId(tradeId);
            setTimeout(() => setSavedFeedbackId(null), 2000);
        } catch (err) {
            console.error('Failed to update trade journal entry', err);
        } finally {
            setSavingId(null);
        }
    };

    const handleDeleteTrade = async (tradeId: string) => {
        if (!userMetadata?.uid) return;
        const path = `users/${userMetadata.uid}/trades/${tradeId}`;
        try {
            await deleteDoc(doc(db, 'users', userMetadata.uid, 'trades', tradeId));
        } catch (err) {
            handleFirestoreError(err, OperationType.DELETE, path);
        }
    };

    const handleCreateManualTrade = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!userMetadata?.uid) return;

        const entryNum = manualEntry.trim() ? parseFloat(manualEntry) : undefined;
        const exitNum = manualExit.trim() ? parseFloat(manualExit) : undefined;
        const slNum = manualSl.trim() ? parseFloat(manualSl) : 0;
        const tpNum = manualTp.trim() ? parseFloat(manualTp) : 0;
        const lotNum = manualLotSize.trim() ? parseFloat(manualLotSize) : undefined;
        let pnlNum = manualPnl.trim() ? parseFloat(manualPnl) : undefined;
        if (pnlNum !== undefined && !Number.isNaN(pnlNum)) {
            if (manualOutcome === 'Loss' && pnlNum > 0) pnlNum = -Math.abs(pnlNum);
            if (manualOutcome === 'Win' && pnlNum < 0) pnlNum = Math.abs(pnlNum);
        }
        const pipsNum = manualPips.trim() ? parseFloat(manualPips) : undefined;

        const manualSignalData: SignalData = {
            id: `manual_${Date.now()}`,
            timestamp: Date.now(),
            asset: manualAsset.toUpperCase().trim(),
            timeframe: 'H1',
            signal: manualSignal,
            confidence: 100,
            priceAtSignal: entryNum || 0,
            entryPoints: entryNum ? [entryNum] : [0],
            entryType: 'Market Execution',
            stopLoss: slNum,
            takeProfits: tpNum ? [tpNum] : [0],
            reasoning: [manualNotes || 'Manual trade journal entry recorded by trader.'],
            insight: manualNotes || 'Manual execution log.',
        };

        try {
            await logTrade(manualSignalData, manualOutcome, manualNotes, {
                pnl: pnlNum,
                pips: pipsNum,
                entryPrice: entryNum,
                exitPrice: exitNum,
                lotSize: lotNum,
            });
            setIsCreatingManual(false);
            setManualEntry('');
            setManualExit('');
            setManualSl('');
            setManualTp('');
            setManualLotSize('');
            setManualPnl('');
            setManualPips('');
            setManualNotes('');
        } catch (err) {
            console.error('Failed to log manual trade', err);
        }
    };

    const filteredTrades = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return trades.filter((t) => {
            if (filter !== 'ALL' && t.outcome !== filter) return false;
            if (!q) return true;
            return (
                (t.asset || '').toLowerCase().includes(q) ||
                (t.notes || '').toLowerCase().includes(q) ||
                (t.signalData?.insight || '').toLowerCase().includes(q) ||
                (t.signal || '').toLowerCase().includes(q)
            );
        });
    }, [trades, filter, searchQuery]);

    const summary = useMemo(() => {
        const totalWins = trades.filter((t) => t.outcome === 'Win').length;
        const totalLosses = trades.filter((t) => t.outcome === 'Loss').length;
        const totalPending = trades.filter((t) => t.outcome === 'Pending').length;
        const closedCount = totalWins + totalLosses;
        const winRate = closedCount > 0 ? ((totalWins / closedCount) * 100).toFixed(1) : '0.0';
        const netPnl = trades.reduce((acc, t) => acc + (typeof t.pnl === 'number' ? t.pnl : 0), 0);
        const totalPips = trades.reduce((acc, t) => acc + (typeof t.pips === 'number' ? t.pips : 0), 0);
        const hasAnyPnl = trades.some((t) => typeof t.pnl === 'number');
        return { totalWins, totalLosses, totalPending, winRate, netPnl, totalPips, hasAnyPnl };
    }, [trades]);

    const handleExportCsv = () => {
        if (trades.length === 0) return;
        const headers = ['Date', 'Asset', 'Signal', 'Outcome', 'PnL ($)', 'Pips', 'Entry', 'Exit', 'Stop Loss', 'Take Profit', 'Lot Size', 'Notes'];
        const escape = (v: unknown) => {
            const s = String(v ?? '');
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const rows = trades.map((t) =>
            [
                escape(new Date(t.timestamp).toLocaleString()),
                escape(t.asset),
                escape(t.signal),
                escape(t.outcome),
                escape(t.pnl ?? ''),
                escape(t.pips ?? ''),
                escape(t.entryPrice ?? t.signalData?.entryPoints?.[0] ?? ''),
                escape(t.exitPrice ?? ''),
                escape(t.signalData?.stopLoss ?? ''),
                escape(t.signalData?.takeProfits?.[0] ?? ''),
                escape(t.lotSize ?? ''),
                escape(t.notes ?? ''),
            ].join(',')
        );
        const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `greyalpha_trade_journal_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    };

    return (
        <div className="min-h-screen w-full text-slate-800 dark:text-slate-100 font-sans flex flex-col pb-24 md:pb-10">
            {/* Sticky Full-Width Navigation Header */}
            <header className="sticky top-0 z-50 px-3 sm:px-6 lg:px-8 py-2.5 sm:py-3.5 border-b border-slate-300/40 dark:border-white/10 backdrop-blur-xl">
                <div className="w-full max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-4">
                    <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                        {onBack && (
                            <button
                                onClick={onBack}
                                className="p-2 rounded-xl bg-slate-200/70 dark:bg-slate-800/70 hover:bg-slate-300/70 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-all flex items-center gap-1.5 text-xs font-bold cursor-pointer shrink-0"
                                aria-label="Back to Dashboard"
                            >
                                <ChevronLeft size={16} />
                                <span className="hidden sm:inline">Hub</span>
                            </button>
                        )}
                        <div className="flex items-center gap-2 min-w-0">
                            <div className="p-1.5 sm:p-2 rounded-xl bg-emerald-500/15 text-emerald-500 border border-emerald-500/25 shrink-0">
                                <Book size={18} />
                            </div>
                            <div className="min-w-0">
                                <h1 className="text-sm sm:text-lg lg:text-xl font-black uppercase tracking-tight text-slate-900 dark:text-white truncate">
                                    Trade Journal
                                </h1>
                                <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 hidden sm:block truncate">
                                    Journal generated signals & record realized Profit / Loss values
                                </p>
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                        <button
                            onClick={() => setIsCreatingManual((prev) => !prev)}
                            className="flex items-center gap-1.5 px-2.5 sm:px-4 py-1.5 sm:py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-[11px] sm:text-xs font-black uppercase tracking-wider shadow-md shadow-emerald-500/20 cursor-pointer transition-all whitespace-nowrap"
                        >
                            <Plus size={14} />
                            <span className="hidden xs:inline sm:inline">Log Trade</span>
                        </button>
                        <FullscreenToggleButton />
                        <ThemeToggleButton />
                        {onLogout && (
                            <button
                                onClick={onLogout}
                                className="hidden sm:inline-flex items-center gap-1 p-2 rounded-xl text-slate-500 hover:text-rose-500 transition-colors cursor-pointer"
                                aria-label="Logout"
                                title="Sign Out"
                            >
                                <LogOut size={16} />
                            </button>
                        )}
                    </div>
                </div>
            </header>

            {/* Main Balanced-Width Content Container */}
            <main className="w-full max-w-7xl mx-auto px-2.5 sm:px-6 lg:px-8 pt-3 sm:pt-6 space-y-4 sm:space-y-6 flex-grow">
                {/* Compact KPI Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-4">
                    <div className="liquid-glass p-3 sm:p-4 rounded-2xl flex items-center justify-between">
                        <div>
                            <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Net Profit / Loss</p>
                            <h3 className={`text-lg sm:text-2xl font-black tabular-nums mt-0.5 ${summary.netPnl >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                {summary.netPnl >= 0 ? '+' : '-'}${Math.abs(summary.netPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </h3>
                        </div>
                        <div className={`p-2 sm:p-2.5 rounded-xl border ${summary.netPnl >= 0 ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : 'bg-rose-500/10 text-rose-500 border-rose-500/20'}`}>
                            <DollarSign size={18} />
                        </div>
                    </div>

                    <div className="liquid-glass p-3 sm:p-4 rounded-2xl flex items-center justify-between">
                        <div>
                            <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Win Rate</p>
                            <h3 className="text-lg sm:text-2xl font-black text-emerald-500 tabular-nums mt-0.5">{summary.winRate}%</h3>
                        </div>
                        <div className="p-2 sm:p-2.5 bg-emerald-500/10 text-emerald-500 rounded-xl border border-emerald-500/20">
                            <Award size={18} />
                        </div>
                    </div>

                    <div className="liquid-glass p-3 sm:p-4 rounded-2xl flex items-center justify-between">
                        <div>
                            <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Wins / Losses</p>
                            <h3 className="text-lg sm:text-2xl font-black tabular-nums mt-0.5">
                                <span className="text-emerald-500">{summary.totalWins}</span>
                                <span className="text-slate-400 mx-1">/</span>
                                <span className="text-rose-500">{summary.totalLosses}</span>
                            </h3>
                        </div>
                        <div className="p-2 sm:p-2.5 bg-indigo-500/10 text-indigo-500 rounded-xl border border-indigo-500/20">
                            <TrendingUp size={18} />
                        </div>
                    </div>

                    <div className="liquid-glass p-3 sm:p-4 rounded-2xl flex items-center justify-between">
                        <div>
                            <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Net Pips / Pts</p>
                            <h3 className={`text-lg sm:text-2xl font-black tabular-nums mt-0.5 ${summary.totalPips >= 0 ? 'text-sky-500' : 'text-rose-500'}`}>
                                {summary.totalPips >= 0 ? '+' : ''}{summary.totalPips.toFixed(1)}
                            </h3>
                        </div>
                        <div className="p-2 sm:p-2.5 bg-sky-500/10 text-sky-500 rounded-xl border border-sky-500/20">
                            <Activity size={18} />
                        </div>
                    </div>

                    <div className="liquid-glass p-3 sm:p-4 rounded-2xl flex items-center justify-between col-span-2 sm:col-span-1">
                        <div>
                            <p className="text-[9px] sm:text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Pending Review</p>
                            <h3 className="text-lg sm:text-2xl font-black text-amber-500 tabular-nums mt-0.5">{summary.totalPending}</h3>
                        </div>
                        <div className="p-2 sm:p-2.5 bg-amber-500/10 text-amber-500 rounded-xl border border-amber-500/20">
                            <Clock size={18} />
                        </div>
                    </div>
                </div>

                {/* Manual Trade Logger Form */}
                <AnimatePresence>
                    {isCreatingManual && (
                        <motion.form
                            initial={{ opacity: 0, y: -8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            onSubmit={handleCreateManualTrade}
                            className="liquid-glass p-4 sm:p-6 rounded-2xl border border-emerald-500/30 shadow-2xl space-y-4"
                        >
                            <div className="flex justify-between items-center border-b border-slate-300/40 dark:border-white/10 pb-2.5">
                                <h3 className="text-sm sm:text-base font-black uppercase tracking-wider text-slate-900 dark:text-white">
                                    Log Trade & P&L Values
                                </h3>
                                <button
                                    type="button"
                                    onClick={() => setIsCreatingManual(false)}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                                >
                                    <X size={16} />
                                </button>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Asset</label>
                                    <input
                                        type="text"
                                        value={manualAsset}
                                        onChange={(e) => setManualAsset(e.target.value)}
                                        placeholder="EURUSD"
                                        className="w-full px-3 py-2 text-xs font-bold"
                                        required
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Side</label>
                                    <select
                                        value={manualSignal}
                                        onChange={(e) => setManualSignal(e.target.value as 'BUY' | 'SELL')}
                                        className="w-full px-3 py-2 text-xs font-bold"
                                    >
                                        <option value="BUY">BUY</option>
                                        <option value="SELL">SELL</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Outcome</label>
                                    <select
                                        value={manualOutcome}
                                        onChange={(e) => setManualOutcome(e.target.value as Trade['outcome'])}
                                        className="w-full px-3 py-2 text-xs font-bold"
                                    >
                                        <option value="Pending">Pending</option>
                                        <option value="Win">Win</option>
                                        <option value="Loss">Loss</option>
                                        <option value="No Trade">No Trade</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">Profit / Loss ($)</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="+250 / -100"
                                        value={manualPnl}
                                        onChange={(e) => setManualPnl(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Pips / Pts</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="e.g. 35"
                                        value={manualPips}
                                        onChange={(e) => setManualPips(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Entry Price</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="1.0850"
                                        value={manualEntry}
                                        onChange={(e) => setManualEntry(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Exit Price</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="1.0890"
                                        value={manualExit}
                                        onChange={(e) => setManualExit(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Lot Size</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="0.50"
                                        value={manualLotSize}
                                        onChange={(e) => setManualLotSize(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Stop Loss</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="1.0820"
                                        value={manualSl}
                                        onChange={(e) => setManualSl(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Take Profit</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="1.0910"
                                        value={manualTp}
                                        onChange={(e) => setManualTp(e.target.value)}
                                        className="w-full px-3 py-2 text-xs font-bold font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Journal Notes</label>
                                    <input
                                        type="text"
                                        placeholder="BOS retest, liquidity sweep..."
                                        value={manualNotes}
                                        onChange={(e) => setManualNotes(e.target.value)}
                                        className="w-full px-3 py-2 text-xs"
                                    />
                                </div>
                            </div>
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setIsCreatingManual(false)}
                                    className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-bold cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-wider shadow-md cursor-pointer"
                                >
                                    Save to Journal
                                </button>
                            </div>
                        </motion.form>
                    )}
                </AnimatePresence>

                {/* Collapsible Charts Section */}
                {trades.length > 0 && showAnalytics && (
                    <div className="w-full">
                        <PerformanceDashboard trades={trades} />
                    </div>
                )}

                {/* Toolbar: Filters, Search & Actions */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar liquid-glass p-1 rounded-2xl w-full lg:w-auto">
                        {(['ALL', 'Pending', 'Win', 'Loss', 'No Trade'] as const).map((tab) => {
                            const count = tab === 'ALL' ? trades.length : trades.filter((t) => t.outcome === tab).length;
                            return (
                                <button
                                    key={tab}
                                    onClick={() => setFilter(tab)}
                                    className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-all cursor-pointer ${
                                        filter === tab
                                            ? 'bg-emerald-500 text-white shadow-sm'
                                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                    }`}
                                >
                                    {tab} ({count})
                                </button>
                            );
                        })}
                    </div>

                    <div className="flex items-center gap-2 w-full lg:w-auto">
                        <div className="relative flex-1 lg:w-72">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search pair or notes..."
                                className="w-full pl-9 pr-3 py-2 text-xs"
                            />
                        </div>
                        <button
                            onClick={() => setShowAnalytics((p) => !p)}
                            className="px-3 py-2 rounded-xl liquid-glass text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 hover:border-emerald-500/40"
                            title="Toggle Analytics Charts"
                        >
                            <BarChart3 size={14} className="text-emerald-500" />
                            <span className="hidden sm:inline">{showAnalytics ? 'Hide Charts' : 'Charts'}</span>
                        </button>
                        {trades.length > 0 && (
                            <button
                                onClick={handleExportCsv}
                                className="px-3 py-2 rounded-xl liquid-glass text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 hover:border-emerald-500/40"
                                title="Export Journal CSV"
                            >
                                <Download size={14} className="text-sky-500" />
                                <span className="hidden sm:inline">CSV</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* Generated & Manual Trades Grid (Full-Width 2 Columns on Desktop/Laptop) */}
                {filteredTrades.length === 0 ? (
                    <div className="text-center py-14 liquid-glass rounded-3xl">
                        <Book size={44} className="mx-auto text-slate-400 opacity-50 mb-3" />
                        <h3 className="text-base font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">No Matching Trades</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                            Every AI signal, Sniper trade, and Setup appears here automatically so you can journal its outcome and record Profit / Loss.
                        </p>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 sm:gap-5">
                        {filteredTrades.map((trade, idx) => {
                            const isEditing = editingTradeId === trade.id;
                            const isWin = trade.outcome === 'Win';
                            const isLoss = trade.outcome === 'Loss';
                            const isPending = trade.outcome === 'Pending';
                            const hasPnl = typeof trade.pnl === 'number';
                            const entryDisplay = trade.entryPrice ?? trade.signalData?.entryPoints?.[0] ?? trade.signalData?.priceAtSignal;

                            return (
                                <motion.div
                                    key={trade.id || idx}
                                    initial={{ opacity: 0.7, y: 12 }}
                                    whileInView={{ opacity: 1, y: 0 }}
                                    viewport={{ once: true, amount: 0.1 }}
                                    transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                                    className="liquid-glass p-3.5 sm:p-5 rounded-2xl sm:rounded-3xl hover:border-emerald-500/40 transition-all flex flex-col justify-between gap-3"
                                >
                                    {/* Top Row: Asset, Side, Outcome, P&L & Actions */}
                                    <div className="flex flex-wrap items-start justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            <div
                                                className={`p-2.5 sm:p-3 rounded-xl border shrink-0 ${
                                                    trade.signal === 'BUY'
                                                        ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/25'
                                                        : trade.signal === 'SELL'
                                                        ? 'bg-rose-500/15 text-rose-500 border-rose-500/25'
                                                        : 'bg-amber-500/15 text-amber-500 border-amber-500/25'
                                                }`}
                                            >
                                                {trade.signal === 'BUY' ? <ArrowUpRight size={20} /> : <ArrowDownRight size={20} />}
                                            </div>
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                                    <h3 className="text-sm sm:text-base font-black tracking-wide text-slate-900 dark:text-white uppercase">
                                                        {trade.asset}
                                                    </h3>
                                                    <span
                                                        className={`text-[10px] font-black uppercase tracking-wider ${
                                                            trade.signal === 'BUY' ? 'text-emerald-500' : trade.signal === 'SELL' ? 'text-rose-500' : 'text-amber-500'
                                                        }`}
                                                    >
                                                        · {trade.signal}
                                                    </span>
                                                    <span
                                                        className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md border ${
                                                            isWin
                                                                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/25'
                                                                : isLoss
                                                                ? 'bg-rose-500/10 text-rose-500 border-rose-500/25'
                                                                : isPending
                                                                ? 'bg-amber-500/10 text-amber-500 border-amber-500/25'
                                                                : 'bg-slate-500/10 text-slate-500 border-slate-500/25'
                                                        }`}
                                                    >
                                                        {trade.outcome}
                                                    </span>
                                                </div>
                                                <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                                                    {new Date(trade.timestamp).toLocaleString()} · {trade.signalData?.timeframe || 'H1'}
                                                </p>
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-2 ml-auto">
                                            {hasPnl && (
                                                <div
                                                    className={`px-2.5 py-1 rounded-xl font-mono text-xs sm:text-sm font-black tabular-nums border ${
                                                        (trade.pnl || 0) >= 0
                                                            ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
                                                            : 'bg-rose-500/15 text-rose-500 border-rose-500/30'
                                                    }`}
                                                >
                                                    {(trade.pnl || 0) >= 0 ? '+' : '-'}${Math.abs(trade.pnl || 0).toFixed(2)}
                                                    {typeof trade.pips === 'number' && (
                                                        <span className="text-[10px] opacity-80 ml-1">
                                                            ({trade.pips >= 0 ? '+' : ''}{trade.pips}p)
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            {savedFeedbackId === trade.id && (
                                                <span className="text-[10px] font-bold text-emerald-500 flex items-center gap-1">
                                                    <Check size={12} /> Saved
                                                </span>
                                            )}

                                            <button
                                                onClick={() => (isEditing ? setEditingTradeId(null) : openEditForm(trade))}
                                                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                                                    isEditing
                                                        ? 'bg-slate-300 dark:bg-slate-700 text-slate-900 dark:text-white'
                                                        : isPending || !hasPnl
                                                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500 hover:text-white border border-emerald-500/30'
                                                        : 'bg-slate-200/70 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-700'
                                                }`}
                                                title="Journal Trade & Record Profit/Loss"
                                            >
                                                <Edit3 size={13} />
                                                <span>{isEditing ? 'Close' : isPending || !hasPnl ? 'Journal / P&L' : 'Edit'}</span>
                                            </button>

                                            <button
                                                onClick={() => trade.id && handleDeleteTrade(trade.id)}
                                                className="p-1.5 bg-rose-500/10 hover:bg-rose-500 text-rose-500 hover:text-white rounded-xl transition-all cursor-pointer"
                                                title="Delete Trade"
                                            >
                                                <Trash2 size={14} />
                                            </button>
                                        </div>
                                    </div>

                                    {/* Signal Levels Summary Bar */}
                                    <div className="grid grid-cols-4 gap-2 text-center bg-slate-200/50 dark:bg-slate-950/40 rounded-xl p-2 border border-slate-300/30 dark:border-white/5">
                                        <div>
                                            <span className="text-[9px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Entry</span>
                                            <span className="text-[11px] sm:text-xs font-mono font-bold tabular-nums">{entryDisplay || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-[9px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Exit</span>
                                            <span className="text-[11px] sm:text-xs font-mono font-bold tabular-nums">{trade.exitPrice ?? '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-[9px] font-bold uppercase text-rose-500/80 block">Stop Loss</span>
                                            <span className="text-[11px] sm:text-xs font-mono font-bold tabular-nums">{trade.signalData?.stopLoss || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-[9px] font-bold uppercase text-emerald-500/80 block">Target TP</span>
                                            <span className="text-[11px] sm:text-xs font-mono font-bold tabular-nums">{trade.signalData?.takeProfits?.[0] || '—'}</span>
                                        </div>
                                    </div>

                                    {/* Notes / Generated Context */}
                                    {(trade.notes || trade.signalData?.insight || (trade.signalData?.reasoning && trade.signalData.reasoning.length > 0)) && (
                                        <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed space-y-1">
                                            {trade.notes && (
                                                <p className="font-medium text-slate-800 dark:text-slate-100">
                                                    <span className="text-[10px] font-black uppercase tracking-wider text-emerald-500 mr-1.5">Journal Note:</span>
                                                    {trade.notes}
                                                </p>
                                            )}
                                            {(trade.signalData?.insight || trade.signalData?.reasoning?.[0]) && (
                                                <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">
                                                    <span className="font-bold uppercase tracking-wider mr-1">Signal Setup:</span>
                                                    {trade.signalData?.insight || trade.signalData?.reasoning?.join(' · ')}
                                                </p>
                                            )}
                                        </div>
                                    )}

                                    {/* Interactive Journal & Profit/Loss Form */}
                                    <AnimatePresence>
                                        {isEditing && (
                                            <motion.div
                                                initial={{ opacity: 0, height: 0 }}
                                                animate={{ opacity: 1, height: 'auto' }}
                                                exit={{ opacity: 0, height: 0 }}
                                                className="pt-3 border-t border-slate-300/40 dark:border-white/10 space-y-3 overflow-hidden"
                                            >
                                                {/* Quick Outcome Selector Buttons */}
                                                <div>
                                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                                                        Select Trade Outcome
                                                    </label>
                                                    <div className="grid grid-cols-4 gap-1.5">
                                                        {(['Win', 'Loss', 'No Trade', 'Pending'] as Trade['outcome'][]).map((status) => (
                                                            <button
                                                                key={status}
                                                                type="button"
                                                                onClick={() => handleOutcomeToggle(status)}
                                                                className={`py-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer border ${
                                                                    editOutcome === status
                                                                        ? status === 'Win'
                                                                            ? 'bg-emerald-500 text-white border-emerald-400 shadow-sm'
                                                                            : status === 'Loss'
                                                                            ? 'bg-rose-500 text-white border-rose-400 shadow-sm'
                                                                            : status === 'Pending'
                                                                            ? 'bg-amber-500 text-white border-amber-400 shadow-sm'
                                                                            : 'bg-slate-600 text-white border-slate-500 shadow-sm'
                                                                        : 'bg-slate-200/60 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-transparent hover:border-slate-400/40'
                                                                }`}
                                                            >
                                                                {status}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>

                                                {/* Profit / Loss & Execution Values */}
                                                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                                                    <div className="col-span-2 sm:col-span-1">
                                                        <label className="block text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">
                                                            Profit / Loss ($)
                                                        </label>
                                                        <input
                                                            type="number"
                                                            step="any"
                                                            value={editPnl}
                                                            onChange={(e) => setEditPnl(e.target.value)}
                                                            placeholder={editOutcome === 'Loss' ? '-120.00' : '+245.50'}
                                                            className="w-full px-3 py-2 text-xs font-mono font-bold"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                                            Pips / Pts
                                                        </label>
                                                        <input
                                                            type="number"
                                                            step="any"
                                                            value={editPips}
                                                            onChange={(e) => setEditPips(e.target.value)}
                                                            placeholder="+32.5"
                                                            className="w-full px-3 py-2 text-xs font-mono font-bold"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                                            Entry Price
                                                        </label>
                                                        <input
                                                            type="number"
                                                            step="any"
                                                            value={editEntryPrice}
                                                            onChange={(e) => setEditEntryPrice(e.target.value)}
                                                            placeholder="1.0850"
                                                            className="w-full px-3 py-2 text-xs font-mono font-bold"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                                            Exit Price
                                                        </label>
                                                        <input
                                                            type="number"
                                                            step="any"
                                                            value={editExitPrice}
                                                            onChange={(e) => setEditExitPrice(e.target.value)}
                                                            placeholder="1.0890"
                                                            className="w-full px-3 py-2 text-xs font-mono font-bold"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                                            Lot Size
                                                        </label>
                                                        <input
                                                            type="number"
                                                            step="any"
                                                            value={editLotSize}
                                                            onChange={(e) => setEditLotSize(e.target.value)}
                                                            placeholder="0.50"
                                                            className="w-full px-3 py-2 text-xs font-mono font-bold"
                                                        />
                                                    </div>
                                                </div>

                                                <div>
                                                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                                        Execution Notes & Post-Mortem Review
                                                    </label>
                                                    <textarea
                                                        rows={2}
                                                        value={editNotes}
                                                        onChange={(e) => setEditNotes(e.target.value)}
                                                        placeholder="What happened during this trade? Liquidity sweep, BOS confirmation, emotional discipline..."
                                                        className="w-full p-2.5 text-xs"
                                                    />
                                                </div>

                                                <div className="flex justify-end gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingTradeId(null)}
                                                        className="px-3.5 py-2 bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer"
                                                    >
                                                        Cancel
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={savingId === trade.id}
                                                        onClick={() => trade.id && handleSaveEdit(trade.id)}
                                                        className="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white rounded-xl text-xs font-black uppercase tracking-wider shadow-md cursor-pointer"
                                                    >
                                                        {savingId === trade.id ? 'Saving...' : 'Save Journal & Values'}
                                                    </button>
                                                </div>
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                </motion.div>
                            );
                        })}
                    </div>
                )}
            </main>
        </div>
    );
};
