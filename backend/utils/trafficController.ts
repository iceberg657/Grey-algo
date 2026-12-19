import crypto from 'node:crypto';

export type GeminiLane =
  | 'analyze'
  | 'event'
  | 'chat'
  | 'setup'
  | 'antigravity'
  | 'embed'
  | 'tts'
  | 'health'
  | 'live'
  | 'automl';

interface CacheEntry<T> {
  value: T;
  createdAt: number;
  freshUntil: number;
  staleUntil: number;
  lastAccessedAt: number;
}

const MAX_CACHE_ENTRIES = 1000;
const responseCache = new Map<string, CacheEntry<any>>();
const inflightMap = new Map<string, Promise<any>>();

function evictCacheIfNeeded() {
  if (responseCache.size < MAX_CACHE_ENTRIES) return;
  const now = Date.now();
  // First pass: delete expired stale entries
  for (const [k, entry] of responseCache.entries()) {
    if (entry.staleUntil < now) {
      responseCache.delete(k);
    }
  }
  // Second pass: LRU eviction if still over limit
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const sorted = Array.from(responseCache.entries()).sort(
      (a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt
    );
    const toRemove = Math.max(1, Math.floor(MAX_CACHE_ENTRIES * 0.2));
    for (let i = 0; i < toRemove && i < sorted.length; i++) {
      responseCache.delete(sorted[i][0]);
    }
  }
}

/**
 * Coalesces concurrent identical in-flight async calls into a single upstream execution.
 */
export function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflightMap.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = (async () => {
    try {
      return await fn();
    } finally {
      inflightMap.delete(key);
    }
  })();
  inflightMap.set(key, promise);
  return promise;
}

/**
 * SWR micro-cache + in-flight deduplication + stale-on-error fallback.
 */
export async function cachedSingleFlight<T>(
  key: string,
  freshTtlMs: number,
  staleTtlMs: number,
  fetcher: () => Promise<T>,
  options?: {
    force?: boolean;
    swr?: boolean;
    isValid?: (val: T) => boolean;
  }
): Promise<T> {
  const now = Date.now();
  const cached = responseCache.get(key);
  const force = Boolean(options?.force);
  const isValid = options?.isValid || ((v: any) => v !== null && v !== undefined);

  if (!force && cached) {
    cached.lastAccessedAt = now;
    if (now <= cached.freshUntil && isValid(cached.value)) {
      return cached.value as T;
    }
    if (options?.swr && now <= cached.staleUntil && isValid(cached.value)) {
      // Trigger background refresh without blocking caller
      if (!inflightMap.has(key)) {
        void singleFlight(key, async () => {
          const fresh = await fetcher();
          if (isValid(fresh)) {
            evictCacheIfNeeded();
            const ts = Date.now();
            responseCache.set(key, {
              value: fresh,
              createdAt: ts,
              freshUntil: ts + freshTtlMs,
              staleUntil: ts + freshTtlMs + staleTtlMs,
              lastAccessedAt: ts,
            });
          }
          return fresh;
        }).catch(() => {});
      }
      return cached.value as T;
    }
  }

  try {
    const fresh = await singleFlight(key, fetcher);
    if (isValid(fresh)) {
      evictCacheIfNeeded();
      const ts = Date.now();
      responseCache.set(key, {
        value: fresh,
        createdAt: ts,
        freshUntil: ts + freshTtlMs,
        staleUntil: ts + freshTtlMs + staleTtlMs,
        lastAccessedAt: ts,
      });
    }
    return fresh;
  } catch (err) {
    if (cached && Date.now() <= cached.staleUntil && isValid(cached.value)) {
      return cached.value as T;
    }
    throw err;
  }
}

export function getCachedValue<T>(key: string): T | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.staleUntil) {
    responseCache.delete(key);
    return null;
  }
  entry.lastAccessedAt = Date.now();
  return entry.value as T;
}

export function clearCachePrefix(prefix: string): void {
  for (const key of responseCache.keys()) {
    if (key.startsWith(prefix)) {
      responseCache.delete(key);
    }
  }
}

/**
 * Executes async operations across items with bounded concurrency to avoid socket/rate-limit spikes.
 */
export async function withConcurrencyLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (!items.length) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: cap }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}

