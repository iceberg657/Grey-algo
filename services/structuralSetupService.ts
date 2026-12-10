import { derivStream } from './derivStreamService';
import { ACCURATE_MARKET_FALLBACKS, findAssetPrice, normalizeSymbolKey, getMarketFallbackPrice } from './marketDataConstants';
import { extractAssetsFromText } from './chatMarketEngine';
import {
    QuantitativeMarketStructure,
    HistoricPriceMeasurements,
    AiAutoSelectRecommendation,
    analyzeMultiTimeframeMarketStructure,
    getExecGranularitySec
} from '../utils/marketStructureEngine';

export type { QuantitativeMarketStructure, HistoricPriceMeasurements, AiAutoSelectRecommendation };

export interface SetupCandleContext {
    count1M?: number;
    count1W?: number;
    count1D?: number;
    count4H?: number;
    count1H?: number;
    countExec?: number;
    execTimeframe?: string;
    totalBarsAnalyzed?: number;
    firstCandleEpoch?: number;
    lastCandleEpoch?: number;
    firstCandleIso?: string;
    lastCandleIso?: string;
    scannedAtIso?: string;
}

export interface PreAnalysisScanResult {
    asset: string;
    livePrice: number;
    timeframe: string;
    candleContext: SetupCandleContext;
    quantStructure: QuantitativeMarketStructure;
    scannedAt: number;
}

export interface SetupScenarioPlan {
    id: string;
    name: string; // e.g., "Buy-Side Setup (Break Above Trigger)"
    role: 'BUY_SIDE' | 'SELL_SIDE' | 'CONTINGENCY_LIMIT' | 'PRIMARY' | 'CONTINGENCY';
    orderType: 'BUY' | 'SELL' | 'BUY LIMIT' | 'SELL LIMIT' | 'BUY STOP' | 'SELL STOP';
    zoneRange?: string; // e.g. "2652.00 - 2654.50"
    limitEntryPrice: number; // Breakout trigger price or limit entry level
    stopLoss: number;
    takeProfit1: number;
    takeProfit2: number;
    takeProfit3: number;
    riskRewardRatio: number;
    distancePoints: number;
    distancePercent: number;
    limitActivationCondition: string; // At current price X, if price breaks above/below Y, WE BUY/SELL with SL at Z and TP1 at W, TP2 at V
    invalidationCondition: string;
    scenarioDescription: string;
    triggerCondition?: string; // When to switch or deploy contingency
}

export interface MarketStructureDetection {
    detectedTimeframe: string; // e.g. '4H'
    macroTrend: string; // e.g. 'Bearish' | 'Bullish' | 'Ranging'
    formingStructure: string; // e.g. 'Bullish Structure Forming' | 'Bearish Structure Forming'
    isConflictOrCounterTrend: boolean; // e.g. 4H trend Bearish + Bullish structure forming
    badgeLabel: string; // e.g. '⚡ Counter-Trend Bullish Shift (4H)'
    signalType: 'COUNTER_TREND_BULLISH' | 'COUNTER_TREND_BEARISH' | 'TREND_ALIGNED_BEARISH' | 'TREND_ALIGNED_BULLISH' | 'RANGE_BREAKOUT' | 'NEUTRAL';
    summary: string;
    triggerLevels?: {
        confirmationTrigger?: string;
        invalidationTrigger?: string;
    };
}

export interface StructuralSetup {
    id: string;
    timestamp: number;
    asset: string;
    displaySymbol: string;
    derivSymbol: string;
    livePriceAtCreation: number;
    timeframeSelected?: string; // e.g. "1M", "5M", "15M", "30M", "1H", "4H", "1D"
    conceptApplied?: string;
    imageAnalysisSummary?: string;

    // Complete Buy and Sell Dual Analysis
    buySetup: SetupScenarioPlan; // Full Buy setup: Break above zone -> BUY
    sellSetup: SetupScenarioPlan; // Full Sell setup: Break below zone -> SELL

    // Plan B: Contingency Limit Order Setup
    contingencyLimitSetup: SetupScenarioPlan; // Plan B: Pending Limit Order setup

    // Backwards-compatibility aliases
    scenario1: SetupScenarioPlan; // Plan A / Primary (maps to buySetup or user-biased side)
    scenario2: SetupScenarioPlan; // Plan B (maps to contingencyLimitSetup)

    // Compatibility & Primary values (defaults to scenario1)
    orderType: 'BUY' | 'SELL' | 'BUY LIMIT' | 'SELL LIMIT' | 'BUY STOP' | 'SELL STOP';
    limitEntryPrice: number;
    stopLoss: number;
    takeProfit1: number;
    takeProfit2: number;
    takeProfit3: number;
    riskRewardRatio: number;
    distancePoints: number;
    distancePercent: number;

    // Trigger conditions
    limitActivationCondition: string;
    invalidationCondition: string;
    orderValidity: string;

    // Multi-Timeframe Breakdown & Market Structure Detection
    timeframeBreakdown: {
        higherTimeframe: {
            timeframe: string; // 'Daily / 4H'
            trend: string;
            keyLevels: string;
            summary: string;
            formingStructure?: string;
            structureStatus?: string;
            structureDetails?: string;
        };
        intermediateTimeframe: {
            timeframe: string; // '1H / 30M'
            structure: string;
            trend: string;
            summary: string;
            formingStructure?: string;
        };
        lowerTimeframe: {
            timeframe: string; // '15M / 5M'
            entryTrigger: string;
            summary: string;
        };
        marketStructureDetection?: MarketStructureDetection;
    };

    // Market Data Provider Candle Context & Quantitative Analysis
    candleContext?: SetupCandleContext;
    quantStructure?: Partial<QuantitativeMarketStructure> & {
        forming4HStructure?: string;
        atrVolatility15M?: number;
    };
    historicMeasurements?: HistoricPriceMeasurements;
    autoSelectDetails?: AiAutoSelectRecommendation;

    // Institutional Structural Analysis (Price Action)
    structuralAnalysis: {
        bias: 'BULLISH' | 'BEARISH';
        marketStructure: string;
        keySupport: number;
        keyResistance: number;
        breakOfStructureLevel: number;
        changeOfCharacterLevel: number;
        liquidityTarget: string;
        tradeRationale: string;
    };
}

export interface SetupChatMessage {
    id: string;
    sender: 'user' | 'assistant';
    text: string;
    timestamp: number;
    setup?: StructuralSetup;
    activeAsset?: string;
    isStreaming?: boolean;
    images?: string[]; // Array of base64 preview data
}

/**
 * Normalizes price precision depending on instrument class
 */
export function getPrecisionForSymbol(symbol?: string, samplePrice?: number): number {
    const s = (symbol || '').toUpperCase().replace(/[\/\s_-]/g, '');

    // Check by live / sample price value first
    if (typeof samplePrice === 'number' && !isNaN(samplePrice) && samplePrice > 0) {
        // If price is between 0 and 10 and not an index, it is definitely a forex pair (e.g. 1.1259, 1.0542, 0.8870)
        if (samplePrice < 10 && !s.includes('BOOM') && !s.includes('CRASH') && !s.includes('STEP')) {
            return 5;
        }
        const parts = samplePrice.toString().split('.');
        if (parts.length > 1 && parts[1].length >= 3) {
            return Math.min(Math.max(parts[1].length, 3), 5);
        }
    }

    if (s.includes('JPY')) return 3;

    // Check all forex currencies without needing a slash (EURUSD, EUR/USD, GBPUSD, AUDUSD, etc.)
    const forexCurrencies = ['EUR', 'GBP', 'AUD', 'NZD', 'CAD', 'CHF'];
    const isForex = forexCurrencies.some(c => s.includes(c)) && 
                    !s.includes('US30') && !s.includes('BTC') && !s.includes('ETH') && !s.includes('XAU') && !s.includes('GOLD') && !s.includes('SILVER');
    if (isForex) {
        if (s.includes('JPY')) return 3;
        return 5;
    }

    if (s.includes('BOOM') || s.includes('CRASH') || s.includes('VOLATILITY') || s.includes('STEP') || s.includes('US30') || s.includes('NAS') || s.includes('GER') || s.includes('SPX') || s.includes('XAU') || s.includes('GOLD') || s.includes('BTC') || s.includes('ETH') || s.includes('SOL')) {
        return 2;
    }

    if (typeof samplePrice === 'number' && samplePrice > 0 && samplePrice < 10) return 5;
    return 2;
}

export function formatPrice(price: number | undefined | null, prec?: number, symbol?: string): string {
    if (typeof price !== 'number' || isNaN(price)) return '0.00';
    const p = typeof prec === 'number' ? prec : getPrecisionForSymbol(symbol, price);
    const s = (symbol || '').toUpperCase().replace(/[\/\s_-]/g, '');
    const isIndex = s.includes('BOOM') || s.includes('CRASH') || s.includes('STEP') || s.includes('US30');
    const effectivePrec = (!isIndex && price > 0 && price < 10) ? Math.max(p, 5) : p;
    return price.toFixed(effectivePrec);
}

export function getTimeframeMultiplier(timeframe?: string): number {
    const tf = (timeframe || '5M').toUpperCase().trim();
    switch (tf) {
        case '1M': return 0.6;   // Micro scalp
        case '5M': return 1.0;   // Intraday baseline
        case '15M': return 1.2;  // Compact intraday
        case '30M': return 1.4;  // Session intraday
        case '1H': return 1.7;   // Tight hourly swing
        case '4H': return 2.2;   // Tight 4H swing
        case '1D': return 2.8;   // Controlled daily swing
        default: return 1.0;
    }
}

/**
 * Calculates standard pip / point metrics for calibration across asset classes and timeframes.
 */
