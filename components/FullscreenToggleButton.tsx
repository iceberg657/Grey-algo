import React, { useState, useEffect } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';

export const FullscreenToggleButton: React.FC<{ className?: string }> = ({ className = '' }) => {
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [supported, setSupported] = useState(true);

    useEffect(() => {
        setSupported(Boolean(document.documentElement?.requestFullscreen));
        const onFsChange = () => {
            setIsFullscreen(Boolean(document.fullscreenElement));
        };
        document.addEventListener('fullscreenchange', onFsChange);
        return () => document.removeEventListener('fullscreenchange', onFsChange);
    }, []);

    const handleToggle = async () => {
        try {
            if (!document.fullscreenElement) {
                await document.documentElement.requestFullscreen();
            } else {
                await document.exitFullscreen();
            }
        } catch (err) {
            console.warn('Fullscreen toggle unavailable in current frame:', err);
        }
    };

    if (!supported) return null;

    return (
        <button
            type="button"
            onClick={handleToggle}
            className={`hidden md:inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-full bg-white/75 dark:bg-slate-800/65 midnight:bg-black/90 backdrop-blur-md border border-slate-300/60 dark:border-white/10 midnight:border-white/15 text-slate-700 dark:text-slate-200 hover:text-emerald-500 dark:hover:text-emerald-400 transition-all shadow-sm cursor-pointer text-[11px] font-bold ${className}`}
            title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Mode'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Mode'}
        >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="hidden xl:inline">{isFullscreen ? 'Exit Full' : 'Fullscreen'}</span>
        </button>
    );
};
