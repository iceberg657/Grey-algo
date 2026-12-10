import { GoogleGenAI } from '@google/genai';
import { Request, Response } from 'express';
import {
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  keySuffix,
  markKeyResult,
  MODEL_TIMEOUT_MS,
  withTimeout,
} from '../utils/trafficController.js';

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { contents, apiKey: clientApiKey } = req.body;
  const orderedKeys = getOrderedKeysForLane('antigravity', clientApiKey);

  if (orderedKeys.length === 0) {
    console.error('[AntigravityProxy] No valid API key found.');
    return res.status(400).json({ error: 'Gemini API key not configured or invalid.' });
  }

  const prompt = contents?.[0]?.parts?.[0]?.text || 'Analyze the current market setup.';
  let lastError: any = null;

  for (const apiKey of orderedKeys.slice(0, 3)) {
    try {
      console.log(`[AntigravityProxy] Executing Antigravity Agent (key: ${keySuffix(apiKey)})...`);
      const ai = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const interaction = await withTimeout<any>(
        (ai as any).interactions.create({
          agent: 'antigravity-preview-05-2026',
          input: prompt,
          environment: { type: 'remote' },
        }),
        MODEL_TIMEOUT_MS,
        'Antigravity Agent'
      );

      let fullOutput = '';
      for (const step of interaction.steps || []) {
        if (step.type === 'model_output') {
          const textContent = step.content?.find((c: any) => c.type === 'text');
          if (textContent && textContent.text) {
            fullOutput += textContent.text;
          }
        }
      }

      markKeyResult(apiKey);
      return res.status(200).json({
        candidates: [
          {
            content: {
              parts: [{ text: fullOutput }],
            },
          },
        ],
      });
    } catch (error: any) {
      lastError = error;
      markKeyResult(apiKey, error);
      if (isModelLevelError(error) || !isKeyLevelError(error)) {
        break;
      }
    }
  }

  console.error('[AntigravityProxy] Proxy Error:', lastError?.message || lastError);
  res.status(500).json({
    error: 'Internal server error during Antigravity execution',
    details: lastError?.message || String(lastError),
  });
}