// =========================================================================
// Gemini Smart Key Pool & Cooldown Orchestrator
// =========================================================================

const keyCooldowns = new Map<string, { until: number; reason: string }>();
const laneRoundRobinCursor = new Map<GeminiLane, number>();

function isUsableKey(k: unknown): k is string {
  if (typeof k !== 'string') return false;
  const trimmed = k.trim();
  if (trimmed.length <= 12) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'undefined' ||
    lower === 'null' ||
    lower.includes('placeholder') ||
    lower.includes('your_') ||
    lower.includes('your-') ||
    lower.includes('insert_') ||
    lower.includes('replace_') ||
    lower.includes('enter_') ||
    lower.includes('changeme') ||
    lower.includes('example') ||
    lower.includes('dummy') ||
    lower.includes('sample') ||
    lower.includes('...') ||
    trimmed.includes('${') ||
    trimmed.includes('{{') ||
    trimmed.includes('<') ||
    trimmed.includes('>') ||
    /\s/.test(trimmed) ||
    /^[A-Z0-9_-]*_KEY$/i.test(trimmed)
  ) {
    return false;
  }
  return true;
}

function keyHash(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

export function keySuffix(key: string): string {
  return key.length >= 4 ? `...${key.slice(-4)}` : '...****';
}

function collectAllEnvKeys(): string[] {
  const raw = [
    process.env.GEMINI_API_KEY,
    process.env.API_KEY_1,
    process.env.GEMINI_API_KEY_1,
    process.env.API_KEY_2,
    process.env.GEMINI_API_KEY_2,
    process.env.API_KEY_3,
    process.env.GEMINI_API_KEY_3,
    process.env.API_KEY_4,
    process.env.GEMINI_API_KEY_4,
    process.env.API_KEY_5,
    process.env.GEMINI_API_KEY_5,
    process.env.API_KEY_6,
    process.env.GEMINI_API_KEY_6,
    process.env.API_KEY_7,
    process.env.GEMINI_API_KEY_7,
    process.env.API_KEY_8,
    process.env.GEMINI_API_KEY_8,
    process.env.API_KEY_9,
    process.env.GEMINI_API_KEY_9,
    process.env.API_KEY_10,
    process.env.GEMINI_API_KEY_10,
    process.env.API_KEY,
  ];
  return Array.from(new Set(raw.filter(isUsableKey).map((k) => k.trim())));
}

function getLanePreferredKeys(lane: GeminiLane, clientApiKey?: string): string[] {
  const env = process.env;
  let preferred: (string | undefined)[] = [];

  switch (lane) {
    case 'analyze':
      preferred = [
        env.GEMINI_API_KEY,
        env.API_KEY_10,
        env.GEMINI_API_KEY_10,
        env.API_KEY_1,
        env.API_KEY_2,
        env.API_KEY_3,
        env.API_KEY_4,
      ];
      break;
    case 'event':
      preferred = [
        env.API_KEY_3,
        env.GEMINI_API_KEY_3,
        env.API_KEY_4,
        env.GEMINI_API_KEY_4,
        env.GEMINI_API_KEY,
      ];
      break;
    case 'chat':
      preferred = [
        env.API_KEY_5,
        env.GEMINI_API_KEY_5,
        env.API_KEY_6,
        env.GEMINI_API_KEY_6,
        env.GEMINI_API_KEY,
      ];
      break;
    case 'setup':
      preferred = [
        env.API_KEY_8,
        env.GEMINI_API_KEY_8,
        env.API_KEY_9,
        env.GEMINI_API_KEY_9,
        env.API_KEY_7,
        env.GEMINI_API_KEY_7,
        env.API_KEY_10,
      ];
      break;
    case 'antigravity':
      preferred = [
        env.API_KEY_10,
        env.GEMINI_API_KEY_10,
        env.API_KEY_3,
        env.API_KEY_7,
        env.GEMINI_API_KEY,
      ];
      break;
    case 'embed':
      preferred = [
        env.GEMINI_API_KEY,
        env.API_KEY_1,
        env.API_KEY_2,
        env.API_KEY_7,
      ];
      break;
    case 'tts':
      preferred = [
        env.API_KEY_9,
        env.API_KEY_10,
        env.GEMINI_API_KEY,
        env.API_KEY_3,
      ];
      break;
    case 'health':
      preferred = [
        env.API_KEY_10,
        env.GEMINI_API_KEY_10,
        env.API_KEY_3,
        env.GEMINI_API_KEY,
        env.API_KEY_5,
      ];
      break;
    case 'live':
      preferred = [
        env.GEMINI_API_KEY,
        env.API_KEY_5,
        env.API_KEY_6,
        env.API_KEY_1,
      ];
      break;
    case 'automl':
      preferred = [
        env.AUTOML_API_KEY,
        env.API_KEY_5,
        env.API_KEY_8,
        env.GEMINI_API_KEY,
      ];
      break;
  }

  const clientKeys = isUsableKey(clientApiKey) ? [clientApiKey.trim()] : [];
  const primary = Array.from(
    new Set([...clientKeys, ...preferred.filter(isUsableKey).map((k) => k.trim())])
  );
  const reserve = collectAllEnvKeys().filter((k) => !primary.includes(k));
  return [...primary, ...reserve];
}

/**
 * Returns keys for a lane ordered with round-robin balancing across healthy keys,
 * putting keys in temporary cooldown at the tail as last resort.
 */
export function getOrderedKeysForLane(
  lane: GeminiLane,
  clientApiKey?: string
): string[] {
  const allKeys = getLanePreferredKeys(lane, clientApiKey);
  if (allKeys.length <= 1) return allKeys;

  const now = Date.now();
  const healthy: string[] = [];
  const cooling: string[] = [];

  for (const key of allKeys) {
    const id = keyHash(key);
    const cd = keyCooldowns.get(id);
    if (cd && cd.until > now) {
      cooling.push(key);
    } else {
      if (cd && cd.until <= now) keyCooldowns.delete(id);
      healthy.push(key);
    }
  }

  if (healthy.length > 1) {
    const cursor = laneRoundRobinCursor.get(lane) || 0;
    const offset = cursor % healthy.length;
    laneRoundRobinCursor.set(lane, (cursor + 1) % healthy.length);
    const rotated = [...healthy.slice(offset), ...healthy.slice(0, offset)];
    return [...rotated, ...cooling];
  }

  return [...healthy, ...cooling];
}

export const MODEL_TIMEOUT_MS = 30000;

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = MODEL_TIMEOUT_MS,
  label: string = 'Model response'
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout (>${timeoutMs}ms)`));
    }, timeoutMs);

    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function withAbortableTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = MODEL_TIMEOUT_MS,
  label: string = 'Model response',
  parentSignal?: AbortSignal
): Promise<T> {
  if (parentSignal?.aborted) {
    const abortErr = new Error(`${label} aborted`);
    abortErr.name = 'AbortError';
    return Promise.reject(abortErr);
  }

  const controller = new AbortController();
  let settled = false;

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      if (parentSignal && onParentAbort) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    };

    const onParentAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const abortErr = new Error(`${label} aborted`);
      abortErr.name = 'AbortError';
      controller.abort(abortErr);
      reject(abortErr);
    };

    if (parentSignal) {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error(`${label} timeout (>${timeoutMs}ms)`);
      controller.abort(err);
      reject(err);
    }, timeoutMs);

    Promise.resolve()
      .then(() => task(controller.signal))
      .then(
        (val) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        }
      );
  });
}

const modelCooldowns = new Map<string, { until: number; reason: string }>();

export function isModelLevelError(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();
  const name = String(err?.name || '').toLowerCase();
  return (
    status === 503 ||
    status === 504 ||
    status === 404 ||
    name === 'aborterror' ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('not found') ||
    msg.includes('not supported') ||
    msg.includes('modality') ||
    msg.includes('json mode is not enabled') ||
    msg.includes('model timeout') ||
    msg.includes('model response timeout') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('deadline exceeded') ||
    msg.includes('aborterror')
  );
}

export function isKeyLevelError(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 429 ||
    status === 401 ||
    status === 403 ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('api key') ||
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthorized') ||
    msg.includes('leaked') ||
    msg.includes('expired')
  );
}

export function isTimeoutError(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();
  return status === 504 || status === 408 || msg.includes('timeout') || msg.includes('timed out');
}

export function markModelResult(model: string, err?: any): void {
  if (!model) return;
  const normalized = model.replace(/^models\//, '').toLowerCase();
  if (!err) {
    modelCooldowns.delete(normalized);
    return;
  }
  if (isModelLevelError(err)) {
    const status = Number(err?.status || err?.code || 0);
    const reason = status === 503 ? 'high_demand' : 'timeout_or_unavailable';
    modelCooldowns.set(normalized, { until: Date.now() + 90 * 1000, reason });
  }
}

export function sortModelsByHealth(models: string[]): string[] {
  const now = Date.now();
  const healthy: string[] = [];
  const cooling: string[] = [];

  for (const model of models) {
    const normalized = model.replace(/^models\//, '').toLowerCase();
    const cd = modelCooldowns.get(normalized);
    if (cd && cd.until > now) {
      cooling.push(model);
    } else {
      if (cd && cd.until <= now) modelCooldowns.delete(normalized);
      healthy.push(model);
    }
  }

  return [...healthy, ...cooling];
}

export function markKeyResult(key: string, err?: any): void {
  if (!key) return;
  const id = keyHash(key);
  if (!err) {
    keyCooldowns.delete(id);
    return;
  }

  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    msg.includes('api key not valid') ||
    msg.includes('api_key_invalid') ||
    msg.includes('leaked')
  ) {
    keyCooldowns.set(id, { until: Date.now() + 60 * 60 * 1000, reason: 'auth_rejected' });
  } else if (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit')
  ) {
    keyCooldowns.set(id, { until: Date.now() + 45 * 1000, reason: 'rate_limited' });
  }
}

export function isTransientCapacityError(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();
  const name = String(err?.name || '').toLowerCase();
  return (
    status === 503 ||
    status === 502 ||
    status === 504 ||
    status === 500 ||
    status === 429 ||
    status === 408 ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('capacity') ||
    msg.includes('temporarily') ||
    msg.includes('try again') ||
    msg.includes('resource_exhausted') ||
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('bad gateway') ||
    msg.includes('gateway timeout') ||
    msg.includes('deadline exceeded') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed') ||
    msg.includes('socket hang up') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    (name === 'aborterror' && !msg.includes('client aborted'))
  );
}

// =========================================================================
// Persistent Backend Gemini Queue (Max 2 Concurrent) & Patience Retry Loop
// =========================================================================

export const MAX_CONCURRENT_GEMINI_REQUESTS = 2;
export const DEFAULT_PATIENCE_MS = 65_000;
export const DEFAULT_PATIENCE_BACKOFF_MS = [2000, 4000, 8000, 15000];

interface QueuedGeminiJob<T> {
  id: string;
  lane: GeminiLane;
  enqueuedAt: number;
  signal?: AbortSignal;
  onAbort?: () => void;
  run: () => Promise<T>;
  resolve: (val: T) => void;
  reject: (err: any) => void;
}

const geminiRequestQueue: QueuedGeminiJob<any>[] = [];
let activeGeminiRequests = 0;
let queueSequence = 0;

function createAbortError(message = 'Request aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError('Client aborted while waiting in retry queue'));
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError('Client aborted while waiting in retry queue'));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function pumpGeminiQueue(): void {
  while (
    activeGeminiRequests < MAX_CONCURRENT_GEMINI_REQUESTS &&
    geminiRequestQueue.length > 0
  ) {
    const job = geminiRequestQueue.shift();
    if (!job) continue;

    if (job.signal && job.onAbort) {
      job.signal.removeEventListener('abort', job.onAbort);
    }

    if (job.signal?.aborted) {
      job.reject(createAbortError('Client aborted while queued'));
      continue;
    }

    activeGeminiRequests++;
    Promise.resolve()
      .then(() => job.run())
      .then(
        (result) => job.resolve(result),
        (err) => job.reject(err)
      )
      .finally(() => {
        activeGeminiRequests = Math.max(0, activeGeminiRequests - 1);
        pumpGeminiQueue();
      });
  }
}

export function enqueueGeminiRequest<T>(
  lane: GeminiLane,
  task: () => Promise<T>,
  options?: { signal?: AbortSignal }
): Promise<T> {
  if (options?.signal?.aborted) {
    return Promise.reject(createAbortError('Client aborted before queueing'));
  }

  return new Promise<T>((resolve, reject) => {
    const jobId = `${lane}#${++queueSequence}`;
    const job: QueuedGeminiJob<T> = {
      id: jobId,
      lane,
      enqueuedAt: Date.now(),
      signal: options?.signal,
      run: task,
      resolve,
      reject,
    };

    if (options?.signal) {
      const onAbort = () => {
        const idx = geminiRequestQueue.indexOf(job);
        if (idx !== -1) {
          geminiRequestQueue.splice(idx, 1);
          reject(createAbortError('Client aborted while waiting in queue'));
        }
      };
      job.onAbort = onAbort;
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    geminiRequestQueue.push(job);
    if (geminiRequestQueue.length > 0 || activeGeminiRequests >= MAX_CONCURRENT_GEMINI_REQUESTS) {
      console.log(
        `[GeminiQueue] Enqueued ${jobId} (active: ${activeGeminiRequests}/${MAX_CONCURRENT_GEMINI_REQUESTS}, queued: ${geminiRequestQueue.length})`
      );
    }
    pumpGeminiQueue();
  });
}

