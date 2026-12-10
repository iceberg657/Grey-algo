export interface EconomicEvent {
    id: string;
    title: string;
    currency: string;
    impact: 'high' | 'medium' | 'low';
    time: string; // ISO string e.g. "2026-11-13T13:30:00Z"
    ts: number;
    forecast: string;
    previous: string;
    actual: string;
    status: string;
    period?: string;
    confidence?: string;
}

export interface AssetTradeDirection {
    symbol: string;
    reason: string;
}

export interface SingleTradePlan {
    pair: string;
    action: 'BUY' | 'SELL';
    orderType: string;
    entryZone?: string;
    stopLoss?: string;
    takeProfit1?: string;
    takeProfit2?: string;
    rationale: string;
}

export interface EventAnalysisResult {
    eventTitle: string;
    currency: string;
    impactRating: string;
    overview: string;
    directionalBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL_VOLATILE' | string;
    biasHeadline?: string;
    pairOutcomeRules?: string[];
    assetsToBuy?: AssetTradeDirection[];
    assetsToSell?: AssetTradeDirection[];
    fundamentalReasons?: string[] | string;
    volatilityWarning: string;
    institutionalKeyTakeaway?: string;
    modelUsed?: string;
    // Legacy support
    expectedOutcome?: string;
    primaryTradePlan?: SingleTradePlan;
    bullishScenario?: {
        condition: string;
        fundamentalBias: string;
        pairOutcomeRules: string[];
        topTrades: SingleTradePlan[];
    };
    bearishScenario?: {
        condition: string;
        fundamentalBias: string;
        pairOutcomeRules: string[];
        topTrades: SingleTradePlan[];
    };
}

async function parseJsonResponse(res: Response, contextLabel: string): Promise<any> {
    const rawText = await res.text();
    const trimmed = rawText.trim();

    if (!trimmed) {
        throw new Error(`${contextLabel} returned an empty response (HTTP ${res.status})`);
    }

    if (trimmed.startsWith('<')) {
        throw new Error(`${contextLabel} returned HTML instead of JSON (HTTP ${res.status})`);
    }

    try {
        return JSON.parse(trimmed);
    } catch {
        throw new Error(`${contextLabel} returned invalid JSON (HTTP ${res.status})`);
    }
}

function normalizeEvents(rawEvents: any[]): EconomicEvent[] {
    const normalized: EconomicEvent[] = rawEvents.map((evt: any, idx: number) => ({
        id: evt.id || `evt_${Date.now()}_${idx}`,
        title: evt.title || evt.event || 'Economic Release',
        currency: String(evt.currency || 'USD').toUpperCase(),
        impact: (String(evt.impact || 'medium').toLowerCase() as 'high' | 'medium' | 'low'),
        time: evt.time || new Date(evt.ts ? evt.ts * 1000 : Date.now()).toISOString(),
        ts: evt.ts || Math.floor(new Date(evt.time || Date.now()).getTime() / 1000),
        forecast: evt.forecast || '-',
        previous: evt.previous || '-',
        actual: evt.actual || (evt.status === 'scheduled' ? 'Pending' : evt.actual || '-'),
        status: evt.status || 'scheduled',
        period: evt.period || '',
        confidence: evt.confidence || ''
    }));

    normalized.sort((a, b) => a.ts - b.ts);
    return normalized;
}

