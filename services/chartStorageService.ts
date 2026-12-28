import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { normalizeChartSymbolInput } from './chartInstrumentCatalog';
import {
  DEFAULT_CHART_APPEARANCE,
  DEFAULT_FIB_RETRACEMENT_LEVELS,
  type ChartAiMessage,
  type ChartAppearanceSettings,
  type ChartDrawing,
  type ChartMarketProvider,
  type ChartPaneConfig,
  type ChartTimeframeId,
  type FibLevelItem,
  type GreyAlphaCustomIndicatorId,
  type MultiChartLayout,
  type TechnicalIndicatorConfig,
} from '../types/charting';

export interface ChartWorkspacePreferences {
  provider: ChartMarketProvider;
  symbol: string;
  timeframe: ChartTimeframeId;
  multiChartLayout?: MultiChartLayout;
  secondaryPanes?: ChartPaneConfig[];
  syncCrosshair?: boolean;
  appearance: ChartAppearanceSettings;
  indicators: TechnicalIndicatorConfig[];
  customIndicators: Record<GreyAlphaCustomIndicatorId, boolean>;
  defaultFibLevels: FibLevelItem[];
  aiPanelCollapsed: boolean;
  accountBalance: number;
  accountCurrency: string;
  riskPercent: number;
  updatedAt: number;
}

export const DEFAULT_TECHNICAL_INDICATORS: TechnicalIndicatorConfig[] = [
  {
    id: 'ema_9',
    kind: 'EMA_9',
    name: 'EMA 9',
    enabled: false,
    visible: true,
    pane: 'overlay',
    color: '#38bdf8',
    lineWidth: 1,
    params: { period: 9 },
  },
  {
    id: 'ema_20',
    kind: 'EMA_20',
    name: 'EMA 20',
    enabled: true,
    visible: true,
    pane: 'overlay',
    color: '#60a5fa',
    lineWidth: 2,
    params: { period: 20 },
  },
  {
    id: 'ema_50',
    kind: 'EMA_50',
    name: 'EMA 50',
    enabled: false,
    visible: true,
    pane: 'overlay',
    color: '#f59e0b',
    lineWidth: 2,
    params: { period: 50 },
  },
  {
    id: 'ema_200',
    kind: 'EMA_200',
    name: 'EMA 200',
    enabled: true,
    visible: true,
    pane: 'overlay',
    color: '#a855f7',
    lineWidth: 2,
    params: { period: 200 },
  },
  {
    id: 'sma_20',
    kind: 'SMA',
    name: 'SMA 20',
    enabled: false,
    visible: true,
    pane: 'overlay',
    color: '#94a3b8',
    lineWidth: 1,
    params: { period: 20 },
  },
  {
    id: 'bb_20',
    kind: 'BOLLINGER',
    name: 'Bollinger Bands',
    enabled: false,
    visible: true,
    pane: 'overlay',
    color: '#3b82f6',
    secondaryColor: '#64748b',
    lineWidth: 1,
    params: { period: 20, stdDev: 2 },
  },
  {
    id: 'support_resistance',
    kind: 'SUPPORT_RESISTANCE',
    name: 'Support & Resistance (5)',
    enabled: false,
    visible: true,
    pane: 'overlay',
    color: '#10b981',
    secondaryColor: '#ef4444',
    lineWidth: 1,
    params: { period: 5 },
  },
  {
    id: 'volume',
    kind: 'VOLUME',
    name: 'Volume',
    enabled: true,
    visible: true,
    pane: 'overlay',
    color: '#10b981',
    secondaryColor: '#ef4444',
    lineWidth: 1,
    params: {},
  },
  {
    id: 'rsi_14',
    kind: 'RSI',
    name: 'RSI (14)',
    enabled: true,
    visible: true,
    pane: 'oscillator',
    color: '#38bdf8',
    lineWidth: 2,
    params: { period: 14 },
  },
  {
    id: 'macd',
    kind: 'MACD',
    name: 'MACD (12, 26, 9)',
    enabled: false,
    visible: true,
    pane: 'oscillator',
    color: '#3b82f6',
    secondaryColor: '#f59e0b',
    tertiaryColor: '#10b981',
    lineWidth: 2,
    params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
  },
  {
    id: 'atr_14',
    kind: 'ATR',
    name: 'ATR (14)',
    enabled: false,
    visible: true,
    pane: 'oscillator',
    color: '#eab308',
    lineWidth: 2,
    params: { period: 14 },
  },
];

export const DEFAULT_CUSTOM_INDICATOR_FLAGS: Record<GreyAlphaCustomIndicatorId, boolean> = {
  trend_engine: false,
  market_structure: false,
  bos_choch: true,
  liquidity_sweeps: false,
  premium_discount: false,
  equilibrium: true,
  reversal_probability: false,
  volume_profile: false,
  auto_fib: false,
  sniper_signals: false,
  quant_signals: false,
  rca_annotations: false,
};