export function getPipMetrics(symbol: string, livePrice: number, timeframe: string = '5M'): {
    pipUnit: number;
    minDist: number;      // minimum entry distance
    targetDist: number;   // optimal balanced entry distance
    maxDist: number;      // maximum entry distance
    slDist: number;       // stop loss distance
    zonePadding: number;  // zone width
    prec: number;
} {
    const s = (symbol || '').toUpperCase().replace(/[\/\s_-]/g, '');
    const prec = getPrecisionForSymbol(symbol, livePrice);

    let targetDist = 0.00040;
    let slDist = 0.00080;
    let minDist = 0.00020;
    let maxDist = 0.00070;
    let zonePadding = 0.00008;
    let pipUnit = 0.00010;

    // 1. Standard 5-digit Forex (EUR/USD, GBP/USD, AUD/USD, USD/CAD, NZD/USD, USD/CHF)
    if (prec === 5 || (livePrice > 0 && livePrice < 10 && !s.includes('BOOM') && !s.includes('CRASH') && !s.includes('STEP') && !s.includes('XRP') && !s.includes('DOGE') && !s.includes('ADA'))) {
        pipUnit = 0.00010;
        minDist = 2.0 * pipUnit;      // 2.0 pips min trigger buffer
        targetDist = 4.0 * pipUnit;   // 4.0 pips balanced trigger (1H: ~6.8p, 4H: ~8.8p)
        maxDist = 7.0 * pipUnit;      // 7.0 pips max trigger gap (1H: ~11.9p, 4H: ~15.4p)
        slDist = 8.0 * pipUnit;       // 8.0 pips tight SL base (1H: ~13.6p, 4H: ~17.6p)
        zonePadding = 0.8 * pipUnit;  // 0.8 pip Zone
    } 
    // 2. JPY Forex Pairs (USD/JPY, EUR/JPY, GBP/JPY, etc.)
    else if (s.includes('JPY')) {
        pipUnit = 0.010;
        minDist = 2.5 * pipUnit;      // 2.5 pips
        targetDist = 5.0 * pipUnit;   // 5.0 pips (1H: ~8.5p, 4H: ~11.0p)
        maxDist = 8.5 * pipUnit;      // 8.5 pips (1H: ~14.5p, 4H: ~18.7p)
        slDist = 9.5 * pipUnit;       // 9.5 pips tight SL base (1H: ~16.2p, 4H: ~20.9p)
        zonePadding = 1.0 * pipUnit;  // 1.0 pip Zone
    } 
    // 3. Gold & Precious Metals (XAU/USD, GOLD, XAU) -> E.g. Entry 4000 -> SL 3988 ($12.00 wide baseline SL)
    else if (s.includes('XAU') || s.includes('GOLD')) {
        pipUnit = 1.0;
        minDist = 2.0;       // $2.00 minimum breakout buffer
        targetDist = 4.5;    // $4.50 optimal breakout level
        maxDist = 12.0;      // $12.00 max
        slDist = 12.0;       // $12.00 wide baseline SL
        zonePadding = 1.0;   // $1.00 zone
    }
    // 4. Silver (XAG/USD)
    else if (s.includes('XAG') || s.includes('SILVER')) {
        pipUnit = 0.05;
        minDist = 0.15;
        targetDist = 0.35;
        maxDist = 0.80;
        slDist = 0.85;       // $0.85 wide baseline SL
        zonePadding = 0.08;
    }
    // 5. Major Crypto - BTC ($450 wide baseline SL)
    else if (s.includes('BTC') || s.includes('BITCOIN')) {
        pipUnit = 10.0;
        minDist = 60.0;
        targetDist = 150.0;
        maxDist = 400.0;
        slDist = 450.0;      // $450 wide baseline SL
        zonePadding = 25.0;
    }
    // 6. Mid Crypto - ETH ($28 wide baseline SL)
    else if (s.includes('ETH') || s.includes('ETHEREUM')) {
        pipUnit = 1.0;
        minDist = 4.0;
        targetDist = 10.0;
        maxDist = 25.0;
        slDist = 28.0;       // $28 wide baseline SL
        zonePadding = 2.0;
    }
    // 7. Small Altcoins (SOL, XRP, DOGE, ADA)
    else if (s.includes('SOL')) {
        pipUnit = 0.10;
        minDist = 1.0;
        targetDist = 2.5;
        maxDist = 6.0;
        slDist = 6.5;        // $6.50 wide baseline SL
        zonePadding = 0.4;
    } else if (livePrice > 0 && livePrice < 10) {
        pipUnit = livePrice * 0.001;
        minDist = livePrice * 0.003;
        targetDist = livePrice * 0.006;
        maxDist = livePrice * 0.012;
        slDist = livePrice * 0.015;  // 1.5% wide baseline SL
        zonePadding = livePrice * 0.001;
    }
    // 8. Mega Indices (US30 / Dow Jones at 40,000)
    else if (s.includes('US30') || (livePrice > 25000 && !s.includes('BTC'))) {
        pipUnit = 1.0;
        minDist = 15.0;
        targetDist = 35.0;
        maxDist = 80.0;
        slDist = 100.0;      // 100 points wide baseline SL
        zonePadding = 6.0;
    }
    // 9. Tech Indices (NAS100, USTEC, GER40 at 18k-22k)
    else if (s.includes('NAS') || s.includes('GER') || s.includes('DAX') || (livePrice > 10000 && livePrice <= 25000)) {
        pipUnit = 1.0;
        minDist = 8.0;
        targetDist = 20.0;
        maxDist = 45.0;
        slDist = 55.0;       // 55 points wide baseline SL
        zonePadding = 3.5;
    }
    // 10. Volatility 75 (V75)
    else if (s.includes('VOLATILITY 75') || s.includes('V75')) {
        pipUnit = 1.0;
        minDist = 200.0;
        targetDist = 500.0;
        maxDist = 1200.0;
        slDist = 1800.0;     // 1,800 points wide baseline SL
        zonePadding = 80.0;
    }
    // 11. Mid Indices & Synthetics (SPX500, Crash, Boom, Step, 4157.30 price range)
    else if (s.includes('SPX') || s.includes('BOOM') || s.includes('CRASH') || s.includes('STEP') || livePrice >= 1000) {
        pipUnit = 1.0;
        minDist = 4.0;
        targetDist = 10.0;
        maxDist = 22.0;
        slDist = 28.0;       // 28 points wide baseline SL
        zonePadding = 2.0;
    }
    // 12. General fallback for any other asset
    else if (livePrice >= 100) {
        pipUnit = 0.5;
        minDist = livePrice * 0.002;
        targetDist = livePrice * 0.005;
        maxDist = livePrice * 0.012;
        slDist = livePrice * 0.012; // 1.2% wide baseline SL
        zonePadding = livePrice * 0.001;
    } else {
        pipUnit = Math.max(Math.pow(10, -prec), livePrice * 0.0005);
        minDist = pipUnit * 3;
        targetDist = pipUnit * 8;
        maxDist = pipUnit * 18;
        slDist = pipUnit * 22;      // 22 pip units wide baseline SL
        zonePadding = pipUnit * 1.5;
    }

    // Scale distances dynamically according to selected timeframe (1M, 5M, 15M, 30M, 1H, 4H, 1D)
    const tfMult = getTimeframeMultiplier(timeframe);
    minDist *= tfMult;
    targetDist *= tfMult;
    maxDist *= tfMult;
    slDist *= tfMult;
    zonePadding *= Math.max(0.6, Math.min(1.6, tfMult * 0.75));

    return {
        pipUnit,
        minDist,
        targetDist,
        maxDist,
        slDist,
        zonePadding,
        prec
    };
}

/**
 * Detects Market Structure & Timeframe Alignment:
 * Evaluates Higher Timeframe (4H / Daily) Macro Trend vs Active Market Structure Forming
 * E.g., if 4H trend is Bearish and Bullish structure is forming on 4H (Counter-Trend Shift / CHoCH),
 * or if 4H trend is Bullish and Bearish structure is forming on 4H (Counter-Trend Pullback),
 * or trend-aligned continuation (Bearish BOS / Bullish BOS).
 */
