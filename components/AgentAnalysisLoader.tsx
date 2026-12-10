
import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';

interface Agent {
    id: string;
    name: string;
    role: string;
    status: 'pending' | 'active' | 'completed';
    task: string;
}

const INITIAL_AGENTS: Agent[] = [
    { id: 'structure', name: 'Structure Architect', role: 'SMC Specialist', status: 'pending', task: 'Mapping Market Hierarchy & BOS/CHoCH' },
    { id: 'liquidity', name: 'Liquidity Scout', role: 'Volume Quant', status: 'pending', task: 'Hunting BSL/SSL & Sweeps' },
    { id: 'risk', name: 'Risk Mitigation', role: 'Security Unit', status: 'pending', task: 'Analyzing FVGs & Order Flow Imbalance' },
    { id: 'execution', name: 'Execution Quant', role: 'Final Decision', status: 'pending', task: 'Synthesizing Institutional Confluence' },
];

const LOG_MESSAGES = [
    "[SYSTEM] Initializing Neural Network...",
    "[STRUCTURE] Scanning H1 Frame for Major Swing Points...",
    "[STRUCTURE] Break of Structure identified at local high.",
    "[LIQUIDITY] Tracking retail stop-loss clusters...",
    "[LIQUIDITY] Inducement sweep confirmed.",
    "[RISK] Measuring Inefficiency depth (FVG).",
    "[RISK] ATR Volatility calculated: Standard.",
    "[EXECUTION] Correlating DXY & Global Sentiment...",
    "[EXECUTION] Finalizing Institutional Bias report.",
];