const PREFS_KEY = 'greyalpha_chart_terminal_prefs_v1';
const DRAWINGS_KEY = 'greyalpha_chart_terminal_drawings_v1';
const AI_CHAT_KEY = 'greyalpha_chart_terminal_ai_chat_v1';

let firestorePrefsDebounce: number | null = null;
let firestoreDrawingsDebounce: number | null = null;
let firestoreChatDebounce: number | null = null;

export const DEFAULT_SECONDARY_PANES: ChartPaneConfig[] = [
  { id: 'pane-2', provider: 'oanda', symbol: 'EURUSD', timeframe: '15m' },
  { id: 'pane-3', provider: 'oanda', symbol: 'GBPUSD', timeframe: '1H' },
  { id: 'pane-4', provider: 'oanda', symbol: 'USDJPY', timeframe: '15m' },
];

const VALID_LAYOUTS: MultiChartLayout[] = ['1', '2h', '2v', '3', '4'];

function normalizeLayout(raw: unknown): MultiChartLayout {
  return VALID_LAYOUTS.includes(raw as MultiChartLayout) ? (raw as MultiChartLayout) : '1';
}

function normalizeSecondaryPanes(raw: unknown): ChartPaneConfig[] {
  const arr = Array.isArray(raw) ? raw : [];
  return DEFAULT_SECONDARY_PANES.map((def, idx) => {
    const item = arr[idx] as Partial<ChartPaneConfig> | undefined;
    if (!item || typeof item !== 'object') return { ...def };
    const provider: ChartMarketProvider = item.provider === 'biquote' ? 'biquote' : 'oanda';
    const symbol = typeof item.symbol === 'string' && item.symbol.trim()
      ? normalizeChartSymbolInput(item.symbol)
      : def.symbol;
    const timeframe = typeof item.timeframe === 'string' && item.timeframe.trim()
      ? (item.timeframe as ChartTimeframeId)
      : def.timeframe;
    return {
      id: typeof item.id === 'string' && item.id ? item.id : def.id,
      provider,
      symbol,
      timeframe,
    };
  });
}

export function getDefaultChartPreferences(): ChartWorkspacePreferences {
  return {
    provider: 'oanda',
    symbol: 'XAUUSD',
    timeframe: '15m',
    multiChartLayout: '1',
    secondaryPanes: DEFAULT_SECONDARY_PANES.map((p) => ({ ...p })),
    syncCrosshair: false,
    appearance: { ...DEFAULT_CHART_APPEARANCE },
    indicators: DEFAULT_TECHNICAL_INDICATORS.map((i) => ({ ...i, params: { ...i.params } })),
    customIndicators: { ...DEFAULT_CUSTOM_INDICATOR_FLAGS },
    defaultFibLevels: DEFAULT_FIB_RETRACEMENT_LEVELS.map((l) => ({ ...l })),
    aiPanelCollapsed: false,
    accountBalance: 10000,
    accountCurrency: 'USD',
    riskPercent: 1,
    updatedAt: Date.now(),
  };
}

export function loadLocalChartPreferences(): ChartWorkspacePreferences {
  const defaults = getDefaultChartPreferences();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const normalizedProvider: ChartMarketProvider =
      parsed.provider === 'biquote' ? 'biquote' : 'oanda';
    return {
      ...defaults,
      ...parsed,
      provider: normalizedProvider,
      symbol: normalizeChartSymbolInput(parsed.symbol || defaults.symbol),
      multiChartLayout: normalizeLayout(parsed.multiChartLayout),
      secondaryPanes: normalizeSecondaryPanes(parsed.secondaryPanes),
      syncCrosshair: Boolean(parsed.syncCrosshair),
      appearance: { ...defaults.appearance, ...(parsed.appearance || {}) },
      customIndicators: { ...defaults.customIndicators, ...(parsed.customIndicators || {}) },
      indicators: Array.isArray(parsed.indicators) && parsed.indicators.length > 0 ? parsed.indicators : defaults.indicators,
      defaultFibLevels:
        Array.isArray(parsed.defaultFibLevels) && parsed.defaultFibLevels.length > 0
          ? parsed.defaultFibLevels
          : defaults.defaultFibLevels,
      accountBalance: Number.isFinite(Number(parsed.accountBalance)) && Number(parsed.accountBalance) > 0 ? Number(parsed.accountBalance) : defaults.accountBalance,
      accountCurrency: typeof parsed.accountCurrency === 'string' && parsed.accountCurrency ? parsed.accountCurrency : defaults.accountCurrency,
      riskPercent: Number.isFinite(Number(parsed.riskPercent)) && Number(parsed.riskPercent) > 0 ? Number(parsed.riskPercent) : defaults.riskPercent,
    };
  } catch {
    return defaults;
  }
}

