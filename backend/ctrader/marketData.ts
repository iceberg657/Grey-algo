import { Request, Response } from 'express';
import { CTraderWSClient, CTRADER_PAYLOAD, CTRADER_TRENDBAR_PERIOD, getPeriodApproxMs } from './wsClient.js';
import { ctraderSessionPool, type CTraderSessionCredentials, type PooledLiveSubscriptionHandle } from './sessionPool.js';
import { cachedSingleFlight, clearCachePrefix } from '../utils/trafficController.js';
import {
  clearExpiredCTraderTokenMark,
  getEffectiveCTraderToken,
  isCTraderTokenExpiredError,
  isKnownExpiredCTraderToken,
  markCTraderTokenExpired,
  tryRecoverCTraderAccessToken,
} from './refresh.js';

export type CanonicalSymbolCategory =
  | 'Forex - Major'
  | 'Forex - Minor & Cross'
  | 'Metals'
  | 'Indices'
  | 'Commodities'
  | 'Cryptocurrency';

const MAJOR_FX_SET = new Set([
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'USDCHF',
  'USDCAD',
  'AUDUSD',
  'NZDUSD',
]);

const FIAT_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD',
  'SGD', 'HKD', 'NOK', 'SEK', 'DKK', 'PLN', 'CZK', 'HUF',
  'TRY', 'ZAR', 'MXN', 'CNH', 'CNY', 'RON', 'BGN', 'THB', 'ILS',
]);

const METAL_TOKENS = new Set(['XAU', 'XAG', 'XPT', 'XPD', 'GOLD', 'SILVER', 'PLATINUM', 'PALLADIUM']);
const CRYPTO_TOKENS = new Set([
  'BTC', 'ETH', 'LTC', 'XRP', 'SOL', 'BNB', 'ADA', 'DOGE', 'DOT', 'AVAX',
  'LINK', 'UNI', 'BCH', 'MATIC', 'POL', 'TRX', 'TON', 'SHIB', 'XLM', 'ATOM',
]);
const COMMODITY_KEYWORDS = [
  'OIL', 'WTI', 'BRENT', 'USOIL', 'UKOIL', 'XTI', 'XBR', 'NGAS', 'XNG',
  'NAT', 'GAS', 'COPPER', 'COCOA', 'COFFEE', 'CORN', 'COTTON', 'SUGAR', 'WHEAT', 'SOY',
];
const INDEX_KEYWORDS = [
  'US30', 'DJ30', 'WS30', 'DOW', 'US500', 'SPX', 'SP500', 'NAS100', 'USTEC', 'NDX', 'NQ100',
  'US100', 'TECH100', 'GER40', 'DE40', 'DE30', 'DAX', 'UK100', 'FTSE', 'FR40', 'CAC',
  'JP225', 'NIKKEI', 'N225', 'AUS200', 'ASX200', 'HK50', 'HSI', 'EU50', 'STOXX', 'ES35',
  'IBEX', 'IT40', 'CH20', 'NL25', 'CN50', 'CHINA50', 'USDX', 'DXY', 'VIX', 'RUS2000', 'US2000',
];
const DERIV_SYNTHETIC_PATTERNS = [
  /^BOOM\s*\d+/i,
  /^CRASH\s*\d+/i,
  /^VOLATILITY/i,
  /^1HZ\d+V$/i,
  /^R_\d+$/i,
  /^JDM\d+$/i,
  /^JUMP\s*\d+/i,
  /^STEP\s*INDEX/i,
  /^STP$/i,
  /^RB_\d+$/i,
  /^RANGE\s*\d+/i,
];

const standardToCommonAliases: Record<string, string[]> = {
  US100: ['US100', 'NAS100', 'USTEC', 'US TECH 100', 'NQ100', 'NDX', 'TECH100', 'TECH 100', 'US TECH', 'NASDAQ'],
  NAS100: ['NAS100', 'USTEC', 'US100', 'US TECH 100', 'NQ100', 'NDX', 'TECH100', 'NASDAQ'],
  USTEC: ['USTEC', 'NAS100', 'US100', 'NDX', 'TECH100'],
  US30: ['US30', 'DJ30', 'WS30', 'DOW', 'WALL ST 30', 'DOW JONES', 'WALLSTREET30'],
  US500: ['US500', 'SPX500', 'SP500', 'S&P 500', 'S&P500', 'SPX'],
  SPX500: ['SPX500', 'US500', 'SP500', 'SPX'],
  GER40: ['GER40', 'DE40', 'DAX40', 'DAX', 'DE30', 'GERMANY 40', 'GERMANY40'],
  DE40: ['DE40', 'GER40', 'DAX40', 'DAX', 'DE30'],
  UK100: ['UK100', 'FTSE100', 'FTSE', 'UK 100'],
  JP225: ['JP225', 'JPN225', 'N225', 'NIKKEI225', 'NI225'],
  AUS200: ['AUS200', 'ASX200', 'SPI200', 'AU200'],
  XAUUSD: ['XAUUSD', 'GOLD', 'XAU', 'GOLDUSD'],
  XAGUSD: ['XAGUSD', 'SILVER', 'XAG', 'SILVERUSD'],
  USOIL: ['USOIL', 'WTI', 'XTIUSD', 'USOIL.CASH', 'CRUDEOIL'],
  UKOIL: ['UKOIL', 'BRENT', 'XBRUSD', 'UKOIL.CASH'],
  NGAS: ['NGAS', 'XNGUSD', 'NATGAS', 'NATURAL GAS'],
  BTCUSD: ['BTCUSD', 'BITCOIN', 'BTC/USD'],
  ETHUSD: ['ETHUSD', 'ETHEREUM', 'ETH/USD'],
};

export function isDerivSyntheticName(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  return DERIV_SYNTHETIC_PATTERNS.some((rx) => rx.test(s));
}

export function normalizeLookupName(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/\//g, '')
    .replace(/\.(CASH|CFD|PRO|ECN|RAW|M|C)$/i, '');
}

export const resolveSymbolFuzzy = (symbol: string, symbolsArray: any[]) => {
  if (!symbol || !Array.isArray(symbolsArray) || symbolsArray.length === 0) return null;
  if (isDerivSyntheticName(symbol)) return null;

  const exact = symbolsArray.find((s: any) => s.symbolName === symbol);
  if (exact) return exact;

  const upperSymbol = symbol.toUpperCase().trim();
  const stripped = normalizeLookupName(symbol);
  const aliases = [
    upperSymbol,
    stripped,
    ...(standardToCommonAliases[upperSymbol] || []),
    ...(standardToCommonAliases[stripped] || []),
  ];
  const uniqueTerms = Array.from(new Set(aliases.filter(Boolean)));

  for (const term of uniqueTerms) {
    const m = symbolsArray.find((s: any) => s.symbolName?.toUpperCase() === term);
    if (m) return m;
  }

  for (const term of uniqueTerms) {
    const m = symbolsArray.find((s: any) => normalizeLookupName(s.symbolName || '') === normalizeLookupName(term));
    if (m) return m;
  }

  for (const term of uniqueTerms) {
    const normTerm = normalizeLookupName(term);
    if (normTerm.length < 3) continue;
    const m = symbolsArray.find((s: any) => {
      const n = normalizeLookupName(s.symbolName || '');
      return n.startsWith(normTerm) || n.includes(normTerm);
    });
    if (m) return m;
  }

  return null;
};

