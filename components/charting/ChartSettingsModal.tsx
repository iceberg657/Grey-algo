import React from 'react';
import { X, RotateCcw, Sliders, Sun, Moon, Monitor } from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { DEFAULT_CHART_APPEARANCE, isLightColor, type ChartAppearanceSettings } from '../../types/charting';
import { CHART_TYPE_OPTIONS, resolveChartType } from '../../utils/chartSeriesTransforms';

interface ChartSettingsModalProps {
  settings: ChartAppearanceSettings;
  onChange: (next: ChartAppearanceSettings) => void;
  onClose: () => void;
}

const BG_CATEGORIES = [
  {
    label: 'Dark Palette',
    presets: [
      { color: '#080b11', name: 'Obsidian' },
      { color: '#0b101b', name: 'Midnight' },
      { color: '#0f172a', name: 'Deep Slate' },
      { color: '#111827', name: 'Night' },
      { color: '#05080f', name: 'Pitch Dark' },
    ],
  },
  {
    label: 'Grey Palette',
    presets: [
      { color: '#1e222d', name: 'Terminal Grey' },
      { color: '#252932', name: 'Slate Grey' },
      { color: '#2a2e39', name: 'Charcoal' },
      { color: '#334155', name: 'Medium Slate' },
      { color: '#475569', name: 'Cool Grey' },
    ],
  },
  {
    label: 'Light Palette',
    presets: [
      { color: '#ffffff', name: 'Pure White' },
      { color: '#f8fafc', name: 'Daylight Slate' },
      { color: '#f1f5f9', name: 'Soft Light' },
      { color: '#e2e8f0', name: 'Neutral Daylight' },
      { color: '#cbd5e1', name: 'Silver Slate' },
    ],
  },
];

const BULL_PRESETS = ['#10b981', '#22c55e', '#3b82f6', '#06b6d4', '#14b8a6'];
const BEAR_PRESETS = ['#ef4444', '#f43f5e', '#f97316', '#ec4899', '#94a3b8'];

