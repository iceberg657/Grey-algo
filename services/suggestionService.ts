import type { MomentumAsset } from '../types';
import { GREYALPHA_IDENTITY } from './identity.js';
import { extractAndRepairJson, extractNonThoughtText } from '../utils/jsonSanitizer.js';

const CACHE_KEY = 'greyquant_asset_suggestions_v3';
const CACHE_DURATION = 60 * 60 * 1000; // 1-hour refresh cycle

const ALLOWED_ASSETS = `
1. MAJOR FX: EURUSD, USDJPY, GBPUSD, USDCHF, AUDUSD
2. MINOR FX: EURGBP, GBPJPY, AUDJPY, EURCHF
3. US INDICES: S&P 500 (SPX500), Dow Jones (US30), Nasdaq (NAS100)
4. UK INDICES: FTSE 100
5. CRYPTO: BTCUSD, ETHUSD
`;

const FALLBACK_SUGGESTIONS: { bullish: MomentumAsset[]; bearish: MomentumAsset[] } = {
    bullish: [
        { symbol: "EURUSD", momentum: "Bullish", reason: "Institutional demand mitigation and buy-side volume continuation.", trend1Hr: "Bullish", trend4Hr: "Bullish" },
        { symbol: "NAS100", momentum: "Bullish", reason: "Expansion above swing high with structural bull market shift.", trend1Hr: "Bullish", trend4Hr: "Bullish" },
        { symbol: "BTCUSD", momentum: "Bullish", reason: "Accumulation pattern after Asian session low liquidity sweep.", trend1Hr: "Bullish", trend4Hr: "Bullish" },
        { symbol: "GBPUSD", momentum: "Bullish", reason: "High-volume buying pressure and breaker block retest.", trend1Hr: "Bullish", trend4Hr: "Bullish" }
    ],
    bearish: [
        { symbol: "USDJPY", momentum: "Bearish", reason: "Rejection at key HTF supply zone with bearish displacement.", trend1Hr: "Bearish", trend4Hr: "Bearish" },
        { symbol: "USDCHF", momentum: "Bearish", reason: "Persistent selling volume confirming downward market structure.", trend1Hr: "Bearish", trend4Hr: "Bearish" },
        { symbol: "FTSE 100", momentum: "Bearish", reason: "Distribution pattern below prior day liquidity pool.", trend1Hr: "Bearish", trend4Hr: "Bearish" },
        { symbol: "EURGBP", momentum: "Bearish", reason: "Bearish divergence on 1-hour and 4-hour order flow.", trend1Hr: "Bearish", trend4Hr: "Bearish" }
    ]
};

function getApiOrigin(): string {
    if (typeof window !== 'undefined') return '';
    const port = process.env.PORT || 3000;
    return `http://127.0.0.1:${port}`;
}

