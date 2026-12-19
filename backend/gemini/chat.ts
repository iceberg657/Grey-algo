import { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  keySuffix,
  markKeyResult,
  markModelResult,
  MODEL_TIMEOUT_MS,
  sortModelsByHealth,
  withAbortableTimeout,
} from '../utils/trafficController.js';

const MODELS_TO_TRY = [
  'gemini-2.5-flash',       // Model 1
  'gemini-2.5-flash-lite',  // Model 2
  'gemini-3-flash-preview', // Model 3
  'gemini-3.1-flash-lite',  // Model 4
  'gemini-3.6-flash',       // Model 5
  'gemini-3.8-flash',       // Model 6
  'gemini-4-hydrogen',      // Model 7
  'gemini-helium',          // Model 8
];

function getModelAliases(model: string): string[] {
  return [model];
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { contents, systemInstruction, temperature = 0.3, selectedModel, apiKey: clientApiKey } = req.body;
  const orderedKeys = getOrderedKeysForLane('chat', clientApiKey);

  if (orderedKeys.length === 0) {
    console.error('[ChatProxy] No valid API key found.');
    return res.status(400).json({ error: 'Gemini API key not configured or invalid on server.' });
  }

  let clientAborted = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientAborted = true;
    }
  });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const safeWrite = (line: string) => {
    if (!clientAborted && !res.writableEnded && !res.destroyed) {
      res.write(line);
      if (typeof (res as any).flush === 'function') {
        (res as any).flush();
      }
    }
  };

  const heartbeat = setInterval(() => {
    safeWrite(': ping\n\n');
  }, 15000);

  const formattedContents = Array.isArray(contents)
    ? contents.length > 0 && contents[0].parts
      ? contents
      : [{ role: 'user', parts: contents }]
    : [{ role: 'user', parts: [{ text: String(contents) }] }];

  const rawModel = typeof selectedModel === 'string' && selectedModel.trim().length > 0 ? selectedModel.trim() : 'gemini-2.5-flash';
  const isAuto = rawModel === 'auto-select' || rawModel.toLowerCase().includes('auto');
  const chosenModel = isAuto ? MODELS_TO_TRY[0] : rawModel;

  const baseSequence = isAuto
    ? sortModelsByHealth([...MODELS_TO_TRY])
    : [chosenModel, ...sortModelsByHealth(MODELS_TO_TRY.filter((m) => m !== chosenModel && !chosenModel.startsWith(m)))];

  const modelSequence: string[] = [];
  for (const m of baseSequence) {
    if (m === 'auto-select') continue;
    for (const alias of getModelAliases(m)) {
      if (!modelSequence.includes(alias)) modelSequence.push(alias);
    }
  }

  let success = false;
  let lastError: any = null;

  try {
    for (const model of modelSequence) {
      if (clientAborted) break;
      for (const apiKey of orderedKeys.slice(0, 3)) {
        if (clientAborted) break;
        try {
          console.log(`[ChatProxy] Streaming with model: ${model} (key: ${keySuffix(apiKey)})`);
          const ai = new GoogleGenAI({
            apiKey,
            apiVersion: 'v1beta',
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });

          const isGemma = model.includes('gemma');
          let contentsForModel = formattedContents;

          if (isGemma && systemInstruction) {
            const systemPromptHeader = `[INSTITUTIONAL DIRECTIVES - MANDATORY PROTOCOL & FORMATTING]:\n${systemInstruction}\n\n[USER INQUIRY / TASK]:\n`;
            if (Array.isArray(formattedContents) && formattedContents.length > 0) {
              const firstTurn = formattedContents[0];
              const parts = firstTurn.parts && Array.isArray(firstTurn.parts) ? firstTurn.parts : [{ text: String(firstTurn) }];
              contentsForModel = [
                {
                  role: 'user',
                  parts: [{ text: systemPromptHeader }, ...parts],
                },
                ...formattedContents.slice(1),
              ];
            }
          }

          const lower = model.toLowerCase();
          const isGemini4 = lower.includes('gemini-4') || lower.includes('gemini-helium');
          const isGemini3 = lower.includes('gemini-3');
          const isGemini31Lite = lower.includes('3.1-flash-lite');
          const chatConfig: any = {
            systemInstruction: isGemma ? undefined : systemInstruction,
          };
          if (!isGemini4) {
            chatConfig.temperature = temperature;
          }
          if (isGemini4) {
            chatConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
          } else if (isGemini3) {
            chatConfig.thinkingConfig = {
              thinkingLevel: isGemini31Lite ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
            };
          }

          const stream = await withAbortableTimeout<any>(
            (signal) =>
              ai.models.generateContentStream({
                model,
                contents: contentsForModel,
                config: { ...chatConfig, abortSignal: signal },
              }),
            MODEL_TIMEOUT_MS,
            `Chat ${model}`
          );

          let chunkCount = 0;
          for await (const chunk of stream) {
            if (clientAborted) break;
            const parts = chunk?.candidates?.[0]?.content?.parts;
            const chunkText = Array.isArray(parts)
              ? parts.filter((p: any) => p && typeof p.text === 'string' && !p.thought).map((p: any) => p.text).join('') || chunk.text
              : chunk.text;
            if (chunkText) {
              chunkCount++;
              safeWrite(`data: ${JSON.stringify({ text: chunkText, model })}\n\n`);
            }
          }

          if (clientAborted) return;

          if (chunkCount > 0) {
            markKeyResult(apiKey);
            markModelResult(model);
            success = true;
            safeWrite(`data: [DONE]\n\n`);
            if (!res.writableEnded) res.end();
            return;
          }
        } catch (err: any) {
          lastError = err;
          markKeyResult(apiKey, err);
          markModelResult(model, err);
          console.warn(`[ChatProxy] Model ${model} note with key ${keySuffix(apiKey)}:`, err?.message || err);
          if (isModelLevelError(err) || !isKeyLevelError(err)) {
            break;
          }
        }
      }
    }

    if (!success && !clientAborted) {
      console.error('[ChatProxy] All models exhausted on server:', lastError?.message || lastError);
      safeWrite(`data: ${JSON.stringify({ error: lastError?.message || 'All models exhausted' })}\n\n`);
      safeWrite(`data: [DONE]\n\n`);
      if (!res.writableEnded) res.end();
    }
  } finally {
    clearInterval(heartbeat);
  }
}
