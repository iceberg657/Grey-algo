export type ChartTimeframeId =
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '1H'
  | '2H'
  | '4H'
  | '1D'
  | '1W';

export interface ChartTimeframeSpec {
  id: ChartTimeframeId;
  label: string;
  granularitySec: number;
  ctraderPeriod: string;
  biquoteInterval: string | null;
  defaultCandleCount: number;
}

export const CHART_TIMEFRAMES: ChartTimeframeSpec[] = [
  { id: '1m', label: '1m', granularitySec: 60, ctraderPeriod: '1m', biquoteInterval: '1m', defaultCandleCount: 2500 },
  { id: '3m', label: '3m', granularitySec: 180, ctraderPeriod: '3m', biquoteInterval: null, defaultCandleCount: 2200 },
  { id: '5m', label: '5m', granularitySec: 300, ctraderPeriod: '5m', biquoteInterval: '5m', defaultCandleCount: 2000 },
  { id: '15m', label: '15m', granularitySec: 900, ctraderPeriod: '15m', biquoteInterval: '15m', defaultCandleCount: 1500 },
  { id: '30m', label: '30m', granularitySec: 1800, ctraderPeriod: '30m', biquoteInterval: '30m', defaultCandleCount: 1500 },
  { id: '1H', label: '1H', granularitySec: 3600, ctraderPeriod: '1H', biquoteInterval: '1h', defaultCandleCount: 1500 },
  { id: '2H', label: '2H', granularitySec: 7200, ctraderPeriod: '2H', biquoteInterval: null, defaultCandleCount: 1200 },
  { id: '4H', label: '4H', granularitySec: 14400, ctraderPeriod: '4H', biquoteInterval: '4h', defaultCandleCount: 1100 },
  { id: '1D', label: '1D', granularitySec: 86400, ctraderPeriod: '1D', biquoteInterval: '1d', defaultCandleCount: 600 },
  { id: '1W', label: '1W', granularitySec: 604800, ctraderPeriod: '1W', biquoteInterval: null, defaultCandleCount: 260 },
];

export type ChartMarketProvider = 'oanda' | 'biquote';

export type ChartDataSourceType = 'oanda' | 'biquote' | 'binance' | 'unavailable';

export type MultiChartLayout = '1' | '2h' | '2v' | '3' | '4';

export interface ChartPaneConfig {
  id: string;
  provider: ChartMarketProvider;
  symbol: string;
  timeframe: ChartTimeframeId;
}

export function getMultiChartPaneCount(layout: MultiChartLayout): number {
  if (layout === '4') return 4;
  if (layout === '3') return 3;
  if (layout === '2h' || layout === '2v') return 2;
  return 1;
}

export type ChartSymbolCategory =
  | 'Forex - Major'
  | 'Forex - Minor & Cross'
  | 'Metals'
  | 'Indices'
  | 'Commodities'
  | 'Cryptocurrency';

export const CHART_SYMBOL_CATEGORIES: ChartSymbolCategory[] = [
  'Forex - Major',
  'Forex - Minor & Cross',
  'Metals',
  'Indices',
  'Commodities',
  'Cryptocurrency',
];

export interface ChartInstrumentSpec {
  symbol: string;
  displayName: string;
  description: string;
  category: ChartSymbolCategory;
  symbolId?: number;
  digits: number;
  pipPosition: number;
  lotSize: number;
  minVolume: number;
  stepVolume: number;
  baseAsset: string;
  quoteAsset: string;
  bid?: number;
  ask?: number;
  spread?: number;
  available: boolean;
  unavailableReason?: string;
}

export interface ChartCandle {
  time: number; // UTC unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface ChartHistoricalTick {
  timestamp: number; // UTC unix ms
  price: number;
  side: 'BID' | 'ASK';
}

export type ChartFeedStatus =
  | 'LOADING'
  | 'LIVE'
  | 'CONNECTED_REST'
  | 'RECONNECTING'
  | 'STALE'
  | 'AUTH_REQUIRED'
  | 'UNAVAILABLE'
  | 'REPLAY';

