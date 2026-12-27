import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Home, 
  Target, 
  Layers, 
  Compass, 
  Menu, 
  X, 
  MessageSquare, 
  Zap, 
  Package, 
  History, 
  Book, 
  Settings, 
  LogOut, 
  ShieldAlert,
  Calendar,
  ChevronRight,
  CandlestickChart
} from 'lucide-react';
import type { UserMetadata } from '../types';
import { ThemeToggleButton } from './ThemeToggleButton';

interface MobileNavigationProps {
  currentView: string;
  onNavigate: (view: any) => void;
  onLogout: () => void;
  onOpenSettings: () => void;
  userMetadata: UserMetadata | null;
  isAdmin?: boolean;
}

export const MobileNavigation: React.FC<MobileNavigationProps> = ({
  currentView,
  onNavigate,
  onLogout,
  onOpenSettings,
  userMetadata,
  isAdmin = false
}) => {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // Don't show bottom nav on landing, auth, or desktop-only chart pages
  if (currentView === 'landing' || currentView === 'auth' || currentView === 'chart') {
    return null;
  }

  const primaryTabs = [
    { id: 'home', label: 'Hub', icon: Home },
    { id: 'sniper', label: 'Sniper', icon: Target },
    { id: 'setups', label: 'Setups', icon: Layers },
    { id: 'blueprint', label: 'Blueprint', icon: Compass },
  ];

  const secondaryLinks = [
    { id: 'chart', label: 'Chart Terminal', icon: CandlestickChart, category: 'Trading Engines' },
    { id: 'chat', label: 'Neural Chat', icon: MessageSquare, category: 'Trading Engines' },
    { id: 'autotrade', label: 'MT5 Connections', icon: Zap, category: 'Trading Engines' },
    { id: 'event', label: 'Economic Calendar', icon: Calendar, category: 'Market Intelligence' },
    { id: 'history', label: 'Signal History', icon: History, category: 'Market Intelligence' },
    { id: 'journal', label: 'Trade Journal', icon: Book, category: 'Market Intelligence' },
    { id: 'products', label: 'Algorithm Vault', icon: Package, category: 'Platform' },
    ...(isAdmin ? [{ id: 'admin', label: 'Admin Command', icon: ShieldAlert, category: 'Platform' }] : [])
  ];

  const handleSelectView = (viewId: string) => {
    setIsDrawerOpen(false);
    onNavigate(viewId);
  };

  return (
    <>
      {/* 1. Mobile Fixed Bottom Navigation Bar (Natural Reach Thumb Zone) */}
      <nav 
        aria-label="Mobile Navigation"
        className="fixed bottom-0 left-0 right-0 z-40 md:hidden bg-white/90 dark:bg-[#070b14]/90 midnight:bg-black/95 backdrop-blur-2xl border-t border-slate-200/70 dark:border-white/[0.08] px-2 pt-1 pb-safe shadow-[0_-8px_25px_-5px_rgba(0,0,0,0.15)]"
      >
        <div className="grid grid-cols-5 items-center h-14 max-w-md mx-auto">
          {primaryTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = currentView === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => handleSelectView(tab.id)}
                className={`relative flex flex-col items-center justify-center min-h-[44px] py-1 transition-all duration-200 cursor-pointer ${
                  isActive 
                    ? 'text-emerald-600 dark:text-emerald-400 font-bold' 
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`Navigate to ${tab.label}`}
              >
                <div className="relative">
                  <Icon size={20} className={isActive ? 'stroke-[2.3]' : 'stroke-[1.8]'} />
                  {isActive && (
                    <motion.div 
                      layoutId="mobileNavActivePill"
                      className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-emerald-500 shadow-sm shadow-emerald-500/50" 
                      transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    />
                  )}
                </div>
                <span className="text-[10px] tracking-tight mt-1 leading-none">{tab.label}</span>
              </button>
            );
          })}

          {/* More Drawer Trigger */}
          <button
            onClick={() => setIsDrawerOpen(true)}
            className={`flex flex-col items-center justify-center min-h-[44px] py-1 transition-all duration-200 cursor-pointer ${
              isDrawerOpen
                ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
            aria-label="Open More Menu"
          >
            <Menu size={20} className="stroke-[1.8]" />
            <span className="text-[10px] tracking-tight mt-1 leading-none">More</span>
          </button>
        </div>
      </nav>

      {/* 2. Slide-Up High-Tech Drawer / Bottom Sheet */}
      <AnimatePresence>
        {isDrawerOpen && (
          <div className="fixed inset-0 z-50 md:hidden flex flex-col justify-end">
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsDrawerOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />

            {/* Sheet Content */}
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 280 }}
              className="relative w-full max-h-[85vh] bg-white dark:bg-[#0a0e17] midnight:bg-[#050608] border-t border-slate-200 dark:border-white/10 rounded-t-3xl shadow-2xl flex flex-col overflow-hidden pb-safe"
            >
              {/* Drag Handle Bar */}
              <div className="w-12 h-1 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto my-3 shrink-0" />

              {/* Sheet Header */}
              <div className="px-5 pb-3 flex items-center justify-between border-b border-slate-100 dark:border-white/5 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-black italic tracking-tight text-slate-900 dark:text-white uppercase">
                    Grey<span className="text-emerald-500">Alpha</span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">Navigation Hub</span>
                </div>
                <div className="flex items-center gap-2">
                  <ThemeToggleButton />
                  <button
                    onClick={() => setIsDrawerOpen(false)}
                    className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                    aria-label="Close Menu"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {/* Scrollable Destinations List */}
              <div className="p-4 overflow-y-auto space-y-4">
                {/* Secondary Destinations Grid */}
                <div className="grid grid-cols-2 gap-2">
                  {secondaryLinks.map((link) => {
                    const Icon = link.icon;
                    const isActive = currentView === link.id;
                    return (
                      <button
                        key={link.id}
                        onClick={() => handleSelectView(link.id)}
                        className={`p-3 rounded-2xl border text-left flex items-center gap-3 transition-all min-h-[48px] active:scale-[0.98] cursor-pointer ${
                          isActive
                            ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 font-bold'
                            : 'bg-slate-50 dark:bg-white/[0.03] border-slate-200/80 dark:border-white/[0.06] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className={`p-2 rounded-xl ${
                          isActive 
                            ? 'bg-emerald-500 text-white' 
                            : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}>
                          <Icon size={16} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <span className="text-xs font-semibold block truncate leading-tight">{link.label}</span>
                          <span className="text-[9px] text-slate-400 block truncate">{link.category}</span>
                        </div>
                        <ChevronRight size={13} className="text-slate-400 shrink-0" />
                      </button>
                    );
                  })}
                </div>

                {/* Account / Quick Actions Bar */}
                <div className="pt-2 border-t border-slate-100 dark:border-white/5 space-y-2">
                  <button
                    onClick={() => {
                      setIsDrawerOpen(false);
                      onOpenSettings();
                    }}
                    className="w-full flex items-center justify-between p-3 rounded-xl bg-slate-100/80 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300 text-xs font-medium min-h-[44px] cursor-pointer active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-2.5">
                      <Settings size={16} className="text-slate-500" />
                      <span>Platform Settings & API Tokens</span>
                    </div>
                    <ChevronRight size={14} className="text-slate-400" />
                  </button>

                  <button
                    onClick={() => {
                      setIsDrawerOpen(false);
                      onLogout();
                    }}
                    className="w-full flex items-center justify-between p-3 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-medium min-h-[44px] cursor-pointer active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-2.5">
                      <LogOut size={16} />
                      <span>Sign Out ({userMetadata?.email?.split('@')[0] || 'User'})</span>
                    </div>
                    <ChevronRight size={14} className="text-rose-400" />
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};
