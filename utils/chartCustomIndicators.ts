import type { SeriesMarker, Time } from 'lightweight-charts';
import { computeFullTechnicalFoundation } from './analyticsFoundation';
import { analyzeRCA } from './rcaEngine';
import { calculateVolumeProfile } from './quantEngine';
import { detectFVG, detectOrderBlock } from './sharedEngine';
import { computeRangeVolumeProfile, type VolumeProfileBin } from './chartSeriesTransforms';
import type {
  ChartCandle,
  GreyAlphaCustomIndicatorConfig,
  GreyAlphaCustomIndicatorId,
  GreyAlphaIndicatorTelemetry,
} from '../types/charting';

export const GREYALPHA_CUSTOM_INDICATOR_REGISTRY: Omit<GreyAlphaCustomIndicatorConfig, 'enabled'>[] = [
  {
    id: 'trend_engine',
    name: 'GreyAlpha Trend Engine',
    shortLabel: 'Trend Engine',
    description: 'EMA 50 / 100 / 200 stack alignment, slope velocity, and trend bias classification.',
    color: '#3b82f6',
  },
  {
    id: 'market_structure',
    name: 'GreyAlpha Market Structure',
    shortLabel: 'Market Structure',
    description: 'Fractal Swing Highs / Swing Lows and HH/HL vs LH/LL structural regime mapping.',
    color: '#60a5fa',
  },
  {
    id: 'bos_choch',
    name: 'BOS and CHoCH',
    shortLabel: 'BOS / CHoCH',
    description: 'Confirmed Break of Structure continuation levels and Change of Character reversal pivots.',
    color: '#10b981',
  },
  {
    id: 'liquidity_sweeps',
    name: 'Liquidity Sweeps',
    shortLabel: 'Liquidity Sweeps',
    description: 'Buy-side (BSL) and Sell-side (SSL) stop-run raids with reclaim detection.',
    color: '#f59e0b',
  },
  {
    id: 'premium_discount',
    name: 'Premium and Discount Zones',
    shortLabel: 'Premium / Discount',
    description: 'Active dealing-range Premium (upper 50%) and Discount (lower 50%) boundary levels.',
    color: '#8b5cf6',
  },
  {
    id: 'equilibrium',
    name: 'Equilibrium',
    shortLabel: 'Equilibrium (0 / 0.236 / 0.5)',
    description: 'Retail-scale 0.5 Equilibrium midpoint with structure-aware 0 Reversal Start and 0.236 Momentum Entry zone (no 1.0 endpoint).',
    color: '#10b981',
  },
  {
    id: 'reversal_probability',
    name: 'Reversal Probability',
    shortLabel: 'Reversal Prob',
    description: 'Markov regime + Hurst exponent + statistical fakeout/trap probability telemetry.',
    color: '#ec4899',
  },
  {
    id: 'volume_profile',
    name: 'Volume Profile (Auto-Anchored)',
    shortLabel: 'Volume Profile',
    description: 'Auto-anchored horizontal volume histogram with POC, VAH, and VAL over the active dealing range when genuine volume telemetry exists.',
    color: '#06b6d4',
  },
  {
    id: 'auto_fib',
    name: 'Auto Fib Retracement',
    shortLabel: 'Auto Fib',
    description: 'Automatically anchored Fibonacci retracement (0 – 1.0) between dominant recent confirmed swing high and swing low with Golden Pocket shading.',
    color: '#eab308',
  },
  {
    id: 'sniper_signals',
    name: 'Sniper Signals',
    shortLabel: 'Sniper Signals',
    description: 'Detected Fair Value Gap (FVG) & unmitigated Order Block institutional zones.',
    color: '#22c55e',
  },
  {
    id: 'quant_signals',
    name: 'Quant Signals',
    shortLabel: 'Quant Signals',
    description: 'Kalman price estimate curve + Z-Score dispersion + Markov directional state.',
    color: '#38bdf8',
  },
  {
    id: 'rca_annotations',
    name: 'RCA Annotations',
    shortLabel: 'RCA Annotations',
    description: 'RCA OTE (0.62 / 0.705 / 0.79) levels, First Trouble Area (FTA), and confluence confidence.',
    color: '#a855f7',
  },
];

export interface CustomPriceLineSpec {
  id: string;
  indicatorId: GreyAlphaCustomIndicatorId;
  price: number;
  title: string;
  color: string;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  lineWidth: number;
}

export interface CustomOverlayZoneSpec {
  id: string;
  indicatorId: GreyAlphaCustomIndicatorId;
  fromTime: number;
  toTime: number;
  topPrice: number;
  bottomPrice: number;
  fillColor: string;
  fillOpacity: number;
  borderColor?: string;
  label?: string;
}