export type TechnicalIndicatorKind =
  | 'EMA_9'
  | 'EMA_20'
  | 'EMA_50'
  | 'EMA_200'
  | 'SMA'
  | 'RSI'
  | 'MACD'
  | 'ATR'
  | 'BOLLINGER'
  | 'SUPPORT_RESISTANCE'
  | 'VOLUME';

export interface TechnicalIndicatorConfig {
  id: string;
  kind: TechnicalIndicatorKind;
  name: string;
  enabled: boolean;
  visible: boolean;
  pane: 'overlay' | 'oscillator';
  color: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  lineWidth: number;
  params: {
    period?: number;
    fastPeriod?: number;
    slowPeriod?: number;
    signalPeriod?: number;
    stdDev?: number;
  };
}

export type GreyAlphaCustomIndicatorId =
  | 'trend_engine'
  | 'market_structure'
  | 'bos_choch'
  | 'liquidity_sweeps'
  | 'premium_discount'
  | 'equilibrium'
  | 'reversal_probability'
  | 'volume_profile'
  | 'auto_fib'
  | 'sniper_signals'
  | 'quant_signals'
  | 'rca_annotations';

export interface GreyAlphaCustomIndicatorConfig {
  id: GreyAlphaCustomIndicatorId;
  name: string;
  shortLabel: string;
  description: string;
  enabled: boolean;
  color: string;
}

export interface GreyAlphaIndicatorTelemetry {
  id: GreyAlphaCustomIndicatorId;
  name: string;
  available: boolean;
  statusLabel: string;
  details: string[];
  metrics: Record<string, string | number | boolean | null>;
}

export type DrawingToolType =
  | 'cursor'
  | 'crosshair'
  | 'long_position'
  | 'short_position'
  | 'horizontal_line'
  | 'vertical_line'
  | 'trendline'
  | 'ray'
  | 'rectangle'
  | 'fib_retracement'
  | 'fib_extension'
  | 'volume_profile'
  | 'text'
  | 'price_label';

export interface DrawingAnchorPoint {
  time: number; // UTC unix timestamp (seconds)
  price: number;
}

export interface FibLevelItem {
  ratio: number;
  enabled: boolean;
  color?: string;
}

export interface PositionRiskConfig {
  accountBalance: number;
  accountCurrency: string;
  riskMode: 'percent' | 'fixed';
  riskPercent: number;
  riskFixedAmount: number;
  lotSize: number;
  pipPosition: number;
  digits: number;
  quoteToAccountRate?: number;
}

export const DEFAULT_FIB_RETRACEMENT_LEVELS: FibLevelItem[] = [
  { ratio: 0, enabled: true, color: '#94a3b8' },
  { ratio: 0.236, enabled: true, color: '#64748b' },
  { ratio: 0.382, enabled: true, color: '#38bdf8' },
  { ratio: 0.5, enabled: true, color: '#eab308' },
  { ratio: 0.618, enabled: true, color: '#10b981' },
  { ratio: 0.786, enabled: true, color: '#818cf8' },
  { ratio: 1.0, enabled: true, color: '#94a3b8' },
];

export const DEFAULT_FIB_EXTENSION_LEVELS: FibLevelItem[] = [
  { ratio: 0, enabled: true, color: '#94a3b8' },
  { ratio: 0.236, enabled: true, color: '#64748b' },
  { ratio: 0.382, enabled: true, color: '#38bdf8' },
  { ratio: 0.5, enabled: true, color: '#eab308' },
  { ratio: 0.618, enabled: true, color: '#10b981' },
  { ratio: 0.786, enabled: true, color: '#818cf8' },
  { ratio: 1.0, enabled: true, color: '#60a5fa' },
  { ratio: 1.272, enabled: true, color: '#f59e0b' },
  { ratio: 1.618, enabled: true, color: '#ec4899' },
];

