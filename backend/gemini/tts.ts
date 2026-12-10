import { Request, Response } from 'express';
import { GoogleGenAI, Modality } from '@google/genai';
import {
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  markKeyResult,
  markModelResult,
  MODEL_TIMEOUT_MS,
  sortModelsByHealth,
  withAbortableTimeout,
} from '../utils/trafficController.js';

const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { text } = req.body;
  if (!text) {
    return res.status(400).json({ error: 'Missing text for TTS' });
  }

  const orderedKeys = getOrderedKeysForLane('tts');
  if (orderedKeys.length === 0) {
    return res.status(500).json({ error: 'Gemini API key not configured on server' });
  }

  let lastErr: any = null;
  for (const model of sortModelsByHealth(TTS_MODELS)) {
    for (const apiKey of orderedKeys.slice(0, 3)) {
      try {
        const ai = new GoogleGenAI({
          apiKey,
          apiVersion: 'v1beta',
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const response = await withAbortableTimeout(
          (signal) =>
            ai.models.generateContent({
              model,
              contents: [{ parts: [{ text }] }],
              config: {
                abortSignal: signal,
                responseModalities: [Modality.AUDIO],
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
                },
              },
            }),
          MODEL_TIMEOUT_MS,
          `TTS ${model}`
        );
        const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (base64Audio) {
          markKeyResult(apiKey);
          markModelResult(model);
          return res.json({ audio: base64Audio, model });
        }
      } catch (e: any) {
        lastErr = e;
        markKeyResult(apiKey, e);
        markModelResult(model, e);
        if (isModelLevelError(e) || !isKeyLevelError(e)) {
          break;
        }
      }
    }
  }

  res.status(500).json({ error: lastErr?.message || 'TTS generation failed' });
}
