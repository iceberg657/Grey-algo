import { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  DEFAULT_PATIENCE_BACKOFF_MS,
  DEFAULT_PATIENCE_MS,
  getOrderedKeysForLane,
  keySuffix,
  MODEL_TIMEOUT_MS,
  runQueuedGeminiWithPatience,
  withAbortableTimeout,
} from '../utils/trafficController.js';
import { extractAndRepairJson, extractNonThoughtText } from '../../utils/jsonSanitizer.js';

const STANDARD_FLASH_CASCADE = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
];

const LITE_CASCADE = [
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
];

function getModelAliases(model: string): string[] {
  const clean = model.replace(/^models\//, '');
  if (clean === 'gemma-4-26b') return ['gemma-4-26b-a4b-it', 'models/gemma-4-26b-a4b-it'];
  if (clean === 'gemma-4-31b') return ['gemma-4-31b-it', 'models/gemma-4-31b-it'];
  return [model];
}

function getEffectiveConfigForModel(targetModel: string, rawConfig: any, hasImage: boolean): any {
  const effectiveConfig: any = rawConfig ? { ...rawConfig } : {};
  const lower = targetModel.toLowerCase();
  const isGemini4 = lower.includes('gemini-4');
  const isGemini3 = lower.includes('gemini-3');
  const isGemini31Lite = lower.includes('3.1-flash-lite');
  const isJsonRequest =
    effectiveConfig.responseMimeType === 'application/json' || !!effectiveConfig.responseSchema;

  if (isGemini4) {
    delete effectiveConfig.temperature;
    delete effectiveConfig.topP;
    delete effectiveConfig.topK;
    delete effectiveConfig.candidateCount;
    if (effectiveConfig.thinkingConfig && 'thinkingBudget' in effectiveConfig.thinkingConfig) {
      const cleanedThinking = { ...effectiveConfig.thinkingConfig };
      delete cleanedThinking.thinkingBudget;
      effectiveConfig.thinkingConfig = cleanedThinking;
    }

    const requestedLevel = effectiveConfig.thinkingConfig?.thinkingLevel;
    if (requestedLevel === 'MINIMAL') {
      effectiveConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    } else if (!requestedLevel && isJsonRequest) {
      effectiveConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }
  } else if (isGemini3) {
    const requestedLevel = effectiveConfig.thinkingConfig?.thinkingLevel;
    if (requestedLevel === 'XHIGH') {
      effectiveConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
    } else if (!requestedLevel && isJsonRequest && !hasImage) {
      effectiveConfig.thinkingConfig = {
        thinkingLevel: isGemini31Lite ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
      };
    } else if (!requestedLevel && isJsonRequest && isGemini31Lite) {
      effectiveConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
    }
  }

  if (
    (isGemini3 || isGemini4) &&
    typeof effectiveConfig.maxOutputTokens === 'number' &&
    effectiveConfig.maxOutputTokens > 0 &&
    effectiveConfig.maxOutputTokens < 8192
  ) {
    effectiveConfig.maxOutputTokens = 8192;
  }

  return effectiveConfig;
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let clientAborted = false;
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      clientAborted = true;
      abortController.abort(new Error('Client aborted request'));
    }
  });

  const {
    model,
    contents,
    config,
    apiKey: clientApiKey,
    singleModel = false,
    timeoutMs: requestedTimeoutMs,
  } = req.body;

  const rawModel = typeof model === 'string' ? model.replace(/^models\//, '') : 'gemini-4-hydrogen';
  const isLite = rawModel.includes('lite') || rawModel.includes('gemma');

  const hasImage =
    Array.isArray(contents) &&
    contents.some((c: any) => Array.isArray(c?.parts) && c.parts.some((p: any) => !!p?.inlineData));

  const orderedKeys = getOrderedKeysForLane('analyze', clientApiKey);

  if (orderedKeys.length === 0) {
    console.error('[GeminiProxy] No valid API key found.');
    return res.status(400).json({ error: 'Gemini API key not configured or invalid. Please check your environment configuration.' });
  }

  const rawCascade = isLite ? LITE_CASCADE : STANDARD_FLASH_CASCADE;
  const filteredCascade = hasImage
    ? rawCascade.filter((m) => !m.toLowerCase().includes('gemma'))
    : rawCascade;

  const baseSequence = singleModel
    ? [rawModel]
    : filteredCascade.includes(rawModel)
      ? [rawModel, ...filteredCascade.filter((m) => m !== rawModel)]
      : [rawModel, ...filteredCascade];

  const modelSequence: string[] = [];
  for (const m of baseSequence) {
    if (hasImage && m.toLowerCase().includes('gemma')) continue;
    for (const alias of getModelAliases(m)) {
      if (!modelSequence.includes(alias)) modelSequence.push(alias);
    }
  }

  const perAttemptTimeoutMs =
    typeof requestedTimeoutMs === 'number' && requestedTimeoutMs >= 5000 && requestedTimeoutMs <= 45000
      ? requestedTimeoutMs
      : MODEL_TIMEOUT_MS;

  try {
    const plainResponse = await runQueuedGeminiWithPatience({
      lane: 'analyze',
      models: modelSequence,
      clientApiKey,
      maxPatienceMs: DEFAULT_PATIENCE_MS,
      backoffMs: DEFAULT_PATIENCE_BACKOFF_MS,
      abortSignal: abortController.signal,
      respectModelCooldowns: !singleModel,
      execute: async ({ model: targetModel, apiKey, wave, remainingPatienceMs }) => {
        console.log(
          `[GeminiProxy] Analyzing with ${targetModel} (key: ${keySuffix(apiKey)}, wave: ${wave + 1}) [Mode: ${isLite ? 'Sniper/Lite' : 'Standard Flash'}]`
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

        const isGemmaModel = targetModel.toLowerCase().includes('gemma');
        const effectiveConfig = getEffectiveConfigForModel(targetModel, config, hasImage);
        let contentsForModel = contents;

        if (isGemmaModel) {
          let schemaString = '';
          if (effectiveConfig.responseSchema) {
            schemaString =
              `\n[MANDATORY JSON RESPONSE SCHEMA]:\n` +
              JSON.stringify(effectiveConfig.responseSchema) +
              `\n\nYou must return a valid JSON object matching the above schema.\n\n`;
            delete effectiveConfig.responseSchema;
          }

          if (schemaString && Array.isArray(contents) && contents.length > 0) {
            const firstContent = { ...contents[0] };
            if (firstContent.parts && Array.isArray(firstContent.parts)) {
              firstContent.parts = [{ text: schemaString }, ...firstContent.parts];
            } else {
              firstContent.parts = [{ text: schemaString + '\n' + JSON.stringify(firstContent) }];
            }
            contentsForModel = [firstContent, ...contents.slice(1)];
            schemaString = '';
          }

          if (effectiveConfig.systemInstruction) {
            const sysInst =
              typeof effectiveConfig.systemInstruction === 'string'
                ? effectiveConfig.systemInstruction
                : JSON.stringify(effectiveConfig.systemInstruction);
            delete effectiveConfig.systemInstruction;

            if (Array.isArray(contents) && contents.length > 0) {
              const firstContent = { ...contents[0] };
              if (firstContent.parts && Array.isArray(firstContent.parts)) {
                firstContent.parts = [
                  ...(schemaString ? [{ text: schemaString }] : []),
                  { text: `[SYSTEM INSTRUCTIONS]:\n${sysInst}\n\n` },
                  ...firstContent.parts,
                ];
              } else {
                firstContent.parts = [
                  { text: schemaString + `[SYSTEM INSTRUCTIONS]:\n${sysInst}\n\n${JSON.stringify(firstContent)}` },
                ];
              }
              contentsForModel = [firstContent, ...contents.slice(1)];
            }
          }

          effectiveConfig.responseMimeType = 'application/json';
        }

        const attemptTimeout = Math.max(4000, Math.min(perAttemptTimeoutMs, remainingPatienceMs + 2000));
        const sdkResponse = await withAbortableTimeout(
          (signal) =>
            ai.models.generateContent({
              model: targetModel,
              contents: contentsForModel,
              config: { ...effectiveConfig, abortSignal: signal },
            }),
          attemptTimeout,
          `Gemini ${targetModel}`,
          abortController.signal
        );

        if (!sdkResponse || !sdkResponse.candidates || sdkResponse.candidates.length === 0) {
          throw new Error(`Model ${targetModel} returned empty candidates`);
        }

        const nonThoughtText = extractNonThoughtText(sdkResponse);
        const wantsJson =
          effectiveConfig.responseMimeType === 'application/json' ||
          !!effectiveConfig.responseSchema;

        if (wantsJson) {
          const parsed = extractAndRepairJson(nonThoughtText);
          const canonicalJson = JSON.stringify(parsed);
          const plain = JSON.parse(JSON.stringify(sdkResponse));
          plain.text = canonicalJson;
          if (Array.isArray(plain.candidates?.[0]?.content?.parts)) {
            const firstNonThoughtIdx = plain.candidates[0].content.parts.findIndex(
              (p: any) => p && typeof p.text === 'string' && !p.thought
            );
            if (firstNonThoughtIdx >= 0) {
              plain.candidates[0].content.parts[firstNonThoughtIdx].text = canonicalJson;
            } else {
              plain.candidates[0].content.parts = [{ text: canonicalJson }];
            }
          }
          return plain;
        }

        const plain = JSON.parse(JSON.stringify(sdkResponse));
        plain.text = nonThoughtText || sdkResponse.text || '';
        return plain;
      },
    });

    if (clientAborted) return;
    return res.status(200).json(plainResponse);
  } catch (lastError: any) {
    if (clientAborted || abortController.signal.aborted) return;
    console.error('[GeminiProxy] All queued patience attempts failed:', lastError?.message || lastError);
    const msgLower = String(lastError?.message || '').toLowerCase();
    const rawStatus = Number(lastError?.status || lastError?.code);
    const status = msgLower.includes('timeout')
      ? 504
      : Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
        ? rawStatus
        : msgLower.includes('503') || msgLower.includes('unavailable')
          ? 503
          : 500;
    return res.status(status).json({
      error: 'Internal server error during Gemini proxy',
      details: lastError?.message || String(lastError),
    });
  }
}
