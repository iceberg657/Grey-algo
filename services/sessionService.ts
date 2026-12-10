import { extractAndRepairJson, extractNonThoughtText } from '../utils/jsonSanitizer.js';

export async function fetchSessionAnalysis(session: string) {
  const prompt = `Analyze the ${session} session. Provide a market signal (BUY or SELL) based on technical analysis. You MUST choose either BUY or SELL. Do not use NEUTRAL. Return ONLY valid JSON: {
  "signal": "string",
  "confidence": number,
  "economic_events": [{"event": "string", "impact": "string", "significance": "string"}],
  "market_sentiment": {"bullish": ["string"], "bearish": ["string"]},
  "suggested_trading_assets": [{"asset": "string", "reasoning": "string"}]
  }`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 65000);

  try {
    const res = await fetch('/api/gemini/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-3.1-flash-lite',
        timeoutMs: 30000,
        contents: [{ parts: [{ text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
        }
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      throw new Error(`Server failed to analyze session (${res.status})`);
    }

    const data = await res.json();
    const rawText = extractNonThoughtText(data);
    if (!rawText) {
      throw new Error("No analysis generated.");
    }

    return extractAndRepairJson(rawText);
  } finally {
    clearTimeout(timeoutId);
  }
}
