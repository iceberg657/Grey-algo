/**
 * BiQuote Explicit Instrument Mapping & Capability Registry
 *
 * Maps GreyAlpha internal/display symbols strictly to verified BiQuote symbols
 * without silent substitution. Deriv-only synthetics explicitly return
 * `supportsBiQuote: false`.
 */

export type AssetCategory =
  | 'FOREX'
  | 'METALS'
  | 'COMMODITIES'
  | 'CRYPTO'
  | 'INDICES'
  | 'SYNTHETIC';

export interface BiQuoteInstrumentMapping {
  greyAlphaSymbol: string;
  displaySymbol: string;
  biquoteSymbol: string | null;
  derivSymbol: string;
  supportsBiQuote: boolean;
  category: AssetCategory;
  note?: string;
}

/**
 * Verified canonical mappings tested directly against https://biquote.io/api/latest
 * and https://biquote.io/api/{symbol}.
 */
export const BIQUOTE_INSTRUMENT_MAP: Record<string, BiQuoteInstrumentMapping> = {
  // --- Forex Majors & Crosses ---
  EURUSD: { greyAlphaSymbol: 'EURUSD', displaySymbol: 'EUR/USD', biquoteSymbol: 'EURUSD', derivSymbol: 'frxEURUSD', supportsBiQuote: true, category: 'FOREX' },
  GBPUSD: { greyAlphaSymbol: 'GBPUSD', displaySymbol: 'GBP/USD', biquoteSymbol: 'GBPUSD', derivSymbol: 'frxGBPUSD', supportsBiQuote: true, category: 'FOREX' },
  USDJPY: { greyAlphaSymbol: 'USDJPY', displaySymbol: 'USD/JPY', biquoteSymbol: 'USDJPY', derivSymbol: 'frxUSDJPY', supportsBiQuote: true, category: 'FOREX' },
  GBPJPY: { greyAlphaSymbol: 'GBPJPY', displaySymbol: 'GBP/JPY', biquoteSymbol: 'GBPJPY', derivSymbol: 'frxGBPJPY', supportsBiQuote: true, category: 'FOREX' },
  AUDUSD: { greyAlphaSymbol: 'AUDUSD', displaySymbol: 'AUD/USD', biquoteSymbol: 'AUDUSD', derivSymbol: 'frxAUDUSD', supportsBiQuote: true, category: 'FOREX' },
  USDCAD: { greyAlphaSymbol: 'USDCAD', displaySymbol: 'USD/CAD', biquoteSymbol: 'USDCAD', derivSymbol: 'frxUSDCAD', supportsBiQuote: true, category: 'FOREX' },
  USDCHF: { greyAlphaSymbol: 'USDCHF', displaySymbol: 'USD/CHF', biquoteSymbol: 'USDCHF', derivSymbol: 'frxUSDCHF', supportsBiQuote: true, category: 'FOREX' },
  NZDUSD: { greyAlphaSymbol: 'NZDUSD', displaySymbol: 'NZD/USD', biquoteSymbol: 'NZDUSD', derivSymbol: 'frxNZDUSD', supportsBiQuote: true, category: 'FOREX' },
  EURGBP: { greyAlphaSymbol: 'EURGBP', displaySymbol: 'EUR/GBP', biquoteSymbol: 'EURGBP', derivSymbol: 'frxEURGBP', supportsBiQuote: true, category: 'FOREX' },
  EURJPY: { greyAlphaSymbol: 'EURJPY', displaySymbol: 'EUR/JPY', biquoteSymbol: 'EURJPY', derivSymbol: 'frxEURJPY', supportsBiQuote: true, category: 'FOREX' },
  EURAUD: { greyAlphaSymbol: 'EURAUD', displaySymbol: 'EUR/AUD', biquoteSymbol: 'EURAUD', derivSymbol: 'frxEURAUD', supportsBiQuote: true, category: 'FOREX' },
  EURCAD: { greyAlphaSymbol: 'EURCAD', displaySymbol: 'EUR/CAD', biquoteSymbol: 'EURCAD', derivSymbol: 'frxEURCAD', supportsBiQuote: true, category: 'FOREX' },
  EURCHF: { greyAlphaSymbol: 'EURCHF', displaySymbol: 'EUR/CHF', biquoteSymbol: 'EURCHF', derivSymbol: 'frxEURCHF', supportsBiQuote: true, category: 'FOREX' },
  EURNZD: { greyAlphaSymbol: 'EURNZD', displaySymbol: 'EUR/NZD', biquoteSymbol: 'EURNZD', derivSymbol: 'frxEURNZD', supportsBiQuote: true, category: 'FOREX' },
  GBPAUD: { greyAlphaSymbol: 'GBPAUD', displaySymbol: 'GBP/AUD', biquoteSymbol: 'GBPAUD', derivSymbol: 'frxGBPAUD', supportsBiQuote: true, category: 'FOREX' },
  GBPCAD: { greyAlphaSymbol: 'GBPCAD', displaySymbol: 'GBP/CAD', biquoteSymbol: 'GBPCAD', derivSymbol: 'frxGBPCAD', supportsBiQuote: true, category: 'FOREX' },
  GBPCHF: { greyAlphaSymbol: 'GBPCHF', displaySymbol: 'GBP/CHF', biquoteSymbol: 'GBPCHF', derivSymbol: 'frxGBPCHF', supportsBiQuote: true, category: 'FOREX' },
  GBPNZD: { greyAlphaSymbol: 'GBPNZD', displaySymbol: 'GBP/NZD', biquoteSymbol: 'GBPNZD', derivSymbol: 'frxGBPNZD', supportsBiQuote: true, category: 'FOREX' },
  NZDJPY: { greyAlphaSymbol: 'NZDJPY', displaySymbol: 'NZD/JPY', biquoteSymbol: 'NZDJPY', derivSymbol: 'frxNZDJPY', supportsBiQuote: true, category: 'FOREX' },
  NZDCAD: { greyAlphaSymbol: 'NZDCAD', displaySymbol: 'NZD/CAD', biquoteSymbol: 'NZDCAD', derivSymbol: 'frxNZDCAD', supportsBiQuote: true, category: 'FOREX' },
  NZDCHF: { greyAlphaSymbol: 'NZDCHF', displaySymbol: 'NZD/CHF', biquoteSymbol: 'NZDCHF', derivSymbol: 'frxNZDCHF', supportsBiQuote: true, category: 'FOREX' },
  AUDJPY: { greyAlphaSymbol: 'AUDJPY', displaySymbol: 'AUD/JPY', biquoteSymbol: 'AUDJPY', derivSymbol: 'frxAUDJPY', supportsBiQuote: true, category: 'FOREX' },
  AUDNZD: { greyAlphaSymbol: 'AUDNZD', displaySymbol: 'AUD/NZD', biquoteSymbol: 'AUDNZD', derivSymbol: 'frxAUDNZD', supportsBiQuote: true, category: 'FOREX' },
  AUDCAD: { greyAlphaSymbol: 'AUDCAD', displaySymbol: 'AUD/CAD', biquoteSymbol: 'AUDCAD', derivSymbol: 'frxAUDCAD', supportsBiQuote: true, category: 'FOREX' },
  AUDCHF: { greyAlphaSymbol: 'AUDCHF', displaySymbol: 'AUD/CHF', biquoteSymbol: 'AUDCHF', derivSymbol: 'frxAUDCHF', supportsBiQuote: true, category: 'FOREX' },
  CADJPY: { greyAlphaSymbol: 'CADJPY', displaySymbol: 'CAD/JPY', biquoteSymbol: 'CADJPY', derivSymbol: 'frxCADJPY', supportsBiQuote: true, category: 'FOREX' },
  CADCHF: { greyAlphaSymbol: 'CADCHF', displaySymbol: 'CAD/CHF', biquoteSymbol: 'CADCHF', derivSymbol: 'frxCADCHF', supportsBiQuote: true, category: 'FOREX' },
  CHFJPY: { greyAlphaSymbol: 'CHFJPY', displaySymbol: 'CHF/JPY', biquoteSymbol: 'CHFJPY', derivSymbol: 'frxCHFJPY', supportsBiQuote: true, category: 'FOREX' },

  // --- Metals & Commodities ---
  XAUUSD: { greyAlphaSymbol: 'XAUUSD', displaySymbol: 'XAU/USD', biquoteSymbol: 'XAUUSD', derivSymbol: 'frxXAUUSD', supportsBiQuote: true, category: 'METALS' },
  XAGUSD: { greyAlphaSymbol: 'XAGUSD', displaySymbol: 'XAG/USD', biquoteSymbol: 'XAGUSD', derivSymbol: 'frxXAGUSD', supportsBiQuote: true, category: 'METALS' },
  USOIL: { greyAlphaSymbol: 'USOIL', displaySymbol: 'WTI', biquoteSymbol: 'USOIL', derivSymbol: 'WTI', supportsBiQuote: true, category: 'COMMODITIES', note: 'BiQuote Crude Oil CFD' },
  UKOIL: { greyAlphaSymbol: 'UKOIL', displaySymbol: 'BRENT', biquoteSymbol: 'UKOIL', derivSymbol: 'BRENT', supportsBiQuote: true, category: 'COMMODITIES', note: 'BiQuote Brent Crude CFD' },

  // --- Crypto ---
  BTCUSD: { greyAlphaSymbol: 'BTCUSD', displaySymbol: 'BTC/USD', biquoteSymbol: 'BTCUSD', derivSymbol: 'cryBTCUSD', supportsBiQuote: true, category: 'CRYPTO' },
  ETHUSD: { greyAlphaSymbol: 'ETHUSD', displaySymbol: 'ETH/USD', biquoteSymbol: 'ETHUSD', derivSymbol: 'cryETHUSD', supportsBiQuote: true, category: 'CRYPTO' },
  LTCUSD: { greyAlphaSymbol: 'LTCUSD', displaySymbol: 'LTC/USD', biquoteSymbol: 'LTCUSD', derivSymbol: 'cryLTCUSD', supportsBiQuote: true, category: 'CRYPTO' },
  SOLUSD: { greyAlphaSymbol: 'SOLUSD', displaySymbol: 'SOL/USD', biquoteSymbol: 'SOLUSD', derivSymbol: 'SOLUSD', supportsBiQuote: true, category: 'CRYPTO' },
  XRPUSD: { greyAlphaSymbol: 'XRPUSD', displaySymbol: 'XRP/USD', biquoteSymbol: 'XRPUSD', derivSymbol: 'XRPUSD', supportsBiQuote: true, category: 'CRYPTO' },
  BNBUSD: { greyAlphaSymbol: 'BNBUSD', displaySymbol: 'BNB/USD', biquoteSymbol: 'BNBUSD', derivSymbol: 'BNBUSD', supportsBiQuote: true, category: 'CRYPTO' },

  // --- Indices (verified BiQuote feed names) ---
  US30: { greyAlphaSymbol: 'US30', displaySymbol: 'US30', biquoteSymbol: 'US30', derivSymbol: 'OTC_DJI', supportsBiQuote: true, category: 'INDICES', note: 'US Wall Street 30 Index' },
  NAS100: { greyAlphaSymbol: 'NAS100', displaySymbol: 'NAS100', biquoteSymbol: 'USTEC', derivSymbol: 'OTC_NDX', supportsBiQuote: true, category: 'INDICES', note: 'US Tech 100 Index (BiQuote ticker: USTEC)' },
  SPX500: { greyAlphaSymbol: 'SPX500', displaySymbol: 'SPX500', biquoteSymbol: 'US500', derivSymbol: 'OTC_SPC', supportsBiQuote: true, category: 'INDICES', note: 'US SPX 500 Index (BiQuote ticker: US500)' },
  UK100: { greyAlphaSymbol: 'UK100', displaySymbol: 'UK100', biquoteSymbol: 'UK100', derivSymbol: 'OTC_FTSE', supportsBiQuote: true, category: 'INDICES', note: 'UK 100 Index' },
  GER40: { greyAlphaSymbol: 'GER40', displaySymbol: 'GER40', biquoteSymbol: 'DE30', derivSymbol: 'OTC_GDAXI', supportsBiQuote: true, category: 'INDICES', note: 'DAX Index (BiQuote ticker: DE30)' },
  FR40: { greyAlphaSymbol: 'FR40', displaySymbol: 'FR40', biquoteSymbol: 'FR40', derivSymbol: 'OTC_FCHI', supportsBiQuote: true, category: 'INDICES' },
  JP225: { greyAlphaSymbol: 'JP225', displaySymbol: 'JP225', biquoteSymbol: 'JP225', derivSymbol: 'OTC_N225', supportsBiQuote: true, category: 'INDICES' },
  HK50: { greyAlphaSymbol: 'HK50', displaySymbol: 'HK50', biquoteSymbol: 'HK50', derivSymbol: 'OTC_HSI', supportsBiQuote: true, category: 'INDICES' },

  // --- Deriv Synthetics (Explicitly unsupported by BiQuote live feed) ---
  BOOM1000: { greyAlphaSymbol: 'BOOM1000', displaySymbol: 'BOOM 1000', biquoteSymbol: null, derivSymbol: 'BOOM1000', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  BOOM500: { greyAlphaSymbol: 'BOOM500', displaySymbol: 'BOOM 500', biquoteSymbol: null, derivSymbol: 'BOOM500', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  BOOM300N: { greyAlphaSymbol: 'BOOM300N', displaySymbol: 'BOOM 300', biquoteSymbol: null, derivSymbol: 'BOOM300N', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  BOOM150N: { greyAlphaSymbol: 'BOOM150N', displaySymbol: 'BOOM 150', biquoteSymbol: null, derivSymbol: 'BOOM150N', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  CRASH1000: { greyAlphaSymbol: 'CRASH1000', displaySymbol: 'CRASH 1000', biquoteSymbol: null, derivSymbol: 'CRASH1000', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  CRASH500: { greyAlphaSymbol: 'CRASH500', displaySymbol: 'CRASH 500', biquoteSymbol: null, derivSymbol: 'CRASH500', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  CRASH300N: { greyAlphaSymbol: 'CRASH300N', displaySymbol: 'CRASH 300', biquoteSymbol: null, derivSymbol: 'CRASH300N', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  CRASH150N: { greyAlphaSymbol: 'CRASH150N', displaySymbol: 'CRASH 150', biquoteSymbol: null, derivSymbol: 'CRASH150N', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  '1HZ75V': { greyAlphaSymbol: '1HZ75V', displaySymbol: 'VOLATILITY 75 (1s)', biquoteSymbol: null, derivSymbol: '1HZ75V', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  '1HZ10V': { greyAlphaSymbol: '1HZ10V', displaySymbol: 'VOLATILITY 10 (1s)', biquoteSymbol: null, derivSymbol: '1HZ10V', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  '1HZ25V': { greyAlphaSymbol: '1HZ25V', displaySymbol: 'VOLATILITY 25 (1s)', biquoteSymbol: null, derivSymbol: '1HZ25V', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  '1HZ50V': { greyAlphaSymbol: '1HZ50V', displaySymbol: 'VOLATILITY 50 (1s)', biquoteSymbol: null, derivSymbol: '1HZ50V', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  '1HZ100V': { greyAlphaSymbol: '1HZ100V', displaySymbol: 'VOLATILITY 100 (1s)', biquoteSymbol: null, derivSymbol: '1HZ100V', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  R_75: { greyAlphaSymbol: 'R_75', displaySymbol: 'VOLATILITY 75', biquoteSymbol: null, derivSymbol: 'R_75', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  R_100: { greyAlphaSymbol: 'R_100', displaySymbol: 'VOLATILITY 100', biquoteSymbol: null, derivSymbol: 'R_100', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  R_50: { greyAlphaSymbol: 'R_50', displaySymbol: 'VOLATILITY 50', biquoteSymbol: null, derivSymbol: 'R_50', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  R_25: { greyAlphaSymbol: 'R_25', displaySymbol: 'VOLATILITY 25', biquoteSymbol: null, derivSymbol: 'R_25', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  R_10: { greyAlphaSymbol: 'R_10', displaySymbol: 'VOLATILITY 10', biquoteSymbol: null, derivSymbol: 'R_10', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  STP: { greyAlphaSymbol: 'STP', displaySymbol: 'STEP INDEX', biquoteSymbol: null, derivSymbol: 'STP', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  RB_100: { greyAlphaSymbol: 'RB_100', displaySymbol: 'RANGE 100', biquoteSymbol: null, derivSymbol: 'RB_100', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  RB_200: { greyAlphaSymbol: 'RB_200', displaySymbol: 'RANGE 200', biquoteSymbol: null, derivSymbol: 'RB_200', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  JDM10: { greyAlphaSymbol: 'JDM10', displaySymbol: 'JUMP 10', biquoteSymbol: null, derivSymbol: 'JDM10', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  JDM25: { greyAlphaSymbol: 'JDM25', displaySymbol: 'JUMP 25', biquoteSymbol: null, derivSymbol: 'JDM25', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  JDM50: { greyAlphaSymbol: 'JDM50', displaySymbol: 'JUMP 50', biquoteSymbol: null, derivSymbol: 'JDM50', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  JDM75: { greyAlphaSymbol: 'JDM75', displaySymbol: 'JUMP 75', biquoteSymbol: null, derivSymbol: 'JDM75', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
  JDM100: { greyAlphaSymbol: 'JDM100', displaySymbol: 'JUMP 100', biquoteSymbol: null, derivSymbol: 'JDM100', supportsBiQuote: false, category: 'SYNTHETIC', note: 'Deriv synthetic index - Deriv exclusive' },
};

const ALIAS_TO_KEY: Record<string, string> = {
  // Gold & Silver
  GOLD: 'XAUUSD',
  XAU: 'XAUUSD',
  FRXXAUUSD: 'XAUUSD',
  SILVER: 'XAGUSD',
  XAG: 'XAGUSD',
  FRXXAGUSD: 'XAGUSD',
  // Oil
  WTI: 'USOIL',
  USOIL: 'USOIL',
  BRENT: 'UKOIL',
  UKOIL: 'UKOIL',
  // Crypto
  BTC: 'BTCUSD',
  BITCOIN: 'BTCUSD',
  CRYBTCUSD: 'BTCUSD',
  ETH: 'ETHUSD',
  ETHEREUM: 'ETHUSD',
  CRYETHUSD: 'ETHUSD',
  LTC: 'LTCUSD',
  CRYLTCUSD: 'LTCUSD',
  SOL: 'SOLUSD',
  XRP: 'XRPUSD',
  BNB: 'BNBUSD',
  // Indices
  OTCDJI: 'US30',
  DOW: 'US30',
  DOWJONES: 'US30',
  DJI: 'US30',
  OTCNDX: 'NAS100',
  NASDAQ: 'NAS100',
  NASDAQ100: 'NAS100',
  NDX: 'NAS100',
  USTEC: 'NAS100',
  US100: 'NAS100',
  OTCSPC: 'SPX500',
  US500: 'SPX500',
  SP500: 'SPX500',
  SPX: 'SPX500',
  'S&P500': 'SPX500',
  OTCGDAXI: 'GER40',
  DAX: 'GER40',
  DAX40: 'GER40',
  DE30: 'GER40',
  DE40: 'GER40',
  GERMANY40: 'GER40',
  OTCFTSE: 'UK100',
  FTSE: 'UK100',
  FTSE100: 'UK100',
  OTCFCHI: 'FR40',
  FRANCE40: 'FR40',
  CAC40: 'FR40',
  OTCN225: 'JP225',
  JPN225: 'JP225',
  JAPAN225: 'JP225',
  N225: 'JP225',
  // Synthetics aliases
  STEP: 'STP',
  STEPINDEX: 'STP',
  VOLATILITY75: 'R_75',
  VOL75: 'R_75',
  V75: 'R_75',
  R75: 'R_75',
  VOLATILITY100: 'R_100',
  V100: 'R_100',
  R100: 'R_100',
  VOLATILITY50: 'R_50',
  V50: 'R_50',
  R50: 'R_50',
  VOLATILITY25: 'R_25',
  V25: 'R_25',
  R25: 'R_25',
  VOLATILITY10: 'R_10',
  V10: 'R_10',
  R10: 'R_10',
  'VOLATILITY751S': '1HZ75V',
  'V751S': '1HZ75V',
  '1HZ75V': '1HZ75V',
  'VOLATILITY1001S': '1HZ100V',
  'V1001S': '1HZ100V',
  '1HZ100V': '1HZ100V',
  'VOLATILITY501S': '1HZ50V',
  'V501S': '1HZ50V',
  '1HZ50V': '1HZ50V',
  'VOLATILITY251S': '1HZ25V',
  'V251S': '1HZ25V',
  '1HZ25V': '1HZ25V',
  'VOLATILITY101S': '1HZ10V',
  'V101S': '1HZ10V',
  '1HZ10V': '1HZ10V',
  BOOM300: 'BOOM300N',
  BOOM150: 'BOOM150N',
  CRASH300: 'CRASH300N',
  CRASH150: 'CRASH150N',
  RANGE100: 'RB_100',
  RANGE200: 'RB_200',
  JUMP10: 'JDM10',
  JUMP25: 'JDM25',
  JUMP50: 'JDM50',
  JUMP75: 'JDM75',
  JUMP100: 'JDM100',
};

const BIQUOTE_REVERSE_MAP: Record<string, BiQuoteInstrumentMapping> = (() => {
  const rev: Record<string, BiQuoteInstrumentMapping> = {};
  for (const mapping of Object.values(BIQUOTE_INSTRUMENT_MAP)) {
    if (mapping.biquoteSymbol) {
      rev[mapping.biquoteSymbol.toUpperCase()] = mapping;
    }
  }
  return rev;
})();

function canonicalLookupToken(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^FX:/, '')
    .replace(/[()\/\s-]/g, '');
}

/**
 * Resolves any GreyAlpha display/Deriv/BiQuote symbol into an explicit mapping.
 * Returns null if the symbol is completely unrecognized (never silently substitutes).
 */
export function resolveBiQuoteInstrument(inputSymbol: string): BiQuoteInstrumentMapping | null {
  if (!inputSymbol || typeof inputSymbol !== 'string') return null;

  const trimmed = inputSymbol.trim().toUpperCase();
  // Exact key match (keeps underscores like R_75, 1HZ75V, RB_100)
  if (BIQUOTE_INSTRUMENT_MAP[trimmed]) {
    return BIQUOTE_INSTRUMENT_MAP[trimmed];
  }

  // Exact match stripping slashes/spaces/parens
  const compact = canonicalLookupToken(trimmed);
  if (BIQUOTE_INSTRUMENT_MAP[compact]) {
    return BIQUOTE_INSTRUMENT_MAP[compact];
  }

  if (ALIAS_TO_KEY[compact] && BIQUOTE_INSTRUMENT_MAP[ALIAS_TO_KEY[compact]]) {
    return BIQUOTE_INSTRUMENT_MAP[ALIAS_TO_KEY[compact]];
  }

  // Strip FRX / CRY / _ prefixes when normalized
  const noUnderscore = compact.replace(/_/g, '');
  if (ALIAS_TO_KEY[noUnderscore] && BIQUOTE_INSTRUMENT_MAP[ALIAS_TO_KEY[noUnderscore]]) {
    return BIQUOTE_INSTRUMENT_MAP[ALIAS_TO_KEY[noUnderscore]];
  }

  if (noUnderscore.startsWith('FRX')) {
    const fxPair = noUnderscore.slice(3);
    if (BIQUOTE_INSTRUMENT_MAP[fxPair]) return BIQUOTE_INSTRUMENT_MAP[fxPair];
  }
  if (noUnderscore.startsWith('CRY')) {
    const cryPair = noUnderscore.slice(3);
    if (BIQUOTE_INSTRUMENT_MAP[cryPair]) return BIQUOTE_INSTRUMENT_MAP[cryPair];
  }

  if (BIQUOTE_REVERSE_MAP[compact]) {
    return BIQUOTE_REVERSE_MAP[compact];
  }

  return null;
}

export function isDerivSyntheticInstrument(symbol: string): boolean {
  const mapped = resolveBiQuoteInstrument(symbol);
  if (mapped) return mapped.category === 'SYNTHETIC';
  const u = symbol.toUpperCase();
  return (
    u.includes('BOOM') ||
    u.includes('CRASH') ||
    u.includes('VOLATILITY') ||
    u.includes('STEP') ||
    u.startsWith('R_') ||
    u.startsWith('1HZ') ||
    u.startsWith('RB_') ||
    u.startsWith('JDM') ||
    u === 'STP'
  );
}

/**
 * Returns unique verified BiQuote symbols used across Live Page & dashboard watchlists.
 */
export function getVerifiedBiQuoteWatchlistSymbols(): string[] {
  const set = new Set<string>();
  for (const mapping of Object.values(BIQUOTE_INSTRUMENT_MAP)) {
    if (mapping.supportsBiQuote && mapping.biquoteSymbol) {
      set.add(mapping.biquoteSymbol);
    }
  }
  return Array.from(set);
}

/**
 * Maps a BiQuote ticker back to all GreyAlpha display aliases (e.g. USTEC -> ['NAS100']).
 */
export function getGreyAlphaDisplaysForBiQuoteSymbol(biquoteSymbol: string): string[] {
  const upper = (biquoteSymbol || '').trim().toUpperCase();
  const displays: string[] = [];
  for (const mapping of Object.values(BIQUOTE_INSTRUMENT_MAP)) {
    if (mapping.supportsBiQuote && mapping.biquoteSymbol === upper) {
      displays.push(mapping.displaySymbol);
    }
  }
  return displays;
}
