import crypto from 'node:crypto';
import { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  enqueueGeminiRequest,
  getOrderedKeysForLane,
  isKeyLevelError,
  isTransientCapacityError,
  keySuffix,
  markKeyResult,
  MODEL_TIMEOUT_MS,
  withAbortableTimeout,
} from '../utils/trafficController.js';
import { extractAndRepairJson, extractNonThoughtText } from '../../utils/jsonSanitizer.js';

export const PRIMARY_EVENT_MODEL = 'gemini-4-hydrogen'; // Model 7
export const EVENT_RETRY_WAIT_MS = 5000;
const EVENT_MAX_PATIENCE_MS = 10 * 60 * 1000; // Wait & auto-retry up to 10 minutes
const EVENT_INITIAL_WAIT_MS = 20000; // Long-poll window before returning 202 queued status
const EVENT_COMPLETED_CACHE_TTL_MS = 5 * 60 * 1000;
const EVENT_FAILED_TTL_MS = 15 * 1000;

export type EventJobStatus =
  | 'queued'
  | 'running'
  | 'waiting_retry'
  | 'completed'
  | 'failed';

interface EventAnalysisJob {
  jobKey: string;
  eventTitle: string;
  currency: string;
  status: EventJobStatus;
  model: string;
  attempt: number;
  retryDelayMs: number;
  nextRetryAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  analysis: any | null;
  promise: Promise<void>;
}

const eventAnalysisJobs = new Map<string, EventAnalysisJob>();

const EVENT_ANALYSIS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    eventTitle: { type: Type.STRING },
    currency: { type: Type.STRING },
    impactRating: { type: Type.STRING },
    overview: { type: Type.STRING },
    directionalBias: { type: Type.STRING, enum: ['BULLISH', 'BEARISH', 'NEUTRAL_VOLATILE'] },
    biasHeadline: { type: Type.STRING },
    pairOutcomeRules: { type: Type.ARRAY, items: { type: Type.STRING } },
    assetsToBuy: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          symbol: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['symbol', 'reason'],
      },
    },
    assetsToSell: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          symbol: { type: Type.STRING },
          reason: { type: Type.STRING },
        },
        required: ['symbol', 'reason'],
      },
    },
    fundamentalReasons: { type: Type.ARRAY, items: { type: Type.STRING } },
    volatilityWarning: { type: Type.STRING },
  },
  required: [
    'eventTitle',
    'currency',
    'impactRating',
    'overview',
    'directionalBias',
    'biasHeadline',
    'pairOutcomeRules',
    'assetsToBuy',
    'assetsToSell',
    'fundamentalReasons',
    'volatilityWarning',
  ],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildEventJobKey(event: any, customUserPrompt?: string): string {
  const payload = {
    id: String(event?.id || '').trim(),
    currency: String(event?.currency || '').toUpperCase().trim(),
    title: String(event?.title || '').trim(),
    time: String(event?.time || '').trim(),
    actual: String(event?.actual || 'Pending').trim(),
    forecast: String(event?.forecast || '-').trim(),
    prompt: String(customUserPrompt || '').trim(),
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, 24);
}

function pruneStaleEventJobs() {
  const now = Date.now();
  for (const [key, job] of eventAnalysisJobs.entries()) {
    if (
      job.status === 'completed' &&
      job.completedAt &&
      now - job.completedAt > EVENT_COMPLETED_CACHE_TTL_MS
    ) {
      eventAnalysisJobs.delete(key);
    } else if (
      job.status === 'failed' &&
      now - job.updatedAt > EVENT_FAILED_TTL_MS
    ) {
      eventAnalysisJobs.delete(key);
    }
  }
}

function isHardClientError(err: any): boolean {
  if (isKeyLevelError(err)) return false;
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();
  if (status === 400 && !isTransientCapacityError(err)) {
    return true;
  }
  if (status === 404 || msg.includes('not found')) {
    return true;
  }
  return false;
}