export async function fetchAssetSuggestions(): Promise<{ bullish: MomentumAsset[], bearish: MomentumAsset[] }> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 65000);
    try {
        const prompt = `
    ${GREYALPHA_IDENTITY}

    **TASK:** You are a specialized Market Scanner. Identify the top 4 bullish and top 4 bearish currency pairs from the allowed list that are being most actively traded at the start of the current trading day.

    **ALLOWED ASSET POOL:**
    ${ALLOWED_ASSETS}

    **CRITERIA:**
    - Analyze the most recent price action and volume (last 1-4 hours).
    - Focus on assets with the highest trading volume and activity at the start of the day.
    - **BULLISH:** Identify pairs showing strong upward momentum or high-volume buying pressure.
    - **BEARISH:** Identify pairs showing strong downward momentum or high-volume selling pressure.
    - Provide a concise, one-sentence reason for each selection.
    - Analyze and determine the trend specifically on the 1-hour (trend1Hr) and 4-hour (trend4Hr) timeframes.

    **JSON OUTPUT FORMAT:**
    {
      "bullish": [
        { "symbol": "string", "momentum": "Bullish", "reason": "string" }
      ],
      "bearish": [
        { "symbol": "string", "momentum": "Bearish", "reason": "string" }
      ]
    }
    `;

        const origin = getApiOrigin();
        const res = await fetch(`${origin}/api/gemini/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'gemini-3.1-flash-lite',
                timeoutMs: 30000,
                contents: [{ parts: [{ text: prompt }] }],
                config: {
                    responseMimeType: 'application/json'
                }
            }),
            signal: controller.signal
        });

        if (!res.ok) {
            console.warn(`[suggestionService] Server failed suggestions (${res.status}), serving defaults.`);
            return FALLBACK_SUGGESTIONS;
        }

        const data = await res.json();
        const rawText = extractNonThoughtText(data);
        if (!rawText) return FALLBACK_SUGGESTIONS;

        const parsed = extractAndRepairJson(rawText);
        if (Array.isArray(parsed?.bullish) && Array.isArray(parsed?.bearish) && parsed.bullish.length > 0) {
            return parsed;
        }
        return FALLBACK_SUGGESTIONS;
    } catch (err) {
        console.warn('[suggestionService] fetchAssetSuggestions caught error, using fallback:', err);
        return FALLBACK_SUGGESTIONS;
    } finally {
        clearTimeout(timeoutId);
    }
}

async function enrichWithDerivTrends(assets: MomentumAsset[], token: string): Promise<MomentumAsset[]> {
    const origin = getApiOrigin();
    const enriched = await Promise.all(assets.map(async (asset) => {
        try {
            const symbol = asset.symbol;
            let baseUrl = `${origin}/api/derivData?symbol=${symbol}&history=true`;
            let tokenStr = token ? `&token=${encodeURIComponent(token)}` : '';
            
            const res1h = await fetch(`${baseUrl}&granularity=3600${tokenStr}`);
            let data1h = await res1h.json();
            
            const getTrend = (data: any) => {
                if (!data || !data.candles || data.candles.length < 5) return undefined;
                const closePrices = data.candles.slice(-5).map((c: any) => c.close);
                const first = closePrices[0];
                const last = closePrices[closePrices.length - 1];
                if (last > first) return 'Bullish';
                if (last < first) return 'Bearish';
                return 'Neutral';
            };
            
            const trend1HrDeriv = getTrend(data1h);
            const trend4HrDeriv = asset.momentum; // Ensure 4Hr trend always matches momentum as requested
            
            return {
                ...asset,
                trend1Hr: trend1HrDeriv || asset.trend1Hr || 'Neutral',
                trend4Hr: trend4HrDeriv,
            };
        } catch (e) {
            console.warn(`Failed to enrich ${asset.symbol} via Deriv:`, e);
            return {
                ...asset,
                trend1Hr: asset.trend1Hr || 'Neutral',
                trend4Hr: asset.momentum
            };
        }
    }));
    return enriched;
}

export async function getOrRefreshSuggestions(force: boolean = false) {
    const now = Date.now();
    let cachedData: any = null;
    
    // 1. Retrieve cache first
    const cachedStr = typeof window !== 'undefined' ? localStorage.getItem(CACHE_KEY) : null;
    if (cachedStr) {
        try {
            cachedData = JSON.parse(cachedStr);
        } catch (e) {
            if (typeof window !== 'undefined') localStorage.removeItem(CACHE_KEY);
        }
    }

    // 2. Check if cache is valid
    const isValid = cachedData && 
                    (now - cachedData.timestamp < CACHE_DURATION) && 
                    cachedData.data && 
                    Array.isArray(cachedData.data.bullish) && 
                    Array.isArray(cachedData.data.bearish) &&
                    (cachedData.data.bullish.length === 0 || cachedData.data.bullish[0].trend1Hr !== undefined);

    if (!force && isValid) {
        return { bullish: cachedData.data.bullish || [], bearish: cachedData.data.bearish || [], nextUpdate: cachedData.timestamp + CACHE_DURATION };
    }

    // 3. Attempt Refresh
    try {
        const { bullish, bearish } = await fetchAssetSuggestions();
        
        // Grab token to enrich
        let token = '';
        const userSettingsRaw = typeof window !== 'undefined' ? localStorage.getItem('greyquant_user_settings') : null;
        if (userSettingsRaw) {
            try {
                token = JSON.parse(userSettingsRaw).derivApiToken || '';
            } catch (e) {}
        }
        
        const enrichedBullish = await enrichWithDerivTrends(bullish, token);
        const enrichedBearish = await enrichWithDerivTrends(bearish, token);

        if (enrichedBullish.length > 0 || enrichedBearish.length > 0) {
            // SUCCESS: Update Cache
            if (typeof window !== 'undefined') {
                localStorage.setItem(CACHE_KEY, JSON.stringify({
                    timestamp: now,
                    data: { bullish: enrichedBullish, bearish: enrichedBearish }
                }));
            }
            return { bullish: enrichedBullish, bearish: enrichedBearish, nextUpdate: now + CACHE_DURATION };
        }
    } catch (error) {
        console.error("Queue sync failure, falling back to cache:", error);
    }

    // 4. FAIL-SAFE: Return stale cache if API failed
    // This prevents the "disappearing content" issue after 30 mins
    if (cachedData && cachedData.data && Array.isArray(cachedData.data.bullish) && Array.isArray(cachedData.data.bearish)) {
        console.warn("Serving stale suggestion data due to API failure.");
        // Extend the stale cache lifetime slightly to prevent hammering the API immediately again
        return { bullish: cachedData.data.bullish, bearish: cachedData.data.bearish, nextUpdate: now + 60000 }; 
    }

    // 5. Absolute Failure (No cache, API down)
    return { bullish: [], bearish: [], nextUpdate: now + 5000 };
}