export function decodeCTraderPrice(rawInt: number | string | undefined | null, digits: number = 5): number {
  const num = Number(rawInt);
  if (!Number.isFinite(num)) return NaN;
  const safeDigits = Math.min(8, Math.max(0, Number.isFinite(digits) ? digits : 5));
  return Number((num / 100000).toFixed(safeDigits));
}

export function classifyCTraderSymbol(
  sym: any,
  assetById: Map<number, any>,
  categoryById: Map<number, any>
): { category: CanonicalSymbolCategory; baseAsset: string; quoteAsset: string } | null {
  const rawName = String(sym.symbolName || '').trim();
  if (!rawName || isDerivSyntheticName(rawName)) return null;

  const baseName = String(assetById.get(sym.baseAssetId)?.name || '').toUpperCase();
  const quoteName = String(assetById.get(sym.quoteAssetId)?.name || '').toUpperCase();
  const catName = String(categoryById.get(sym.symbolCategoryId)?.name || '').toUpperCase();
  const desc = String(sym.description || '').toUpperCase();
  const norm = normalizeLookupName(rawName);

  // 1. Metals
  if (
    METAL_TOKENS.has(baseName) ||
    norm.startsWith('XAU') ||
    norm.startsWith('XAG') ||
    norm.startsWith('XPT') ||
    norm.startsWith('XPD') ||
    catName.includes('METAL') ||
    desc.includes('GOLD SPOT') ||
    desc.includes('SILVER SPOT')
  ) {
    return { category: 'Metals', baseAsset: baseName || norm.slice(0, 3), quoteAsset: quoteName || 'USD' };
  }

  // 2. Cryptocurrency
  if (
    CRYPTO_TOKENS.has(baseName) ||
    CRYPTO_TOKENS.has(norm.slice(0, 3)) ||
    CRYPTO_TOKENS.has(norm.slice(0, 4)) ||
    catName.includes('CRYPTO')
  ) {
    return { category: 'Cryptocurrency', baseAsset: baseName || norm.slice(0, 3), quoteAsset: quoteName || 'USD' };
  }

  // 3. Commodities (Energy / Softs)
  if (
    COMMODITY_KEYWORDS.some((kw) => norm.includes(kw) || baseName.includes(kw) || desc.includes(kw)) ||
    catName.includes('COMMODIT') ||
    catName.includes('ENERGY') ||
    catName.includes('OIL')
  ) {
    return { category: 'Commodities', baseAsset: baseName || rawName, quoteAsset: quoteName || 'USD' };
  }

  // 4. Indices
  if (
    INDEX_KEYWORDS.some((kw) => norm.includes(kw) || baseName === kw) ||
    catName.includes('INDICE') ||
    catName.includes('INDEX')
  ) {
    return { category: 'Indices', baseAsset: baseName || rawName, quoteAsset: quoteName || 'USD' };
  }

  // 5. Forex Majors & Minor/Cross
  const sixChar = norm.slice(0, 6);
  const looksLikeFx =
    (FIAT_CURRENCIES.has(baseName) && FIAT_CURRENCIES.has(quoteName)) ||
    (sixChar.length === 6 &&
      FIAT_CURRENCIES.has(sixChar.slice(0, 3)) &&
      FIAT_CURRENCIES.has(sixChar.slice(3, 6)) &&
      catName.includes('FOREX')) ||
    (sixChar.length === 6 &&
      FIAT_CURRENCIES.has(sixChar.slice(0, 3)) &&
      FIAT_CURRENCIES.has(sixChar.slice(3, 6)) &&
      !catName.includes('STOCK') &&
      !catName.includes('EQUIT') &&
      !catName.includes('SHARE'));

  if (looksLikeFx) {
    const fxCode =
      baseName && quoteName && baseName.length === 3 && quoteName.length === 3
        ? `${baseName}${quoteName}`
        : sixChar;
    return {
      category: MAJOR_FX_SET.has(fxCode) ? 'Forex - Major' : 'Forex - Minor & Cross',
      baseAsset: baseName || sixChar.slice(0, 3),
      quoteAsset: quoteName || sixChar.slice(3, 6),
    };
  }

  return null;
}

const envCache = new Map<number, 'live' | 'demo'>();

async function detectAccountEnvironment(
  clientId: string,
  clientSecret: string,
  token: string,
  accountId: number
): Promise<'live' | 'demo' | null> {
  return cachedSingleFlight(
    `ctrader:envDetect:${accountId}`,
    300000,
    900000,
    async () => {
      for (const host of ['live.ctraderapi.com', 'demo.ctraderapi.com'] as const) {
        const wsClient = new CTraderWSClient({ host, port: 5036, timeoutMs: 4500 });
        try {
          await wsClient.connect();
          await wsClient.authenticateApp(clientId, clientSecret);
          const accounts = await wsClient.getAccountsByToken(token);
          await wsClient.close();
          const matching = accounts.find((acc: any) => Number(acc.ctidTraderAccountId) === accountId);
          if (matching) {
            return matching.isLive ? 'live' : 'demo';
          }
        } catch (err: any) {
          try {
            await wsClient.close();
          } catch (_) {}
          if (isCTraderTokenExpiredError(err)) {
            throw err;
          }
        }
      }
      return null;
    },
    { isValid: (v) => v !== null }
  );
}

export async function getOrDetectEnvironment(
  clientId: string,
  clientSecret: string,
  token: string,
  accountId: number,
  queryEnv?: string
): Promise<'live' | 'demo'> {
  const normalizedEnv = queryEnv ? queryEnv.toLowerCase().trim() : '';
  if (normalizedEnv === 'live' || normalizedEnv === 'demo') {
    const env = normalizedEnv as 'live' | 'demo';
    envCache.set(accountId, env);
    return env;
  }

  if (envCache.has(accountId)) {
    return envCache.get(accountId)!;
  }

  const detected = await detectAccountEnvironment(clientId, clientSecret, token, accountId);
  if (detected) {
    envCache.set(accountId, detected);
    return detected;
  }

  const fallbackEnv = 'demo';
  envCache.set(accountId, fallbackEnv);
  return fallbackEnv;
}

export interface ResolvedCTraderAuth {
  ok: true;
  creds: CTraderSessionCredentials;
  environment: 'live' | 'demo';
  usingSystemToken: boolean;
  refreshToken?: string;
}

