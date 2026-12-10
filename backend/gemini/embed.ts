import { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  markKeyResult,
  MODEL_TIMEOUT_MS,
  withAbortableTimeout,
} from '../utils/trafficController.js';

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { text } = req.body;
  if (!text) {
    return res.status(400).json({ error: 'Missing text for embedding' });
  }

  const orderedKeys = getOrderedKeysForLane('embed');
  if (orderedKeys.length === 0) {
    return res.status(500).json({ error: 'Gemini API key not configured on server' });
  }

  let lastError: any = null;
  for (const apiKey of orderedKeys.slice(0, 3)) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const result = await withAbortableTimeout(
        (signal) =>
          ai.models.embedContent({
            model: 'gemini-embedding-2-preview',
            contents: [text],
            config: { abortSignal: signal },
          }),
        MODEL_TIMEOUT_MS,
        'Embedding'
      );
      markKeyResult(apiKey);
      return res.json({ embedding: result.embeddings?.[0]?.values || [] });
    } catch (e: any) {
      lastError = e;
      markKeyResult(apiKey, e);
      if (isModelLevelError(e) || !isKeyLevelError(e)) {
        break;
      }
    }
  }

  res.status(500).json({ error: lastError?.message || 'Embedding generation failed' });
}