function buildEventPrompt(event: any, customUserPrompt?: string): {
  prompt: string;
  currency: string;
  eventTitle: string;
} {
  const currency = String(event.currency).toUpperCase().trim();
  const eventTitle = String(event.title).trim();
  const forecast = event.forecast || '-';
  const previous = event.previous || '-';
  const actual = event.actual || 'Pending';
  const impact = String(event.impact || 'high').toUpperCase();
  const releaseTime = event.time || 'Upcoming';

  const prompt = `You are the Chief Macroeconomic & Quantitative Fundamental Strategist at GreyAlpha.
You are analyzing an upcoming high-impact financial news event to provide explicit currency pair impact directions for quantitative and retail traders.

EVENT DETAILS:
- Event Title: ${eventTitle}
- Base Currency: ${currency}
- Volatility Impact Rating: ${impact}
- Release Time (UTC): ${releaseTime}
- Consensus Forecast: ${forecast}
- Previous Reading: ${previous}
- Actual Release Figure: ${actual}
${customUserPrompt ? `- User Context: "${customUserPrompt}"` : ''}

CRITICAL INSTRUCTIONS - DO NOT INCLUDE NUMERIC ENTRY ZONES, STOP LOSSES, OR TAKE PROFIT LEVELS.
Traders do NOT want tight price levels during news releases because market spreads expand rapidly.
Instead, traders need clear directional pair rules (XXX/USD SELL, USD/XXX BUY), explicit lists of assets to BUY, explicit lists of assets to SELL, and fundamental reasons.

CURRENCY PAIR DIRECTIONAL FORMATTING RULES:
1. When Base Currency is USD:
   - If USD News is BULLISH (Positive economic data for USD):
     * Rule: "XXXUSD will SELL" and "USDXXX will BUY"
     * ASSETS TO BUY: USDJPY, USDCAD, USDCHF
     * ASSETS TO SELL: EURUSD, GBPUSD, AUDUSD, NZDUSD, XAUUSD (Gold)
   - If USD News is BEARISH (Negative economic data for USD):
     * Rule: "XXXUSD will BUY" and "USDXXX will SELL"
     * ASSETS TO BUY: EURUSD, GBPUSD, AUDUSD, NZDUSD, XAUUSD (Gold)
     * ASSETS TO SELL: USDJPY, USDCAD, USDCHF

2. When Base Currency is EUR:
   - If EUR News is BULLISH: EURUSD will BUY, EURJPY will BUY, EURGBP will BUY, EURCAD will BUY.
   - If EUR News is BEARISH: EURUSD will SELL, EURJPY will SELL, EURGBP will SELL, EURCAD will SELL.

3. When Base Currency is GBP:
   - If GBP News is BULLISH: GBPUSD will BUY, GBPJPY will BUY, EURGBP will SELL, GBPCAD will BUY.
   - If GBP News is BEARISH: GBPUSD will SELL, GBPJPY will SELL, EURGBP will BUY, GBPCAD will SELL.

4. When Base Currency is JPY:
   - If JPY News is BULLISH (Hawkish BOJ / Strong Yen):
     * Rule: "USDJPY will SELL, EURJPY will SELL, GBPJPY will SELL"
     * ASSETS TO SELL: USDJPY, EURJPY, GBPJPY, CADJPY, AUDJPY
   - If JPY News is BEARISH (Dovish BOJ / Weak Yen):
     * Rule: "USDJPY will BUY, EURJPY will BUY, GBPJPY will BUY"
     * ASSETS TO BUY: USDJPY, EURJPY, GBPJPY, CADJPY, AUDJPY

You MUST respond strictly with valid JSON matching this exact schema:
{
  "eventTitle": "${eventTitle}",
  "currency": "${currency}",
  "impactRating": "${impact}",
  "overview": "Clear 2-sentence institutional summary of what this event measures and why central banks watch it.",
  "directionalBias": "BULLISH" | "BEARISH" | "NEUTRAL_VOLATILE",
  "biasHeadline": "BULLISH ${currency} (or BEARISH ${currency})",
  "pairOutcomeRules": [
    "Exact rule 1 (e.g. XXXUSD will SELL)",
    "Exact rule 2 (e.g. USDXXX will BUY)"
  ],
  "assetsToBuy": [
    { "symbol": "USDJPY", "reason": "Strong USD yield differential driving upside momentum" },
    { "symbol": "USDCAD", "reason": "Capital flows into USD following hawkish inflation release" }
  ],
  "assetsToSell": [
    { "symbol": "EURUSD", "reason": "Euro pressure relative to surging US Treasury yields" },
    { "symbol": "XAUUSD", "reason": "Gold vulnerability as real yields and US dollar index rally" }
  ],
  "fundamentalReasons": [
    "Primary economic reason detailing central bank interest rate expectations and inflation trajectory.",
    "Secondary market driver explaining yield spread differentials and risk sentiment."
  ],
  "volatilityWarning": "Execution advice on spread expansion and slippage during news releases."
}`;

  return { prompt, currency, eventTitle };
}