export function detectMarketStructureAlignment(
    higherTfRaw: any,
    intermediateTfRaw: any,
    structuralAnalysis: any,
    buySetup: SetupScenarioPlan,
    sellSetup: SetupScenarioPlan,
    livePrice: number,
    prec: number,
    asset: string,
    existingDetection?: any
): MarketStructureDetection {
    // 1. If Gemini already generated a valid detection, validate & enrich it
    if (existingDetection && existingDetection.macroTrend && existingDetection.formingStructure) {
        const macro = String(existingDetection.macroTrend).trim();
        const forming = String(existingDetection.formingStructure).trim();
        const badgeRaw = String(existingDetection.badgeLabel || '').trim();

        const isConflict = existingDetection.isConflictOrCounterTrend !== undefined
            ? Boolean(existingDetection.isConflictOrCounterTrend)
            : (macro.toLowerCase().includes('bear') && forming.toLowerCase().includes('bull')) ||
              (macro.toLowerCase().includes('bull') && forming.toLowerCase().includes('bear')) ||
              badgeRaw.toLowerCase().includes('counter-trend') ||
              badgeRaw.toLowerCase().includes('vs macro');
        
        let signalType = existingDetection.signalType;
        if (!signalType || (isConflict && !signalType.toString().startsWith('COUNTER_TREND'))) {
            if (isConflict) {
                signalType = forming.toLowerCase().includes('bull') 
                    ? 'COUNTER_TREND_BULLISH' 
                    : 'COUNTER_TREND_BEARISH';
            } else {
                signalType = forming.toLowerCase().includes('bull')
                    ? 'TREND_ALIGNED_BULLISH'
                    : 'TREND_ALIGNED_BEARISH';
            }
        }

        const badgeLabel = badgeRaw || (
            isConflict
                ? (signalType === 'COUNTER_TREND_BULLISH' ? '⚡ Counter-Trend Bullish Shift (4H)' : '⚠️ Counter-Trend Bearish Shift (4H)')
                : (signalType === 'TREND_ALIGNED_BULLISH' ? '🔥 Trend-Aligned Bullish BOS (4H)' : '🔥 Trend-Aligned Bearish BOS (4H)')
        );

        return {
            detectedTimeframe: existingDetection.detectedTimeframe || '4H',
            macroTrend: macro,
            formingStructure: forming,
            isConflictOrCounterTrend: isConflict,
            badgeLabel,
            signalType: signalType as any,
            summary: existingDetection.summary || `Market structure detection on 4H: Macro trend is ${macro} while ${forming}.`,
            triggerLevels: existingDetection.triggerLevels || {
                confirmationTrigger: buySetup?.limitEntryPrice ? `${buySetup.limitEntryPrice.toFixed(prec)}` : undefined,
                invalidationTrigger: sellSetup?.stopLoss ? `${sellSetup.stopLoss.toFixed(prec)}` : undefined
            }
        };
    }

    // 2. Intelligent Real-Time Structure Alignment Detection
    const trendText = String(higherTfRaw?.trend || '').toLowerCase();
    const formingExplicit = String(higherTfRaw?.formingStructure || '').trim();
    const intermediateStructure = String(intermediateTfRaw?.structure || intermediateTfRaw?.trend || '').toLowerCase();
    const marketStructureText = String(structuralAnalysis?.marketStructure || '').toLowerCase();
    const bias = String(structuralAnalysis?.bias || '').toUpperCase();

    const isMacroBearish = trendText.includes('bear') || trendText.includes('down');
    const isMacroBullish = trendText.includes('bull') || trendText.includes('up');

    // Detect if a Bullish structure is forming on 4H (e.g. Higher Lows, CHoCH, demand bounce, or intermediate order flow)
    const hasBullishForming = formingExplicit.toLowerCase().includes('bull') ||
        intermediateStructure.includes('bull') ||
        marketStructureText.includes('bull') ||
        marketStructureText.includes('higher low') ||
        marketStructureText.includes('choch') ||
        bias === 'BULLISH';

    // Detect if a Bearish structure is forming on 4H (e.g. Lower Highs, CHoCH, supply rejection, or intermediate order flow)
    const hasBearishForming = formingExplicit.toLowerCase().includes('bear') ||
        intermediateStructure.includes('bear') ||
        marketStructureText.includes('bear') ||
        marketStructureText.includes('lower high') ||
        marketStructureText.includes('choch') ||
        bias === 'BEARISH';

    // CASE 1: 4H Trend is Bearish AND Bullish structure is forming on the 4H timeframe
    if (isMacroBearish && hasBullishForming) {
        return {
            detectedTimeframe: '4H',
            macroTrend: 'Bearish',
            formingStructure: formingExplicit || 'Bullish Structure Forming (Internal Higher Lows / CHoCH)',
            isConflictOrCounterTrend: true,
            badgeLabel: '⚡ Counter-Trend Bullish Shift (4H)',
            signalType: 'COUNTER_TREND_BULLISH',
            summary: `4H Macro Trend is Bearish, but an emerging Bullish internal structure is actively forming on the 4H timeframe with higher lows mitigating demand. Caution: Avoid blind shorting into demand; watch for counter-trend reaction into 4H supply or wait for structural invalidation before macro trend continuation.`,
            triggerLevels: {
                confirmationTrigger: buySetup?.limitEntryPrice ? `${buySetup.limitEntryPrice.toFixed(prec)} (BOS Breakout)` : undefined,
                invalidationTrigger: buySetup?.stopLoss ? `${buySetup.stopLoss.toFixed(prec)} (Demand Invalidation)` : undefined
            }
        };
    }

    // CASE 2: 4H Trend is Bullish AND Bearish structure is forming on the 4H timeframe
    if (isMacroBullish && hasBearishForming) {
        return {
            detectedTimeframe: '4H',
            macroTrend: 'Bullish',
            formingStructure: formingExplicit || 'Bearish Structure Forming (Lower Highs / Counter-Trend Pullback)',
            isConflictOrCounterTrend: true,
            badgeLabel: '⚠️ Counter-Trend Bearish Shift (4H)',
            signalType: 'COUNTER_TREND_BEARISH',
            summary: `4H Macro Trend is Bullish, but an emerging Bearish internal structure is forming on the 4H timeframe after rejecting supply. Watch for retracement into discount demand before looking for primary trend continuation.`,
            triggerLevels: {
                confirmationTrigger: sellSetup?.limitEntryPrice ? `${sellSetup.limitEntryPrice.toFixed(prec)} (Breakdown Trigger)` : undefined,
                invalidationTrigger: sellSetup?.stopLoss ? `${sellSetup.stopLoss.toFixed(prec)} (Supply Invalidation)` : undefined
            }
        };
    }

    // CASE 3: 4H Trend is Bearish AND Bearish structure continuation
    if (isMacroBearish) {
        return {
            detectedTimeframe: '4H',
            macroTrend: 'Bearish',
            formingStructure: formingExplicit || 'Bearish BOS Continuation Forming (Lower Highs & Lows)',
            isConflictOrCounterTrend: false,
            badgeLabel: '🔥 Trend-Aligned Bearish BOS (4H)',
            signalType: 'TREND_ALIGNED_BEARISH',
            summary: `4H Macro Trend and 4H market structure are fully aligned in a Bearish Order Flow with consecutive lower highs and lower lows confirming institutional distribution.`,
            triggerLevels: {
                confirmationTrigger: sellSetup?.limitEntryPrice ? `${sellSetup.limitEntryPrice.toFixed(prec)} (Sell Trigger)` : undefined,
                invalidationTrigger: sellSetup?.stopLoss ? `${sellSetup.stopLoss.toFixed(prec)} (SL Protection)` : undefined
            }
        };
    }

    // CASE 4: 4H Trend is Bullish AND Bullish structure continuation
    return {
        detectedTimeframe: '4H',
        macroTrend: 'Bullish',
        formingStructure: formingExplicit || 'Bullish BOS Continuation Forming (Higher Highs & Lows)',
        isConflictOrCounterTrend: false,
        badgeLabel: '🔥 Trend-Aligned Bullish BOS (4H)',
        signalType: 'TREND_ALIGNED_BULLISH',
        summary: `4H Macro Trend and 4H market structure are in full Bullish confluence with higher highs and higher lows confirming sustained institutional accumulation.`,
        triggerLevels: {
            confirmationTrigger: buySetup?.limitEntryPrice ? `${buySetup.limitEntryPrice.toFixed(prec)} (Buy Trigger)` : undefined,
            invalidationTrigger: buySetup?.stopLoss ? `${buySetup.stopLoss.toFixed(prec)} (SL Protection)` : undefined
        }
    };
}

/**
 * Generates an accurate, dual-scenario institutional trade plan
 * based on live market structure, order block mitigation, and contingency breakout.
 */