export async function fetchLiveEconomicEvents(currency = 'USD,EUR,GBP,JPY,AUD,CAD,NZD,CHF,CNY', impact = 'high,medium,low', days = 7): Promise<EconomicEvent[]> {
    const queryParams = new URLSearchParams({
        currency,
        impact,
        days: String(days)
    });

    let backendError: Error | null = null;

    // 1. Primary path: server-cached proxy (/api/economic-calendar)
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        try {
            const res = await fetch(`/api/economic-calendar?${queryParams.toString()}`, {
                headers: { Accept: 'application/json' },
                cache: 'no-store',
                signal: controller.signal
            });
            const data = await parseJsonResponse(res, 'Calendar API');
            if (!res.ok) {
                throw new Error(data?.error || `Calendar server responded with HTTP ${res.status}`);
            }
            if (data?.success && Array.isArray(data.events)) {
                return normalizeEvents(data.events);
            }
            throw new Error(data?.error || 'Calendar server returned an unexpected payload');
        } finally {
            clearTimeout(timeoutId);
        }
    } catch (err: any) {
        backendError = err instanceof Error ? err : new Error(String(err));
        console.warn('[EconomicEventService] Primary /api/economic-calendar unavailable, trying direct feed:', backendError.message);
    }

    // 2. Fallback path: direct ShowMyTrades public CORS endpoint (Access-Control-Allow-Origin: *)
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 9000);
        try {
            const directRes = await fetch(`https://showmytrades.com/api/public/calendar/v1?${queryParams.toString()}`, {
                headers: { Accept: 'application/json' },
                signal: controller.signal
            });
            const directData = await parseJsonResponse(directRes, 'ShowMyTrades API');
            if (!directRes.ok) {
                throw new Error(`ShowMyTrades API responded with HTTP ${directRes.status}`);
            }
            const rawEvents = Array.isArray(directData?.events) ? directData.events : [];
            return normalizeEvents(rawEvents);
        } finally {
            clearTimeout(timeoutId);
        }
    } catch (fallbackErr: any) {
        console.error('[EconomicEventService] Both backend and direct calendar feeds failed:', fallbackErr);
        throw new Error(fallbackErr?.message || backendError?.message || 'Failed to load live economic calendar events');
    }
}

export interface EventAnalysisQueueStatus {
    status: 'queued' | 'running' | 'waiting_retry' | 'completed' | 'failed';
    modelUsed: string;
    attempt: number;
    retryDelayMs: number;
    nextRetryInMs: number;
    lastError?: string | null;
    jobKey?: string;
}

const activeEventRequests = new Map<string, Promise<EventAnalysisResult>>();
const latestEventStatuses = new Map<string, EventAnalysisQueueStatus>();
const statusSubscribers = new Map<string, Set<(status: EventAnalysisQueueStatus) => void>>();

function buildClientEventKey(event: EconomicEvent, customUserPrompt?: string): string {
    return [
        event.id || '',
        String(event.currency || '').toUpperCase().trim(),
        String(event.title || '').trim(),
        String(event.time || '').trim(),
        String(event.actual || 'Pending').trim(),
        String(event.forecast || '-').trim(),
        String(customUserPrompt || '').trim()
    ].join('::');
}

function emitQueueStatus(eventKey: string, status: EventAnalysisQueueStatus) {
    latestEventStatuses.set(eventKey, status);
    const listeners = statusSubscribers.get(eventKey);
    if (listeners) {
        listeners.forEach((cb) => {
            try {
                cb(status);
            } catch {
                // ignore listener errors
            }
        });
    }
}

export function getActiveEventQueueStatus(
    event: EconomicEvent,
    customUserPrompt?: string
): EventAnalysisQueueStatus | null {
    return latestEventStatuses.get(buildClientEventKey(event, customUserPrompt)) || null;
}