async function runSingleModel7Attempt(prompt: string, attemptNumber: number): Promise<any> {
  return enqueueGeminiRequest('event', async () => {
    const orderedKeys = getOrderedKeysForLane('event');
    if (orderedKeys.length === 0) {
      throw new Error('No Gemini API key available on server.');
    }

    // Rotate starting key cleanly on each retry wave
    const startIdx = (attemptNumber - 1) % orderedKeys.length;
    const rotatedKeys = [
      ...orderedKeys.slice(startIdx),
      ...orderedKeys.slice(0, startIdx),
    ];

    let lastAttemptError: any = null;
    let transientTriesInWave = 0;

    for (const apiKey of rotatedKeys) {
      try {
        console.log(
          `[AnalyzeEventQueue] Attempt #${attemptNumber} using Model 7 (${PRIMARY_EVENT_MODEL}, key: ${keySuffix(apiKey)})`
        );

        const ai = new GoogleGenAI({
          apiKey,
          apiVersion: 'v1beta',
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const response = await withAbortableTimeout(
          (signal) =>
            ai.models.generateContent({
              model: PRIMARY_EVENT_MODEL,
              contents: prompt,
              config: {
                responseMimeType: 'application/json',
                responseSchema: EVENT_ANALYSIS_SCHEMA,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                abortSignal: signal,
              },
            }),
          MODEL_TIMEOUT_MS,
          `AnalyzeEvent ${PRIMARY_EVENT_MODEL}`
        );

        const rawText = extractNonThoughtText(response);
        const parsedData = extractAndRepairJson(rawText);

        markKeyResult(apiKey);
        return parsedData;
      } catch (err: any) {
        lastAttemptError = err;
        markKeyResult(apiKey, err);
        console.warn(
          `[AnalyzeEventQueue] Model 7 (${PRIMARY_EVENT_MODEL}) key ${keySuffix(apiKey)} failed on attempt #${attemptNumber}: ${err?.message || err}`
        );

        if (isHardClientError(err)) {
          throw err;
        }

        if (isKeyLevelError(err)) {
          // Try next available API key immediately on 429/401/403
          continue;
        }

        // For 503 / unavailable / timeout, try at most 1 backup key in this wave before entering the 5s retry wait
        transientTriesInWave++;
        if (transientTriesInWave < 2 && rotatedKeys.length > 1) {
          continue;
        }
        break;
      }
    }

    throw lastAttemptError || new Error(`Model 7 (${PRIMARY_EVENT_MODEL}) is currently unavailable`);
  });
}

async function processEventAnalysisJob(job: EventAnalysisJob, prompt: string): Promise<void> {
  const startedAt = Date.now();

  while (true) {
    job.attempt += 1;
    job.status = 'running';
    job.nextRetryAt = null;
    job.updatedAt = Date.now();

    try {
      const parsedData = await runSingleModel7Attempt(prompt, job.attempt);
      job.analysis = parsedData;
      job.status = 'completed';
      job.completedAt = Date.now();
      job.updatedAt = Date.now();
      job.nextRetryAt = null;
      job.lastError = null;
      console.log(
        `[AnalyzeEventQueue] Job ${job.jobKey} (${job.eventTitle}) completed by Model 7 (${PRIMARY_EVENT_MODEL}) on attempt #${job.attempt}`
      );
      return;
    } catch (err: any) {
      const message = err?.message || String(err);
      job.lastError = message;
      job.updatedAt = Date.now();

      if (isHardClientError(err)) {
        job.status = 'failed';
        job.nextRetryAt = null;
        console.error(
          `[AnalyzeEventQueue] Job ${job.jobKey} failed permanently with non-retryable error: ${message}`
        );
        return;
      }

      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs >= EVENT_MAX_PATIENCE_MS) {
        job.status = 'failed';
        job.nextRetryAt = null;
        console.error(
          `[AnalyzeEventQueue] Job ${job.jobKey} exceeded max patience (${Math.round(elapsedMs / 1000)}s) after ${job.attempt} Model 7 attempts.`
        );
        return;
      }

      // Wait exactly 5 seconds and auto-retry Model 7 while keeping the request saved in the queue
      job.status = 'waiting_retry';
      job.nextRetryAt = Date.now() + EVENT_RETRY_WAIT_MS;
      console.warn(
        `[AnalyzeEventQueue] Model 7 unavailable for "${job.eventTitle}" (${message}). Saved in queue (${job.jobKey}); waiting ${EVENT_RETRY_WAIT_MS / 1000}s before auto-retry #${job.attempt + 1}...`
      );
      await sleep(EVENT_RETRY_WAIT_MS);
    }
  }
}

function serializeJobStatus(job: EventAnalysisJob) {
  const nextRetryInMs = job.nextRetryAt ? Math.max(0, job.nextRetryAt - Date.now()) : 0;
  return {
    success: job.status === 'completed',
    queued: job.status === 'queued' || job.status === 'running' || job.status === 'waiting_retry',
    jobKey: job.jobKey,
    status: job.status,
    modelUsed: job.model,
    attempt: job.attempt,
    retryDelayMs: job.retryDelayMs,
    nextRetryInMs,
    lastError: job.lastError,
    ...(job.status === 'completed' && job.analysis ? { analysis: job.analysis } : {}),
    ...(job.status === 'failed'
      ? {
          error: 'Failed to generate event analysis with Model 7',
          details: job.lastError,
        }
      : {}),
  };
}

export async function analyzeEventStatusHandler(req: Request, res: Response) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  pruneStaleEventJobs();
  const jobKey = String(req.query.jobKey || '').trim();
  if (!jobKey) {
    return res.status(400).json({ error: 'Missing jobKey parameter' });
  }

  const job = eventAnalysisJobs.get(jobKey);
  if (!job) {
    return res.status(404).json({ error: 'Queued event analysis job not found' });
  }

  const payload = serializeJobStatus(job);
  if (job.status === 'completed') {
    return res.status(200).json(payload);
  }
  if (job.status === 'failed') {
    return res.status(500).json(payload);
  }
  return res.status(202).json(payload);
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  pruneStaleEventJobs();

  const { event, customUserPrompt, attempt: rawAttempt } = req.body;
  if (!event || !event.title || !event.currency) {
    return res.status(400).json({ error: 'Missing or invalid economic event data' });
  }

  const orderedKeys = getOrderedKeysForLane('event');
  if (orderedKeys.length === 0) {
    return res.status(500).json({ error: 'No Gemini API key available on server.' });
  }

  const jobKey = buildEventJobKey(event, customUserPrompt);
  const { prompt, currency, eventTitle } = buildEventPrompt(event, customUserPrompt);

  // On stateless Vercel serverless functions, background timers freeze once the HTTP response ends.
  // Execute one full Model 7 wave synchronously; if Model 7 is unavailable, return 202 serverlessRetry
  // so the deduplicated client queue waits 5s and retries the next key-rotated wave cleanly.
  if (process.env.VERCEL) {
    const attemptNumber = Math.max(1, Number(rawAttempt) || 1);
    try {
      const parsedData = await runSingleModel7Attempt(prompt, attemptNumber);
      return res.status(200).json({
        success: true,
        queued: false,
        jobKey,
        status: 'completed',
        modelUsed: PRIMARY_EVENT_MODEL,
        attempt: attemptNumber,
        retryDelayMs: EVENT_RETRY_WAIT_MS,
        nextRetryInMs: 0,
        lastError: null,
        analysis: parsedData,
      });
    } catch (err: any) {
      const message = err?.message || String(err);
      if (isHardClientError(err)) {
        return res.status(500).json({
          success: false,
          queued: false,
          jobKey,
          status: 'failed',
          modelUsed: PRIMARY_EVENT_MODEL,
          attempt: attemptNumber,
          error: 'Failed to generate event analysis with Model 7',
          details: message,
        });
      }
      return res.status(202).json({
        success: false,
        queued: true,
        serverlessRetry: true,
        jobKey,
        status: 'waiting_retry',
        modelUsed: PRIMARY_EVENT_MODEL,
        attempt: attemptNumber,
        retryDelayMs: EVENT_RETRY_WAIT_MS,
        nextRetryInMs: EVENT_RETRY_WAIT_MS,
        lastError: message,
      });
    }
  }

  let job = eventAnalysisJobs.get(jobKey);

  if (job && job.status === 'completed' && job.analysis) {
    return res.status(200).json({
      ...serializeJobStatus(job),
      deduplicated: true,
    });
  }

  if (
    job &&
    (job.status === 'queued' || job.status === 'running' || job.status === 'waiting_retry')
  ) {
    console.log(
      `[AnalyzeEventQueue] Deduplicated request for "${eventTitle}" — joining existing queued job ${jobKey} (attempt #${job.attempt}, status: ${job.status})`
    );
  } else {
    job = {
      jobKey,
      eventTitle,
      currency,
      status: 'queued',
      model: PRIMARY_EVENT_MODEL,
      attempt: 0,
      retryDelayMs: EVENT_RETRY_WAIT_MS,
      nextRetryAt: null,
      lastError: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      completedAt: null,
      analysis: null,
      promise: Promise.resolve(),
    };
    job.promise = processEventAnalysisJob(job, prompt);
    eventAnalysisJobs.set(jobKey, job);
  }

  // Wait up to EVENT_INITIAL_WAIT_MS so fast successes return 200 immediately;
  // if Model 7 is unavailable and waiting 5s retries in queue, return 202 so client tracks the saved job cleanly without duplicating.
  const outcome = await Promise.race([
    job.promise.then(() => 'settled' as const),
    sleep(EVENT_INITIAL_WAIT_MS).then(() => 'pending' as const),
  ]);

  const payload = serializeJobStatus(job);

  if (outcome === 'settled') {
    if (job.status === 'completed' && job.analysis) {
      return res.status(200).json(payload);
    }
    return res.status(500).json(payload);
  }

  return res.status(202).json(payload);
}
