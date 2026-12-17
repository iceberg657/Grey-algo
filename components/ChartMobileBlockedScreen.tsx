import React from 'react';
import { Monitor, ArrowLeft, Smartphone, Tablet } from 'lucide-react';
import type { DesktopCapabilityState } from '../utils/deviceCapability';

interface ChartMobileBlockedScreenProps {
  capability: DesktopCapabilityState;
  onReturnHome: () => void;
}

export const ChartMobileBlockedScreen: React.FC<ChartMobileBlockedScreenProps> = ({
  capability,
  onReturnHome,
}) => {
  const isTablet = capability.reason === 'tablet_device';
  const isSmallWindow = capability.reason === 'small_viewport';

  return (
    <div className="min-h-screen bg-[#080b11] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-[#0e1422] border border-slate-800/80 p-8 shadow-2xl">
        <div className="flex items-center justify-center w-14 h-14 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-400 mb-6 mx-auto">
          {isTablet ? <Tablet size={26} /> : isSmallWindow ? <Monitor size={26} /> : <Smartphone size={26} />}
        </div>

        <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-blue-400 text-center mb-2">
          GreyAlpha Terminal Access
        </p>

        <h1 className="text-xl font-bold text-white text-center tracking-tight mb-3">
          Desktop &amp; Laptop Only
        </h1>

        <p className="text-sm text-slate-400 text-center leading-relaxed mb-6">
          GreyAlpha Charting is currently available on laptop and desktop computers only.
          {isSmallWindow
            ? ' Please expand your browser window to at least 1024px wide or switch to a laptop/desktop workspace.'
            : ' Multi-pane technical charting, canvas drawing primitives, and Gemini 4 Live chart analysis require a full desktop environment.'}
        </p>

        <div className="rounded-xl bg-[#080b11] border border-slate-800/80 p-3.5 mb-6 text-xs text-slate-400 space-y-1.5 font-mono">
          <div className="flex items-center justify-between">
            <span>Detected Viewport</span>
            <span className="text-slate-200 tabular-nums">
              {capability.viewportWidth} &times; {capability.viewportHeight}px
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Required Environment</span>
            <span className="text-blue-400">Laptop / Desktop (&ge; 1024px)</span>
          </div>
        </div>

        <button
          onClick={onReturnHome}
          className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          <ArrowLeft size={16} />
          <span>Return to GreyAlpha Workspace</span>
        </button>
      </div>
    </div>
  );
};
