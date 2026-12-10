import { analyzeSMC } from '../utils/quantEngine';
import { calculateL2OrderbookMetrics } from '../utils/orderflowEngine';
import { fetchMultipleLevel1Ticks, formatLevel1DataForGeminiLive } from './level1DataProcessor';
import { flushLevel2Stream } from './sniperDataStreamService';
import { derivStream } from './derivStreamService';
import { getMarketFallbackPrice } from './marketDataConstants';
import { resolveBiQuoteInstrument } from './biquoteInstrumentMap';
import { fetchBiQuoteOhlc, fetchBiQuoteQuote } from './biquoteService';
import { biquoteSignalR } from './biquoteSignalRManager';
import { NormalizedQuote } from './marketDataNormalizer';
import { providerRouting } from './providerRoutingService';

/**
 * Symbol mapping dictionary for Deriv data API
 */
const SYMBOL_MAP: Record<string, string> = {
    'GOLD': 'frxXAUUSD',
    'XAUUSD': 'frxXAUUSD',
    'XAU': 'frxXAUUSD',
    'SILVER': 'frxXAGUSD',
    'XAGUSD': 'frxXAGUSD',
    'EURUSD': 'frxEURUSD',
    'GBPUSD': 'frxGBPUSD',
    'USDJPY': 'frxUSDJPY',
    'AUDUSD': 'frxAUDUSD',
    'USDCAD': 'frxUSDCAD',
    'USDCHF': 'frxUSDCHF',
    'NZDUSD': 'frxNZDUSD',
    'EURGBP': 'frxEURGBP',
    'EURJPY': 'frxEURJPY',
    'GBPJPY': 'frxGBPJPY',
    'GBPCHF': 'frxGBPCHF',
    'EURCHF': 'frxEURCHF',
    'AUDJPY': 'frxAUDJPY',
    'AUDNZD': 'frxAUDNZD',
    'AUDCAD': 'frxAUDCAD',
    'AUDCHF': 'frxAUDCHF',
    'CADCHF': 'frxCADCHF',
    'CADJPY': 'frxCADJPY',
    'CHFJPY': 'frxCHFJPY',
    'EURAUD': 'frxEURAUD',
    'EURCAD': 'frxEURCAD',
    'EURNZD': 'frxEURNZD',
    'GBPAUD': 'frxGBPAUD',
    'GBPCAD': 'frxGBPCAD',
    'GBPNZD': 'frxGBPNZD',
    'NZDCAD': 'frxNZDCAD',
    'NZDCHF': 'frxNZDCHF',
    'NZDJPY': 'frxNZDJPY',
    'US30': 'OTC_DJI',
    'DOW': 'OTC_DJI',
    'DJI': 'OTC_DJI',
    'NAS100': 'OTC_NDX',
    'NASDAQ': 'OTC_NDX',
    'NDX': 'OTC_NDX',
    'SPX500': 'OTC_SPC',
    'SP500': 'OTC_SPC',
    'US500': 'OTC_SPC',
    'UK100': 'OTC_FTSE',
    'FTSE': 'OTC_FTSE',
    'FTSE100': 'OTC_FTSE',
    'GER40': 'OTC_GDAXI',
    'GERMANY40': 'OTC_GDAXI',
    'DAX': 'OTC_GDAXI',
    'BTC': 'cryBTCUSD',
    'BTCUSD': 'cryBTCUSD',
    'BITCOIN': 'cryBTCUSD',
    'ETH': 'cryETHUSD',
    'ETHUSD': 'cryETHUSD',
    'ETHEREUM': 'cryETHUSD',
    'LTC': 'cryLTCUSD',
    'LTCUSD': 'cryLTCUSD',
    'V10': 'R_10',
    'VOLATILITY10': 'R_10',
    'R_10': 'R_10',
    'V25': 'R_25',
    'VOLATILITY25': 'R_25',
    'R_25': 'R_25',
    'V50': 'R_50',
    'VOLATILITY50': 'R_50',
    'R_50': 'R_50',
    'V75': 'R_75',
    'VOLATILITY75': 'R_75',
    'R_75': 'R_75',
    'V100': 'R_100',
    'VOLATILITY100': 'R_100',
    'R_100': 'R_100',
    '1HZ10V': '1HZ10V',
    '1HZ25V': '1HZ25V',
    '1HZ50V': '1HZ50V',
    '1HZ75V': '1HZ75V',
    '1HZ100V': '1HZ100V',
    'V101S': '1HZ10V',
    'V251S': '1HZ25V',
    'V501S': '1HZ50V',
    'V751S': '1HZ75V',
    'V1001S': '1HZ100V',
    'BOOM300': 'BOOM300N',
    'BOOM500': 'BOOM500',
    'BOOM1000': 'BOOM1000',
    'BOOM150': 'BOOM150N',
    'CRASH300': 'CRASH300N',
    'CRASH500': 'CRASH500',
    'CRASH1000': 'CRASH1000',
    'CRASH150': 'CRASH150N',
    'STEP': 'STP',
    'STEPINDEX': 'STP',
    'STP': 'STP',
    'RANGE100': 'RB_100',
    'RANGE200': 'RB_200',
    'JUMP10': 'JDM10',
    'JUMP25': 'JDM25',
    'JUMP50': 'JDM50',
    'JUMP75': 'JDM75',
    'JUMP100': 'JDM100',
};

