import { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  cachedSingleFlight,
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  markKeyResult,
  markModelResult,
  MODEL_TIMEOUT_MS,
  withAbortableTimeout,
} from '../utils/trafficController.js';
import { extractAndRepairJson, extractNonThoughtText } from '../../utils/jsonSanitizer.js';

function generate2KTokenBenchmarkPayload(): string {
  const chunks: string[] = [];
  chunks.push('DIAGNOSTIC BENCHMARK: 2,000 TOKEN MODEL STABILITY & THROUGHPUT TEST');
  chunks.push('Timestamp: ' + new Date().toISOString());
  chunks.push('Evaluating Neural Link Ingestion Latency, Token Deserialization, and Structural Confluence Processing.');

  for (let i = 1; i <= 35; i++) {
    const epoch = 1715000000 + i * 900;
    const o = (39500 + Math.sin(i) * 150).toFixed(2);
    const h = (Number(o) + 35.5).toFixed(2);
    const l = (Number(o) - 28.2).toFixed(2);
    const c = (Number(o) + Math.cos(i) * 20).toFixed(2);
    const vol = Math.floor(800 + Math.random() * 1200);
    chunks.push(
      `[BAR_${i.toString().padStart(2, '0')}] epoch:${epoch} O:${o} H:${h} L:${l} C:${c} V:${vol} DOM_BID_VOL:${vol * 2} DOM_ASK_VOL:${Math.floor(vol * 1.8)} SPREAD_PIPS:1.2 IMBALANCE:1.15`
    );
  }

  chunks.push(
    "TASK: Verify model integrity. Return JSON with status: 'ONLINE', latencyCheck: 'PASSED', tokenCapacity: 2000, and recommendedAction: 'EXECUTE'."
  );
  return chunks.join('\n');
}

export default async function healthTestHandler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { model = 'gemini-4-hydrogen', apiKey: clientApiKey } = req.body;
  const cleanedModel = typeof model === 'string' ? model.replace(/^models\//, '') : 'gemini-4-hydrogen';
  const rawModel =
    !cleanedModel || cleanedModel === 'auto-select' || cleanedModel.toLowerCase().includes('auto')
      ? 'gemini-4-hydrogen'
      : cleanedModel;

  const orderedKeys = getOrderedKeysForLane('health', clientApiKey);

  if (orderedKeys.length === 0) {
    return res.status(400).json({
      status: 'OFFLINE',
      error: 'Gemini API keys unavailable for latency probe.',
      latencyMs: 0,
      trafficHoldUp: true,
    });
  }

  try {
    const payload = await cachedSingleFlight(
      `healthTest:${rawModel}`,
      3000,
      10000,
      async () => {
        const testPayload = generate2KTokenBenchmarkPayload();
        const startTime = Date.now();
        let lastError: any = null;

        for (const apiKey of orderedKeys.slice(0, 3)) {
          try {
            const ai = new GoogleGenAI({
              apiKey,
              apiVersion: 'v1beta',
              httpOptions: {
                headers: {
                  'User-Agent': 'aistudio-build',
                },
              },
            });
            const lower = rawModel.toLowerCase();
            const isGemini4 = lower.includes('gemini-4') || lower.includes('gemini-helium');
            const isGemini3 = lower.includes('gemini-3');
            const isGemini31Lite = lower.includes('3.1-flash-lite');
            const probeConfig: any = {
              responseMimeType: 'application/json',
            };
            if (isGemini4) {
              probeConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
            } else if (isGemini3) {
              probeConfig.thinkingConfig = {
                thinkingLevel: isGemini31Lite ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
              };
            } else {
              probeConfig.temperature = 0.1;
            }

            const probeRes = await withAbortableTimeout(
              (signal) =>
                ai.models.generateContent({
                  model: rawModel,
                  contents: [{ role: 'user', parts: [{ text: testPayload }] }],
                  config: { ...probeConfig, abortSignal: signal },
                }),
              MODEL_TIMEOUT_MS,
              `HealthTest ${rawModel}`
            );

            const rawText = extractNonThoughtText(probeRes);
            if (rawText) {
              extractAndRepairJson(rawText);
            }

            markKeyResult(apiKey);
            markModelResult(rawModel);
            const latencyMs = Date.now() - startTime;
            const isHoldUp = latencyMs > 1500;
            const status = latencyMs < 600 ? 'OPTIMAL' : latencyMs <= 1500 ? 'MODERATE' : 'HOLD_UP';

            return {
              ok: true as const,
              body: {
                status,
                model: rawModel,
                latencyMs,
                trafficHoldUp: isHoldUp,
                testedTokens: 2048,
                throughput: Math.round(2048 / Math.max(0.05, latencyMs / 1000)),
                summary: isHoldUp
                  ? `Traffic hold-up detected (${latencyMs}ms latency). High data queue.`
                  : `Model online & stable (${latencyMs}ms latency, ~2,000 tokens tested).`,
                timestamp: Date.now(),
              },
            };
          } catch (err: any) {
            lastError = err;
            markKeyResult(apiKey, err);
            markModelResult(rawModel, err);
            if (isModelLevelError(err) || !isKeyLevelError(err)) {
              break;
            }
          }
        }

        const latencyMs = Date.now() - startTime;
        return {
          ok: false as const,
          body: {
            status: 'OFFLINE',
            model: rawModel,
            latencyMs,
            trafficHoldUp: true,
            error: lastError?.message || 'Model probe timed out',
            summary: 'Model link offline or rate-limited. Hold-up active.',
            timestamp: Date.now(),
          },
        };
      },
      { isValid: (val) => val?.ok === true }
    );

    return res.status(payload.ok ? 200 : 502).json(payload.body);
  } catch (error: any) {
    return res.status(502).json({
      status: 'OFFLINE',
      model: rawModel,
      latencyMs: 0,
      trafficHoldUp: true,
      error: error?.message || 'Model probe timed out',
      summary: 'Model link offline or rate-limited. Hold-up active.',
      timestamp: Date.now(),
    });
  }
}