export const AgentAnalysisLoader: React.FC<{ inline?: boolean }> = ({ inline = false }) => {
    const [agents, setAgents] = useState<Agent[]>(INITIAL_AGENTS);
    const [logs, setLogs] = useState<string[]>([]);
    const [currentStep, setCurrentStep] = useState(0);
    const [isDeepThinking, setIsDeepThinking] = useState(false);

    useEffect(() => {
        try {
            const stored = localStorage.getItem('greyquant_user_settings');
            if (stored) {
                const parsed = JSON.parse(stored);
                if (parsed.deepThinking) {
                    setIsDeepThinking(true);
                }
            }
        } catch (e) {
            console.error(e);
        }
    }, []);

    useEffect(() => {
        const agentInterval = setInterval(() => {
            setCurrentStep(prev => {
                const next = prev + 1;
                
                // Update agent statuses based on step
                setAgents(currentAgents => currentAgents.map((agent, idx) => {
                    if (next >= (idx + 1) * 2) return { ...agent, status: 'completed' };
                    if (next >= idx * 2 + 1) return { ...agent, status: 'active' };
                    return agent;
                }));

                // Add random log messages
                if (next < LOG_MESSAGES.length) {
                    setLogs(prevLogs => [...prevLogs.slice(-4), LOG_MESSAGES[next]]);
                }

                return next;
            });
        }, 2000);

        return () => clearInterval(agentInterval);
    }, []);

    return (
        <div className={`${inline ? 'relative w-full rounded-3xl bg-white/50 dark:bg-[#020617]/50 backdrop-blur-md border border-slate-200/50 dark:border-slate-800/50' : 'fixed inset-0 z-[200] bg-slate-950/40 backdrop-blur-md pointer-events-none'} flex flex-col items-center justify-center p-4 sm:p-6 overflow-y-auto transition-all duration-300`}>
            {/* Background Ambient Glow */}
            <div className="absolute inset-0 opacity-15 pointer-events-none">
                <div className="absolute inset-0" style={{ backgroundImage: 'radial-gradient(circle, #10b981 1px, transparent 1px)', backgroundSize: '40px 40px' }}></div>
            </div>

            <motion.div 
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: -10 }}
                transition={{ duration: 0.3 }}
                className="relative z-10 w-full max-w-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-2xl p-6 sm:p-7 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xl pointer-events-auto my-auto"
            >
                <header className="text-center mb-6">
                    <div className="flex flex-wrap items-center justify-center gap-2 mb-2.5">
                        <motion.div 
                            initial={{ opacity: 0, y: -10 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[9px] font-black uppercase tracking-[0.3em] text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5"
                        >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                            Neural Analysis In Progress
                        </motion.div>
                        {isDeepThinking && (
                            <motion.div 
                                initial={{ opacity: 0, scale: 0.95 }}
                                animate={{ opacity: 1, scale: 1 }}
                                className="px-3 py-1 rounded-full bg-purple-500/10 border border-purple-500/30 text-[9px] font-black uppercase tracking-[0.3em] text-purple-600 dark:text-purple-400 animate-pulse flex items-center gap-1.5"
                            >
                                <span className="w-1.5 h-1.5 rounded-full bg-purple-500"></span>
                                <span>Deep Thinking</span>
                            </motion.div>
                        )}
                    </div>
                    <h2 className="text-xl sm:text-2xl font-black uppercase tracking-tight text-slate-900 dark:text-white flex items-center justify-center gap-2">
                        <span className="opacity-40 font-mono text-xs">Phase:</span> 
                        <span className="text-emerald-500">Multi-Agent Synthesis</span>
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        Synthesizing SMC structure, liquidity pools & multi-timeframe order flow...
                    </p>
                </header>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mb-5">
                    <AnimatePresence>
                        {agents.map((agent, idx) => (
                            <motion.div
                                key={agent.id}
                                initial={{ opacity: 0, x: idx % 2 === 0 ? -15 : 15 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: idx * 0.08 }}
                                className={`p-3 rounded-2xl border transition-all duration-300 ${
                                    agent.status === 'active' 
                                        ? 'bg-emerald-500/10 border-emerald-500/50 shadow-[0_0_15px_rgba(16,185,129,0.15)]' 
                                        : agent.status === 'completed'
                                        ? 'bg-slate-100/80 dark:bg-slate-800/80 border-emerald-500/30'
                                        : 'bg-slate-50/50 dark:bg-slate-900/40 border-slate-200/50 dark:border-white/5 opacity-50'
                                }`}
                            >
                                <div className="flex justify-between items-start mb-1">
                                    <div className={`text-[9px] font-black uppercase tracking-wider ${agent.status === 'completed' ? 'text-emerald-500' : 'text-slate-400'}`}>
                                        {agent.role}
                                    </div>
                                    {agent.status === 'completed' && (
                                        <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} className="text-emerald-500">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                                                <path fillRule="evenodd" d="M2.166 11.388a.75.75 0 011.096-.033l3.357 3.412 7.075-8.83a.75.75 0 111.173.935l-7.703 9.614a.75.75 0 01-1.12.046l-3.879-3.942a.75.75 0 01-.033-1.096c.01-.01.02-.02.03-.03z" clipRule="evenodd" />
                                            </svg>
                                        </motion.div>
                                    )}
                                    {agent.status === 'active' && (
                                        <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
                                    )}
                                </div>
                                <h3 className="text-xs font-bold text-slate-900 dark:text-white mb-0.5">{agent.name}</h3>
                                <p className="text-[9px] text-slate-500 dark:text-slate-400 font-mono">
                                    {agent.status === 'active' ? `> ${agent.task}...` : agent.status === 'completed' ? `✓ Step Verified` : 'Queued...'}
                                </p>
                            </motion.div>
                        ))}
                    </AnimatePresence>
                </div>

                <div className="bg-slate-100/90 dark:bg-black/50 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 font-mono">
                    <div className="flex items-center gap-1.5 mb-2">
                        <div className="w-1.5 h-1.5 rounded-full bg-rose-500"></div>
                        <div className="w-1.5 h-1.5 rounded-full bg-amber-500"></div>
                        <div className="w-1.5 h-1.5 rounded-full bg-emerald-500"></div>
                        <span className="ml-1 text-[9px] text-slate-400 uppercase tracking-widest font-bold">Neural Logs</span>
                    </div>
                    <div className="space-y-1 min-h-[55px]">
                        {logs.map((log, i) => (
                            <motion.div 
                                key={i}
                                initial={{ opacity: 0, x: -6 }}
                                animate={{ opacity: 1, x: 0 }}
                                className="text-[10px] text-emerald-600 dark:text-emerald-400"
                            >
                                <span className="opacity-40 mr-1.5">[{new Date().toLocaleTimeString([], { hour12: false })}]</span>
                                {log}
                            </motion.div>
                        ))}
                    </div>
                </div>

                <div className="mt-4 flex flex-col items-center">
                    <div className="w-full h-1 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
                        <motion.div 
                            className="h-full bg-emerald-500"
                            initial={{ width: "0%" }}
                            animate={{ width: "100%" }}
                            transition={{ duration: 14, ease: "linear" }}
                        />
                    </div>
                    <p className="mt-2 text-[8px] font-black uppercase tracking-[0.3em] text-slate-400 animate-pulse">
                        Auto-Routing to Full Analysis Report on Completion
                    </p>
                </div>
            </motion.div>
        </div>
    );
};