export interface GeminiPatienceContext {
  model: string;
  apiKey: string;
  wave: number;
  elapsedMs: number;
  remainingPatienceMs: number;
  attemptIndex: number;
}

export interface RunQueuedGeminiWithPatienceOptions<T> {
  lane: GeminiLane;
  models: string[];
  clientApiKey?: string;
  maxPatienceMs?: number;
  backoffMs?: number[];
  abortSignal?: AbortSignal;
  respectModelCooldowns?: boolean;
  execute: (ctx: GeminiPatienceContext) => Promise<T>;
}

/**
 * Enqueues a Gemini task into the persistent concurrency-limited backend queue
 * (max 2 concurrent active requests) and executes a patience-based retry loop
 * (2s -> 4s -> 8s -> 15s backoff, up to 45s total) on 503 UNAVAILABLE and other
 * transient capacity errors while rotating through all available models and API keys.
 */
export function runQueuedGeminiWithPatience<T>(
  options: RunQueuedGeminiWithPatienceOptions<T>
): Promise<T> {
  const {
    lane,
    models,
    clientApiKey,
    maxPatienceMs = DEFAULT_PATIENCE_MS,
    backoffMs = DEFAULT_PATIENCE_BACKOFF_MS,
    abortSignal,
    respectModelCooldowns = true,
    execute,
  } = options;

  return enqueueGeminiRequest(
    lane,
    async () => {
      if (!models || models.length === 0) {
        throw new Error('No Gemini models configured for execution.');
      }

      const initialKeys = getOrderedKeysForLane(lane, clientApiKey);
      if (initialKeys.length === 0) {
        throw new Error('No valid Gemini API key configured.');
      }

      const patienceStartAt = Date.now();
      let wave = 0;
      let backoffIdx = 0;
      let attemptIndex = 0;
      let lastError: any = null;

      while (true) {
        if (abortSignal?.aborted) {
          throw createAbortError('Client aborted Gemini request');
        }

        const baseModels = respectModelCooldowns ? sortModelsByHealth(models) : [...models];
        const modelOffset = wave === 0 ? 0 : wave % baseModels.length;
        const waveModels = [
          ...baseModels.slice(modelOffset),
          ...baseModels.slice(0, modelOffset),
        ];
        const waveKeys = getOrderedKeysForLane(lane, clientApiKey);

        let sawRetryableErrorThisWave = false;

        for (let modelIdx = 0; modelIdx < waveModels.length; modelIdx++) {
          const targetModel = waveModels[modelIdx];
          if (abortSignal?.aborted) {
            throw createAbortError('Client aborted Gemini request');
          }

          // Rotate starting key across both wave and model index so every model touches fresh keys
          const keyStartOffset = (wave + modelIdx) % waveKeys.length;
          const rotatedKeys = [
            ...waveKeys.slice(keyStartOffset),
            ...waveKeys.slice(0, keyStartOffset),
          ];

          for (let keyIdx = 0; keyIdx < rotatedKeys.length; keyIdx++) {
            const apiKey = rotatedKeys[keyIdx];
            if (abortSignal?.aborted) {
              throw createAbortError('Client aborted Gemini request');
            }

            const elapsedMs = Date.now() - patienceStartAt;
            const remainingPatienceMs = maxPatienceMs - elapsedMs;
            if (attemptIndex > 0 && (elapsedMs >= maxPatienceMs || remainingPatienceMs < 8000)) {
              throw lastError || new Error('Gemini patience timeout exceeded');
            }

            attemptIndex++;

            try {
              const result = await execute({
                model: targetModel,
                apiKey,
                wave,
                elapsedMs,
                remainingPatienceMs: Math.max(8000, remainingPatienceMs),
                attemptIndex,
              });
              markKeyResult(apiKey);
              markModelResult(targetModel);
              return result;
            } catch (err: any) {
              if (abortSignal?.aborted) {
                throw createAbortError('Client aborted Gemini request');
              }

              lastError = err;
              markKeyResult(apiKey, err);
              markModelResult(targetModel, err);

              const keyErr = isKeyLevelError(err);
              const transientErr = isTransientCapacityError(err);
              const timeoutErr = isTimeoutError(err);
              const modelErr = isModelLevelError(err);
              if (keyErr || transientErr || modelErr) {
                sawRetryableErrorThisWave = true;
              }

              console.warn(
                `[GeminiQueue] Wave ${wave + 1} ${targetModel} (key: ${keySuffix(apiKey)}) failed: ${err?.message || err}`
              );

              // If key-level failure (429/401/403/invalid key), rotate through remaining healthy keys on this model.
              if (keyErr) {
                continue;
              }

              // If single model requested, allow at most 1 backup key retry on timeout (if enough budget remains)
              if (waveModels.length === 1) {
                if (timeoutErr && keyIdx >= 1) {
                  break;
                }
                continue;
              }

              // On timeout when multiple fallback models exist, advance straight to the next (faster) model
              if (timeoutErr) {
                break;
              }

              // On 503/other transient error with multiple models, try up to 2 distinct keys per model
              // before rotating to the next model.
              if (transientErr && keyIdx === 0 && rotatedKeys.length > 1) {
                continue;
              }

              break;
            }
          }
        }

        if (!sawRetryableErrorThisWave) {
          throw lastError || new Error('Gemini request failed with non-retryable error');
        }

        const elapsedMs = Date.now() - patienceStartAt;
        const remainingMs = maxPatienceMs - elapsedMs;
        if (remainingMs < 8000) {
          throw lastError || new Error(`Gemini backend remained unavailable after ${Math.round(elapsedMs / 1000)}s`);
        }

        const baseDelay = backoffMs[Math.min(backoffIdx, backoffMs.length - 1)] ?? 15000;
        const waitMs = Math.min(baseDelay, remainingMs);

        console.warn(
          `[GeminiQueue] All models/keys busy or 503 UNAVAILABLE (${lastError?.message || 'transient error'}). Keeping request in queue; waiting ${waitMs}ms before retry wave ${wave + 2} (${elapsedMs}ms/${maxPatienceMs}ms elapsed)...`
        );

        await sleepAbortable(waitMs, abortSignal);
        wave++;
        backoffIdx++;
      }
    },
    { signal: abortSignal }
  );
}

export function getGeminiPoolStats() {
  const all = collectAllEnvKeys();
  const now = Date.now();
  let coolingCount = 0;
  for (const k of all) {
    const cd = keyCooldowns.get(keyHash(k));
    if (cd && cd.until > now) coolingCount++;
  }
  const coolingModels: string[] = [];
  for (const [m, cd] of modelCooldowns.entries()) {
    if (cd.until > now) coolingModels.push(m);
  }
  return {
    totalConfiguredKeys: all.length,
    healthyKeys: Math.max(0, all.length - coolingCount),
    coolingKeys: coolingCount,
    coolingModels,
    cacheSize: responseCache.size,
    inflightCount: inflightMap.size,
    activeGeminiRequests,
    queuedGeminiRequests: geminiRequestQueue.length,
    maxConcurrentGeminiRequests: MAX_CONCURRENT_GEMINI_REQUESTS,
  };
}