export type ResolveCTraderAuthResult =
  | ResolvedCTraderAuth
  | { ok: false; status: number; error: string; tokenExpired?: boolean; needsAuth?: boolean };

export async function resolveCredentialsFromParams(params: {
  authHeader?: string;
  queryToken?: string;
  queryAccountId?: string;
  queryEnvironment?: string;
  queryClientId?: string;
  queryClientSecret?: string;
  refreshToken?: string;
}): Promise<ResolveCTraderAuthResult> {
  let rawToken = params.authHeader?.startsWith('Bearer ')
    ? params.authHeader.slice(7).trim()
    : params.authHeader?.trim();
  if (!rawToken) rawToken = params.queryToken?.trim();
  const usingSystemToken = !rawToken;
  if (!rawToken) rawToken = process.env.CTRADER_ACCESS_TOKEN;

  if (!rawToken) {
    return { ok: false, status: 401, needsAuth: true, error: 'Missing cTrader access token. Authorize cTrader in Settings.' };
  }

  const clientId = params.queryClientId?.trim() || process.env.CTRADER_CLIENT_ID;
  const clientSecret = params.queryClientSecret?.trim() || process.env.CTRADER_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return { ok: false, status: 400, error: 'cTrader Client ID and Secret are not configured.' };
  }

  const accountIdRaw = params.queryAccountId?.trim() || process.env.CTRADER_ACCOUNT_ID;
  if (!accountIdRaw) {
    return { ok: false, status: 400, error: 'cTrader Account ID is not selected. Select an account in Settings.' };
  }

  const accountId = parseInt(accountIdRaw, 10);
  if (!Number.isFinite(accountId) || accountId <= 0) {
    return { ok: false, status: 400, error: 'Invalid cTrader Account ID.' };
  }

  const effective = getEffectiveCTraderToken(rawToken, usingSystemToken);
  let token = effective.token;
  let refreshToken = params.refreshToken?.trim() || (usingSystemToken ? process.env.CTRADER_REFRESH_TOKEN?.trim() : undefined);

  if (isKnownExpiredCTraderToken(token)) {
    const recovered = await tryRecoverCTraderAccessToken({
      expiredAccessToken: token,
      refreshToken,
      clientId,
      clientSecret,
      usingSystemToken,
    });
    if (recovered?.accessToken) {
      token = recovered.accessToken;
      refreshToken = recovered.refreshToken;
    } else {
      return {
        ok: false,
        status: 401,
        needsAuth: true,
        tokenExpired: true,
        error: 'cTrader access token expired. Please re-authorize cTrader in Settings or switch to BiQuote.',
      };
    }
  }

  let environment: 'live' | 'demo';
  try {
    environment = await getOrDetectEnvironment(clientId, clientSecret, token, accountId, params.queryEnvironment);
  } catch (err: any) {
    if (isCTraderTokenExpiredError(err)) {
      const recovered = await tryRecoverCTraderAccessToken({
        expiredAccessToken: token,
        refreshToken,
        clientId,
        clientSecret,
        usingSystemToken,
      });
      if (recovered?.accessToken) {
        token = recovered.accessToken;
        refreshToken = recovered.refreshToken;
        environment = await getOrDetectEnvironment(clientId, clientSecret, token, accountId, params.queryEnvironment);
      } else {
        markCTraderTokenExpired(token, err?.message);
        return {
          ok: false,
          status: 401,
          needsAuth: true,
          tokenExpired: true,
          error: 'cTrader access token expired. Please re-authorize cTrader in Settings or switch to BiQuote.',
        };
      }
    } else {
      environment = 'demo';
    }
  }

  const host = environment === 'live' ? 'live.ctraderapi.com' : 'demo.ctraderapi.com';

  return {
    ok: true,
    environment,
    usingSystemToken,
    refreshToken,
    creds: {
      host,
      accountId,
      accessToken: token,
      clientId,
      clientSecret,
    },
  };
}

async function runWithCTraderRecovery<T>(
  authRes: ResolvedCTraderAuth,
  operation: (creds: CTraderSessionCredentials) => Promise<T>
): Promise<{ result: T; refreshedCreds?: CTraderSessionCredentials; refreshedTokens?: { accessToken: string; refreshToken: string; expiresIn: number } }> {
  try {
    const result = await operation(authRes.creds);
    clearExpiredCTraderTokenMark(authRes.creds.accessToken);
    return { result };
  } catch (err: any) {
    if (!isCTraderTokenExpiredError(err)) {
      throw err;
    }

    await ctraderSessionPool.invalidateToken(authRes.creds.accessToken);
    clearCachePrefix(`ctrader:symbolsBundle:${authRes.creds.host}:${authRes.creds.accountId}`);

    const recovered = await tryRecoverCTraderAccessToken({
      expiredAccessToken: authRes.creds.accessToken,
      refreshToken: authRes.refreshToken,
      clientId: authRes.creds.clientId,
      clientSecret: authRes.creds.clientSecret,
      usingSystemToken: authRes.usingSystemToken,
    });

    if (!recovered?.accessToken) {
      markCTraderTokenExpired(authRes.creds.accessToken, err?.message);
      throw err;
    }

    const nextCreds: CTraderSessionCredentials = {
      ...authRes.creds,
      accessToken: recovered.accessToken,
    };
    const result = await operation(nextCreds);
    return {
      result,
      refreshedCreds: nextCreds,
      refreshedTokens: {
        accessToken: recovered.accessToken,
        refreshToken: recovered.refreshToken,
        expiresIn: recovered.expiresIn,
      },
    };
  }
}

export interface EnrichedCTraderSymbol {
  symbolId: number;
  symbolName: string;
  description: string;
  category: CanonicalSymbolCategory;
  digits: number;
  pipPosition: number;
  lotSize: number;
  minVolume: number;
  maxVolume: number;
  stepVolume: number;
  baseAsset: string;
  quoteAsset: string;
  enabled: boolean;
}

export interface AccountSymbolsBundle {
  accountId: number;
  environment: 'live' | 'demo';
  accountBalance: number | null;
  accountCurrency: string;
  leverageInCents: number | null;
  symbols: EnrichedCTraderSymbol[];
  rawSymbols: any[];
}