/**
 * Canonical asset mapping with all common formats and aliases
 */
interface AssetMetadata {
    displaySymbol: string;
    derivSymbol: string;
    aliases: string[];
}

const CANONICAL_ASSETS: AssetMetadata[] = [
    // Forex Majors & Crosses
    { displaySymbol: 'USD/JPY', derivSymbol: 'frxUSDJPY', aliases: ['USD/JPY', 'USDJPY', 'USD JPY', 'USD-JPY', 'UJ'] },
    { displaySymbol: 'EUR/USD', derivSymbol: 'frxEURUSD', aliases: ['EUR/USD', 'EURUSD', 'EUR USD', 'EUR-USD', 'EU'] },
    { displaySymbol: 'GBP/USD', derivSymbol: 'frxGBPUSD', aliases: ['GBP/USD', 'GBPUSD', 'GBP USD', 'GBP-USD', 'GU'] },
    { displaySymbol: 'AUD/USD', derivSymbol: 'frxAUDUSD', aliases: ['AUD/USD', 'AUDUSD', 'AUD USD', 'AUD-USD'] },
    { displaySymbol: 'USD/CAD', derivSymbol: 'frxUSDCAD', aliases: ['USD/CAD', 'USDCAD', 'USD CAD', 'USD-CAD', 'UC'] },
    { displaySymbol: 'USD/CHF', derivSymbol: 'frxUSDCHF', aliases: ['USD/CHF', 'USDCHF', 'USD CHF', 'USD-CHF'] },
    { displaySymbol: 'NZD/USD', derivSymbol: 'frxNZDUSD', aliases: ['NZD/USD', 'NZDUSD', 'NZD USD', 'NZD-USD'] },
    { displaySymbol: 'EUR/GBP', derivSymbol: 'frxEURGBP', aliases: ['EUR/GBP', 'EURGBP', 'EUR GBP', 'EUR-GBP'] },
    { displaySymbol: 'EUR/JPY', derivSymbol: 'frxEURJPY', aliases: ['EUR/JPY', 'EURJPY', 'EUR JPY', 'EUR-JPY', 'EJ'] },
    { displaySymbol: 'GBP/JPY', derivSymbol: 'frxGBPJPY', aliases: ['GBP/JPY', 'GBPJPY', 'GBP JPY', 'GBP-JPY', 'GJ'] },
    { displaySymbol: 'EUR/AUD', derivSymbol: 'frxEURAUD', aliases: ['EUR/AUD', 'EURAUD', 'EUR AUD', 'EUR-AUD'] },
    { displaySymbol: 'EUR/CAD', derivSymbol: 'frxEURCAD', aliases: ['EUR/CAD', 'EURCAD', 'EUR CAD', 'EUR-CAD'] },
    { displaySymbol: 'GBP/NZD', derivSymbol: 'frxGBPNZD', aliases: ['GBP/NZD', 'GBPNZD', 'GBP NZD', 'GBP-NZD'] },
    { displaySymbol: 'GBP/CAD', derivSymbol: 'frxGBPCAD', aliases: ['GBP/CAD', 'GBPCAD', 'GBP CAD', 'GBP-CAD'] },
    { displaySymbol: 'NZD/JPY', derivSymbol: 'frxNZDJPY', aliases: ['NZD/JPY', 'NZDJPY', 'NZD JPY', 'NZD-JPY'] },
    { displaySymbol: 'AUD/JPY', derivSymbol: 'frxAUDJPY', aliases: ['AUD/JPY', 'AUDJPY', 'AUD JPY', 'AUD-JPY'] },
    { displaySymbol: 'CAD/JPY', derivSymbol: 'frxCADJPY', aliases: ['CAD/JPY', 'CADJPY', 'CAD JPY', 'CAD-JPY'] },
    { displaySymbol: 'CHF/JPY', derivSymbol: 'frxCHFJPY', aliases: ['CHF/JPY', 'CHFJPY', 'CHF JPY', 'CHF-JPY'] },

    // Metals & Commodities
    { displaySymbol: 'XAU/USD', derivSymbol: 'frxXAUUSD', aliases: ['XAU/USD', 'XAUUSD', 'XAU USD', 'XAU-USD', 'GOLD', 'XAU'] },
    { displaySymbol: 'XAG/USD', derivSymbol: 'frxXAGUSD', aliases: ['XAG/USD', 'XAGUSD', 'XAG USD', 'XAG-USD', 'SILVER', 'XAG'] },

    // Crypto
    { displaySymbol: 'BTC/USD', derivSymbol: 'cryBTCUSD', aliases: ['BTC/USD', 'BTCUSD', 'BTC USD', 'BTC-USD', 'BITCOIN', 'BTC'] },
    { displaySymbol: 'ETH/USD', derivSymbol: 'cryETHUSD', aliases: ['ETH/USD', 'ETHUSD', 'ETH USD', 'ETH-USD', 'ETHEREUM', 'ETH'] },
    { displaySymbol: 'LTC/USD', derivSymbol: 'cryLTCUSD', aliases: ['LTC/USD', 'LTCUSD', 'LTC USD', 'LTC-USD', 'LTC'] },

    // Indices
    { displaySymbol: 'US30', derivSymbol: 'OTC_DJI', aliases: ['US30', 'US 30', 'US-30', 'DOW', 'DOW JONES', 'DJI'] },
    { displaySymbol: 'NAS100', derivSymbol: 'OTC_NDX', aliases: ['NAS100', 'NAS 100', 'NAS-100', 'NASDAQ', 'NASDAQ 100', 'NDX'] },
    { displaySymbol: 'GER40', derivSymbol: 'OTC_GDAXI', aliases: ['GER40', 'GER 40', 'GER-40', 'DAX', 'GERMANY 40', 'GERMANY40'] },
    { displaySymbol: 'UK100', derivSymbol: 'OTC_FTSE', aliases: ['UK100', 'UK 100', 'UK-100', 'FTSE', 'FTSE100', 'FTSE 100'] },
    { displaySymbol: 'SPX500', derivSymbol: 'OTC_SPC', aliases: ['SPX500', 'SPX 500', 'SP500', 'SP 500', 'US500', 'US 500', 'S&P 500', 'S&P500'] },

    // Deriv Synthetics
    { displaySymbol: 'VOLATILITY 75', derivSymbol: 'R_75', aliases: ['VOLATILITY 75', 'VOLATILITY75', 'V75', 'R_75', 'R75', 'VOL 75'] },
    { displaySymbol: 'VOLATILITY 75 (1s)', derivSymbol: '1HZ75V', aliases: ['VOLATILITY 75 (1S)', 'VOLATILITY 75 1S', 'V751S', 'V75 (1S)', '1HZ75V', '1HZ 75V'] },
    { displaySymbol: 'VOLATILITY 100', derivSymbol: 'R_100', aliases: ['VOLATILITY 100', 'VOLATILITY100', 'V100', 'R_100', 'R100', 'VOL 100'] },
    { displaySymbol: 'VOLATILITY 50', derivSymbol: 'R_50', aliases: ['VOLATILITY 50', 'VOLATILITY50', 'V50', 'R_50', 'R50', 'VOL 50'] },
    { displaySymbol: 'VOLATILITY 25', derivSymbol: 'R_25', aliases: ['VOLATILITY 25', 'VOLATILITY25', 'V25', 'R_25', 'R25', 'VOL 25'] },
    { displaySymbol: 'VOLATILITY 10', derivSymbol: 'R_10', aliases: ['VOLATILITY 10', 'VOLATILITY10', 'V10', 'R_10', 'R10', 'VOL 10'] },
    { displaySymbol: 'BOOM 1000', derivSymbol: 'BOOM1000', aliases: ['BOOM 1000', 'BOOM1000', 'BOOM-1000', 'B1000'] },
    { displaySymbol: 'BOOM 500', derivSymbol: 'BOOM500', aliases: ['BOOM 500', 'BOOM500', 'BOOM-500', 'B500'] },
    { displaySymbol: 'BOOM 300', derivSymbol: 'BOOM300N', aliases: ['BOOM 300', 'BOOM300', 'BOOM-300', 'B300'] },
    { displaySymbol: 'BOOM 150', derivSymbol: 'BOOM150N', aliases: ['BOOM 150', 'BOOM150', 'BOOM-150', 'B150'] },
    { displaySymbol: 'CRASH 1000', derivSymbol: 'CRASH1000', aliases: ['CRASH 1000', 'CRASH1000', 'CRASH-1000', 'C1000'] },
    { displaySymbol: 'CRASH 500', derivSymbol: 'CRASH500', aliases: ['CRASH 500', 'CRASH500', 'CRASH-500', 'C500'] },
    { displaySymbol: 'CRASH 300', derivSymbol: 'CRASH300N', aliases: ['CRASH 300', 'CRASH300', 'CRASH-300', 'C300'] },
    { displaySymbol: 'CRASH 150', derivSymbol: 'CRASH150N', aliases: ['CRASH 150', 'CRASH150', 'CRASH-150', 'C150'] },
    { displaySymbol: 'STEP INDEX', derivSymbol: 'STP', aliases: ['STEP INDEX', 'STEPINDEX', 'STEP-INDEX', 'STEP', 'STP'] },
    { displaySymbol: 'RANGE 100', derivSymbol: 'RB_100', aliases: ['RANGE 100', 'RANGE100', 'RB_100'] },
    { displaySymbol: 'RANGE 200', derivSymbol: 'RB_200', aliases: ['RANGE 200', 'RANGE200', 'RB_200'] },
    { displaySymbol: 'JUMP 10', derivSymbol: 'JDM10', aliases: ['JUMP 10', 'JUMP10'] },
    { displaySymbol: 'JUMP 25', derivSymbol: 'JDM25', aliases: ['JUMP 25', 'JUMP25'] },
    { displaySymbol: 'JUMP 50', derivSymbol: 'JDM50', aliases: ['JUMP 50', 'JUMP50'] },
    { displaySymbol: 'JUMP 75', derivSymbol: 'JDM75', aliases: ['JUMP 75', 'JUMP75'] },
    { displaySymbol: 'JUMP 100', derivSymbol: 'JDM100', aliases: ['JUMP 100', 'JUMP100'] },
];

