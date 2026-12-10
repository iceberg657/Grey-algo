export async function callServerGemini(model: string, contents: any, config?: any, timeoutMs: number = 30000): Promise<any> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs + 6000);
    try {
        const res = await fetch('/api/gemini/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, contents, config, timeoutMs }),
            signal: controller.signal
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `Server Gemini error (${res.status})`);
        }
        return await res.json();
    } finally {
        clearTimeout(timeoutId);
    }
}
