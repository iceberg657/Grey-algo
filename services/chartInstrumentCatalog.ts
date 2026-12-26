import { BIQUOTE_INSTRUMENT_MAP, isDerivSyntheticInstrument } from './biquoteInstrumentMap';
import {
  CHART_SYMBOL_CATEGORIES,
  type ChartInstrumentSpec,
  type ChartSymbolCategory,
} from '../types/charting';

const MAJOR_FOREX_SET = new Set([
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'USDCHF',
  'USDCAD',
  'AUDUSD',
  'NZDUSD',
]);

const DESCRIPTIONS_FALLBACK: Record<string, string> = {
  EURUSD: 'Euro / US Dollar',
  GBPUSD: 'British Pound / US Dollar',
  USDJPY: 'US Dollar / Japanese Yen',
  USDCHF: 'US Dollar / Swiss Franc',
  USDCAD: 'US Dollar / Canadian Dollar',
  AUDUSD: 'Australian Dollar / US Dollar',
  NZDUSD: 'New Zealand Dollar / US Dollar',
  EURGBP: 'Euro / British Pound',
  EURJPY: 'Euro / Japanese Yen',
  EURCHF: 'Euro / Swiss Franc',
  EURAUD: 'Euro / Australian Dollar',
  EURNZD: 'Euro / New Zealand Dollar',
  EURCAD: 'Euro / Canadian Dollar',
  GBPJPY: 'British Pound / Japanese Yen',
  GBPCHF: 'British Pound / Swiss Franc',
  GBPAUD: 'British Pound / Australian Dollar',
  GBPCAD: 'British Pound / Canadian Dollar',
  GBPNZD: 'British Pound / New Zealand Dollar',
  AUDJPY: 'Australian Dollar / Japanese Yen',
  AUDCAD: 'Australian Dollar / Canadian Dollar',
  AUDCHF: 'Australian Dollar / Swiss Franc',
  AUDNZD: 'Australian Dollar / New Zealand Dollar',
  NZDJPY: 'New Zealand Dollar / Japanese Yen',
  NZDCAD: 'New Zealand Dollar / Canadian Dollar',
  NZDCHF: 'New Zealand Dollar / Swiss Franc',
  CADJPY: 'Canadian Dollar / Japanese Yen',
  CADCHF: 'Canadian Dollar / Swiss Franc',
  CHFJPY: 'Swiss Franc / Japanese Yen',
  XAUUSD: 'Gold Spot / US Dollar',
  XAGUSD: 'Silver Spot / US Dollar',
  USOIL: 'WTI Crude Oil CFD',
  UKOIL: 'Brent Crude Oil CFD',
  BTCUSD: 'Bitcoin / US Dollar',
  ETHUSD: 'Ethereum / US Dollar',
  LTCUSD: 'Litecoin / US Dollar',
  SOLUSD: 'Solana / US Dollar',
  XRPUSD: 'Ripple / US Dollar',
  BNBUSD: 'Binance Coin / US Dollar',
  US30: 'Dow Jones Industrial Average 30 CFD',
  US500: 'S&P 500 Index CFD',
  SPX500: 'S&P 500 Index CFD',
  NAS100: 'Nasdaq 100 Tech Index CFD',
  USTEC: 'Nasdaq 100 Tech Index CFD',
  UK100: 'FTSE 100 UK Index CFD',
  GER40: 'DAX 40 Germany Index CFD',
  DE40: 'DAX 40 Germany Index CFD',
  JP225: 'Nikkei 225 Japan Index CFD',
  AUS200: 'ASX 200 Australia Index CFD',
  FR40: 'CAC 40 France Index CFD',
  HK50: 'Hang Seng 50 Index CFD',
};

export interface CTraderClientAuthContext {
  token: string;
  refreshToken: string;
  tokenExpiry: number;
  accountId: string;
  environment: string;
  clientId?: string;
  clientSecret?: string;
}

export function readStoredCTraderAuth(): CTraderClientAuthContext {
  if (typeof window === 'undefined') {
    return { token: '', refreshToken: '', tokenExpiry: 0, accountId: '', environment: 'demo' };
  }
  let token = '';
  let refreshToken = '';
  let tokenExpiry = 0;
  let accountId = '';
  let environment = 'demo';
  let clientId = '';
  let clientSecret = '';

  try {
    token = localStorage.getItem('ctrader_access_token') || '';
    refreshToken = localStorage.getItem('ctrader_refresh_token') || '';
    tokenExpiry = Number(localStorage.getItem('ctrader_token_expiry') || 0) || 0;
    accountId = localStorage.getItem('ctrader_account_id') || '';
    environment = localStorage.getItem('ctrader_environment') || 'demo';
    const rawSettings = localStorage.getItem('greyquant_user_settings');
    if (rawSettings) {
      const parsed = JSON.parse(rawSettings);
      if (parsed?.ctraderClientId) clientId = String(parsed.ctraderClientId);
      if (parsed?.ctraderClientSecret) clientSecret = String(parsed.ctraderClientSecret);
    }
  } catch {}

  return { token, refreshToken, tokenExpiry, accountId, environment, clientId, clientSecret };
}