export const ChartSettingsModal: React.FC<ChartSettingsModalProps> = ({ settings, onChange, onClose }) => {
  const { theme, setTheme } = useTheme();
  const update = <K extends keyof ChartAppearanceSettings>(key: K, value: ChartAppearanceSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  const setDaylightPreset = () => {
    setTheme('light');
    onChange({
      ...settings,
      backgroundColor: '#ffffff',
      gridColor: 'rgba(100, 116, 139, 0.12)',
    });
  };

  const setGreyTerminalPreset = () => {
    onChange({
      ...settings,
      backgroundColor: '#1e222d',
      gridColor: 'rgba(148, 163, 184, 0.1)',
    });
  };

  const setDarkSlatePreset = () => {
    setTheme('dark');
    onChange({
      ...settings,
      backgroundColor: '#0b101b',
      gridColor: 'rgba(148, 163, 184, 0.08)',
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className={`w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden transition-colors ${
        theme === 'light' ? 'bg-white border-slate-200 text-slate-800' : 'bg-[#0d1320] border-slate-800 text-slate-100'
      }`}>
        <div className={`px-5 py-4 border-b flex items-center justify-between ${
          theme === 'light' ? 'bg-slate-50 border-slate-200' : 'bg-[#0d1320] border-slate-800'
        }`}>
          <div className="flex items-center gap-2.5">
            <Sliders size={18} className="text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-bold tracking-tight">Chart Appearance &amp; Scales</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`p-1.5 rounded-lg cursor-pointer ${
              theme === 'light' ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-200' : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
            aria-label="Close Settings"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-5 text-sm max-h-[75vh] overflow-y-auto">
          {/* Chart Type Selector */}
          <div className="space-y-1.5">
            <span className={`font-semibold text-xs uppercase tracking-wider block ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>
              Chart Type
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {CHART_TYPE_OPTIONS.map((opt) => {
                const active = resolveChartType(settings.chartType) === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => update('chartType', opt.id)}
                    title={opt.description}
                    className={`py-2 px-2.5 rounded-xl border text-left text-xs font-semibold cursor-pointer transition-all ${
                      active
                        ? theme === 'light'
                          ? 'bg-blue-50 border-blue-500 text-blue-700 shadow-sm'
                          : 'bg-blue-600/20 border-blue-500 text-blue-300 shadow-sm'
                        : theme === 'light'
                          ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                          : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Theme Presets */}
          <div className="space-y-1.5">
            <span className={`font-semibold text-xs uppercase tracking-wider block ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>
              Quick Workspace Theme Presets
            </span>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={setDaylightPreset}
                className={`py-2 px-2.5 rounded-xl border flex items-center justify-center gap-2 text-xs font-semibold cursor-pointer transition-all ${
                  isLightColor(settings.backgroundColor)
                    ? 'bg-blue-50 border-blue-400 text-blue-700 shadow-sm'
                    : theme === 'light'
                      ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                <Sun size={14} className="text-amber-500" />
                <span>Light Mode</span>
              </button>

              <button
                type="button"
                onClick={setGreyTerminalPreset}
                className={`py-2 px-2.5 rounded-xl border flex items-center justify-center gap-2 text-xs font-semibold cursor-pointer transition-all ${
                  settings.backgroundColor === '#1e222d' || settings.backgroundColor === '#252932' || settings.backgroundColor === '#2a2e39'
                    ? 'bg-blue-600/15 border-blue-400 text-blue-400 shadow-sm'
                    : theme === 'light'
                      ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                <Monitor size={14} className="text-slate-400" />
                <span>Grey Terminal</span>
              </button>

              <button
                type="button"
                onClick={setDarkSlatePreset}
                className={`py-2 px-2.5 rounded-xl border flex items-center justify-center gap-2 text-xs font-semibold cursor-pointer transition-all ${
                  settings.backgroundColor === '#0b101b' || settings.backgroundColor === '#080b11'
                    ? 'bg-blue-600/15 border-blue-400 text-blue-400 shadow-sm'
                    : theme === 'light'
                      ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                <Moon size={14} className="text-emerald-400" />
                <span>Dark Slate</span>
              </button>
            </div>
          </div>

          {/* Canvas Background Categories */}
          <div className="space-y-3 pt-3 border-t border-slate-700/50">
            <div className="flex items-center justify-between">
              <div>
                <p className={`font-semibold ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Canvas Background</p>
                <p className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>
                  Choose Dark, Grey, Light, or any custom color
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={settings.backgroundColor}
                  onChange={(e) => update('backgroundColor', e.target.value)}
                  className="w-7 h-7 rounded-lg border cursor-pointer border-slate-600"
                  title="Pick custom hex color"
                />
                <span className="font-mono text-xs tabular-nums text-slate-400 uppercase">
                  {settings.backgroundColor}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              {BG_CATEGORIES.map((cat) => (
                <div key={cat.label} className="flex items-center justify-between text-xs">
                  <span className={`font-medium ${theme === 'light' ? 'text-slate-600' : 'text-slate-400'}`}>
                    {cat.label}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {cat.presets.map((item) => (
                      <button
                        key={item.color}
                        type="button"
                        onClick={() => update('backgroundColor', item.color)}
                        title={`${item.name} (${item.color})`}
                        className={`w-7 h-7 rounded-lg border cursor-pointer transition-transform ${
                          settings.backgroundColor.toLowerCase() === item.color.toLowerCase()
                            ? 'border-blue-500 ring-2 ring-blue-500/50 scale-105'
                            : theme === 'light'
                              ? 'border-slate-300 hover:scale-105'
                              : 'border-slate-700 hover:scale-105'
                        }`}
                        style={{ backgroundColor: item.color }}
                        aria-label={`Background ${item.name}`}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Bullish Candle & Wick */}
          <div className="flex items-center justify-between">
            <div>
              <p className={`font-semibold ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Bullish Candles</p>
              <p className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>Up-close body and wick color</p>
            </div>
            <div className="flex items-center gap-2">
              {BULL_PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => onChange({ ...settings, upColor: c, wickUpColor: c })}
                  className={`w-6 h-6 rounded-full border cursor-pointer ${
                    settings.upColor === c ? 'border-white scale-110 ring-2 ring-emerald-500/50' : 'border-slate-700'
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`Bull color ${c}`}
                />
              ))}
            </div>
          </div>

          {/* Bearish Candle & Wick */}
          <div className="flex items-center justify-between">
            <div>
              <p className={`font-semibold ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Bearish Candles</p>
              <p className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>Down-close body and wick color</p>
            </div>
            <div className="flex items-center gap-2">
              {BEAR_PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => onChange({ ...settings, downColor: c, wickDownColor: c })}
                  className={`w-6 h-6 rounded-full border cursor-pointer ${
                    settings.downColor === c ? 'border-white scale-110 ring-2 ring-rose-500/50' : 'border-slate-700'
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`Bear color ${c}`}
                />
              ))}
            </div>
          </div>

          {/* Crosshair Mode */}
          <div className="flex items-center justify-between">
            <div>
              <p className={`font-semibold ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Crosshair Snap Mode</p>
              <p className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>Magnet snaps crosshair directly to candle OHLC</p>
            </div>
            <div className={`flex items-center gap-1 p-1 rounded-lg border ${
              theme === 'light' ? 'bg-slate-100 border-slate-200' : 'bg-slate-900 border-slate-800'
            }`}>
              {(['normal', 'magnet'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => update('crosshairMode', m)}
                  className={`px-3 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer ${
                    settings.crosshairMode === m
                      ? 'bg-blue-600 text-white'
                      : theme === 'light'
                        ? 'text-slate-600 hover:text-slate-900'
                        : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {/* Toggles */}
          <div className={`space-y-3 pt-2 border-t ${theme === 'light' ? 'border-slate-200' : 'border-slate-800/80'}`}>
            <label className="flex items-center justify-between cursor-pointer">
              <div>
                <span className={`font-semibold block ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Grid Lines</span>
                <span className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>Horizontal and vertical price/time grid</span>
              </div>
              <input
                type="checkbox"
                checked={settings.gridVisible}
                onChange={(e) => update('gridVisible', e.target.checked)}
                className="w-4 h-4 accent-blue-500 cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between cursor-pointer">
              <div>
                <span className={`font-semibold block ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Watermark Label</span>
                <span className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>Display instrument &amp; timeframe watermark behind candles</span>
              </div>
              <input
                type="checkbox"
                checked={settings.showSessionWatermark}
                onChange={(e) => update('showSessionWatermark', e.target.checked)}
                className="w-4 h-4 accent-blue-500 cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between cursor-pointer">
              <div>
                <span className={`font-semibold block ${theme === 'light' ? 'text-slate-800' : 'text-slate-200'}`}>Live Price Line</span>
                <span className={`text-xs ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>Highlight current real-time market price across scale</span>
              </div>
              <input
                type="checkbox"
                checked={settings.showBidAskLine}
                onChange={(e) => update('showBidAskLine', e.target.checked)}
                className="w-4 h-4 accent-blue-500 cursor-pointer"
              />
            </label>
          </div>

          <div className={`pt-3 border-t text-[11px] flex items-center justify-between gap-2 ${
            theme === 'light' ? 'border-slate-200 text-slate-500' : 'border-slate-800/80 text-slate-400'
          }`}>
            <span>Chart engine uses TradingView Lightweight Charts™ (Apache 2.0).</span>
            <a
              href="https://www.tradingview.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-500 dark:text-blue-400 hover:underline underline-offset-2 shrink-0 font-medium"
            >
              tradingview.com
            </a>
          </div>
        </div>

        <div className={`px-5 py-3.5 border-t flex items-center justify-between ${
          theme === 'light' ? 'bg-slate-50 border-slate-200' : 'bg-[#090e18] border-slate-800'
        }`}>
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_CHART_APPEARANCE })}
            className={`inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer ${
              theme === 'light' ? 'text-slate-500 hover:text-slate-800' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <RotateCcw size={13} />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
