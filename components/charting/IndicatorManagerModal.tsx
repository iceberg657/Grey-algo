import React, { useState } from 'react';
import { X, Eye, EyeOff, Trash2, Plus, Activity, Layers, AlertCircle, CheckCircle2 } from 'lucide-react';
import { GREYALPHA_CUSTOM_INDICATOR_REGISTRY } from '../../utils/chartCustomIndicators';
import type {
  GreyAlphaCustomIndicatorId,
  GreyAlphaIndicatorTelemetry,
  TechnicalIndicatorConfig,
  TechnicalIndicatorKind,
} from '../../types/charting';

interface IndicatorManagerModalProps {
  indicators: TechnicalIndicatorConfig[];
  onChangeIndicators: (next: TechnicalIndicatorConfig[]) => void;
  customFlags: Record<GreyAlphaCustomIndicatorId, boolean>;
  onToggleCustomFlag: (id: GreyAlphaCustomIndicatorId, enabled: boolean) => void;
  customTelemetry: GreyAlphaIndicatorTelemetry[];
  volumeAvailable: boolean;
  onClose: () => void;
}

const INDICATOR_TEMPLATES: Array<{
  kind: TechnicalIndicatorKind;
  name: string;
  pane: 'overlay' | 'oscillator';
  color: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  params: TechnicalIndicatorConfig['params'];
}> = [
  { kind: 'EMA_9', name: 'EMA 9', pane: 'overlay', color: '#38bdf8', params: { period: 9 } },
  { kind: 'EMA_20', name: 'EMA 20', pane: 'overlay', color: '#60a5fa', params: { period: 20 } },
  { kind: 'EMA_50', name: 'EMA 50', pane: 'overlay', color: '#f59e0b', params: { period: 50 } },
  { kind: 'EMA_200', name: 'EMA 200', pane: 'overlay', color: '#a855f7', params: { period: 200 } },
  { kind: 'SMA', name: 'SMA', pane: 'overlay', color: '#94a3b8', params: { period: 20 } },
  { kind: 'BOLLINGER', name: 'Bollinger Bands', pane: 'overlay', color: '#3b82f6', secondaryColor: '#64748b', params: { period: 20, stdDev: 2 } },
  { kind: 'SUPPORT_RESISTANCE', name: 'Support & Resistance', pane: 'overlay', color: '#10b981', secondaryColor: '#ef4444', params: { period: 5 } },
  { kind: 'RSI', name: 'RSI', pane: 'oscillator', color: '#38bdf8', params: { period: 14 } },
  { kind: 'MACD', name: 'MACD', pane: 'oscillator', color: '#3b82f6', secondaryColor: '#f59e0b', tertiaryColor: '#10b981', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
  { kind: 'ATR', name: 'ATR', pane: 'oscillator', color: '#eab308', params: { period: 14 } },
  { kind: 'VOLUME', name: 'Volume', pane: 'overlay', color: '#10b981', secondaryColor: '#ef4444', params: {} },
];

const COLOR_OPTIONS = ['#38bdf8', '#60a5fa', '#3b82f6', '#10b981', '#f59e0b', '#eab308', '#a855f7', '#ec4899', '#ef4444', '#94a3b8'];

export const IndicatorManagerModal: React.FC<IndicatorManagerModalProps> = ({
  indicators,
  onChangeIndicators,
  customFlags,
  onToggleCustomFlag,
  customTelemetry,
  volumeAvailable,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'technical' | 'greyalpha'>('technical');

  const addIndicator = (tpl: (typeof INDICATOR_TEMPLATES)[number]) => {
    // If VOLUME or SUPPORT_RESISTANCE already exists, just enable & show it instead of duplicating
    if (tpl.kind === 'VOLUME' || tpl.kind === 'SUPPORT_RESISTANCE') {
      const existing = indicators.find((i) => i.kind === tpl.kind);
      if (existing) {
        onChangeIndicators(
          indicators.map((i) => (i.kind === tpl.kind ? { ...i, enabled: true, visible: true } : i))
        );
        return;
      }
    }

    const displayName =
      tpl.kind === 'SUPPORT_RESISTANCE'
        ? `Support & Resistance (${tpl.params.period || 5})`
        : tpl.params.period
          ? `${tpl.name.split(' ')[0]} (${tpl.params.period})`
          : tpl.name;

    const newItem: TechnicalIndicatorConfig = {
      id: `${tpl.kind.toLowerCase()}_${Date.now().toString(36)}`,
      kind: tpl.kind,
      name: displayName,
      enabled: true,
      visible: true,
      pane: tpl.pane,
      color: tpl.color,
      secondaryColor: tpl.secondaryColor,
      tertiaryColor: tpl.tertiaryColor,
      lineWidth: tpl.kind === 'SUPPORT_RESISTANCE' ? 1 : 2,
      params: { ...tpl.params },
    };
    onChangeIndicators([...indicators, newItem]);
  };

  const updateIndicator = (id: string, patch: Partial<TechnicalIndicatorConfig>) => {
    onChangeIndicators(
      indicators.map((ind) => {
        if (ind.id !== id) return ind;
        const merged = { ...ind, ...patch };
        if (patch.params) {
          merged.params = { ...ind.params, ...patch.params };
          if (merged.kind === 'SMA' || merged.kind.startsWith('EMA_')) {
            const p = merged.params.period || 20;
            merged.name = `${merged.kind === 'SMA' ? 'SMA' : 'EMA'} ${p}`;
          } else if (merged.kind === 'RSI' || merged.kind === 'ATR') {
            merged.name = `${merged.kind} (${merged.params.period || 14})`;
          } else if (merged.kind === 'BOLLINGER') {
            merged.name = `Bollinger (${merged.params.period || 20}, ${merged.params.stdDev || 2})`;
          } else if (merged.kind === 'SUPPORT_RESISTANCE') {
            const p = Math.max(2, Math.min(20, merged.params.period || 5));
            merged.params.period = p;
            merged.name = `Support & Resistance (${p})`;
          } else if (merged.kind === 'MACD') {
            merged.name = `MACD (${merged.params.fastPeriod || 12}, ${merged.params.slowPeriod || 26}, ${merged.params.signalPeriod || 9})`;
          }
        }
        return merged;
      })
    );
  };

  const removeIndicator = (id: string) => {
    onChangeIndicators(indicators.filter((i) => i.id !== id));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[86vh] flex flex-col rounded-2xl bg-[#0d1320] border border-slate-800 shadow-2xl overflow-hidden text-slate-100">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <Activity size={18} className="text-blue-400" />
            <h2 className="text-base font-bold tracking-tight">Indicators &amp; GreyAlpha Engines</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Close Indicator Manager"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tab Bar */}
        <div className="px-5 pt-3 border-b border-slate-800 flex items-center gap-2 shrink-0 bg-[#090e18]">
          <button
            type="button"
            onClick={() => setActiveTab('technical')}
            className={`px-4 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors cursor-pointer ${
              activeTab === 'technical'
                ? 'border-blue-500 text-white bg-[#0d1320]'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Technical Indicators ({indicators.filter((i) => i.enabled).length} Active)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('greyalpha')}
            className={`px-4 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'greyalpha'
                ? 'border-blue-500 text-white bg-[#0d1320]'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers size={13} />
            <span>
              GreyAlpha Custom ({Object.values(customFlags).filter(Boolean).length}/
              {GREYALPHA_CUSTOM_INDICATOR_REGISTRY.length})
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {activeTab === 'technical' ? (
            <>
              {/* Add Indicator Strip */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  Add Indicator Instance
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {INDICATOR_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.kind}
                      type="button"
                      onClick={() => addIndicator(tpl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-blue-500/40 text-xs font-medium text-slate-200 cursor-pointer transition-colors"
                    >
                      <Plus size={12} className="text-blue-400" />
                      <span>{tpl.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Configured Indicators List */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Active &amp; Configured Studies
                </p>
                {indicators.length === 0 ? (
                  <div className="p-6 text-center rounded-xl border border-dashed border-slate-800 text-slate-400 text-xs">
                    No technical indicators configured. Use the buttons above to add moving averages, oscillators, or volatility bands.
                  </div>
                ) : (
                  indicators.map((ind) => {
                    const isVolUnavailable = ind.kind === 'VOLUME' && !volumeAvailable;
                    return (
                      <div
                        key={ind.id}
                        className="rounded-xl bg-[#090e18] border border-slate-800/90 p-3 flex flex-col gap-2.5"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={ind.enabled}
                              onChange={(e) => updateIndicator(ind.id, { enabled: e.target.checked })}
                              className="w-4 h-4 accent-blue-500 cursor-pointer"
                              aria-label={`Enable ${ind.name}`}
                            />
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: ind.color }}
                            />
                            <span className="text-sm font-semibold text-white truncate">{ind.name}</span>
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                              {ind.pane}
                            </span>
                            {isVolUnavailable && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-amber-400">
                                <AlertCircle size={12} />
                                <span>Feed omits real volume</span>
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => updateIndicator(ind.id, { visible: !ind.visible })}
                              title={ind.visible ? 'Hide on chart' : 'Show on chart'}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                              {ind.visible ? <Eye size={14} /> : <EyeOff size={14} className="text-slate-600" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => removeIndicator(ind.id)}
                              title="Remove indicator"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>

                        {/* Parameters & Appearance */}
                        <div className="flex flex-wrap items-center gap-3 pl-6 pt-1 text-xs text-slate-400">
                          {ind.params.period !== undefined && (
                            <label className="flex items-center gap-1.5">
                              <span>{ind.kind === 'SUPPORT_RESISTANCE' ? 'Pivot' : 'Period'}</span>
                              <input
                                type="number"
                                min={2}
                                max={ind.kind === 'SUPPORT_RESISTANCE' ? 20 : 500}
                                value={ind.params.period}
                                onChange={(e) => {
                                  const maxVal = ind.kind === 'SUPPORT_RESISTANCE' ? 20 : 500;
                                  const fallback = ind.kind === 'SUPPORT_RESISTANCE' ? 5 : 14;
                                  updateIndicator(ind.id, {
                                    params: { period: Math.max(2, Math.min(maxVal, Number(e.target.value) || fallback)) },
                                  });
                                }}
                                className="w-16 !px-2 !py-1 !text-xs !rounded-lg font-mono text-center"
                              />
                            </label>
                          )}

                          {ind.params.stdDev !== undefined && (
                            <label className="flex items-center gap-1.5">
                              <span>StdDev</span>
                              <input
                                type="number"
                                min={0.5}
                                max={5}
                                step={0.5}
                                value={ind.params.stdDev}
                                onChange={(e) =>
                                  updateIndicator(ind.id, {
                                    params: { stdDev: Math.max(0.5, Math.min(5, Number(e.target.value) || 2)) },
                                  })
                                }
                                className="w-14 !px-2 !py-1 !text-xs !rounded-lg font-mono text-center"
                              />
                            </label>
                          )}

                          {ind.kind === 'MACD' && (
                            <>
                              <label className="flex items-center gap-1.5">
                                <span>Fast</span>
                                <input
                                  type="number"
                                  min={2}
                                  max={100}
                                  value={ind.params.fastPeriod || 12}
                                  onChange={(e) =>
                                    updateIndicator(ind.id, {
                                      params: { fastPeriod: Math.max(2, Number(e.target.value) || 12) },
                                    })
                                  }
                                  className="w-14 !px-2 !py-1 !text-xs !rounded-lg font-mono text-center"
                                />
                              </label>
                              <label className="flex items-center gap-1.5">
                                <span>Slow</span>
                                <input
                                  type="number"
                                  min={3}
                                  max={200}
                                  value={ind.params.slowPeriod || 26}
                                  onChange={(e) =>
                                    updateIndicator(ind.id, {
                                      params: { slowPeriod: Math.max(3, Number(e.target.value) || 26) },
                                    })
                                  }
                                  className="w-14 !px-2 !py-1 !text-xs !rounded-lg font-mono text-center"
                                />
                              </label>
                              <label className="flex items-center gap-1.5">
                                <span>Signal</span>
                                <input
                                  type="number"
                                  min={2}
                                  max={50}
                                  value={ind.params.signalPeriod || 9}
                                  onChange={(e) =>
                                    updateIndicator(ind.id, {
                                      params: { signalPeriod: Math.max(2, Number(e.target.value) || 9) },
                                    })
                                  }
                                  className="w-14 !px-2 !py-1 !text-xs !rounded-lg font-mono text-center"
                                />
                              </label>
                            </>
                          )}

                          {/* Color Swatches */}
                          <div className="flex items-center gap-1 ml-auto">
                            {COLOR_OPTIONS.map((c) => (
                              <button
                                key={c}
                                type="button"
                                onClick={() => updateIndicator(ind.id, { color: c })}
                                className={`w-3.5 h-3.5 rounded-full border cursor-pointer ${
                                  ind.color === c ? 'border-white scale-110' : 'border-slate-700'
                                }`}
                                style={{ backgroundColor: c }}
                                aria-label={`Set color ${c}`}
                              />
                            ))}
                          </div>

                          {/* Width */}
                          <div className="flex items-center gap-1">
                            {[1, 2, 3].map((w) => (
                              <button
                                key={w}
                                type="button"
                                onClick={() => updateIndicator(ind.id, { lineWidth: w })}
                                className={`px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer ${
                                  ind.lineWidth === w ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {w}px
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {GREYALPHA_CUSTOM_INDICATOR_REGISTRY.map((def) => {
                const enabled = Boolean(customFlags[def.id]);
                const telemetryItem = customTelemetry.find((t) => t.id === def.id);

                return (
                  <div
                    key={def.id}
                    className={`rounded-xl border p-3.5 transition-colors flex flex-col justify-between gap-2.5 ${
                      enabled
                        ? 'bg-[#090e18] border-blue-500/40'
                        : 'bg-[#090e18]/60 border-slate-800/80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: def.color }}
                          />
                          <h3 className="text-sm font-semibold text-white truncate">{def.name}</h3>
                        </div>
                        <p className="text-xs text-slate-400 mt-1 leading-relaxed">{def.description}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleCustomFlag(def.id, !enabled)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 cursor-pointer transition-colors ${
                          enabled
                            ? 'bg-blue-600 text-white hover:bg-blue-500'
                            : 'bg-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {enabled ? 'Enabled' : 'Enable'}
                      </button>
                    </div>

                    {enabled && telemetryItem && (
                      <div className="pt-2 border-t border-slate-800/80 text-[11px] space-y-1">
                        <div className="flex items-center gap-1.5 font-mono">
                          {telemetryItem.available ? (
                            <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />
                          ) : (
                            <AlertCircle size={12} className="text-amber-400 shrink-0" />
                          )}
                          <span className={telemetryItem.available ? 'text-emerald-300' : 'text-amber-300'}>
                            {telemetryItem.statusLabel}
                          </span>
                        </div>
                        {telemetryItem.details.map((line, i) => (
                          <p key={i} className="text-slate-400 leading-snug">
                            {line}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 bg-[#090e18] border-t border-slate-800 flex items-center justify-between shrink-0 text-xs text-slate-400">
          <span>All indicators evaluate authentic market OHLC data only.</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
          >
            Apply &amp; Close
          </button>
        </div>
      </div>
    </div>
  );
};
