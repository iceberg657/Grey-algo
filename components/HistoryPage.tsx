
import React, { useState, useEffect } from 'react';
import type { SignalData, Trade } from '../types';
import { getHistory, clearHistory } from '../services/historyService';
import { getTradeHistory } from '../services/tradeLogger';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { PerformanceDashboard } from './PerformanceDashboard';

interface HistoryPageProps {
    onSelectAnalysis: (data: SignalData) => void;
    onBack: () => void;
    onLogout: () => void;
}

const getSignalClasses = (signal: SignalData['signal']) => {
    switch (signal) {
        case 'BUY': return 'text-green-300 bg-green-900/40';
        case 'SELL': return 'text-red-300 bg-red-900/40';
        default: return 'text-gray-300 bg-gray-900/40';
    }
};

const HistoryItem: React.FC<{ data: SignalData; onSelect: (data: SignalData) => void }> = ({ data, onSelect }) => {
    return (
        <li 
            onClick={() => onSelect(data)}
            className="bg-white/60 dark:bg-slate-800/30 backdrop-blur-sm border border-gray-200 dark:border-white/5 shadow-md p-4 rounded-lg flex justify-between items-center cursor-pointer hover:bg-white/80 dark:hover:bg-slate-700/40 transition-all duration-200"
        >
            <div>
                <p className="font-bold text-gray-900 dark:text-green-400">{data.asset}</p>
                <p className="text-xs text-gray-600 dark:text-dark-text/70">
                    {new Date(data.timestamp).toLocaleString()}
                </p>
            </div>
            <div className="text-right">
                <span className={`px-3 py-1 text-sm font-bold rounded-full ${getSignalClasses(data.signal)}`}>
                    {data.signal}
                </span>
            </div>
        </li>
    );
};

