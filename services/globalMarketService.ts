import type { GlobalMarketAnalysis } from '../types';
import { GREYALPHA_IDENTITY } from './identity.js';
import { extractAndRepairJson, extractNonThoughtText } from '../utils/jsonSanitizer.js';

const STORAGE_KEY = 'greyquant_global_analysis';
const UPDATE_INTERVAL = 3600000; // 1 hour in milliseconds

const GLOBAL_MARKET_PROMPT = `
${GREYALPHA_IDENTITY}

**CRITICAL INSTRUCTION:** You are a chief market strategist. You MUST use the provided Google Search tool to fetch REAL-TIME data. Do NOT rely on training data.

**Instructions:**
1.  **LIVE SCAN:** Analyze the current price action, breaking news, and sentiment for these 4 key sectors RIGHT NOW:
    *   **US Equities:** Focus on S&P 500 (SPX).
    *   **Forex:** Focus on the US Dollar Index (DXY) and EUR/USD.
    *   **Commodities:** Focus on Gold (XAU/USD).
    *   **Crypto:** Focus on Bitcoin (BTC/USD).

2.  **Determine Bias:** For each sector, declare the immediate market structure as **'Bullish'**, **'Bearish'**, or **'Neutral'**.
3.  **Provide Rationale:** For each sector, provide a very short, punchy, one-sentence reason based on the LIVE search results.
4.  **Synthesize Global Summary:** Write a concise 1-2 sentence summary of the overall global risk sentiment.

**Output Format:**
Return ONLY a valid JSON object matching this structure:
{
  "sectors": [
    { "name": "US Equities", "asset": "SPX", "bias": "Bullish|Bearish|Neutral", "reason": "string" },
    { "name": "Forex", "asset": "DXY", "bias": "Bullish|Bearish|Neutral", "reason": "string" },
    { "name": "Commodities", "asset": "Gold", "bias": "Bullish|Bearish|Neutral", "reason": "string" },
    { "name": "Crypto", "asset": "BTC", "bias": "Bullish|Bearish|Neutral", "reason": "string" }
  ],
  "globalSummary": "string"
}
`;

export async function fetchGlobalMarketAnalysis(): Promise<GlobalMarketAnalysis> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 65000);
    try {
        const res = await fetch('/api/gemini/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'gemini-3.1-flash-lite',
                timeoutMs: 30000,
                contents: [{ parts: [{ text: GLOBAL_MARKET_PROMPT }] }],
                config: {
                    responseMimeType: 'application/json'
                }
            }),
            signal: controller.signal
        });

        if (!res.ok) {
            throw new Error(`Server global analysis failed (${res.status})`);
        }

        const data = await res.json();
        const responseText = extractNonThoughtText(data);
        if (!responseText) throw new Error("Empty response from AI");

        const parsed = extractAndRepairJson(responseText);
        
        const analysis: GlobalMarketAnalysis = {
            timestamp: Date.now(),
            sectors: parsed.sectors || [],
            globalSummary: parsed.globalSummary || 'Global sentiment stable across active trading sessions.'
        };

        localStorage.setItem(STORAGE_KEY, JSON.stringify(analysis));
        return analysis;
    } catch (error) {
        console.error("Failed to fetch global market analysis:", error);
        throw error;
    } finally {
        clearTimeout(timeoutId);
    }
}

export function getStoredGlobalAnalysis(): GlobalMarketAnalysis | null {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return null;
        
        const analysis: GlobalMarketAnalysis = JSON.parse(stored);
        return analysis;
    } catch (e) {
        console.error("Error reading global analysis from storage", e);
        return null;
    }
}

export async function getOrRefreshGlobalAnalysis(): Promise<GlobalMarketAnalysis> {
    const stored = getStoredGlobalAnalysis();
    
    if (stored) {
        const age = Date.now() - stored.timestamp;
        if (age < UPDATE_INTERVAL) {
            return stored;
        }
    }
    
    return fetchGlobalMarketAnalysis();
}