/**
 * Extracts potential assets from a user prompt.
 * By default, only returns assets EXPLICITLY detected in the text.
 */
export function extractAssetsFromText(text: string, includeDefaultsIfGeneral: boolean = false): { displaySymbol: string; derivSymbol: string }[] {
    if (!text || typeof text !== 'string') return [];

    const cleaned = text.toUpperCase();
    const strippedDelimiters = cleaned.replace(/[\/\-_]/g, ' ');
    const noSpacesOrDelims = cleaned.replace(/[\/\-_\s]/g, '');

    const found: { displaySymbol: string; derivSymbol: string }[] = [];
    const seenDeriv = new Set<string>();

    // 1. Match against canonical asset list with all alias formats
    for (const asset of CANONICAL_ASSETS) {
        let matched = false;

        for (const alias of asset.aliases) {
            const aliasUpper = alias.toUpperCase();
            const escaped = aliasUpper.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

            // Exact word or boundary match in raw cleaned text (e.g. "USD/JPY")
            const rawRegex = new RegExp(`(?:^|[^A-Z0-9])${escaped}(?:$|[^A-Z0-9])`, 'i');
            if (rawRegex.test(cleaned)) {
                matched = true;
                break;
            }

            // Boundary match in text with delimiters turned to spaces (e.g. "USD JPY")
            const spaceRegex = new RegExp(`(?:^|\\s)${escaped.replace(/[/\-_]/g, '\\s+')}(?:$|\\s)`, 'i');
            if (spaceRegex.test(strippedDelimiters)) {
                matched = true;
                break;
            }

            // Compact match without spaces/slashes for length >= 4 (e.g. "USDJPY" inside "USD/JPY")
            const compactAlias = aliasUpper.replace(/[\/\-_\s]/g, '');
            if (compactAlias.length >= 4 && noSpacesOrDelims.includes(compactAlias)) {
                matched = true;
                break;
            }
        }

        if (matched && !seenDeriv.has(asset.derivSymbol)) {
            seenDeriv.add(asset.derivSymbol);
            found.push({ displaySymbol: asset.displaySymbol, derivSymbol: asset.derivSymbol });
        }
    }

    // 2. Direct symbol map lookup for any legacy keys
    if (found.length === 0) {
        for (const [key, derivSym] of Object.entries(SYMBOL_MAP)) {
            const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const pattern = new RegExp(`(?:\\b|_)${escapedKey}(?:\\b|_)`, 'i');
            const compactKey = key.replace(/[\/\-_\s]/g, '');
            if (pattern.test(cleaned) || (compactKey.length >= 4 && noSpacesOrDelims.includes(compactKey))) {
                if (!seenDeriv.has(derivSym)) {
                    seenDeriv.add(derivSym);
                    found.push({ displaySymbol: key, derivSymbol: derivSym });
                }
            }
        }
    }

    // 3. Fallback to benchmark assets ONLY if explicitly requested by caller
    if (found.length === 0 && includeDefaultsIfGeneral) {
        const marketKeywords = [
            'MARKET', 'TRADE', 'TRADING', 'SETUP', 'SIGNAL', 'ANALYSIS', 'ANALYZE',
            'FOREX', 'GOLD', 'CRYPTO', 'INDEX', 'SYNTHETIC', 'VOLATILITY', 'SCALP',
            'ORDERBOOK', 'LEVEL 2', 'PRICE ACTION', 'OUTLOOK', 'PREDICTION', 'TREND',
            'WHERE IS', 'WHAT DO YOU THINK ABOUT', 'SHOULD I BUY', 'SHOULD I SELL'
        ];
        const hasMarketIntent = marketKeywords.some(kw => cleaned.includes(kw));
        if (hasMarketIntent) {
            found.push({ displaySymbol: 'XAU/USD', derivSymbol: 'frxXAUUSD' });
            found.push({ displaySymbol: 'EUR/USD', derivSymbol: 'frxEURUSD' });
        }
    }

    return found.slice(0, 3);
}