export const HistoryPage: React.FC<HistoryPageProps> = ({ onSelectAnalysis, onBack, onLogout }) => {
    const [history, setHistory] = useState<SignalData[]>([]);
    const [trades, setTrades] = useState<Trade[]>([]);
    const [showClearConfirm, setShowClearConfirm] = useState(false);
    
    useEffect(() => {
        const fetchHistory = async () => {
            const data = await getHistory();
            setHistory(data);
            try {
                const tradeData = await getTradeHistory();
                setTrades(tradeData);
            } catch (err) {
                console.error("Failed to load trades for dashboard", err);
            }
        };
        fetchHistory();
    }, []);

    const handleClearHistory = async () => {
        await clearHistory();
        setHistory([]);
        setShowClearConfirm(false);
    };

    const handleDownloadHistory = () => {
        if (history.length === 0) return;

        const headers = [
            "Timestamp", "Asset", "Timeframe", "Signal", "Confidence", 
            "Entry Points", "Stop Loss", "Take Profits", "Reasoning",
            "Checklist", "Invalidation Scenario", "Sources"
        ];
        
        const escapeCsvCell = (cellData: string | number) => {
            const stringData = String(cellData);
            if (/[",\n]/.test(stringData)) {
                return `"${stringData.replace(/"/g, '""')}"`;
            }
            return stringData;
        };

        const csvRows = history.map(row => {
            const timestamp = new Date(row.timestamp).toLocaleString();
            const takeProfits = (row.takeProfits || []).map((tp: any) => typeof tp === 'object' && tp !== null ? (tp.price || JSON.stringify(tp)) : String(tp)).join(' | ');
            const reasoning = (row.reasoning || []).map((r: any) => typeof r === 'object' && r !== null ? (r.text || r.reason || JSON.stringify(r)) : String(r)).join(' | ');
            const checklist = (row.checklist || []).map((c: any) => typeof c === 'object' && c !== null ? (c.item || c.name || JSON.stringify(c)) : String(c)).join(' | ');
            const invalidation = row.invalidationScenario || '';
            const sources = row.sources ? row.sources.map(s => s.uri).join(' | ') : '';
            const entryPoints = row.entryPoints.join(' | ');

            return [
                escapeCsvCell(timestamp), escapeCsvCell(row.asset), escapeCsvCell(row.timeframe),
                escapeCsvCell(row.signal), row.confidence, escapeCsvCell(entryPoints), row.stopLoss,
                escapeCsvCell(takeProfits), escapeCsvCell(reasoning), 
                escapeCsvCell(checklist), escapeCsvCell(invalidation), escapeCsvCell(sources)
            ].join(',');
        });

        const csvContent = [headers.join(','), ...csvRows].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.setAttribute('href', url);
        link.setAttribute('download', 'greyalpha_analysis_history.csv');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };
    
    return (
         <div className="min-h-screen w-full text-gray-800 dark:text-dark-text font-sans flex flex-col transition-colors duration-300 animate-fade-in pb-24 md:pb-8">
             <div className="w-full max-w-7xl mx-auto p-2.5 sm:p-6 lg:px-8 flex-grow flex flex-col">
                 <header className="sticky top-0 z-50 mb-4 sm:mb-6 flex items-center justify-between gap-2 sm:gap-4 px-3 py-2.5 rounded-2xl liquid-glass">
                     <div className="flex items-center gap-2 sm:gap-4 min-w-0">
                        <button onClick={onBack} className="flex items-center text-xs sm:text-sm font-bold text-slate-700 dark:text-emerald-400 hover:underline cursor-pointer shrink-0">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                            </svg>
                            <span className="hidden xs:inline">New Analysis</span>
                            <span className="xs:hidden">Back</span>
                        </button>
                        <h1 className="text-base sm:text-xl lg:text-2xl font-black text-slate-900 dark:text-emerald-400 truncate">
                            Analysis History
                        </h1>
                     </div>
                     <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                        <FullscreenToggleButton />
                        <ThemeToggleButton />
                        <button 
                            onClick={onLogout} 
                            className="text-slate-600 dark:text-emerald-400 hover:text-slate-900 dark:hover:text-emerald-300 transition-colors text-xs sm:text-sm font-bold cursor-pointer px-2 py-1"
                            aria-label="Logout"
                        >
                            Logout
                        </button>
                     </div>
                 </header>
                 
                 {trades && trades.length > 0 && (
                     <div className="mb-4 sm:mb-6">
                         <PerformanceDashboard trades={trades} />
                     </div>
                 )}

                <main className="liquid-glass p-3.5 sm:p-6 rounded-2xl sm:rounded-3xl space-y-4">
                    {history.length > 0 ? (
                        <>
                            <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 max-h-[65vh] overflow-y-auto pr-1">
                                {history.map(item => (
                                    <HistoryItem key={item.id} data={item} onSelect={onSelectAnalysis} />
                                ))}
                            </ul>
                            <div className="pt-4 border-t border-gray-300 dark:border-green-500/30 flex justify-between items-center">
                                <button
                                    onClick={handleDownloadHistory}
                                    className="flex items-center text-xs font-medium text-green-600 dark:text-green-400 hover:underline"
                                    aria-label="Download history as CSV"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                    </svg>
                                    Download
                                </button>
                                <div className="relative">
                                    {!showClearConfirm ? (
                                        <button
                                            onClick={() => setShowClearConfirm(true)}
                                            className="text-xs font-medium text-red-500 dark:text-red-400 hover:underline"
                                        >
                                            Clear History
                                        </button>
                                    ) : (
                                        <div className="flex items-center space-x-2 animate-fade-in">
                                            <span className="text-xs text-red-400">Are you sure?</span>
                                            <button 
                                                onClick={handleClearHistory}
                                                className="px-2 py-1 text-xs text-white bg-red-600 rounded hover:bg-red-500"
                                            >
                                                Yes, Clear
                                            </button>
                                            <button 
                                                onClick={() => setShowClearConfirm(false)}
                                                className="px-2 py-1 text-xs text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-600 rounded hover:bg-gray-300 dark:hover:bg-gray-500"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </>
                    ) : (
                        <div className="text-center py-16">
                            <svg xmlns="http://www.w3.org/2000/svg" className="mx-auto h-12 w-12 text-gray-400 dark:text-dark-text-secondary" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                            </svg>
                            <h3 className="mt-2 text-lg font-medium text-gray-800 dark:text-green-400">No History Found</h3>
                            <p className="mt-1 text-sm text-gray-700 dark:text-dark-text-secondary">Your completed analyses will appear here.</p>
                        </div>
                    )}
                </main>
             </div>
        </div>
    );
};
