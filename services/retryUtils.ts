
/**
 * GreyAlpha Lane Orchestrator with Neural Cooldown & Model Cascading
 */

let API_KEY: string | null = null;
let USE_STRICT_MODE = false;
const KEYS: Record<string, string | null> = {
    k1: null, k2: null, k3: null, k4: null, k5: null, k6: null, k7: null, k8: null, k9: null, k10: null
};

let initializationPromise: Promise<void> | null = null;

export async function initializeApiKey() {
    if (API_KEY || KEYS.k1) return;
    
    if (initializationPromise) return initializationPromise;

    initializationPromise = (async () => {
        // 0. Check for custom user setting key from LocalStorage
        if (typeof window !== 'undefined') {
            try {
                const stored = localStorage.getItem('greyquant_user_settings');
                if (stored) {
                    const parsed = JSON.parse(stored);
                    if (parsed.geminiApiKey && parsed.geminiApiKey.trim().length > 10) {
                        const customKey = parsed.geminiApiKey.trim();
                        API_KEY = customKey;
                        KEYS.k1 = customKey;
                        USE_STRICT_MODE = !!parsed.useStrictKeyMode;
                        console.log(`[LaneOrchestrator] Using CUSTOM user override API key (Strict: ${USE_STRICT_MODE}).`);
                    }
                }
            } catch {
                console.warn("[LaneOrchestrator] Failed to parse user settings for custom key.");
            }
        }

        // 1. Check for Vite environment variables (Client-side build/Vercel)                
        const meta = import.meta as any;
        const envKeys = {
            k1: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_GEMINI_API_KEY || process.env.VITE_API_KEY_1 || process.env.VITE_API_KEY || process.env.GEMINI_API_KEY || process.env.API_KEY_1 || process.env.API_KEY) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_GEMINI_API_KEY || meta.env.VITE_API_KEY_1 || meta.env.VITE_API_KEY || meta.env.GEMINI_API_KEY || meta.env.API_KEY_1 || meta.env.API_KEY) : undefined,
            k2: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_2 || process.env.API_KEY_2) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_2 || meta.env.API_KEY_2) : undefined,
            k3: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_3 || process.env.API_KEY_3) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_3 || meta.env.API_KEY_3) : undefined,
            k4: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_4 || process.env.API_KEY_4) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_4 || meta.env.API_KEY_4) : undefined,
            k5: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_5 || process.env.API_KEY_5) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_5 || meta.env.API_KEY_5) : undefined,
            k6: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_6 || process.env.API_KEY_6) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_6 || meta.env.API_KEY_6) : undefined,
            k7: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_7 || process.env.API_KEY_7) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_7 || meta.env.API_KEY_7) : undefined,
            k8: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_8 || process.env.API_KEY_8) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_8 || meta.env.API_KEY_8) : undefined,
            k9: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_9 || process.env.API_KEY_9) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_9 || meta.env.API_KEY_9) : undefined,
            k10: (typeof process !== 'undefined' && process.env) ? (process.env.VITE_API_KEY_10 || process.env.API_KEY_10) : (typeof window !== 'undefined' && meta && meta.env) ? (meta.env.VITE_API_KEY_10 || meta.env.API_KEY_10) : undefined
        };

        const isValid = (k: any) => {
            if (typeof k !== 'string') return false;
            const trimmed = k.trim();
            if (trimmed.length <= 12) return false;
            const lower = trimmed.toLowerCase();
            return !(
                lower === 'undefined' ||
                lower === 'null' ||
                lower.includes('placeholder') ||
                lower.includes('your_') ||
                lower.includes('your-') ||
                lower.includes('insert_') ||
                lower.includes('replace_') ||
                lower.includes('enter_') ||
                lower.includes('example') ||
                lower.includes('dummy') ||
                lower.includes('sample') ||
                lower.includes('...') ||
                trimmed.includes('${') ||
                trimmed.includes('{{') ||
                /\s/.test(trimmed) ||
                /^[A-Z0-9_-]*_KEY$/i.test(trimmed)
            );
        };
        // Assign all valid env keys to KEYS
        Object.entries(envKeys).forEach(([key, val]) => {
            if (isValid(val)) (KEYS as any)[key] = (val as string).trim();
        });
        if (isValid(envKeys.k1)) {
            API_KEY = envKeys.k1?.trim();
        }
        if (!KEYS.k1 && API_KEY) { KEYS.k1 = API_KEY; }

        // 2. Verify backend server proxy readiness without expecting secret keys over HTTP
        try {
            const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                ? AbortSignal.timeout(4000)
                : undefined;
            const response = await fetch('/api/config', signal ? { signal } : undefined);
            if (response.ok) {
                const config = await response.json();
                if (isValid(config.apiKey)) {
                    API_KEY = config.apiKey.trim();
                }
                if (config.keys) {
                    Object.entries(config.keys).forEach(([key, val]) => {
                        if (isValid(val)) (KEYS as any)[key] = (val as string).trim();
                    });
                }
            }
        } catch {
            // Backend proxy still handles pool routing cleanly
        }
    })();

    return initializationPromise;
}