export async function getAccountSymbolsBundle(
  creds: CTraderSessionCredentials,
  environment: 'live' | 'demo'
): Promise<AccountSymbolsBundle> {
  return cachedSingleFlight(
    `ctrader:symbolsBundle:${creds.host}:${creds.accountId}`,
    5 * 60 * 1000,
    15 * 60 * 1000,
    async () => {
      const session = ctraderSessionPool.getSession(creds);
      return session.runRequest(async (wsClient) => {
        const [rawSymbols, assets, categories, traderInfo] = await Promise.all([
          wsClient.getSymbols(creds.accountId, false),
          wsClient.getAssets(creds.accountId).catch(() => []),
          wsClient.getSymbolCategories(creds.accountId).catch(() => []),
          wsClient.getTraderInfo(creds.accountId).catch(() => null),
        ]);

        const assetById = new Map<number, any>();
        for (const a of assets) assetById.set(Number(a.assetId), a);

        const categoryById = new Map<number, any>();
        for (const c of categories) categoryById.set(Number(c.id), c);

        // Classify enabled non-synthetic symbols first
        const candidateList: Array<{
          raw: any;
          classified: NonNullable<ReturnType<typeof classifyCTraderSymbol>>;
        }> = [];
        for (const sym of rawSymbols) {
          if (sym.enabled === false) continue;
          const classified = classifyCTraderSymbol(sym, assetById, categoryById);
          if (!classified) continue;
          candidateList.push({ raw: sym, classified });
        }

        // Fetch full contract specs via SYMBOL_BY_ID_REQ in batches (up to 600 relevant symbols)
        const fullSpecMap = new Map<number, any>();
        const idsToFetch = candidateList.slice(0, 600).map((c) => Number(c.raw.symbolId));
        for (let i = 0; i < idsToFetch.length; i += 200) {
          const chunk = idsToFetch.slice(i, i + 200);
          try {
            const specs = await wsClient.getSymbolsById(creds.accountId, chunk);
            for (const sp of specs) {
              fullSpecMap.set(Number(sp.symbolId), sp);
            }
          } catch (specErr: any) {
            console.warn('[cTrader] Batch SYMBOL_BY_ID_REQ notice:', specErr?.message || specErr);
          }
        }

        const symbols: EnrichedCTraderSymbol[] = candidateList.map(({ raw, classified }) => {
          const full = fullSpecMap.get(Number(raw.symbolId)) || {};
          const fallbackDigits =
            classified.category === 'Indices'
              ? 2
              : classified.category === 'Metals' && classified.baseAsset === 'XAU'
                ? 2
                : String(raw.symbolName || '').toUpperCase().includes('JPY')
                  ? 3
                  : 5;
          const digits = Number.isFinite(Number(full.digits)) ? Number(full.digits) : fallbackDigits;
          const pipPosition = Number.isFinite(Number(full.pipPosition))
            ? Number(full.pipPosition)
            : Math.max(0, digits - 1);

          return {
            symbolId: Number(raw.symbolId),
            symbolName: String(raw.symbolName),
            description: String(raw.description || raw.symbolName),
            category: classified.category,
            digits,
            pipPosition,
            lotSize: Number(full.lotSize || 100000),
            minVolume: Number(full.minVolume || 1000),
            maxVolume: Number(full.maxVolume || 10000000),
            stepVolume: Number(full.stepVolume || 1000),
            baseAsset: classified.baseAsset,
            quoteAsset: classified.quoteAsset,
            enabled: raw.enabled !== false,
          };
        });

        let accountBalance: number | null = null;
        let accountCurrency = 'USD';
        let leverageInCents: number | null = null;
        if (traderInfo) {
          const moneyDigits = Number.isFinite(Number(traderInfo.moneyDigits)) ? Number(traderInfo.moneyDigits) : 2;
          if (traderInfo.balance !== undefined && traderInfo.balance !== null) {
            accountBalance = Number(traderInfo.balance) / Math.pow(10, moneyDigits);
          }
          const depositAsset = assetById.get(Number(traderInfo.depositAssetId));
          if (depositAsset?.name) accountCurrency = String(depositAsset.name).toUpperCase();
          if (traderInfo.leverageInCents !== undefined) leverageInCents = Number(traderInfo.leverageInCents);
        }

        // Attach digits to rawSymbols for quick lookups elsewhere
        const enrichedRaw = rawSymbols.map((r: any) => {
          const full = fullSpecMap.get(Number(r.symbolId));
          return full ? { ...r, ...full } : r;
        });

        return {
          accountId: creds.accountId,
          environment,
          accountBalance,
          accountCurrency,
          leverageInCents,
          symbols,
          rawSymbols: enrichedRaw,
        };
      });
    },
    { isValid: (b) => Array.isArray(b?.symbols) && b.symbols.length > 0 }
  );
}

/**
 * GET /api/ctrader/symbols
 * Dynamically returns authorized broker's categorized instrument catalogue + contract specs + account currency/balance.
 */
export const ctraderSymbolsHandler = async (req: Request, res: Response) => {
  const authRes = await resolveCredentialsFromParams({
    authHeader: req.headers.authorization,
    queryToken: req.query.token as string,
    queryAccountId: req.query.accountId as string,
    queryEnvironment: req.query.environment as string,
    queryClientId: req.query.clientId as string,
    queryClientSecret: req.query.clientSecret as string,
    refreshToken: (req.headers['x-ctrader-refresh-token'] as string) || (req.query.refreshToken as string),
  });

  if (authRes.ok === false) {
    return res.status(authRes.status).json({
      connected: false,
      needsAuth: Boolean(authRes.needsAuth),
      tokenExpired: Boolean(authRes.tokenExpired),
      error: authRes.error,
      symbols: [],
    });
  }

  try {
    const { result: bundle, refreshedTokens } = await runWithCTraderRecovery(authRes, (creds) =>
      getAccountSymbolsBundle(creds, authRes.environment)
    );
    return res.json({
      connected: true,
      accountId: bundle.accountId,
      environment: bundle.environment,
      accountBalance: bundle.accountBalance,
      accountCurrency: bundle.accountCurrency,
      leverageInCents: bundle.leverageInCents,
      totalCount: bundle.symbols.length,
      symbols: bundle.symbols,
      ...(refreshedTokens ? { refreshedTokens } : {}),
    });
  } catch (err: any) {
    const expired = isCTraderTokenExpiredError(err);
    if (!expired) {
      console.warn('[cTrader] Symbols discovery error:', err?.message || err);
    }
    return res.status(expired ? 401 : 502).json({
      connected: false,
      needsAuth: expired,
      tokenExpired: expired,
      error: expired
        ? 'cTrader access token expired. Please re-authorize cTrader in Settings.'
        : err?.message || 'Failed to discover symbols from cTrader account.',
      symbols: [],
    });
  }
};