export function generateStructuralFallbackSetup(
    symbol: string,
    livePrice: number,
    requestedBias?: 'BUY' | 'SELL',
    concept?: string,
    timeframe: string = '5M',
    quantStructure?: QuantitativeMarketStructure | null
): StructuralSetup {
    const metrics = getPipMetrics(symbol, livePrice, timeframe);
    const { prec, minDist, maxDist, targetDist, slDist, zonePadding } = metrics;

    const autoBias = quantStructure?.aiAutoSelect?.directionalBias;
    const emaBias: 'BUY' | 'SELL' = quantStructure
        ? (quantStructure.htfMacro.aboveEma200 ? 'BUY' : 'SELL')
        : 'BUY';
    const derivedBias: 'BUY' | 'SELL' = requestedBias
        || (autoBias === 'BULLISH' ? 'BUY' : autoBias === 'BEARISH' ? 'SELL' : emaBias);
    const isBuy = derivedBias === 'BUY';

    const effectiveConcept = (!concept || concept === 'Auto Select')
        ? (quantStructure?.aiAutoSelect ? `Auto Selected: ${quantStructure.aiAutoSelect.chosenConcept}` : 'Supply & Demand / SMC Market Structure')
        : concept;

    // 1. FULL BUY-SIDE SETUP (BUY ON BREAK ABOVE RESISTANCE)
    const rawQuantBuy = quantStructure?.bosBuyTrigger;
    const quantBuyGap = rawQuantBuy ? (rawQuantBuy - livePrice) : 0;
    const buyTriggerPrice = (rawQuantBuy && rawQuantBuy > livePrice && quantBuyGap >= minDist * 0.4 && quantBuyGap <= maxDist * 1.15)
        ? parseFloat(rawQuantBuy.toFixed(prec))
        : parseFloat((livePrice + targetDist).toFixed(prec));
    const buyZoneMin = parseFloat((buyTriggerPrice - zonePadding).toFixed(prec));
    const buyZoneMax = parseFloat((buyTriggerPrice + zonePadding).toFixed(prec));
    const rawBuySlDist = quantStructure?.recommendedBuySL && quantStructure.recommendedBuySL < buyTriggerPrice
        ? (buyTriggerPrice - quantStructure.recommendedBuySL)
        : slDist;
    const clampedBuySlDist = Math.max(slDist * 0.7, Math.min(slDist * 1.25, rawBuySlDist));
    const buySl = parseFloat((buyTriggerPrice - clampedBuySlDist).toFixed(prec));
    const buySlActualDist = Math.abs(buyTriggerPrice - buySl);
    const buyTp1 = parseFloat((buyTriggerPrice + buySlActualDist * 1.2).toFixed(prec));
    const buyTp2 = parseFloat((buyTriggerPrice + buySlActualDist * 2.0).toFixed(prec));
    const buyTp3 = parseFloat((buyTriggerPrice + buySlActualDist * 3.0).toFixed(prec));
    const buyDistPts = Math.abs(buyTriggerPrice - livePrice);
    const buyDistPct = livePrice > 0 ? (buyDistPts / livePrice) * 100 : 0;

    const buySetup: SetupScenarioPlan = {
        id: `buy_${Date.now()}`,
        name: 'Buy-Side Setup (Break Above Trigger)',
        role: 'BUY_SIDE',
        orderType: 'BUY',
        zoneRange: `${buyZoneMin} - ${buyZoneMax}`,
        limitEntryPrice: buyTriggerPrice,
        stopLoss: buySl,
        takeProfit1: buyTp1,
        takeProfit2: buyTp2,
        takeProfit3: buyTp3,
        riskRewardRatio: 2.0,
        distancePoints: buyDistPts,
        distancePercent: buyDistPct,
        limitActivationCondition: `At current price (${livePrice.toFixed(prec)}), if price breaks and confirms above ${buyTriggerPrice.toFixed(prec)} (Zone: ${buyZoneMin} - ${buyZoneMax}), WE BUY with Stop Loss at ${buySl.toFixed(prec)} and TP1 at ${buyTp1.toFixed(prec)}, TP2 at ${buyTp2.toFixed(prec)}.`,
        invalidationCondition: `Cancel buy setup if price fails to hold above ${buyTriggerPrice.toFixed(prec)} and closes below ${buySl.toFixed(prec)}.`,
        scenarioDescription: `Buy on confirmed ${timeframe} breakout above nearest resistance.`
    };

    // 2. FULL SELL-SIDE SETUP (SELL ON BREAK BELOW SUPPORT)
    const rawQuantSell = quantStructure?.bosSellTrigger;
    const quantSellGap = rawQuantSell ? (livePrice - rawQuantSell) : 0;
    const sellTriggerPrice = (rawQuantSell && rawQuantSell < livePrice && rawQuantSell !== buyTriggerPrice && quantSellGap >= minDist * 0.4 && quantSellGap <= maxDist * 1.15)
        ? parseFloat(rawQuantSell.toFixed(prec))
        : parseFloat((livePrice - targetDist).toFixed(prec));
    const sellZoneMin = parseFloat((sellTriggerPrice - zonePadding).toFixed(prec));
    const sellZoneMax = parseFloat((sellTriggerPrice + zonePadding).toFixed(prec));
    const rawSellSlDist = quantStructure?.recommendedSellSL && quantStructure.recommendedSellSL > sellTriggerPrice
        ? (quantStructure.recommendedSellSL - sellTriggerPrice)
        : slDist;
    const clampedSellSlDist = Math.max(slDist * 0.7, Math.min(slDist * 1.25, rawSellSlDist));
    const sellSl = parseFloat((sellTriggerPrice + clampedSellSlDist).toFixed(prec));
    const sellSlActualDist = Math.abs(sellSl - sellTriggerPrice);
    const sellTp1 = parseFloat((sellTriggerPrice - sellSlActualDist * 1.2).toFixed(prec));
    const sellTp2 = parseFloat((sellTriggerPrice - sellSlActualDist * 2.0).toFixed(prec));
    const sellTp3 = parseFloat((sellTriggerPrice - sellSlActualDist * 3.0).toFixed(prec));
    const sellDistPts = Math.abs(livePrice - sellTriggerPrice);
    const sellDistPct = livePrice > 0 ? (sellDistPts / livePrice) * 100 : 0;

    const sellSetup: SetupScenarioPlan = {
        id: `sell_${Date.now()}`,
        name: 'Sell-Side Setup (Break Below Trigger)',
        role: 'SELL_SIDE',
        orderType: 'SELL',
        zoneRange: `${sellZoneMin} - ${sellZoneMax}`,
        limitEntryPrice: sellTriggerPrice,
        stopLoss: sellSl,
        takeProfit1: sellTp1,
        takeProfit2: sellTp2,
        takeProfit3: sellTp3,
        riskRewardRatio: 2.0,
        distancePoints: sellDistPts,
        distancePercent: sellDistPct,
        limitActivationCondition: `At current price (${livePrice.toFixed(prec)}), if price breaks and confirms below ${sellTriggerPrice.toFixed(prec)} (Zone: ${sellZoneMin} - ${sellZoneMax}), WE SELL with Stop Loss at ${sellSl.toFixed(prec)} and TP1 at ${sellTp1.toFixed(prec)}, TP2 at ${sellTp2.toFixed(prec)}.`,
        invalidationCondition: `Cancel sell setup if price fails to hold below ${sellTriggerPrice.toFixed(prec)} and closes above ${sellSl.toFixed(prec)}.`,
        scenarioDescription: `Sell on confirmed ${timeframe} breakdown below nearest support.`
    };

    // 3. PLAN B: CONTINGENCY SETUP (STRUCTURAL LIMIT ORDER SETUP)
    const limitIsBuy = isBuy;
    const limitOffset = Math.min(targetDist * 1.35, maxDist * 1.15);
    const eq = quantStructure?.historicMeasurements?.equilibriumMidpoint;
    const eqValid = eq && Math.abs(eq - livePrice) >= minDist * 0.8 && Math.abs(eq - livePrice) <= maxDist * 1.2;
    const limitEntry = (eqValid && ((limitIsBuy && eq! < livePrice) || (!limitIsBuy && eq! > livePrice)))
        ? parseFloat(eq!.toFixed(prec))
        : (limitIsBuy
            ? parseFloat((livePrice - limitOffset).toFixed(prec))
            : parseFloat((livePrice + limitOffset).toFixed(prec)));
    const limitSlVal = limitIsBuy
        ? parseFloat((limitEntry - slDist).toFixed(prec))
        : parseFloat((limitEntry + slDist).toFixed(prec));
    const limitTp1 = limitIsBuy ? parseFloat((limitEntry + slDist * 1.2).toFixed(prec)) : parseFloat((limitEntry - slDist * 1.2).toFixed(prec));
    const limitTp2 = limitIsBuy ? parseFloat((limitEntry + slDist * 2.0).toFixed(prec)) : parseFloat((limitEntry - slDist * 2.0).toFixed(prec));
    const limitTp3 = limitIsBuy ? parseFloat((limitEntry + slDist * 3.0).toFixed(prec)) : parseFloat((limitEntry - slDist * 3.0).toFixed(prec));
    const limitDistPts = Math.abs(livePrice - limitEntry);
    const limitDistPct = livePrice > 0 ? (limitDistPts / livePrice) * 100 : 0;

    const contingencyLimitSetup: SetupScenarioPlan = {
        id: `limit_${Date.now()}`,
        name: 'Plan B: Structural Limit Order Contingency',
        role: 'CONTINGENCY_LIMIT',
        orderType: limitIsBuy ? 'BUY LIMIT' : 'SELL LIMIT',
        zoneRange: `${(limitEntry - zonePadding).toFixed(prec)} - ${(limitEntry + zonePadding).toFixed(prec)}`,
        limitEntryPrice: limitEntry,
        stopLoss: limitSlVal,
        takeProfit1: limitTp1,
        takeProfit2: limitTp2,
        takeProfit3: limitTp3,
        riskRewardRatio: 2.0,
        distancePoints: limitDistPts,
        distancePercent: limitDistPct,
        limitActivationCondition: `Deploy Plan B ${limitIsBuy ? 'BUY LIMIT' : 'SELL LIMIT'} at ${limitEntry.toFixed(prec)} if price sweeps nearby liquidity before reversing.`,
        invalidationCondition: `Cancel pending limit order if price breaks invalidation at ${limitSlVal.toFixed(prec)}.`,
        scenarioDescription: `Plan B Contingency: Pending limit order resting near current price structure.`,
        triggerCondition: `Deploy Plan B if price pulls back to ${limitEntry.toFixed(prec)} instead of breaking out.`
    };

    const primaryScenario = isBuy ? buySetup : sellSetup;
    const hm = quantStructure?.historicMeasurements;
    const tfUpper = (timeframe || '5M').toUpperCase().trim();
    const htfLabel = quantStructure?.htfMacroLabel || (tfUpper === '1H' ? 'Daily (1D)' : tfUpper === '4H' ? 'Weekly (W1)' : tfUpper === '1D' ? 'Monthly (MN)' : '4H / 1D');
    const itfLabel = quantStructure?.intermediateLabel || (tfUpper === '1H' ? '4H Structure' : tfUpper === '4H' ? 'Daily (1D)' : tfUpper === '1D' ? 'Weekly (W1)' : '15M / 1H');
    const ltfLabel = `${tfUpper} Execution Trigger`;

    const macroTrendStr = quantStructure ? `${quantStructure.htfMacro.trend} Structure` : (isBuy ? 'Bullish Structure' : 'Bearish Structure');
    const intTrendStr = quantStructure?.intermediate?.trend || (isBuy ? 'Bullish' : 'Bearish');

    return {
        id: `setup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        asset: symbol,
        displaySymbol: symbol,
        derivSymbol: symbol.replace(/\s+/g, '').replace('/', ''),
        livePriceAtCreation: livePrice,
        conceptApplied: effectiveConcept,
        autoSelectDetails: quantStructure?.aiAutoSelect,
        historicMeasurements: hm,
        quantStructure: quantStructure || undefined,
        candleContext: quantStructure ? {
            count1D: quantStructure.dailyStructure?.candleCount,
            count4H: quantStructure.htfMacro.candleCount,
            count1H: quantStructure.intermediate.candleCount,
            countExec: quantStructure.execCandleStructure.candleCount,
            execTimeframe: tfUpper,
            scannedAtIso: quantStructure.scannedAtIso
        } : undefined,
        buySetup,
        sellSetup,
        contingencyLimitSetup,
        scenario1: primaryScenario,
        scenario2: contingencyLimitSetup,
        orderType: primaryScenario.orderType,
        limitEntryPrice: primaryScenario.limitEntryPrice,
        stopLoss: primaryScenario.stopLoss,
        takeProfit1: primaryScenario.takeProfit1,
        takeProfit2: primaryScenario.takeProfit2,
        takeProfit3: primaryScenario.takeProfit3,
        riskRewardRatio: primaryScenario.riskRewardRatio,
        distancePoints: primaryScenario.distancePoints,
        distancePercent: primaryScenario.distancePercent,
        limitActivationCondition: primaryScenario.limitActivationCondition,
        invalidationCondition: primaryScenario.invalidationCondition,
        orderValidity: "Good 'Til Cancelled (24h)",
        timeframeSelected: tfUpper,
        timeframeBreakdown: {
            higherTimeframe: {
                timeframe: htfLabel,
                trend: macroTrendStr,
                formingStructure: quantStructure?.formingMacroStructure || (isBuy ? 'Bullish Structure Forming' : 'Bearish Structure Forming'),
                structureStatus: quantStructure?.isCounterTrendShift ? 'Counter-Trend Shift' : 'Trend-Aligned Continuation',
                keyLevels: hm
                    ? `Historic Range ${hm.historicLow.toFixed(prec)} - ${hm.historicHigh.toFixed(prec)} (${hm.rangePositionPct}% ${hm.zoneClassification} | EMA200: ${hm.ema200Macro.toFixed(prec)})`
                    : (isBuy ? `Key HTF Liquidity: ${(livePrice * 1.008).toFixed(prec)}` : `Key HTF Liquidity: ${(livePrice * 0.992).toFixed(prec)}`),
                summary: hm
                    ? `Live price (${livePrice.toFixed(prec)}) sits ${hm.macroDeltaPct >= 0 ? '+' : ''}${hm.macroDeltaPct}% vs macro period open (${hm.macroAnchorPrice.toFixed(prec)}) at ${hm.rangePositionPct}% range depth (${hm.zoneClassification}).`
                    : `Macro structural alignment on ${htfLabel} higher timeframe range.`
            },
            intermediateTimeframe: {
                timeframe: itfLabel,
                structure: `${intTrendStr} Order Flow`,
                trend: intTrendStr,
                summary: quantStructure
                    ? `Intermediate ${quantStructure.intermediate.timeframe} holds ${intTrendStr} structure between support ${quantStructure.intermediate.nearestSupport.toFixed(prec)} and resistance ${quantStructure.intermediate.nearestResistance.toFixed(prec)}.`
                    : `Intermediate ${itfLabel} trend confirms direction with unmitigated institutional imbalances.`
            },
            lowerTimeframe: {
                timeframe: ltfLabel,
                entryTrigger: `Buy on ${tfUpper} break above ${buyTriggerPrice.toFixed(prec)} | Sell on ${tfUpper} break below ${sellTriggerPrice.toFixed(prec)}`,
                summary: `Execution triggers strictly calibrated to ${tfUpper} structural ATR(${quantStructure?.atrVolatilityExec || '14'}) proximity.`
            },
            marketStructureDetection: detectMarketStructureAlignment(
                { trend: macroTrendStr, formingStructure: quantStructure?.formingMacroStructure || (isBuy ? 'Bullish Structure Forming' : 'Bearish Structure Forming') },
                { structure: `${intTrendStr} Order Flow`, trend: intTrendStr },
                { bias: derivedBias === 'BUY' ? 'BULLISH' : 'BEARISH', marketStructure: quantStructure?.formingMacroStructure || (isBuy ? 'Bullish Structure' : 'Bearish Structure') },
                buySetup,
                sellSetup,
                livePrice,
                prec,
                symbol,
                quantStructure ? {
                    detectedTimeframe: quantStructure.htfMacroLabel,
                    macroTrend: quantStructure.htfMacro.trend,
                    formingStructure: quantStructure.formingMacroStructure,
                    isConflictOrCounterTrend: quantStructure.isCounterTrendShift
                } : undefined
            )
        },
        structuralAnalysis: {
            bias: isBuy ? 'BULLISH' : 'BEARISH',
            marketStructure: quantStructure?.formingMacroStructure || `${tfUpper} Structural Equilibrium with distinct Buy & Sell breakout triggers`,
            keySupport: quantStructure?.historicMeasurements?.nearestSupport || sellSl,
            keyResistance: quantStructure?.historicMeasurements?.nearestResistance || buySl,
            breakOfStructureLevel: buyTriggerPrice,
            changeOfCharacterLevel: quantStructure?.chochLevel || sellTriggerPrice,
            liquidityTarget: isBuy ? buyTp2.toString() : sellTp2.toString(),
            tradeRationale: quantStructure?.aiAutoSelect?.selectionRationale
                || `Complete dual Buy-Side (${buyTriggerPrice.toFixed(prec)}) and Sell-Side (${sellTriggerPrice.toFixed(prec)}) playbook calibrated from live candle structure up to current time.`
        }
    };
}

/**
 * Runs a pre-analysis scan of historical candles right up to the current time,
 * computes multi-timeframe trend & market structure, measures Current Price vs Historic Prices,
 * and derives the AI Auto-Select strategy recommendation BEFORE generating a setup.
 */
export async function scanMarketStructureBeforeSetup(
    activeSymbol: string,
    livePrice: number,
    timeframe: string = '5M'
): Promise<PreAnalysisScanResult> {
    const activeTimeframe = (timeframe || '5M').toUpperCase().trim();
    const prec = getPrecisionForSymbol(activeSymbol, livePrice);

    try {
        const response = await fetch('/api/setup/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                asset: activeSymbol,
                livePrice,
                precision: prec,
                timeframe: activeTimeframe
            })
        });

        if (response.ok) {
            const data = await response.json();
            if (data && data.quantStructure) {
                return {
                    asset: data.asset || activeSymbol,
                    livePrice: Number(data.livePrice) || livePrice,
                    timeframe: data.timeframe || activeTimeframe,
                    candleContext: data.candleContext || {},
                    quantStructure: data.quantStructure,
                    scannedAt: Date.now()
                };
            }
        }
    } catch (scanErr) {
        console.warn('[StructuralSetupService] Server pre-scan failed, executing resilient client multi-timeframe candle scan:', scanErr);
    }

    // Resilient client-side fallback using /api/derivData so scanning always succeeds
    const execGran = getExecGranularitySec(activeTimeframe);
    const needsWeekly = activeTimeframe === '4H' || activeTimeframe === '1D';
    const needsMonthly = activeTimeframe === '1D';

    const fetchHist = async (gran: number, cnt: number) => {
        try {
            const r = await fetch(`/api/derivData?symbol=${encodeURIComponent(activeSymbol)}&history=true&granularity=${gran}&count=${cnt}`);
            if (!r.ok) return [];
            const d = await r.json();
            return Array.isArray(d?.candles) ? d.candles : [];
        } catch {
            return [];
        }
    };

    const [c1D, c4H, c1H, cExec, c1W, c1M] = await Promise.all([
        fetchHist(86400, 260),
        fetchHist(14400, 260),
        fetchHist(3600, 260),
        fetchHist(execGran, 260),
        needsWeekly ? fetchHist(604800, 220) : Promise.resolve([]),
        needsMonthly ? fetchHist(2592000, 120) : Promise.resolve([])
    ]);

    const quantStructure = analyzeMultiTimeframeMarketStructure(
        c1D,
        c4H,
        c1H,
        cExec,
        activeSymbol,
        livePrice,
        prec,
        activeTimeframe,
        c1W,
        c1M
    );

    const firstEpoch = quantStructure.htfMacro.firstEpoch || quantStructure.execCandleStructure.firstEpoch || Math.floor(Date.now() / 1000);
    const lastEpoch = quantStructure.execCandleStructure.lastEpoch || quantStructure.htfMacro.lastEpoch || Math.floor(Date.now() / 1000);

    return {
        asset: activeSymbol,
        livePrice,
        timeframe: activeTimeframe,
        candleContext: {
            count1M: c1M.length,
            count1W: c1W.length,
            count1D: c1D.length,
            count4H: c4H.length,
            count1H: c1H.length,
            countExec: cExec.length,
            execTimeframe: activeTimeframe,
            totalBarsAnalyzed: c1D.length + c4H.length + c1H.length + cExec.length + c1W.length + c1M.length,
            firstCandleEpoch: firstEpoch,
            lastCandleEpoch: lastEpoch,
            firstCandleIso: new Date(firstEpoch * 1000).toISOString(),
            lastCandleIso: new Date(lastEpoch * 1000).toISOString(),
            scannedAtIso: quantStructure.scannedAtIso
        },
        quantStructure,
        scannedAt: Date.now()
    };
}

/**
 * Generates an institutional structural trade setup using server-side models
 * via dedicated /api/gemini/setup-plan proxy, AFTER scanning multi-timeframe candle history
 * up to current time and measuring Current -> Historic price structure.
 */
export async function generateStructuralMarketSetup(
    userMessage: string,
    activeSymbol: string,
    livePrice: number,
    concept?: string,
    images?: Array<{ mimeType: string; data: string }>,
    timeframe: string = '5M',
    preScan?: PreAnalysisScanResult | null,
    onStageChange?: (stage: 'scanning_candles' | 'measuring_structure' | 'synthesizing_setup', scan?: PreAnalysisScanResult) => void
): Promise<{ text: string; setup: StructuralSetup; scanResult?: PreAnalysisScanResult }> {
    // 1. Identify target asset
    const detected = extractAssetsFromText(userMessage, false);
    let targetAsset = activeSymbol;
    if (detected.length > 0) {
        const detectedSymbol = detected[0].displaySymbol;
        if (normalizeSymbolKey(detectedSymbol) === normalizeSymbolKey(activeSymbol)) {
            targetAsset = activeSymbol;
        } else {
            targetAsset = detectedSymbol;
        }
    }

    // Retrieve fresh live price if available
    let currentPrice = livePrice;
    const isTargetSameAsActive = normalizeSymbolKey(targetAsset) === normalizeSymbolKey(activeSymbol);
    if (!isTargetSameAsActive || !currentPrice || currentPrice <= 0) {
        const item = derivStream.getLatestPrice(targetAsset) || findAssetPrice(derivStream.getLatestPrices(), targetAsset);
        if (item && item.price > 0) {
            currentPrice = item.price;
        } else {
            const fallbackP = getMarketFallbackPrice(targetAsset);
            if (fallbackP && fallbackP > 0) {
                currentPrice = fallbackP;
            } else if (ACCURATE_MARKET_FALLBACKS[targetAsset]) {
                currentPrice = ACCURATE_MARKET_FALLBACKS[targetAsset].price;
            }
        }
    }

    // Determine bias preference from prompt if user hinted
    const upperMsg = userMessage.toUpperCase();
    let requestedBias: 'BUY' | 'SELL' | undefined = undefined;
    if (upperMsg.includes('BUY') || upperMsg.includes('LONG') || upperMsg.includes('BULL')) requestedBias = 'BUY';
    else if (upperMsg.includes('SELL') || upperMsg.includes('SHORT') || upperMsg.includes('BEAR')) requestedBias = 'SELL';

    const activeTimeframe = (timeframe || '5M').toUpperCase().trim();
    const prec = getPrecisionForSymbol(targetAsset, currentPrice);

    // 2. Mandatory Pre-Analysis Scan of Candles, Trend, Structure & Historic -> Current Measurements
    let effectiveScan = preScan && normalizeSymbolKey(preScan.asset) === normalizeSymbolKey(targetAsset) && preScan.timeframe === activeTimeframe && (Date.now() - preScan.scannedAt) < 35000
        ? preScan
        : null;

    if (!effectiveScan) {
        onStageChange?.('scanning_candles');
        effectiveScan = await scanMarketStructureBeforeSetup(targetAsset, currentPrice, activeTimeframe);
        if (effectiveScan.livePrice > 0) {
            currentPrice = effectiveScan.livePrice;
        }
    }
    onStageChange?.('measuring_structure', effectiveScan);

    // Baseline deterministic fallback setup powered by the scanned quantStructure (never random!)
    const fallbackSetup = generateStructuralFallbackSetup(
        targetAsset,
        currentPrice,
        requestedBias,
        concept,
        activeTimeframe,
        effectiveScan?.quantStructure
    );

    // 3. Query dedicated server proxy /api/gemini/setup-plan with pre-scanned structure
    onStageChange?.('synthesizing_setup', effectiveScan);
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 95000);
        const response = await fetch('/api/gemini/setup-plan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                asset: targetAsset,
                livePrice: currentPrice,
                userMessage,
                precision: prec,
                requestedBias,
                concept,
                timeframe: activeTimeframe,
                images: Array.isArray(images) ? images.slice(0, 5) : [],
                preScannedQuantStructure: effectiveScan?.quantStructure,
                preScannedCandleContext: effectiveScan?.candleContext
            }),
            signal: controller.signal
        }).finally(() => clearTimeout(timeoutId));

        if (response.ok) {
            const parsed = await response.json();
            const validatedSetup = buildValidatedSetupFromRaw(parsed, targetAsset, currentPrice, fallbackSetup, prec, activeTimeframe);
            return {
                text: buildSetupSummaryMarkdown(validatedSetup),
                setup: validatedSetup,
                scanResult: effectiveScan
            };
        }
    } catch (proxyErr) {
        console.warn('[StructuralSetupService] Server proxy attempt failed, falling back to structural mathematical setup:', proxyErr);
    }

    // 4. Deterministic fallback backed by real scanned candle structure
    return {
        text: buildSetupSummaryMarkdown(fallbackSetup),
        setup: fallbackSetup,
        scanResult: effectiveScan
    };
}

function buildValidatedSetupFromRaw(
    parsed: any,
    targetAsset: string,
    currentPrice: number,
    fallbackSetup: StructuralSetup,
    prec: number,
    timeframe: string = '5M'
): StructuralSetup {
    const metrics = getPipMetrics(targetAsset, currentPrice, timeframe);
    const { minDist, maxDist, targetDist, slDist, zonePadding } = metrics;

    // 1. Parse Buy-Side Setup
    const rawBuy = parsed.buySetup || parsed.scenario1 || fallbackSetup.buySetup;
    let buyEntry = parseFloat(Number(rawBuy.limitEntryPrice).toFixed(prec));
    let buySl = parseFloat(Number(rawBuy.stopLoss).toFixed(prec));

    // Buy Entry must strictly be ABOVE live price and tightly bounded
    const maxAllowedGap = Math.max(maxDist * 1.15, slDist * 0.85);
    const buyDiff = buyEntry - currentPrice;
    if (isNaN(buyEntry) || buyEntry <= currentPrice || buyDiff < (minDist * 0.4) || buyDiff > maxAllowedGap) {
        buyEntry = fallbackSetup.buySetup.limitEntryPrice > currentPrice
            ? fallbackSetup.buySetup.limitEntryPrice
            : parseFloat((currentPrice + targetDist).toFixed(prec));
    }

    // Buy SL strictly clamped between [0.7 * slDist, 1.3 * slDist] below buyEntry
    const buySlDiff = buyEntry - buySl;
    if (isNaN(buySl) || buySl >= buyEntry || buySlDiff < (slDist * 0.7) || buySlDiff > (slDist * 1.3)) {
        buySl = parseFloat((buyEntry - slDist).toFixed(prec));
    }
    const finalBuySlDist = Math.abs(buyEntry - buySl);

    const buyTp1 = parseFloat((buyEntry + finalBuySlDist * 1.2).toFixed(prec));
    const buyTp2 = parseFloat((buyEntry + finalBuySlDist * 2.0).toFixed(prec));
    const buyTp3 = parseFloat((buyEntry + finalBuySlDist * 3.0).toFixed(prec));

    const buyDistPts = Math.abs(currentPrice - buyEntry);
    const buyDistPct = currentPrice > 0 ? (buyDistPts / currentPrice) * 100 : 0;
    const buyZoneMin = parseFloat((buyEntry - zonePadding).toFixed(prec));
    const buyZoneMax = parseFloat((buyEntry + zonePadding).toFixed(prec));

    const buySetup: SetupScenarioPlan = {
        id: `buy_${Date.now()}`,
        name: rawBuy.name || 'Buy-Side Setup (Break Above Trigger)',
        role: 'BUY_SIDE',
        orderType: 'BUY',
        zoneRange: `${buyZoneMin} - ${buyZoneMax}`,
        limitEntryPrice: buyEntry,
        stopLoss: buySl,
        takeProfit1: buyTp1,
        takeProfit2: buyTp2,
        takeProfit3: buyTp3,
        riskRewardRatio: 2.0,
        distancePoints: buyDistPts,
        distancePercent: buyDistPct,
        limitActivationCondition: `At current price (${currentPrice.toFixed(prec)}), if price breaks and confirms above ${buyEntry.toFixed(prec)} (Zone: ${buyZoneMin} - ${buyZoneMax}), WE BUY with Stop Loss at ${buySl.toFixed(prec)} and TP1 at ${buyTp1.toFixed(prec)}, TP2 at ${buyTp2.toFixed(prec)}.`,
        invalidationCondition: rawBuy.invalidationCondition || `Cancel buy setup if price fails to hold above ${buyEntry.toFixed(prec)} and closes below ${buySl.toFixed(prec)}.`,
        scenarioDescription: rawBuy.scenarioDescription || fallbackSetup.buySetup.scenarioDescription
    };

    // 2. Parse Sell-Side Setup
    const rawSell = parsed.sellSetup || fallbackSetup.sellSetup;
    let sellEntry = parseFloat(Number(rawSell.limitEntryPrice).toFixed(prec));
    let sellSl = parseFloat(Number(rawSell.stopLoss).toFixed(prec));

    // Sell Entry must strictly be BELOW live price and tightly bounded
    const sellDiff = currentPrice - sellEntry;
    if (isNaN(sellEntry) || sellEntry >= currentPrice || sellEntry === buyEntry || sellDiff < (minDist * 0.4) || sellDiff > maxAllowedGap) {
        sellEntry = (fallbackSetup.sellSetup.limitEntryPrice < currentPrice && fallbackSetup.sellSetup.limitEntryPrice !== buyEntry)
            ? fallbackSetup.sellSetup.limitEntryPrice
            : parseFloat((currentPrice - targetDist).toFixed(prec));
    }

    // Sell SL strictly clamped between [0.7 * slDist, 1.3 * slDist] above sellEntry
    const sellSlDiff = sellSl - sellEntry;
    if (isNaN(sellSl) || sellSl <= sellEntry || sellSlDiff < (slDist * 0.7) || sellSlDiff > (slDist * 1.3)) {
        sellSl = parseFloat((sellEntry + slDist).toFixed(prec));
    }
    const finalSellSlDist = Math.abs(sellEntry - sellSl);

    const sellTp1 = parseFloat((sellEntry - finalSellSlDist * 1.2).toFixed(prec));
    const sellTp2 = parseFloat((sellEntry - finalSellSlDist * 2.0).toFixed(prec));
    const sellTp3 = parseFloat((sellEntry - finalSellSlDist * 3.0).toFixed(prec));

    const sellDistPts = Math.abs(currentPrice - sellEntry);
    const sellDistPct = currentPrice > 0 ? (sellDistPts / currentPrice) * 100 : 0;
    const sellZoneMin = parseFloat((sellEntry - zonePadding).toFixed(prec));
    const sellZoneMax = parseFloat((sellEntry + zonePadding).toFixed(prec));

    const sellSetup: SetupScenarioPlan = {
        id: `sell_${Date.now()}`,
        name: rawSell.name || 'Sell-Side Setup (Break Below Trigger)',
        role: 'SELL_SIDE',
        orderType: 'SELL',
        zoneRange: `${sellZoneMin} - ${sellZoneMax}`,
        limitEntryPrice: sellEntry,
        stopLoss: sellSl,
        takeProfit1: sellTp1,
        takeProfit2: sellTp2,
        takeProfit3: sellTp3,
        riskRewardRatio: 2.0,
        distancePoints: sellDistPts,
        distancePercent: sellDistPct,
        limitActivationCondition: `At current price (${currentPrice.toFixed(prec)}), if price breaks and confirms below ${sellEntry.toFixed(prec)} (Zone: ${sellZoneMin} - ${sellZoneMax}), WE SELL with Stop Loss at ${sellSl.toFixed(prec)} and TP1 at ${sellTp1.toFixed(prec)}, TP2 at ${sellTp2.toFixed(prec)}.`,
        invalidationCondition: rawSell.invalidationCondition || `Cancel sell setup if price fails to hold below ${sellEntry.toFixed(prec)} and closes above ${sellSl.toFixed(prec)}.`,
        scenarioDescription: rawSell.scenarioDescription || fallbackSetup.sellSetup.scenarioDescription
    };

    // 3. Parse Plan B: Contingency Limit Order Setup (tightly clamped near spot)
    const rawLimit = parsed.contingencyLimitSetup || parsed.scenario2 || fallbackSetup.contingencyLimitSetup;
    const limitOrderType = (rawLimit.orderType || fallbackSetup.contingencyLimitSetup.orderType || 'BUY LIMIT').toUpperCase() as any;
    const isLimitBuy = String(limitOrderType).includes('BUY');

    let limitEntry = parseFloat(Number(rawLimit.limitEntryPrice).toFixed(prec));
    let limitSl = parseFloat(Number(rawLimit.stopLoss).toFixed(prec));
    const limitOffset = Math.min(targetDist * 1.35, maxDist * 1.15);
    const limitGap = Math.abs(currentPrice - limitEntry);

    if (
        isNaN(limitEntry) ||
        limitEntry <= 0 ||
        limitEntry === buyEntry ||
        limitEntry === sellEntry ||
        (isLimitBuy && limitEntry >= currentPrice) ||
        (!isLimitBuy && limitEntry <= currentPrice) ||
        limitGap < minDist * 0.5 ||
        limitGap > maxDist * 1.25
    ) {
        limitEntry = isLimitBuy
            ? parseFloat((currentPrice - limitOffset).toFixed(prec))
            : parseFloat((currentPrice + limitOffset).toFixed(prec));
    }
    const limitSlDiff = isLimitBuy ? (limitEntry - limitSl) : (limitSl - limitEntry);
    if (isNaN(limitSl) || limitSl <= 0 || limitSlDiff < slDist * 0.7 || limitSlDiff > slDist * 1.3) {
        limitSl = isLimitBuy 
            ? parseFloat((limitEntry - slDist).toFixed(prec))
            : parseFloat((limitEntry + slDist).toFixed(prec));
    }
    const finalLimitSlDist = Math.abs(limitEntry - limitSl);
    const limitTp1 = isLimitBuy ? parseFloat((limitEntry + finalLimitSlDist * 1.2).toFixed(prec)) : parseFloat((limitEntry - finalLimitSlDist * 1.2).toFixed(prec));
    const limitTp2 = isLimitBuy ? parseFloat((limitEntry + finalLimitSlDist * 2.0).toFixed(prec)) : parseFloat((limitEntry - finalLimitSlDist * 2.0).toFixed(prec));
    const limitTp3 = isLimitBuy ? parseFloat((limitEntry + finalLimitSlDist * 3.0).toFixed(prec)) : parseFloat((limitEntry - finalLimitSlDist * 3.0).toFixed(prec));

    const limitDistPts = Math.abs(currentPrice - limitEntry);
    const limitDistPct = currentPrice > 0 ? (limitDistPts / currentPrice) * 100 : 0;

    const contingencyLimitSetup: SetupScenarioPlan = {
        id: `limit_${Date.now()}`,
        name: rawLimit.name || fallbackSetup.contingencyLimitSetup.name,
        role: 'CONTINGENCY_LIMIT',
        orderType: limitOrderType,
        zoneRange: `${(limitEntry - zonePadding).toFixed(prec)} - ${(limitEntry + zonePadding).toFixed(prec)}`,
        limitEntryPrice: limitEntry,
        stopLoss: limitSl,
        takeProfit1: limitTp1,
        takeProfit2: limitTp2,
        takeProfit3: limitTp3,
        riskRewardRatio: 2.0,
        distancePoints: limitDistPts,
        distancePercent: limitDistPct,
        limitActivationCondition: `Deploy Plan B ${limitOrderType} at ${limitEntry.toFixed(prec)} if price sweeps nearby liquidity before reversing.`,
        invalidationCondition: rawLimit.invalidationCondition || fallbackSetup.contingencyLimitSetup.invalidationCondition,
        scenarioDescription: rawLimit.scenarioDescription || fallbackSetup.contingencyLimitSetup.scenarioDescription,
        triggerCondition: `Deploy Plan B if price pulls back to ${limitEntry.toFixed(prec)} instead of breaking out.`
    };

    // Primary scenario defaults to buySetup
    const primaryScenario = buySetup;

    return {
        id: `setup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        asset: targetAsset,
        displaySymbol: targetAsset,
        derivSymbol: targetAsset.replace(/\s+/g, '').replace('/', ''),
        livePriceAtCreation: currentPrice,
        conceptApplied: parsed.conceptApplied || fallbackSetup.conceptApplied,
        imageAnalysisSummary: parsed.imageAnalysisSummary || undefined,
        buySetup,
        sellSetup,
        contingencyLimitSetup,
        scenario1: primaryScenario,
        scenario2: contingencyLimitSetup,
        orderType: primaryScenario.orderType,
        limitEntryPrice: primaryScenario.limitEntryPrice,
        stopLoss: primaryScenario.stopLoss,
        takeProfit1: primaryScenario.takeProfit1,
        takeProfit2: primaryScenario.takeProfit2,
        takeProfit3: primaryScenario.takeProfit3,
        riskRewardRatio: primaryScenario.riskRewardRatio,
        distancePoints: primaryScenario.distancePoints,
        distancePercent: primaryScenario.distancePercent,
        limitActivationCondition: primaryScenario.limitActivationCondition,
        invalidationCondition: primaryScenario.invalidationCondition,
        timeframeSelected: timeframe,
        timeframeBreakdown: (() => {
            const tfRaw = parsed.timeframeBreakdown || fallbackSetup.timeframeBreakdown;
            const hTf = tfRaw.higherTimeframe || fallbackSetup.timeframeBreakdown.higherTimeframe;
            const iTf = tfRaw.intermediateTimeframe || fallbackSetup.timeframeBreakdown.intermediateTimeframe;
            const lTf = tfRaw.lowerTimeframe || fallbackSetup.timeframeBreakdown.lowerTimeframe;
            const sa = parsed.structuralAnalysis || fallbackSetup.structuralAnalysis;

            const detection = detectMarketStructureAlignment(
                hTf,
                iTf,
                sa,
                buySetup,
                sellSetup,
                currentPrice,
                prec,
                targetAsset,
                tfRaw.marketStructureDetection
            );

            return {
                higherTimeframe: {
                    ...hTf,
                    formingStructure: hTf.formingStructure || detection.formingStructure,
                    structureStatus: hTf.structureStatus || (detection.isConflictOrCounterTrend ? 'Counter-Trend Shift' : 'Trend Continuation')
                },
                intermediateTimeframe: iTf,
                lowerTimeframe: lTf,
                marketStructureDetection: detection
            };
        })(),
        candleContext: parsed.candleContext || fallbackSetup.candleContext,
        quantStructure: parsed.quantStructure || fallbackSetup.quantStructure,
        historicMeasurements: parsed.historicMeasurements || parsed.quantStructure?.historicMeasurements || fallbackSetup.historicMeasurements,
        autoSelectDetails: parsed.autoSelectDetails || parsed.quantStructure?.aiAutoSelect || fallbackSetup.autoSelectDetails,
        structuralAnalysis: {
            bias: parsed.structuralAnalysis?.bias || fallbackSetup.structuralAnalysis.bias || 'BULLISH',
            marketStructure: parsed.structuralAnalysis?.marketStructure || fallbackSetup.structuralAnalysis.marketStructure,
            keySupport: parseFloat(Number(parsed.structuralAnalysis?.keySupport || sellSl).toFixed(prec)),
            keyResistance: parseFloat(Number(parsed.structuralAnalysis?.keyResistance || buySl).toFixed(prec)),
            breakOfStructureLevel: parseFloat(Number(parsed.structuralAnalysis?.breakOfStructureLevel || buyEntry).toFixed(prec)),
            changeOfCharacterLevel: parseFloat(Number(parsed.structuralAnalysis?.changeOfCharacterLevel || sellEntry).toFixed(prec)),
            liquidityTarget: parsed.structuralAnalysis?.liquidityTarget || buyTp2.toString(),
            tradeRationale: parsed.structuralAnalysis?.tradeRationale || fallbackSetup.structuralAnalysis.tradeRationale
        }
    };
}