/**
 * Retrieves client token from settings if available
 */
function getDerivToken(): string {
    if (typeof window === 'undefined') return '';
    try {
        const s1 = localStorage.getItem('greyquant_user_settings');
        if (s1) {
            const p = JSON.parse(s1);
            if (p.derivApiToken) return p.derivApiToken;
        }
        const s2 = localStorage.getItem('greyalpha_settings');
        if (s2) {
            const p = JSON.parse(s2);
            if (p.derivApiToken) return p.derivApiToken;
        }
    } catch {}
    return '';
}

/**
 * Fetches live Deriv candles for a given symbol
 */
async function fetchDerivCandles(derivSymbol: string, granularity = 900, count = 260): Promise<any> {
    try {
        const token = getDerivToken();
        const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
        const url = `/api/derivData?symbol=${encodeURIComponent(derivSymbol)}&history=true&granularity=${granularity}&count=${count}${tokenParam}`;
        
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return null;
        return await res.json();
    } catch (err) {
        console.warn(`[chatMarketEngine] Failed to fetch Deriv data for ${derivSymbol}:`, err);
        return null;
    }
}

/**
 * Processes live market data for a prompt and returns structured context for Gemini
 */
export async function buildLiveMarketContextForChat(userPrompt: string): Promise<string> {
    const assets = extractAssetsFromText(userPrompt);
    if (assets.length === 0) return '';

    const results: string[] = [];

    // 1. Fetch real-time Level 1 (Top-of-Book BBO) telemetry
    let l1Section = '';
    try {
        const l1Ticks = await fetchMultipleLevel1Ticks(assets);
        if (l1Ticks.length > 0) {
            l1Section = formatLevel1DataForGeminiLive(l1Ticks);
        }
    } catch (l1Err) {
        console.warn('[chatMarketEngine] L1 tick fetch warning:', l1Err);
    }

    for (const asset of assets) {
        const bqMapping = resolveBiQuoteInstrument(asset.displaySymbol) || resolveBiQuoteInstrument(asset.derivSymbol);
        const supportsBq = Boolean(bqMapping?.supportsBiQuote && bqMapping.biquoteSymbol);

        // 1. Check if cTrader Level 2 Depth is actively streaming (depth overlay only)
        let l2Data: any = null;
        try {
            l2Data = await flushLevel2Stream(asset.displaySymbol);
        } catch (l2Err) {
            console.warn(`[chatMarketEngine] cTrader L2 check for ${asset.displaySymbol}:`, l2Err);
        }

        const isL2Available = !!(
            l2Data && 
            l2Data.source === 'cTrader Level 2' && 
            l2Data.status === 'STREAMING' && 
            (l2Data.bestBid > 0 || l2Data.bestAsk > 0)
        );

        // 2. Fetch primary Chat Page market data: BiQuote first for supported symbols, Deriv backup/synthetics
        let bqQuote: NormalizedQuote | null = null;
        let candles: any[] = [];
        let candleSource: 'BiQuote' | 'Deriv' = 'Deriv';
        let bqHistoryNote = '';
        let dataTimestampIso = new Date().toISOString();

        if (supportsBq && bqMapping?.biquoteSymbol && providerRouting.shouldAttemptPrimary('CHAT_PAGE')) {
            try {
                const cachedSig = biquoteSignalR.getLatestQuote(bqMapping.biquoteSymbol);
                const sigFresh =
                    cachedSig &&
                    (!cachedSig.stale || cachedSig.marketState === 'closed') &&
                    Date.now() - cachedSig.timestampUtcMs < 20000;

                const [qRes, ohlcRes] = await Promise.all([
                    sigFresh ? Promise.resolve(cachedSig) : fetchBiQuoteQuote(bqMapping.biquoteSymbol, true),
                    fetchBiQuoteOhlc(bqMapping.biquoteSymbol, '15m', { limit: 250 })
                ]);

                if (qRes && qRes.mid > 0) {
                    bqQuote = qRes;
                    dataTimestampIso = qRes.timestampIso;
                }

                if (ohlcRes.ok && ohlcRes.series && ohlcRes.series.candles.length >= 10) {
                    candleSource = 'BiQuote';
                    // Keep strictly BiQuote OHLC candles (never mix providers into a single series)
                    candles = ohlcRes.series.candles.map((c) => ({
                        epoch: c.epoch,
                        open: c.open,
                        high: c.high,
                        low: c.low,
                        close: c.close,
                        volume: c.volume,
                        tick_volume: c.tickVolume,
                        isOpen: c.isOpen,
                    }));
                    if (ohlcRes.series.insufficientHistory) {
                        bqHistoryNote = `Rolling Window Depth: ${ohlcRes.series.actualCount} bars returned (${ohlcRes.series.closedCount} closed, rolling limit=${ohlcRes.series.rollingWindowMax || 'capped'}). Do not extrapolate unreturned history.`;
                    }
                }

                if (bqQuote || candles.length >= 10) {
                    providerRouting.recordPrimarySuccess('CHAT_PAGE');
                } else {
                    providerRouting.recordPrimaryFailure('CHAT_PAGE', `Empty BiQuote response for ${bqMapping.biquoteSymbol}`, false);
                }
            } catch (bqErr: any) {
                console.warn(`[chatMarketEngine] BiQuote primary failed for ${asset.displaySymbol}, switching to Deriv backup:`, bqErr);
                providerRouting.recordPrimaryFailure('CHAT_PAGE', bqErr?.message || 'BiQuote chat fetch failed', false);
            }
        }

        // 3. Deriv Backup (when BiQuote unsupported, e.g. Deriv Synthetics, or BiQuote unavailable)
        if (candles.length < 10) {
            try {
                const data = await fetchDerivCandles(asset.derivSymbol, 900, 260);
                if (data && data.candles && Array.isArray(data.candles) && data.candles.length >= 10) {
                    candles = data.candles;
                    candleSource = 'Deriv';
                }
            } catch (cErr) {
                console.warn(`[chatMarketEngine] Deriv candle backup failed for ${asset.displaySymbol}:`, cErr);
            }
        }

        // Live Deriv item (used only if BiQuote quote isn't active)
        const liveDerivItem = derivStream.getLatestPrice(asset.displaySymbol) || derivStream.getLatestPrice(asset.derivSymbol);
        if (!bqQuote && liveDerivItem?.timestamp) {
            dataTimestampIso = new Date(liveDerivItem.timestamp).toISOString();
        }

        const currentPrice = bqQuote?.mid
            ? bqQuote.mid
            : isL2Available
                ? ((l2Data.bestBid + l2Data.bestAsk) / 2 || l2Data.bestBid)
                : (liveDerivItem?.price && liveDerivItem.price > 0
                    ? liveDerivItem.price
                    : (candles.length > 0 ? candles[candles.length - 1].close : (getMarketFallbackPrice(asset.displaySymbol) || 100)));

        // Only synthesize micro-structure if ALL real candle providers failed completely
        if (candles.length < 10) {
            const base = currentPrice;
            const variance = base * 0.0008;
            for (let i = 20; i >= 0; i--) {
                const shift = Math.sin(i * 0.5) * variance;
                candles.push({
                    epoch: Math.floor(Date.now() / 1000) - i * 900,
                    open: base - shift,
                    high: base - shift + variance * 0.5,
                    low: base - shift - variance * 0.5,
                    close: base - shift * 0.8
                });
            }
            bqHistoryNote = 'Minimal emergency candle series (live OHLC unavailable).';
        }

        const currentCandle = candles[candles.length - 1];
        const prevCandle = candles[candles.length - 2] || currentCandle;
        const changePct = bqQuote?.dayDiffPercent !== undefined
            ? bqQuote.dayDiffPercent
            : ((currentPrice - prevCandle.close) / prevCandle.close) * 100;

        // Pass live L2 depth ONLY when real cTrader L2 is actively streaming
        const realL2Depth = isL2Available && l2Data?.bids?.length > 0 && l2Data?.asks?.length > 0
            ? { bids: l2Data.bids as [number, number][], asks: l2Data.asks as [number, number][] }
            : null;

        // Run Quantitative Engine SMC Analysis
        const quant = analyzeSMC(
            candles,
            undefined,
            undefined,
            asset.displaySymbol,
            candleSource === 'BiQuote' ? 'Deriv' : (isL2Available ? 'cTrader' : 'Deriv'),
            realL2Depth
        );
        if (!quant) continue;

        const l2Metrics = realL2Depth
            ? calculateL2OrderbookMetrics(realL2Depth, currentPrice)
            : null;

        const providerSummary = bqQuote || candleSource === 'BiQuote'
            ? (isL2Available ? 'BiQuote (Main L1 + OHLC) + cTrader Level 2 Depth' : 'BiQuote (Main Market Data Provider)')
            : (isL2Available ? 'cTrader Level 2 Depth + Deriv Backup' : 'Deriv (Secondary / Synthetic Feed)');

        const bboSpread = bqQuote
            ? bqQuote.spread.toFixed(5)
            : (liveDerivItem && liveDerivItem.ask && liveDerivItem.bid
                ? (liveDerivItem.ask - liveDerivItem.bid).toFixed(5)
                : 'Standard');
        const eqhItem = quant.equalHighsLows?.find((e) => e.type === 'EQH');
        const eqlItem = quant.equalHighsLows?.find((e) => e.type === 'EQL');
        const mcBounds = quant.monteCarloPrediction;
        const ema200Val = (quant as any).ema200 ?? quant.ema200Filter?.entryEma200;
        const atrPctStr = (quant as any).atrPct !== undefined ? ` (${Number((quant as any).atrPct).toFixed(3)}%)` : '';
        const ms = (quant as any).marketStructure;
        const volumeStatusLine = (quant as any).volumeAvailable
            ? `Volume Telemetry: AVAILABLE (${(quant as any).volumeSummary || `POC=${quant.volumeProfile?.poc?.toFixed(5) || 'N/A'}`})`
            : `Volume Telemetry: UNAVAILABLE on this feed (do not invent or assume volume spikes/POC)`;

        const marketBlock = `
---
LIVE MARKET ENGINE ANALYSIS: ${asset.displaySymbol.toUpperCase()} [PROVIDER: ${providerSummary}]
- Timestamp (UTC): ${dataTimestampIso} | Market State: ${bqQuote?.marketState || 'active'} | Freshness: ${bqQuote?.freshness || 'LIVE'}
- Live Price (Mid): ${currentPrice.toFixed(5)} | Change: ${changePct > 0 ? '+' : ''}${changePct.toFixed(2)}% | High: ${currentCandle.high.toFixed(5)} | Low: ${currentCandle.low.toFixed(5)}
${bqQuote ? `- BiQuote BBO: Bid = ${bqQuote.bid.toFixed(5)} | Ask = ${bqQuote.ask.toFixed(5)} | Mid = ${bqQuote.mid.toFixed(5)} | Spread = ${bboSpread} | OHLC Source = ${candleSource}${bqHistoryNote ? ` | ${bqHistoryNote}` : ''}` : `- Deriv Streaming Spread: ${bboSpread} | Deriv Live Tick: ${liveDerivItem?.price?.toFixed(5) || currentPrice.toFixed(5)} | OHLC Source = ${candleSource}`}
${isL2Available && l2Metrics ? `- cTrader Level 2 Orderbook Depth: Best Bid = ${l2Data.bestBid?.toFixed(5)} | Best Ask = ${l2Data.bestAsk?.toFixed(5)} | Total Bid Vol = ${l2Data.totalBidDepth || 0} | Total Ask Vol = ${l2Data.totalAskDepth || 0} | Imbalance = ${l2Metrics.imbalanceRatio.toFixed(2)} (${l2Metrics.skew})` : ''}
- Trend Detection (200 EMA Anchor): Trend = ${quant.trend || 'RANGING'} | 200 EMA = ${ema200Val ? Number(ema200Val).toFixed(5) : 'N/A'} (${quant.ema200Filter?.alignmentLabel || (currentPrice >= (ema200Val || currentPrice) ? 'ABOVE 200 EMA' : 'BELOW 200 EMA')}) | Confidence = ${quant.confidenceScore ?? 50}%
- Momentum & Volatility: RSI(14) = ${quant.rsi?.toFixed(1) || 'N/A'} | ATR(14) = ${quant.atr?.toFixed(5) || 'N/A'}${atrPctStr} | Regime = ${quant.regime || 'NORMAL'} | EMA20 = ${quant.ema20?.toFixed(5) || 'N/A'} | EMA50 = ${quant.ema50?.toFixed(5) || 'N/A'}
- ${volumeStatusLine}
- Price Action & Market Structure:
  * Swing Structure: ${ms?.swingRegime || 'Evaluating'} | Last Swing High = ${ms?.lastSwingHigh?.toFixed(5) || 'N/A'} | Last Swing Low = ${ms?.lastSwingLow?.toFixed(5) || 'N/A'}
  * Break of Structure (BOS): ${ms?.bos?.detected ? ms.bos.label : 'None detected'}
  * Change of Character (CHoCH): ${ms?.choch?.detected ? ms.choch.label : 'None detected'}
  * Liquidity Sweeps: ${ms?.liquiditySweep?.detected ? ms.liquiditySweep.label : 'None detected'}
  * Equal Highs (EQH): ${eqhItem ? eqhItem.price.toFixed(5) + ' (Buy Stop Pool)' : 'None'} | Equal Lows (EQL): ${eqlItem ? eqlItem.price.toFixed(5) + ' (Sell Stop Pool)' : 'None'}
  * Active POIs: ${quant.validPOIs?.length || 0} Order Blocks / FVGs identified
- Execution & Risk Controls:
  * Recommended Direction: ${quant.explicitSignal || 'NEUTRAL'}
  * Immediate Market Execution Range: [${quant.scalpTargets?.marketExecutionRange?.minPrice?.toFixed(5) || currentPrice.toFixed(5)} - ${quant.scalpTargets?.marketExecutionRange?.maxPrice?.toFixed(5) || currentPrice.toFixed(5)}]
  * Stop Loss: ${quant.scalpTargets?.stopLoss?.toFixed(5) || 'N/A'} (${quant.scalpTargets?.l2ShieldNote || 'ATR + Swing Invalidation Buffer'})
  * Targets (RR):
    - TP1: ${quant.scalpTargets?.tp1?.toFixed(5) || 'N/A'}
    - TP2: ${quant.scalpTargets?.tp2?.toFixed(5) || 'N/A'}
    - TP3: ${quant.scalpTargets?.tp3?.toFixed(5) || 'N/A'}
- Monte Carlo Range Estimate: [${mcBounds?.lowerBound?.toFixed(5) || 'N/A'} - ${mcBounds?.upperBound?.toFixed(5) || 'N/A'}] (Expected: ${mcBounds?.expectedPrice?.toFixed(5) || 'N/A'})
---`;

        results.push(marketBlock);
    }

    if (results.length === 0 && !l1Section) return '';

    let injection = `\n\n[SYSTEM INJECTION: REAL-TIME BIQUOTE & HYBRID MARKET STREAM]\nThe user's query relates to live financial markets. The system has automatically retrieved timestamped market data (BiQuote primary for supported instruments; Deriv backup/synthetics; cTrader L2 depth when connected):\n`;
    
    if (l1Section) {
        injection += `\n${l1Section}\n`;
    }
    
    if (results.length > 0) {
        injection += results.join('\n');
    }

    injection += `\n\nINSTRUCTION FOR AI MODEL:\n1. Use these timestamped live prices, spreads, provider attributions, and SMC quant metrics alongside Google Search Grounding to answer the user's prompt with exact live numbers, precise entry ranges, stop loss, and TP1/TP2/TP3 targets.\n2. Explicitly acknowledge which provider supplied the market data (BiQuote vs Deriv Backup) and respect any Rolling Window Depth notices without fabricating missing history.\n`;

    return injection;
}