export function saveChartPreferences(prefs: ChartWorkspacePreferences): void {
  if (typeof window === 'undefined') return;
  const payload = { ...prefs, updatedAt: Date.now() };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(payload));
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid) return;

  if (firestorePrefsDebounce) window.clearTimeout(firestorePrefsDebounce);
  firestorePrefsDebounce = window.setTimeout(async () => {
    const path = `users/${uid}/settings/chart_preferences`;
    try {
      await setDoc(doc(db, 'users', uid, 'settings', 'chart_preferences'), payload, { merge: true });
    } catch (err: any) {
      if (err?.code === 'permission-denied') {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  }, 1200);
}

export async function hydrateChartPreferencesFromCloud(): Promise<ChartWorkspacePreferences | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const path = `users/${uid}/settings/chart_preferences`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'chart_preferences'));
    if (!snap.exists()) return null;
    const cloud = snap.data() as ChartWorkspacePreferences;
    const local = loadLocalChartPreferences();
    if ((cloud.updatedAt || 0) > (local.updatedAt || 0)) {
      const defaults = getDefaultChartPreferences();
      const merged: ChartWorkspacePreferences = {
        ...defaults,
        ...cloud,
        provider: cloud.provider === 'biquote' ? 'biquote' : 'oanda',
        symbol: normalizeChartSymbolInput(cloud.symbol || defaults.symbol),
        multiChartLayout: normalizeLayout(cloud.multiChartLayout),
        secondaryPanes: normalizeSecondaryPanes(cloud.secondaryPanes),
        syncCrosshair: Boolean(cloud.syncCrosshair),
        appearance: { ...DEFAULT_CHART_APPEARANCE, ...(cloud.appearance || {}) },
        customIndicators: { ...DEFAULT_CUSTOM_INDICATOR_FLAGS, ...(cloud.customIndicators || {}) },
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(merged));
      return merged;
    }
    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      handleFirestoreError(err, OperationType.GET, path);
    }
    return null;
  }
}

export function loadLocalDrawingsMap(): Record<string, ChartDrawing[]> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DRAWINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveDrawingsForSymbol(symbol: string, drawings: ChartDrawing[]): void {
  if (typeof window === 'undefined') return;
  const all = loadLocalDrawingsMap();
  all[symbol] = drawings;
  try {
    localStorage.setItem(DRAWINGS_KEY, JSON.stringify(all));
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid) return;

  if (firestoreDrawingsDebounce) window.clearTimeout(firestoreDrawingsDebounce);
  firestoreDrawingsDebounce = window.setTimeout(async () => {
    const path = `users/${uid}/settings/chart_drawings`;
    try {
      await setDoc(
        doc(db, 'users', uid, 'settings', 'chart_drawings'),
        { bySymbol: all, updatedAt: Date.now() },
        { merge: true }
      );
    } catch (err: any) {
      if (err?.code === 'permission-denied') {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  }, 1200);
}

export async function hydrateDrawingsFromCloud(): Promise<Record<string, ChartDrawing[]> | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const path = `users/${uid}/settings/chart_drawings`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'chart_drawings'));
    if (!snap.exists()) return null;
    const bySymbol = snap.data()?.bySymbol;
    if (bySymbol && typeof bySymbol === 'object') {
      const local = loadLocalDrawingsMap();
      const merged = { ...bySymbol, ...local };
      localStorage.setItem(DRAWINGS_KEY, JSON.stringify(merged));
      return merged;
    }
    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      handleFirestoreError(err, OperationType.GET, path);
    }
    return null;
  }
}

export function loadLocalChartAiMessages(): ChartAiMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(AI_CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-100) : [];
  } catch {
    return [];
  }
}

export function saveChartAiMessages(messages: ChartAiMessage[]): void {
  if (typeof window === 'undefined') return;
  const trimmed = messages.slice(-100);
  try {
    localStorage.setItem(AI_CHAT_KEY, JSON.stringify(trimmed));
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid) return;

  if (firestoreChatDebounce) window.clearTimeout(firestoreChatDebounce);
  firestoreChatDebounce = window.setTimeout(async () => {
    const path = `users/${uid}/settings/chart_ai_history`;
    try {
      await setDoc(
        doc(db, 'users', uid, 'settings', 'chart_ai_history'),
        { messages: trimmed, updatedAt: Date.now() },
        { merge: true }
      );
    } catch (err: any) {
      if (err?.code === 'permission-denied') {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  }, 1500);
}