export function persistRefreshedCTraderTokens(tokens?: {
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
} | null): void {
  if (typeof window === 'undefined' || !tokens?.accessToken) return;
  try {
    localStorage.setItem('ctrader_access_token', tokens.accessToken);
    if (tokens.refreshToken) {
      localStorage.setItem('ctrader_refresh_token', tokens.refreshToken);
    }
    if (Number.isFinite(Number(tokens.expiresIn)) && Number(tokens.expiresIn) > 0) {
      localStorage.setItem('ctrader_token_expiry', String(Date.now() + Number(tokens.expiresIn) * 1000));
    }
  } catch {}
}

export function clearStoredCTraderTokens(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem('ctrader_access_token');
    localStorage.removeItem('ctrader_refresh_token');
    localStorage.removeItem('ctrader_token_expiry');
  } catch {}
}

export function isCTraderTokenNearExpiry(tokenExpiry?: number): boolean {
  if (!tokenExpiry || !Number.isFinite(tokenExpiry) || tokenExpiry <= 0) return false;
  return Date.now() >= tokenExpiry - 5 * 60_000;
}

let inFlightCTraderRefresh: Promise<string | null> | null = null;
let refreshCooldownUntil = 0;

export async function refreshCTraderAccessToken(force = false): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  if (!force && Date.now() < refreshCooldownUntil) return null;
  if (inFlightCTraderRefresh) return inFlightCTraderRefresh;

  inFlightCTraderRefresh = (async () => {
    const auth = readStoredCTraderAuth();
    // If user had a local token without a refresh token, cannot refresh it locally
    if (auth.token && !auth.refreshToken) {
      return null;
    }

    try {
      const res = await fetch('/api/ctrader/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: auth.refreshToken || undefined,
          previousAccessToken: auth.token || undefined,
          clientId: auth.clientId || undefined,
          clientSecret: auth.clientSecret || undefined,
        }),
        signal: AbortSignal.timeout(10000),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.accessToken) {
        persistRefreshedCTraderTokens(data);
        refreshCooldownUntil = 0;
        return String(data.accessToken);
      }

      if (res.status === 401 || data?.tokenExpired) {
        if (auth.token) clearStoredCTraderTokens();
        refreshCooldownUntil = Date.now() + 60_000;
      } else {
        refreshCooldownUntil = Date.now() + 15_000;
      }
      return null;
    } catch {
      refreshCooldownUntil = Date.now() + 15_000;
      return null;
    } finally {
      inFlightCTraderRefresh = null;
    }
  })();

  return inFlightCTraderRefresh;
}

export function isSyntheticChartSymbolBlocked(symbol: string): boolean {
  if (!symbol) return true;
  if (isDerivSyntheticInstrument(symbol)) return true;
  const s = symbol.trim().toUpperCase();
  return (
    /^(BOOM|CRASH|VOLATILITY|JUMP|STEP\s*INDEX|STEPINDEX|RANGE\s*BREAK)/i.test(s) ||
    /^1HZ\d+V$/i.test(s) ||
    /^R_\d+$/i.test(s) ||
    /^JD(M)?\d+$/i.test(s) ||
    /^RB_\d+$/i.test(s) ||
    /^(RDBEAR|RDBULL|WLDAUD|WLDEUR|WLDGBP|WLDUSD|WLDXAU)$/i.test(s) ||
    /^V(10|25|50|75|100|150|200|250|300)(_1S|\(1S\))?$/i.test(s) ||
    /^STP(RNG|IND)?$/i.test(s)
  );
}

export function normalizeChartSymbolInput(symbol: string): string {
  const clean = (symbol || '').trim();
  if (!clean || isSyntheticChartSymbolBlocked(clean)) {
    return 'XAUUSD';
  }
  // Normalize slash format e.g. XAU/USD -> XAUUSD for clean broker alignment
  if (/^[A-Z0-9]{3,5}\/[A-Z0-9]{3,5}$/i.test(clean)) {
    return clean.replace('/', '').toUpperCase();
  }
  return clean;
}