export interface ChartDrawing {
  id: string;
  symbol: string;
  tool: Exclude<DrawingToolType, 'cursor' | 'crosshair'>;
  points: DrawingAnchorPoint[];
  color: string;
  lineWidth: number;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  fillOpacity?: number;
  targetColor?: string; // Customizable Take Profit / Reward zone color (default: #10b981)
  stopColor?: string;   // Customizable Stop Loss / Risk zone color (default: #ef4444)
  showBorder?: boolean; // Default false (borderlines removed for smooth shaded position zones)
  text?: string;
  fibLevels?: FibLevelItem[];
  positionConfig?: PositionRiskConfig;
  locked?: boolean;
  visible?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ChartTypeId =
  | 'candles'
  | 'hollow_candles'
  | 'heikin_ashi'
  | 'line'
  | 'line_markers'
  | 'footprint'
  | 'volume_profile';

export interface ChartAppearanceSettings {
  chartType?: ChartTypeId;
  backgroundColor: string;
  gridVisible: boolean;
  gridColor: string;
  upColor: string;
  downColor: string;
  wickUpColor: string;
  wickDownColor: string;
  crosshairMode: 'normal' | 'magnet';
  showSessionWatermark: boolean;
  showBidAskLine: boolean;
}

export function isLightColor(hex: string): boolean {
  if (!hex) return false;
  const clean = hex.trim().toLowerCase();
  if (['#ffffff', '#f8fafc', '#f1f5f9', '#e2e8f0', '#cbd5e1', '#ffffff', 'white'].includes(clean)) {
    return true;
  }
  const stripped = clean.replace('#', '');
  let r = 0, g = 0, b = 0;
  if (stripped.length === 3) {
    r = parseInt(stripped[0] + stripped[0], 16);
    g = parseInt(stripped[1] + stripped[1], 16);
    b = parseInt(stripped[2] + stripped[2], 16);
  } else if (stripped.length === 6) {
    r = parseInt(stripped.slice(0, 2), 16);
    g = parseInt(stripped.slice(2, 4), 16);
    b = parseInt(stripped.slice(4, 6), 16);
  } else {
    return false;
  }
  return (r * 299 + g * 587 + b * 114) / 1000 > 155;
}

export const DEFAULT_CHART_APPEARANCE: ChartAppearanceSettings = {
  chartType: 'candles',
  backgroundColor: '#0b101b',
  gridVisible: true,
  gridColor: 'rgba(148, 163, 184, 0.08)',
  upColor: '#10b981',
  downColor: '#ef4444',
  wickUpColor: '#34d399',
  wickDownColor: '#f87171',
  crosshairMode: 'normal',
  showSessionWatermark: true,
  showBidAskLine: true,
};

export type GeminiLiveConnectionState = 'OFF' | 'CONNECTING' | 'ACTIVE' | 'RECONNECTING' | 'ERROR';
export type GeminiChartVisionState = 'OFF' | 'SYNCING' | 'ACTIVE' | 'STALE' | 'UNAVAILABLE' | 'ERROR';

export interface ChartVisualFrame {
  mimeType: 'image/jpeg';
  base64Data: string;
  width: number;
  height: number;
  capturedAt: number;
  hash: string;
}

export interface ChartAiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  source: 'text_chat' | 'gemini_live_voice';
  timestamp: number;
  model?: string;
  instrument?: string;
  timeframe?: ChartTimeframeId;
  hasChartVision?: boolean;
}

export interface VisibleRangeSnapshot {
  fromTime: number;
  toTime: number;
  barsInView: number;
  visibleHigh: number;
  visibleLow: number;
}

export type ReplaySpeed = 0.5 | 1 | 2 | 5 | 10 | 20;
export type ReplayGranularityMode = 'candles' | 'ticks';

export interface SimulatedReplayTrade {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  lots: number;
  riskAmount: number;
  pipPosition: number;
  lotSize: number;
  quoteToAccountRate: number;
  status: 'OPEN' | 'CLOSED_TP' | 'CLOSED_SL' | 'CLOSED_MANUAL';
  exitTime?: number;
  exitPrice?: number;
  pnl?: number;
  rMultiple?: number;
}