function sleepClient(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function analyzeEconomicEvent(
    event: EconomicEvent,
    customUserPrompt?: string,
    onStatusChange?: (status: EventAnalysisQueueStatus) => void
): Promise<EventAnalysisResult> {
    const eventKey = buildClientEventKey(event, customUserPrompt);

    if (onStatusChange) {
        let listeners = statusSubscribers.get(eventKey);
        if (!listeners) {
            listeners = new Set();
            statusSubscribers.set(eventKey, listeners);
        }
        listeners.add(onStatusChange);

        const existingStatus = latestEventStatuses.get(eventKey);
        if (existingStatus) {
            onStatusChange(existingStatus);
        }
    }

    const existingPromise = activeEventRequests.get(eventKey);
    if (existingPromise) {
        try {
            return await existingPromise;
        } finally {
            if (onStatusChange) {
                statusSubscribers.get(eventKey)?.delete(onStatusChange);
            }
        }
    }

    const executionPromise = (async (): Promise<EventAnalysisResult> => {
        const startedAt = Date.now();
        const maxWaitMs = 10 * 60 * 1000; // Matches backend Model 7 patience budget

        emitQueueStatus(eventKey, {
            status: 'queued',
            modelUsed: 'gemini-4-hydrogen',
            attempt: 1,
            retryDelayMs: 5000,
            nextRetryInMs: 0,
        });

        let jobKey: string | null = null;
        let currentAttempt = 1;

        try {
            while (Date.now() - startedAt < maxWaitMs) {
                if (!jobKey) {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 35000);
                    try {
                        const res = await fetch('/api/gemini/analyze-event', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                Accept: 'application/json'
                            },
                            body: JSON.stringify({
                                event,
                                customUserPrompt,
                                attempt: currentAttempt
                            }),
                            signal: controller.signal
                        });

                        const data = await parseJsonResponse(res, 'AI Event Analysis');

                        if (res.status === 200 && data.success && data.analysis) {
                            const finalStatus: EventAnalysisQueueStatus = {
                                status: 'completed',
                                modelUsed: data.modelUsed || 'gemini-4-hydrogen',
                                attempt: data.attempt || currentAttempt,
                                retryDelayMs: 5000,
                                nextRetryInMs: 0,
                                jobKey: data.jobKey,
                            };
                            emitQueueStatus(eventKey, finalStatus);
                            return {
                                ...data.analysis,
                                modelUsed: data.modelUsed || data.analysis.modelUsed || 'gemini-4-hydrogen'
                            };
                        }

                        if ((res.status === 202 || data?.queued) && data?.serverlessRetry) {
                            const waitMs = Number(data.retryDelayMs || 5000);
                            emitQueueStatus(eventKey, {
                                status: 'waiting_retry',
                                modelUsed: data.modelUsed || 'gemini-4-hydrogen',
                                attempt: Number(data.attempt || currentAttempt),
                                retryDelayMs: waitMs,
                                nextRetryInMs: waitMs,
                                lastError: data.lastError || null,
                                jobKey: data.jobKey,
                            });
                            await sleepClient(waitMs);
                            currentAttempt += 1;
                            continue;
                        }

                        if ((res.status === 202 || data?.queued) && data?.jobKey) {
                            jobKey = String(data.jobKey);
                            emitQueueStatus(eventKey, {
                                status: data.status || 'waiting_retry',
                                modelUsed: data.modelUsed || 'gemini-4-hydrogen',
                                attempt: Number(data.attempt || currentAttempt),
                                retryDelayMs: Number(data.retryDelayMs || 5000),
                                nextRetryInMs: Number(data.nextRetryInMs ?? 5000),
                                lastError: data.lastError || null,
                                jobKey,
                            });
                            await sleepClient(2000);
                            continue;
                        }

                        if (!res.ok) {
                            // If proxy/gateway returned transient 502/503/504, wait 5s and retry same request
                            if ([502, 503, 504, 429].includes(res.status)) {
                                emitQueueStatus(eventKey, {
                                    status: 'waiting_retry',
                                    modelUsed: 'gemini-4-hydrogen',
                                    attempt: currentAttempt,
                                    retryDelayMs: 5000,
                                    nextRetryInMs: 5000,
                                    lastError: data?.error || `HTTP ${res.status}`,
                                });
                                await sleepClient(5000);
                                currentAttempt += 1;
                                continue;
                            }
                            throw new Error(data?.details || data?.error || `AI Event Analysis server error (HTTP ${res.status})`);
                        }

                        throw new Error('Invalid analysis payload returned by server');
                    } catch (err: any) {
                        const msg = String(err?.message || '').toLowerCase();
                        const isTransientNetwork =
                            err?.name === 'AbortError' ||
                            msg.includes('timeout') ||
                            msg.includes('failed to fetch') ||
                            msg.includes('network');
                        if (isTransientNetwork && Date.now() - startedAt < maxWaitMs) {
                            emitQueueStatus(eventKey, {
                                status: 'waiting_retry',
                                modelUsed: 'gemini-4-hydrogen',
                                attempt: currentAttempt,
                                retryDelayMs: 5000,
                                nextRetryInMs: 5000,
                                lastError: err?.message || 'Connection interrupted',
                            });
                            await sleepClient(5000);
                            currentAttempt += 1;
                            continue;
                        }
                        throw err;
                    } finally {
                        clearTimeout(timeoutId);
                    }
                } else {
                    // Poll saved queued job status without creating any duplicate request
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 15000);
                    try {
                        const res = await fetch(`/api/gemini/analyze-event/status?jobKey=${encodeURIComponent(jobKey)}`, {
                            headers: { Accept: 'application/json' },
                            cache: 'no-store',
                            signal: controller.signal
                        });

                        if (res.status === 404) {
                            // Job expired/restarted on server; re-submit once cleanly
                            jobKey = null;
                            await sleepClient(1000);
                            continue;
                        }

                        const data = await parseJsonResponse(res, 'AI Event Queue Status');

                        if (res.status === 200 && data.success && data.analysis) {
                            emitQueueStatus(eventKey, {
                                status: 'completed',
                                modelUsed: data.modelUsed || 'gemini-4-hydrogen',
                                attempt: Number(data.attempt || 1),
                                retryDelayMs: 5000,
                                nextRetryInMs: 0,
                                jobKey,
                            });
                            return {
                                ...data.analysis,
                                modelUsed: data.modelUsed || data.analysis.modelUsed || 'gemini-4-hydrogen'
                            };
                        }

                        if (res.status === 202 || data?.queued) {
                            emitQueueStatus(eventKey, {
                                status: data.status || 'waiting_retry',
                                modelUsed: data.modelUsed || 'gemini-4-hydrogen',
                                attempt: Number(data.attempt || 1),
                                retryDelayMs: Number(data.retryDelayMs || 5000),
                                nextRetryInMs: Number(data.nextRetryInMs ?? 0),
                                lastError: data.lastError || null,
                                jobKey,
                            });
                            await sleepClient(2000);
                            continue;
                        }

                        if (!res.ok) {
                            throw new Error(data?.details || data?.error || `AI Event Analysis failed (HTTP ${res.status})`);
                        }
                    } catch (pollErr: any) {
                        const msg = String(pollErr?.message || '').toLowerCase();
                        const isTransientPoll =
                            pollErr?.name === 'AbortError' ||
                            msg.includes('timeout') ||
                            msg.includes('failed to fetch') ||
                            msg.includes('network');
                        if (isTransientPoll && Date.now() - startedAt < maxWaitMs) {
                            await sleepClient(3000);
                            continue;
                        }
                        throw pollErr;
                    } finally {
                        clearTimeout(timeoutId);
                    }
                }
            }

            throw new Error('Model 7 remained unavailable after extended queue retries. Please retry.');
        } catch (err: any) {
            emitQueueStatus(eventKey, {
                status: 'failed',
                modelUsed: 'gemini-4-hydrogen',
                attempt: latestEventStatuses.get(eventKey)?.attempt || 1,
                retryDelayMs: 5000,
                nextRetryInMs: 0,
                lastError: err?.message || 'Event analysis failed',
                jobKey: jobKey || undefined,
            });
            console.error('[EconomicEventService] Event analysis error:', err);
            throw err;
        } finally {
            activeEventRequests.delete(eventKey);
        }
    })();

    activeEventRequests.set(eventKey, executionPromise);

    try {
        return await executionPromise;
    } finally {
        if (onStatusChange) {
            statusSubscribers.get(eventKey)?.delete(onStatusChange);
        }
    }
}