function mapPeriodString(periodRaw: string): { periodEnum: number; resampleHours?: number; granSec: number } {
  const key = String(periodRaw || '15m').trim();
  const map: Record<string, { periodEnum: number; granSec: number; resampleHours?: number }> = {
    '1m': { periodEnum: CTRADER_TRENDBAR_PERIOD.M1, granSec: 60 },
    M1: { periodEnum: CTRADER_TRENDBAR_PERIOD.M1, granSec: 60 },
    '3m': { periodEnum: CTRADER_TRENDBAR_PERIOD.M3, granSec: 180 },
    M3: { periodEnum: CTRADER_TRENDBAR_PERIOD.M3, granSec: 180 },
    '5m': { periodEnum: CTRADER_TRENDBAR_PERIOD.M5, granSec: 300 },
    M5: { periodEnum: CTRADER_TRENDBAR_PERIOD.M5, granSec: 300 },
    '15m': { periodEnum: CTRADER_TRENDBAR_PERIOD.M15, granSec: 900 },
    M15: { periodEnum: CTRADER_TRENDBAR_PERIOD.M15, granSec: 900 },
    '30m': { periodEnum: CTRADER_TRENDBAR_PERIOD.M30, granSec: 1800 },
    M30: { periodEnum: CTRADER_TRENDBAR_PERIOD.M30, granSec: 1800 },
    '1H': { periodEnum: CTRADER_TRENDBAR_PERIOD.H1, granSec: 3600 },
    H1: { periodEnum: CTRADER_TRENDBAR_PERIOD.H1, granSec: 3600 },
    '2H': { periodEnum: CTRADER_TRENDBAR_PERIOD.H1, granSec: 7200, resampleHours: 2 },
    H2: { periodEnum: CTRADER_TRENDBAR_PERIOD.H1, granSec: 7200, resampleHours: 2 },
    '4H': { periodEnum: CTRADER_TRENDBAR_PERIOD.H4, granSec: 14400 },
    H4: { periodEnum: CTRADER_TRENDBAR_PERIOD.H4, granSec: 14400 },
    '1D': { periodEnum: CTRADER_TRENDBAR_PERIOD.D1, granSec: 86400 },
    D1: { periodEnum: CTRADER_TRENDBAR_PERIOD.D1, granSec: 86400 },
    '1W': { periodEnum: CTRADER_TRENDBAR_PERIOD.W1, granSec: 604800 },
    W1: { periodEnum: CTRADER_TRENDBAR_PERIOD.W1, granSec: 604800 },
  };
  return map[key] || map[key.toUpperCase()] || { periodEnum: CTRADER_TRENDBAR_PERIOD.M15, granSec: 900 };
}

function decodeRawTrendbar(b: any, digits: number) {
  const lowRaw = Number(b.low || 0);
  const low = decodeCTraderPrice(lowRaw, digits);
  const open = decodeCTraderPrice(lowRaw + Number(b.deltaOpen || 0), digits);
  const close = decodeCTraderPrice(lowRaw + Number(b.deltaClose || 0), digits);
  const high = decodeCTraderPrice(lowRaw + Number(b.deltaHigh || 0), digits);
  const epoch = Number(b.utcTimestampInMinutes || 0) * 60;
  return {
    epoch,
    open,
    high: Math.max(high, open, close),
    low: Math.min(low, open, close),
    close,
    volume: Number(b.volume || 0),
  };
}

function resampleTwoHourCandles(h1Candles: Array<{ epoch: number; open: number; high: number; low: number; close: number; volume: number }>) {
  const buckets = new Map<number, { epoch: number; open: number; high: number; low: number; close: number; volume: number }>();
  for (const c of h1Candles) {
    const bucketEpoch = Math.floor(c.epoch / 7200) * 7200;
    const existing = buckets.get(bucketEpoch);
    if (!existing) {
      buckets.set(bucketEpoch, { ...c, epoch: bucketEpoch });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.epoch - b.epoch);
}

/**
 * GET /api/ctrader/trendbars
 * Supports 6+ months historical pagination via fromTimestamp/toTimestamp/months/count.
 */
export const ctraderTrendbarsHandler = async (req: Request, res: Response) => {
  const authRes = await resolveCredentialsFromParams({
    authHeader: req.headers.authorization,
    queryToken: req.query.token as string,
    queryAccountId: req.query.accountId as string,
    queryEnvironment: req.query.environment as string,
    queryClientId: req.query.clientId as string,
    queryClientSecret: req.query.clientSecret as string,
    refreshToken: (req.headers['x-ctrader-refresh-token'] as string) || (req.query.refreshToken as string),
  });

  if (authRes.ok === false) {
    return res.status(authRes.status).json({
      error: authRes.error,
      needsAuth: Boolean(authRes.needsAuth),
      tokenExpired: Boolean(authRes.tokenExpired),
      candles: [],
    });
  }

  const symbol = String(req.query.symbol || '').trim();
  const period = String(req.query.period || '15m').trim();
  if (!symbol) {
    return res.status(400).json({ error: 'Missing required parameter: symbol', candles: [] });
  }
  if (isDerivSyntheticName(symbol)) {
    return res.status(404).json({ error: `${symbol} is a Deriv synthetic index and is unavailable on cTrader.`, candles: [] });
  }

  const { periodEnum, resampleHours, granSec } = mapPeriodString(period);
  const reqToMs = req.query.toTimestamp ? Number(req.query.toTimestamp) : Date.now();
  const reqFromMs = req.query.fromTimestamp ? Number(req.query.fromTimestamp) : undefined;
  const reqMonths = req.query.months ? Math.min(24, Math.max(1, Number(req.query.months))) : undefined;
  const reqCount = req.query.count ? Math.min(25000, Math.max(10, Number(req.query.count))) : undefined;

  // Determine default historical lookback window (6+ months cleanly for >=15m, responsive initial window + pagination for 1m-5m)
  const SIX_MONTHS_MS = 185 * 86400_000;
  let targetFromMs: number;
  if (reqFromMs && Number.isFinite(reqFromMs)) {
    targetFromMs = reqFromMs;
  } else if (reqMonths) {
    targetFromMs = reqToMs - reqMonths * 31 * 86400_000;
  } else if (reqCount) {
    // Account for weekend market closures (~1.45x multiplier)
    targetFromMs = reqToMs - reqCount * granSec * 1000 * 1.48;
  } else {
    if (granSec >= 900) {
      targetFromMs = reqToMs - SIX_MONTHS_MS;
    } else if (granSec === 300) {
      targetFromMs = reqToMs - 30 * 86400_000;
    } else if (granSec === 180) {
      targetFromMs = reqToMs - 14 * 86400_000;
    } else {
      targetFromMs = reqToMs - 5 * 86400_000;
    }
  }

  const cacheKey = `ctrader:trendbars:${authRes.creds.host}:${authRes.creds.accountId}:${symbol}:${period}:${Math.floor(targetFromMs / 60000)}:${Math.floor(reqToMs / 60000)}:${reqCount || 'win'}`;

  try {
    const recoveredCall = await runWithCTraderRecovery(authRes, (activeCreds) =>
      cachedSingleFlight(
        cacheKey,
        8000,
        30000,
        async () => {
          const bundle = await getAccountSymbolsBundle(activeCreds, authRes.environment);
          const sym = resolveSymbolFuzzy(symbol, bundle.symbols) || resolveSymbolFuzzy(symbol, bundle.rawSymbols);
          if (!sym) {
            return { notFound: true };
          }

          const digits = Number.isFinite(Number(sym.digits)) ? Number(sym.digits) : 5;
          const session = ctraderSessionPool.getSession(activeCreds);

          // Max safe window per GET_TRENDBARS_REQ to stay comfortably below cTrader's bar/range cap
          const chunkMsByPeriod: Record<number, number> = {
            [CTRADER_TRENDBAR_PERIOD.M1]: 5 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.M3]: 12 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.M5]: 20 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.M15]: 45 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.M30]: 90 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.H1]: 190 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.H4]: 365 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.D1]: 1000 * 86400_000,
            [CTRADER_TRENDBAR_PERIOD.W1]: 2000 * 86400_000,
          };
          const chunkSpanMs = chunkMsByPeriod[periodEnum] || 45 * 86400_000;
          const maxChunks = 6;

          const barMap = new Map<number, any>();
          let cursorToMs = reqToMs;
          let hasMore = false;

          await session.runRequest(async (wsClient) => {
            for (let chunkIdx = 0; chunkIdx < maxChunks && cursorToMs > targetFromMs; chunkIdx++) {
              const chunkFromMs = Math.max(targetFromMs, cursorToMs - chunkSpanMs);
              const resp = await wsClient.getTrendbars(activeCreds.accountId, sym.symbolId, periodEnum, {
                fromTimestamp: chunkFromMs,
                toTimestamp: cursorToMs,
              });

            const rawBars = Array.isArray(resp?.trendbar) ? resp.trendbar : [];
            let minEpochInChunk = Infinity;
            for (const b of rawBars) {
              const decoded = decodeRawTrendbar(b, digits);
              if (decoded.epoch > 0) {
                barMap.set(decoded.epoch, decoded);
                if (decoded.epoch < minEpochInChunk) minEpochInChunk = decoded.epoch;
              }
            }

            hasMore = Boolean(resp?.hasMore);
            if (rawBars.length === 0 || !Number.isFinite(minEpochInChunk)) {
              break;
            }
            const nextToMs = minEpochInChunk * 1000 - 1000;
            if (nextToMs >= cursorToMs) break;
            cursorToMs = nextToMs;
          }
        });

        let candles = Array.from(barMap.values()).sort((a, b) => a.epoch - b.epoch);
        if (resampleHours === 2) {
          candles = resampleTwoHourCandles(candles);
        }
        if (reqCount && candles.length > reqCount && !reqFromMs && !reqMonths) {
          candles = candles.slice(-reqCount);
        }

        return {
          notFound: false,
          candles,
          symbol: sym.symbolName,
          symbolId: sym.symbolId,
          digits,
          pipPosition: sym.pipPosition ?? Math.max(0, digits - 1),
          lotSize: sym.lotSize ?? 100000,
          hasMore: hasMore || cursorToMs > targetFromMs,
          earliestEpoch: candles.length > 0 ? candles[0].epoch : null,
          source: 'ctrader',
          volumeAvailable: true,
        };
      }
    ));

    const result = recoveredCall.result;
    if ((result as any)?.notFound) {
      return res.status(404).json({ error: `Symbol ${symbol} not found in cTrader account.`, candles: [] });
    }
    return res.json({
      ...(result as any),
      ...(recoveredCall.refreshedTokens ? { refreshedTokens: recoveredCall.refreshedTokens } : {}),
    });
  } catch (e: any) {
    const expired = isCTraderTokenExpiredError(e);
    if (!expired) {
      console.warn('[cTrader] Trendbars error:', e?.message || e);
    }
    return res.status(expired ? 401 : 502).json({
      error: expired
        ? 'cTrader access token expired. Please re-authorize cTrader in Settings or switch to BiQuote.'
        : e?.message || 'Failed to fetch historical candles from cTrader.',
      needsAuth: expired,
      tokenExpired: expired,
      candles: [],
    });
  }
};

