import React, { useMemo, useState } from 'react';
import type {
  ChartCandle,
  GreyAlphaIndicatorTelemetry,
  TechnicalIndicatorConfig,
} from '../../types/charting';
import { GREYALPHA_CUSTOM_INDICATOR_REGISTRY } from '../../utils/chartCustomIndicators';
import {
  computeAtrSeriesPoints,
  computeBollingerSeries,
  computeEmaSeriesPoints,
  computeMacdSeries,
  computeRsiSeriesPoints,
  computeSmaSeriesPoints,
  computeSupportResistanceLevels,
} from '../../utils/technicalIndicators';

interface IndicatorLegendChipsProps {
  candles: ChartCandle[];
  precision: number;
  indicators: TechnicalIndicatorConfig[];
  customTelemetry: GreyAlphaIndicatorTelemetry[];
  isLight: boolean;
  compact?: boolean;
}

interface LegendChipItem {
  key: string;
  label: string;
  color: string;
  priceText: string | null;
  tooltip?: string;
}

export const IndicatorLegendChips: React.FC<IndicatorLegendChipsProps> = ({
  candles,
  precision,
  indicators,
  customTelemetry,
  isLight,
  compact = false,
}) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);

  const items = useMemo<LegendChipItem[]>(() => {
    const out: LegendChipItem[] = [];
    const fmt = (val: unknown): string | null => {
      const n = Number(val);
      return Number.isFinite(n) ? `@${n.toFixed(precision)}` : null;
    };

    // 1. Enabled GreyAlpha custom indicators (name + semantic color only; price on hover/tap)
    for (const t of customTelemetry) {
      const def = GREYALPHA_CUSTOM_INDICATOR_REGISTRY.find((r) => r.id === t.id);
      let color = def?.color || '#3b82f6';
      let label = def?.shortLabel || t.name;
      let priceText: string | null = null;
      let tooltip: string | undefined;

      const m = t.metrics || {};

      switch (t.id) {
        case 'liquidity_sweeps': {
          label = 'Liquidity Sweep';
          if (m.detected) {
            // Color indicates Buy-side (BSL = red/rose) vs Sell-side (SSL = emerald/green)
            const isBuySide = m.type === 'BSL_SWEEP';
            color = isBuySide ? '#ef4444' : '#10b981';
            tooltip = isBuySide ? 'Buy-side Liquidity Sweep' : 'Sell-side Liquidity Sweep';
            priceText = fmt(m.sweptLevel);
          } else {
            color = isLight ? '#94a3b8' : '#64748b';
            priceText = null;
          }
          break;
        }
        case 'bos_choch': {
          if (m.chochDetected) {
            color = '#f59e0b';
            priceText = fmt(m.chochLevel);
          } else if (m.bosDetected) {
            color = m.bosDirection === 'BEARISH' ? '#ef4444' : '#10b981';
            priceText = fmt(m.bosLevel);
          } else {
            color = isLight ? '#94a3b8' : '#64748b';
            priceText = null;
          }
          break;
        }
        case 'equilibrium': {
          label = 'Equilibrium';
          priceText = fmt(m.equilibrium);
          break;
        }
        case 'premium_discount': {
          label = 'Premium / Discount';
          const hi = Number(m.rangeHigh);
          const lo = Number(m.rangeLow);
          if (Number.isFinite(hi) && Number.isFinite(lo)) {
            priceText = `@${hi.toFixed(precision)} / ${lo.toFixed(precision)}`;
          }
          break;
        }
        case 'trend_engine': {
          label = 'Trend Engine';
          priceText = fmt(m.ema200);
          break;
        }
        case 'market_structure': {
          label = 'Market Structure';
          priceText = fmt(m.lastSwingHigh ?? m.lastSwingLow);
          break;
        }
        case 'volume_profile': {
          label = 'Volume Profile';
          priceText = fmt(m.poc);
          break;
        }
        case 'auto_fib': {
          label = 'Auto Fib';
          color = m.direction === 'DOWN' ? '#f59e0b' : '#eab308';
          const gp = fmt(m.goldenPocket618);
          priceText = gp ? `GP ${gp}` : null;
          tooltip = m.direction === 'DOWN' ? 'Auto Fib (High → Low)' : 'Auto Fib (Low → High)';
          break;
        }
        case 'sniper_signals': {
          label = 'Sniper Signals';
          priceText = fmt(m.primaryPrice);
          break;
        }
        case 'quant_signals': {
          label = 'Quant Signals';
          priceText = fmt(m.kalmanEstimate);
          break;
        }
        case 'rca_annotations': {
          label = 'RCA Annotations';
          priceText = fmt(m.oteSweetSpot);
          break;
        }
        case 'reversal_probability': {
          label = 'Reversal Prob';
          const pct = Number(m.trapProbabilityPct);
          priceText = Number.isFinite(pct) ? `${Math.round(pct)}%` : null;
          break;
        }
      }

      out.push({
        key: `custom:${t.id}`,
        label,
        color,
        priceText,
        tooltip,
      });
    }

    // 2. Enabled technical indicators (Moving Averages, Bollinger, RSI, MACD, ATR, Volume)
    if (candles.length > 0) {
      for (const ind of indicators) {
        if (!ind.enabled || !ind.visible) continue;
        let priceText: string | null = null;
        const period = Number(ind.params?.period || 20);

        if (ind.kind === 'EMA_9' || ind.kind === 'EMA_20' || ind.kind === 'EMA_50' || ind.kind === 'EMA_200') {
          const pts = computeEmaSeriesPoints(candles, period);
          const last = pts[pts.length - 1];
          if (last) priceText = `@${last.value.toFixed(precision)}`;
        } else if (ind.kind === 'SMA') {
          const pts = computeSmaSeriesPoints(candles, period);
          const last = pts[pts.length - 1];
          if (last) priceText = `@${last.value.toFixed(precision)}`;
        } else if (ind.kind === 'BOLLINGER') {
          const stdDev = Number(ind.params?.stdDev || 2);
          const bb = computeBollingerSeries(candles, period, stdDev);
          const midLast = bb.middle[bb.middle.length - 1];
          if (midLast) priceText = `@${midLast.value.toFixed(precision)}`;
        } else if (ind.kind === 'RSI') {
          const pts = computeRsiSeriesPoints(candles, Number(ind.params?.period || 14));
          const last = pts[pts.length - 1];
          if (last) priceText = `${last.value.toFixed(1)}`;
        } else if (ind.kind === 'ATR') {
          const pts = computeAtrSeriesPoints(candles, Number(ind.params?.period || 14));
          const last = pts[pts.length - 1];
          if (last) priceText = `@${last.value.toFixed(precision)}`;
        } else if (ind.kind === 'MACD') {
          const res = computeMacdSeries(
            candles,
            Number(ind.params?.fastPeriod || 12),
            Number(ind.params?.slowPeriod || 26),
            Number(ind.params?.signalPeriod || 9)
          );
          const last = res.macd[res.macd.length - 1];
          if (last) priceText = `${last.value.toFixed(precision)}`;
        } else if (ind.kind === 'SUPPORT_RESISTANCE') {
          const sr = computeSupportResistanceLevels(candles, Number(ind.params?.period || 5));
          const parts: string[] = [];
          if (sr.nearestSupport) parts.push(`S @${sr.nearestSupport.price.toFixed(precision)}`);
          if (sr.nearestResistance) parts.push(`R @${sr.nearestResistance.price.toFixed(precision)}`);
          if (parts.length > 0) priceText = parts.join(' / ');
        } else if (ind.kind === 'VOLUME') {
          const lastVol = candles[candles.length - 1]?.volume;
          if (lastVol !== undefined) priceText = `${lastVol}`;
        }

        out.push({
          key: `tech:${ind.id}`,
          label: ind.name,
          color: ind.color || '#60a5fa',
          priceText,
        });
      }
    }

    return out;
  }, [candles, precision, indicators, customTelemetry, isLight]);

  if (items.length === 0) return null;

  return (
    <div className="pointer-events-auto flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {items.map((item) => {
        const isRevealed = hoveredKey === item.key || pinnedKey === item.key;
        const canReveal = Boolean(item.priceText);
        return (
          <button
            key={item.key}
            type="button"
            title={item.tooltip}
            onMouseEnter={() => setHoveredKey(item.key)}
            onMouseLeave={() => setHoveredKey((k) => (k === item.key ? null : k))}
            onClick={(e) => {
              e.stopPropagation();
              setPinnedKey((prev) => (prev === item.key ? null : item.key));
            }}
            className={`inline-flex items-center gap-1 whitespace-nowrap font-mono rounded border backdrop-blur-sm transition-colors cursor-pointer ${
              compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
            } ${
              isRevealed
                ? isLight
                  ? 'bg-white/95 border-slate-400 text-slate-900 shadow-xs'
                  : 'bg-[#0f172a]/95 border-slate-600 text-slate-100 shadow-xs'
                : isLight
                  ? 'bg-white/80 border-slate-300/80 text-slate-700 hover:bg-white'
                  : 'bg-[#080b11]/70 border-slate-800/80 text-slate-300 hover:bg-[#0d1424]/90'
            }`}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: item.color }}
            />
            <span className="font-medium">{item.label}</span>
            {isRevealed && canReveal && (
              <span
                className="font-semibold tabular-nums"
                style={{ color: item.color }}
              >
                {item.priceText}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