const K = {
    P: () => KEYS.k1 || API_KEY || '',
    K1: () => KEYS.k1 || '',
    K2: () => KEYS.k2 || '',
    K3: () => KEYS.k3 || '',
    K4: () => KEYS.k4 || '',
    K5: () => KEYS.k5 || '',
    K6: () => KEYS.k6 || '',
    K7: () => KEYS.k7 || '',
    K8: () => KEYS.k8 || '',
    K9: () => KEYS.k9 || '',
    K10: () => KEYS.k10 || ''
};

export async function getApiKey() {
    await initializeApiKey();
    const candidate = K.K9() || K.K1() || API_KEY || K.K2() || K.K3() || K.K4() || K.K5() || K.K6() || K.K7() || K.K8() || K.K10() || K.P() || '';
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (trimmed.length <= 12 || /^[A-Z0-9_-]*_KEY$/i.test(trimmed) || trimmed.toLowerCase().includes('placeholder')) {
        return '';
    }
    return trimmed;
}

// Helper to get unique keys from a list of potential keys
const getUniqueKeys = (keys: string[]) => {
    return Array.from(new Set(keys.filter(k => !!k && k.length > 5)));
};

// 1. CHART ANALYSIS (Keys 1-4)
export const getAnalysisPool = () => getUniqueKeys([K.K1(), K.K2(), K.K3(), K.K4()]); 
export const ANALYSIS_MODELS = [
    'gemini-4-hydrogen',
    'gemini-helium',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.1-flash-lite',
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite'
];

export const LITE_ANALYSIS_MODELS = [
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash-lite'
];

// 2. SNIPER PAGE (Includes dedicated sniper keys K3, K10, and reallocated keys K8, K9)
export const getSniperPool = () => {
    const keys = getUniqueKeys([K.K3(), K.K10(), K.K8(), K.K9()]);
    // Fallback to primary keys if sniper-specific lanes are empty
    return keys.length > 0 ? keys : getAnalysisPool();
};
export const SNIPER_MODELS = [
    'auto-select',            // Auto Select
    'gemini-helium',          // Model 8
    'gemini-4-hydrogen',      // Model 7
    'gemini-3.8-flash',       // Model 6
    'gemini-3.6-flash',       // Model 5
    'gemini-3.1-flash-lite',  // Model 4
    'gemini-3-flash-preview', // Model 3
    'gemini-2.5-flash-lite',  // Model 2
    'gemini-2.5-flash',       // Model 1
];

export interface SniperModelOption {
    id: string;
    label: string;
    sublabel: string;
    isDefault?: boolean;
    isRed?: boolean;
    isGreen?: boolean;
    isBlue?: boolean;
    isPurple?: boolean;
    color: string;
}

export const SNIPER_MODEL_CONFIGS: SniperModelOption[] = [
    {
        id: 'auto-select',
        label: 'Auto Select',
        sublabel: '',
        isDefault: true,
        isPurple: true,
        color: 'purple'
    },
    {
        id: 'gemini-2.5-flash',
        label: 'Model 1',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-2.5-flash-lite',
        label: 'Model 2',
        sublabel: '',
        isBlue: true,
        color: 'sky'
    },
    {
        id: 'gemini-3-flash-preview',
        label: 'Model 3',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-3.1-flash-lite',
        label: 'Model 4',
        sublabel: '',
        isBlue: true,
        color: 'sky'
    },
    {
        id: 'gemini-3.6-flash',
        label: 'Model 5',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-3.8-flash',
        label: 'Model 6',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-4-hydrogen',
        label: 'Model 7',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-helium',
        label: 'Model 8',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    }
];