export interface CustomVolumeProfileSpec {
  id: string;
  indicatorId: GreyAlphaCustomIndicatorId;
  fromTime: number;
  toTime: number;
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
  maxBinVolume: number;
  isVolumeReal: boolean;
  label?: string;
  bins: VolumeProfileBin[];
}

export interface ComputedCustomOverlayBundle {
  priceLines: CustomPriceLineSpec[];
  zones: CustomOverlayZoneSpec[];
  volumeProfiles: CustomVolumeProfileSpec[];
  markers: SeriesMarker<Time>[];
  telemetry: GreyAlphaIndicatorTelemetry[];
}

/**
 * Evaluates only enabled GreyAlpha Custom Indicators strictly from actual OHLC market data.
 * Never fabricates volume profiles, structural signals, or unavailable quant outputs.
 */
export function computeGreyAlphaCustomOverlays(
  candles: ChartCandle[],
  enabledMap: Record<GreyAlphaCustomIndicatorId, boolean>,
  precision: number
): ComputedCustomOverlayBundle {
  const priceLines: CustomPriceLineSpec[] = [];
  const zones: CustomOverlayZoneSpec[] = [];
  const volumeProfiles: CustomVolumeProfileSpec[] = [];
  const markers: SeriesMarker<Time>[] = [];
  const telemetry: GreyAlphaIndicatorTelemetry[] = [];

  const anyEnabled = Object.values(enabledMap).some(Boolean);
  if (!anyEnabled || !candles || candles.length < 15) {
    for (const def of GREYALPHA_CUSTOM_INDICATOR_REGISTRY) {
      if (enabledMap[def.id]) {
        telemetry.push({
          id: def.id,
          name: def.name,
          available: false,
          statusLabel: 'Insufficient bars (< 15 candles)',
          details: ['Load more historical bars to evaluate quantitative overlays.'],
          metrics: {},
        });
      }
    }
    return { priceLines, zones, volumeProfiles, markers, telemetry };
  }

  const foundation = computeFullTechnicalFoundation(candles);
  const rca = candles.length >= 50 ? analyzeRCA(candles) : null;
  const fvg = detectFVG(candles);
  const ob = detectOrderBlock(candles, foundation.ema200.trendBias, candles[candles.length - 1].close);

  const fmt = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(precision) : 'N/A');

  // 1. GreyAlpha Trend Engine
  if (enabledMap.trend_engine) {
    const e = foundation.ema200;
    if (e.ema200 !== null) {
      priceLines.push({
        id: 'ga_trend_ema200',
        indicatorId: 'trend_engine',
        price: e.ema200,
        title: `GA EMA200 (${e.trendBias})`,
        color: '#3b82f6',
        lineStyle: 'dotted',
        lineWidth: 1,
      });
    }
    telemetry.push({
      id: 'trend_engine',
      name: 'GreyAlpha Trend Engine',
      available: true,
      statusLabel: `${e.trendBias} (${e.emaStackBias.replace('_', ' ')})`,
      details: [
        `Price is ${e.priceRelation} EMA200 (${fmt(e.ema200)}) by ${e.distancePct}%`,
        `EMA200 slope: ${e.slopeDirection} (${e.slopePct}%) | Bars evaluated: ${e.barsEvaluated}`,
      ],
      metrics: {
        trendBias: e.trendBias,
        stack: e.emaStackBias,
        ema200: e.ema200,
        ema50: e.ema50,
        distancePct: e.distancePct,
      },
    });
  }

  // 2. GreyAlpha Market Structure
  if (enabledMap.market_structure) {
    const ms = foundation.structure;
    const recentHighs = ms.swingHighs.slice(-4);
    const recentLows = ms.swingLows.slice(-4);
    recentHighs.forEach((sh, i) => {
      const c = candles[sh.index];
      if (!c) return;
      markers.push({
        time: c.time as Time,
        position: 'aboveBar',
        color: '#60a5fa',
        shape: 'arrowDown',
        text: i === recentHighs.length - 1 ? `SH ${fmt(sh.price)}` : 'SH',
      });
    });
    recentLows.forEach((sl, i) => {
      const c = candles[sl.index];
      if (!c) return;
      markers.push({
        time: c.time as Time,
        position: 'belowBar',
        color: '#38bdf8',
        shape: 'arrowUp',
        text: i === recentLows.length - 1 ? `SL ${fmt(sl.price)}` : 'SL',
      });
    });

    telemetry.push({
      id: 'market_structure',
      name: 'GreyAlpha Market Structure',
      available: true,
      statusLabel: ms.swingRegime,
      details: [
        `Last Swing High: ${fmt(ms.lastSwingHigh)} | Last Swing Low: ${fmt(ms.lastSwingLow)}`,
        `Detected ${ms.swingHighs.length} swing highs and ${ms.swingLows.length} swing lows`,
      ],
      metrics: {
        swingRegime: ms.swingRegime,
        lastSwingHigh: ms.lastSwingHigh,
        lastSwingLow: ms.lastSwingLow,
      },
    });
  }

  // 3. BOS and CHoCH
  if (enabledMap.bos_choch) {
    const { bos, choch } = foundation.structure;
    if (bos.detected && bos.level !== null) {
      priceLines.push({
        id: 'ga_bos',
        indicatorId: 'bos_choch',
        price: bos.level,
        title: `BOS (${bos.direction})`,
        color: bos.direction === 'BULLISH' ? '#10b981' : '#ef4444',
        lineStyle: 'dashed',
        lineWidth: 1,
      });
      if (bos.barIndex >= 0 && candles[bos.barIndex]) {
        markers.push({
          time: candles[bos.barIndex].time as Time,
          position: bos.direction === 'BULLISH' ? 'aboveBar' : 'belowBar',
          color: bos.direction === 'BULLISH' ? '#10b981' : '#ef4444',
          shape: 'circle',
          text: `${bos.direction === 'BULLISH' ? 'Bull' : 'Bear'} BOS`,
        });
      }
    }
    if (choch.detected && choch.level !== null) {
      priceLines.push({
        id: 'ga_choch',
        indicatorId: 'bos_choch',
        price: choch.level,
        title: `CHoCH (${choch.direction})`,
        color: '#f59e0b',
        lineStyle: 'dashed',
        lineWidth: 2,
      });
      if (choch.barIndex >= 0 && candles[choch.barIndex]) {
        markers.push({
          time: candles[choch.barIndex].time as Time,
          position: choch.direction === 'BULLISH' ? 'aboveBar' : 'belowBar',
          color: '#f59e0b',
          shape: 'square',
          text: `${choch.direction === 'BULLISH' ? 'Bull' : 'Bear'} CHoCH`,
        });
      }
    }
    telemetry.push({
      id: 'bos_choch',
      name: 'BOS and CHoCH',
      available: true,
      statusLabel: choch.detected ? choch.label : bos.detected ? bos.label : 'No recent BOS/CHoCH (35 bars)',
      details: [
        `BOS: ${bos.detected ? `${bos.direction} @ ${fmt(bos.level)}` : 'None active'}`,
        `CHoCH: ${choch.detected ? `${choch.direction} @ ${fmt(choch.level)}` : 'None active'}`,
      ],
      metrics: {
        bosDetected: bos.detected,
        bosDirection: bos.direction,
        bosLevel: bos.level,
        chochDetected: choch.detected,
        chochDirection: choch.direction,
        chochLevel: choch.level,
      },
    });
  }

  // 4. Liquidity Sweeps (color-coded by sweep side: Buy-side BSL vs Sell-side SSL)
  if (enabledMap.liquidity_sweeps) {
    const sweep = foundation.structure.liquiditySweep;
    const sweepColor =
      sweep.type === 'BSL_SWEEP'
        ? '#ef4444' // Buy-side sweep above highs (bearish raid)
        : '#10b981'; // Sell-side sweep below lows (bullish raid)
    if (sweep.detected && sweep.sweptLevel !== null) {
      priceLines.push({
        id: 'ga_sweep',
        indicatorId: 'liquidity_sweeps',
        price: sweep.sweptLevel,
        title: sweep.type === 'BSL_SWEEP' ? 'BSL Sweep' : 'SSL Sweep',
        color: sweepColor,
        lineStyle: 'dotted',
        lineWidth: 2,
      });
      if (sweep.barIndex >= 0 && candles[sweep.barIndex]) {
        markers.push({
          time: candles[sweep.barIndex].time as Time,
          position: sweep.type === 'BSL_SWEEP' ? 'aboveBar' : 'belowBar',
          color: sweepColor,
          shape: 'circle',
          text: sweep.type === 'BSL_SWEEP' ? 'BSL Sweep' : 'SSL Sweep',
        });
      }
    }
    telemetry.push({
      id: 'liquidity_sweeps',
      name: 'Liquidity Sweeps',
      available: true,
      statusLabel: sweep.detected ? sweep.label : 'No recent sweep (15 bars)',
      details: [sweep.detected ? `Swept & reclaimed @ ${fmt(sweep.sweptLevel)}` : 'Monitoring equal/swing BSL & SSL levels'],
      metrics: {
        detected: sweep.detected,
        type: sweep.type,
        sweptLevel: sweep.sweptLevel,
      },
    });
  }

  // Dealing range from last 40 bars (retail-scale window around live price action)
  const lookback = candles.slice(-Math.min(40, candles.length));
  let rangeHigh = -Infinity;
  let rangeLow = Infinity;
  let highIdx = 0;
  let lowIdx = 0;
  lookback.forEach((c, idx) => {
    if (c.high >= rangeHigh) {
      rangeHigh = c.high;
      highIdx = idx;
    }
    if (c.low <= rangeLow) {
      rangeLow = c.low;
      lowIdx = idx;
    }
  });
  const eqMid = (rangeHigh + rangeLow) / 2;
  const lastClose = candles[candles.length - 1].close;
  const rangeSpan = Math.max(0, rangeHigh - rangeLow);
  const rangePct = rangeSpan > 0 ? ((lastClose - rangeLow) / rangeSpan) * 100 : 50;
  const zoneLabel = rangePct > 55 ? 'PREMIUM' : rangePct < 45 ? 'DISCOUNT' : 'EQUILIBRIUM';

  // Structure direction for 0 Start / 0.236 Momentum / 0.5 Equilibrium:
  // Low -> High places 0 at Top (rangeHigh); High -> Low places 0 at Bottom (rangeLow).
  const { bos: eqBos, choch: eqChoch, swingRegime: eqRegime } = foundation.structure;
  let structureDirection: 'LOW_TO_HIGH' | 'HIGH_TO_LOW';
  let structureTrigger = '';
  if (eqChoch.detected && (!eqBos.detected || eqChoch.barIndex >= eqBos.barIndex)) {
    structureDirection = eqChoch.direction === 'BEARISH' ? 'HIGH_TO_LOW' : 'LOW_TO_HIGH';
    structureTrigger = `${eqChoch.direction === 'BULLISH' ? 'Bullish' : 'Bearish'} CHoCH`;
  } else if (eqBos.detected) {
    structureDirection = eqBos.direction === 'BEARISH' ? 'HIGH_TO_LOW' : 'LOW_TO_HIGH';
    structureTrigger = `${eqBos.direction === 'BULLISH' ? 'Bullish' : 'Bearish'} BOS`;
  } else if (eqRegime === 'HH/HL UPTREND') {
    structureDirection = 'LOW_TO_HIGH';
    structureTrigger = 'HH/HL Uptrend';
  } else if (eqRegime === 'LH/LL DOWNTREND') {
    structureDirection = 'HIGH_TO_LOW';
    structureTrigger = 'LH/LL Downtrend';
  } else {
    structureDirection = lowIdx <= highIdx ? 'LOW_TO_HIGH' : 'HIGH_TO_LOW';
    structureTrigger = lowIdx <= highIdx ? 'Range Impulse Up' : 'Range Impulse Down';
  }

  const zeroPrice = structureDirection === 'LOW_TO_HIGH' ? rangeHigh : rangeLow;
  const momentumPrice =
    structureDirection === 'LOW_TO_HIGH'
      ? rangeHigh - 0.236 * rangeSpan
      : rangeLow + 0.236 * rangeSpan;
  const momentumGoActive =
    structureDirection === 'LOW_TO_HIGH' ? lastClose <= momentumPrice : lastClose >= momentumPrice;

  // 5. Premium and Discount Zones
  if (enabledMap.premium_discount) {
    priceLines.push({
      id: 'ga_pd_high',
      indicatorId: 'premium_discount',
      price: rangeHigh,
      title: 'Range High (100% Premium)',
      color: '#ef4444',
      lineStyle: 'dashed',
      lineWidth: 1,
    });
    priceLines.push({
      id: 'ga_pd_low',
      indicatorId: 'premium_discount',
      price: rangeLow,
      title: 'Range Low (0% Discount)',
      color: '#10b981',
      lineStyle: 'dashed',
      lineWidth: 1,
    });
    telemetry.push({
      id: 'premium_discount',
      name: 'Premium and Discount Zones',
      available: true,
      statusLabel: `${zoneLabel} (${rangePct.toFixed(1)}% depth)`,
      details: [
        `40-bar Dealing Range: ${fmt(rangeLow)} – ${fmt(rangeHigh)}`,
        `Current spot (${fmt(lastClose)}) sits in ${zoneLabel} zone`,
      ],
      metrics: {
        rangeHigh: Number(fmt(rangeHigh)),
        rangeLow: Number(fmt(rangeLow)),
        rangeDepthPct: Number(rangePct.toFixed(1)),
        zone: zoneLabel,
      },
    });
  }

  // 6. Equilibrium (0 Reversal Start, 0.236 Momentum Entry, 0.5 Equilibrium Midpoint)
  if (enabledMap.equilibrium) {
    const dirShort = structureDirection === 'LOW_TO_HIGH' ? 'Low→High • 0 Top' : 'High→Low • 0 Bot';
    priceLines.push({
      id: 'ga_equilibrium_zero',
      indicatorId: 'equilibrium',
      price: zeroPrice,
      title: `0 Start (${structureDirection === 'LOW_TO_HIGH' ? 'Top' : 'Bottom'}) (${fmt(zeroPrice)})`,
      color: '#ef4444',
      lineStyle: 'dashed',
      lineWidth: 1,
    });
    priceLines.push({
      id: 'ga_equilibrium_momentum',
      indicatorId: 'equilibrium',
      price: momentumPrice,
      title: `0.236 Momentum Entry (${fmt(momentumPrice)})`,
      color: '#0ea5e9',
      lineStyle: 'dashed',
      lineWidth: 2,
    });
    priceLines.push({
      id: 'ga_equilibrium',
      indicatorId: 'equilibrium',
      price: eqMid,
      title: `0.5 Equilibrium (${fmt(eqMid)})`,
      color: '#10b981',
      lineStyle: 'solid',
      lineWidth: 2,
    });

    if (rangeSpan > 0 && lookback.length >= 2) {
      zones.push({
        id: 'ga_equilibrium_entry_zone',
        indicatorId: 'equilibrium',
        fromTime: lookback[0].time,
        toTime: lookback[lookback.length - 1].time,
        topPrice: Math.max(zeroPrice, momentumPrice),
        bottomPrice: Math.min(zeroPrice, momentumPrice),
        fillColor: '#0ea5e9',
        fillOpacity: 0.1,
        borderColor: '#0ea5e9',
        label: `0–0.236 Entry Zone (${dirShort})`,
      });
    }

    const dist = lastClose - eqMid;
    telemetry.push({
      id: 'equilibrium',
      name: 'Equilibrium',
      available: true,
      statusLabel: `${dirShort} | 0: ${fmt(zeroPrice)} | 0.236: ${fmt(momentumPrice)} | 0.5 Eq: ${fmt(eqMid)}`,
      details: [
        `Active Structure (${structureTrigger}): 40-bar retail range ${fmt(rangeLow)} – ${fmt(rangeHigh)}`,
        `0 Start Pivot @ ${fmt(zeroPrice)} → 0.236 Entry @ ${fmt(momentumPrice)} (${momentumGoActive ? 'GO SIGNAL ACTIVE' : 'Awaiting 0.236 momentum break'})`,
        `0.5 Equilibrium @ ${fmt(eqMid)} (Spot ${dist >= 0 ? '+' : ''}${dist.toFixed(precision)} ${dist >= 0 ? 'above' : 'below'} midpoint)`,
      ],
      metrics: {
        structureDirection,
        structureTrigger,
        zeroStart: Number(fmt(zeroPrice)),
        momentum0236: Number(fmt(momentumPrice)),
        momentumGoActive,
        equilibrium: Number(fmt(eqMid)),
        distanceFromSpot: Number(dist.toFixed(precision)),
      },
    });
  }

  // 7. Reversal Probability
  if (enabledMap.reversal_probability) {
    if (!rca || !rca.quantMath) {
      telemetry.push({
        id: 'reversal_probability',
        name: 'Reversal Probability',
        available: false,
        statusLabel: 'Requires >= 50 candles',
        details: ['Insufficient bar history for Markov + Hurst dispersion modeling.'],
        metrics: {},
      });
    } else {
      const q = rca.quantMath;
      const trapPct = Math.round(q.fakeoutProbability * 100);
      telemetry.push({
        id: 'reversal_probability',
        name: 'Reversal Probability',
        available: true,
        statusLabel: `${trapPct}% Trap / Mean-Rev (${q.regimeProbability})`,
        details: [
          `Fakeout/Reversal prob: ${trapPct}% | Hurst approx: ${q.hurstExponentApproximation.toFixed(2)}`,
          `Z-Score dispersion: ${q.zScoreDispersion.toFixed(2)} | Markov: ${rca.markovRegime?.signal || 'NEUTRAL'}`,
        ],
        metrics: {
          trapProbabilityPct: trapPct,
          regime: q.regimeProbability,
          hurst: Number(q.hurstExponentApproximation.toFixed(2)),
          zScore: Number(q.zScoreDispersion.toFixed(2)),
        },
      });
    }
  }

  // 8. Auto-Anchored Volume Profile (Strictly gated on genuine volume!)
  if (enabledMap.volume_profile) {
    if (!foundation.volumeAvailable) {
      telemetry.push({
        id: 'volume_profile',
        name: 'Volume Profile (Auto-Anchored)',
        available: false,
        statusLabel: 'Unavailable on feed',
        details: [foundation.volume.reason],
        metrics: { volumeAvailable: false },
      });
    } else {
      const vpWindow = candles.slice(-Math.min(120, candles.length));
      const tickStep = Math.max(1e-5, rangeSpan / 120);
      const vp = calculateVolumeProfile(
        vpWindow.map((c) => ({
          epoch: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
        tickStep
      );
      const rangeProfile = computeRangeVolumeProfile(vpWindow, 30);
      const poc = rangeProfile ? rangeProfile.poc : vp.poc;
      const vah = rangeProfile ? rangeProfile.vah : vp.vah;
      const val = rangeProfile ? rangeProfile.val : vp.val;

      if (rangeProfile) {
        volumeProfiles.push({
          id: 'ga_vp_auto',
          indicatorId: 'volume_profile',
          fromTime: rangeProfile.fromTime,
          toTime: rangeProfile.toTime,
          poc: rangeProfile.poc,
          vah: rangeProfile.vah,
          val: rangeProfile.val,
          totalVolume: rangeProfile.totalVolume,
          maxBinVolume: rangeProfile.maxBinVolume,
          isVolumeReal: rangeProfile.isVolumeReal,
          label: `Auto VP (${vpWindow.length}b)`,
          bins: rangeProfile.bins,
        });
      }

      priceLines.push({
        id: 'ga_vp_poc',
        indicatorId: 'volume_profile',
        price: poc,
        title: `VP POC (${fmt(poc)})`,
        color: '#06b6d4',
        lineStyle: 'solid',
        lineWidth: 2,
      });
      priceLines.push({
        id: 'ga_vp_vah',
        indicatorId: 'volume_profile',
        price: vah,
        title: 'VP VAH',
        color: '#22d3ee',
        lineStyle: 'dotted',
        lineWidth: 1,
      });
      priceLines.push({
        id: 'ga_vp_val',
        indicatorId: 'volume_profile',
        price: val,
        title: 'VP VAL',
        color: '#22d3ee',
        lineStyle: 'dotted',
        lineWidth: 1,
      });
      telemetry.push({
        id: 'volume_profile',
        name: 'Volume Profile (Auto-Anchored)',
        available: true,
        statusLabel: `POC @ ${fmt(poc)}`,
        details: [
          `Anchored Range: last ${vpWindow.length} bars`,
          `Value Area: ${fmt(val)} – ${fmt(vah)} (${foundation.volume.source})`,
        ],
        metrics: { poc, vah, val, volumeAvailable: true },
      });
    }
  }

  // 8b. Auto-Anchored Fibonacci Retracement (dominant recent swing high <-> swing low)
  if (enabledMap.auto_fib) {
    const fibWindowStart = Math.max(0, candles.length - 120);
    const recentSwHighs = foundation.structure.swingHighs.filter((s) => s.index >= fibWindowStart);
    const recentSwLows = foundation.structure.swingLows.filter((s) => s.index >= fibWindowStart);

    let anchorHigh: { price: number; time: number; index: number };
    let anchorLow: { price: number; time: number; index: number };

    if (recentSwHighs.length > 0 && recentSwLows.length > 0) {
      anchorHigh = recentSwHighs.reduce((best, cur) => (cur.price >= best.price ? cur : best), recentSwHighs[0]);
      anchorLow = recentSwLows.reduce((best, cur) => (cur.price <= best.price ? cur : best), recentSwLows[0]);
    } else {
      const slice = candles.slice(fibWindowStart);
      let hi = slice[0].high;
      let hiIdx = 0;
      let lo = slice[0].low;
      let loIdx = 0;
      for (let i = 1; i < slice.length; i++) {
        if (slice[i].high >= hi) {
          hi = slice[i].high;
          hiIdx = i;
        }
        if (slice[i].low <= lo) {
          lo = slice[i].low;
          loIdx = i;
        }
      }
      anchorHigh = { price: hi, time: slice[hiIdx].time, index: fibWindowStart + hiIdx };
      anchorLow = { price: lo, time: slice[loIdx].time, index: fibWindowStart + loIdx };
    }

    const span = anchorHigh.price - anchorLow.price;
    if (span <= 0) {
      telemetry.push({
        id: 'auto_fib',
        name: 'Auto Fib Retracement',
        available: false,
        statusLabel: 'Flat price range',
        details: ['Unable to anchor Fibonacci levels on zero price range.'],
        metrics: {},
      });
    } else {
      // Bullish swing (low occurred before high): retracements measure down from 0 (high) to 1 (low).
      // Bearish swing (high occurred before low): retracements measure up from 0 (low) to 1 (high).
      const isUpImpulse = anchorLow.index <= anchorHigh.index;
      const fibDirection = isUpImpulse ? 'UP' : 'DOWN';
      const anchorStartTime = Math.min(anchorLow.time, anchorHigh.time);
      const lastBarTime = candles[candles.length - 1].time;
      const levelAt = (ratio: number) =>
        isUpImpulse ? anchorHigh.price - span * ratio : anchorLow.price + span * ratio;

      const fibSpecs: Array<{ ratio: number; color: string; lineStyle: 'solid' | 'dashed' | 'dotted'; lineWidth: number }> = [
        { ratio: 0, color: '#94a3b8', lineStyle: 'dotted', lineWidth: 1 },
        { ratio: 0.236, color: '#64748b', lineStyle: 'dotted', lineWidth: 1 },
        { ratio: 0.382, color: '#38bdf8', lineStyle: 'dashed', lineWidth: 1 },
        { ratio: 0.5, color: '#eab308', lineStyle: 'dashed', lineWidth: 1 },
        { ratio: 0.618, color: '#10b981', lineStyle: 'solid', lineWidth: 2 },
        { ratio: 0.786, color: '#818cf8', lineStyle: 'dashed', lineWidth: 1 },
        { ratio: 1, color: '#94a3b8', lineStyle: 'dotted', lineWidth: 1 },
      ];

      for (const spec of fibSpecs) {
        const lvlPrice = levelAt(spec.ratio);
        priceLines.push({
          id: `ga_autofib_${Math.round(spec.ratio * 1000)}`,
          indicatorId: 'auto_fib',
          price: lvlPrice,
          title: `Fib ${spec.ratio.toFixed(spec.ratio === 0 || spec.ratio === 1 ? 1 : 3)}`,
          color: spec.color,
          lineStyle: spec.lineStyle,
          lineWidth: spec.lineWidth,
        });
      }

      const gp618 = levelAt(0.618);
      const gp786 = levelAt(0.786);
      zones.push({
        id: 'ga_autofib_golden_pocket',
        indicatorId: 'auto_fib',
        fromTime: anchorStartTime,
        toTime: lastBarTime,
        topPrice: Math.max(gp618, gp786),
        bottomPrice: Math.min(gp618, gp786),
        fillColor: '#eab308',
        fillOpacity: 0.12,
        borderColor: '#eab308',
        label: 'Golden Pocket (0.618–0.786)',
      });

      markers.push({
        time: anchorHigh.time as Time,
        position: 'aboveBar',
        color: '#ef4444',
        shape: 'circle',
        text: isUpImpulse ? 'Fib 0' : 'Fib 1',
      });
      markers.push({
        time: anchorLow.time as Time,
        position: 'belowBar',
        color: '#10b981',
        shape: 'circle',
        text: isUpImpulse ? 'Fib 1' : 'Fib 0',
      });

      telemetry.push({
        id: 'auto_fib',
        name: 'Auto Fib Retracement',
        available: true,
        statusLabel: `${isUpImpulse ? 'Bullish' : 'Bearish'} Swing | GP ${fmt(gp618)}`,
        details: [
          `Anchor High: ${fmt(anchorHigh.price)} • Anchor Low: ${fmt(anchorLow.price)}`,
          `Golden Pocket: ${fmt(Math.min(gp618, gp786))} – ${fmt(Math.max(gp618, gp786))}`,
        ],
        metrics: {
          direction: fibDirection,
          swingHigh: anchorHigh.price,
          swingLow: anchorLow.price,
          goldenPocket618: gp618,
          goldenPocket786: gp786,
          fib50: levelAt(0.5),
        },
      });
    }
  }

  // 9. Sniper Signals (FVG & Order Block)
  if (enabledMap.sniper_signals) {
    if (fvg) {
      priceLines.push({
        id: 'ga_sniper_fvg_up',
        indicatorId: 'sniper_signals',
        price: fvg.upper,
        title: `${fvg.type} FVG Upper`,
        color: '#22c55e',
        lineStyle: 'dashed',
        lineWidth: 1,
      });
      priceLines.push({
        id: 'ga_sniper_fvg_low',
        indicatorId: 'sniper_signals',
        price: fvg.lower,
        title: `${fvg.type} FVG Lower`,
        color: '#22c55e',
        lineStyle: 'dashed',
        lineWidth: 1,
      });
    }
    if (ob) {
      priceLines.push({
        id: 'ga_sniper_ob_up',
        indicatorId: 'sniper_signals',
        price: ob.upper,
        title: `${ob.type} Upper`,
        color: '#34d399',
        lineStyle: 'dotted',
        lineWidth: 1,
      });
      priceLines.push({
        id: 'ga_sniper_ob_low',
        indicatorId: 'sniper_signals',
        price: ob.lower,
        title: `${ob.type} Lower`,
        color: '#34d399',
        lineStyle: 'dotted',
        lineWidth: 1,
      });
    }
    telemetry.push({
      id: 'sniper_signals',
      name: 'Sniper Signals',
      available: Boolean(fvg || ob),
      statusLabel: fvg ? `${fvg.type} FVG Active` : ob ? `${ob.type} Detected` : 'No active FVG / OB displacement',
      details: [
        fvg ? `FVG Zone: ${fmt(fvg.lower)} – ${fmt(fvg.upper)}` : 'No 3-candle imbalance on latest bars',
        ob ? `Order Block: ${fmt(ob.lower)} – ${fmt(ob.upper)}` : 'No unmitigated OB in last 10 candles',
      ],
      metrics: {
        hasFvg: Boolean(fvg),
        hasOb: Boolean(ob),
        primaryPrice: fvg
          ? (fvg.lower + fvg.upper) / 2
          : ob
            ? (ob.lower + ob.upper) / 2
            : null,
      },
    });
  }

  // 10. Quant Signals
  if (enabledMap.quant_signals) {
    if (!rca || !rca.quantMath) {
      telemetry.push({
        id: 'quant_signals',
        name: 'Quant Signals',
        available: false,
        statusLabel: 'Requires >= 50 candles',
        details: ['Load at least 50 bars for Kalman & GMM quantitative metrics.'],
        metrics: {},
      });
    } else {
      const q = rca.quantMath;
      if (q.kalmanEstimate) {
        priceLines.push({
          id: 'ga_quant_kalman',
          indicatorId: 'quant_signals',
          price: q.kalmanEstimate,
          title: `Kalman Fair (${fmt(q.kalmanEstimate)})`,
          color: '#38bdf8',
          lineStyle: 'dotted',
          lineWidth: 1,
        });
      }
      telemetry.push({
        id: 'quant_signals',
        name: 'Quant Signals',
        available: true,
        statusLabel: `Markov ${rca.markovRegime?.signal || 'NEUTRAL'} | Kalman ${fmt(q.kalmanEstimate)}`,
        details: [
          `Confluence Score: ${rca.confluenceConfidence}/100 | Noise Ratio: ${q.statisticalNoiseRatio.toFixed(2)}`,
          `RSI(14): ${rca.rsi.toFixed(1)} | ATR(14): ${rca.atr14.toFixed(precision)}`,
        ],
        metrics: {
          kalmanEstimate: q.kalmanEstimate ?? null,
          confluenceScore: rca.confluenceConfidence,
          markovSignal: rca.markovRegime?.signal || 'NEUTRAL',
        },
      });
    }
  }

  // 11. RCA Annotations
  if (enabledMap.rca_annotations) {
    if (!rca) {
      telemetry.push({
        id: 'rca_annotations',
        name: 'RCA Annotations',
        available: false,
        statusLabel: 'Requires >= 50 candles',
        details: ['Insufficient bar count for RCA OTE & FTA annotations.'],
        metrics: {},
      });
    } else {
      priceLines.push({
        id: 'ga_rca_ote_sweet',
        indicatorId: 'rca_annotations',
        price: rca.fibonacciOTE.oteSweetSpot,
        title: `RCA OTE 0.705 (${fmt(rca.fibonacciOTE.oteSweetSpot)})`,
        color: '#a855f7',
        lineStyle: 'dashed',
        lineWidth: 1,
      });
      priceLines.push({
        id: 'ga_rca_fta',
        indicatorId: 'rca_annotations',
        price: rca.firstTroubleArea.primaryTarget,
        title: `RCA FTA (${rca.firstTroubleArea.targetType})`,
        color: '#c084fc',
        lineStyle: 'dotted',
        lineWidth: 1,
      });
      telemetry.push({
        id: 'rca_annotations',
        name: 'RCA Annotations',
        available: true,
        statusLabel: `Confidence ${rca.confluenceConfidence}% | ${rca.starvationPrevention.suggestedEntryStyle}`,
        details: [
          `OTE Sweet Spot (0.705): ${fmt(rca.fibonacciOTE.oteSweetSpot)} | FTA: ${fmt(rca.firstTroubleArea.primaryTarget)}`,
          rca.starvationPrevention.reason,
        ],
        metrics: {
          oteSweetSpot: Number(fmt(rca.fibonacciOTE.oteSweetSpot)),
          fta: Number(fmt(rca.firstTroubleArea.primaryTarget)),
          confidence: rca.confluenceConfidence,
        },
      });
    }
  }

  // Lightweight Charts requires markers sorted strictly ascending by time
  markers.sort((a, b) => Number(a.time) - Number(b.time));

  return { priceLines, zones, volumeProfiles, markers, telemetry };
}
