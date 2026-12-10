/**
 * Comprehensive Instrument Catalog & Intelligent Search Engine
 * 
 * Supports:
 * - 80+ Multi-Asset Instruments (Forex, Synthetics, Indices, Metals, Crypto, Commodities)
 * - Intelligent Search with Nicknames, Aliases, Abbreviations (e.g., 'gold' -> XAU/USD, 'gu' -> GBP/USD, 'dow' -> US30, 'v75' -> VOLATILITY 75)
 * - Autocomplete on Enter
 * - Customizable user instrument lists persisted to localStorage
 */

export interface InstrumentItem {
    symbol: string;
    label: string;
    category: 'Synthetics' | 'Indices' | 'Forex' | 'Metals' | 'Crypto' | 'Commodities';
    aliases: string[];
    isDefault?: boolean;
}

export const MASTER_INSTRUMENT_CATALOG: InstrumentItem[] = [
    // Deriv Synthetics
    { 
        symbol: 'VOLATILITY 75', 
        label: 'V75', 
        category: 'Synthetics', 
        aliases: ['V75', 'VOLATILITY 75', 'VOLATILITY75', 'R_75', 'R75', 'VOL 75', 'V 75'],
        isDefault: true 
    },
    { 
        symbol: 'VOLATILITY 75 (1s)', 
        label: 'V75 (1s)', 
        category: 'Synthetics', 
        aliases: ['V75 1S', 'V751S', '1HZ75V', 'VOLATILITY 75 1S', 'VOLATILITY 75 (1S)'],
        isDefault: true 
    },
    { 
        symbol: 'BOOM 1000', 
        label: 'Boom 1000', 
        category: 'Synthetics', 
        aliases: ['BOOM 1000', 'BOOM1000', 'B1000', 'BOOM', 'B1K'],
        isDefault: true 
    },
    { 
        symbol: 'CRASH 1000', 
        label: 'Crash 1000', 
        category: 'Synthetics', 
        aliases: ['CRASH 1000', 'CRASH1000', 'C1000', 'CRASH', 'C1K'],
        isDefault: true 
    },
    { 
        symbol: 'BOOM 500', 
        label: 'Boom 500', 
        category: 'Synthetics', 
        aliases: ['BOOM 500', 'BOOM500', 'B500', 'B 500'],
        isDefault: true 
    },
    { 
        symbol: 'CRASH 500', 
        label: 'Crash 500', 
        category: 'Synthetics', 
        aliases: ['CRASH 500', 'CRASH500', 'C500', 'C 500'],
        isDefault: true 
    },
    { 
        symbol: 'STEP INDEX', 
        label: 'Step Index', 
        category: 'Synthetics', 
        aliases: ['STEP INDEX', 'STEPINDEX', 'STEP', 'STP'],
        isDefault: true 
    },
    { 
        symbol: 'VOLATILITY 100', 
        label: 'V100', 
        category: 'Synthetics', 
        aliases: ['V100', 'VOLATILITY 100', 'VOLATILITY100', 'R_100', 'R100'] 
    },
    { 
        symbol: 'VOLATILITY 50', 
        label: 'V50', 
        category: 'Synthetics', 
        aliases: ['V50', 'VOLATILITY 50', 'VOLATILITY50', 'R_50', 'R50'] 
    },
    { 
        symbol: 'VOLATILITY 25', 
        label: 'V25', 
        category: 'Synthetics', 
        aliases: ['V25', 'VOLATILITY 25', 'VOLATILITY25', 'R_25', 'R25'] 
    },
    { 
        symbol: 'VOLATILITY 10', 
        label: 'V10', 
        category: 'Synthetics', 
        aliases: ['V10', 'VOLATILITY 10', 'VOLATILITY10', 'R_10', 'R10'] 
    },
    { 
        symbol: 'RANGE 100', 
        label: 'Range 100', 
        category: 'Synthetics', 
        aliases: ['RANGE 100', 'RANGE100', 'RB_100'] 
    },
    { 
        symbol: 'JUMP 75', 
        label: 'Jump 75', 
        category: 'Synthetics', 
        aliases: ['JUMP 75', 'JUMP75', 'JDM75'] 
    },

    // Global Indices
    { 
        symbol: 'US30', 
        label: 'Dow Jones (US30)', 
        category: 'Indices', 
        aliases: ['US30', 'US 30', 'DOW', 'DOW JONES', 'DJI', 'WALL STREET', 'WALLSTREET', 'DJ30', 'YM'],
        isDefault: true 
    },
    { 
        symbol: 'NAS100', 
        label: 'Nasdaq 100', 
        category: 'Indices', 
        aliases: ['NAS100', 'NAS 100', 'NASDAQ', 'NASDAQ 100', 'NDX', 'TECH 100', 'USTEC', 'NQ'],
        isDefault: true 
    },
    { 
        symbol: 'SPX500', 
        label: 'S&P 500', 
        category: 'Indices', 
        aliases: ['SPX500', 'SPX 500', 'SP500', 'SP 500', 'US500', 'S&P', 'S&P 500', 'ES'],
        isDefault: true 
    },
    { 
        symbol: 'GER40', 
        label: 'Germany 40 (DAX)', 
        category: 'Indices', 
        aliases: ['GER40', 'GER 40', 'DAX', 'DAX40', 'GERMANY 40', 'GERMANY', 'FDAX'],
        isDefault: true 
    },
    { 
        symbol: 'UK100', 
        label: 'FTSE 100', 
        category: 'Indices', 
        aliases: ['UK100', 'UK 100', 'FTSE', 'FTSE100', 'FTSE 100', 'LONDON', 'UK 100'],
        isDefault: true 
    },

    // Forex Majors & Crosses
    { 
        symbol: 'EUR/USD', 
        label: 'EUR/USD', 
        category: 'Forex', 
        aliases: ['EUR/USD', 'EURUSD', 'EUR USD', 'EU', 'EURO', 'FIBER'],
        isDefault: true 
    },
    { 
        symbol: 'GBP/USD', 
        label: 'GBP/USD', 
        category: 'Forex', 
        aliases: ['GBP/USD', 'GBPUSD', 'GBP USD', 'GU', 'CABLE', 'POUND'],
        isDefault: true 
    },
    { 
        symbol: 'USD/JPY', 
        label: 'USD/JPY', 
        category: 'Forex', 
        aliases: ['USD/JPY', 'USDJPY', 'USD JPY', 'UJ', 'YEN', 'NINJA'],
        isDefault: true 
    },
    { 
        symbol: 'GBP/JPY', 
        label: 'GBP/JPY', 
        category: 'Forex', 
        aliases: ['GBP/JPY', 'GBPJPY', 'GBP JPY', 'GJ', 'DRAGON', 'BEAST', 'GEEPY'],
        isDefault: true 
    },
    { 
        symbol: 'EUR/JPY', 
        label: 'EUR/JPY', 
        category: 'Forex', 
        aliases: ['EUR/JPY', 'EURJPY', 'EUR JPY', 'EJ', 'YUPPY'],
        isDefault: true 
    },
    { 
        symbol: 'AUD/USD', 
        label: 'AUD/USD', 
        category: 'Forex', 
        aliases: ['AUD/USD', 'AUDUSD', 'AUD USD', 'AU', 'AUSSIE'],
        isDefault: true 
    },
    { 
        symbol: 'USD/CAD', 
        label: 'USD/CAD', 
        category: 'Forex', 
        aliases: ['USD/CAD', 'USDCAD', 'USD CAD', 'UC', 'LOONIE'],
        isDefault: true 
    },
    { 
        symbol: 'USD/CHF', 
        label: 'USD/CHF', 
        category: 'Forex', 
        aliases: ['USD/CHF', 'USDCHF', 'USD CHF', 'SWISSY'] 
    },
    { 
        symbol: 'NZD/USD', 
        label: 'NZD/USD', 
        category: 'Forex', 
        aliases: ['NZD/USD', 'NZDUSD', 'NZD USD', 'KIWI'] 
    },
    { 
        symbol: 'EUR/GBP', 
        label: 'EUR/GBP', 
        category: 'Forex', 
        aliases: ['EUR/GBP', 'EURGBP', 'EUR GBP', 'CHUNNEL'] 
    },
    { 
        symbol: 'EUR/AUD', 
        label: 'EUR/AUD', 
        category: 'Forex', 
        aliases: ['EUR/AUD', 'EURAUD', 'EUR AUD'] 
    },
    { 
        symbol: 'GBP/AUD', 
        label: 'GBP/AUD', 
        category: 'Forex', 
        aliases: ['GBP/AUD', 'GBPAUD', 'GBP AUD'] 
    },
    { 
        symbol: 'AUD/JPY', 
        label: 'AUD/JPY', 
        category: 'Forex', 
        aliases: ['AUD/JPY', 'AUDJPY', 'AUD JPY', 'AJ'] 
    },
    { 
        symbol: 'CAD/JPY', 
        label: 'CAD/JPY', 
        category: 'Forex', 
        aliases: ['CAD/JPY', 'CADJPY', 'CAD JPY'] 
    },

    // Metals
    { 
        symbol: 'XAU/USD', 
        label: 'Gold (XAU/USD)', 
        category: 'Metals', 
        aliases: ['XAU/USD', 'XAUUSD', 'XAU USD', 'GOLD', 'XAU', 'AU'],
        isDefault: true 
    },
    { 
        symbol: 'XAG/USD', 
        label: 'Silver (XAG/USD)', 
        category: 'Metals', 
        aliases: ['XAG/USD', 'XAGUSD', 'XAG USD', 'SILVER', 'XAG', 'AG'],
        isDefault: true 
    },

    // Crypto
    { 
        symbol: 'BTC/USD', 
        label: 'Bitcoin (BTC)', 
        category: 'Crypto', 
        aliases: ['BTC/USD', 'BTCUSD', 'BTC USD', 'BITCOIN', 'BTC', 'CRYPTO'],
        isDefault: true 
    },
    { 
        symbol: 'ETH/USD', 
        label: 'Ethereum (ETH)', 
        category: 'Crypto', 
        aliases: ['ETH/USD', 'ETHUSD', 'ETH USD', 'ETHEREUM', 'ETH', 'ETHER'],
        isDefault: true 
    },
    { 
        symbol: 'SOL/USD', 
        label: 'Solana (SOL)', 
        category: 'Crypto', 
        aliases: ['SOL/USD', 'SOLUSD', 'SOL USD', 'SOLANA', 'SOL'] 
    },

    // Commodities
    { 
        symbol: 'USOIL', 
        label: 'Crude Oil (WTI)', 
        category: 'Commodities', 
        aliases: ['USOIL', 'OIL', 'WTI', 'CRUDE', 'CRUDE OIL', 'CL', 'BRENT'],
        isDefault: true 
    }
];