/**
 * Ensures any structural setup (including legacy saved ones) has valid buySetup, sellSetup, and contingencyLimitSetup
 */
export function normalizeStructuralSetup(
    rawSetup: any, 
    fallbackAsset: string = 'VOLATILITY 75', 
    fallbackLivePrice: number = 1000
): StructuralSetup {
    if (!rawSetup || typeof rawSetup !== 'object') {
        return generateStructuralFallbackSetup(fallbackAsset, fallbackLivePrice, 'BUY', 'Supply & Demand');
    }

    const asset = rawSetup.asset || rawSetup.displaySymbol || fallbackAsset || 'VOLATILITY 75';
    const livePrice = Number(rawSetup.livePriceAtCreation) || Number(rawSetup.limitEntryPrice) || fallbackLivePrice || 1000;
    const activeTf = (rawSetup.timeframeSelected || '5M').toUpperCase().trim();
    const metrics = getPipMetrics(asset, livePrice, activeTf);
    const { prec, minDist, maxDist, targetDist, slDist, zonePadding } = metrics;
    const maxAllowedGap = Math.max(maxDist * 1.15, slDist * 0.85);

    const fallback = generateStructuralFallbackSetup(asset, livePrice, undefined, rawSetup.conceptApplied, activeTf, rawSetup.quantStructure);

    // 1. Buy Setup (Strictly ABOVE live price)
    const bRaw = rawSetup.buySetup || (rawSetup.scenario1?.orderType?.includes('BUY') ? rawSetup.scenario1 : null) || fallback.buySetup;
    let bEntry = typeof bRaw.limitEntryPrice === 'number' ? bRaw.limitEntryPrice : fallback.buySetup.limitEntryPrice;
    let bSl = typeof bRaw.stopLoss === 'number' ? bRaw.stopLoss : (bEntry - slDist);

    const bDiff = bEntry - livePrice;
    if (bEntry <= livePrice || bDiff < (minDist * 0.35) || bDiff > maxAllowedGap) {
        bEntry = fallback.buySetup.limitEntryPrice > livePrice ? fallback.buySetup.limitEntryPrice : (livePrice + targetDist);
    }
    const bSlDiff = bEntry - bSl;
    if (bSl >= bEntry || bSlDiff < (slDist * 0.7) || bSlDiff > (slDist * 1.3)) {
        bSl = bEntry - slDist;
    }
    const bSlDist = Math.abs(bEntry - bSl);
    let bTp1 = bEntry + bSlDist * 1.2;
    let bTp2 = bEntry + bSlDist * 2.0;
    let bTp3 = bEntry + bSlDist * 3.0;
    const bZoneMin = (bEntry - zonePadding).toFixed(prec);
    const bZoneMax = (bEntry + zonePadding).toFixed(prec);

    const buySetup: SetupScenarioPlan = {
        id: bRaw.id || `buy_${Date.now()}`,
        name: bRaw.name || 'Buy-Side Setup (Break Above Trigger)',
        role: 'BUY_SIDE',
        orderType: 'BUY',
        zoneRange: `${bZoneMin} - ${bZoneMax}`,
        limitEntryPrice: parseFloat(bEntry.toFixed(prec)),
        stopLoss: parseFloat(bSl.toFixed(prec)),
        takeProfit1: parseFloat(bTp1.toFixed(prec)),
        takeProfit2: parseFloat(bTp2.toFixed(prec)),
        takeProfit3: parseFloat(bTp3.toFixed(prec)),
        riskRewardRatio: 2.0,
        distancePoints: Math.abs(livePrice - bEntry),
        distancePercent: livePrice > 0 ? (Math.abs(livePrice - bEntry) / livePrice) * 100 : 0,
        limitActivationCondition: `At current price (${livePrice.toFixed(prec)}), if price breaks and confirms above ${bEntry.toFixed(prec)} (Zone: ${bZoneMin} - ${bZoneMax}), WE BUY with Stop Loss at ${bSl.toFixed(prec)} and TP1 at ${bTp1.toFixed(prec)}, TP2 at ${bTp2.toFixed(prec)}.`,
        invalidationCondition: bRaw.invalidationCondition || `Cancel buy setup if price closes back below ${bSl.toFixed(prec)}.`,
        scenarioDescription: bRaw.scenarioDescription || 'Buy on confirmed breakout above resistance.'
    };

    // 2. Sell Setup (Strictly BELOW live price)
    const sRaw = rawSetup.sellSetup || (rawSetup.scenario1?.orderType?.includes('SELL') ? rawSetup.scenario1 : null) || fallback.sellSetup;
    let sEntry = typeof sRaw.limitEntryPrice === 'number' ? sRaw.limitEntryPrice : (livePrice - targetDist);
    let sSl = typeof sRaw.stopLoss === 'number' ? sRaw.stopLoss : (sEntry + slDist);

    const sDiff = livePrice - sEntry;
    if (sEntry >= livePrice || sEntry === bEntry || sDiff < (minDist * 0.35) || sDiff > maxAllowedGap) {
        sEntry = (fallback.sellSetup.limitEntryPrice < livePrice && fallback.sellSetup.limitEntryPrice !== bEntry)
            ? fallback.sellSetup.limitEntryPrice
            : (livePrice - targetDist);
    }
    const sSlDiff = sSl - sEntry;
    if (sSl <= sEntry || sSlDiff < (slDist * 0.7) || sSlDiff > (slDist * 1.3)) {
        sSl = sEntry + slDist;
    }
    const sSlDist = Math.abs(sEntry - sSl);
    let sTp1 = sEntry - sSlDist * 1.2;
    let sTp2 = sEntry - sSlDist * 2.0;
    let sTp3 = sEntry - sSlDist * 3.0;
    const sZoneMin = (sEntry - zonePadding).toFixed(prec);
    const sZoneMax = (sEntry + zonePadding).toFixed(prec);

    const sellSetup: SetupScenarioPlan = {
        id: sRaw.id || `sell_${Date.now()}`,
        name: sRaw.name || 'Sell-Side Setup (Break Below Trigger)',
        role: 'SELL_SIDE',
        orderType: 'SELL',
        zoneRange: `${sZoneMin} - ${sZoneMax}`,
        limitEntryPrice: parseFloat(sEntry.toFixed(prec)),
        stopLoss: parseFloat(sSl.toFixed(prec)),
        takeProfit1: parseFloat(sTp1.toFixed(prec)),
        takeProfit2: parseFloat(sTp2.toFixed(prec)),
        takeProfit3: parseFloat(sTp3.toFixed(prec)),
        riskRewardRatio: 2.0,
        distancePoints: Math.abs(livePrice - sEntry),
        distancePercent: livePrice > 0 ? (Math.abs(livePrice - sEntry) / livePrice) * 100 : 0,
        limitActivationCondition: `At current price (${livePrice.toFixed(prec)}), if price breaks and confirms below ${sEntry.toFixed(prec)} (Zone: ${sZoneMin} - ${sZoneMax}), WE SELL with Stop Loss at ${sSl.toFixed(prec)} and TP1 at ${sTp1.toFixed(prec)}, TP2 at ${sTp2.toFixed(prec)}.`,
        invalidationCondition: sRaw.invalidationCondition || `Cancel sell setup if price closes back above ${sSl.toFixed(prec)}.`,
        scenarioDescription: sRaw.scenarioDescription || 'Sell on confirmed breakdown below support.'
    };

    // 3. Plan B Contingency Limit Setup
    const lRaw = rawSetup.contingencyLimitSetup || rawSetup.scenario2 || fallback.contingencyLimitSetup;
    const lOrderType = lRaw.orderType || 'BUY LIMIT';
    const isLBuy = String(lOrderType).includes('BUY');
    const lOffset = Math.min(targetDist * 1.35, maxDist * 1.15);
    let lEntry = typeof lRaw.limitEntryPrice === 'number' ? lRaw.limitEntryPrice : (isLBuy ? livePrice - lOffset : livePrice + lOffset);
    const lGap = Math.abs(livePrice - lEntry);
    if ((isLBuy && lEntry >= livePrice) || (!isLBuy && lEntry <= livePrice) || lGap < minDist * 0.5 || lGap > maxDist * 1.25) {
        lEntry = isLBuy ? (livePrice - lOffset) : (livePrice + lOffset);
    }
    let lSl = typeof lRaw.stopLoss === 'number' ? lRaw.stopLoss : (isLBuy ? lEntry - slDist : lEntry + slDist);
    const lSlGap = isLBuy ? (lEntry - lSl) : (lSl - lEntry);
    if ((isLBuy && lSl >= lEntry) || (!isLBuy && lSl <= lEntry) || lSlGap < slDist * 0.7 || lSlGap > slDist * 1.3) {
        lSl = isLBuy ? lEntry - slDist : lEntry + slDist;
    }
    const lSlDist = Math.abs(lEntry - lSl);
    let lTp1 = isLBuy ? lEntry + lSlDist * 1.2 : lEntry - lSlDist * 1.2;
    let lTp2 = isLBuy ? lEntry + lSlDist * 2.0 : lEntry - lSlDist * 2.0;
    let lTp3 = isLBuy ? lEntry + lSlDist * 3.0 : lEntry - lSlDist * 3.0;

    const contingencyLimitSetup: SetupScenarioPlan = {
        id: lRaw.id || `limit_${Date.now()}`,
        name: lRaw.name || 'Plan B: Structural Limit Order Contingency',
        role: 'CONTINGENCY_LIMIT',
        orderType: lOrderType,
        zoneRange: `${(lEntry - zonePadding).toFixed(prec)} - ${(lEntry + zonePadding).toFixed(prec)}`,
        limitEntryPrice: parseFloat(lEntry.toFixed(prec)),
        stopLoss: parseFloat(lSl.toFixed(prec)),
        takeProfit1: parseFloat(lTp1.toFixed(prec)),
        takeProfit2: parseFloat(lTp2.toFixed(prec)),
        takeProfit3: parseFloat(lTp3.toFixed(prec)),
        riskRewardRatio: 2.0,
        distancePoints: Math.abs(livePrice - lEntry),
        distancePercent: livePrice > 0 ? (Math.abs(livePrice - lEntry) / livePrice) * 100 : 0,
        limitActivationCondition: `Deploy Plan B ${lOrderType} at ${lEntry.toFixed(prec)} if price sweeps nearby liquidity before reversing.`,
        invalidationCondition: lRaw.invalidationCondition || 'Cancel limit order if market price breaks invalidation level before filling.',
        scenarioDescription: lRaw.scenarioDescription || 'Contingency pending limit order near current price structure.',
        triggerCondition: lRaw.triggerCondition || `Deploy Plan B if price pulls back to ${lEntry.toFixed(prec)} instead of triggering breakout.`
    };

    const primaryScenario = buySetup;

    const tf = rawSetup.timeframeBreakdown || {};
    const higherTf = tf.higherTimeframe || {};
    const intermediateTf = tf.intermediateTimeframe || {};
    const lowerTf = tf.lowerTimeframe || {};
    const sa = rawSetup.structuralAnalysis || {};

    return {
        ...rawSetup,
        id: rawSetup.id || `setup_${Date.now()}`,
        timestamp: rawSetup.timestamp || Date.now(),
        asset,
        displaySymbol: asset,
        derivSymbol: asset.replace(/\s+/g, '').replace('/', ''),
        livePriceAtCreation: livePrice,
        conceptApplied: rawSetup.conceptApplied || 'Supply & Demand / SMC Market Structure',
        imageAnalysisSummary: rawSetup.imageAnalysisSummary,
        buySetup,
        sellSetup,
        contingencyLimitSetup,
        scenario1: primaryScenario,
        scenario2: contingencyLimitSetup,
        orderType: primaryScenario.orderType,
        limitEntryPrice: primaryScenario.limitEntryPrice,
        stopLoss: primaryScenario.stopLoss,
        takeProfit1: primaryScenario.takeProfit1,
        takeProfit2: primaryScenario.takeProfit2,
        takeProfit3: primaryScenario.takeProfit3,
        riskRewardRatio: primaryScenario.riskRewardRatio,
        distancePoints: primaryScenario.distancePoints,
        distancePercent: primaryScenario.distancePercent,
        limitActivationCondition: primaryScenario.limitActivationCondition,
        invalidationCondition: primaryScenario.invalidationCondition,
        orderValidity: rawSetup.orderValidity || "Good 'Til Cancelled (24h)",
        timeframeBreakdown: (() => {
            const detection = detectMarketStructureAlignment(
                higherTf,
                intermediateTf,
                sa,
                buySetup,
                sellSetup,
                livePrice,
                prec,
                asset,
                tf.marketStructureDetection
            );

            return {
                higherTimeframe: {
                    timeframe: higherTf.timeframe || 'Daily / 4H',
                    trend: higherTf.trend || (detection.macroTrend ? `${detection.macroTrend} Structure` : 'Bullish Structure'),
                    formingStructure: higherTf.formingStructure || detection.formingStructure,
                    structureStatus: higherTf.structureStatus || (detection.isConflictOrCounterTrend ? 'Counter-Trend Shift' : 'Trend Continuation'),
                    keyLevels: higherTf.keyLevels || 'Major HTF liquidity pools',
                    summary: higherTf.summary || 'Macro trend alignment.'
                },
                intermediateTimeframe: {
                    timeframe: intermediateTf.timeframe || '1H / 30M',
                    structure: intermediateTf.structure || 'Bullish Order Flow',
                    trend: intermediateTf.trend || 'Bullish',
                    summary: intermediateTf.summary || 'Clean intermediate structure.'
                },
                lowerTimeframe: {
                    timeframe: lowerTf.timeframe || '15M / 5M',
                    entryTrigger: lowerTf.entryTrigger || `Break above ${buySetup.limitEntryPrice.toFixed(prec)} (Buy) or below ${sellSetup.limitEntryPrice.toFixed(prec)} (Sell)`,
                    summary: lowerTf.summary || 'Trigger occurs on zone breakout or deep limit retest.'
                },
                marketStructureDetection: detection
            };
        })(),
        structuralAnalysis: {
            bias: sa.bias || 'BULLISH',
            marketStructure: sa.marketStructure || 'Market Structure in equilibrium',
            keySupport: typeof sa.keySupport === 'number' ? sa.keySupport : sellSetup.stopLoss,
            keyResistance: typeof sa.keyResistance === 'number' ? sa.keyResistance : buySetup.stopLoss,
            breakOfStructureLevel: typeof sa.breakOfStructureLevel === 'number' ? sa.breakOfStructureLevel : buySetup.limitEntryPrice,
            changeOfCharacterLevel: typeof sa.changeOfCharacterLevel === 'number' ? sa.changeOfCharacterLevel : sellSetup.limitEntryPrice,
            liquidityTarget: sa.liquidityTarget || 'External Range Liquidity Pool',
            tradeRationale: sa.tradeRationale || 'Complete Buy & Sell setups calibrated with Plan B limit contingency.'
        }
    };
}