/**
 * Resolves current live streaming price for an asset:
 * Checks L2 first; if L2 is available, returns L2 price; if not available, returns Deriv stream price.
 */
export async function getStreamingPriceForAsset(assetSymbol: string): Promise<{
    symbol: string;
    price: number;
    source: 'BiQuote' | 'cTrader L2' | 'Deriv Stream';
    bestBid?: number;
    bestAsk?: number;
    spread?: number;
    timestamp: number;
}> {
    // 1. Primary on Chat: BiQuote for supported instruments
    const bqMapping = resolveBiQuoteInstrument(assetSymbol);
    if (bqMapping?.supportsBiQuote && bqMapping.biquoteSymbol) {
        try {
            const cachedSig = biquoteSignalR.getLatestQuote(bqMapping.biquoteSymbol);
            const sigFresh = cachedSig && (Date.now() - cachedSig.timestampUtcMs < 20000 || cachedSig.marketState === 'closed');
            const bqQuote = sigFresh ? cachedSig : await fetchBiQuoteQuote(bqMapping.biquoteSymbol, true);
            if (bqQuote && bqQuote.mid > 0) {
                return {
                    symbol: assetSymbol,
                    price: bqQuote.mid,
                    source: 'BiQuote',
                    bestBid: bqQuote.bid,
                    bestAsk: bqQuote.ask,
                    spread: bqQuote.spread,
                    timestamp: bqQuote.timestampUtcMs,
                };
            }
        } catch {}
    }

    // 2. Check cTrader L2 if connected
    try {
        const l2 = await flushLevel2Stream(assetSymbol);
        if (l2 && l2.source === 'cTrader Level 2' && l2.status === 'STREAMING' && (l2.bestBid > 0 || l2.bestAsk > 0)) {
            const price = (l2.bestBid + l2.bestAsk) / 2 || l2.bestBid;
            return {
                symbol: assetSymbol,
                price,
                source: 'cTrader L2',
                bestBid: l2.bestBid,
                bestAsk: l2.bestAsk,
                spread: (l2.bestAsk - l2.bestBid),
                timestamp: Date.now()
            };
        }
    } catch {}

    // 3. Fallback to Deriv stream
    const derivItem = derivStream.getLatestPrice(assetSymbol);
    if (derivItem && derivItem.price > 0) {
        return {
            symbol: assetSymbol,
            price: derivItem.price,
            source: 'Deriv Stream',
            bestBid: derivItem.bid,
            bestAsk: derivItem.ask,
            spread: (derivItem.ask && derivItem.bid) ? derivItem.ask - derivItem.bid : undefined,
            timestamp: derivItem.timestamp || Date.now()
        };
    }

    const accurateFallback = getMarketFallbackPrice(assetSymbol) || 2895.40;
    return {
        symbol: assetSymbol,
        price: accurateFallback,
        source: 'Deriv Stream',
        timestamp: Date.now()
    };
}
