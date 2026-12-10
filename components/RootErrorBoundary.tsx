import React, { Component, ErrorInfo, ReactNode } from 'react';

interface RootErrorBoundaryProps {
    children?: ReactNode;
}

interface RootErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
}

export class RootErrorBoundary extends Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
    public state: RootErrorBoundaryState = {
        hasError: false,
        error: null,
    };

    static getDerivedStateFromError(error: Error): RootErrorBoundaryState {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error('RootErrorBoundary caught error:', error, errorInfo);
    }

    render() {
        if (this.state.hasError) {
            return (
                <div className="flex flex-col items-center justify-center min-h-screen bg-[#080b11] text-[#f1f5f9] p-6 text-center">
                    <div className="bg-slate-900/80 border border-white/10 p-8 rounded-3xl max-w-md w-full shadow-2xl backdrop-blur-xl">
                        <div className="w-16 h-16 bg-emerald-500/10 rounded-2xl flex items-center justify-center mx-auto mb-4 border border-emerald-500/20">
                            <span className="text-2xl font-black text-emerald-400">GA</span>
                        </div>
                        <h1 className="text-xl font-black uppercase tracking-wider text-white mb-2">
                            GreyAlpha System Reload
                        </h1>
                        <p className="text-slate-400 text-xs mb-6 leading-relaxed">
                            A browser state conflict was detected. Resetting the session cache will restore normal workspace operations.
                        </p>
                        <button
                            type="button"
                            onClick={() => {
                                try {
                                    localStorage.removeItem('greyquant_chat');
                                } catch (_) {}
                                window.location.href = '/';
                            }}
                            className="w-full py-3 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black rounded-xl transition-all shadow-lg text-xs uppercase tracking-wider cursor-pointer"
                        >
                            Reload Workspace
                        </button>
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}