export interface CTraderCatalogueResponse {
  connected: boolean;
  accountId: number | null;
  environment: 'live' | 'demo' | null;
  accountBalance: number | null;
  accountCurrency: string;
  symbols: ChartInstrumentSpec[];
  needsAuth?: boolean;
  error?: string;
}

export async function fetchCTraderCatalogue(retried = false): Promise<CTraderCatalogueResponse> {
  let auth = readStoredCTraderAuth();
  if (!retried && auth.token && isCTraderTokenNearExpiry(auth.tokenExpiry) && auth.refreshToken) {
    await refreshCTraderAccessToken();
    auth = readStoredCTraderAuth();
  }

  const url = new URL('/api/ctrader/symbols', window.location.origin);
  if (auth.accountId) url.searchParams.set('accountId', auth.accountId);
  if (auth.environment) url.searchParams.set('environment', auth.environment);
  if (auth.clientId) url.searchParams.set('clientId', auth.clientId);
  if (auth.clientSecret) url.searchParams.set('clientSecret', auth.clientSecret);

  const headers: Record<string, string> = {};
  if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`;
  if (auth.refreshToken) headers['X-cTrader-Refresh-Token'] = auth.refreshToken;

  try {
    const res = await fetch(url.toString(), { headers, signal: AbortSignal.timeout(18000) });
    const data = await res.json().catch(() => ({}));
    if (data?.refreshedTokens?.accessToken) {
      persistRefreshedCTraderTokens(data.refreshedTokens);
    }

    if (res.status === 401 && data?.tokenExpired && !retried) {
      const renewed = await refreshCTraderAccessToken(true);
      if (renewed) {
        return fetchCTraderCatalogue(true);
      }
      if (auth.token) clearStoredCTraderTokens();
    }

    if (!res.ok || !data?.connected) {
      return {
        connected: false,
        accountId: null,
        environment: null,
        accountBalance: null,
        accountCurrency: 'USD',
        symbols: [],
        needsAuth: Boolean(data?.needsAuth || res.status === 401),
        error: data?.error || `cTrader account not connected (HTTP ${res.status})`,
      };
    }

    const rawList: any[] = Array.isArray(data.symbols) ? data.symbols : [];
    const symbols: ChartInstrumentSpec[] = rawList
      .filter((s) => s && s.symbolName && !isSyntheticChartSymbolBlocked(s.symbolName))
      .map((s) => {
        const name = String(s.symbolName);
        const displayName =
          s.baseAsset && s.quoteAsset && name.length === 6 && String(s.category).startsWith('Forex')
            ? `${s.baseAsset}/${s.quoteAsset}`
            : name;
        return {
          symbol: name,
          displayName,
          description: String(s.description || DESCRIPTIONS_FALLBACK[name.toUpperCase()] || name),
          category: s.category as ChartSymbolCategory,
          symbolId: Number(s.symbolId),
          digits: Number(s.digits ?? 5),
          pipPosition: Number(s.pipPosition ?? 4),
          lotSize: Number(s.lotSize ?? 100000),
          minVolume: Number(s.minVolume ?? 1000),
          stepVolume: Number(s.stepVolume ?? 1000),
          baseAsset: String(s.baseAsset || name.slice(0, 3)),
          quoteAsset: String(s.quoteAsset || 'USD'),
          available: s.enabled !== false,
        };
      });

    return {
      connected: true,
      accountId: data.accountId ? Number(data.accountId) : null,
      environment: data.environment || 'demo',
      accountBalance: typeof data.accountBalance === 'number' ? data.accountBalance : null,
      accountCurrency: String(data.accountCurrency || 'USD'),
      symbols,
    };
  } catch (err: any) {
    return {
      connected: false,
      accountId: null,
      environment: null,
      accountBalance: null,
      accountCurrency: 'USD',
      symbols: [],
      error: err?.message || 'Unable to reach cTrader broker catalogue.',
    };
  }
}

export interface OandaCatalogueResponse {
  connected: boolean;
  environment: 'practice' | 'live' | null;
  symbols: ChartInstrumentSpec[];
  error?: string;
}

export async function fetchOandaCatalogue(): Promise<OandaCatalogueResponse> {
  try {
    const res = await fetch('/api/oanda/instruments', { signal: AbortSignal.timeout(15000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.connected) {
      return {
        connected: false,
        environment: null,
        symbols: [],
        error: data?.error || `OANDA not connected (HTTP ${res.status})`,
      };
    }

    const rawList: any[] = Array.isArray(data.symbols) ? data.symbols : [];
    const symbols: ChartInstrumentSpec[] = rawList
      .filter((s) => s && s.symbol && !isSyntheticChartSymbolBlocked(s.symbol))
      .map((s) => ({
        symbol: String(s.symbol),
        displayName: String(s.displayName || s.symbol),
        description: String(s.description || DESCRIPTIONS_FALLBACK[String(s.symbol).toUpperCase()] || s.symbol),
        category: s.category as ChartSymbolCategory,
        digits: Number(s.digits ?? 5),
        pipPosition: Number(s.pipPosition ?? 4),
        lotSize: Number(s.lotSize ?? 100000),
        minVolume: Number(s.minVolume ?? 1000),
        stepVolume: Number(s.stepVolume ?? 1000),
        baseAsset: String(s.baseAsset || String(s.symbol).slice(0, 3)),
        quoteAsset: String(s.quoteAsset || 'USD'),
        available: s.available !== false,
      }));

    return {
      connected: true,
      environment: data.environment === 'live' ? 'live' : 'practice',
      symbols,
    };
  } catch (err: any) {
    return {
      connected: false,
      environment: null,
      symbols: [],
      error: err?.message || 'Unable to reach OANDA instrument catalogue.',
    };
  }
}

const NON_CRYPTO_CHART_CODES = new Set([
  'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD', 'NZDUSD',
  'EURGBP', 'EURJPY', 'EURAUD', 'EURCAD', 'EURCHF', 'EURNZD',
  'GBPJPY', 'GBPAUD', 'GBPCAD', 'GBPCHF', 'GBPNZD',
  'AUDJPY', 'AUDCAD', 'AUDCHF', 'AUDNZD',
  'NZDJPY', 'NZDCAD', 'NZDCHF',
  'CADJPY', 'CADCHF', 'CHFJPY',
  'XAUUSD', 'XAGUSD', 'XPTUSD', 'XPDUSD', 'GOLD', 'SILVER',
  'USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS',
  'US30', 'US500', 'SPX500', 'SPX', 'NAS100', 'USTEC', 'US100', 'NDX',
  'GER40', 'DE40', 'DE30', 'UK100', 'JP225', 'AUS200', 'FR40', 'HK50', 'EU50',
]);

const KNOWN_CRYPTO_TICKER_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'LTC', 'ADA', 'DOGE', 'AVAX', 'DOT',
  'LINK', 'MATIC', 'POL', 'SHIB', 'TON', 'SUI', 'TRX', 'NEAR', 'APT', 'ARB',
  'OP', 'PEPE', 'INJ', 'UNI', 'ATOM', 'BCH', 'XLM', 'FIL', 'AAVE', 'HBAR',
  'ICP', 'ETC', 'RENDER', 'FET', 'WIF', 'BONK', 'TIA', 'SEI', 'RUNE', 'ALGO',
  'VET', 'GRT', 'IMX', 'STX', 'KAS', 'MKR', 'LDO', 'TAO', 'ORDI', 'FLOKI',
  'GALA', 'SAND', 'MANA', 'AXS', 'EOS', 'XTZ', 'THETA', 'FTM', 'CRV', 'SNX',
  'COMP', 'SUSHI', 'ZEC', 'DASH', 'XMR', 'KSM', 'ENS', 'BLUR', 'JUP', 'PYTH',
  'STRK', 'WLD', 'ONDO', 'ENA', 'PENDLE', 'NOT', 'ZK', 'TRUMP', 'S', 'OM',
]);

const DYNAMIC_CRYPTO_SYMBOLS = new Set<string>();

export function isCryptoChartSymbol(symbol: string, dynamicCryptoSymbols?: Set<string>): boolean {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^CRY/, '')
    .replace(/[\/\-_\s]/g, '');

  if (!clean || NON_CRYPTO_CHART_CODES.has(clean)) return false;
  if (DYNAMIC_CRYPTO_SYMBOLS.has(clean)) return true;
  if (dynamicCryptoSymbols && (dynamicCryptoSymbols.has(clean) || dynamicCryptoSymbols.has(symbol.toUpperCase()))) {
    return true;
  }
  if (/(USDT|USDC|FDUSD|BUSD)$/.test(clean) && clean.length > 4) {
    return true;
  }
  if (clean.endsWith('USD') && clean.length > 3) {
    const base = clean.slice(0, -3);
    return KNOWN_CRYPTO_TICKER_BASES.has(base);
  }
  return KNOWN_CRYPTO_TICKER_BASES.has(clean);
}

export async function fetchBinanceCryptoCatalogue(): Promise<ChartInstrumentSpec[]> {
  try {
    const res = await fetch('/api/binance/instruments', { signal: AbortSignal.timeout(12000) });
    const data = await res.json().catch(() => ({}));
    const rawList: any[] = Array.isArray(data?.symbols) ? data.symbols : [];
    const mapped = rawList
      .filter((s) => s && s.symbol && !isSyntheticChartSymbolBlocked(s.symbol))
      .map((s) => {
        const sym = String(s.symbol);
        DYNAMIC_CRYPTO_SYMBOLS.add(sym.toUpperCase().replace(/[\/\-_\s]/g, ''));
        return {
          symbol: sym,
          displayName: String(s.displayName || sym),
          description: String(s.description || DESCRIPTIONS_FALLBACK[sym.toUpperCase()] || `${sym} (Binance)`),
          category: 'Cryptocurrency' as ChartSymbolCategory,
          digits: Number(s.digits ?? 2),
          pipPosition: Number(s.pipPosition ?? 1),
          lotSize: Number(s.lotSize ?? 1),
          minVolume: Number(s.minVolume ?? 1),
          stepVolume: Number(s.stepVolume ?? 1),
          baseAsset: String(s.baseAsset || sym.replace(/(USDT|USD)$/i, '')),
          quoteAsset: String(s.quoteAsset || 'USD'),
          bid: Number.isFinite(Number(s.bid)) ? Number(s.bid) : undefined,
          ask: Number.isFinite(Number(s.ask)) ? Number(s.ask) : undefined,
          spread: Number.isFinite(Number(s.spread)) ? Number(s.spread) : undefined,
          available: s.available !== false,
        };
      });
    return mapped;
  } catch {
    return [];
  }
}

export function getBiQuoteChartCatalogue(): ChartInstrumentSpec[] {
  const out: ChartInstrumentSpec[] = [];
  for (const entry of Object.values(BIQUOTE_INSTRUMENT_MAP)) {
    if (!entry.supportsBiQuote || entry.category === 'SYNTHETIC' || !entry.biquoteSymbol) continue;
    const sym = entry.biquoteSymbol.toUpperCase();
    let category: ChartSymbolCategory;
    let digits = 5;
    let pipPosition = 4;
    let lotSize = 100000;
    let baseAsset = sym.slice(0, 3);
    let quoteAsset = 'USD';

    if (entry.category === 'FOREX') {
      category = MAJOR_FOREX_SET.has(sym) ? 'Forex - Major' : 'Forex - Minor & Cross';
      quoteAsset = sym.slice(3, 6);
      if (sym.includes('JPY')) {
        digits = 3;
        pipPosition = 2;
      }
    } else if (entry.category === 'METALS') {
      category = 'Metals';
      digits = sym === 'XAUUSD' ? 2 : 3;
      pipPosition = sym === 'XAUUSD' ? 1 : 2;
      lotSize = sym === 'XAUUSD' ? 100 : 5000;
    } else if (entry.category === 'COMMODITIES') {
      category = 'Commodities';
      digits = 2;
      pipPosition = 1;
      lotSize = 1000;
      baseAsset = sym;
    } else if (entry.category === 'CRYPTO') {
      category = 'Cryptocurrency';
      digits = sym === 'BTCUSD' || sym === 'ETHUSD' ? 2 : 4;
      pipPosition = sym === 'BTCUSD' || sym === 'ETHUSD' ? 1 : 3;
      lotSize = 1;
    } else {
      category = 'Indices';
      digits = 2;
      pipPosition = 1;
      lotSize = 1;
      baseAsset = sym;
    }

    out.push({
      symbol: sym,
      displayName: entry.displaySymbol,
      description: entry.note || DESCRIPTIONS_FALLBACK[sym] || entry.displaySymbol,
      category,
      digits,
      pipPosition,
      lotSize,
      minVolume: 1000,
      stepVolume: 1000,
      baseAsset,
      quoteAsset,
      available: true,
    });
  }
  return out;
}

export function groupChartInstrumentsByCategory(
  instruments: ChartInstrumentSpec[],
  query: string
): Array<{ category: ChartSymbolCategory; items: ChartInstrumentSpec[] }> {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? instruments.filter(
        (item) =>
          item.symbol.toLowerCase().includes(q) ||
          item.displayName.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
      )
    : instruments;

  const grouped: Array<{ category: ChartSymbolCategory; items: ChartInstrumentSpec[] }> = [];
  for (const cat of CHART_SYMBOL_CATEGORIES) {
    const items = filtered.filter((i) => i.category === cat);
    if (items.length > 0) {
      grouped.push({ category: cat, items });
    }
  }
  return grouped;
}
