import { CHAT_MODELS } from './retryUtils.js';
import { BASE_SYSTEM_INSTRUCTION } from './identity.js';

let currentModel = CHAT_MODELS[0];
let messageCount = 0;

const MAX_PROMPT_LENGTH = 35000;

export function initializeChat(_apiKey?: string, model?: string): any {
    if (model) currentModel = model;
    messageCount = 0;
    return null;
}

export async function getChatInstance(preferredModel?: string): Promise<any> {
    const realChatModels = CHAT_MODELS.filter(m => m !== 'auto-select');
    const rawTarget = preferredModel || currentModel || realChatModels[0];
    const targetModel = (rawTarget === 'auto-select' || rawTarget.includes('auto')) ? realChatModels[0] : rawTarget;
    currentModel = targetModel;
    return null;
}

export function resetChat(): void {
    messageCount = 0;
}

export function getCurrentModelName(): string {
    return currentModel;
}

export function setCurrentModelName(model: string): void {
    currentModel = model;
}

/**
 * Sanitizes long text prompts to prevent HTTP payload overflow or token limits.
 */
function sanitizeMessageParts(messageParts: any): any {
    if (Array.isArray(messageParts)) {
        return messageParts.map(part => {
            if (part && typeof part.text === 'string') {
                if (part.text.length > MAX_PROMPT_LENGTH) {
                    const head = part.text.slice(0, 16000);
                    const tail = part.text.slice(-16000);
                    const truncatedCount = part.text.length - 32000;
                    return {
                        ...part,
                        text: `${head}\n\n[... Note: ${truncatedCount} characters of middle input optimized for streaming stability ...]\n\n${tail}`
                    };
                }
            }
            return part;
        });
    }
    return messageParts;
}

export async function sendMessageStreamWithRetry(
    messageParts: any, 
    onRetry?: (delayMs: number) => void,
    preferredModel?: string
): Promise<AsyncIterable<any>> {
    const sanitizedParts = sanitizeMessageParts(messageParts);
    const isAutoSelect = !preferredModel || preferredModel === 'auto-select' || preferredModel.includes('auto');
    const chosenModel = isAutoSelect ? 'auto-select' : preferredModel;
    currentModel = chosenModel;

    async function* resilientStream(): AsyncGenerator<any> {
        messageCount++;
        const controller = new AbortController();
        const connectTimeoutId = setTimeout(() => controller.abort(new Error('timeout')), 95000);
        let proxyRes: Response;
        try {
            proxyRes = await fetch('/api/gemini/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: Array.isArray(sanitizedParts) ? sanitizedParts : [{ text: String(sanitizedParts) }],
                    systemInstruction: BASE_SYSTEM_INSTRUCTION,
                    temperature: 0.3,
                    selectedModel: chosenModel
                }),
                signal: controller.signal
            });
        } finally {
            clearTimeout(connectTimeoutId);
        }

        if (!proxyRes.ok) {
            let errorMsg = `Server chat error (${proxyRes.status})`;
            try {
                const errData = await proxyRes.json();
                errorMsg = errData.error || errorMsg;
            } catch {}
            throw new Error(errorMsg);
        }

        if (!proxyRes.body) {
            throw new Error('No response stream received from server');
        }

        const reader = proxyRes.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let yieldedAny = false;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const dataStr = trimmed.replace(/^data:\s*/, '');
                if (dataStr === '[DONE]') continue;

                let parsed: any;
                try {
                    parsed = JSON.parse(dataStr);
                } catch {
                    continue;
                }

                if (parsed.error) {
                    throw new Error(parsed.error);
                }
                if (parsed.model) {
                    currentModel = parsed.model;
                }
                if (parsed.text) {
                    yieldedAny = true;
                    yield {
                        text: parsed.text,
                        model: parsed.model || currentModel,
                        candidates: [{
                            content: { parts: [{ text: parsed.text }] }
                        }]
                    };
                }
            }
        }

        if (!yieldedAny) {
            throw new Error('No text generated from server chat models');
        }
    }

    return resilientStream();
}