function decodeTickArray(rawTicks: any[], digits: number, side: 'BID' | 'ASK') {
  if (!Array.isArray(rawTicks) || rawTicks.length === 0) return [];
  const out: Array<{ timestamp: number; price: number; side: 'BID' | 'ASK' }> = [];
  let runningTs = Number(rawTicks[0].timestamp || 0);
  let runningRawTick = Number(rawTicks[0].tick || 0);

  for (let i = 0; i < rawTicks.length; i++) {
    const t = rawTicks[i];
    if (i > 0) {
      runningTs += Number(t.timestamp || 0);
      const rawVal = Number(t.tick || 0);
      if (runningRawTick > 1000 && Math.abs(rawVal) < runningRawTick * 0.25) {
        runningRawTick += rawVal;
      } else {
        runningRawTick = rawVal;
      }
    }
    out.push({
      timestamp: runningTs,
      price: decodeCTraderPrice(runningRawTick, digits),
      side,
    });
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * GET /api/ctrader/ticks
 * Fetches historical ticks via ProtoOAGetTickDataReq (2145) with delta decoding.
 */
export const ctraderTickHistoryHandler = async (req: Request, res: Response) => {
  const authRes = await resolveCredentialsFromParams({
    authHeader: req.headers.authorization,
    queryToken: req.query.token as string,
    queryAccountId: req.query.accountId as string,
    queryEnvironment: req.query.environment as string,
    queryClientId: req.query.clientId as string,
    queryClientSecret: req.query.clientSecret as string,
    refreshToken: (req.headers['x-ctrader-refresh-token'] as string) || (req.query.refreshToken as string),
  });

  if (authRes.ok === false) {
    return res.status(authRes.status).json({
      error: authRes.error,
      needsAuth: Boolean(authRes.needsAuth),
      tokenExpired: Boolean(authRes.tokenExpired),
      ticks: [],
    });
  }

  const symbol = String(req.query.symbol || '').trim();
  const typeParam = String(req.query.type || 'BID').toUpperCase();
  if (!symbol) {
    return res.status(400).json({ error: 'Missing required parameter: symbol', ticks: [] });
  }

  const toTs = req.query.toTimestamp ? Number(req.query.toTimestamp) : Date.now();
  // cTrader allows max 1 week per GET_TICK_DATA_REQ; default to 2 hours if omitted
  const MAX_SPAN_MS = 7 * 86400_000 - 60_000;
  const fromTs = req.query.fromTimestamp
    ? Math.max(toTs - MAX_SPAN_MS, Number(req.query.fromTimestamp))
    : toTs - 2 * 3600_000;

  try {
    const recoveredCall = await runWithCTraderRecovery(authRes, (activeCreds) =>
      cachedSingleFlight(
        `ctrader:ticks:${activeCreds.host}:${activeCreds.accountId}:${symbol}:${typeParam}:${Math.floor(fromTs / 10000)}:${Math.floor(toTs / 10000)}`,
        3000,
        15000,
        async () => {
          const bundle = await getAccountSymbolsBundle(activeCreds, authRes.environment);
          const sym = resolveSymbolFuzzy(symbol, bundle.symbols) || resolveSymbolFuzzy(symbol, bundle.rawSymbols);
          if (!sym) {
            return { notFound: true };
          }
          const digits = Number.isFinite(Number(sym.digits)) ? Number(sym.digits) : 5;
          const tickType = typeParam === 'ASK' ? 2 : 1;
          const side: 'BID' | 'ASK' = typeParam === 'ASK' ? 'ASK' : 'BID';
          const session = ctraderSessionPool.getSession(activeCreds);

          const resp = await session.runRequest((wsClient) =>
            wsClient.getTickData(activeCreds.accountId, sym.symbolId, tickType, fromTs, toTs)
          );
          const rawTickData = Array.isArray(resp?.tickData) ? resp.tickData : [];
          const ticks = decodeTickArray(rawTickData, digits, side);

          return {
            notFound: false,
            symbol: sym.symbolName,
            digits,
            hasMore: Boolean(resp?.hasMore),
            tickData: rawTickData,
            ticks,
          };
        }
      )
    );

    const data = recoveredCall.result;
    if ((data as any)?.notFound) {
      return res.status(404).json({ error: `Symbol ${symbol} not found in cTrader.`, ticks: [] });
    }
    return res.json({
      ...(data as any),
      ...(recoveredCall.refreshedTokens ? { refreshedTokens: recoveredCall.refreshedTokens } : {}),
    });
  } catch (e: any) {
    const expired = isCTraderTokenExpiredError(e);
    if (!expired) {
      console.warn('[cTrader] Tick history error:', e?.message || e);
    }
    return res.status(expired ? 401 : 502).json({
      error: expired
        ? 'cTrader access token expired. Please re-authorize cTrader in Settings or switch to BiQuote.'
        : e?.message || 'Failed to fetch tick history from cTrader.',
      needsAuth: expired,
      tokenExpired: expired,
      ticks: [],
    });
  }
};

/**
 * GET /api/ctrader/stream (SSE endpoint preserved for legacy consumers + enhanced with pooled session & live trendbar forwarding)
 */
export const ctraderStreamHandler = async (req: Request, res: Response) => {
  const authRes = await resolveCredentialsFromParams({
    authHeader: req.headers.authorization,
    queryToken: req.query.token as string,
    queryAccountId: req.query.accountId as string,
    queryEnvironment: req.query.environment as string,
    queryClientId: req.query.clientId as string,
    queryClientSecret: req.query.clientSecret as string,
    refreshToken: (req.headers['x-ctrader-refresh-token'] as string) || (req.query.refreshToken as string),
  });

  const symbolsStr = String(req.query.symbols || '').trim();
  if (authRes.ok === false) {
    return res.status(authRes.status).json({
      error: authRes.error,
      needsAuth: Boolean(authRes.needsAuth),
      tokenExpired: Boolean(authRes.tokenExpired),
    });
  }
  if (!symbolsStr) {
    return res.status(400).json({ error: 'Missing required parameter: symbols' });
  }

  const periodStr = req.query.period ? String(req.query.period) : '';
  const symbols = symbolsStr.split(',').map((s) => s.trim()).filter(Boolean);

  let sseStarted = false;
  const startSseHeaders = () => {
    if (sseStarted || res.headersSent) return;
    sseStarted = true;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
  };

  const safeWrite = (payload: string) => {
    if (!res.writableEnded && !res.destroyed) {
      startSseHeaders();
      res.write(payload);
    }
  };

  let heartbeatInterval: NodeJS.Timeout | null = null;
  let handle: PooledLiveSubscriptionHandle | null = null;
  let isClosed = false;

  const cleanup = async () => {
    if (isClosed) return;
    isClosed = true;
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    if (handle) {
      try {
        await handle.unsubscribe();
      } catch (_) {}
      handle = null;
    }
  };

  res.on('close', () => {
    void cleanup();
  });

  try {
    const recoveredCall = await runWithCTraderRecovery(authRes, async (activeCreds) => {
      const bundle = await getAccountSymbolsBundle(activeCreds, authRes.environment);
      const symbolIdToDetails = new Map<number, { name: string; original: string; digits: number }>();
      const validSymbolIds: number[] = [];

      for (const reqSym of symbols) {
        const sym = resolveSymbolFuzzy(reqSym, bundle.symbols) || resolveSymbolFuzzy(reqSym, bundle.rawSymbols);
        if (sym && !symbolIdToDetails.has(sym.symbolId)) {
          validSymbolIds.push(sym.symbolId);
          symbolIdToDetails.set(sym.symbolId, {
            name: sym.symbolName,
            original: reqSym,
            digits: Number.isFinite(Number(sym.digits)) ? Number(sym.digits) : 5,
          });
        }
      }

      if (validSymbolIds.length === 0) {
        return { empty: true as const };
      }

      const trendbars: Array<{ symbolId: number; period: number }> = [];
      if (periodStr) {
        const { periodEnum } = mapPeriodString(periodStr);
        for (const sid of validSymbolIds) {
          trendbars.push({ symbolId: sid, period: periodEnum });
        }
      }

      const session = ctraderSessionPool.getSession(activeCreds);
      const liveHandle = await session.subscribeLive({
        symbolIds: validSymbolIds,
        trendbars,
        onStatus: (status, err) => {
          if (isClosed) return;
          safeWrite(`data: ${JSON.stringify({ type: 'status', status, error: err })}\n\n`);
        },
        onMessage: (msg: any) => {
          if (isClosed) return;
          const pt = msg.payloadType;
          const payload = msg.payload || msg;

          if (pt === CTRADER_PAYLOAD.SPOT_EVENT) {
            const details = symbolIdToDetails.get(Number(payload.symbolId));
            if (!details) return;
            const bidDecimal = payload.bid !== undefined ? decodeCTraderPrice(payload.bid, details.digits) : null;
            const askDecimal = payload.ask !== undefined ? decodeCTraderPrice(payload.ask, details.digits) : null;

            if (bidDecimal !== null || askDecimal !== null) {
              safeWrite(
                `data: ${JSON.stringify({
                  type: 'spot',
                  data: {
                    symbol: details.original || details.name,
                    symbolName: details.name,
                    bid: payload.bid,
                    ask: payload.ask,
                    bidDecimal,
                    askDecimal,
                    timestamp: payload.timestamp || Date.now(),
                  },
                })}\n\n`
              );
            }

            if (Array.isArray(payload.trendbar) && payload.trendbar.length > 0) {
              for (const tb of payload.trendbar) {
                const decoded = decodeRawTrendbar(tb, details.digits);
                safeWrite(
                  `data: ${JSON.stringify({
                    type: 'trendbar',
                    data: {
                      symbol: details.original || details.name,
                      symbolName: details.name,
                      period: tb.period,
                      ...decoded,
                      time: decoded.epoch,
                    },
                  })}\n\n`
                );
              }
            }
          }
        },
      });
      return { empty: false as const, liveHandle };
    });

    if (recoveredCall.result.empty) {
      safeWrite(`data: ${JSON.stringify({ type: 'error', error: 'Requested symbols not found in cTrader' })}\n\n`);
      if (!res.writableEnded) res.end();
      await cleanup();
      return;
    }

    handle = recoveredCall.result.liveHandle;
    startSseHeaders();
    heartbeatInterval = setInterval(() => {
      safeWrite(': ping\n\n');
    }, 15000);
    safeWrite(`data: ${JSON.stringify({ type: 'connected', ...(recoveredCall.refreshedTokens ? { refreshedTokens: recoveredCall.refreshedTokens } : {}) })}\n\n`);
  } catch (e: any) {
    const expired = isCTraderTokenExpiredError(e);
    if (!expired) {
      console.warn('[cTrader] Stream error:', e?.message || e);
    }
    const errMessage = expired
      ? 'cTrader access token expired. Please re-authorize cTrader in Settings.'
      : e?.message || 'cTrader stream error';
    if (!res.headersSent) {
      await cleanup();
      return res.status(expired ? 401 : 502).json({
        error: errMessage,
        needsAuth: expired,
        tokenExpired: expired,
      });
    }
    safeWrite(`data: ${JSON.stringify({ type: 'error', error: errMessage, needsAuth: expired, tokenExpired: expired })}\n\n`);
    if (!res.writableEnded) res.end();
    await cleanup();
  }
};

/**
 * Attaches a persistent duplex WebSocket handler for `/ws/ctrader` clients.
 * Tokens are transmitted inside the authenticated WS JSON message, not URL query parameters.
 */
export async function handleCTraderWebSocketClient(ws: any) {
  let activeSub: PooledLiveSubscriptionHandle | null = null;
  let closed = false;

  const clearSub = async () => {
    if (activeSub) {
      try {
        await activeSub.unsubscribe();
      } catch (_) {}
      activeSub = null;
    }
  };

  ws.on('close', () => {
    closed = true;
    void clearSub();
  });

  ws.on('message', async (raw: any) => {
    if (closed) return;
    let cmd: any;
    try {
      cmd = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (cmd?.type === 'unsubscribe') {
      await clearSub();
      return;
    }

    if (cmd?.type === 'subscribe') {
      await clearSub();
      const symbol = String(cmd.symbol || '').trim();
      const periodStr = String(cmd.period || '15m').trim();
      if (!symbol) return;

      const authRes = await resolveCredentialsFromParams({
        queryToken: cmd.token,
        queryAccountId: cmd.accountId ? String(cmd.accountId) : undefined,
        queryEnvironment: cmd.environment,
        queryClientId: cmd.clientId,
        queryClientSecret: cmd.clientSecret,
        refreshToken: cmd.refreshToken,
      });

      if (authRes.ok === false) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'error',
            error: authRes.error,
            needsAuth: Boolean(authRes.needsAuth || authRes.status === 401),
            tokenExpired: Boolean(authRes.tokenExpired),
          }));
        }
        return;
      }

      try {
        const recoveredCall = await runWithCTraderRecovery(authRes, async (activeCreds) => {
          const bundle = await getAccountSymbolsBundle(activeCreds, authRes.environment);
          const sym = resolveSymbolFuzzy(symbol, bundle.symbols) || resolveSymbolFuzzy(symbol, bundle.rawSymbols);
          if (!sym) {
            return { notFound: true as const };
          }

          const digits = Number.isFinite(Number(sym.digits)) ? Number(sym.digits) : 5;
          const { periodEnum } = mapPeriodString(periodStr);
          const session = ctraderSessionPool.getSession(activeCreds);

          const sub = await session.subscribeLive({
            symbolIds: [sym.symbolId],
            trendbars: [{ symbolId: sym.symbolId, period: periodEnum }],
            onStatus: (status, err) => {
              if (!closed && ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'status', status, error: err }));
              }
            },
            onMessage: (msg: any) => {
              if (closed || ws.readyState !== 1) return;
              if (msg.payloadType !== CTRADER_PAYLOAD.SPOT_EVENT) return;
              const payload = msg.payload || msg;
              if (Number(payload.symbolId) !== sym.symbolId) return;

              const bid = payload.bid !== undefined ? decodeCTraderPrice(payload.bid, digits) : undefined;
              const ask = payload.ask !== undefined ? decodeCTraderPrice(payload.ask, digits) : undefined;
              const mid =
                bid !== undefined && ask !== undefined
                  ? Number(((bid + ask) / 2).toFixed(digits))
                  : bid ?? ask;

              if (mid !== undefined) {
                ws.send(
                  JSON.stringify({
                    type: 'spot',
                    symbol,
                    symbolName: sym.symbolName,
                    digits,
                    bid,
                    ask,
                    mid,
                    spread:
                      bid !== undefined && ask !== undefined
                        ? Number((ask - bid).toFixed(digits))
                        : undefined,
                    timestamp: Number(payload.timestamp || Date.now()),
                  })
                );
              }

              if (Array.isArray(payload.trendbar) && payload.trendbar.length > 0) {
                for (const tb of payload.trendbar) {
                  if (tb.period !== undefined && Number(tb.period) !== periodEnum) continue;
                  const decoded = decodeRawTrendbar(tb, digits);
                  ws.send(
                    JSON.stringify({
                      type: 'trendbar',
                      symbol,
                      symbolName: sym.symbolName,
                      period: periodEnum,
                      candle: {
                        time: decoded.epoch,
                        open: decoded.open,
                        high: decoded.high,
                        low: decoded.low,
                        close: decoded.close,
                        volume: decoded.volume,
                      },
                    })
                  );
                }
              }
            },
          });

          return { notFound: false as const, sym, digits, bundle, sub };
        });

        if (recoveredCall.result.notFound) {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'error', error: `Symbol ${symbol} is not supported on cTrader account.` }));
          }
          return;
        }

        activeSub = recoveredCall.result.sub;
        const { sym, digits, bundle } = recoveredCall.result;

        if (!closed && ws.readyState === 1) {
          ws.send(
            JSON.stringify({
              type: 'subscribed',
              symbol,
              symbolName: sym.symbolName,
              symbolId: sym.symbolId,
              digits,
              pipPosition: sym.pipPosition ?? Math.max(0, digits - 1),
              lotSize: sym.lotSize ?? 100000,
              accountBalance: bundle.accountBalance,
              accountCurrency: bundle.accountCurrency,
              ...(recoveredCall.refreshedTokens ? { refreshedTokens: recoveredCall.refreshedTokens } : {}),
            })
          );
        }
      } catch (err: any) {
        const expired = isCTraderTokenExpiredError(err);
        if (!closed && ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'error',
            error: expired
              ? 'cTrader access token expired. Please re-authorize cTrader in Settings.'
              : err?.message || 'cTrader subscription failed',
            needsAuth: expired,
            tokenExpired: expired,
          }));
        }
      }
    }
  });
}