export const DEFAULT_CUSTOM_INSTRUMENTS: InstrumentItem[] = MASTER_INSTRUMENT_CATALOG.filter(i => i.isDefault);

const STORAGE_KEY = 'greyalpha_custom_setup_instruments_v2';

/**
 * Loads customized user instruments from localStorage, with fallback to default set
 */
export function loadUserCustomInstruments(): InstrumentItem[] {
    if (typeof window === 'undefined') return DEFAULT_CUSTOM_INSTRUMENTS;
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed;
            }
        }
    } catch (e) {
        console.warn('[InstrumentCatalog] Failed to load custom instruments:', e);
    }
    return DEFAULT_CUSTOM_INSTRUMENTS;
}

/**
 * Persists customized user instruments to localStorage
 */
export function saveUserCustomInstruments(instruments: InstrumentItem[]): void {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(instruments));
    } catch (e) {
        console.warn('[InstrumentCatalog] Failed to save custom instruments:', e);
    }
}

/**
 * Intelligent Instrument Search & Matching Engine
 * 
 * Understands:
 * - Direct symbol or partial symbol
 * - Aliases & Nicknames ('gold', 'cable', 'dow', 'gu', 'uj', 'v75', 'boom')
 * - Fuzzy variations (spaces, slashes, case-insensitivity)
 */