/**
 * Builds clean highlighted description of the dual-scenario trade setup without markdown bloat (####, ***, >)
 */
export function buildSetupSummaryMarkdown(setup: StructuralSetup): string {
    const buy = setup.buySetup;
    const sell = setup.sellSetup;
    const limit = setup.contingencyLimitSetup;
    const prec = getPrecisionForSymbol(setup.asset, setup.livePriceAtCreation);

    const liveP = setup.livePriceAtCreation.toFixed(prec);
    const bEntry = buy.limitEntryPrice.toFixed(prec);
    const bSl = buy.stopLoss.toFixed(prec);
    const bTp1 = buy.takeProfit1.toFixed(prec);
    const bTp2 = buy.takeProfit2.toFixed(prec);
    const bTp3 = buy.takeProfit3.toFixed(prec);
    const bZone = buy.zoneRange || `${(buy.limitEntryPrice * 0.999).toFixed(prec)} - ${(buy.limitEntryPrice * 1.001).toFixed(prec)}`;

    const sEntry = sell.limitEntryPrice.toFixed(prec);
    const sSl = sell.stopLoss.toFixed(prec);
    const sTp1 = sell.takeProfit1.toFixed(prec);
    const sTp2 = sell.takeProfit2.toFixed(prec);
    const sTp3 = sell.takeProfit3.toFixed(prec);
    const sZone = sell.zoneRange || `${(sell.limitEntryPrice * 0.999).toFixed(prec)} - ${(sell.limitEntryPrice * 1.001).toFixed(prec)}`;

    const lEntry = limit.limitEntryPrice.toFixed(prec);
    const lSl = limit.stopLoss.toFixed(prec);
    const lTp1 = limit.takeProfit1.toFixed(prec);
    const lTp2 = limit.takeProfit2.toFixed(prec);
    const lTp3 = limit.takeProfit3.toFixed(prec);
    const lZone = limit.zoneRange || `${(limit.limitEntryPrice * 0.998).toFixed(prec)} - ${(limit.limitEntryPrice * 1.002).toFixed(prec)}`;

    const activeTf = (setup.timeframeSelected || '5M').toUpperCase();

    return `Dual Structural Setup: ${setup.asset} (Live: ${liveP}) · ${activeTf}
${setup.conceptApplied ? `Strategy: ${setup.conceptApplied}` : ''}
${setup.imageAnalysisSummary ? `Chart Vision: ${setup.imageAnalysisSummary}` : ''}

🟢 Buy-Side Setup (Break Above Trigger)
Execution Rule: If price breaks above [ZONE:${bZone}], WE BUY at [ENTRY:${bEntry}], Stop Loss [SL:${bSl}], TP1 [TP1:${bTp1}], TP2 [TP2:${bTp2}].
Take Profits: TP1: [TP1:${bTp1}] (1:1.2 RR) | TP2: [TP2:${bTp2}] (1:${buy.riskRewardRatio || 2.0} RR) | TP3: [TP:${bTp3}]
Invalidation: ${buy.invalidationCondition}

🔴 Sell-Side Setup (Break Below Trigger)
Execution Rule: If price breaks below [ZONE:${sZone}], WE SELL at [ENTRY:${sEntry}], Stop Loss [SL:${sSl}], TP1 [TP1:${sTp1}], TP2 [TP2:${sTp2}].
Take Profits: TP1: [TP1:${sTp1}] (1:1.2 RR) | TP2: [TP2:${sTp2}] (1:${sell.riskRewardRatio || 2.0} RR) | TP3: [TP:${sTp3}]
Invalidation: ${sell.invalidationCondition}

🟡 Plan B: Contingency Limit Order Setup
Pending Order: ${limit.orderType} at [ENTRY:${lEntry}] (Zone: [ZONE:${lZone}]) · SL [SL:${lSl}] · TP1 [TP1:${lTp1}] · TP2 [TP2:${lTp2}]

📊 Timeframe Alignment
HTF (${setup.timeframeBreakdown.higherTimeframe.timeframe}): ${setup.timeframeBreakdown.higherTimeframe.trend} — ${setup.timeframeBreakdown.higherTimeframe.summary}
ITF (${setup.timeframeBreakdown.intermediateTimeframe.timeframe}): ${setup.timeframeBreakdown.intermediateTimeframe.structure}
LTF (${setup.timeframeBreakdown.lowerTimeframe.timeframe}): ${setup.timeframeBreakdown.lowerTimeframe.entryTrigger}${setup.timeframeBreakdown.marketStructureDetection ? `
🔍 Structure (${setup.timeframeBreakdown.marketStructureDetection.detectedTimeframe}): [STRUCTURE:${setup.timeframeBreakdown.marketStructureDetection.badgeLabel}] — ${setup.timeframeBreakdown.marketStructureDetection.summary}` : ''}`;
}