function findUnifiedModelIndex(modelId?: string): number {
    if (!modelId || modelId === 'auto-select' || modelId.toLowerCase().includes('auto')) {
        return 0;
    }
    const clean = modelId.toLowerCase().replace(/^models\//, '');
    if (clean === 'auto-select' || clean.includes('auto')) {
        return 0;
    }

    // Model 1: gemini-2.5-flash
    if ((clean.includes('2.5') && !clean.includes('lite')) || clean === 'model-1' || clean === 'model 1') {
        return 1;
    }
    // Model 2: gemini-2.5-flash-lite
    if ((clean.includes('2.5') && clean.includes('lite')) || clean === 'model-2' || clean === 'model 2') {
        return 2;
    }
    // Model 3: gemini-3-flash-preview / gemini-3.0-flash-preview
    if (clean.includes('3.0') || clean.includes('3-flash') || clean === 'model-3' || clean === 'model 3' || (clean.includes('3') && clean.includes('preview') && !clean.includes('3.1') && !clean.includes('3.6') && !clean.includes('3.8'))) {
        return 3;
    }
    // Model 4: gemini-3.1-flash-lite
    if ((clean.includes('3.1') && clean.includes('lite')) || clean === 'model-4' || clean === 'model 4') {
        return 4;
    }
    // Model 5: gemini-3.6-flash
    if (clean.includes('3.6') || clean === 'model-5' || clean === 'model 5') {
        return 5;
    }
    // Model 6: gemini-3.8-flash
    if (clean.includes('3.8') || clean === 'model-6' || clean === 'model 6') {
        return 6;
    }
    // Model 7: gemini-4-hydrogen
    if (clean.includes('hydrogen') || clean.includes('gemini-4') || clean === 'model-7' || clean === 'model 7') {
        return 7;
    }
    // Model 8: gemini-helium
    if (clean.includes('helium') || clean === 'model-8' || clean === 'model 8') {
        return 8;
    }
    return -1;
}

export function findSniperModelConfig(modelId?: string): SniperModelOption {
    const idx = findUnifiedModelIndex(modelId);
    if (idx >= 0 && SNIPER_MODEL_CONFIGS[idx]) return SNIPER_MODEL_CONFIGS[idx];
    const clean = (modelId || '').toLowerCase().replace(/^models\//, '');
    const exact = SNIPER_MODEL_CONFIGS.find(m => m.id === clean || m.id === modelId);
    if (exact) return exact;
    return SNIPER_MODEL_CONFIGS[0];
}

export const getChatPool = () => {
    const keys = getUniqueKeys([K.K5(), K.K6()]);
    return keys.length > 0 ? keys : getAnalysisPool();
};

// 4. SETUP PAGE POOL (Reallocated regime tracker keys K8 & K9 to directly power structural setups)
export const getSetupPool = () => {
    const keys = getUniqueKeys([K.K8(), K.K9(), K.K7()]);
    return keys.length > 0 ? keys : getUniqueKeys([K.K10(), K.K3(), K.P()]);
};

export const CHAT_MODELS = [
    'auto-select',            // Auto Select
    'gemini-2.5-flash',       // Model 1
    'gemini-2.5-flash-lite',  // Model 2
    'gemini-3-flash-preview', // Model 3
    'gemini-3.1-flash-lite',  // Model 4
    'gemini-3.6-flash',       // Model 5
    'gemini-3.8-flash',       // Model 6
    'gemini-4-hydrogen',      // Model 7
    'gemini-helium'           // Model 8
];

export interface ChatModelOption {
    id: string;
    label: string;
    name: string;
    sublabel: string;
    tag?: string;
    isDefault?: boolean;
    isRed?: boolean;
    isGreen?: boolean;
    isBlue?: boolean;
    isPurple?: boolean;
    color: string;
}

export const CHAT_MODEL_CONFIGS: ChatModelOption[] = [
    {
        id: 'auto-select',
        label: 'Auto Select',
        name: 'Auto Select',
        sublabel: '',
        isDefault: true,
        isPurple: true,
        color: 'purple'
    },
    {
        id: 'gemini-2.5-flash',
        label: 'Model 1',
        name: 'Model 1',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-2.5-flash-lite',
        label: 'Model 2',
        name: 'Model 2',
        sublabel: '',
        isBlue: true,
        color: 'sky'
    },
    {
        id: 'gemini-3-flash-preview',
        label: 'Model 3',
        name: 'Model 3',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-3.1-flash-lite',
        label: 'Model 4',
        name: 'Model 4',
        sublabel: '',
        isBlue: true,
        color: 'sky'
    },
    {
        id: 'gemini-3.6-flash',
        label: 'Model 5',
        name: 'Model 5',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-3.8-flash',
        label: 'Model 6',
        name: 'Model 6',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-4-hydrogen',
        label: 'Model 7',
        name: 'Model 7',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    },
    {
        id: 'gemini-helium',
        label: 'Model 8',
        name: 'Model 8',
        sublabel: '',
        isGreen: true,
        color: 'emerald'
    }
];

export function findChatModelConfig(modelId?: string): ChatModelOption {
    const idx = findUnifiedModelIndex(modelId);
    if (idx >= 0 && CHAT_MODEL_CONFIGS[idx]) return CHAT_MODEL_CONFIGS[idx];
    const clean = (modelId || '').toLowerCase().replace(/^models\//, '');
    const exact = CHAT_MODEL_CONFIGS.find(m => m.id === clean || m.id === modelId);
    if (exact) return exact;
    return CHAT_MODEL_CONFIGS[0];
}

export const getAntigravityPool = () => getUniqueKeys([K.K7(), K.K8()]).length > 0 ? getUniqueKeys([K.K7(), K.K8()]) : getAnalysisPool();
export const getBetaPool = () => getUniqueKeys([K.K9(), K.K10()]).length > 0 ? getUniqueKeys([K.K9(), K.K10()]) : getAnalysisPool();
export const getSuggestionPool = () => getBetaPool();
export const getDeltaPool = () => getBetaPool();
export const getGammaPool = () => getBetaPool();
export const getTtsPool = () => getBetaPool();
export const getSniperKey = async () => getApiKey();

export const LEARNING_MODELS = ANALYSIS_MODELS;
export const SUGGESTION_MODELS = ANALYSIS_MODELS;
export const MARKET_MODELS = ANALYSIS_MODELS;
export const SUMMARY_MODELS = ANALYSIS_MODELS;
export const EMBEDDING_MODELS = ['gemini-embedding-2'];
export const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-2.5-flash-preview-tts'];

export const resetNeuralLanes = () => {
    console.log('[LaneOrchestrator] Neural lanes reset.');
};

export const executeGeminiCall = executeLaneCall;

export async function runWithRetry<T>(
    operation: () => Promise<T>,
    maxRetries: number = 3,
    delayMs: number = 2000
): Promise<T> {
    let lastError: any;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            return await operation();
        } catch (error: any) {
            lastError = error;
            if (attempt < maxRetries) {
                await new Promise(res => setTimeout(res, delayMs * attempt));
            }
        }
    }
    throw lastError;
}

export async function executeLaneCall<T>(
    apiCall: (apiKey: string) => Promise<T>,
    poolFnOrArray: (() => string[]) | string[] = getAnalysisPool
): Promise<T> {
    await initializeApiKey();
    const pool = typeof poolFnOrArray === 'function' ? poolFnOrArray() : (Array.isArray(poolFnOrArray) ? poolFnOrArray : []);
    const validPool = pool.filter(k => typeof k === 'string' && k.trim().length > 10 && !k.includes('PlaceholderKey'));
    const activeKeys = validPool.length > 0 ? validPool : (API_KEY && API_KEY.length > 10 ? [API_KEY] : ['']);

    let lastError: any = null;
    for (const key of activeKeys) {
        try {
            return await apiCall(key);
        } catch (e: any) {
            lastError = e;
            const message = (e?.message || '').toLowerCase();
            if (
                message.includes('429') ||
                message.includes('quota') ||
                message.includes('exhausted') ||
                message.includes('rate limit') ||
                message.includes('fetch') ||
                message.includes('network') ||
                message.includes('timeout')
            ) {
                continue;
            }
            throw e;
        }
    }

    if (activeKeys.length > 0 && activeKeys[0] !== '') {
        try {
            return await apiCall('');
        } catch (serverErr) {
            lastError = serverErr;
        }
    }

    if (lastError) throw lastError;
    return await apiCall('');
}

export async function runWithModelFallback<T>(
    models: string[],
    callFn: (model: string) => Promise<T>
): Promise<T> {
    let lastError: any = null;
    const modelList = models && models.length > 0 ? models : ANALYSIS_MODELS;
    
    for (const model of modelList) {
        try {
            return await callFn(model);
        } catch (e: any) {
            lastError = e;
            console.warn(`[LaneOrchestrator] Model ${model} failed (${e?.message || e}), falling back to next model...`);
            continue;
        }
    }
    throw lastError;
}
