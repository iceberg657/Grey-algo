
import type { MarketDataItem } from '../types';
import { 
    ACCURATE_MARKET_FALLBACKS, 
    normalizeSymbolKey, 
    findAssetPrice 
} from './marketDataConstants';
import { derivStream } from './derivStreamService';
import { biquoteLiveFeed } from './biquoteLiveStream';
import { fetchBiQuoteLatestBatch } from './biquoteService';
import { resolveBiQuoteInstrument } from './biquoteInstrumentMap';

export { ACCURATE_MARKET_FALLBACKS, normalizeSymbolKey, findAssetPrice };

let cachedData: MarketDataItem[] = [];
let lastFetchTimestamp = 0;

/**
 * Fetches live market data prioritizing BiQuote for Live Page supported instruments
 * and falling back smoothly to Deriv stream / backend API when unavailable.
 */
export const getMarketData = async (force: boolean = false, token?: string): Promise<MarketDataItem[]> => {
    // 1. Prioritize live BiQuote SignalR + hybrid stream snapshot when active
    const bqLiveStatus = biquoteLiveFeed.getStatusSnapshot();
    const bqItems = biquoteLiveFeed.getLatestPrices();
    if (!force && !bqLiveStatus.fallbackActive && bqItems.length > 0 && bqLiveStatus.lastTickAt > 0 && (Date.now() - bqLiveStatus.lastTickAt < 30000)) {
        return bqItems;
    }

    // 2. Direct BiQuote REST batch snapshot when forced or stream cold
    try {
        const batch = await fetchBiQuoteLatestBatch();
        const bqQuotes = Object.values(batch.quotesByDisplay);
        if (bqQuotes.length > 0) {
            const derivMap = new Map(derivStream.getLatestPrices().map(i => [i.symbol, i]));
            const merged: MarketDataItem[] = [];
            for (const sym of Object.keys(ACCURATE_MARKET_FALLBACKS)) {
                const mapping = resolveBiQuoteInstrument(sym);
                const bq = mapping?.biquoteSymbol ? batch.quotesByBiQuoteSymbol[mapping.biquoteSymbol] : undefined;
                if (bq) {
                    const chg = bq.dayDiffPercent !== undefined ? (bq.mid * bq.dayDiffPercent) / 100 : 0;
                    merged.push({
                        symbol: sym,
                        price: bq.mid,
                        bid: bq.bid,
                        ask: bq.ask,
                        change: chg,
                        changePercent: bq.dayDiffPercent ?? 0,
                        timestamp: bq.timestampUtcMs,
                    });
                } else {
                    const realDeriv = derivMap.get(sym);
                    if (realDeriv && realDeriv.price > 0) {
                        merged.push(realDeriv);
                    }
                }
            }
            if (merged.length > 0) {
                cachedData = merged;
                lastFetchTimestamp = Date.now();
                return merged;
            }
        }
    } catch (err) {
        console.warn('[MarketData] BiQuote batch fetch fallback:', err);
    }

    // 3. Fallback to Deriv direct WebSocket stream / backend API
    const liveStreamPrices = derivStream.getLatestPrices();
    if (!force && liveStreamPrices.length > 0 && (Date.now() - derivStream.getLastTickTimestamp() < 30000)) {
        return liveStreamPrices;
    }

    try {
        const queryParams = new URLSearchParams();
        if (token) queryParams.append('token', token);
        if (force) queryParams.append('force', 'true');
        
        const response = await fetch(`/api/marketData?${queryParams.toString()}`, {
            cache: 'no-store'
        });

        if (response.ok) {
            const fetched = await response.json();
            if (Array.isArray(fetched) && fetched.length > 0) {
                cachedData = fetched;
                lastFetchTimestamp = Date.now();
                return cachedData;
            }
        }
    } catch (error) {
        console.warn("[MarketData] API fetch error:", error);
    }

    if (liveStreamPrices.length > 0) {
        return liveStreamPrices;
    }

    if (cachedData.length > 0 && Date.now() - lastFetchTimestamp < 120000) {
        return cachedData;
    }

    return [];
};