export function findIntelligentInstrumentMatch(query: string): InstrumentItem | null {
    if (!query || typeof query !== 'string') return null;
    const clean = query.trim().toUpperCase();
    if (!clean) return null;

    const compact = clean.replace(/[\/\-_ \.]/g, '');

    // 1. Exact match on symbol
    const exact = MASTER_INSTRUMENT_CATALOG.find(i => i.symbol.toUpperCase() === clean);
    if (exact) return exact;

    // 2. Compact match on symbol (e.g. "EURUSD" == "EUR/USD")
    const compactSymMatch = MASTER_INSTRUMENT_CATALOG.find(i => 
        i.symbol.toUpperCase().replace(/[\/\-_ \.]/g, '') === compact
    );
    if (compactSymMatch) return compactSymMatch;

    // 3. Exact match on any alias
    const exactAlias = MASTER_INSTRUMENT_CATALOG.find(i => 
        i.aliases.some(a => a.toUpperCase() === clean)
    );
    if (exactAlias) return exactAlias;

    // 4. Compact match on any alias
    const compactAlias = MASTER_INSTRUMENT_CATALOG.find(i => 
        i.aliases.some(a => a.toUpperCase().replace(/[\/\-_ \.]/g, '') === compact)
    );
    if (compactAlias) return compactAlias;

    // 5. StartsWith match on symbol, label, or alias
    const startsWithMatch = MASTER_INSTRUMENT_CATALOG.find(i => 
        i.symbol.toUpperCase().startsWith(clean) ||
        i.label.toUpperCase().startsWith(clean) ||
        i.aliases.some(a => a.toUpperCase().startsWith(clean))
    );
    if (startsWithMatch) return startsWithMatch;

    // 6. Contains match on alias or label
    const containsMatch = MASTER_INSTRUMENT_CATALOG.find(i => 
        i.symbol.toUpperCase().includes(clean) ||
        i.label.toUpperCase().includes(clean) ||
        i.aliases.some(a => a.toUpperCase().includes(clean))
    );
    if (containsMatch) return containsMatch;

    return null;
}

/**
 * Returns matching instruments for autocomplete suggestions as user types
 */
export function searchInstrumentSuggestions(query: string, limit = 5): InstrumentItem[] {
    if (!query || typeof query !== 'string') return [];
    const clean = query.trim().toUpperCase();
    if (!clean) return [];

    const compact = clean.replace(/[\/\-_ \.]/g, '');
    const results: InstrumentItem[] = [];
    const seen = new Set<string>();

    for (const item of MASTER_INSTRUMENT_CATALOG) {
        const itemCompact = item.symbol.toUpperCase().replace(/[\/\-_ \.]/g, '');
        const matched = 
            item.symbol.toUpperCase().includes(clean) ||
            item.label.toUpperCase().includes(clean) ||
            itemCompact.includes(compact) ||
            item.aliases.some(a => a.toUpperCase().includes(clean) || a.toUpperCase().replace(/[\/\-_ \.]/g, '').includes(compact));

        if (matched && !seen.has(item.symbol)) {
            seen.add(item.symbol);
            results.push(item);
            if (results.length >= limit) break;
        }
    }

    return results;
}
