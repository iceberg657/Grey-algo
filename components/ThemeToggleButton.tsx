import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTheme, Theme } from './contexts/ThemeContext';
import { Sun, Moon, Sparkles, ChevronDown, Check } from 'lucide-react';

export const ThemeToggleButton: React.FC = () => {
    const { theme, toggleTheme, setTheme } = useTheme();
    const [isOpen, setIsOpen] = useState(false);
    const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right: number }>({ top: 0, right: 16 });
    const triggerRef = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    const updateMenuPosition = useCallback(() => {
        if (!triggerRef.current) return;
        const rect = triggerRef.current.getBoundingClientRect();
        const menuHeight = window.innerWidth < 640 ? 155 : 210;
        const spaceBelow = window.innerHeight - rect.bottom;
        const right = Math.max(12, window.innerWidth - rect.right);

        if (spaceBelow < menuHeight && rect.top > menuHeight) {
            setMenuPos({
                bottom: Math.max(12, window.innerHeight - rect.top + 8),
                right,
            });
        } else {
            setMenuPos({
                top: rect.bottom + 8,
                right,
            });
        }
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        updateMenuPosition();

        const handleClickOutside = (event: MouseEvent | TouchEvent) => {
            const target = event.target as Node;
            if (
                triggerRef.current && !triggerRef.current.contains(target) &&
                menuRef.current && !menuRef.current.contains(target)
            ) {
                setIsOpen(false);
            }
        };

        const handleReposition = () => updateMenuPosition();

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('touchstart', handleClickOutside);
        window.addEventListener('resize', handleReposition);
        window.addEventListener('scroll', handleReposition, true);

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('touchstart', handleClickOutside);
            window.removeEventListener('resize', handleReposition);
            window.removeEventListener('scroll', handleReposition, true);
        };
    }, [isOpen, updateMenuPosition]);

    const themeOptions: { id: Theme; label: string; icon: React.ReactNode; desc: string }[] = [
        {
            id: 'light',
            label: 'Light',
            desc: 'Dimmed Soft Slate Daylight',
            icon: <Sun className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-500" />
        },
        {
            id: 'dark',
            label: 'Dark',
            desc: 'Standard Slate Dark',
            icon: <Moon className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-400" />
        },
        {
            id: 'midnight',
            label: 'Midnight',
            desc: 'Pitch Black & Silver Lining',
            icon: <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-200 animate-pulse" />
        }
    ];

    const currentOption = themeOptions.find(o => o.id === theme) || themeOptions[1];

    const dropdownMenu = isOpen && typeof document !== 'undefined' ? createPortal(
        <div
            ref={menuRef}
            style={{
                position: 'fixed',
                top: menuPos.top !== undefined ? `${menuPos.top}px` : undefined,
                bottom: menuPos.bottom !== undefined ? `${menuPos.bottom}px` : undefined,
                right: `${menuPos.right}px`,
                zIndex: 99999,
            }}
            className="w-40 sm:w-56 rounded-xl sm:rounded-2xl bg-slate-100/95 dark:bg-slate-900/90 midnight:bg-black/95 backdrop-blur-2xl border border-slate-300/70 dark:border-white/15 midnight:border-white/20 shadow-2xl p-1 sm:p-1.5 animate-fade-in"
        >
            <div className="px-2 py-1 sm:px-3 sm:py-2 border-b border-slate-200/70 dark:border-white/10 midnight:border-white/10 mb-0.5 sm:mb-1">
                <span className="text-[8px] sm:text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">Select Theme</span>
            </div>
            {themeOptions.map((opt) => (
                <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                        setTheme(opt.id);
                        setIsOpen(false);
                    }}
                    className={`w-full flex items-center gap-2 sm:gap-3 px-2 py-1.5 sm:px-3 sm:py-2.5 rounded-lg sm:rounded-xl text-left transition-all cursor-pointer ${
                        theme === opt.id
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 midnight:bg-white/15 midnight:text-white font-black'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5 midnight:hover:bg-white/10'
                    }`}
                >
                    <div className="p-1 sm:p-1.5 rounded-md sm:rounded-lg bg-black/5 dark:bg-white/10 midnight:bg-white/10 shrink-0">
                        {opt.icon}
                    </div>
                    <div className="flex flex-col min-w-0 flex-1">
                        <span className="text-[11px] sm:text-xs font-bold tracking-wide leading-tight">{opt.label}</span>
                        <span className="text-[8px] sm:text-[9px] text-slate-500 dark:text-slate-400 font-medium truncate">{opt.desc}</span>
                    </div>
                    {theme === opt.id && (
                        <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-emerald-500 midnight:text-white shrink-0" />
                    )}
                </button>
            ))}
        </div>,
        document.body
    ) : null;

    return (
        <div className="relative inline-block z-[90] shrink-0" ref={triggerRef}>
            <div className="flex items-center gap-0 sm:gap-0.5 bg-white/75 dark:bg-slate-800/65 midnight:bg-black/90 backdrop-blur-md border border-slate-300/60 dark:border-white/10 midnight:border-white/15 rounded-full p-[2px] sm:p-1 shadow-sm">
                <button
                    type="button"
                    onClick={toggleTheme}
                    className="flex items-center gap-1 sm:gap-1.5 px-1.5 sm:px-2.5 py-0.5 sm:py-1 rounded-full text-xs font-bold transition-all duration-200 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    aria-label={`Current theme: ${theme}. Click to switch theme.`}
                    title="Click to toggle theme (Light / Dark / Midnight)"
                >
                    {currentOption.icon}
                    <span className="capitalize tracking-wider text-[11px] font-black text-slate-800 dark:text-slate-200 midnight:text-slate-100 hidden sm:inline whitespace-nowrap">
                        {theme === 'midnight' ? 'Midnight' : theme === 'dark' ? 'Dark' : 'Light'}
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        if (!isOpen) updateMenuPosition();
                        setIsOpen(prev => !prev);
                    }}
                    className="p-1 sm:p-1.5 rounded-full text-slate-500 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                    aria-label="Open theme selection menu"
                    aria-expanded={isOpen}
                >
                    <ChevronDown className={`w-2.5 h-2.5 sm:w-3.5 sm:h-3.5 transition-transform duration-300 ${isOpen ? 'rotate-180' : ''}`} />
                </button>
            </div>

            {dropdownMenu}
        </div>
    );
};
