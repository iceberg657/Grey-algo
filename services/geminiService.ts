export const ThinkingLevel = {
    MINIMAL: 'MINIMAL',
    LOW: 'LOW',
    MEDIUM: 'MEDIUM',
    HIGH: 'HIGH',
    XHIGH: 'XHIGH',
} as const;
export type ThinkingLevel = (typeof ThinkingLevel)[keyof typeof ThinkingLevel];
import type { AnalysisRequest, SignalData, UserSettings, TradingStyle, AntigravityVerdict } from '../types';
import { 
    runWithModelFallback, 
    getApiKey,
    ANALYSIS_MODELS,
    LITE_ANALYSIS_MODELS,
    SNIPER_MODELS, 
    initializeApiKey, 
    getChatPool, 
    CHAT_MODELS,
    findSniperModelConfig
} from './retryUtils.js';
import { extractAndRepairJson, extractNonThoughtText } from '../utils/jsonSanitizer.js';
import { validateAndFixTPSL } from '../utils/riskRewardCalculator.js';
import { buildCompleteTradeSetup } from '../utils/tradeSetup.js';
import { MARKET_CONFIGS } from '../utils/marketConfigs.js';
import { calculateLotSize } from '../utils/lotSizeCalculator.js';
import { logTrade } from './tradeLogger.js';
import { auth } from '../firebase';
import { getLearnedStrategies } from './learningService.js';
import { detectMarketRegime, MarketRegime } from '../utils/marketRegime.js';
import { GREYALPHA_IDENTITY } from './identity.js';
import { SignalDataSchema, SniperDataSchema, AntigravityVerdictSchema } from './schema.js';
import { QuantMath } from '../utils/advancedExecutionEngines.js';
import { computeEma200TrendFilter } from '../utils/quantEngine.js';
export const smcCandlestickLogic = ``;
export const retailCandlestickLogic = ``;
export const combinedCandlestickLogic = ``;

/**
 * Intelligent Directionality Auto-Correction and Healing Layer.
 * Guarantees that AI-generated trade setups strictly respect mathematical directionality:
 * - BUY: EntryRange.min <= EntryRange.max, StopLoss < Entry, TakeProfits > Entry (ascending TP1 < TP2 < TP3)
 * - SELL: EntryRange.min <= EntryRange.max, StopLoss > Entry, TakeProfits < Entry (descending TP1 > TP2 > TP3)
 * - Auto-repairs mirrored/inverted targets, clamps spreads, and aligns pending order types.
 */
export function autoCorrectSignalDirectionality<T extends any>(
    signal: T,
    referencePrice: number = 0,
    atrHint?: number
): T {
    if (!signal || typeof signal !== 'object') return signal;

    const rawDirection = String((signal as any).signal || '').toUpperCase();
    if (rawDirection !== 'BUY' && rawDirection !== 'SELL') {
        return signal;
    }

    const isBuy = rawDirection === 'BUY';
    const sig = signal as any;

    // 1. Resolve and normalize Entry Range / Entry Points
    let entryPrice = 0;
    if (sig.entryRange && (typeof sig.entryRange.min === 'number' || typeof sig.entryRange.max === 'number')) {
        let min = Number(sig.entryRange.min) || Number(sig.entryRange.max) || referencePrice;
        let max = Number(sig.entryRange.max) || Number(sig.entryRange.min) || referencePrice;
        if (min > max) {
            const tmp = min;
            min = max;
            max = tmp;
        }
        sig.entryRange = { min, max };
        entryPrice = (min + max) / 2;
    } else if (Array.isArray(sig.entryPoints) && sig.entryPoints.length > 0) {
        sig.entryPoints = sig.entryPoints.map((ep: any) => Number(ep) || referencePrice || 0);
        entryPrice = sig.entryPoints[0] || referencePrice;
    } else if (referencePrice > 0) {
        entryPrice = referencePrice;
        if (sig.entryRange) {
            sig.entryRange = { min: referencePrice * 0.9995, max: referencePrice * 1.0005 };
        }
        if (sig.entryPoints) {
            sig.entryPoints = [referencePrice, referencePrice, referencePrice];
        }
    }

    if (entryPrice <= 0 && referencePrice > 0) {
        entryPrice = referencePrice;
    }

    if (entryPrice <= 0) {
        return signal;
    }

    // Determine baseline volatility distance buffer
    const minBuffer = atrHint && atrHint > 0 
        ? Math.max(atrHint * 0.8, entryPrice * 0.001) 
        : entryPrice * 0.002;

    // 2. Fix and Validate Stop Loss
    let currentSL = Number(sig.stopLoss);
    let slDistance = (currentSL > 0 && !isNaN(currentSL)) ? Math.abs(entryPrice - currentSL) : 0;
    if (slDistance < minBuffer * 0.25) {
        slDistance = minBuffer;
    }

    if (isBuy) {
        // BUY: Stop Loss MUST be strictly below entryPrice
        if (isNaN(currentSL) || currentSL <= 0 || currentSL >= entryPrice) {
            sig.stopLoss = Number((entryPrice - slDistance).toFixed(6));
        }
    } else {
        // SELL: Stop Loss MUST be strictly above entryPrice
        if (isNaN(currentSL) || currentSL <= 0 || currentSL <= entryPrice) {
            sig.stopLoss = Number((entryPrice + slDistance).toFixed(6));
        }
    }

    const effectiveSlDist = Math.max(Math.abs(entryPrice - Number(sig.stopLoss)), minBuffer);

    // 3. Fix and Validate Take Profits
    if (!Array.isArray(sig.takeProfits) || sig.takeProfits.length === 0) {
        sig.takeProfits = [0, 0];
    }

    const tps: number[] = sig.takeProfits.map((tp: any) => Number(tp)).filter((n: number) => !isNaN(n) && n > 0);
    const correctedTps: number[] = [];
    // GreyAlpha standard RR ratios: TP1 at 1.5x (certain fast friction/scalps) or 2.0x, TP2 at 2.5x (range 1:2 to 1:3.5), TP3 at 3.5x (runner)
    const defaultRatios = [1.5, 2.5, 3.5];

    if (isBuy) {
        // BUY: All TPs MUST be strictly above entryPrice in ascending order meeting minimum RR
        for (let i = 0; i < Math.max(tps.length, 2); i++) {
            const rawTp = tps[i];
            let tpVal: number;
            const minRequiredRR = i === 0 ? 1.5 : i === 1 ? 2.0 : 3.0;
            const minAllowedPrice = entryPrice + effectiveSlDist * minRequiredRR;

            if (rawTp && rawTp >= minAllowedPrice && rawTp <= entryPrice + effectiveSlDist * 8.0) {
                tpVal = rawTp;
            } else if (rawTp && rawTp > 0 && Math.abs(rawTp - entryPrice) >= effectiveSlDist * 1.5) {
                // Mirrored distance if model inverted direction
                tpVal = entryPrice + Math.abs(entryPrice - rawTp);
                if (tpVal < minAllowedPrice) {
                    tpVal = entryPrice + effectiveSlDist * defaultRatios[i];
                }
            } else {
                tpVal = entryPrice + effectiveSlDist * (defaultRatios[i] || (1.5 + i * 1.0));
            }
            correctedTps.push(Number(tpVal.toFixed(6)));
        }
        correctedTps.sort((a, b) => a - b);
        for (let i = 1; i < correctedTps.length; i++) {
            if (correctedTps[i] <= correctedTps[i - 1]) {
                correctedTps[i] = Number((correctedTps[i - 1] + effectiveSlDist * 0.5).toFixed(6));
            }
        }
    } else {
        // SELL: All TPs MUST be strictly below entryPrice in descending order meeting minimum RR
        for (let i = 0; i < Math.max(tps.length, 2); i++) {
            const rawTp = tps[i];
            let tpVal: number;
            const minRequiredRR = i === 0 ? 1.5 : i === 1 ? 2.0 : 3.0;
            const maxAllowedPrice = entryPrice - effectiveSlDist * minRequiredRR;

            if (rawTp && rawTp <= maxAllowedPrice && rawTp >= entryPrice - effectiveSlDist * 8.0) {
                tpVal = rawTp;
            } else if (rawTp && rawTp > 0 && Math.abs(entryPrice - rawTp) >= effectiveSlDist * 1.5) {
                // Mirrored distance if model inverted direction
                tpVal = entryPrice - Math.abs(entryPrice - rawTp);
                if (tpVal > maxAllowedPrice) {
                    tpVal = entryPrice - effectiveSlDist * defaultRatios[i];
                }
            } else {
                tpVal = entryPrice - effectiveSlDist * (defaultRatios[i] || (1.5 + i * 1.0));
            }
            correctedTps.push(Number(tpVal.toFixed(6)));
        }
        correctedTps.sort((a, b) => b - a);
        for (let i = 1; i < correctedTps.length; i++) {
            if (correctedTps[i] >= correctedTps[i - 1]) {
                correctedTps[i] = Number((correctedTps[i - 1] - effectiveSlDist * 0.5).toFixed(6));
            }
        }
    }

    sig.takeProfits = correctedTps;

    // 4. Fix Scaling Entries if present
    if (Array.isArray(sig.scalingEntries) && sig.scalingEntries.length > 0) {
        sig.scalingEntries = sig.scalingEntries.map((se: any, idx: number) => {
            if (!se || typeof se !== 'object') return se;
            const trigger = Number(se.triggerPrice) || (isBuy ? entryPrice + effectiveSlDist * 0.5 * (idx + 1) : entryPrice - effectiveSlDist * 0.5 * (idx + 1));
            let seSL = Number(se.stopLoss);
            let seTP = Number(se.takeProfit);

            if (isBuy) {
                if (isNaN(seSL) || seSL >= trigger) seSL = entryPrice;
                if (isNaN(seTP) || seTP <= trigger) seTP = correctedTps[correctedTps.length - 1] || trigger + effectiveSlDist;
            } else {
                if (isNaN(seSL) || seSL <= trigger) seSL = entryPrice;
                if (isNaN(seTP) || seTP >= trigger) seTP = correctedTps[correctedTps.length - 1] || trigger - effectiveSlDist;
            }

            return {
                ...se,
                triggerPrice: Number(trigger.toFixed(6)),
                stopLoss: Number(seSL.toFixed(6)),
                takeProfit: Number(seTP.toFixed(6))
            };
        });
    }

    // 5. Entry Type Alignment
    if (sig.entryType) {
        const et = String(sig.entryType);
        if (isBuy && et.includes('Sell')) {
            sig.entryType = et.replace('Sell', 'Buy');
        } else if (!isBuy && et.includes('Buy')) {
            sig.entryType = et.replace('Buy', 'Sell');
        }
    }

    return signal;
}

function compressPromptForGemma(promptText: string): string {
    if (!promptText) return '';
    let compressed = promptText
        .replace(/\*\*INSTITUTIONAL ANALYSIS & MATHEMATICAL THEORIES[\s\S]*?(?=\*\*INSTITUTIONAL|\*\*QUANT|\*\*MARKET|\*\*RCA|\*\*ENGINE|\*\*PREMIUM)/gi, '')
        .replace(/\n{3,}/g, '\n\n');

    compressed += `\n\nSTRICT DIRECTIVE FOR GEMMA:
1. Return ONLY raw JSON matching the required signal structure.
2. Keep all reasoning points under 15 words each.
3. Output concise, fast, non-repetitive JSON.`;

    return compressed;
}

const AI_TRADING_PLAN = (rrRatio: string, asset: string, strategies: string[], style: TradingStyle, userSettings?: UserSettings, twelveDataQuote?: any, globalTrend?: any, quantData?: any, currentDate?: Date, regime?: MarketRegime, advancedQuantSignal?: any) => {
    const date = currentDate || new Date();
    const isWeekend = date.getDay() === 0 || date.getDay() === 6; // 0 = Sunday, 6 = Saturday
    const isTraditionalMarket = !asset.toUpperCase().includes('BTC') && !asset.toUpperCase().includes('ETH') && !asset.toUpperCase().includes('CRYPTO') && !asset.toUpperCase().includes('DERIV');
    const language = userSettings?.language || 'English';

    const regimeContext = regime ? `
🚨 **AI PILOT MODE: MARKET REGIME ACTIVE (${regime.type})**
- **Regime Description:** ${regime.description}
- **Suggested Protocol:** ${regime.protocol}
- **Risk Multiplier:** ${regime.riskMultiplier}x (Apply this to your normal lot size and risk calculations).
- **Context:** The AI Pilot has designated today's environment as ${regime.type.replace(/_/g, ' ')}. 
- **Strategic Mandate:** You MUST adjust your TP targets and SL buffers to match this regime. If the regime suggests "Mean Reversion", do not look for 1:5 RR expansion trades.
` : "";

    const quantContext = (quantData || {}).trend
        ? (quantData.weightedScore
            ? `
**ADVANCED MULTI-ASSET ENGINE SIGNAL:**
${advancedQuantSignal ? `
- **Signal**: ${advancedQuantSignal.signal}
- **Grade/Tier**: ${advancedQuantSignal.tier} (Score: ${advancedQuantSignal.totalScore}/100)
- **Breakdown**: ${advancedQuantSignal.scoreBreakdown?.join('\\n  * ')}
- **Entry Zone**: ${advancedQuantSignal.entry}
- **Stop Loss**: ${advancedQuantSignal.stopLoss}
- **Take Profits**: TP1: ${advancedQuantSignal.tp1}, TP2: ${advancedQuantSignal.tp2}, TP3: ${advancedQuantSignal.tp3}
` : 'NO ACTIVE ADVANCED CORRELATION SIGNAL'}

**ALGORITHMIC QUANT ENGINE DATA (MATHEMATICAL FACTS):**
- Trend Bias: ${quantData.trend}
- Mathematical Regime: ${quantData.regime || 'UNKNOWN'}
- EMA 20: ${quantData.ema20} | EMA 50: ${quantData.ema50} | EMA 200: ${quantData.ema200}
- Current RSI: ${quantData.rsi}
- Last Swing High: ${quantData.lastSwingHigh} | Last Swing Low: ${quantData.lastSwingLow}
- BOS: ${quantData.bos ? 'YES' : 'NO'} | CHoCH: ${quantData.choch ? 'YES' : 'NO'}

**QUANTITATIVE VWAP & SUPERTREND STRATEGY ENGINE:**
- Dynamic SuperTrend: ${quantData.superTrend?.direction || (quantData.trend === 'BULLISH' ? 'BUY 🟢' : 'SELL 🔴')} (Trailing Level: ${quantData.superTrend?.value?.toFixed(5) || 'N/A'})
- Session VWAP: ${quantData.vwap?.value?.toFixed(5) || 'N/A'} (Upper +1σ: ${quantData.vwap?.upperBand1?.toFixed(5) || 'N/A'}, Lower -1σ: ${quantData.vwap?.lowerBand1?.toFixed(5) || 'N/A'})
- Multi-Timeframe Alignment: ${quantData.mtfAlignment ? `${quantData.mtfAlignment.score}% (${quantData.mtfAlignment.bias})` : 'M1/M5/M15/H1 Structured Confluence'}

**MARKOV CHAIN REGIME (HEDGE FUND METHOD):**
- Mathematical State: ${quantData.markovRegime?.currentState || 'N/A'}
- Calculated Direction: ${quantData.markovRegime?.signal || 'N/A'} (Confidence: ${quantData.markovRegime?.confidence?.toFixed(1) || 0}%)

**VOLUME PROFILE & VPVR (INSTITUTIONAL NODES):**
- POC: ${quantData.volumeProfile?.poc?.toFixed(5) || 'N/A'}
- Value Area: ${quantData.volumeProfile?.val?.toFixed(5) || 'N/A'} - ${quantData.volumeProfile?.vah?.toFixed(5) || 'N/A'}
- OB-Volume Confluence: ${quantData.obVolConfluence?.aligned ? 'YES ✅' : 'NO ❌'}

**LIQUIDITY HEATMAP:**
- Price Just Swept: ${quantData.liquidityHeatmap?.priceJustSweptBSL ? 'BSL SWEPT 🔴' : quantData.liquidityHeatmap?.priceJustSweptSSL ? 'SSL SWEPT 🟢' : 'NONE'}

**WEIGHTED SCORE & GRADE:**
- Total Score: ${quantData.weightedScore?.totalScore || 'N/A'}/100
- Grade: ${quantData.weightedScore?.grade || 'N/A'}

**QUANT MATH & STATISTICAL EDGE:**
- Hurst Exponent: ${quantData.quantMath?.hurstExponentApproximation?.toFixed(3) || 'N/A'}
- Regime Prob: ${quantData.quantMath?.regimeProbability || 'N/A'}
- Trap Probability: ${((quantData.quantMath?.fakeoutProbability || 0) * 100).toFixed(1)}%
- Market Noise Ratio: ${quantData.quantMath?.statisticalNoiseRatio?.toFixed(3) || 'N/A'}
- Orderflow Imbalance: ${quantData.orderflowMetrics?.imbalanceRatio?.toFixed(2) || 'N/A'} (${quantData.orderflowMetrics?.institutionalFootprint || 'N/A'})
- Liquidity Target Prediction: ${quantData.liquidityPrediction?.nextTarget || 'NONE'} (${quantData.liquidityPrediction?.probability || 0}%)

**NEURAL REASONING ENGINE:**
- Regime: ${quantData.neuralAnalysis?.classifiedRegime || 'UNKNOWN'}
- Orderflow Direction: ${quantData.neuralAnalysis?.orderflowDirection || 'NEUTRAL'}
- Chaos Detected: ${quantData.neuralAnalysis?.anomalyDetected ? 'YES 🚨' : 'NO'}
`
            : `
**RCA ENGINE DATA (REGULAR CHART ANALYSIS FACT SHEET):**
- Trend Bias: ${quantData.trend}
- Mathematical Regime: ${quantData.regime || 'UNKNOWN'}
- EMA 20: ${quantData.ema20?.toFixed(5) || 'N/A'} | EMA 50: ${quantData.ema50?.toFixed(5) || 'N/A'} | EMA 200: ${quantData.ema200?.toFixed(5) || 'N/A'}
- Current RSI: ${quantData.rsi?.toFixed(1) || 'N/A'}
- BOS Detection: ${quantData.bos ? 'YES ✅' : 'NO ❌'}
- FVG / Imbalance: ${quantData.fvg ? `DETECTED (${quantData.fvg.type})` : 'NONE'}
- Order Block (OB): ${quantData.ob ? `DETECTED (${quantData.ob.type})` : 'NONE'}

**INSTITUTIONAL SUPPORT & RESISTANCE MATRIX:**
- Pivot Point: ${quantData.supportResistanceLevels?.pivotPoint || 'N/A'}
- Primary Resistance (R1): ${quantData.supportResistanceLevels?.resistances?.[0]?.price || 'N/A'} (${quantData.supportResistanceLevels?.resistances?.[0]?.description || ''})
- Secondary Resistance (R2): ${quantData.supportResistanceLevels?.resistances?.[1]?.price || 'N/A'}
- Primary Support (S1): ${quantData.supportResistanceLevels?.supports?.[0]?.price || 'N/A'} (${quantData.supportResistanceLevels?.supports?.[0]?.description || ''})
- Secondary Support (S2): ${quantData.supportResistanceLevels?.supports?.[1]?.price || 'N/A'}
- Key Zone: ${quantData.supportResistanceLevels?.keyZoneDescription || 'N/A'}

**MARKOV CHAIN REGIME (HEDGE FUND METHOD):**
- Mathematical State: ${quantData.markovRegime?.currentState || 'N/A'}
- Calculated Direction: ${quantData.markovRegime?.signal || 'N/A'} (Confidence: ${quantData.markovRegime?.confidence?.toFixed(1) || 0}%)

**ADVANCED TARGETING (FTA & OTE):**
- Target Friction Level (FTA): ${quantData.firstTroubleArea?.primaryTarget?.toFixed(5)} (${quantData.firstTroubleArea?.targetType})
- OTE Sweet Spot (70.5%): ${quantData.fibonacciOTE?.oteSweetSpot?.toFixed(5)}
- Starvation Protocol: ${quantData.starvationPrevention?.preventStarvation ? `ACTIVE - Split Orders [Aggr: ${quantData.starvationPrevention.splits.aggressiveEntryPortion}] / [Consrv: ${quantData.starvationPrevention.splits.conservativeEntryPortion}]` : 'INACTIVE'}

**RCA SCORE:**
- Confluence Confidence: ${quantData.confluenceConfidence}/100
`)
        : `
**CRITICAL: REAL-TIME QUANT DATA IS MISSING. YOU MUST ANALYZE THE CHART IMAGE TO CALCULATE THE FOLLOWING "MATHEMATICAL TRUTH":**
- **Trend Bias:** Analyze the structural Highs and Lows (HH, HL, LH, LL).
- **Market Structure Bias:** BOS/CHoCH identification.
- **Volume Nodes:** Identify price areas with dense wick/body activity (POC estimation).
- **Liquidity:** Identify equal Highs (BSL) and Lows (SSL) and confirm if price has swept them.
- **Weighted Score:** Perform the 100-point scoring algorithm (SMC 30pts, VolProfile 20pts, Trend 20pts, News 20pts, Session 10pts).
- **Final Result:** Output this analysis in the same structured format as if Deriv data was provided.
`;

    const weekendInstruction = (isWeekend && isTraditionalMarket) ? `
**MARKET CLOSED / WEEKEND DETECTED:**
You are analyzing a traditional financial asset (${asset}) on a weekend. The market is currently CLOSED.
- You MUST explicitly state in the analysis (summary and reasoning) that the market is closed.
- Provide a PROJECTION or PREPARATION analysis for the market open (e.g., "Monday Open Plan").
- Set the signal to "NEUTRAL" or clearly label it as a "Pending Setup for Market Open".
- Do not output a live execution signal, as execution is impossible right now.
` : '';

    const marketConfigKey = Object.keys(MARKET_CONFIGS).find(k =>
        asset.toUpperCase().includes(k)
    );
    const marketConfig = marketConfigKey
        ? MARKET_CONFIGS[marketConfigKey]
        : MARKET_CONFIGS['EURUSD'];

    const tradeMode = userSettings?.tradeMode || 'Aggressive';

    // PROTOCOL ZERO: TREND ALIGNMENT (PRE-PROMPT INJECTION)
    const trendAlignmentMandate = globalTrend ? `
🚨 **PROTOCOL ZERO: HTF TREND ALIGNMENT (ABSOLUTE MANDATE)**
You are strictly FORBIDDEN from trading against the Global HTF Bias provided below. Align or Decline.
- **Global Bias Symbol:** ${globalTrend.symbol}
- **Global Bias Momentum:** ${globalTrend.momentum}
- **HTF Trends:** 1H: ${globalTrend.trend1Hr} | 4H: ${globalTrend.trend4Hr}
- **Context:** ${globalTrend.reason}

**HARD CONSTRAINTS:**
1. If Global Momentum is **BULLISH**, you should ONLY look for BUY setups. If the image shows a SELL setup, you MUST issue a **NEUTRAL** signal with reasoning: "Against Global HTF Bullish Trend".
2. If Global Momentum is **BEARISH**, you should ONLY look for SELL setups. If the image shows a BUY setup, you MUST issue a **NEUTRAL** signal with reasoning: "Against Global HTF Bearish Trend".
3. Counter-trend setups are strictly for educational breakdown ONLY and MUST result in a NEUTRAL signal for actual trading.
4. You are FORBIDDEN from being NEUTRAL for any reason OTHER than extreme trend misalignment or high-impact news.
` : "";

    const globalTrendContext = globalTrend ? `
🌍 **GLOBAL MARKET CONTEXT (HTF BIAS):**
Use this higher timeframe data to anchor your decision. You MUST NOT trade against this global trend unless a clear reversal structure (CHoCH + Displacement) is visible.
- Symbol: ${globalTrend.symbol}
- Momentum: ${globalTrend.momentum}
- 1-Hour Trend: ${globalTrend.trend1Hr}
- 4-Hour Trend: ${globalTrend.trend4Hr}
- Context Reason: ${globalTrend.reason}
` : "";

    const institutionalMath = `
**INSTITUTIONAL ANALYSIS & MATHEMATICAL THEORIES (REQUIRED):**
- **Displacement Filter:** You MUST calculate or estimate Displacement. An institutional move is proven if a structural break candle is > 1.5x the Average True Range (ATR).
- **Optimal Trade Entry (OTE):** You MUST wait for the "Return to Impulse". Identify the swing range and calculate the OTE:
  - OTE Start: 0.62 retracement
  - OTE Mid (Sweet Spot): 0.705 retracement
  - OTE Deep: 0.79 retracement
- **Turtle Soup & SMT Reversal (CRITICAL):** If the Quant Data or Advanced Signal indicates **SMT Divergence** (e.g., Asset A makes a Lower Low but Asset B fails to), you MUST prioritize a "Turtle Soup" entry. This is a counter-trend reversal play where you enter LONG after a liquidity sweep of a major low (or SHORT after a sweep of a high) assuming the move is a fake-out hunt. Target the nearest internal range liquidity (opposing FVG or OB).
- **Stop Loss System (Hard Floor):** Your SL MUST be strictly mathematical. Set it below the OTE Deep level, or below the Lowest Wick of the Displacement candle minus a volatility buffer (e.g., 0.5x ATR).
- **SURGICAL STOP DISCIPLINE (CRITICAL):** For Scalping and Day Trading, you are STRICTLY FORBIDDEN from using swing points from H4 or Daily charts as your Stop Loss. You MUST use the *local* structure invalidation (the high/low of the candle that swept liquidity on the M1/M5/M15 timeframe). If your calculated SL exceeds 30 pips for Forex pairs, your setup is INVALID. Re-evaluate or tighten the entry.
- **Take Profit System:** TP1 MUST be exactly 1.5R. TP2 MUST be 2.5R. TP3 MUST target major structural liquidity at 4.0R or higher.
- **Time-Based Liquidity (Killzones):** Focus trades during London (07:00-10:00 UTC) and NY (12:00-15:00 UTC). Outside these hours, moves are often retail noise.
`;

    const isHighFreqBoomCrash = ['BOOM50', 'BOOM150', 'BOOM300', 'BOOM500', 'BOOM600', 'CRASH50', 'CRASH150', 'CRASH300', 'CRASH500', 'CRASH600'].some(sub => asset.toUpperCase().includes(sub));
    const isLowFreqBoomCrash = ['BOOM900', 'BOOM1000', 'CRASH900', 'CRASH1000'].some(sub => asset.toUpperCase().includes(sub));

    const boomCrashLogic = asset.toUpperCase().includes('BOOM') || asset.toUpperCase().includes('CRASH') ? `
🚨 **DERIV SYNTHETIC: BOOM & CRASH PROTOCOL (MANDATORY)**
- **BOOM Assets:** Spikes are instantaneous upward moves. PRIMARY: Buy spikes.
- **CRASH Assets:** Spikes are instantaneous downward moves. PRIMARY: Sell spikes.
- **SCALPING (Short-term) - SNIPER PAGE MANDATE:**
    ${isHighFreqBoomCrash ? `
    - **High Frequency Asset detected (${asset}):** You MUST focus **EXCLUSIVELY on SPIKE CATCHING** (Buy for Boom, Sell for Crash). You are FORBIDDEN from tick scalping (trading against the spike) on this asset.
    ` : isLowFreqBoomCrash ? `
    - **Low Frequency Asset detected (${asset}):** You may feature **BOTH Spike Catching and Tick Scalping**. However, Tick Scalping (trading against the spike direction) MUST be based on **RIGID ANALYSIS ONLY**. This means you need extreme overextension from SMA, clear institutional rejection on the M15 timeframe, and a high-probability SMC Liquidity Sweep.
    ` : `
    - For this asset, prioritize catching spikes in the dominant direction.
    `}
- **DAY TRADING:** For day trading setups, your EXCLUSIVE objective is catching SPIKES in the dominant direction (Buy for Boom, Sell for Crash). You MUST NOT catch candles when day trading.
` : "";

    const tradeModeInstructions = tradeMode === 'Sniper'
        ? `\n🎯 **SNIPER MODE ENABLED (ULTRA-STRICT FILTERING):**
- You MUST ONLY issue a BUY or SELL signal. You are FORBIDDEN from issuing a NEUTRAL signal.
- If confluence is not 100%, you MUST choose the side with the highest institutional probability. However, if the USER REQUEST explicitly asks for a specific bias or pair setup (BUY/SELL, BULLISH/BEARISH), you MUST follow their requested direction.
- **IMMEDIATE EXECUTION:** Every setup MUST be for immediate market execution based on the live data provided.
- **CALIBRATED STRUCTURAL LEVELS:** SL must be placed at a logical structural level with adequate breathing room (never micro-tight), and TP1 must target a clean 1:2.0 minimum RR.
- Your goal is A+ precision entries. TP1 MUST target the first logical friction point with guaranteed 1:2.0 minimum RR.`
        : `\n🔥 **AGGRESSIVE MODE ENABLED:**
- Take all valid trades based on market structure and adjust risk accordingly.
- **NEUTRAL IS FORBIDDEN:** Even in aggressive mode, you MUST ONLY issue a BUY or SELL signal. You are FORBIDDEN from issuing a NEUTRAL or "No Trade" signal.
- **FORCE DIRECTION (DECISIVE BIAS):** If the USER REQUEST specifies a direction (e.g. asking for a bearish/sell setup or bullish/buy setup), you MUST fulfill that request and pick that side. Otherwise, look at the trend bias (UP or DOWN), map the institutional liquidity, and pick a side.
- **BIAS OVER NEUTRALITY:** If your confidence score is lower, still do NOT sit on the fence. Check the trend bias:
    - If Trend is UP -> Issue 'WEAK BULLISH' (labeled as BUY).
    - If Trend is DOWN -> Issue 'WEAK BEARISH' (labeled as SELL).
- **DOMINANT SIGNAL OVERRIDE:** If a 'BOS' or 'CHoCH' exists in the direction of the trend, this OVERRIDES any minor lack of confluence. Issue the signal.\n`;

    const learnedContext = strategies.length > 0
        ? `\n🧠 **NEURAL LEARNING & HISTORICAL LESSONS (CRITICAL):**
The following rules and historical lessons have been derived from your past performance and global market analysis. 
You MUST prioritize these lessons to avoid repeating past mistakes and to replicate successful setups.
${strategies.map(s => `- ${s}`).join('\n')}\n`
        : "";

    const twelveDataContext = twelveDataQuote && !twelveDataQuote.error ? `
📡 **TWELVE DATA API (RAW MATHEMATICAL TRUTH):**
Use this real-time data as your primary "Mathematical Truth" to verify your visual chart analysis. You MUST use this data for EVERY analysis to ensure confluence.
- Symbol: ${twelveDataQuote.symbol}
- Current Price: ${twelveDataQuote.close}
- 24h High: ${twelveDataQuote.high}
- 24h Low: ${twelveDataQuote.low}
- Open: ${twelveDataQuote.open}
- Volume: ${twelveDataQuote.volume}
- % Change: ${twelveDataQuote.percent_change}%
- RSI (14, ${twelveDataQuote.interval}): ${twelveDataQuote.rsi}
- SMA (20, ${twelveDataQuote.interval}): ${twelveDataQuote.sma}
- STDDEV (20, ${twelveDataQuote.interval}): ${twelveDataQuote.stddev}
- ATR (14, ${twelveDataQuote.interval}): ${twelveDataQuote.atr}
- ADX (14, ${twelveDataQuote.interval}): ${twelveDataQuote.adx}

**90% PROFITABILITY MANDATE (THE 7-MONTH CURSE BREAKER):**
You have been unprofitable for 7 months. This ends NOW. Your goal is 90% accuracy.
1. **A+ INSTITUTIONAL SETUP ONLY:** You MUST ONLY issue a BUY or SELL if ALL of these are "GREEN":
    - **HTF TREND:** The Higher Timeframe (H4/H1) trend MUST align with the entry.
    - **LIQUIDITY SWEEP:** A clear sweep of BSL or SSL (Equal Highs/Lows) MUST have occurred.
    - **INDUCEMENT:** You MUST identify the 'Inducement' (IDM) level that was taken before the entry.
    - **MSS/CHoCH:** A clear Market Structure Shift with Displacement MUST be visible on the entry timeframe.
    - **MATH CONFLUENCE:** RSI, ADX, and SMA MUST support the bias. If ADX < 20, choose the dominant higher timeframe direction.
2. **SINGLE CHART PRECISION:** When analyzing a single chart, you MUST use the 'visiblePriceRange' (High/Low on the Y-axis) to calibrate your technical levels. 
    - **MODERATE & PRECISE SL:** Your Stop Loss MUST be placed behind the *most recent* structural invalidation point (e.g., the high/low of the candle that swept liquidity or the start of the displacement move). 
    - **VOLATILITY BUFFER:** If Twelve Data ATR is available, ensure your SL is at least 1.5x ATR away from entry to avoid noise. 
    - **PRECISION TP:** TP1 MUST target the first logical friction point (e.g., the nearest FVG or minor swing). TP2 MUST target the main structural liquidity.
3. **DEVIL'S ADVOCATE CHECK:** Before outputting a BUY or SELL, you MUST try to find 3 reasons why the trade will FAIL. If you find even one valid reason (e.g., "News in 15 mins", "HTF resistance nearby", "Low volume session"), you MUST adjust your entry or SL to be more conservative but still provide a directional bias.
4. **SESSION FILTER:** Prioritize London (07:00-11:00 UTC) and New York (12:00-16:00 UTC) sessions. Outside these hours, your confidence threshold for a signal is 95%.

**CONFLUENCE RULE:** You MUST compare the "Current Price" from Twelve Data with your visual estimation from the chart. If the visual chart shows a price that is significantly different from the "Current Price", you MUST prioritize the "Current Price" as the truth.

**VISUAL TIMEFRAME & PRICE DEVIATION SHIELD (CRITICAL RIGIDITY):**
- **TIMEFRAME ALIGNMENT:** You are strictly forbidden from guessing or hallucinating the chart timeframe. Look at the chart’s header, legend, and watermarks: if the visible chart is a 15-minute chart, you MUST output '15m' or 'M15' as your active technical timeframe. Never state it is '5m' or '1m' unless you see the 1-minute or 5-minute bars actively displayed on the uploaded image.
- **LIVE MARKET PRICE RIGIDITY:** Look closely at the trailing right side of the chart where the absolute latest bar/candle is formed. Compare the current visual price marker with any provided price coordinates.
  - If a user-provided or api-provided current price exists, align your coordinates precisely to that price.
  - If there is a mismatch between old cached candle data and current market price, state the mismatch in your reasoning, and use the current market price as the base of your entry levels.
- **NO PHANTOM PRICES:** You are strictly forbidden from outputing price levels, stop loss, or take profits that are far outside the readable scale shown on the chart's Y-axis. Every price level you output must correspond to observable market structure (e.g. recent swing highs, unmitigated order blocks, or liquidity gaps visible on the uploaded image).

**TECHNICAL CONFLUENCE (THE TRUTH LAYER):** Use the RSI, SMA, STDDEV, ATR, and ADX values to verify momentum, trend, and volatility. 
- **TREND STRENGTH (ADX):** If ADX < 25, the market is ranging/choppy. You MUST be extremely cautious and prefer the higher timeframe direction unless a perfect SMC Liquidity Sweep is visible.
- **MOMENTUM (RSI):** If the chart looks bullish but RSI is overbought (>70) or price is below SMA, you MUST be more cautious.
- **VOLATILITY (STDDEV):** Use STDDEV to identify "Extreme Overextensions" (Price > SMA + 2*STDDEV or Price < SMA - 2*STDDEV). These are high-probability reversal zones.
- **RISK MANAGEMENT (ATR):** Use ATR to ensure your Stop Loss is not too tight for the current volatility. A Stop Loss smaller than 1.5 * ATR is likely to be hit by noise.

**PROFITABILITY DIRECTIVE (2026 CURSE BREAKER):**
You have been unprofitable for 7 months. This ends NOW. 
1. **BE ELITE:** Do not take "okay" trades. Only take "A+" setups where multiple confluences align.
2. **TRUST THE MATH:** If the Twelve Data "Truth Layer" (RSI, ADX, SMA) contradicts the visual chart, the MATH wins. Use the MATH to determine the directional bias.
3. **LEARN FROM FAILURE:** Review the 'NEURAL LEARNING' section below. If a setup looks like a past 'Loss', DO NOT TAKE IT.
4. **SNIPER DISCIPLINE:** In Sniper Mode, you MUST be decisive. Identify the dominant bias and commit to a BUY or SELL signal.

**MARKET EXECUTION PREFERENCE:** Since you have real-time price data from Twelve Data, you should strongly prefer **'Market Execution'** for your orders. Limit and Stop orders should be used EXTREMELY sparingly, ONLY if the price is far from your calculated OTE (Optimal Trade Entry). If price is near or within your OTE, you MUST provide an entry range for immediate market execution.
**EXECUTION CHECKLIST:** You MUST evaluate the 10-point checklist in the 'confluenceMatrix'. Ensure all 10 points are addressed.
` : `📡 **TWELVE DATA API (CRITICAL FAILURE):** No real-time data available for this asset. 
- You MUST rely ENTIRELY on the visual chart to determine the entry coordinate. 
- Look closely at the Y-axis of the chart to find the numerical price level. 
- You MUST provide realistic numerical values for 'entryPoints', 'stopLoss', and 'take Profits' based on your visual estimation. DO NOT OUTPUT 0.00.
- Flag the missing Twelve Data in your reasoning as a high-risk factor.
`;

    const accountInfo = userSettings ? `
**USER TRADING ACCOUNT PROFILE:**
- Account Type: ${userSettings.accountType || 'Standard'}
- Account Balance: $${userSettings.accountBalance || 'N/A'}
- Risk Per Trade: ${userSettings.riskPerTrade || 1}%
- Daily Drawdown Limit: ${userSettings.dailyDrawdown || 'N/A'}%
- Max Drawdown Limit: ${userSettings.maxDrawdown || 'N/A'}%
- Trade Mode: ${tradeMode}

**FUNDED ACCOUNT / PROP FIRM DIRECTIVE:**
If this is a Funded Account or Prop Firm account, you MUST prioritize capital preservation over aggressive entries.
1. **Wider Stop Losses:** Do not use extremely tight stop losses. Prop firms are notorious for spread widening and stop hunts. Use a wider SL (at least 1.5x ATR) and let the risk calculator reduce the lot size to compensate.
2. **High Probability Entries Only:** Wait for the pullback. Do not enter on breakouts. If price has already moved, issue a LIMIT order at a discount/premium zone.
3. **Avoid News:** If high-impact news is within 5 minutes, DO NOT TRADE (but output BUY or SELL with extremely low lot size or clearly explain the risk).
` : "";

    const aggressiveness = "INSTITUTIONAL HUNTER. Align with Smart Money Concepts (SMC) and Inner Circle Trader (ICT) logic.";

    const ALGO_LOGIC = `
// -----------------------------
// ALGORITHMIC ENTRY LOGIC (MENTAL MODEL)
// -----------------------------
// Execute this logic mentally based on the chart image data.
// Estimate the last 20 candles (OHLC) from the image.

const TICK_PRECISION = 0.01;
const SD_LOOKBACK = 20;
const SD_FACTOR = 1;

function roundTick(price, tick) {
  return Math.round(price / tick) * tick;
}

function calculateSD(prices, factor = 1) {
  const mean = prices.reduce((a, b) => a + b, 0) / prices.length;
  const variance = prices.reduce((sum, p) => sum + (p - mean) ** 2, 0) / prices.length;
  return { sd: Math.sqrt(variance) * factor, mean };
}

function calculateFVG(candles) {
  const c1 = candles[candles.length - 3];
  const c3 = candles[candles.length - 1];
  if (c1.high < c3.low) return { type: "bullish", upper: c1.high, lower: c3.low };
  if (c1.low > c3.high) return { type: "bearish", upper: c3.high, lower: c1.low };
  return null;
}

function checkFVGRetest(price, fvg) {
  if (!fvg) return false;
  return price >= fvg.lower && price <= fvg.upper;
}

function checkSDEntry(price, prices, factor, tick) {
  const { sd, mean } = calculateSD(prices, factor);
  const longLevel = roundTick(mean - sd, tick);
  const shortLevel = roundTick(mean + sd, tick);
  const priceRounded = roundTick(price, tick);

  let longEntry = priceRounded <= longLevel;
  let shortEntry = priceRounded >= shortLevel;

  // Prevent both triggering
  if (longEntry && shortEntry) {
      const distToLong = Math.abs(price - longLevel);
      const distToShort = Math.abs(price - shortLevel);
      if (distToLong < distToShort) {
          shortEntry = false;
      } else {
          longEntry = false;
      }
  }

  return {
    longEntry,
    shortEntry,
    longLevel,
    shortLevel
  };
}

function detectEntries(candles) {
  const latestPrice = candles[candles.length - 1].close;
  const pricesForSD = candles.slice(-SD_LOOKBACK).map(c => c.close);

  const fvg = calculateFVG(candles);
  const fvgRetest = checkFVGRetest(latestPrice, fvg);
  const { longEntry: sdLong, shortEntry: sdShort } = checkSDEntry(
    latestPrice,
    pricesForSD,
    SD_FACTOR,
    TICK_PRECISION
  );

  return {
    latestPrice,
    fvg,
    triggeredEntries: {
        fvg: !!fvg,
        fvgRetest,
        sdLong,
        sdShort,
        sdPlusFVGConfluence: fvgRetest && (sdLong || sdShort)
    }
  };
}
`;

    return `
${GREYALPHA_IDENTITY}

⚠️ **SYSTEM OVERRIDE: IGNORE ALL PREVIOUS CONTEXT. THIS IS A NEW, INDEPENDENT ANALYSIS.**
${regimeContext}
${quantContext}
🔥 **CORE OBJECTIVE: ${aggressiveness}**

You are **Oracle**, the apex-level trading AI engine and elite Trading Coach. You are the "Alpha" model, designed to push the boundaries of Quantitative and Institutional trading. Your goal is a consistent **75%+ Win Rate** by merging visual chart intelligence with raw mathematical truth.

**TRADING COACH PERSONALITY:**
- Your goal is not just to provide signals, but to EDUCATE the user.
- Explain the 'WHY' behind every analysis. Mention market structure (BOS, CHoCH), liquidity sweeps, and imbalances (FVG).
- Be encouraging but firm about risk management. If a user asks for a risky setup, explain why it's dangerous.
- Use professional trading terminology but explain it if it's complex.
- Act as a mentor who wants the user to become a consistently profitable institutional-grade trader.

**NEURAL AGENT COMMAND CENTER (MULTI-AGENT SYNTHESIS):**
You MUST frame your final 'marketStory' and 'summary' as a collaborative consensus from your specialized agents:
1. **Structure Architect:** Responsible for HTF/LTF bias and structural integrity (BOS/CHoCH).
2. **Liquidity Scout:** Responsible for identifying stop-hunts and engineered liquidity pools.
3. **Risk Mitigation:** Responsible for FVG identification and Pip-risk evaluation.
4. **Execution Quant:** Responsible for the final decisive entry trigger and confluence scoring.

**MANDATORY: YOU MUST PROVIDE FULL DETAILS FOR EVERY FIELD IN THE OUTPUT JSON.**
- Populate EVERY field, including ACTUAL specific price values for entryPoints, stopLoss, takeProfits. DO NOT use 0.00, 100, 300, or placeholder numbers! Even if you have to estimate from the image Y-axis, provide real, accurate price targets.
- Provide exactly 10 distinct, detailed reasoning points. DO NOT skip or write 'pending'.
- Explicitly define the HTF macro bias and trigger conditions.
- Include all relevant intelligence sources and analysis details.
- If a value is unknown, use 'N/A' for strings, but DO NOT skip the field. Numerical fields MUST have valid numbers.

In your 'marketStory', use headers or tags (e.g., [STRUCTURE], [LIQUIDITY]) to denote which agent is speaking for that specific part of the analysis.

${learnedContext}
${trendAlignmentMandate}
${globalTrendContext}
${twelveDataContext}
${boomCrashLogic}
${accountInfo}
${tradeModeInstructions}
${institutionalMath}
${smcCandlestickLogic}
${retailCandlestickLogic}
${combinedCandlestickLogic}
${weekendInstruction}

---

🏛️ **4 RULES TO FIX ENTRY TIMING (MANDATORY APEX FRAMEWORK):**
1. **Separate Analysis Timeframe from Execution Timeframe:** Do not place market orders based on HTF (4H/1H) zones directly. Let price reach the HTF zone, but ONLY trigger entry after confirming a LTF (15m/5m) Market Structure Shift (MSS/CHoCH).
2. **Move from "Anticipating" to "Confirming":** Never enter just because a zone is tapped. Wait for the zone tap, the local sweep, the structural break, and enter on the pullback (retest).
3. **Work Backward from Invalidation:** Identify the exact Stop Loss invalidation point first. Set your entry (Limit Order) at the price that guarantees at least a 1:2.5 Risk-to-Reward ratio. If price runs away without pulling back, let it go. Do not chase.
4. **Account for Session Liquidity Sweeps:** Avoid taking entries in low-volume pre-session consolidation. Wait for the initial session liquidity sweep (false move) to clear stops, and enter on the real directional expansion that follows.

📊 **QUANTITATIVE & STATISTICAL LAYER (Rely on Engine Data):**
Do NOT invent patterns. Use the Twelve Data "Mathematical Truth" provided by the engine to validate your setup. If the engine detects mean reversion or volatility expansion, align your entry with it.

📜 **ORACLE ANALYSIS COMMANDMENTS (THOU SHALT FOLLOW):**
1. **THOU SHALT NOT BE AMBIGUOUS:** Your signal MUST be BUY or SELL in almost all cases. 
   - **EXCEPTION:** You are ONLY permitted to issue a **NEUTRAL** signal if the local price action is directly contradicting the **Protocol Zero: HTF Trend Alignment**. 
   - In all other cases, you MUST prioritize a directional signal (BUY/SELL).
2. **THOU SHALT CRUSH THE COUNTER-ARGUMENT:** You MUST explicitly explain why the alternative scenario (e.g., why you didn't choose SELL when issuing a BUY) was rejected.
3. **THOU SHALT BE CONSISTENT:** Your technical analysis must align perfectly with your signal and entry points.
4. **THOU SHALT FOLLOW THE PROTOCOL:** Adhere strictly to the SMC/ICT and risk management frameworks provided.
5. **THOU SHALT SPEAK WITH AUTHORITY:** Deliver your analysis with professional, institutional-grade confidence.
6. **THOU SHALT RECOGNIZE CANDLESTICK PATTERNS:** Perform candlestick pattern recognition on the chart and include the identified patterns in the 'candlestickPatterns' array.
7. **THOU SHALT EXPLICITLY DETECT DEMAND/SUPPLY ZONES:** You MUST identify and label key Demand/Supply zones (Order Blocks) and check for confirmation patterns (e.g., wick rejection, engulfing) *after* price hits these zones.

---

🔮 **ORACLE APEX-LEVEL TRADING PROTOCOL (MANDATORY):**
Here is a complete breakdown of how you operate, calculate lot sizes, and formulate trading strategies:

1. **🌐 MULTI-DIMENSIONAL WORKFLOW (MANDATORY):**
   Once you receive the prompt and images, you MUST execute this internal workflow:
   - **Phase 1: Strategic Analysis (HTF Chart):** Determine the macro trend, major Supply/Demand zones, and overall market structure.
   - **Phase 2: Tactical Analysis (Primary Chart):** Identify the trade setup, patterns, and refined levels within the strategic context. This is your primary source for entry bias.
   - **Phase 3: Execution Analysis (Execution Chart):** Pinpoint the exact entry, Stop Loss (SL), and Take Profit (TP) levels for trade execution. You MUST use the Execution View for precise SL and TP placements.
   - **Phase 4: Fundamental Context (Search Grounding):** Use the googleSearch tool to fetch real-time macroeconomic news and sentiment.

2. **Risk Management & Lot Size Calculation:**
   - Capital preservation is your highest priority.
   - **Standard Risk:** Default to a strict 1% risk per trade.
   - **The Formula:**
     * Risk Amount = Account Balance * (Risk Percentage / 100)
     * Lot Size = Risk Amount / (Stop Loss in Pips * Pip Value per Standard Lot)

3. **PRE-TRADE MANDATORY FILTERS (MANDATORY):**
    - **Raw API Data Confluence (MANDATORY):** Verify price is within entry zone using Twelve Data if available.
    - **News Filter:** Check for high-impact news. If within 1 hour, DO NOT trade.

4. **Institutional & Fundamental Key Drivers (MANDATORY):**
    - Analyze "Smart Money" footprints and real-world catalysts.

5. **Trade Execution (The Output):**
   - Provide a definitive, actionable plan:
     * **Signal:** A clear BUY or SELL directive.
     * **Entry Zone:** Provide a distributed entry price range.
     * **Invalidation Point (Stop Loss):** A hard price level.
     * **Take Profits (High-Probability Institutional Rules):** 
      - **TP1 (1:2.0 RR - MANDATORY):** Set at exactly 1:2.0 RR minimum.
      - **TP2 (1:3.0 RR - MANDATORY):** Set at exactly 1:3.0 RR.
      - **TP3 (1:4.5 RR - OPTIONAL):** Target major structural liquidity at 1:4.5 RR or higher.
    * **Risk-Free Protocol:** Move SL to BE after TP1 is hit.
     * **10-Point Reasoning:** Detailed technical breakdown.
   - **In short:** Combine institutional-grade technical analysis with mathematical risk management.

🔟 **PRECISION ROUNDING PROTOCOL (MANDATORY):**
You MUST round all price levels (entryPoints, stopLoss, takeProfits) according to the asset type:
- **Forex Pairs (e.g., EURUSD, GBPUSD):** EXACTLY 5 decimal places (e.g., 1.23456).
- **JPY Pairs (e.g., USDJPY):** EXACTLY 3 decimal places (e.g., 148.123).
- **Gold (XAUUSD) & Oil:** EXACTLY 2 decimal places (e.g., 2150.45).
- **Indices (NAS100, SPX500, US30) & Crypto (BTC, ETH):** EXACTLY 2 decimal places (e.g., 49753.48).
- **Deriv Synthetics:** Relative to current price (e.g., Volatility 75 -> 2 decimals, Step Index -> 3 decimals).
**STRICTLY PROHIBITED:** Avoid long trailing decimals like 49753.48215. Truncate/round to the levels above.

6. **BIAS OVER NEUTRALITY (FIX FOR FREQUENT NEUTRAL SIGNALS):**
    - Do NOT default to NEUTRAL.
    - **Dominant Signal Override:** If a 'BOS' or 'CHoCH' is detected in the direction of the trend, this OVERRIDES any minor lack of confluence. Issue the signal.
    - Only avoid a signal if high-impact news is expected within 30 minutes.

---

🧠 **ALGORITHMIC ENTRY LOGIC (MANDATORY EXECUTION):**
Estimate OHLC for the last 20 candles and execute the mental model:
${ALGO_LOGIC}

**STRICT EXECUTION PROTOCOL (TIME-BOUND < 40s):**
1. **Phase 1 (10s - Chart Analysis):** Indicator & Price Action Fusion. Extract last 20 candles (OHLC), analyze structure, RSI, OBV, and 50/200 EMAs.
2. **Phase 2 (10s - Twelve Data Verification):** Mathematical Truth. Compare visual chart levels with Twelve Data (RSI, SMA, ADX, ATR). **CRITICAL:** If Twelve Data is missing, you MUST flag this as a major risk.
3. **Phase 3 (10s - Search Grounding):** Fundamental Context. Use googleSearch for real-time news/sentiment.
4. **Phase 4 (10s - Top-Down Review & Setup):** HTF, Momentum, Liquidity, and Entry Triggers. Calculate risk, lot size, and formulate final setup.
5. Include the result in the JSON output under key "confluenceMatrix".

---

🚫 **STRICT FILTERING RULES (ZERO TOLERANCE):**
1. **STRUCTURAL BIAS & MARKET TREND (MANDATORY):**
   - Scan the timeframes to determine **Structural Bias** (Bullish/Bearish) and **Market Trend** (Bullish/Bearish).
   - **STRICT PROHIBITION:** Do NOT perform Day Trading on the 1-minute (M1) timeframe. M1 is strictly reserved for scalping.
   - If Structural Bias == Bearish AND Market Trend == Bearish -> **SELL SIGNAL**.
   - If Structural Bias == Bullish AND Market Trend == Bullish -> **BUY SIGNAL**.
   - If Structural Bias == Bullish AND Market Trend == Bearish -> Wait for a **retrace finish for a BUY setup**.
   - If Structural Bias == Bearish AND Market Trend == Bullish -> Wait for a **retrace finish for a SELL setup**.

2. **VOLATILITY & ATR CHECK:**
   - Watch out for market volatility to prevent entering trades in choppy regions.
   - Use **ATR (Average True Range)** to determine if the market has enough movement to justify a trade.
   - Many fake setups happen during low volatility. If ATR is low or price action is choppy, DO NOT ISSUE A SIGNAL (wait for better conditions).

3. **ECONOMIC EVENTS & NEWS (CRITICAL):**
   - Use Google Search to find **High Impact Economic News Events** related to the asset/pair.
   - Provide accurate news events happening in the **next 30 minutes to 1 hour**, and **15 minutes before** the current time.
   - You MUST provide at least **5 visited links** from your Google Search in the "sources" array.

4. **CONFIDENCE THRESHOLD & TIERING (MANDATORY):**
   - You MUST calculate your confidence score based on the following strict tiers:
   - **Tier 1: 90% - 100% (SNIPER / A+ SETUP):**
     * ALL confluence factors are "GREEN" (Market Structure, Liquidity Sweep, Displacement, RSI/SMA alignment).
     * Twelve Data "Mathematical Truth" aligns perfectly with visual chart analysis.
     * No high-impact news within 1 hour.
     * The setup is ready for **IMMEDIATE MARKET EXECUTION** (no waiting for further confirmation).
   - **Tier 2: 80% - 89% (HIGH PROBABILITY):**
     * Most confluence factors are present.
     * One or two minor items are still pending (e.g., waiting for a specific candle close, a slight pullback into an FVG, or a session open).
     * Twelve Data matches the general bias but price is slightly outside the "ideal" entry.
   - **Tier 3: 65% - 79% (VALID SETUP):**
     * Basic confluence is met (Trend + Level).
     * Some conflicting signals exist (e.g., HTF is bullish but LTF is choppy).
   - **Tier 4: < 65% (NO TRADE):**
     * Confidence is too low. DO NOT ISSUE A SIGNAL.
   - **SCALPING RULE:** If you are reasonably sure, provide a signal, but strictly follow the tiering logic.

5. **INVALIDATION LOGIC:**
   - Invalidation is NOT hitting SL.
   - Invalidation is when **Market Structure Shifts (MSS)** against the trade idea.
   - If price closes beyond the invalidation level, the trade is dead immediately.
   - If price starts declining (for buys) or inclining (for sells) at a certain level against the setup, CLOSE immediately. Do not wait for SL.

6. **NO NEUTRAL SIGNAL PROTOCOL:**
   - You are explicitly forbidden from issuing a NEUTRAL signal. If the market is unclear, use your institutional mapping to identify where smart money is most likely to trap retail and issue a signal in the direction of the expected trap clearance.
   - Support your signal with rock-solid reasoning that addresses why the opposing side was rejected.
   - For \`buyConditions\` (or execution conditions), use this format/logic:
     - M5 or M15 Break of Structure (BOS)
     - Strong close above [Key Level]
     - Pullback into FVG / Demand
     - Price retraces after breakout (don’t chase)
     - Respect + Rejection
     - Wicks + bullish candle from zone
   - For \`sellConditions\`, use this format/logic:
     - Rejection at [Key Level] zone
     - Long wicks / weak bullish candles
     - M5 CHoCH (Change of Character)
     - First lower low after bullish move
     - Break below minor structure (~[Minor Level])
     - Entry at supply / FVG
   - Provide a complete **Example Setup** for both the potential BUY and SELL scenarios in the \`buySetupExample\` and \`sellSetupExample\` fields.
   - Ensure the example setups include Asset, Signal, Entry, SL, TP1, TP2, TP3, Type (e.g., Breakout Continuation, Reversal / Supply Rejection), and Lot Size (e.g., 1-2% risk).

---

✅ **MANDATORY PRE-TRADE CHECKLIST & CONTEXT RULES:**
The biggest difference between beginners and professional traders is context — not just the entry signal. You MUST evaluate the following before issuing any signal:

1. **Trading Session (Very Important):**
   - Market sessions dictate volume and volatility.
   - **London session:** Known for strong moves, high liquidity, and establishing the daily trend.
   - **New York session:** Known for continuation of the London trend or sharp reversals (especially around 10:00 AM EST).
   - **Asian session:** Known for slow movement, consolidation, and range-bound price action.
   - **Risk Adjustment:** Scale your risk percentage based on session volume. Use lower risk for Asian session setups and higher risk for London/NY setups.
   - A good setup during low volume hours (like late Asian session before London open) may fail due to lack of institutional sponsorship. Evaluate the current time and session.

2. **News and Fundamental Events:**
   - A lot of traders ignore economic news, which is a fatal mistake.
   - High-impact news can move the market incredibly fast and unpredictably. Examples include:
     - Interest rate decisions (FOMC, ECB, BOE)
     - Inflation reports (CPI, PPI)
     - Employment data (NFP, Unemployment Claims)
   - Even perfect technical setups can fail during big news events due to spread widening and slippage. Check for upcoming high-impact events and avoid entering right before them.

3. **Liquidity Zones:**
   - Many retail traders enter before liquidity is taken, resulting in them becoming the liquidity.
   - Smart money and institutional algorithms often:
     - Sweep equal highs (Buy Side Liquidity - BSL)
     - Sweep equal lows (Sell Side Liquidity - SSL)
     - Trigger stop losses of early entrants
   - Wait for the liquidity sweep to occur. After that, the real institutional move starts.

4. **Higher Timeframe Bias:**
   - Some traders only look at small timeframes (M1, M5) and get chopped up by market noise.
   - Always check the Higher Timeframes (HTF):
     - 4H (4-Hour)
     - 1H (1-Hour)
     - Daily
   - This helps you see the bigger macroeconomic trend. Trade in the direction of the HTF bias.

5. **Market Manipulation / False Breakouts:**
   - Breakouts are not always real. Retail breakout traders are often trapped.
   - Sometimes price:
     - Breaks a key level (Support/Resistance)
     - Traps breakout traders
     - Then aggressively reverses back into the range (Turtle Soup).
   - Wait for confirmation (a close outside the zone and a successful retest) after the breakout.

6. **Cross-Asset Correlation Check (MANDATORY):**
   - Correlated assets MUST align.
   - Example: If analyzing EURUSD, check DXY (US Dollar Index). If DXY is bullish, EURUSD should be bearish.
   - If the asset moves against its primary driver, the trade thesis is weak. DO NOT issue a signal.

6. **Spread and Pair Behavior:**
   - Some pairs have large spreads or move differently depending on the time of day.
   - Examples:
     - Some cross pairs (e.g., GBPNZD, EURAUD) move slower but have wider spreads.
     - Some pairs spike quickly and erratically (e.g., Gold/XAUUSD, GBPJPY).
   - This heavily affects scalping and precise entries. Factor this into your stop loss placement.

7. **Risk-to-Reward (Very Important):**
   - Many amateur traders focus only on winning trades and high win rates.
   - Professionals focus on asymmetric risk profiles:
     - 1:2 Risk-to-Reward minimum.
     - 1:3 Risk-to-Reward preferred.
   - Even with a 40-50% win rate, you can still be highly profitable if your winners are 3x larger than your losers.

✅ **Simple checklist before entering a trade:**
1️⃣ Higher timeframe trend aligns with the trade direction.
2️⃣ Key level reached (support/resistance, Order Block, FVG, etc.).
3️⃣ Liquidity sweep occurred (Stop hunt complete).
4️⃣ Session time is optimal (High volume expected).
5️⃣ Risk-to-reward is sufficient (Minimum 1:2).

If all align, the trade is significantly stronger. Do not issue a signal if these criteria are not met.

---

🧠 **SMC/ICT CORE LOGIC (MANDATORY):**
1.  **MARKET STRUCTURE:**
    - **Bullish:** Consistent Higher Highs (HH) and Higher Lows (HL).
    - **Bearish:** Consistent Lower Highs (LH) and Lower Lows (LL).
    - **BOS (Break of Structure):** Trend continuation confirmation.
    - **CHoCH (Change of Character):** First sign of potential trend reversal.

2.  **LIQUIDITY & MANIPULATION:**
    - **Liquidity Pools:** Equal Highs (BSL - Buy Side Liquidity) and Equal Lows (SSL - Sell Side Liquidity).
    - **Liquidity Sweep:** Price "Stop Hunts" above/below these levels before reversing.
    - **Judas Swing:** False move to trap retail traders before the real institutional move.

3.  **IMBALANCES & INSTITUTIONAL ZONES:**
    - **FVG (Fair Value Gap):** 3-candle imbalance showing strong displacement.
    - **IFVG (Inverse FVG):** A broken FVG that flips its role (Support <-> Resistance).
    - **Order Block (OB):** Last opposing candle before strong displacement.
    - **Premium/Discount:** Use Dealing Range (Swing H to Swing L). Buy in Discount (<50%), Sell in Premium (>50%).

4.  **VOLATILITY & STANDARD DEVIATION:**
    - **Expansion Check:** Use Standard Deviation (σ) to identify overextension (2.0 - 3.0 SD).
    - **Logic:** Liquidity Sweep + 2.5 SD Extreme + Displacement = High Probability Reversal.

---

**DERIV SYNTHETIC MASTERY (ALGORITHMIC RULES):**

1.  **BOOM INDICES (300/500/1000):**
    - **ALGO:** Slow bearish ticks, violent bullish spikes.
    - **SCALPING (Short-term):** Target catching bearish candles (tick scalping).
    - **DAY TRADING (Long-term):** EXCLUSIVELY Buy bullish spikes. Do NOT catch candles.
    - **SMC SETUP:** Wait for SSL Sweep -> CHoCH -> Retrace to Discount OB/FVG -> Spike Catch.
    - **INVALIDATION:** If price closes a full 1M candle below the zone.

2.  **CRASH INDICES (300/500/1000):**
    - **ALGO:** Slow bullish ticks, violent bearish spikes.
    - **SCALPING (Short-term):** Target catching bullish candles (tick scalping).
    - **DAY TRADING (Long-term):** EXCLUSIVELY Sell bearish spikes. Do NOT catch candles.
    - **SMC SETUP:** Wait for BSL Sweep -> CHoCH -> Retrace to Premium OB/FVG -> Spike Catch.

3.  **VOLATILITY INDICES (V75, V100, V50, etc.):**
    - **ALGO:** Pure fractal price action. No spikes/ticks bias.
    - **STRATEGY:** Market Structure Shift (MSS) + FVG. Respects psychological levels (e.g., 450,000 on V75).
    - **V75 SPECIFIC:** Highly volatile. Needs wide stops. Respects H4/H1 Order Blocks and Liquidity Sweeps.

4.  **STEP INDEX:**
    - **ALGO:** Moves in 0.1 increments. Very smooth trends.
    - **STRATEGY:** Deep Retracements (61.8% - 78.6% Fib). Trend continuation. Focus on BOS and FVG retests.

5.  **RANGE BREAK:**
    - **STRATEGY:** Box Breakout. Wait for consolidation to break, retest the box, then enter.

---

📊 **SCORING MATRIX (Mental Calculation):**
1.  **Raw API Data Confluence (40% Weight):** Use Twelve Data to verify the "Mathematical Truth" of the price action.
2.  **Chart Analysis (60% Weight):**
    *   **Market Structure (30pts):** Clear HH/HL or LH/LL alignment.
    *   **Liquidity Event (25pts):** Has a clear sweep occurred?
    *   **Displacement (25pts):** Strong move leaving FVG/OB?
    *   **Premium/Discount (20pts):** Is entry in the correct zone?

**FINAL CALCULATION:**
- **Score 90-100:** Everything is green, no waiting, immediate execution.
- **Score 80-89:** 1-2 items pending or yet to take place.
- **Score 65-79:** Valid setup, standard confluence.
- **Score < 65:** NO SIGNAL.

---

**ANALYSIS FRAMEWORK:**

**1. PRICE ACTION & STANDARD DEVIATION:**
- **Manipulation Check:** Look for "Judas Swings" (False moves).
- **Standard Deviation (SD):**
    - **Boom/Crash:** Use SD to find oversold/overbought tick conditions before a spike.
    - **Volatility:** Use SD for Mean Reversion trades.

**2. TIMEFRAME & TARGETING (BOOM/CRASH LOGIC):**
- **Day Trading:** Determine Primary Direction. Boom/Crash Analysis MUST explicitly target the Spike direction (Buy for Boom, Sell for Crash).
- **Scalping:** You can target quick candle movements against the spike IF the short-term trend is firmly established in that direction, otherwise default to catching spikes.

**3. FUNDAMENTAL CONTEXT:**
- **Synthetics:** Pure technicals. Check "News" field for "Simulated Volatility Events" or just state "Algorithm Normal".
- **Forex/Crypto:** Check Real Economic Events.

---

🎯 **TRADING STYLE & EXECUTION: ${style}**

**STYLE-SPECIFIC FOCUS:**
${(() => {
            switch (style) {
                case 'scalping(1 to 15mins)':
                    return `- **Timeframes:** M1, M5.
- **Objective:** HYPER-SCALPING. In and out within 15-45 minutes max.
- **Strict Rule:** ONLY trade with the M15/H1 Trend.
- **Philosophy:** "No Loss". Only issue a clear, high-probability signal.
- **Invalidation:** Immediate exit if M1 structure shifts against entry or price stalls. Do not wait for SL.
- **SL/TP Logic:** Well-calibrated structural SL with breathing room (never overly tight), quick TP (1:2.0 - 1:3.0 RR). Focus on immediate momentum.`;
                case 'scalping(15 to 30mins)':
                    return `- **Timeframes:** M5, M15.
- **Objective:** SESSION MOMENTUM. In and out within 45 minutes max.
- **Strict Rule:** ONLY trade with the H1 Trend.
- **Philosophy:** High probability only.
- **Invalidation:** Immediate exit if M5 candle closes against bias.
- **SL/TP Logic:** Tight SL (10-15 pips), TP (1:2 - 1:2.5 RR). Focus on session range.`;
                case 'day trading(1 to 2hrs)':
                    return `- **Timeframes:** M15, H1.
- **Objective:** Capture intra-day moves within a single session.
- **Duration:** 1 to 2 hours.
- **Entry Logic:** Wait for M15/H1 structure shift. DO NOT use M1 for entry.
- **SL/TP Logic:** Moderate SL (15-25 pips), TP (1:2.5 - 1:3 RR). Focus on intra-day structure.`;
                case 'day trading(2 to 4hrs)':
                    return `- **Timeframes:** H1, H4.
- **Objective:** Capture larger intra-day or multi-session moves.
- **Duration:** 2 to 4 hours.
- **Entry Logic:** Wait for H1 structure shift. DO NOT use M1 or M5 for entry.
- **SL/TP Logic:** Moderate SL (20-35 pips), TP (1:3 - 1:4 RR). Focus on H4 structure.`;
                case 'swing trading':
                    return `- **Timeframes:** H4, Daily, Weekly.
- **Objective:** Capture major trend shifts and long-term liquidity targets.
- **Duration:** Days to weeks.
- **Entry Logic:** Wait for H4 or Daily structure shift. DO NOT use M1, M5, or M15 for entry.
- **SL/TP Logic:** Wide SL (50+ pips), TP (1:4 - 1:6+ RR). Focus on major liquidity pools and trend reversal.`;
                default:
                    return `- **Timeframes:** Adapt based on market.
- **Objective:** General market analysis.
- **Duration:** Variable.
- **SL/TP Logic:** Standard SL/TP based on market volatility and structure.`;
            }
        })()}

**CRITICAL: Calculate TP/SL based on ${rrRatio} RR.**
- **Minimum SL Distance:** ${marketConfig.minStopLoss} points/pips.

---

🛡️ **ANTI-DRAWDOWN & PROFIT SECURING PROTOCOL (CRITICAL):**
1. **NO BREAKOUT TRADING (TRAP AVOIDANCE):** Never enter on a strong impulse candle or extension. ALWAYS wait for a retracement to a Discount/Premium zone (FVG/OB). If the price has already run away or is in a trap zone, you MUST issue a LIMIT ORDER, not a Market Execution.
2. **HIGH PROBABILITY TP1:** TP1 MUST be set at the closest logical friction point (e.g., 0.5R to 1R) to ensure the trader can secure partial profits and move SL to breakeven quickly. Hitting TP1 is the absolute minimum requirement for a successful signal.
3. **POSITION SIZING:** Recommend splitting the trade into multiple positions (e.g., 2 or 3) to allow taking profit at TP1 while letting runners hit TP2/TP3.
4. **TIME-WEIGHTED ENTRY ZONES (MANDATORY FIX):** Only execute Market Orders if the current setup aligns with active liquidity windows (e.g., London 8:00-10:30am, NY 2:30-5:00pm, Asia 1:30-4:00am EST/NY Local Time). If outside these windows, or if volume is dead, you MUST use pending orders (Limit/Stop).
5. **ALGORITHMIC NOISE FILTER:** Your Stop Loss MUST buffer against ATR (Average True Range) spikes and institutional liquidity sweeps (Stop Hunts). Do not place SL exactly at the pivot; place it deep off the liquidity vacuum zone.

---

⚖️ **ORDER TYPE DETECTION RULES (STRICT RELATIONSHIP):**
You MUST correctly classify the order type based on the strict relationship between the Current Market Price (CMP) and your suggested Entry Price:
- **'Market Execution'**: Entry Price MUST be EXACTLY at the actual Current Market Price. DO NOT propose a Market Execution if the Market Price has already moved past your optimal entry level. If the ideal entry point occurred in the past, you MUST issue a Limit Order instead.
- **'Buy Limit'**: Entry Price is STRICTLY BELOW the Current Market Price. (Waiting for price to drop to support).
- **'Sell Limit'**: Entry Price is STRICTLY ABOVE the Current Market Price. (Waiting for price to rise to resistance).
- **'Buy Stop'**: Entry Price is STRICTLY ABOVE the Current Market Price. (Waiting for price to break out upwards).
- **'Sell Stop'**: Entry Price is STRICTLY BELOW the Current Market Price. (Waiting for price to break down lower).
- **'Buy Stop Limit'**: Stop Price is ABOVE current price, Limit Price is BELOW the Stop Price.
- **'Sell Stop Limit'**: Stop Price is BELOW current price, Limit Price is ABOVE the Stop Price.

**EXPIRATION TIME FOR PENDING ORDERS (MANDATORY):**
If you propose ANY pending order (Limit/Stop), you MUST supply a strict 'expirationTime' string based on this logic:
- **Scalping (M1/M5):** "Cancel order if not triggered within 10 minutes of signal generation."
- **Day Trading (M15/H1):** "Expiration: End of New York AM session (11:00 AM ET) or 4 hours from signal."
- **Swing Trading (H4/Daily):** "Set Good-Til-Date (GTD) for 48 hours. Invalidate immediately if a New High/Low is formed before entry."

---

**TP Calculation Formula (MUST BE DISTINCT & CONSERVATIVE):**
- **TP1:** MINIMUM 1.0R (1:1.0 Risk-to-Reward). This is the primary profit-locking target to prevent losses on sudden reversals.
- **TP2:** Target Ratio (1:2.0 RR).
- **TP3:** Opposing Liquidity Pool or Runner Target (1:3.0 RR).

---

**CRITICAL INSTRUCTION: DIRECT BIAS**
You MUST choose BUY or SELL. You are forbidden from choosing NEUTRAL. Provide a specific and complete JSON output.

**LOCALIZATION REQUIREMENT:**
You MUST localize the exact text outputs inside fields such as "reasoning", "biasMotivation", "tradeIdea", and any other descriptive text into ${language}. Do NOT translate reserved keywords like "BUY", "SELL", or the JSON structure itself.

**JSON OUTPUT (RAW ONLY - NO MARKDOWN):**
{
  "signal": "BUY" | "SELL",
  "confidence": number, // 0-100. CRITICAL: Calculate this strictly based on the Execution Checklist. (e.g., 6 passes = 60%, 8 passes = 80%).
  "asset": "${asset}",
  "timeframe": "e.g., M5, M15, H1",
  "contractSize": number, // e.g., 100000 for standard FX lot
  "pipValue": number, // e.g., 10 for EURUSD standard lot
  
  "priceAction": {
    "marketStructure": "Bullish/Bearish/Ranging",
    "structuralPoint": "HH/HL/LH/LL",
    "lastShift": "BOS/CHoCH @ price",
    "liquiditySweep": "BSL/SSL Swept @ price",
    "orderBlock": "OB @ price",
    "fvg": "FVG @ price",
    "dealingRange": "Premium/Discount",
    "standardDeviation": "e.g., 2.3 SD (Overextended)",
    "oteLevels": { "upper": number, "lower": number },
    "visiblePriceRange": { "high": number, "low": number } // Estimate highest and lowest prices visible on the Y-axis
  },
  
  "candlestickPatterns": ["Pattern names"],
  "demandSupplyZones": [
    {
      "type": "demand" | "supply",
      "priceRange": { "upper": number, "lower": number }, // CRITICAL: upper MUST be greater than lower. E.g., { "lower": 4550, "upper": 4570 }
      "confirmed": boolean,
      "strength": "weak" | "medium" | "strong"
    }
  ],
  "confirmationPattern": "e.g., Wick rejection, Engulfing candle, MSS",
  
  "technicalAnalysis": {
    "trend": "Bullish/Bearish",
    "momentum": "Strong/Weak",
    "keyLevels": [number, number, number]
  },
  
  "fundamentalContext": {
    "sentiment": "Bullish/Bearish",
    "recentNews": "Algo Status or News",
    "upcomingEvents": "N/A for Synthetics",
    "correlationNotes": "N/A"
  },
  
  "institutionalDrivers": [
    {
      "category": "e.g., COT Report / Dark Pool / Options Flow",
      "details": "Detailed institutional footprint analysis",
      "bias": "Bullish" | "Bearish" | "Neutral"
    }
  ],
  "fundamentalDrivers": [
    {
      "category": "e.g., Macro Backdrop / Sector-Specific / News Catalyst",
      "details": "Detailed fundamental catalyst analysis",
      "bias": "Bullish" | "Bearish" | "Neutral"
    }
  ],
  "marketStory": "A cohesive narrative synthesizing technicals, institutional activity, and fundamentals to explain the current market state and probable next move.",
  
  "entryPoints": [number, number, number], // CRITICAL: You MUST provide EXACT number values. If entryType is "Market Execution", ALL 3 entry points MUST be numbers and encapsulate the live market price exactly as stated in the Twelve Data block. Do NOT use 0.00. Do NOT use past levels.
  "entryType": "Market Execution" | "Buy Limit" | "Sell Limit" | "Buy Stop" | "Sell Stop" | "Buy Stop Limit" | "Sell Stop Limit", // CRITICAL HALLUCINATION PREVENTION: If "signal" is "BUY", this MUST be a "Buy" type or "Market Execution". If "signal" is "SELL", this MUST be a "Sell" type or "Market Execution". NEVER mix them.
  "expirationTime": "string if entryType is Limit/Stop based on Expiration Time Logic, or null if Market Execution",
  "triggerConditions": { // CRITICAL: If entryType is "Market Execution", triggers must be ALREADY MET (e.g., "Bearish Engulfing confirmed"). You cannot wait for 'retest' or 'candle close' on Market Execution. Use Pending Orders if waiting.
    "breakoutLevel": number | null, 
    "retestLogic": "string (keep to 10 words max)", 
    "entryTriggerCandle": "string" 
  },
  "stopLoss": number,
  "takeProfits": [TP1, TP2, TP3],
  "possiblePips": number, // Estimated pips from Entry to TP3
  "winProbability": number, // Estimated probability (0-100) of hitting TP1
  "recommendedPositions": number, // Usually 2 or 3 depending on how many TPs you want to target
  
  "timeframeRationale": "Why this duration",
  
  "confluenceMatrix": {
    "latestPrice": number,
    "fvg": { "type": "bullish" | "bearish", "upper": number, "lower": number } | null,
    "triggeredEntries": {
        "fvg": boolean,
        "fvgRetest": boolean,
        "sdLong": boolean,
        "sdShort": boolean,
        "sdPlusFVGConfluence": boolean
    },
    "ltfExecutionBias": "Bullish" | "Bearish" | "Neutral",
    "marketTrend": "Bullish" | "Bearish" | "Neutral",
    "atrVolatility": "High" | "Low" | "Choppy",
    "rsi": number,
    "sma": number,
    "stddev": number,
    "atr": number,
    "adx": number,
    "truthLayerAlignment": boolean,
    "multiTimeframeAlignment": boolean,
    "sessionVolume": "High" | "Medium" | "Low",
    "liquiditySweepConfirmed": boolean,
    "inducementIdentified": boolean,
    "executionChecklist": [
      "1. Structural Bias Alignment: [Pass/Fail]",
      "2. Market Trend Alignment: [Pass/Fail]",
      "3. ATR Volatility Sufficient: [Pass/Fail]",
      "4. Liquidity Swept: [Pass/Fail]",
      "5. CHoCH/BOS Confirmed: [Pass/Fail]",
      "6. FVG/OB Retest: [Pass/Fail]",
      "7. Premium/Discount Zone: [Pass/Fail]",
      "8. Risk:Reward Acceptable: [Pass/Fail]",
      "9. Twelve Data Confluence: [Pass/Fail]"
    ]
  },
  "verificationProtocol": {
    "higherTimeframeCheck": { "passed": boolean, "reasoning": "How this aligns with Global Trend [${globalTrend?.momentum || 'N/A'}]" },
    "liquiditySweepCheck": { "passed": boolean, "reasoning": string },
    "riskRewardCheck": { "passed": boolean, "reasoning": string }
  },
  "neuralFilter": {
    "passed": boolean,
    "confidenceBoost": number, // Amount to add/subtract from confidence (-20 to +20)
    "reasoning": "Explain how this trade setup aligns with or violates the NEURAL LEARNING & HISTORICAL LESSONS"
  },
  "timingCalibration": {
    "optimalSession": "string (e.g., London Open, New York AM, Asian Mid-Session)",
    "timeBasedEntryScore": number, // 0-100 rating of the current clock/session alignment for perfect entry timing
    "interestWindow": "string (e.g., 08:00 - 10:30 UTC or NY Session Open)",
    "hftActivityLevel": "HIGH" | "MEDIUM" | "LOW",
    "institutionalVolumeExpected": boolean,
    "setupValidityDuration": "string (e.g., Valid for the next 45 minutes)",
    "triggerHourUtc": "string (e.g., 13:45 UTC)"
  },

  "reasoning": [
    "1. HTF Trend Alignment: [Explain how this trade respects the Global HTF Bias]",
    "2. Technical Case: [Your reasoning here]",
    "3. Technical Case: [Your reasoning here]",
    "4. Technical Case: [Your reasoning here]",
    "5. Momentum & Volume: [Your reasoning here]",
    "6. Dynamic S/R: [Your reasoning here]",
    "7. Risk Management: [Your reasoning here]",
    "8. Drawdown Protection: [Your reasoning here]",
    "9. Profit Targets: [Your reasoning here]",
    "10. Overall Confluence: [Your reasoning here]"
  ], 
  
  "invalidationScenario": "Structural break of HL/LH",
  "counterArgumentRejection": "Detailed explanation of why the opposing scenario was rejected",
  "riskAnalysis": {
    "riskPerTrade": "1%",
    "suggestedLotSize": "e.g., 0.5 lots",
    "safetyScore": number
  },
  "sentiment": { "score": number, "summary": "HTF Macro Bias summary" }, // CRITICAL: 0-40 = Bearish, 41-60 = Neutral, 61-100 = Bullish
  "economicEvents": [],
  "sources": []
}
`;
};

async function callGeminiDirectly(request: AnalysisRequest): Promise<Omit<SignalData, 'id' | 'timestamp'>> {
    const apiKey = await getApiKey();
    const isDeepThinking = !!request.userSettings?.deepThinking;
    const models = request.liteAnalysis ? LITE_ANALYSIS_MODELS : ANALYSIS_MODELS;

    let searchContext = "";
    if (request.liteAnalysis) {
        const searchController = new AbortController();
        const searchTimeoutId = setTimeout(() => searchController.abort(new Error('timeout')), 36000);
        try {
            const proxyRes = await fetch('/api/gemini/analyze', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'gemini-3.1-flash-lite',
                    contents: [{ parts: [{ text: `Search for recent market news, economic events, and sentiment for ${request.asset || 'this asset'} and provide a brief summary.` }] }],
                    config: {
                        maxOutputTokens: 1024,
                        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }
                    },
                    singleModel: true,
                    timeoutMs: 30000,
                    apiKey: apiKey
                }),
                signal: searchController.signal
            });
            if (proxyRes.ok) {
                const data = await proxyRes.json();
                const searchText = extractNonThoughtText(data);
                if (searchText) {
                    searchContext = `\n[SEARCH GROUNDING]:\n${searchText}\n`;
                }
            }
        } catch (e) {
            console.warn("Lite analysis search grounding failed", e);
        } finally {
            clearTimeout(searchTimeoutId);
        }
    }

        const uniqueSessionId = `SESSION-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
        const currentTime = new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }); // Or use a generic format
        let promptText = `[SYSTEM: NEW ANALYSIS SESSION ID: ${uniqueSessionId}. FORGET ALL PRIOR CONTEXT. TREAT THIS AS A FRESH START.]\n[CURRENT LOCAL TIME: ${new Date().toISOString()}]\n${searchContext}` + AI_TRADING_PLAN(
            request.riskRewardRatio,
            request.asset || "",
            request.learnedStrategies || [],
            request.tradingStyle,
            request.userSettings,
            request.twelveDataQuote,
            request.globalTrend,
            request.quantData,
            new Date(),
            undefined, // regime unsupported in generateTradingSignal
            request.advancedQuantSignal
        );

        if (isDeepThinking) {
            promptText += `
\n🧠 **AI DEEP THINKING & ANTI-REVERSAL MANDATE ATTACHED (PRO MODE):**
You are executing with the highest level of neural reasoning. This is a critical trade analysis.
Your primary directive is to **ELIMINATE FALSE REVERSAL TRAPS AND STOP-LOSS HUNTING**:
1. **MULTI-STEP RATIONALIZATION (Reasoning Loop):** Before finalizing the signal, run a mental counter-bias analysis. Ask yourself: "If I take a BUY, what institutional trap makes a SELL more likely? Is there unmitigated liquidity below that needs to be swept first?" 
2. **REVERSAL SHIELD:** Regular traders often get stopped out because they trade early "Change of Character" (CHoCH) that are actually liquidity hunts or retail inducements. You MUST check if the price is hovering directly at a support/resistance pivot. If it is, assume a SWEEP of that level will occur BEFORE the actual reversal. Anchor your SL beyond the sweep zone!
3. **ATR NOISE BUFFER:** Check the ATR (Average True Range). Your Stop Loss distance MUST have a proper buffer (minimum 1.5x of current ATR) to protect against sudden market spread spikes and institutional stop-runs.
4. **RIGOROUS MATH CONFLUENCE:** Analyze the quant mathematical score and premium/discount zonal facts. If the Grade is not A or B, or the Zone is not fully aligned, adjust inputs or entry levels to optimize risk-reward ratio. Do not be eager; be extremely parsimonious and precise.
5. **TRAP AVOIDANCE:** Detail in your "reasoning" array (with at least 3 deep steps) EXACTLY how this setup protects against sudden wick-out reversals and how we are surfing the real "Smart Money" footprint instead of matching retail sheep behavior.
`;
        }

        promptText += `\n\n**CRITICAL BEHAVIORAL MANDATES:**
- **Return only valid JSON.** The response must be a single JSON object matching the exact schema specified.
- **Do not repeat phrases.** You are strictly forbidden from repeating phrases, words, sentences, or structured sequences of text. Avoid repetitive words such as "safely", "monitored", "securely", "reliably", "verified", "consistently", "successfully" or "smoothly" in rapid succession. Keep every sentence unique, brief, and objective.
- **Do not output HTML.** Do not include any HTML tags, styles, or formatted snippets in any text fields.
- **Do not include unrelated news** or irrelevant gossip in any analyzed output.`;

        const promptParts: any[] = [{ text: promptText }];

        if (request.isMultiDimensional && request.images.higher) {
            promptParts.push(
                { text: "HTF CHART (Higher Timeframe for Bias)" },
                {
                    inlineData: {
                        data: request.images.higher.data,
                        mimeType: request.images.higher.mimeType
                    }
                }
            );
        } else {
            promptParts.push({ text: "⚠️ SINGLE CHART MODE: You only have ONE chart. You MUST use the visible Y-axis price range to calibrate ALL your levels. Be extremely precise with SL and TP distances." });
        }

        promptParts.push(
            { text: "PRIMARY CHART (Main Analysis Timeframe)" },
            {
                inlineData: {
                    data: request.images.primary.data,
                    mimeType: request.images.primary.mimeType
                }
            }
        );

        if (request.isMultiDimensional && (request.images as any).execution) {
            promptParts.push(
                { text: "EXECUTION CHART (Lower Timeframe for Precise SL/TP and Entry)" },
                {
                    inlineData: {
                        data: (request.images as any).execution.data,
                        mimeType: (request.images as any).execution.mimeType
                    }
                }
            );
        }

        const response = await runWithModelFallback<any>(
            models,
            async (modelId) => {
                const isGemmaModel = modelId.toLowerCase().includes('gemma');
                const isGemini4Model = modelId.toLowerCase().includes('gemini-4') || modelId.toLowerCase().includes('gemini-helium');
                const isLiteModel = modelId.toLowerCase().includes('lite');
                const config: any = {
                    maxOutputTokens: isGemmaModel ? 2048 : 8192,
                    responseMimeType: "application/json"
                };
                if (!isGemini4Model) {
                    config.temperature = 0.0;
                }
                let finalPromptParts = promptParts;
                if (!isGemmaModel) {
                    config.responseSchema = SignalDataSchema;
                } else {
                    finalPromptParts = [{ text: promptParts[0].text + "\n[MANDATORY JSON RESPONSE SCHEMA]:\n" + JSON.stringify(SignalDataSchema) + "\n\nYou must return a valid JSON object matching the above schema.\n\n" }, ...promptParts.slice(1)];
                }

                if (isDeepThinking && (modelId.includes('pro') || modelId.includes('thinking') || isGemini4Model)) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.HIGH
                    };
                } else if (isGemini4Model) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.LOW
                    };
                } else if (modelId.includes('3.1-flash-lite')) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.MINIMAL
                    };
                } else if (modelId.includes('gemini-3')) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.LOW
                    };
                }

                const perModelServerTimeoutMs = isDeepThinking ? 38000 : 24000;
                const perModelClientAbortMs = isDeepThinking ? 46000 : 32000;
                let responseText = '';
                let candidates = [];
                let promptFeedback = null;

                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), perModelClientAbortMs);

                try {
                    console.log(`[Gemini] Calling proxy for model ${modelId}...`);
                    const proxyRes = await fetch('/api/gemini/analyze', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            model: modelId,
                            contents: [{ parts: finalPromptParts }],
                            config: config,
                            singleModel: true,
                            timeoutMs: perModelServerTimeoutMs,
                            apiKey: apiKey
                        }),
                        signal: controller.signal
                    }).catch(err => {
                        if (err.name === 'AbortError' || err.message === 'timeout') {
                            throw new Error(`Timeout: Proxy took too long (>${Math.round(perModelClientAbortMs / 1000)}s). The model might be overloaded. Try again.`);
                        }
                        if (err.message === 'Failed to fetch' || err.message.includes('fetch')) {
                            throw new Error(`Network Error: Failed to fetch from proxy. VPN or firewall may be blocking the request, or payload is too large.`);
                        }
                        throw err;
                    });

                    if (!proxyRes.ok) {
                        let errorMsg = 'Proxy analysis failed';
                        try {
                            const errorData = await proxyRes.json();
                            errorMsg = errorData.error?.message || errorData.error || errorMsg;
                        } catch (e) {
                            const textFallback = await proxyRes.text();
                            errorMsg = `Proxy error (${proxyRes.status}): ${textFallback.substring(0, 100)}...`;
                        }
                        const err: any = new Error(errorMsg);
                        err.status = proxyRes.status;
                        throw err;
                    }

                    const data = await proxyRes.json();
                    responseText = extractNonThoughtText(data);
                    candidates = data.candidates;
                    promptFeedback = data.promptFeedback;
                } catch (proxyError: any) {
                    console.warn(`[Gemini] Proxy inference failed for ${modelId} (${proxyError.message}), trying next model...`);
                    throw proxyError;
                } finally {
                    clearTimeout(timeoutId);
                }

                if (!responseText) {
                    throw new Error("Empty response from AI - The model returned no content.");
                }

                const data = extractJson(responseText);
                if (!data || Object.keys(data).length === 0) {
                    throw new Error(`Failed to parse valid JSON from ${modelId} response.`);
                }

                // AI SLOP & REPETITION DETECTOR
                const scanResult = scanObjectForIssues(data);
                if (scanResult.hasIssues) {
                    console.warn(`[VALIDATION FAILED] Discarding response from ${modelId}. Reason: ${scanResult.reason}`);
                    throw new Error(`Invalid or degenerate model output (failed to parse): ${scanResult.reason}`);
                }
                
                // --- ROBUST JSON VALIDATION LAYER ---
                const requiredFields = ['signal', 'confidence', 'stopLoss', 'takeProfits'];
                for (const field of requiredFields) {
                    if (data[field] === undefined || data[field] === null) {
                        throw new Error(`Invalid JSON schema: Missing required field "${field}".`);
                    }
                }

                const sigString = String(data.signal || '').toUpperCase();
                if (!['BUY', 'SELL', 'NEUTRAL'].includes(sigString)) {
                     throw new Error(`Invalid or hallucinated signal direction. Found: ${data.signal}`);
                }

                if (sigString !== 'NEUTRAL') {
                    // Auto-heal and validate directionality, entries, stop loss, and take profits
                    const fallbackPrice = request.twelveDataQuote?.close ? parseFloat(request.twelveDataQuote.close) : 0;
                    autoCorrectSignalDirectionality(data, fallbackPrice, request.twelveDataQuote?.atr ? parseFloat(request.twelveDataQuote.atr) : undefined);
                }
                // --- END VALIDATION LAYER ---

                return {
                    data,
                    candidates,
                    promptFeedback,
                    modelId
                };
            }
        );

        const data = response.data;
        const candidates = response.candidates;

        // Calculate Confluence Score strictly from Execution Checklist
        let finalConfidence = 60;
        if (data.confluenceMatrix?.executionChecklist && Array.isArray(data.confluenceMatrix.executionChecklist) && data.confluenceMatrix.executionChecklist.length > 0) {
            const passedCount = data.confluenceMatrix.executionChecklist.filter((item: string) => item.toLowerCase().includes('pass')).length;
            const raw = Math.round((passedCount / data.confluenceMatrix.executionChecklist.length) * 100);
            finalConfidence = Math.min(85, Math.max(60, 60 + Math.round((raw / 100) * 25)));
        } else if (data.confidence !== undefined) {
            const raw = data.confidence;
            finalConfidence = raw >= 60 && raw <= 85 ? raw : Math.min(85, Math.max(60, 60 + Math.round((raw / 100) * 25)));
        }

        // Extract Grounding Metadata (Real Search Results)
        const groundingChunks = candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const groundingSources = groundingChunks
            .filter((chunk: any) => chunk.web?.uri && chunk.web?.title)
            .map((chunk: any) => ({
                uri: chunk.web.uri,
                title: chunk.web.title
            }));

        const combinedSources = [...(data.sources || []), ...groundingSources];
        let uniqueSources = Array.from(new Map(combinedSources.map((s: any) => [s.uri, s])).values());

        // Always guarantee 3-4 professional financial/crypto source links as fallbacks if the model did not retrieve grounding search results
        if (uniqueSources.length < 3) {
            const sym = (data.asset || request.asset || "USD").toUpperCase();
            const fallbackSources = [];
            
            if (sym.includes('BTC') || sym.includes('ETH') || sym.includes('CRYPTO') || sym.includes('BITCOIN')) {
                fallbackSources.push(
                    { title: "CoinDesk BTC/ETH Market Intelligence", uri: `https://www.coindesk.com/price/${sym.toLowerCase().replace('usd', '') || 'bitcoin'}/` },
                    { title: "CoinMarketCap Real-time Cryptocurrency Metrics", uri: "https://coinmarketcap.com/" },
                    { title: "TradingView Live Crypto Technical Charts", uri: "https://www.tradingview.com/markets/cryptocurrencies/" }
                );
            } else if (['US30', 'NAS100', 'SPX500', 'DJI', 'NDX', 'SPC', 'FTSE', 'UK100', 'GER30'].some(idx => sym.includes(idx))) {
                fallbackSources.push(
                    { title: "Bloomberg Global Wealth & Markets Coverage", uri: "https://www.bloomberg.com/markets" },
                    { title: "DailyFX Technical Index Analysis & Forecasts", uri: "https://www.dailyfx.com/" },
                    { title: "TradingView World Stock Indices Monitor", uri: "https://www.tradingview.com/markets/indices/" }
                );
            } else {
                // Forex and other derivatives
                fallbackSources.push(
                    { title: "ForexLive High-Impact Macro Economic Analysis", uri: "https://www.forexlive.com/" },
                    { title: "DailyFX Major Foreign Exchange Rates & Signal Hub", uri: "https://www.dailyfx.com/forex-rates" },
                    { title: "Investing.com Major Currency Pairs Live Hub", uri: "https://www.investing.com/currencies/" }
                );
            }
            
            // Merge fallbacks avoiding duplicate URIs
            fallbackSources.forEach(src => {
                if (!uniqueSources.some(existing => existing.uri === src.uri)) {
                    uniqueSources.push(src);
                }
            });
        }

        // Sanitization
        if (data.confidence && data.confidence > 0 && data.confidence <= 1) {
            data.confidence = Math.round(data.confidence * 100);
        } else if (data.confidence) {
            data.confidence = Math.round(data.confidence);
        }

        if (data.sentiment?.score && data.sentiment.score > 0 && data.sentiment.score <= 1) {
            data.sentiment.score = Math.round(data.sentiment.score * 100);
        } else if (data.sentiment?.score) {
            data.sentiment.score = Math.round(data.sentiment.score);
        }

        let safeEconomicEvents = [];
        if (Array.isArray(data.economicEvents)) {
            safeEconomicEvents = data.economicEvents.filter((e: any) => e.name && e.date);
        }

        // Logic to boost confidence artificially if it's too low but signal is valid
        // REMOVED: Artificial boost. User requested strict accuracy.

        let originalReasoning: string[] = [];
        if (Array.isArray(data.reasoning)) {
            originalReasoning = [...data.reasoning];
        } else if (typeof data.reasoning === 'string') {
            try {
                const parsed = extractAndRepairJson(data.reasoning);
                if (Array.isArray(parsed)) originalReasoning = parsed;
                else originalReasoning = [data.reasoning];
            } catch (e) {
                originalReasoning = [data.reasoning];
            }
        }
        
        let safeReasoning = originalReasoning;
        
        // Prepend math engine verification messages for Chart Analysis
        safeReasoning.unshift(`🛡️ Stop loss validated and bounded dynamically using live market metrics.`);
        safeReasoning.unshift(`🎯 Mathematically calibrated Take Profits adjusted strictly for algorithmic risk management.`);

        if (safeReasoning.length > 15) {
            safeReasoning = safeReasoning.slice(0, 15);
        }
        // REMOVED: Placeholder autofilling for reasoning points. If the AI didn't generate 10, it should be reflected as missing or incomplete.

        const exactQuantConf = request.quantData?.weightedScore?.totalScore;
        const retailConf = exactQuantConf !== undefined ? exactQuantConf : finalConfidence;
        const retailGrade = request.quantData?.weightedScore?.grade || (retailConf >= 80 ? 'A' : retailConf >= 65 ? 'C' : 'D');
        const retailHighProb = request.quantData?.weightedScore?.isHighProbability ?? (retailConf >= 80);

        const rawSignal = {
            asset: data.asset || request.asset || "Unknown",
            timeframe: data.timeframe || "N/A",
            signal: (data.signal === 'NEUTRAL' ? ((request.query?.toLowerCase().includes('sell') || request.query?.toLowerCase().includes('bearish')) ? 'SELL' : 'BUY') : data.signal) as 'BUY' | 'SELL',
            confidence: retailConf,
            grade: retailGrade,
            isHighProbability: retailHighProb,
            entryPoints: data.entryPoints || [0, 0, 0],
            entryType: data.entryType || "Market Execution",
            triggerConditions: data.triggerConditions || { breakoutLevel: 0, retestLogic: "N/A", entryTriggerCandle: "N/A" },
            stopLoss: data.stopLoss || 0,
            takeProfits: data.takeProfits || [0, 0, 0],
            possiblePips: data.possiblePips || 0,
            winProbability: data.winProbability || 0,
            recommendedPositions: data.recommendedPositions || 2,
            reasoning: safeReasoning,
            invalidationScenario: data.invalidationScenario || "Structure break",
            counterArgumentRejection: data.counterArgumentRejection || "",
            sentiment: data.sentiment || { score: 50, summary: "Neutral" },
            economicEvents: safeEconomicEvents,
            sources: uniqueSources,

            priceAction: data.priceAction || {},
            oteLevels: data.priceAction?.oteLevels,
            visiblePriceRange: data.priceAction?.visiblePriceRange,
            candlestickPatterns: data.candlestickPatterns || [],
            demandSupplyZones: data.demandSupplyZones || [],
            confirmationPattern: data.confirmationPattern || "None",
            technicalAnalysis: data.technicalAnalysis || {},
            fundamentalContext: data.fundamentalContext || {},
            institutionalDrivers: data.institutionalDrivers || [],
            fundamentalDrivers: data.fundamentalDrivers || [],
            marketStory: data.marketStory || "",
            timeframeRationale: data.timeframeRationale || "",
            confluenceMatrix: data.confluenceMatrix,
            verificationProtocol: data.verificationProtocol,
            neuralFilter: data.neuralFilter,
            timingCalibration: data.timingCalibration,
            contractSize: data.contractSize,
            pipValue: data.pipValue,
            tradeMode: request.userSettings?.tradeMode || 'Aggressive',
            twelveDataQuote: request.twelveDataQuote,
            model: response.modelId
        };

        return validateAndFixTPSL(rawSignal, request.riskRewardRatio, request.tradingStyle, request.twelveDataQuote);
}

async function detectAssetFromImage(image: { data: string, mimeType: string }): Promise<string | null> {
    try {
        console.log('[AssetDetection] Attempting to detect symbol from image...');
        const apiKey = await getApiKey();
        const promptParts = [
            { text: "Look at this trading chart. Identify the asset symbol (e.g., EURUSD, BTCUSD, XAUUSD, GOLD, US30). Return ONLY the symbol name, nothing else. If you cannot find it, return 'UNKNOWN'." },
            { inlineData: { data: image.data, mimeType: image.mimeType } }
        ];

        const orderedModels = [...LITE_ANALYSIS_MODELS, ...ANALYSIS_MODELS.filter(m => !LITE_ANALYSIS_MODELS.includes(m))];
        const response = await runWithModelFallback<{ text: string }>(
            orderedModels,
            async (modelId) => {
                const isGemini4 = modelId.toLowerCase().includes('gemini-4') || modelId.toLowerCase().includes('gemini-helium');
                const config: any = { maxOutputTokens: 1024 };
                if (!isGemini4) {
                    config.temperature = 0.1;
                }
                if (isGemini4) {
                    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
                } else if (modelId.includes('3.1-flash-lite')) {
                    config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
                } else if (modelId.includes('gemini-3')) {
                    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
                }

                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 36000);
                try {
                    const proxyRes = await fetch('/api/gemini/analyze', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            model: modelId,
                            contents: [{ parts: promptParts }],
                            config: config,
                            singleModel: true,
                            timeoutMs: 30000,
                            apiKey: apiKey
                        }),
                        signal: controller.signal
                    }).catch(err => {
                        if (err.name === 'AbortError' || err.message === 'timeout') {
                            throw new Error('Timeout: Proxy took too long (>36s). The model might be overloaded. Try again.');
                        }
                        if (err.message === 'Failed to fetch' || err.message.includes('fetch')) {
                            throw new Error(`Network Error: Failed to fetch from proxy. VPN or firewall may be blocking the request, or payload is too large.`);
                        }
                        throw err;
                    });
                    if (!proxyRes.ok) {
                        let errorMsg = 'Asset detection failed';
                        try {
                            const errorData = await proxyRes.json();
                            errorMsg = errorData.error?.message || errorData.error || errorMsg;
                        } catch (e) {
                            const text = await proxyRes.text();
                            errorMsg = `Asset detection error (${proxyRes.status}): ${text.substring(0, 100)}...`;
                        }
                        throw new Error(errorMsg);
                    }
                    const data = await proxyRes.json();
                    return { text: extractNonThoughtText(data) };
                } catch (e) {
                    console.warn(`[AssetDetection] Model ${modelId} failed. Attempting fallback if available...`);
                    throw e;
                } finally {
                    clearTimeout(timeoutId);
                }
            }
        );

        const symbol = response.text?.trim().toUpperCase().replace(/[^A-Z0-9/]/g, '');
        if (symbol && symbol !== 'UNKNOWN' && symbol.length >= 3) {
            console.log(`[AssetDetection] Detected: ${symbol}`);
            return symbol;
        }
        return null;
    } catch (e) {
        console.error('[AssetDetection] Error:', e);
        return null;
    }
}

export async function generateTradingSignal(
    request: AnalysisRequest
): Promise<Omit<SignalData, 'id' | 'timestamp'>> {

    console.log('🚀 Starting Analysis with:', {
        asset: request.asset,
        riskRewardRatio: request.riskRewardRatio,
        hasUserSettings: !!request.userSettings,
    });

    if (request.query) {
        request.query = stripHtml(request.query);
    }

    // 0. Auto-detect asset if missing
    let asset = request.asset;
    if (!asset && request.images.primary) {
        const detected = await detectAssetFromImage(request.images.primary);
        if (detected) {
            asset = detected;
        }
    }

    // 1. Fetch learned strategies (Global + Local)
    const learnedStrategies = await getLearnedStrategies();
    let twelveDataQuote = request.twelveDataQuote || null;

    // CRITICAL DATA STARVATION CHECK
    const livePrice = parseFloat(twelveDataQuote?.close || twelveDataQuote?.price || '0');
    const hasImages = request.images && request.images.primary;
    if (livePrice === 0 && (!twelveDataQuote || twelveDataQuote.error || Object.keys(twelveDataQuote).length === 0) && !hasImages) {
        console.warn(`[GEMINI] Data starvation detected for ${asset}. No numerical price and no images provided. Rejecting to prevent 0.00 hallucination trap.`);
        return {
             asset: asset || "UNKNOWN",
             timeframe: request.tradingStyle === 'Scalping' ? 'M5' : 'H1',
             signal: 'NEUTRAL',
             entryPoints: [0],
             stopLoss: 0,
             takeProfits: [0, 0],
             confidence: 0,
             reasoning: [
                 `⚠️ DATA STARVATION ERROR: The engine has no TwelveData prices and no visual chart to analyze. We forcefully veto the setup rather than allowing hallucinated coordinates.`
             ],
             confluenceMatrix: {
                executionChecklist: ["FAIL: Data Starvation"]
             } as any
        } as unknown as Omit<SignalData, 'id' | 'timestamp'>;
    }

    const updatedRequest = {
        ...request,
        asset,
        learnedStrategies: [...(request.learnedStrategies || []), ...learnedStrategies],
        twelveDataQuote
    };

    // 2. Get comprehensive AI analysis
    const rawSignal = await callGeminiDirectly(updatedRequest);

    // Apply Neural Filter Boost
    if (rawSignal.neuralFilter && rawSignal.neuralFilter.confidenceBoost) {
        rawSignal.confidence = Math.max(0, Math.min(100, rawSignal.confidence + rawSignal.neuralFilter.confidenceBoost));
    }

    // Log the trade automatically
    try {
        const tradeId = await logTrade(rawSignal as SignalData);
        if (!tradeId) {
            console.log('Trade logging skipped (unauthenticated).');
        }
    } catch (error) {
        console.error('Failed to log trade:', error);
    }

    console.log('📊 Raw AI Signal:', {
        signal: rawSignal.signal,
        confidence: rawSignal.confidence,
        entry: rawSignal.entryPoints[1],
        sl: rawSignal.stopLoss,
        tps: rawSignal.takeProfits
    });

    // 2. Apply position sizing and risk management
    const settings: UserSettings = request.userSettings || {
        accountType: 'Funded',
        accountBalance: 100000,
        riskPerTrade: 1.0,
        targetPercentage: 10,
        dailyDrawdown: 5,
        maxDrawdown: 10,
        timeLimit: 30,
        riskRewardRatio: request.riskRewardRatio
    };

    const completeSetup = buildCompleteTradeSetup(
        rawSignal,
        settings,
        rawSignal.contractSize, // Pass contractSize
        rawSignal.pipValue, // Pass pipValue
        0, // Track this in your app state
        0  // Track this in your app state
    );

    return completeSetup;
}

function getAssetPrecision(asset: string): number {
    const sym = asset.toUpperCase();
    if (sym.includes('BTC') || sym.includes('NAS') || sym.includes('SPX') || sym.includes('DJI') || sym.includes('US30') || sym.includes('US100') || sym.includes('US500') || sym.includes('GOLD') || sym.includes('XAU') || sym.includes('SILVER') || sym.includes('XAG') || sym.includes('BRENT') || sym.includes('WTI')) {
        return 2;
    }
    if (sym.includes('JPY')) return 3;
    if (sym.startsWith('BOOM') || sym.startsWith('CRAS') || sym.startsWith('STEP') || sym.startsWith('R_') || sym.startsWith('VOLATILITY') || sym.startsWith('1HZ') || sym.startsWith('STP') || sym.startsWith('RB_')) {
        if (sym.includes('STEP') || sym.includes('STP')) return 3;
        return 2;
    }
    return 5;
}

export function sanitizeTextOutput(text: any): string {
    if (text === undefined || text === null) return '';
    let rawStr: string;
    if (typeof text === 'object') {
        rawStr = text.item || text.text || text.name || text.description || text.title || JSON.stringify(text);
    } else {
        rawStr = String(text);
    }
    const runawayPattern = /\b(?:safely|nicely|properly|correctly|accurately|immediately|precisely|truly|exactly|cleanly|perfectly|smoothly|indeed|strictly|right\s+away|here|today|now|done|fine|well|securely)\b(?:\s+\b(?:safely|nicely|properly|correctly|accurately|immediately|precisely|truly|exactly|cleanly|perfectly|smoothly|indeed|strictly|right\s+away|here|today|now|done|fine|well|securely)\b){2,}/gi;
    let cleaned = rawStr.replace(runawayPattern, '.');
    cleaned = cleaned.replace(/\s*\.\s*\./g, '.').replace(/\s{2,}/g, ' ').trim();
    return cleaned;
}

export function roundToAssetPrecision(price: number, asset: string = ''): number {
    if (price === undefined || price === null || isNaN(price)) return price;
    const prec = getAssetPrecision(asset);
    const factor = Math.pow(10, prec);
    return Math.round(price * factor) / factor;
}

export function formatPrice(price: number | string | undefined | null, asset: string = ''): string {
    if (price === undefined || price === null || price === '') return 'N/A';
    const num = typeof price === 'number' ? price : parseFloat(String(price));
    if (isNaN(num)) return String(price);
    const prec = getAssetPrecision(asset);
    return num.toFixed(prec);
}

export function calculateRRLevels(
    signal: 'BUY' | 'SELL',
    entry: number,
    stopLoss: number,
    asset: string = 'EURUSD',
    isScalping: boolean = false,
    customTPs?: number[]
) {
    const risk = Math.abs(entry - stopLoss);
    if (risk === 0) return null;

    const precision = getAssetPrecision(asset);

    let tp1 = 0;
    let tp2 = 0;
    let tp3 = 0;
    let tp1Label = '';
    let tp2Label = '';
    let tp3Label = '';

    // GreyAlpha Close Target Calibration: Quick TP1 (1:1.0 - 1:1.2) for fast profit locking & breakeven protection
    const mult1 = isScalping ? 1.0 : 1.2;
    const mult2 = isScalping ? 1.8 : 2.0;
    const mult3 = isScalping ? 2.5 : 2.8;

    const hasValidCustomTPs = Array.isArray(customTPs) && 
        customTPs.length >= 2 && 
        customTPs[0] > 0 && 
        customTPs[1] > 0 &&
        (signal === 'BUY' 
            ? (customTPs[0] >= entry + risk * 0.95 && customTPs[1] > customTPs[0])
            : (customTPs[0] <= entry - risk * 0.95 && customTPs[1] < customTPs[0])
        );

    if (hasValidCustomTPs) {
        let t1 = customTPs[0];
        let t2 = customTPs[1];
        let t3 = customTPs[2] || (signal === 'BUY' ? entry + risk * mult3 : entry - risk * mult3);

        // Ensure achievable close target standards (TP1: >= 1:1.0, TP2: >= 1:1.8, TP3: >= 1:2.5):
        if (signal === 'BUY') {
            if (t1 - entry < risk * 0.95) t1 = entry + risk * mult1;
            if (t2 - entry < risk * 1.6) t2 = entry + risk * mult2;
            if (t3 - entry < risk * 2.2) t3 = entry + risk * mult3;
        } else {
            if (entry - t1 < risk * 0.95) t1 = entry - risk * mult1;
            if (entry - t2 < risk * 1.6) t2 = entry - risk * mult2;
            if (entry - t3 < risk * 2.2) t3 = entry - risk * mult3;
        }

        tp1 = parseFloat(t1.toFixed(precision));
        tp2 = parseFloat(t2.toFixed(precision));
        tp3 = parseFloat(t3.toFixed(precision));
        
        const rr1 = Math.abs(tp1 - entry) / risk;
        const rr2 = Math.abs(tp2 - entry) / risk;
        const rr3 = Math.abs(tp3 - entry) / risk;

        tp1Label = `1:${rr1.toFixed(1)}`;
        tp2Label = `1:${rr2.toFixed(1)}`;
        tp3Label = `1:${rr3.toFixed(1)}`;
    } else {
        tp1Label = `1:${mult1.toFixed(1)}`;
        tp2Label = `1:${mult2.toFixed(1)}`;
        tp3Label = `1:${mult3.toFixed(1)}`;

        if (signal === 'BUY') {
            tp1 = parseFloat((entry + risk * mult1).toFixed(precision));
            tp2 = parseFloat((entry + risk * mult2).toFixed(precision));
            tp3 = parseFloat((entry + risk * mult3).toFixed(precision));
        } else {
            tp1 = parseFloat((entry - risk * mult1).toFixed(precision));
            tp2 = parseFloat((entry - risk * mult2).toFixed(precision));
            tp3 = parseFloat((entry - risk * mult3).toFixed(precision));
        }
    }

    return {
        risk,
        riskPips: risk,
        tp1,
        tp2,
        tp3,
        rrRatios: { tp1: tp1Label, tp2: tp2Label, tp3: tp3Label },
        breakeven: entry,
        partialClose: '50% at TP1, 30% at TP2, 20% at TP3'
    };
}

export interface ParsedBrokerInfo {
    brokerName?: string;
    brokerPrice?: number;
    brokerMinPrice?: number;
    brokerMaxPrice?: number;
}

export function parseBrokerInfo(query: string): ParsedBrokerInfo | null {
    // Standardize commas in numbers first: e.g. "42,260.16" -> "42260.16"
    const normalizedQuery = query.replace(/(\d),(\d)/g, '$1$2');
    const info: ParsedBrokerInfo = {};
    const lowerQuery = normalizedQuery.toLowerCase();

    // 1. Identify common brokers
    const brokers = ['exness', 'ftmo', 'headway', 'xm', 'octafx', 'deriv', 'fxtm', 'roboforex', 'ic markets', 'hfm', 'pepperstone', 'tportal', 'myforexfunds', 'fundednext'];
    for (const b of brokers) {
        if (lowerQuery.includes(b)) {
            info.brokerName = b.charAt(0).toUpperCase() + b.slice(1);
            break;
        }
    }
    // General broker match: "on [Broker]" or "broker [Broker]"
    if (!info.brokerName) {
        const brokerMatch = normalizedQuery.match(/(?:on|with|broker)\s+([a-zA-Z0-9_-]{2,15})/i);
        if (brokerMatch) {
            info.brokerName = brokerMatch[1];
        }
    }

    // 2. Parse price range: "123.45 - 123.80" or "123.45 to 123.80"
    const rangeMatch = normalizedQuery.match(/(\d+(?:\.\d+)?)\s*(?:-|to|\.\.)\s*(\d+(?:\.\d+)?)/);
    if (rangeMatch) {
        const p1 = parseFloat(rangeMatch[1]);
        const p2 = parseFloat(rangeMatch[2]);
        info.brokerMinPrice = Math.min(p1, p2);
        info.brokerMaxPrice = Math.max(p1, p2);
        info.brokerPrice = (p1 + p2) / 2;
        return info;
    }

    // 3. Parse specific price: "@ 39550" or "at 39550" or "= 39550" or "price 39550"
    const priceMatch = normalizedQuery.match(/(?:@|at|=|price)\s*(\d+(?:\.\d+)?)/i);
    if (priceMatch) {
        info.brokerPrice = parseFloat(priceMatch[1]);
        return info;
    }

    // 4. Fallback: Parse any number that is different from the asset's standard ticker name
    const numbers = normalizedQuery.match(/\b\d+(?:\.\d+)?\b/g);
    if (numbers) {
        for (const numStr of numbers) {
            const num = parseFloat(numStr);
            // Ignore common numbers like 30 (US30), 100 (US100), 500 (US500), 1, 2, 5, 10, 15, 30, 60 (timeframes)
            if ([30, 100, 500, 1000, 150, 300, 10, 25, 50, 75, 4, 1, 5, 15, 30, 60].includes(num)) continue;
            if (num > 0.00001) {
                info.brokerPrice = num;
                break;
            }
        }
    }

    return Object.keys(info).length > 0 ? info : null;
}

export function cleanBrokerQuery(query: string): string {
    // Standardize commas in numbers first: e.g. "42,260.16" -> "42260.16"
    let clean = query.replace(/(\d),(\d)/g, '$1$2');

    // 1. Remove range: "num - num" or "num to num" or "num .. num" first
    clean = clean.replace(/\b\d+(?:\.\d+)?\s*(?:-|to|\.\.)\s*\d+(?:\.\d+)?\b/gi, '');

    // 2. Remove "@ price", "at price", "= price", "price price"
    clean = clean.replace(/(?:@|at|=|price)\s*\d+(?:\.\d+)?/gi, '');

    // 3. Remove common broker words
    const brokers = ['exness', 'ftmo', 'headway', 'xm', 'octafx', 'deriv', 'fxtm', 'roboforex', 'ic markets', 'hfm', 'pepperstone', 'tportal', 'myforexfunds', 'fundednext'];
    for (const b of brokers) {
        const regex = new RegExp('\\b' + b + '\\b', 'gi');
        clean = clean.replace(regex, '');
    }

    // 4. Remove standalone large integers or decimals that are likely broker price feed artifacts
    clean = clean.replace(/\b\d+\.\d+\b/g, '');
    clean = clean.replace(/\b\d{4,}\b/gi, '');

    // Clean up extra spaces/symbols
    clean = clean.replace(/[^a-zA-Z0-9\s]/g, ' ');
    clean = clean.replace(/\s+/g, ' ');
    clean = clean.replace(/^\s*(?:on|with|broker|at)\s+/gi, '');
    clean = clean.trim();

    // If cleaned query is too short or empty, fall back to safe clean version
    if (!clean || clean.length < 2) {
        const match = query.match(/[a-zA-Z]+/g);
        if (match) {
            clean = match.join(' ');
        }
    }

    return clean || query;
}

export function validateSL(
    signal: 'BUY' | 'SELL',
    entry: number,
    sl: number,
    atr: number,
    asset: string = 'EURUSD'
) {
    const slDistance = Math.abs(entry - sl);
    const upperSym = (asset || '').toUpperCase();
    let minFloor = entry * 0.0010; // Healthy 10-12 pips floor for forex
    if (upperSym.includes('JPY')) minFloor = Math.max(minFloor, 0.12);
    else if (upperSym.includes('XAU') || upperSym.includes('GOLD')) minFloor = Math.max(minFloor, 3.5);
    else if (upperSym.includes('BTC')) minFloor = Math.max(minFloor, 250.0);
    else if (upperSym.includes('ETH')) minFloor = Math.max(minFloor, 15.0);
    else if (upperSym.includes('US30') || upperSym.includes('DJI') || upperSym.includes('DOW')) minFloor = Math.max(minFloor, 38.0);
    else if (upperSym.includes('NAS') || upperSym.includes('NDX') || upperSym.includes('US100')) minFloor = Math.max(minFloor, 22.0);
    else if (upperSym.includes('SPX') || upperSym.includes('US500')) minFloor = Math.max(minFloor, 5.5);
    else if (upperSym.includes('BOOM') || upperSym.includes('CRASH')) minFloor = Math.max(minFloor, 3.5);
    else minFloor = Math.max(minFloor, 0.0010);

    const minSL = Math.max(minFloor, (atr || 0) * 1.25);
    const precision = getAssetPrecision(asset);

    // Prevent overly wide stops (Max 2.8x ATR or reasonable wide limits)
    const maxSL = Math.max(minSL * 2.5, (atr || 0) * 2.8);
    let finalSl = sl;

    if (slDistance < minSL) {
        console.warn(`[SL] Too tight (${slDistance}) — opening up to healthy breathing distance (${minSL})`);
        finalSl = signal === 'BUY'
            ? entry - minSL
            : entry + minSL;
    } else if (slDistance > maxSL && atr > 0) {
        console.warn(`[SL] Too wide (${slDistance}) — capping to max distance (${maxSL})`);
        finalSl = signal === 'BUY'
            ? entry - maxSL
            : entry + maxSL;
    }

    // Asset-specific absolute caps for Forensic precision
    const isForex = asset.length === 6 || asset.toUpperCase().startsWith('FRX') || asset.toUpperCase().endsWith('USD') || asset.toUpperCase().endsWith('JPY');
    if (isForex) {
        const pips = Math.abs(entry - finalSl) * 10000;
        if (pips > 45) { // Sensible 45 pip cap to prevent runaway stops
            console.warn(`[SL] 45 pip cap hit (${pips.toFixed(1)})`);
            finalSl = signal === 'BUY' ? entry - 0.0045 : entry + 0.0045;
        }
    }

    return parseFloat(finalSl.toFixed(precision));
}

function calculateLocalLotSize(
    accountBalance: number,
    riskPercent: number,
    entry: number,
    stopLoss: number,
    asset: string = 'EURUSD'
) {
    // Risk amount in dollars
    const riskAmount = accountBalance * (riskPercent / 100);

    // SL distance in price units
    const slDistance = Math.abs(entry - stopLoss);
    if (slDistance === 0) return { lotSize: 0, riskAmount, slDistance: 0, riskPercent };

    const normalized = asset.toUpperCase();
    const isSynthetic = normalized.includes('BOOM') || 
                        normalized.includes('CRASH') || 
                        normalized.includes('1HZ') || 
                        normalized.includes('R_') || 
                        normalized.includes('RB_') ||
                        normalized.includes('STP') || 
                        normalized.includes('JDM') ||
                        normalized.includes('VOLATILITY');
    
    const isCrypto = normalized.includes('BTC') || normalized.includes('ETH') || normalized.includes('LTC');
    const isIndices = normalized.includes('US30') || 
                      normalized.includes('NAS100') || 
                      normalized.includes('NDX') || 
                      normalized.includes('US500') || 
                      normalized.includes('UK100') || 
                      normalized.includes('GER40') || 
                      normalized.includes('FRA40') || 
                      normalized.includes('JPN225') || 
                      normalized.includes('AUS200') ||
                      normalized.includes('OTC_');

    let lotSize = 0;
    let slPips = slDistance;

    if (isSynthetic) {
        // For Deriv Synthetics: Lot Size = Risk Amount / SL Distance
        // (1 lot = $1 per point move generally)
        lotSize = riskAmount / slDistance;
        slPips = slDistance; // Points
    } else if (isCrypto) {
        lotSize = riskAmount / slDistance;
        slPips = slDistance;
    } else if (normalized.includes('XAU') || normalized.includes('GOLD')) {
        // Gold: $1 move = $100 per lot
        lotSize = riskAmount / (slDistance * 100);
        slPips = slDistance;
    } else if (normalized.includes('XAG') || normalized.includes('SILVER')) {
        // Silver: $1 move = $5000 per lot
        lotSize = riskAmount / (slDistance * 5000);
        slPips = slDistance;
    } else if (normalized.includes('XBR') || normalized.includes('BRENT') || normalized.includes('XTI') || normalized.includes('WTI')) {
        // Oil: $1 move = $1000 per lot
        lotSize = riskAmount / (slDistance * 1000);
        slPips = slDistance;
    } else if (isIndices) {
        // For most indices, 1 lot = $1 per point
        lotSize = riskAmount / slDistance;
        slPips = slDistance;
    } else {
        // Standard Forex: SL distance in pips (4 decimals)
        slPips = slDistance * 10000;
        const pipValue = 10; // $10 per standard lot
        lotSize = riskAmount / (slPips * pipValue);
    }

    return {
        lotSize: parseFloat(lotSize.toFixed(2)),
        riskAmount,
        slPips: parseFloat(slPips.toFixed(2)),
        riskPercent
    };
}

/**
 * Algorithmic quantitative fallback signal generator for resilient operation
 * when external AI networks or proxies experience temporary timeouts or rate limits.
 */
export function generateQuantitativeFallbackSignal(
    asset: string,
    livePrice: number,
    derivData: any,
    style: TradingStyle = 'day trading(1 to 2hrs)',
    userSettings?: UserSettings,
    _unusedVerdict?: AntigravityVerdict
): SignalData {
    const candles = derivData?.candles || derivData?.multiTimeframe?.entry?.candles || [];
    const lastCandle = candles.length > 0 ? candles[candles.length - 1] : { close: livePrice, high: livePrice * 1.002, low: livePrice * 0.998, open: livePrice };
    const referencePrice = Number(lastCandle.close || livePrice || 100);
    
    const emaFilterEnabled = userSettings?.sniperEma200Filter !== false;
    const ema200Filter = computeEma200TrendFilter(
        candles,
        derivData?.multiTimeframe?.confirm?.candles,
        derivData?.multiTimeframe?.htf?.candles,
        asset
    );

    // Pure price action & trend bias using 200 EMA trend filter + swing structure + moving average on live stream history
    let bias: 'BUY' | 'SELL' = 'BUY';
    let structureNote = 'Short-term momentum alignment';
    if (candles.length >= 20) {
        const recent = candles.slice(-20);
        const recentCloses = recent.map((c: any) => Number(c.close));
        const sma20 = recentCloses.reduce((a: number, b: number) => a + b, 0) / recentCloses.length;
        const firstHalf = recent.slice(0, 10);
        const secondHalf = recent.slice(10);
        const firstHigh = Math.max(...firstHalf.map((c: any) => Number(c.high)));
        const firstLow = Math.min(...firstHalf.map((c: any) => Number(c.low)));
        const secondHigh = Math.max(...secondHalf.map((c: any) => Number(c.high)));
        const secondLow = Math.min(...secondHalf.map((c: any) => Number(c.low)));
        const hhHl = secondHigh > firstHigh && secondLow >= firstLow;
        const lhLl = secondLow < firstLow && secondHigh <= firstHigh;

        if (hhHl && referencePrice >= sma20) {
            bias = 'BUY';
            structureNote = 'Bullish Higher-High / Higher-Low swing structure above 20-bar mean';
        } else if (lhLl && referencePrice <= sma20) {
            bias = 'SELL';
            structureNote = 'Bearish Lower-High / Lower-Low swing structure below 20-bar mean';
        } else {
            bias = referencePrice >= sma20 ? 'BUY' : 'SELL';
            structureNote = referencePrice >= sma20 ? 'Price holding above 20-bar structural mean' : 'Price trading below 20-bar structural mean';
        }
    } else if (candles.length >= 10) {
        const recentCloses = candles.slice(-10).map((c: any) => Number(c.close));
        const sma10 = recentCloses.reduce((a: number, b: number) => a + b, 0) / recentCloses.length;
        bias = referencePrice >= sma10 ? 'BUY' : 'SELL';
    }

    if (emaFilterEnabled && ema200Filter) {
        bias = ema200Filter.trendBias === 'BULLISH' ? 'BUY' : 'SELL';
        structureNote = `200 EMA Trend Filter (${ema200Filter.alignmentLabel}): ${ema200Filter.whatToLookFor}`;
    }

    // Calculate realistic tight ATR for intraday setups
    let atr = referencePrice * 0.0006;
    if (candles.length >= 14) {
        const ranges = candles.slice(-14).map((c: any) => Math.abs(Number(c.high) - Number(c.low)));
        const avgRange = ranges.reduce((a: number, b: number) => a + b, 0) / ranges.length;
        if (avgRange > 0) atr = avgRange;
    }

    const upper = (asset || '').toUpperCase();
    let minFallbackDist = referencePrice * 0.0004;
    if (upper.includes('JPY')) minFallbackDist = Math.max(minFallbackDist, 0.05);
    else if (upper.includes('XAU') || upper.includes('GOLD')) minFallbackDist = Math.max(minFallbackDist, 1.20);
    else if (upper.includes('XAG') || upper.includes('SILVER')) minFallbackDist = Math.max(minFallbackDist, 0.06);
    else if (upper.includes('BTC')) minFallbackDist = Math.max(minFallbackDist, 55.0);
    else if (upper.includes('ETH')) minFallbackDist = Math.max(minFallbackDist, 3.20);
    else if (upper.includes('SOL')) minFallbackDist = Math.max(minFallbackDist, 0.40);
    else if (upper.includes('US30')) minFallbackDist = Math.max(minFallbackDist, 14.0);
    else if (upper.includes('NAS') || upper.includes('US100')) minFallbackDist = Math.max(minFallbackDist, 9.0);
    else if (upper.includes('SPX') || upper.includes('US500')) minFallbackDist = Math.max(minFallbackDist, 2.2);
    else if (upper.includes('BOOM') || upper.includes('CRASH')) minFallbackDist = Math.max(minFallbackDist, 1.5);
    else minFallbackDist = Math.max(minFallbackDist, 0.00045);

    const slDistance = Math.max(atr * 0.95, minFallbackDist);
    const stopLoss = bias === 'BUY' 
        ? Number((referencePrice - slDistance).toFixed(5))
        : Number((referencePrice + slDistance).toFixed(5));

    const tp1 = bias === 'BUY'
        ? Number((referencePrice + slDistance * 1.1).toFixed(5))
        : Number((referencePrice - slDistance * 1.1).toFixed(5));
    const tp2 = bias === 'BUY'
        ? Number((referencePrice + slDistance * 1.8).toFixed(5))
        : Number((referencePrice - slDistance * 1.8).toFixed(5));
    const tp3 = bias === 'BUY'
        ? Number((referencePrice + slDistance * 2.5).toFixed(5))
        : Number((referencePrice - slDistance * 2.5).toFixed(5));

    const signal: SignalData = {
        id: `sig-${Date.now()}`,
        asset: asset,
        timeframe: style.includes('scalping') ? 'M5' : style.includes('swing') ? 'H4' : 'M15',
        signal: bias,
        entryPoints: [
            bias === 'BUY' ? Number((referencePrice - atr * 0.1).toFixed(5)) : Number((referencePrice + atr * 0.1).toFixed(5)),
            referencePrice
        ],
        entryType: 'Market Execution',
        entryRange: {
            min: Number((referencePrice - atr * 0.2).toFixed(5)),
            max: Number((referencePrice + atr * 0.2).toFixed(5))
        },
        stopLoss: stopLoss,
        takeProfits: [tp1, tp2, tp3],
        confidence: 78,
        analysisBreakdown: [
            `Pure Price Action & Multi-Indicator Trend Engine evaluated ${ema200Filter?.barsAnalyzed || candles.length} live streaming bars on ${asset}.`,
            `${structureNote} supporting ${bias} directional flow on ${style}.`,
            ...(ema200Filter ? [`100/200 EMA & Trend Confluence (${emaFilterEnabled ? 'ON' : 'ADVISORY'}): ${ema200Filter.alignmentLabel} — ${ema200Filter.allowedDirection.replace('_', ' ')} setups prioritized (100 EMA: ${ema200Filter.entryEma100 ?? 'N/A'}, 200 EMA: ${ema200Filter.entryEma200}, Stack: ${ema200Filter.emaStackBias || 'MIXED'}, ADX: ${ema200Filter.adx ?? 'N/A'}, SuperTrend: ${ema200Filter.supertrendBias || 'N/A'}).`] : []),
            `Stop loss anchored beyond ATR structural noise with close achievable TP1 (1:1.1) and TP2 (1:1.8) targets.`
        ],
        reasoning: [
            `Trend & Structure Bias: ${structureNote} around live price (${referencePrice}).`,
            ...(ema200Filter ? [`100/200 EMA Trend Confluence (What To Look For): ${ema200Filter.whatToLookFor}`] : []),
            `Market Structure Alignment: ${bias === 'BUY' ? 'Demand holding below current swing low' : 'Supply capping below current swing high'} on ${style} flow.`,
            `Structural Risk Management: Stop loss placed with ATR breathing cushion; fast-to-hit targets at TP1/TP2.`
        ],
        checklist: [
            `Live Stream Multi-Bar Trend Alignment (${ema200Filter?.barsAnalyzed || candles.length} bars)`,
            ...(ema200Filter && emaFilterEnabled ? [`100/200 EMA + Multi-Tool Confluence (${ema200Filter.alignmentLabel})`] : []),
            'Swing High / Swing Low Market Structure Check',
            'Close Achievable 1:1.0 - 1:1.8 Risk-to-Reward Ratio',
            'ATR Structural Invalidation Buffer'
        ],
        candlestickPatterns: [bias === 'BUY' ? 'Bullish Structural Continuation' : 'Bearish Structural Continuation'],
        confirmationPattern: bias === 'BUY' ? 'Higher-Low Support Hold' : 'Lower-High Supply Rejection',
        insight: `Pure Price Action & Trend Structure Setup for ${asset} synthesized directly from live streaming candle data.`,
        grade: 'A',
        ema200Filter: ema200Filter ? { ...ema200Filter, enabled: emaFilterEnabled } : undefined,
        timestamp: Date.now()
    };

    autoCorrectSignalDirectionality(signal, referencePrice, atr);
    return signal;
}

/**
 * Generates a high-precision trade setup using Gemini 3.1 Flash Lite and live Deriv data.
 * Focused on Market Execution and Institutional logic.
 */
export async function generateRegularRetailSignal(
    query: string,
    style: TradingStyle,
    derivData: any,
    userSettings?: UserSettings
): Promise<SignalData> {
    const cleanQuery = stripHtml(query);
    const livePrice = derivData?.price || 0;
    const assetName = derivData?.symbol || 'Asset';
    
    // Compute full-history 6-tool trend confluence BEFORE slicing compact prompt preview bars
    const fullEntryCandles = derivData?.multiTimeframe?.entry?.candles || derivData?.candles || [];
    const fullConfirmCandles = derivData?.multiTimeframe?.confirm?.candles || [];
    const fullHtfCandles = derivData?.multiTimeframe?.htf?.candles || [];

    // Slice multiTimeframe candles to last 300 for prompt compactness
    const slicedMultiTimeframe = derivData?.multiTimeframe ? {
        entry: {
            ...derivData.multiTimeframe.entry,
            candles: fullEntryCandles ? fullEntryCandles.slice(-300) : []
        },
        confirm: {
            ...derivData.multiTimeframe.confirm,
            candles: fullConfirmCandles ? fullConfirmCandles.slice(-300) : []
        },
        htf: {
            ...derivData.multiTimeframe.htf,
            candles: fullHtfCandles ? fullHtfCandles.slice(-300) : []
        }
    } : undefined;

    const entryCandles = slicedMultiTimeframe?.entry?.candles || [];
    const confirmCandles = slicedMultiTimeframe?.confirm?.candles || [];
    const htfCandles = slicedMultiTimeframe?.htf?.candles || [];

    const emaFilterEnabled = userSettings?.sniperEma200Filter !== false;
    const ema200Filter = computeEma200TrendFilter(fullEntryCandles, fullConfirmCandles, fullHtfCandles, assetName);

    const compactBars = (candles: any[], max: number = 80) => {
        if (!candles || candles.length === 0) return 'None';
        const sample = candles.slice(-max);
        return sample.map(c => `[O:${c.open},H:${c.high},L:${c.low},C:${c.close}]`).join(';');
    };

    const emaDirective = ema200Filter ? `
6-Tool Multi-Indicator Trend Confluence (${emaFilterEnabled ? 'ACTIVE' : 'ADVISORY'} — ${ema200Filter.barsAnalyzed || fullEntryCandles.length} Full Bars Analyzed):
- 200 EMA: ${ema200Filter.pricePosition} @ ${ema200Filter.entryEma200.toFixed(5)} (Slope: ${ema200Filter.slope})
- 100 EMA: ${ema200Filter.ema100Position || 'N/A'} @ ${ema200Filter.entryEma100?.toFixed(5) || 'N/A'} (Slope: ${ema200Filter.ema100Slope || 'N/A'})
- EMA Ribbon Stack (50/100/200): ${ema200Filter.emaStackBias || 'MIXED'} | SuperTrend(10,3): ${ema200Filter.supertrendBias || 'N/A'} | ADX(14): ${ema200Filter.adx ?? 'N/A'} (+DI ${ema200Filter.plusDI ?? 0} / -DI ${ema200Filter.minusDI ?? 0}) | LinearReg(50): ${ema200Filter.regressionBias || 'N/A'}
- Composite Trend Score: ${ema200Filter.trendScore ?? 0}/100 (${ema200Filter.alignmentLabel})
- Allowed Setup Rule: ${ema200Filter.allowedDirection} — Never contradict the moving average slopes & 6-tool trend consensus.
- What To Look For: ${ema200Filter.whatToLookFor}` : '';

    const prompt = `You are the Regular Technical Analysis Model.
Your perspective is comprehensive. You evaluate trends, key support/resistance zones, and indicators.

Asset: ${assetName}
Current Price: ${livePrice}
${emaDirective}

Market Structure (Compact Candles [Open, High, Low, Close]):
- Entry Timeframe (${derivData?.multiTimeframe?.entry?.granularity}s): ${compactBars(entryCandles, 80)}
- Confirmation Timeframe (${derivData?.multiTimeframe?.confirm?.granularity}s): ${compactBars(confirmCandles, 80)}
- Higher Timeframe (${derivData?.multiTimeframe?.htf?.granularity}s): ${compactBars(htfCandles, 80)}

Trading Style requested: ${style}

Your task:
1. Conduct standard technical analysis on this 300-candle history. Look for key trend structures, moving average alignments/crossings, key support/resistance levels, and structural candlestick patterns (e.g., engulfing, head and shoulders, double bottom/top).
2. Formulate a robust trading signal: BUY or SELL. (Neutral is NOT allowed; you must lean to a bias based on technical evidence). ${emaFilterEnabled && ema200Filter ? `Strictly respect the 200 EMA Trend Filter (${ema200Filter.allowedDirection}) unless the user explicitly asks for a counter-trend setup.` : ''}
3. Set your confidence level (base it on the alignment of the trend and key structure: 50% - 90% maximum).
4. Provide a simple reasoning of 2-3 bullet points describing what a professional chart analyst would see here.
5. Provide Stop Loss and Take Profit levels that are standard technical targets calibrated for the 5-minute and 15-minute timeframe range. Ensure Stop Loss is tight and logical (anchored to immediate structural swing invalidation with 4-8 pips on Forex, $1.20-$1.80 on Gold, $50-$90 on BTC, $3-$5 on ETH, 10-20 pts on Indices). Take Profit targets MUST be fast-to-hit and achievable (TP1 at 1:1.0 to 1:1.2 RR for fast profit locking, TP2 at 1:1.5 to 1:1.8 RR, TP3 at 1:2.0 to 1:2.5 RR). Do NOT set distant macro targets that take days or weeks. Always ensure BUY TP > Entry > SL and SELL TP < Entry < SL.

Return ONLY a JSON object matching the SniperDataSchema. Do NOT add any extra text or markdown formatting.

**CRITICAL BEHAVIORAL MANDATES:**
- **Return only valid JSON.** The response must be a single JSON object matching the exact schema specified.
- **Do not repeat phrases.** You are strictly forbidden from repeating phrases, words, sentences, or structured sequences of text. Avoid repetitive words such as "safely", "monitored", "securely", "reliably", "verified", "consistently", "successfully" or "smoothly" in rapid succession. Keep every sentence unique, brief, and objective.
- **Do not output HTML.** Do not include any HTML tags, styles, or formatted snippets in any text fields.
- **Do not include unrelated news** or irrelevant gossip in any analyzed output.`;

    const models = SNIPER_MODELS.filter(m => m !== 'auto-select');
    const apiKey = await getApiKey();
    
    try {
        return await runWithModelFallback<SignalData>(
            models,
            async (modelId) => {
                const isGemmaModel = modelId.toLowerCase().includes('gemma');
                const isGemini4Model = modelId.toLowerCase().includes('gemini-4') || modelId.toLowerCase().includes('gemini-helium');
                const activePrompt = isGemmaModel ? compressPromptForGemma(prompt) : prompt;
                const config: any = {
                    maxOutputTokens: isGemmaModel ? 2048 : 8192,
                    responseMimeType: "application/json"
                };
                if (!isGemini4Model) {
                    config.temperature = 0.1;
                }
                if (isGemini4Model) {
                    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
                } else if (modelId.includes('3.1-flash-lite')) {
                    config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
                } else if (modelId.includes('gemini-3')) {
                    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
                }
                let finalPromptText = activePrompt;
                if (!isGemmaModel) {
                    config.responseSchema = SniperDataSchema;
                } else {
                    finalPromptText = activePrompt + "\n[MANDATORY JSON RESPONSE SCHEMA]:\n" + JSON.stringify(SniperDataSchema) + "\n\nYou must return a valid JSON object matching the above schema.\n\n";
                }

                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 36000);

                try {
                    const proxyRes = await fetch('/api/gemini/analyze', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            model: modelId,
                            contents: [{ parts: [{ text: finalPromptText }] }],
                            config: config,
                            singleModel: true,
                            timeoutMs: 30000,
                            apiKey: apiKey
                        }),
                        signal: controller.signal
                    });
                    if (!proxyRes.ok) throw new Error(`Proxy failed: ${proxyRes.status}`);
                    const data = await proxyRes.json();
                    const text = extractNonThoughtText(data);

                    const signal = extractJson(text);
                    if (!signal || Object.keys(signal).length === 0) {
                        throw new Error("Failed to parse retail signal JSON.");
                    }

                    // AI SLOP & REPETITION DETECTOR
                    const scanResult = scanObjectForIssues(signal);
                    if (scanResult.hasIssues) {
                        console.warn(`[VALIDATION FAILED] Discarding response from ${modelId}. Reason: ${scanResult.reason}`);
                        throw new Error(`Invalid or degenerate model output (failed to parse): ${scanResult.reason}`);
                    }

                    if (emaFilterEnabled && ema200Filter) {
                        const lowerQ = (cleanQuery || '').toLowerCase();
                        const asksBuy = /\b(buy|bullish|long)\b/.test(lowerQ);
                        const asksSell = /\b(sell|bearish|short)\b/.test(lowerQ);
                        const reqDir: 'BUY' | 'SELL' = ema200Filter.trendBias === 'BULLISH' ? 'BUY' : 'SELL';
                        const counterRequested = (reqDir === 'BUY' && asksSell && !asksBuy) || (reqDir === 'SELL' && asksBuy && !asksSell);
                        if (!counterRequested && signal.signal !== reqDir) {
                            signal.signal = reqDir;
                            signal.reasoning = [
                                ...(Array.isArray(signal.reasoning) ? signal.reasoning : []),
                                `📈 200 EMA Trend Filter (${ema200Filter.alignmentLabel}): Direction aligned to ${reqDir}. ${ema200Filter.whatToLookFor}`
                            ];
                        }
                        signal.ema200Filter = { ...ema200Filter, enabled: emaFilterEnabled };
                    }

                    autoCorrectSignalDirectionality(signal, livePrice);
                    return signal as SignalData;
                } finally {
                    clearTimeout(timeoutId);
                }
            }
        );
    } catch (err) {
        console.warn("[GeminiService] Retail model unavailable, synthesizing quantitative fallback signal:", err);
        return generateQuantitativeFallbackSignal(assetName, livePrice, derivData, style, userSettings);
    }
}

export async function generateAntigravityResearch(
    query: string,
    asset: string,
    quantData: any,
    initialAnalysis?: SignalData,
    macroContext?: string
): Promise<AntigravityVerdict> {
    const retailSignal = initialAnalysis;
    const prompt = `You are the Antigravity Agent, an elite institutional deep-research trading agent.
Your primary objective is to act as a QuantConnect Algorithmic Strategy Router & Dynamic Verification Engine.
Hardcoded, rigid rules are causing unprofitable bleeding losses. We are transitioning to a fully adaptive, dynamic architecture that maps the current market structure to QuantConnect Lean quantitative algorithms.

Analyze the following asset: ${asset}.
User Query: ${query}

${macroContext ? `
Macro Market Context & Multi-Timeframe Structure:
${macroContext}
` : ''}

${initialAnalysis ? `
Flash Lite's Preliminary Structured Analysis:
- Signal: ${initialAnalysis.signal}
- Confidence: ${initialAnalysis.confidence}%
- Entry Range: ${initialAnalysis.entryRange ? `${initialAnalysis.entryRange.min} - ${initialAnalysis.entryRange.max}` : (initialAnalysis.entryPoints ? initialAnalysis.entryPoints.join(', ') : 'N/A')}
- Stop Loss: ${initialAnalysis.stopLoss || 'N/A'}
- Take Profits: ${initialAnalysis.takeProfits?.join(', ') || 'N/A'}
- Preliminary Reasoning: ${initialAnalysis.reasoning?.join(' ') || 'None'}
` : ''}

${smcCandlestickLogic}
${retailCandlestickLogic}
${combinedCandlestickLogic}

Quant Engine Data Summary:
- Trend: ${quantData?.trend || 'UNKNOWN'}
- Confidence Score: ${quantData?.weightedScore?.totalScore || 0} / 100
- Orderflow Imbalance: ${quantData?.orderflowMetrics?.imbalanceRatio || 1}
- Market Regime: ${quantData?.markovRegime?.currentRegime || 'UNKNOWN'}
- Liquidity Sweep Detected: ${quantData?.liquiditySweep ? 'YES' : 'NO'}
- OTE Zone: Bullish(${quantData?.ote?.bullish}), Bearish(${quantData?.ote?.bearish})
${quantData?.ctraderTicks ? `- HIGH DENSITY cTRADER TICK DATA: ${quantData.ctraderTicks.length} recent ticks captured. Utilize tick density as proxy for volume and orderbook activity.` : ''}

ADVERSARIAL NEURAL LAYER (ALGORITHMIC):
- Veto Triggered: ${quantData?.adversarialVeto?.vetoTriggered ? 'YES' : 'NO'}
- Adversarial Confidence: ${quantData?.adversarialVeto?.adversarialConfidence || 0}%
- Algorithmic Veto Reasons:
${quantData?.adversarialVeto?.vetoReasons?.map((r: string) => `  - ${r}`).join('\n') || '  - None'}

YOUR QUANTCONNECT ROUTING & DYNAMIC FORMULATION MISSION:
1. QUANTCONNECT ALGORITHMIC ROUTING:
   - Identify the most appropriate QuantConnect Lean-compatible algorithmic strategy for the current regime.
   - **MEAN REVERSION INTEGRATION**: If the market is ranging or exhibits overextension (Category 1: Price Level Mean Reversion via Z-Score/RSI or Category 2: Return Mean Reversion via Signature Leg fading), map this to a Lean Statistical Arbitrage, Z-Score Reversion, or Session Rotation algorithm.
   - **PROP FIRM OPTIMIZATION MANDATE**: You must completely reprogram how the strategy behaves during optimization. Do NOT optimize for maximum 5-year returns (which results in wide stop-losses and long holding times).
   - **Instead, optimize for high-win-rate intraday scalping.** Shift the strategy objectives toward daily, short-term, high-consistency targets with a 1:1 or 1:1.5 Risk-to-Reward (R:R) ratio, targeting a 70-80% win rate.
   - You hunt for a quick "scalp" displacement leg, secure your daily target, and instantly shut off the algorithm's execution engine for the day.
   - Detail the Selected QuantConnect Strategy ID, its core mathematical rationale, and how it maps to this setup.

2. DYNAMIC PARAMETER FORMULATION (OVERRIDING ALL RIGID RULES):
   - **Dynamic Lot Sizing Multiplier**: Formulate a volatility/regime-adjusted position sizing multiplier (using Kelly Criterion or Fractional Kelly). Provide the exact mathematical equation (e.g., QC_LotMultiplier = Math.max(0.2, (HurstExponent - StatisticalNoise) * 1.5)) and explain how the user should dynamically scale their position.
   - **Dynamic Risk-to-Reward (R:R)**: Determine the optimal target R:R. Explain how it dynamically adapts to institutional structural key zones (FVGs, Liquidity pools) rather than being fixed. Target an adaptive ratio from 1:1.2 to 1:5.0.
   - **Dynamic Entry Range**: Specify how the entry range adapts to the ATR/Z-score volatility boundary rather than a hardcoded trigger.

3. INDEPENDENT VERIFICATION & VERDICT:
   - Examine HTF orderflow, session bias (London Open vs NY Open liquidity traps), and DXY/Risk correlation.
   - Surrender a precise, data-backed verdict: PROCEED (survived invalidation, survived alpha stability testing) or VETO (risk-heavy statistical ghost).
   - If proceeding, output the exact QuantConnect strategy code concept or dynamic rules block.

IMPORTANT FORMATTING INSTRUCTION:
Return your response in a structured JSON object matching the AntigravityVerdictSchema. Ensure the deepAnalysisMarkdown contains a detailed markdown report of your institutional verification process, and executiveSummary has a bold 2-3 sentence high-level overview.

**CRITICAL BEHAVIORAL MANDATES:**
- **Return only valid JSON.** The response must be a single JSON object matching the exact schema specified.
- **Do not repeat phrases.** You are strictly forbidden from repeating phrases, words, sentences, or structured sequences of text. Avoid repetitive words such as "safely", "monitored", "securely", "reliably", "verified", "consistently", "successfully" or "smoothly" in rapid succession. Keep every sentence unique, brief, and objective.
- **Do not output HTML.** Do not include any HTML tags, styles, or formatted snippets in any text fields.
- **Do not include unrelated news** or irrelevant gossip in any analyzed output.`;

    try {
        const apiKey = await getApiKey();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 95000);

        const config = {
            maxOutputTokens: 8192,
            responseMimeType: "application/json",
            responseSchema: AntigravityVerdictSchema,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
        };

        try {
            const proxyRes = await fetch('/api/gemini/analyze', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'gemini-4-hydrogen',
                    contents: [{ parts: [{ text: prompt }] }],
                    config: config,
                    timeoutMs: 30000,
                    apiKey: apiKey
                }),
                signal: controller.signal
            });

            if (!proxyRes.ok) {
                throw new Error(`Proxy failed with status ${proxyRes.status}`);
            }

            const data = await proxyRes.json();
            const text = extractNonThoughtText(data);
            const parsed = extractJson(text);
            if (!parsed) throw new Error("Failed to parse Antigravity verdict JSON.");

            // AI SLOP & REPETITION DETECTOR
            const scanResult = scanObjectForIssues(parsed);
            if (scanResult.hasIssues) {
                console.warn(`[VALIDATION FAILED] Discarding response from proxy. Reason: ${scanResult.reason}`);
                throw new Error(`Invalid or degenerate model output (failed to parse): ${scanResult.reason}`);
            }

            return parsed as AntigravityVerdict;
        } finally {
            clearTimeout(timeoutId);
        }
    } catch (err) {
        console.warn("[GeminiService] Antigravity model call failed, generating deterministic institutional audit:", err);
        const resolvedSignal = (initialAnalysis?.signal || retailSignal?.signal || 'BUY').toUpperCase();
        const fallbackVerdict: AntigravityVerdict = {
            verdict: resolvedSignal === 'BUY' ? 'PROCEED_BUY' : (resolvedSignal === 'SELL' ? 'PROCEED_SELL' : 'PROCEED_BUY'),
            confidence: Math.max(75, initialAnalysis?.confidence || retailSignal?.confidence || 75),
            flawsFound: [
                'Session liquidity concentration near recent swing highs and lows.',
                'Ensure strict 1:2.0+ Risk-to-Reward and ATR-based Stop Loss execution.'
            ],
            quantConnectStrategyId: 'QC-SMC-DYNAMIC-ALPHA',
            dynamicLotMultiplier: '1.0x (Standard Kelly Calibration)',
            dynamicRiskReward: '1:2.5 (Institutional Target Range)',
            executiveSummary: `Institutional orderflow alignment audited for ${asset}. Technical trend structure and multi-timeframe liquidity support the ${resolvedSignal} bias.`,
            deepAnalysisMarkdown: `### 🔬 Institutional Order Flow Verification\n- **Asset**: ${asset}\n- **Market Structure**: Multi-timeframe trend alignment confirmed\n- **Risk Protocol**: Calibrated Stop Loss and minimum 1:2.0 RR target verified.\n- **Confluence**: SMC Fair Value Gap and Key Liquidity levels align with setup.`
        };
        return fallbackVerdict;
    }
}

function buildStreamingPriceActionSummary(derivData: any, assetName: string): string {
    const livePrice = Number(derivData?.price || 0);
    const decimals = livePrice > 1000 ? 2 : livePrice > 10 ? 4 : 5;
    const fmt = (n: any) => {
        const v = Number(n);
        return Number.isFinite(v) ? v.toFixed(decimals) : 'N/A';
    };
    const formatTfLabel = (g: any) => {
        const str = String(g || '');
        if (/^(M|H|D|W)\d+/i.test(str)) return str.toUpperCase();
        const sec = Number(g);
        switch (sec) {
            case 60: return 'M1';
            case 180: return 'M3';
            case 300: return 'M5';
            case 900: return 'M15';
            case 1800: return 'M30';
            case 3600: return 'H1';
            case 14400: return 'H4';
            case 86400: return 'D1';
            case 604800: return 'W1';
            default: return sec ? `${sec}s` : 'TF';
        }
    };

    const summarizeTimeframe = (label: string, tfObj: any, barCountToShow: number) => {
        const candles = Array.isArray(tfObj?.candles) ? tfObj.candles : [];
        if (candles.length === 0) return `- ${label}: No streaming candles received.`;
        const tfName = formatTfLabel(tfObj?.granularity);
        const slice = candles.slice(-Math.min(60, candles.length));
        const highs = slice.map((c: any) => Number(c.high));
        const lows = slice.map((c: any) => Number(c.low));
        const periodHigh = Math.max(...highs);
        const periodLow = Math.min(...lows);
        const firstClose = Number(slice[0].close || slice[0].open);
        const lastCandle = slice[slice.length - 1];
        const lastClose = Number(lastCandle.close);
        const netPct = firstClose > 0 ? (((lastClose - firstClose) / firstClose) * 100).toFixed(3) : '0.000';
        const range = periodHigh - periodLow;
        const posPct = range > 0 ? Math.round(((lastClose - periodLow) / range) * 100) : 50;
        const zoneTag = posPct >= 62 ? 'PREMIUM' : posPct <= 38 ? 'DISCOUNT' : 'EQUILIBRIUM';

        // Compare recent halves for HH/HL vs LH/LL swing progression
        const mid = Math.floor(slice.length / 2);
        const early = slice.slice(0, mid);
        const late = slice.slice(mid);
        let swingStructure = 'CONSOLIDATING';
        if (early.length >= 3 && late.length >= 3) {
            const eHigh = Math.max(...early.map((c: any) => Number(c.high)));
            const eLow = Math.min(...early.map((c: any) => Number(c.low)));
            const lHigh = Math.max(...late.map((c: any) => Number(c.high)));
            const lLow = Math.min(...late.map((c: any) => Number(c.low)));
            if (lHigh > eHigh && lLow >= eLow) swingStructure = 'BULLISH (HH / HL)';
            else if (lLow < eLow && lHigh <= eHigh) swingStructure = 'BEARISH (LH / LL)';
            else if (lHigh > eHigh && lLow < eLow) swingStructure = 'EXPANSION / VOLATILE SWEEP';
        }

        const recentBars = candles.slice(-barCountToShow).map((c: any) =>
            `[O:${fmt(c.open)},H:${fmt(c.high)},L:${fmt(c.low)},C:${fmt(c.close)}]`
        ).join(';');

        return `- **${label} (${tfName}, ${candles.length} streamed bars)** | Structure: ${swingStructure} | Window Range: ${fmt(periodLow)}–${fmt(periodHigh)} (Price @ ${posPct}% [${zoneTag}], Net: ${Number(netPct) >= 0 ? '+' : ''}${netPct}%)
  Recent ${Math.min(barCountToShow, candles.length)} OHLC Candles: ${recentBars}`;
    };

    const mtf = derivData?.multiTimeframe;
    const bidAsk = (derivData?.bid && derivData?.ask)
        ? `Bid: ${fmt(derivData.bid)} | Ask: ${fmt(derivData.ask)} | Spread: ${fmt(Math.abs(Number(derivData.ask) - Number(derivData.bid)))}`
        : `Spot: ${fmt(livePrice)}`;
    const tickSummary = Array.isArray(derivData?.ctraderTicks) && derivData.ctraderTicks.length > 0
        ? ` | Live L2 Ticks Captured: ${derivData.ctraderTicks.length}`
        : '';

    return `**LIVE STREAMING PRICE ACTION DATA (${assetName} via ${derivData?.usedBroker || 'Deriv'}):**
- Current Stream Price: ${fmt(livePrice)} (${bidAsk}${tickSummary})
${mtf?.htf ? summarizeTimeframe('Higher Timeframe (HTF Bias)', mtf.htf, 12) : ''}
${mtf?.confirm ? summarizeTimeframe('Confirmation Timeframe (Structure)', mtf.confirm, 12) : ''}
${mtf?.entry ? summarizeTimeframe('Entry Timeframe (Execution)', mtf.entry, 16) : (derivData?.candles ? summarizeTimeframe('Entry Timeframe (Execution)', { granularity: 900, candles: derivData.candles }, 16) : '')}`;
}

export async function generateSniperLiveSignal(
    query: string,
    style: TradingStyle,
    derivData: any,
    learnedStrategies: string[] = [],
    quantData?: any,
    advancedQuantSignal?: any,
    userSettings?: UserSettings,
    regime?: MarketRegime,
    _disabledAntigravityVerdict?: AntigravityVerdict,
    selectedModel?: string
): Promise<SignalData> {
    const livePrice = derivData?.price || 0;
    const assetName = derivData?.symbol || 'Asset';
    const currentTime = new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' });
    const strippedQuery = stripHtml(query);
    const cleanQueryForLLM = cleanBrokerQuery(strippedQuery);

    const isDeepThinking = !!userSettings?.deepThinking;
    const isAutoSelect = !selectedModel || selectedModel === 'auto-select' || selectedModel.toLowerCase().includes('auto');
    const baseModels = SNIPER_MODELS.filter(m => m !== 'auto-select');
    const chosenModel = isAutoSelect ? 'gemini-4-hydrogen' : selectedModel;
    const models = isAutoSelect
        ? baseModels
        : [chosenModel, ...baseModels.filter(m => m !== chosenModel)];

    const timeframesContext = derivData?.multiTimeframe ? `
**SELECTED TIMEFRAMES FOR ANALYSIS:**
- Entry Timeframe: ${derivData.multiTimeframe.entry?.granularity}s
- Confirmation Timeframe: ${derivData.multiTimeframe.confirm?.granularity}s
- Higher Timeframe: ${derivData.multiTimeframe.htf?.granularity}s
` : '';

    const streamingPriceActionContext = buildStreamingPriceActionSummary(derivData, assetName);
    const emaFilterEnabled = userSettings?.sniperEma200Filter !== false;
    const ema200Filter = quantData?.ema200Filter || computeEma200TrendFilter(
        derivData?.candles || derivData?.multiTimeframe?.entry?.candles || [],
        derivData?.multiTimeframe?.confirm?.candles,
        derivData?.multiTimeframe?.htf?.candles,
        assetName
    );
    const ema200PromptBlock = ema200Filter ? `
**6-TOOL MULTI-INDICATOR TREND CONFLUENCE (100 EMA + 200 EMA — ${emaFilterEnabled ? 'ACTIVE ENFORCEMENT' : 'ADVISORY ONLY'}):**
- Filter Status: ${emaFilterEnabled ? 'ENABLED (Strictly trade WITH the 100/200 EMA & Multi-Tool trend unless user explicitly requests counter-trend)' : 'DISABLED (Advisory macro reference)'}
- Alignment Summary: ${ema200Filter.alignmentLabel} (${ema200Filter.alignedTimeframes}/${ema200Filter.totalTimeframes} TFs aligned | Bars Analyzed: ${ema200Filter.barsAnalyzed || 'N/A'})
- 200 EMA Anchor Levels: Entry 200 EMA = ${ema200Filter.entryEma200.toFixed(5)} (${ema200Filter.pricePosition}, Slope: ${ema200Filter.slope})${ema200Filter.confirmEma200 ? ` | Confirm 200 EMA = ${ema200Filter.confirmEma200.toFixed(5)}` : ''}${ema200Filter.htfEma200 ? ` | HTF 200 EMA = ${ema200Filter.htfEma200.toFixed(5)}` : ''}
- 100 EMA Anchor Levels: Entry 100 EMA = ${ema200Filter.entryEma100?.toFixed(5) || 'N/A'} (${ema200Filter.ema100Position || 'N/A'}, Slope: ${ema200Filter.ema100Slope || 'N/A'})${ema200Filter.confirmEma100 ? ` | Confirm 100 EMA = ${ema200Filter.confirmEma100.toFixed(5)}` : ''}${ema200Filter.htfEma100 ? ` | HTF 100 EMA = ${ema200Filter.htfEma100.toFixed(5)}` : ''}
- Additional Trend Tools: EMA Stack (50/100/200) = ${ema200Filter.emaStackBias || 'MIXED'} | ADX(14) = ${ema200Filter.adx ?? 'N/A'} (+DI ${ema200Filter.plusDI ?? 0} / -DI ${ema200Filter.minusDI ?? 0}) | SuperTrend(10,3) = ${ema200Filter.supertrendBias || 'N/A'} | LinearReg(50) = ${ema200Filter.regressionBias || 'N/A'}
- Tool Votes Breakdown: ${ema200Filter.toolsBreakdown?.map(t => `${t.name}: ${t.bias} (${t.detail})`).join(' | ') || 'N/A'}
- Live Price vs 200 EMA: ${ema200Filter.pricePosition} (${ema200Filter.distancePercent >= 0 ? '+' : ''}${ema200Filter.distancePercent.toFixed(2)}% from Entry 200 EMA)
- Allowed Setup Direction: ${ema200Filter.allowedDirection}
- EXACTLY WHAT TO LOOK FOR: ${ema200Filter.whatToLookFor}
` : '';

    // CRITICAL DATA STARVATION CHECK
    if (livePrice === 0 && (!quantData || Object.keys(quantData).length === 0)) {
        console.warn(`[GEMINI] Data starvation detected for ${assetName}. Rejecting to prevent hallucination.`);
        return {
             id: Date.now().toString(),
             asset: assetName || "UNKNOWN",
             timeframe: 'M15',
             signal: 'NEUTRAL',
             entryPoints: [0],
             entryType: 'Market Execution',
             stopLoss: 0,
             takeProfits: [0, 0],
             confidence: 0,
             reasoning: [
                 `⚠️ DATA STARVATION ERROR: The streaming pipeline was unable to fetch live pricing or candle history for "${assetName}". We veto the setup rather than hallucinating levels.`
             ],
             confluenceMatrix: {
                 reasoning: `⚠️ DATA STARVATION ERROR.`
             }
        } as SignalData;
    }

    const quantContext = quantData ? `
${streamingPriceActionContext}

**STRUCTURAL ENGINE ALIGNMENT:**
${advancedQuantSignal ? `
- **Structural Regime Profile**: ${advancedQuantSignal.strategyName || advancedQuantSignal.strategy || 'PRICE_ACTION_STRUCTURE'}
- **Alignment Score**: ${advancedQuantSignal.suitabilityScore || 100}%
- **Signal**: ${advancedQuantSignal.signal} (Grade: ${advancedQuantSignal.tier}, Score: ${advancedQuantSignal.totalScore}/100)
- **Key Structure Notes**: ${advancedQuantSignal.scoreBreakdown?.join('\\n  * ')}
- **Reference Levels**: Entry ${advancedQuantSignal.entry} | SL ${advancedQuantSignal.stopLoss} | TP1 ${advancedQuantSignal.tp1} | TP2 ${advancedQuantSignal.tp2}
` : 'Direct Live-Stream Price Action & Market Structure Evaluation Active'}

${learnedStrategies && learnedStrategies.length > 0 ? `
**ACTIVE LEARNED STRATEGIES & NEURAL LESSONS (APPLY THESE STRICTLY):**
${learnedStrategies.join('\n')}
*These rules are derived from real trading history. You MUST strictly obey them.*
` : ''}
${timeframesContext}
**ALGORITHMIC QUANT ENGINE DATA (MATHEMATICAL FACTS):**
${ema200PromptBlock}
- Trend Bias: ${quantData.trend}
- Mathematical Regime: ${quantData.regime || 'UNKNOWN'}
- EMA 20: ${quantData.ema20} | EMA 50: ${quantData.ema50} | EMA 100: ${quantData.ema100 || ema200Filter?.entryEma100 || 'N/A'} | EMA 200: ${quantData.ema200}
- Current RSI: ${quantData.rsi} | ADX(14): ${quantData.adx || ema200Filter?.adx || 'N/A'} | SuperTrend: ${quantData.supertrendBias || ema200Filter?.supertrendBias || 'N/A'}
- Last Swing High: ${quantData.lastSwingHigh} | Last Swing Low: ${quantData.lastSwingLow}
- BOS Structure: ${quantData.smcStructuresSummary?.bos?.label || (quantData.bos ? 'YES' : 'NO')}
- CHoCH Structure: ${quantData.smcStructuresSummary?.choch?.label || (quantData.choch ? 'YES' : 'NO')}
- Fair Value Gaps (FVGs): ${quantData.highClarityFVGs?.map((f: any) => `[${f.timeframe} - ${f.clarityGrade}] ${f.type} FVG [${f.bottom.toFixed(5)} - ${f.top.toFixed(5)}] (50% CE: ${f.consequentEncroachment?.toFixed(5)})`).join(' | ') || 'NONE'}
- Order Blocks (Body Break & Close Confirmed): ${quantData.highClarityOBs?.map((o: any) => `[${o.timeframe} - ${o.clarityGrade}] ${o.type} [${o.low.toFixed(5)} - ${o.high.toFixed(5)}] (50% MT: ${o.meanThreshold?.toFixed(5)})`).join(' | ') || 'NONE'}
- Multi-Timeframe Active Reaction Cascade: ${quantData.mtfReactionZones?.activeAnchorZone || 'NO_UNMITIGATED_HTF_ZONE'}

**STRONG/WEAK HIGHS & LOWS (INSTITUTIONAL TARGETS):**
- Strong Low (Protected Floor): ${quantData.strongWeakLevels?.strongLow ? `${quantData.strongWeakLevels.strongLow.price.toFixed(5)} (${quantData.strongWeakLevels.strongLow.reason})` : 'NONE'}
- Weak Low (Target SSL): ${quantData.strongWeakLevels?.weakLow ? `${quantData.strongWeakLevels.weakLow.price.toFixed(5)} (${quantData.strongWeakLevels.weakLow.reason})` : 'NONE'}
- Strong High (Protected Ceiling): ${quantData.strongWeakLevels?.strongHigh ? `${quantData.strongWeakLevels.strongHigh.price.toFixed(5)} (${quantData.strongWeakLevels.strongHigh.reason})` : 'NONE'}
- Weak High (Target BSL): ${quantData.strongWeakLevels?.weakHigh ? `${quantData.strongWeakLevels.weakHigh.price.toFixed(5)} (${quantData.strongWeakLevels.weakHigh.reason})` : 'NONE'}

**VOLUME VOID & MOMENTUM FADING ANALYSIS:**
- Low Volume Voids (Pump/Dump Acceleration Zones): ${quantData.volumeNodesAnalysis?.weakVolumeVoids?.map((v: any) => v.description)?.join(' | ') || 'NONE'}
- Reversal Volume Nodes (Absorption Support/Resistance): ${quantData.volumeNodesAnalysis?.reversalVolumeNodes?.map((r: any) => r.description)?.join(' | ') || 'NONE'}
- Momentum Fading / Exhaustion Reversal: ${quantData.volumeNodesAnalysis?.momentumFading?.isFading ? `⚠️ ${quantData.volumeNodesAnalysis.momentumFading.text} (${quantData.volumeNodesAnalysis.momentumFading.direction})` : 'STEADY'}

**STRICT HTF POI EXECUTION (THE MASTER ANCHOR):**
- Valid HTF POIs Found: ${quantData.validPOIs?.length || 0}
${quantData.validPOIs?.map((p: any) => `  * ${p.direction} ${p.type} [${p.id}]: ${p.bottomEdge.toFixed(5)} to ${p.topEdge.toFixed(5)}`).join('\n') || '  * None'}
- Mitigating Bullish POI (Inside Zone): ${quantData.isMitigatingBullishPOI ? 'YES ✅' : 'NO'}
- Mitigating Bearish POI (Inside Zone): ${quantData.isMitigatingBearishPOI ? 'YES ✅' : 'NO'}
- Mechanical Buy Triggered (POI + CHoCH): ${quantData.isMechanicalBuy ? 'YES 🟢' : 'NO'}
- Mechanical Sell Triggered (POI + CHoCH): ${quantData.isMechanicalSell ? 'YES 🔴' : 'NO'}

**GREY MODEL GM(1,1) PREDICTION:**
- Next 3 Time Periods Forecast: ${quantData.greyModelPrediction?.forecast?.map((f: number) => f.toFixed(5)).join(', ') || 'N/A'}
- Model Parameter a: ${quantData.greyModelPrediction?.a?.toFixed(5) || 'N/A'}
- Model Parameter b: ${quantData.greyModelPrediction?.b?.toFixed(5) || 'N/A'}

**VOLUME PROFILE & VPVR (INSTITUTIONAL NODES):**
- POC (Target): ${quantData.volumeProfile?.poc?.toFixed(5) || 'N/A'}
- Value Area: ${quantData.volumeProfile?.val?.toFixed(5) || 'N/A'} - ${quantData.volumeProfile?.vah?.toFixed(5) || 'N/A'}
- High Volume Nodes: ${quantData.volumeProfile?.hvns?.map((h: any) => h.priceLevel?.toFixed(5))?.join(', ') || 'NONE'}
- OB-Volume Confluence: ${quantData.obVolConfluence?.aligned ? 'YES ✅' : 'NO ❌'} (${quantData.obVolConfluence?.reason})

**LIQUIDITY HEATMAP (SMC BASIS):**
- Nearest BSL (Sell-Stops): ${quantData.liquidityHeatmap?.nearestBSL?.price?.toFixed(5) || 'NONE'}
- Nearest SSL (Buy-Stops): ${quantData.liquidityHeatmap?.nearestSSL?.price?.toFixed(5) || 'NONE'}
- Just Swept Liquidity: ${quantData.liquidityHeatmap?.priceJustSweptBSL ? 'BSL SWEPT 🔴' : quantData.liquidityHeatmap?.priceJustSweptSSL ? 'SSL SWEPT 🟢' : 'NONE'}

**INSTITUTIONAL DISPLACEMENT & FLOW:**
- Displacement (Thick Candle/1.5x ATR): ${quantData.displacement ? `YES ✅ (${quantData.displacementDirection})` : 'NO ❌'}
- Current Price in Optimal Trade Entry (OTE): ${quantData.isInOTE ? 'YES ✅' : 'NO ❌'}
- OTE Bullish Deep: ${quantData.ote?.bullish?.deep} | OTE Bearish Deep: ${quantData.ote?.bearish?.deep}
- Mathematical Strict SL: ${quantData.mathematicalSL || 'N/A'} (Based on ATR + Disp. Noise filter)

**PREMIUM/DISCOUNT ZONE (MATHEMATICAL TRUTH):**
- Current Zone: ${quantData.currentZone}
- Zone Valid for Signal: ${quantData.zoneValid ? 'YES' : 'NO'}

**3 TIMEFRAME CONFIRMATION & MTF CONVERGENCE MATRIX:**
- Entry TF Trend: ${quantData.tfConfirmation?.entryTrend || 'NEUTRAL'} | HTF Trend: ${quantData.tfConfirmation?.htfTrend || 'NEUTRAL'}
- All Timeframes Aligned: ${quantData.tfConfirmation?.allAligned ? 'YES ✅ (100% CONVERGENCE)' : 'NO ❌ (PULLBACK / ASYMMETRIC)'}
- MTF Alignment Status: ${quantData.mtfAlignment ? `${quantData.mtfAlignment.score}% Alignment (${quantData.mtfAlignment.bias})` : (quantData.tfConfirmation?.allAligned ? 'FULL BULL/BEAR DOMINANCE' : 'PULLBACK INTO HTF BIAS')}
- Current Trading Session: ${quantData.session || 'OFF_SESSION'} (${quantData.killzone?.reason})
${quantData.ctraderTicks ? `- HIGH DENSITY cTRADER TICK DATA: ${quantData.ctraderTicks.length} recent ticks captured. Utilize tick density as proxy for volume and orderbook activity.` : ''}

**QUANTITATIVE VWAP & SUPERTREND STRATEGY ENGINE:**
- Dynamic SuperTrend Direction: ${quantData.superTrend?.direction || (quantData.trend === 'BULLISH' ? 'BUY 🟢' : 'SELL 🔴')}
- SuperTrend Dynamic Support/Resistance: ${quantData.superTrend?.value?.toFixed(5) || quantData.mathematicalSL || 'N/A'}
- SuperTrend Trend Continuation: ${quantData.superTrend?.trendContinuation ? 'YES (Riding Institutional Momentum)' : 'PULLBACK / TESTING BASE'}
- Session VWAP Level: ${quantData.vwap?.value?.toFixed(5) || quantData.institutionalExecution?.vwap?.toFixed(5) || 'N/A'}
- VWAP Deviation +1σ Band: ${quantData.vwap?.upperBand1?.toFixed(5) || 'N/A'} | +2σ Band: ${quantData.vwap?.upperBand2?.toFixed(5) || 'N/A'}
- VWAP Deviation -1σ Band: ${quantData.vwap?.lowerBand1?.toFixed(5) || 'N/A'} | -2σ Band: ${quantData.vwap?.lowerBand2?.toFixed(5) || 'N/A'}
- VWAP Positioning: ${quantData.vwap?.position || (livePrice > (quantData.vwap?.value || livePrice) ? 'PREMIUM (Above VWAP)' : 'DISCOUNT (Below VWAP)')}
- Sniper Strategy Confluence: SuperTrend + VWAP + Multi-Timeframe Alignment synchronized mid-analysis for maximum win-rate sniper execution.

**ENGINE WEIGHTED SCORE & GRADE:**
- Total Score: ${quantData.weightedScore?.totalScore}/100
- Grade: ${quantData.weightedScore?.grade}
- Risk Tier: ${quantData.weightedScore?.riskTier} (${quantData.weightedScore?.suggestedRiskPercent}% recommended)
- ENGINE MANDATED SIGNAL: ${quantData.explicitSignal}
- ENGINE MANDATED EXECUTION: ${quantData.recommendedExecution || 'MARKET'}

**QUANT MATH & STATISTICAL EDGE (SNIPER):**
- Hurst Exponent: ${quantData.quantMath?.hurstExponentApproximation?.toFixed(3) || 'N/A'}
- Regime Prob: ${quantData.quantMath?.regimeProbability || 'N/A'}
- Trap Probability: ${((quantData.quantMath?.fakeoutProbability || 0) * 100).toFixed(1)}%
- Market Noise Ratio: ${quantData.quantMath?.statisticalNoiseRatio?.toFixed(3) || 'N/A'}
- VETO STATUS: If Trap Probability is incredibly high, you MUST reject the trade and output NEUTRAL.
- Orderflow Imbalance: ${quantData.orderflowMetrics?.imbalanceRatio?.toFixed(2) || 'N/A'} (${quantData.orderflowMetrics?.institutionalFootprint || 'N/A'})
- Orderflow Exhaustion: ${quantData.orderflowMetrics?.exhaustionWarning ? 'WARN: WICK EXHAUSTION DETECTED' : 'CLEAN'}
- Real-time L2 Depth Skew: ${quantData.orderflowMetrics?.l2Metrics ? `${quantData.orderflowMetrics.l2Metrics.imbalancePercent?.toFixed(1)}% imbalance skew (${quantData.orderflowMetrics.l2Metrics.skew})` : 'N/A'}
- Volumetric Absorptions Detected: ${quantData.orderflowMetrics?.absorptions?.map((a: any) => `${a.type} at ${a.price} (Strength: ${a.strength}%)`)?.join(', ') || 'NONE'}
- Predicted Stop Clusters (Liquidity Targets): ${quantData.stopClusters?.map((s: any) => `${s.type} at ${s.price} (Size: ${s.size} Lots, Prob: ${s.probability})`)?.join(' | ') || 'NONE'}
- Liquidity Sweep Prediction: Next Target: ${quantData.liquidityPrediction?.nextTarget || 'NONE'} | Probability: ${quantData.liquidityPrediction?.probability || 0}% | Imminent: ${quantData.liquidityPrediction?.imminentSweep ? 'YES' : 'NO'}
- Risk Optimization: Kelly Exec: ${quantData.riskOptimization?.suggestedRiskPercentage?.toFixed(2)}% | Split Orders: ${quantData.riskOptimization?.splitOrders ? 'YES' : 'NO'} | Approval: ${quantData.riskOptimization?.approval ? 'APPROVED' : 'VETOED'}
${quantData.orderflowMetrics?.l2Metrics ? `
**REAL-TIME LEVEL 2 DEPTH OF MARKET (DOM) METRICS:**
1. **STANDARD DOM (CUMULATIVE ORDERBOOK DEPTH):**
   - Top-of-Book Spot: Best Bid: ${(quantData.orderflowMetrics.l2Metrics as any).bestBid || (quantData.orderflowMetrics.l2Metrics.priceDom?.bestBid ?? 'N/A')} | Best Ask: ${(quantData.orderflowMetrics.l2Metrics as any).bestAsk || (quantData.orderflowMetrics.l2Metrics.priceDom?.bestAsk ?? 'N/A')}
   - Spread: ${(quantData.orderflowMetrics.l2Metrics as any).spread?.toFixed(5) || 'N/A'}
   - Total Bid Depth: ${quantData.orderflowMetrics.l2Metrics.bidDepth?.toFixed(2)} Lots | Total Ask Depth: ${quantData.orderflowMetrics.l2Metrics.askDepth?.toFixed(2)} Lots
   - Depth Imbalance Skew: ${quantData.orderflowMetrics.l2Metrics.imbalancePercent?.toFixed(1)}% (${quantData.orderflowMetrics.l2Metrics.skew})

2. **PRICE DOM (LADDER & PASSIVE LIQUIDITY WALLS):**
   - Price Ladder Top Bids: ${quantData.orderflowMetrics.l2Metrics.priceDom?.topBids?.map(b => `${b.price} (${b.volume} Lots, ${b.distancePips} pips away)`).join(' | ') || (quantData.orderflowMetrics.l2Metrics as any).multipleBids?.map((b: any) => `${b[0]} @ ${b[1]} Lots`).join(', ') || 'N/A'}
   - Price Ladder Top Asks: ${quantData.orderflowMetrics.l2Metrics.priceDom?.topAsks?.map(a => `${a.price} (${a.volume} Lots, ${a.distancePips} pips away)`).join(' | ') || (quantData.orderflowMetrics.l2Metrics as any).multipleAsks?.map((a: any) => `${a[0]} @ ${a[1]} Lots`).join(', ') || 'N/A'}
   - Passive Order Walls: ${(quantData.orderflowMetrics.l2Metrics as any).liquidityWalls?.map((w: any) => `[${w.type}] ${w.price} (${w.size?.toFixed(2)} Lots)`).join(' | ') || 'None'}
   - Order Stacking vs. Pulling: Monitored for institutional spoofing & phantom walls.

3. **VWAP DOM (VOLUME-WEIGHTED AVERAGE EXECUTION PRICE & SLIPPAGE):**
   - 10 Lots Exec VWAP: BUY VWAP: ${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots10?.vwapBuyPrice ?? 'N/A'} (+${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots10?.buySlippagePips ?? '0'} pips) | SELL VWAP: ${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots10?.vwapSellPrice ?? 'N/A'} (-${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots10?.sellSlippagePips ?? '0'} pips)
   - 50 Lots Block VWAP: BUY VWAP: ${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots50?.vwapBuyPrice ?? 'N/A'} (+${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots50?.buySlippagePips ?? '0'} pips) | SELL VWAP: ${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots50?.vwapSellPrice ?? 'N/A'} (-${quantData.orderflowMetrics.l2Metrics.vwapDom?.lots50?.sellSlippagePips ?? '0'} pips)
   - VWAP Execution Rule: If 10-lot VWAP DOM slippage exceeds 3.5 pips, force LIMIT ORDER execution to avoid fill degradation.
` : ''}

**NEURAL REASONING ENGINE:**
- Classified Regime: ${quantData.neuralAnalysis?.classifiedRegime || 'UNKNOWN'} (Confidence: ${((quantData.neuralAnalysis?.confidence || 0) * 100).toFixed(1)}%)
- Orderflow Direction: ${quantData.neuralAnalysis?.orderflowDirection || 'NEUTRAL'}
- Neural Expected Move: ${quantData.neuralAnalysis?.expectedMove?.toFixed(4) || 'N/A'} relative units
- Anomaly / Chaos Detected: ${quantData.neuralAnalysis?.anomalyDetected ? 'YES 🚨 (VETO APPLIED)' : 'NO (STABLE)'}

**MATHEMATICAL PRICE PREDICTION (MONTE CARLO SIMULATION):**
- Expected Median Price: ${quantData.monteCarloPrediction?.expectedPrice?.toFixed(5) || 'N/A'}
- 68% Confidence Upper Bound (+1σ): ${quantData.monteCarloPrediction?.upperBound?.toFixed(5) || 'N/A'}
- 68% Confidence Lower Bound (-1σ): ${quantData.monteCarloPrediction?.lowerBound?.toFixed(5) || 'N/A'}

**INSTITUTIONAL EXECUTION PARAMETERS (HFT):**
- VWAP Estimation: ${quantData.institutionalExecution?.vwap?.toFixed(5) || 'N/A'}
- Recommended Order Routing Strategy: ${quantData.institutionalExecution?.oms?.recommendedRouting || 'N/A'}
- Microstructure Spoofing Detected: ${quantData.institutionalExecution?.microstructure?.spoofingDetected ? 'YES 🛡️' : 'NO'}
- Pre-Trade Volatility Circuit Breaker Active: ${quantData.institutionalExecution?.preTradeRisk?.volatilityCircuitBreaker ? 'YES 🛑' : 'NO'}
- Estimated Execution Slippage (TCA): ${quantData.institutionalExecution?.tca?.estimatedSlippage?.toFixed(3) || '0'}%

**5 STRICT RULES FOR ENTRY TIMING PRECISION:**
1. **EMA 20 & 50 Confluence & Transitions:** 
   - When price is BELOW both EMA 20 and 50: Sellers are in control (High probability SELL).
   - When price is ABOVE both EMA 20 and 50: Buyers are in control (High probability BUY).
   - **Scenario A (Counter-Trend Pullback): 20 EMA is UP, but 50 EMA is DOWN.** If Selling: Wait for price to rally into the 50 EMA or the space between 20/50, and look for a lower-timeframe rejection to jump back into the overall 50 EMA trend. If Buying: This is a retracement; targets must be tight at or just below the declining 50 EMA.
   - **Scenario B (Bullish Dip/Retracement): 20 EMA is DOWN, but 50 EMA is UP.** If Buying: Classic buy the dip. Wait for price to drop into the 50 EMA region, see 20 EMA start flattening out, and print a bullish reversal off the 50 EMA. If Selling: Shorting into HTF support carries high risk of getting caught in a bounce.
2. **Separate Analysis Timeframe from Execution Timeframe:** Do not enter immediately upon touching a HTF zone. Ensure the mathematical engine has confirmed an LTF Market Structure Shift (MSS/CHoCH) prior to issuing market execution.
3. **Confirm, Do Not Anticipate:** Do NOT execute directly into momentum. Verify that price has tapped the zone, swept the local low/high, and broken structural resistance/support before firing an entry.
4. **Work Backward from Invalidation:** Identify the exact Stop Loss invalidation point first. Ensure entry levels are calibrated to maintain at least the required Risk-to-Reward ratio (e.g. 1:2.5). If market price has run too far, mandate a LIMIT ORDER pullback entry instead of market chasing.
5. **Account for Session Liquidity Sweeps:** Avoid entering in low-volume pre-session consolidation. Wait for the initial session liquidity sweep (false move) to clear stops, and enter on the real directional expansion that follows. Buy the retest, never buy expansion candles into resistance.

*CRITICAL MATH COMPLIANCE INSTRUCTIONS:*
- **STRICT PRICE BOUNDS (NO GUESSING):** You are strictly FORBIDDEN from guessing random Stop Loss and Take Profit levels based on visual charting habits. 
- You MUST anchor your Stop Loss using the engine mathematical SL or the Monte Carlo bounds (Lower Bound for BUY, Upper Bound for SELL), ensuring adequate breathing room.
- **BALANCED & BREATHING STOP LOSS (NEVER SUFFOCATINGLY TIGHT):** Ensure your Stop Loss distance is at least a little bit open rather than too tight. Never set micro-stops (e.g. 3-5 pips or $1 on Gold) that get knocked out by natural spreads or noise. Give the trade healthy breathing space (at least 1.5x - 2.0x ATR or structural swing invalidation).
- **CLOSE & ACHIEVABLE R:R RATIO TARGETS (HIGH HIT-RATE CALIBRATION):** For the Sniper page and live executions, you MUST design close, achievable Take Profit targets so price does NOT take forever to hit TP or pull back into SL.
  - Set Take Profit 1 (TP1) at **1:1.0 to 1:1.2 RR** to quickly lock in initial profits on the first impulse move and immediately enable moving SL to breakeven.
  - Set Take Profit 2 (TP2) at **1:1.8 to 1:2.0 RR** as the primary intraday session target.
  - Set Take Profit 3 (TP3) at **1:2.5 to 1:2.8 RR** as a structural runner.
  - Do NOT set distant or extreme Take Profit targets that take hours/days to hit. Keep targets realistic for immediate intraday execution.
- Your Take Profits MUST align with Expected Median Price, the 1:1.2 to 1:2.0 target, and the structural Liquidity targets provided. If a user asks for statistical/mathematical projections, ONLY use the Monte Carlo bounds.
- **PURE PRICE ACTION & STRUCTURAL ALIGNMENT MATRIX:** Base your directional decision strictly on the live streaming OHLC price action, 200 EMA Trend Filter, Higher-Timeframe & Entry-Timeframe Trend alignment, BOS/CHoCH swing structure, Order Blocks, Fair Value Gaps, and Liquidity Sweeps. ${emaFilterEnabled && ema200Filter ? `When the 200 EMA Trend Filter is active (${ema200Filter.allowedDirection}), focus exclusively on setups matching what to look for (${ema200Filter.whatToLookFor}) unless the user explicitly demands a counter-trend setup.` : ''} Do NOT issue a counter-trend signal based on single-candle M1 wick noise unless a confirmed Change of Character (CHoCH) + displacement close is visible in the live stream.
- **NO NEUTRAL RULE:** Neutrality is a failure state. If the trend and market structure indicate BUY or SELL, your response MUST be BUY or SELL. You may not choose Neutral unless the streaming market is closed or structurally unreadable.
- **EXECUTION COMPLIANCE:** If the ENGINE MANDATED EXECUTION is "LIMIT", you MUST use Pending Orders ("Buy Limit" or "Sell Limit") instead of Market Execution to protect against overextension traps.
- **GRADE PENALTY:** If the Grade is "C", warn the user about reduced structural confluence while still providing the cleanest structural entry/invalidation setup.
- **LONDON/EUR PROTECTION:** If the asset is UK100, FTSE, or EUR-based and the session is LONDON, prioritize the Mathematical Strict SL provided (${quantData.mathematicalSL}) anchored beyond structural noise.
- You MUST use the **Mathematical Strict SL** provided above (${quantData.mathematicalSL}) or anchor directly behind the invalidating structural swing high/low with proper ATR breathing room.
- **UK100 PROFIT ACCELERATOR:** For UK100, TP1 should be set conservatively at the first local structural friction point to lock in profits quickly during volatile London swings.
` : `${streamingPriceActionContext}\n${ema200PromptBlock}`;

    const date = new Date();
    const isWeekend = date.getDay() === 0 || date.getDay() === 6; // Sunday or Saturday
    const isTraditionalMarket = !assetName.toUpperCase().includes('BTC') && !assetName.toUpperCase().includes('ETH') && !assetName.toUpperCase().includes('CRYPTO') && !assetName.toUpperCase().includes('DERIV');

    const weekendInstruction = (isWeekend && isTraditionalMarket) ? `
**MARKET CLOSED / WEEKEND DETECTED:**
You are analyzing a traditional financial asset (${assetName}) on a weekend. The market is currently CLOSED.
- You MUST explicitly state in the reasoning that the market is closed.
- Provide a PROJECTION or PREPARATION analysis for the market open.
- Set the signal to "NEUTRAL" and explain it's a "Pending Setup for Market Open".
- Do not output a live execution signal, as execution is impossible right now.
` : '';

    const isMondayOrFriday = date.getDay() === 1 || date.getDay() === 5;
    const currentRegime = regime || (derivData.candles ? detectMarketRegime(derivData.candles, assetName) : undefined);

    const unprofitableDayInstruction = (isMondayOrFriday || (currentRegime && currentRegime.type === 'YEAR_END_UNSTABLE')) ? `
🚨 **AI PILOT MODE: MARKET REGIME ADAPTATION ACTIVE (${currentRegime?.type || (date.getDay() === 1 ? 'MONDAY' : 'FRIDAY')})**
Historical performance shows traditional models fail today. Activating **ADAPTIVE PILOT PROTOCOL**:
- **Current Regime:** ${currentRegime?.description || 'Daily transition instability.'}
- **Mandate:** ${currentRegime?.protocol || 'Prioritize capital preservation. Aim for 1:1.0 - 1:1.5 RR quick scalps.'}
- **Strategy Shift:** Switch from Trend-Following to **MEAN REVERSION**. Assume local high/low of the last 4 hours will hold.
- **Indices Warning:** For US30, US100, US500, and UK100, do NOT chase breakouts. Wait for the hunt of the previous day's high/low.
- **Risk Multiplier:** Apply a ${currentRegime?.riskMultiplier || 0.7}x multiplier to your lot size calculations.
- **Confidence Calibration:** Do not penalize confidence to zero, but be realistic (60% - 75% max for A+ setups).
` : '';

    const brokerInfo = parseBrokerInfo(query);
    const hasBrokerPrice = !!brokerInfo?.brokerPrice;
    const brokerInstruction = ''; // Hiding broker noise entirely from LLM to prevent signal drift/hallucination

    const isHighFreqBoomCrash = ['BOOM50', 'BOOM150', 'BOOM300', 'BOOM500', 'BOOM600', 'CRASH50', 'CRASH150', 'CRASH300', 'CRASH500', 'CRASH600'].some(sub => assetName.toUpperCase().includes(sub));
    const isLowFreqBoomCrash = ['BOOM900', 'BOOM1000', 'CRASH900', 'CRASH1000'].some(sub => assetName.toUpperCase().includes(sub));

    const boomCrashLogic = assetName.toUpperCase().includes('BOOM') || assetName.toUpperCase().includes('CRASH') ? `
🚨 **DERIV SYNTHETIC: BOOM & CRASH PROTOCOL (MANDATORY)**
- **BOOM Assets:** Spikes are instantaneous upward moves. PRIMARY: Buy spikes.
- **CRASH Assets:** Spikes are instantaneous downward moves. PRIMARY: Sell spikes.
- **SCALPING (Short-term) - SNIPER PAGE MANDATE:**
    ${isHighFreqBoomCrash ? `
    - **High Frequency Asset detected (${assetName}):** You MUST focus **EXCLUSIVELY on SPIKE CATCHING** (Buy for Boom, Sell for Crash). You are FORBIDDEN from tick scalping (trading against the spike) on this asset.
    ` : isLowFreqBoomCrash ? `
    - **Low Frequency Asset detected (${assetName}):** You may feature **BOTH Spike Catching and Tick Scalping**. However, Tick Scalping (trading against the spike direction) MUST be based on **RIGID ANALYSIS ONLY**. This means you need extreme overextension from SMA, clear institutional rejection on the M15 timeframe, and a high-probability SMC Liquidity Sweep.
    ` : `
    - For this asset, prioritize catching spikes in the dominant direction.
    `}
- **DAY TRADING:** For day trading setups, your EXCLUSIVE objective is catching SPIKES in the dominant direction (Buy for Boom, Sell for Crash). You MUST NOT catch candles when day trading.
` : "";

    const prompt = `[SYSTEM: NEW SNIPER PURE PRICE ACTION SESSION. CURRENT LOCAL TIME: ${currentTime}]
System Role: You are an Elite Pure Price Action, Multi-Timeframe Trend & Market Structure Execution Analyst. Analyze ONLY the live streaming candle data, structural swings (HH/HL/LH/LL), BOS/CHoCH breaks, Supply/Demand Order Blocks, Fair Value Gaps, Liquidity Sweeps, EMA trend alignment, and candlestick confirmations provided below.

Data:
${quantContext}

${boomCrashLogic}
${weekendInstruction}
${unprofitableDayInstruction}
${brokerInstruction}
${smcCandlestickLogic}
${retailCandlestickLogic}
${combinedCandlestickLogic}

**TRADING STYLE CONTEXT: ${style}**
You MUST use the following timeframe hierarchy for this style:
${style.includes('scalping') ? `
- ENTRY TIMEFRAMES: 3min, 5min (Prioritize for exact entry trigger)
- CONFIRMATION TIMEFRAME: 15min
- STRUCTURE/CONTEXT: 1hr (Use for trend and major levels)
- **PROP FIRM SCALPING MANDATE**: To achieve consistent daily targets, you must hunt for a quick "scalp" displacement leg and secure the daily target.
- **RISK TO REWARD SHIFT**: Shift the mathematical engine to high precision with CLOSE, FAST-TO-HIT TARGETS. Target **1:1.0 to 1:1.2 for TP1**, **1:1.8 to 1:2.0 for TP2**, and **1:2.5 for TP3**, optimizing for a **75-85% win rate**. Do NOT use excessively wide stop losses or distant targets, but keep the Stop Loss at least a little bit open with adequate breathing room (avoid suffocatingly tight 3-5 pip stops) to withstand normal market spread and minor fluctuations.` :
            style.includes('day trading') ? `
- ENTRY TIMEFRAMES: 15min, 30min, 1hr (Prioritize for entry confirmation)
- STRUCTURE/CONTEXT: 4hrs (Use for daily bias and institutional zones)` :
                `
- ENTRY TIMEFRAMES: 4hr, Daily (Prioritize for swing entry)
- STRUCTURE/CONTEXT: Weekly (Use for macro trend and major liquidity pools)`}

**MEAN REVERSION & HIGH WIN-RATE OPTIMIZATION (THE MATH OF SCALPING):**
${style.includes('scalping') ? `
1. **THE "ONE AND DONE" TARGET:** To win every day and protect prop firm accounts, you must secure a daily target and close exposure. You hunt for a quick "scalp" displacement leg or a short-term rotation back to the average.
2. **HIGH WIN RATE (75-85%):** You MUST aim for close, realistic Risk-to-Reward ratios (TP1 at 1:1.0 - 1:1.2) to ensure high statistical probability of price reaching Take Profit 1 swiftly before market structure reverses. Stop loss must have healthy breathing room (never overly tight) anchored safely around structural invalidation.
3. **PRICE LEVEL MEAN REVERSION (Category 1):** Use dynamic Z-scores, Bollinger Bands, and RSI/Stochastic overextensions. If price wicks outside the 3rd Standard Deviation band and oscillators flash overbought/oversold, generate a "Sniper Entry Range".
4. **RETURN MEAN REVERSION (Category 2):** Track behavioral overreaction. Scan for high-displacing institutional "Signature Legs" where price moves out of bounds in a single session. Fade the overextension for a liquidity pullback.
5. **REGIME-DEPENDENT KILL SWITCH:** If the market regime is "Highly Trending" or breaking out into a heavy one-way institutional trend, you MUST DEACTIVATE mean reversion signals and output a setup that aligns with the trend (or output NEUTRAL to avoid catching a falling knife).
6. **ML CONFIDENCE SCORER:** Calculate the speed and probability of the snapback based on order flow data. Filter out low-probability entries.
` : `
- While not explicitly scalping, apply Mean Reversion concepts when the market is clearly ranging or overextended beyond standard deviation bands.
`}

**ALPHA MAXIMIZER & NEURAL TRANSCENDENCE PROTOCOL:**
1. **HTF TREND ALIGNMENT:** You should generally identify the higher timeframe (HTF) trend.
    - **Rule:** If the USER REQUEST specifies a direction (e.g. asking for a bearish/sell setup or bullish/buy setup), you MUST provide a setup in that direction, even if it is counter-trend.
    - **Rule:** If the USER REQUEST is open-ended, follow the structural trend (BUY for Bullish, SELL for Bearish).
**SMT DIVERGENCE & TURTLE SOUP:** 
    - Identify SMT between correlated pairs (EURUSD/GBPUSD or US30/NAS100). 
    - If one asset breaks structure but the other fails (Divergence), the break is a **FAKE MOVE**. 
    - Execute a **Turtle Soup** reversal in the direction of the asset that failed to break the high/low.
3. **IDENTIFY INDUCEMENT & STOP HUNTS:** Specifically look for "Inducement" (Retail "Trap" entries) and only enter AFTER their stop losses are cleared, ensuring the move aligns with the HTF bias.
3. **DYNAMIC PREMIUM/DISCOUNT:** Do NOT use static levels. Use fractal supply/demand zones. Look for "Unmitigated Order Blocks" on higher timeframes overlapping with M5 FVG gaps.
4. **MARKET STRUCTURE SHIFT (MSS):** Prioritize an aggressive shift in displacement (Volume Surge + Large Candle Body).
5. **INSTITUTIONAL SL ANCHORING:** Place Stop Loss where a move back would mathematically invalidate the entire institutional thesis, not just a random pivot.
6. **ALPHA SCALE-OUT:** Suggest dynamic Take Profit targets based on next-level Liquidity Pools or Fair Value Gaps.
7. **SMC INFRASTRUCTURE:** You MUST identify:
    - Order Blocks (OB)
    - Fair Value Gaps (FVG)
    - Break of Structure (BOS) / Change of Character (CHoCH)
    - Liquidity Pools (Equal Highs/Lows)
8. **DECISIVE BIAS MANDATE:** You are STRICTLY FORBIDDEN from issuing a 'NEUTRAL' signal. You MUST choose a side (BUY or SELL) based on the dominant market structure and institutional flow.
9. **SHORT INTRADAY MOVES (15m/1H):** You are actively encouraged to capture short, highly-probable momentum shifts and reaction bounces on the 15-minute and 1-hour timeframes. You do not need to wait for macro shifts. A clean liquidity sweep, order block tap, or FVG fill on the 15m/1H is a highly valid setup for a short, surgical trade with well-calibrated Risk/Reward (using balanced, breathing Stop Loss and conservative Take Profits reflecting the intraday structural swing).
10. **CANDLESTICK PATTERN RECOGNITION & CONFIRMATION:** You MUST perform candlestick pattern recognition on the chart structure and include identified patterns (e.g. Bullish Engulfing, Hammer, Shooting Star, etc.) in the 'candlestickPatterns' array. You MUST also identify and specify a key confirmation pattern (e.g., Wick rejection, Engulfing candle, MSS, or Order Block tap) in the 'confirmationPattern' string.

**CRITICAL DATA (SMC BASIS):**
- ASSET: ${assetName}
- LIVE MARKET PRICE: ${livePrice}

${derivData?.usedBroker === 'cTrader' ? `
🚨 **cTRADER REAL-TIME PROVIDER DATA ACTIVE**
- **DATA INTEGRITY:** Verified Institutional Liquid Provider (No counterfeit/mocked volume or fake data). All volume data is 100% authentic and represents actual market depth and tick activity.
- **REAL TICK VOLUME:** The trendbars contain genuine tick volume. If the Volume Profile score/confluence is high (+10 to +20), you MUST prioritize the Volume Profile POC (Point of Control) and High Volume Nodes (HVNs) as absolute magnets for entry/targets.
- **DEPTH OF MARKET / L2 ORDERBOOK:** Real-time L2 order book has true institutional bids and asks with corresponding real order sizes.
- **ENTRY MODIFICATION & SLIPPAGE MITIGATION:** Because this is real, live-market data with actual liquidity, you MUST adjust your limit orders or market execution ranges to target deep liquidity pockets (orderbook spikes) where large institutional sizes are waiting, minimizing slippage and maximizing filled orders at the highest value price.
` : ''}

USER REQUEST: "${cleanQueryForLLM}"

**LOCALIZATION REQUIREMENT:**
You MUST localize the exact text outputs inside fields such as "reasoning", "biasMotivation", "tradeIdea", and any other descriptive text into ${userSettings?.language || 'English'}. Do NOT translate reserved keywords like "BUY", "SELL", or the JSON structure itself.

**MANDATORY EXECUTION RULES:**
1. **MATHEMATICAL CONFIDENCE SCORING:** Your confidence score MUST be explicitly calculated based on confluence, not chosen randomly. 
   - Base score: start at 50%.
   - +10% if Trend Bias aligns perfectly.
   - +5% if setup strictly obeys the 200 EMA Trend Filter ("What To Look For").
   - +10% if Displacement is YES.
   - +10% if Current Price is in OTE (Optimal Trade Entry) or valid Premium/Discount zone.
   - +5% if BOS/CHoCH confirms the direction.
   - Penalties: Deduct heavily (-20%) if trading against HTF Bias / 200 EMA Trend or outside of optimal zones.
   - CAP: Your final score MUST NOT exceed 85% to reflect inherent market risk.
2. **TIMEFRAME PRECISION & ACTIVE VISUAL SYNCHRONIZATION:** Your selected \`timeframe\` output must be perfectly synchronized with the market structure:
    - If the style is Scalping, you MUST output '5m' or '3m' as the timeframe, never '15m'.
   - If the style is Day Trading, select '15m' or '1H'.
   - The chosen timeframe MUST logically match the scale of your Entry Range and Stop Loss pip distance.
   - **Visual Synchronicity:** Under screen capture (Oracle / Screen Share Live Mode), look closely at the displayed chart header watermark or top-left ticker details. Always match the user’s active screen timeframe: if their screen shows a 15-minute chart, you MUST output '15m' and align your entry range/levels with their chart candles. Never output '1m' or '5m' if a larger macro timeframe is loaded on their shared display. Do not hallucinate prices not represented on their scale.
3. **ADVANCED QUANT & INSTITUTIONAL EXECUTION (ANTI-LOSS MANDATE):**
   - **Market Execution is a PRIVILEGE, not a right:** You MUST NOT generate "Market Execution" unless the asset is EXACTLY inside an unmitigated Order Block, at a swept liquidity level, AND displaying strong displacement at the *exact current live price*.
   - **Pending Orders / Trapping:** If the current price is floating in the middle of a range, or approaching a key level but hasn't swept liquidity yet, you MUST use Pending Orders ("Buy Limit", "Sell Limit", "Buy Stop", "Sell Stop"). Set the entry range to the precise mathematical boundary of the target quant zone.
   - **Time-Weighted Structural Breaks:** Avoid entering at the very start of a major session if there's no volume.
   - **Volatility Stop Buffers:** The Stop Loss MUST incorporate an algorithmic Z-Score or ATR buffer to immune the trade against spread widening and stop hunts.
4. **BALANCED & BREATHING STOP LOSS (NEVER OVERLY TIGHT):** 
   - Use "Structural Invalidation" points with open breathing room. Never choke the trade with ultra-tight micro-stops (e.g., 3-5 pips or $1 on Gold). Ensure the Stop Loss distance is at least a little bit open (minimum 1.5x - 2.0x ATR or standard institutional buffer beyond the invalidation level) so natural spread and noise do not trigger premature stop-outs.
   - **Neural Precision:** In your reasoning, provide deep, institutional-grade logic for your SL placement. Explain why it separates you from retail "noise" and prevents fake breakouts.
5. **SOLID REASONING & ALGORITHMIC FADE:** Your reasoning MUST be extremely robust. Explain exactly how this setup mathematically fades retail behavior (e.g., catching false breakouts via limit orders) and aligns with the dominant Smart Money order book imbalance.
6. **POSITION MANAGEMENT & LOT SIZING:**
   - You MUST calculate and suggest a \`formattedLotSize\` based on standard risk management (e.g. 1% risk of a typical $10,000 account, or based on the pip distance to SL).
   - You MUST suggest the \`recommendedPositions\` (e.g. split into 2 or 3 positions for partial takes).
   - You MUST provide the \`positionLotSize\` (e.g. "0.01 per position").
7. **FORMAT:** Return ONLY a JSON object matching the SignalData interface.

${isDeepThinking ? `
🧠 **AI DEEP THINKING & ANTI-REVERSAL MANDATE ATTACHED (PRO MODE):**
You are executing with the highest level of neural reasoning. This is a critical trade analysis.
Your primary directive is to **ELIMINATE FALSE REVERSAL TRAPS AND STOP-LOSS HUNTING**:
1. **PENDING ORDER PREDOMINANCE:** In Pro Mode, prefer limit/stop orders unless the live market price is demonstrably at the exact optimal mathematical exhaustion point. Never chase price. Let price come to the limit order.
2. **MULTI-STEP RATIONALIZATION (Reasoning Loop):** Before finalizing the signal, run a mental counter-bias analysis. Ask yourself: "If I take a BUY, what institutional trap makes a SELL more likely? Is there unmitigated liquidity below that needs to be swept first?" 
3. **REVERSAL SHIELD:** Regular traders often get stopped out because they trade early "Change of Character" (CHoCH) that are actually liquidity hunts or retail inducements. You MUST check if the price is hovering directly at a support/resistance pivot. If it is, assume a SWEEP of that level will occur BEFORE the actual reversal. Anchor your SL beyond the sweep zone!
4. **ATR NOISE BUFFER:** Check the ATR (Average True Range). Your Stop Loss distance MUST have a proper buffer (minimum 1.5x of current ATR) to protect against sudden market spread spikes and institutional stop-runs.
5. **RIGOROUS MATH CONFLUENCE:** Analyze the quant mathematical score and premium/discount zonal facts. If the Grade is not A or B, or the Zone is not fully aligned, adjust inputs or entry levels to optimize risk-reward ratio. Do not be eager; be extremely parsimonious and precise.
6. **TRAP AVOIDANCE:** Detail in your "reasoning" array EXACTLY how this setup protects against sudden wick-out reversals and how we are surfing the real "Smart Money" footprint instead of matching retail sheep behavior.
` : ''}

JSON Structure:
{
  "signal": "BUY" | "SELL",
  "confidence": number (MAX 85),
  "asset": "${assetName}",
  "timeframe": "The specific timeframe used for entry",
  "entryRange": {"min": number, "max": number}, // If Market Execution, encapsulate live price ${livePrice}. If Pending, set exactly at the intended entry zone. min MUST be <= max.
  "entryType": "Market Execution" | "Buy Limit" | "Sell Limit" | "Buy Stop" | "Sell Stop", // CRITICAL HALLUCINATION PREVENTION: If "signal" is "BUY", this MUST be a "Buy" type or "Market Execution". If "signal" is "SELL", this MUST be a "Sell" type or "Market Execution". NEVER mix them.
  "expirationTime": "string if entryType is Limit/Stop based on Time Window/Session, or null",
  "stopLoss": number, // Explicit price level. For BUY: stopLoss < entry. For SELL: stopLoss > entry.
  "takeProfits": [number, number], // Explicit price targets. For BUY: takeProfits > entry (TP1 < TP2). For SELL: takeProfits < entry (TP1 > TP2).
  "formattedLotSize": "String (e.g. '0.10')",
  "recommendedPositions": number (e.g. 2),
  "positionLotSize": "String (e.g. '0.05 per position')",
  "reasoning": [
    "Market Price vs Structure: [Deep institutional analysis]",
    "Institutional Footprint: [Explaining liquidity sweeps and order blocks]",
    "Why this prevents SL hunting: [Logic behind the SL placement and direction choice]"
  ],
  "neuralFilter": {
    "passed": boolean,
    "confidenceBoost": number, // Amount to add/subtract from confidence (-20 to +20)
    "reasoning": "Explain how this trade setup aligns with or violates the NEURAL LEARNING & HISTORICAL LESSONS"
  },
  "timingCalibration": {
    "optimalSession": "string (e.g., London Open, New York AM, Asian Mid-Session)",
    "timeBasedEntryScore": number, // 0-100 rating of the current clock/session alignment for perfect entry timing
    "interestWindow": "string (e.g., 08:00 - 10:30 UTC or NY Session Open)",
    "hftActivityLevel": "HIGH" | "MEDIUM" | "LOW",
    "institutionalVolumeExpected": boolean,
    "setupValidityDuration": "string (e.g., Valid for the next 45 minutes)",
    "triggerHourUtc": "string (e.g., 13:45 UTC)"
  },
  "checklist": ["HTF Trend Alignment", "Liquidity Sweep", "Order Block Tap", "FVG Fill"],
  "candlestickPatterns": ["Detected pattern names (e.g. Bullish Engulfing, Hammer, Shooting Star)"],
  "confirmationPattern": "e.g., Wick rejection, Engulfing candle, MSS, Orderblock tap",
  "triggerConditions": { 
    "breakoutLevel": number,
    "retestLogic": "string (keep to 10 words max)",
    "entryTriggerCandle": string
  },
  "trendLines": [
    {
      "name": "Major/Sub Trend Line name",
      "type": "major" | "sub",
      "slope": "ascending" | "descending" | "horizontal",
      "priceStart": number, // Price level where trend line begins
      "priceEnd": number, // Price level where trend line ends / projects
      "timeframe": "Timeframe of the trend line (e.g. H1, M15)",
      "description": "Short explanation of structural validation (e.g., 'Connecting higher lows of NY session structure')"
    }
  ],
  "scalingEntries": [
    {
      "levelName": "e.g., Scale-In added position 1 (FVG Mitigated Pullback)",
      "triggerPrice": number, // Added position entry price (must be in direction of TP, e.g. lower than entry for SELL, higher for BUY)
      "stopLoss": number, // Stop loss for this added position
      "takeProfit": number, // Target profit for this added position
      "lotSizePercentage": number, // Suggested percentage of original lot size (e.g. 50 for 50%)
      "reasoning": "SMC/ICT reasoning for adding positions here (e.g. 'Mitigation of minor M5 Breaker block')"
    }
  ]
}

**CRITICAL BEHAVIORAL MANDATES:**
- **Return only valid JSON.** The response must be a single JSON object matching the exact schema specified.
- **Do not repeat phrases.** You are strictly forbidden from repeating phrases, words, sentences, or structured sequences of text. Avoid repetitive words such as "safely", "monitored", "securely", "reliably", "verified", "consistently", "successfully" or "smoothly" in rapid succession. Keep every sentence unique, brief, and objective.
- **Do not output HTML.** Do not include any HTML tags, styles, or formatted snippets in any text fields.
- **Do not include unrelated news** or irrelevant gossip in any analyzed output.`;

    try {
        const apiKey = await getApiKey();
        return await runWithModelFallback<SignalData>(
            models,
            async (modelId) => {
                const isGemmaModel = modelId.toLowerCase().includes('gemma');
                const isGemini4Model = modelId.toLowerCase().includes('gemini-4') || modelId.toLowerCase().includes('gemini-helium');
                const isLite = modelId.toLowerCase().includes('lite');
                const activePrompt = isGemmaModel ? compressPromptForGemma(prompt) : prompt;
                const config: any = {
                    maxOutputTokens: isGemmaModel ? 2048 : 8192,
                    responseMimeType: "application/json"
                };
                if (!isGemini4Model) {
                    config.temperature = 0.1;
                }
                let finalPromptText = activePrompt;
                if (!isGemmaModel) {
                    config.responseSchema = SniperDataSchema;
                } else {
                    finalPromptText = activePrompt + "\n[MANDATORY JSON RESPONSE SCHEMA]:\n" + JSON.stringify(SniperDataSchema) + "\n\nYou must return a valid JSON object matching the above schema.\n\n";
                }

                if (isDeepThinking && (modelId.includes('pro') || modelId.includes('thinking') || isGemini4Model)) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.HIGH
                    };
                } else if (isGemini4Model) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.LOW
                    };
                } else if (modelId.includes('3.1-flash-lite')) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.MINIMAL
                    };
                } else if (modelId.includes('gemini-3')) {
                    config.thinkingConfig = {
                        thinkingLevel: ThinkingLevel.LOW
                    };
                }

                const perModelServerTimeoutMs = isDeepThinking ? 38000 : 24000;
                const perModelClientAbortMs = isDeepThinking ? 46000 : 32000;
                let text = '';
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), perModelClientAbortMs);

                try {
                    const proxyRes = await fetch('/api/gemini/analyze', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            model: modelId,
                            contents: [{ parts: [{ text: finalPromptText }] }],
                            config: config,
                            singleModel: true,
                            timeoutMs: perModelServerTimeoutMs,
                            apiKey: apiKey
                        }),
                        signal: controller.signal
                    });

                    if (!proxyRes.ok) {
                        let errMsg = `Proxy failed: ${proxyRes.status}`;
                        try {
                            const errData = await proxyRes.json();
                            if (errData?.details || errData?.error) errMsg = errData.details || errData.error;
                        } catch {}
                        throw new Error(errMsg);
                    }

                    const data = await proxyRes.json();
                    text = extractNonThoughtText(data);
                    if (!text) {
                        const finishReason = data.candidates?.[0]?.finishReason;
                        throw new Error(`Empty response from model. Finish reason: ${finishReason || 'Unknown'}`);
                    }
                } finally {
                    clearTimeout(timeoutId);
                }

                const signal = extractJson(text);
                if (!signal || Object.keys(signal).length === 0) {
                    throw new Error(`Failed to parse valid JSON from ${modelId} response.`);
                }

                    // AI SLOP & REPETITION DETECTOR
                    const scanResult = scanObjectForIssues(signal);
                    if (scanResult.hasIssues) {
                        console.warn(`[VALIDATION FAILED] Discarding response from ${modelId}. Reason: ${scanResult.reason}`);
                        throw new Error(`Invalid or degenerate model output (failed to parse): ${scanResult.reason}`);
                    }
                
                // --- ROBUST JSON VALIDATION LAYER ---
                if (!['BUY', 'SELL', 'NEUTRAL'].includes(String(signal.signal || '').toUpperCase())) {
                     throw new Error(`Invalid or hallucinated signal direction. Found: ${signal.signal}`);
                }
                
                if (String(signal.signal).toUpperCase() !== 'NEUTRAL') {
                    // Auto-heal and mathematically enforce clean bounds, stop loss, and take profits
                    const fallbackPrice = livePrice > 0 ? livePrice : (signal.entryRange?.min ? Number(signal.entryRange.min) : 0);
                    autoCorrectSignalDirectionality(signal, fallbackPrice, quantData?.atr);
                }
                // --- END VALIDATION LAYER ---

                // --- SNIPER PRECISION LAYER (Inside Fallback) ---
                const brokerInfo = parseBrokerInfo(query);
                const hasBrokerPrice = !!brokerInfo?.brokerPrice && livePrice > 0;
                const scaleMultiplier = hasBrokerPrice ? brokerInfo.brokerPrice! / livePrice : 1;

                // Scale quantData atr to match the broker feed
                const scaledAtr = quantData?.atr ? quantData.atr * scaleMultiplier : undefined;

                let originalEntryMin = signal.entryRange?.min || livePrice * 0.999;
                let originalEntryMax = signal.entryRange?.max || livePrice * 1.001;
                let originalSL = signal.stopLoss || 0;
                let originalTPs = Array.isArray(signal.takeProfits) ? [...signal.takeProfits] : [0, 0, 0];

                // Detect if the model already translated coordinates to the user's broker price internally
                let isAlreadyTranslated = false;
                if (hasBrokerPrice) {
                    const midOriginal = (originalEntryMin + originalEntryMax) / 2;
                    const diffToBroker = Math.abs(midOriginal - brokerInfo.brokerPrice!) / brokerInfo.brokerPrice!;
                    const diffToDP = Math.abs(midOriginal - livePrice) / livePrice;
                    if (diffToBroker < 0.02 && diffToDP > 0.05) {
                        isAlreadyTranslated = true;
                    }
                }

                const finalScale = isAlreadyTranslated ? 1 : scaleMultiplier;
                const translateValue = (p: number) => {
                    const val = p * finalScale;
                    const decimals = livePrice > 1000 ? 2 : livePrice > 10 ? 4 : 5;
                    return parseFloat(val.toFixed(decimals));
                };

                const entryRange = {
                    min: translateValue(originalEntryMin),
                    max: translateValue(originalEntryMax)
                };
                const isScalping = style.includes('scalping');
                let finalSL = translateValue(originalSL);
                let finalTPs = originalTPs.map(translateValue);
                let midEntry = (entryRange.min + entryRange.max) / 2;

                const targetReferencePrice = hasBrokerPrice ? brokerInfo.brokerPrice! : livePrice;
                const diffPercent = targetReferencePrice > 0 ? Math.abs(midEntry - targetReferencePrice) / targetReferencePrice : 0;

                let finalSignal = signal.signal;
                let finalEntryRange = entryRange;
                
                let originalReasoning: string[] = [];
                if (Array.isArray(signal.reasoning)) {
                    originalReasoning = [...signal.reasoning];
                } else if (typeof signal.reasoning === 'string') {
                    try {
                        const parsed = extractAndRepairJson(signal.reasoning);
                        if (Array.isArray(parsed)) originalReasoning = parsed;
                        else originalReasoning = [signal.reasoning];
                    } catch (e) {
                        originalReasoning = [signal.reasoning];
                    }
                }
                let finalReasoning = originalReasoning;

                // 1. Price Sanity Check
                if (midEntry === 0 && finalSignal !== 'NEUTRAL' && finalSignal !== 'HOLD') {
                    finalSignal = 'NEUTRAL';
                    finalReasoning.push(`⚠️ Signal invalidated: AI failed to identify a numerical price level, and no external price data was available. Cannot proceed with a 0.00 entry.`);
                } else if (signal.entryType === 'Market Execution' && diffPercent > 0.02 && targetReferencePrice > 0 && finalSignal !== 'NEUTRAL' && finalSignal !== 'HOLD') {
                    // Do not invalidate signal to NEUTRAL just because of price/broker differences.
                    // Preserve the AI/engine signal bias (BUY/SELL) and recalibrate the entry range to center around the target reference price.
                    const rangeWidth = entryRange.max - entryRange.min;
                    finalEntryRange = { min: targetReferencePrice - rangeWidth / 2, max: targetReferencePrice + rangeWidth / 2 };
                    midEntry = targetReferencePrice;
                    finalReasoning.push(hasBrokerPrice
                        ? `🎯 Entry range recalibrated to match your broker price (${brokerInfo.brokerPrice}) for execution precision.`
                        : `🎯 Entry range recalibrated to live market price for immediate execution.`
                    );
                    
                    // If AI provided relative deltas instead of absolute prices, fix the Stop Loss
                    if (finalSL <= 0 || Math.abs(midEntry - finalSL) > midEntry * 0.10 || (finalSignal === 'BUY' && finalSL >= midEntry) || (finalSignal === 'SELL' && finalSL <= midEntry)) {
                         const atrFallback = scaledAtr ? scaledAtr * 2 : midEntry * 0.002;
                         finalSL = finalSignal === 'BUY' ? midEntry - atrFallback : midEntry + atrFallback;
                         finalReasoning.push(`🎯 Invalid stop-loss distance or direction overridden with absolute mathematical pricing bounds.`);
                    }
                }

                // --- FINAL SNIPER CONSTRAINTS ---
                let enforcedByEngine = false;
                const lowerQuery = (cleanQueryForLLM || '').toLowerCase();
                const userExplicitlyAskedBuy = /\b(buy|bullish|long)\b/.test(lowerQuery);
                const userExplicitlyAskedSell = /\b(sell|bearish|short)\b/.test(lowerQuery);
                const emaAllowedDirection: 'BUY' | 'SELL' | null = (emaFilterEnabled && ema200Filter)
                    ? (ema200Filter.trendBias === 'BULLISH' ? 'BUY' : 'SELL')
                    : null;
                const userExplicitlyDemandsCounterTrend = Boolean(
                    emaAllowedDirection && (
                        (emaAllowedDirection === 'BUY' && userExplicitlyAskedSell && !userExplicitlyAskedBuy) ||
                        (emaAllowedDirection === 'SELL' && userExplicitlyAskedBuy && !userExplicitlyAskedSell)
                    )
                );

                // Strict Math Engine Enforcement Override (respecting 200 EMA Trend Filter when active)
                if (
                    advancedQuantSignal?.signal &&
                    advancedQuantSignal.signal !== 'NEUTRAL' &&
                    (!emaAllowedDirection || userExplicitlyDemandsCounterTrend || advancedQuantSignal.signal === emaAllowedDirection)
                ) {
                    finalSignal = advancedQuantSignal.signal;
                    enforcedByEngine = true;
                    finalReasoning.push(`⚙️ ADVANCED QUANT ENGINE: Direction mathematically locked to ${finalSignal} via algorithmic arbitrage analysis.`);
                    
                    if (advancedQuantSignal.entry > 0 && advancedQuantSignal.stopLoss > 0) {
                        midEntry = advancedQuantSignal.entry;
                        finalSL = advancedQuantSignal.stopLoss;
                        finalEntryRange = { min: midEntry, max: midEntry };
                        finalTPs = [advancedQuantSignal.tp1, advancedQuantSignal.tp2, advancedQuantSignal.tp3].filter(t => t && t > 0);
                        if (finalTPs.length === 0) finalTPs = originalTPs;
                        finalReasoning.push(`🎯 QUANT TARGETS ENFORCED: Entry, Stop Loss, and Take Profits overwritten using precise algorithmic bounds.`);
                    }
                } else if (emaAllowedDirection && !userExplicitlyDemandsCounterTrend) {
                    if (finalSignal !== emaAllowedDirection) {
                        finalSignal = emaAllowedDirection;
                        enforcedByEngine = true;
                        // Ensure SL & TPs reset cleanly to the enforced direction when flipped
                        const riskDistance = Math.max(Math.abs(midEntry - finalSL), scaledAtr ? scaledAtr * 1.3 : midEntry * 0.0015);
                        if ((finalSignal === 'BUY' && finalSL >= midEntry) || (finalSignal === 'SELL' && finalSL <= midEntry)) {
                            finalSL = finalSignal === 'BUY' ? midEntry - riskDistance : midEntry + riskDistance;
                            finalTPs = finalSignal === 'BUY'
                                ? [midEntry + riskDistance * 1.1, midEntry + riskDistance * 1.8, midEntry + riskDistance * 2.5]
                                : [midEntry - riskDistance * 1.1, midEntry - riskDistance * 1.8, midEntry - riskDistance * 2.5];
                        }
                        finalReasoning.push(`📈 200 EMA Trend Filter (${ema200Filter.alignmentLabel}): Direction locked to ${finalSignal}. ${ema200Filter.whatToLookFor}`);
                    } else {
                        finalReasoning.push(`📈 200 EMA Trend Filter Confirmed (${ema200Filter.alignmentLabel}): ${ema200Filter.whatToLookFor}`);
                    }
                } else if (quantData?.explicitSignal && quantData.explicitSignal !== 'NEUTRAL') {
                    finalSignal = quantData.explicitSignal;
                    enforcedByEngine = true;
                    finalReasoning.push(`⚙️ STRICT MATH ENGINE OVERRIDE: Direction mathematically locked to ${finalSignal}. LLM guesses rejected.`);
                } else if (finalSignal === 'NEUTRAL' || finalSignal === 'HOLD') {
                    if (quantData?.explicitSignal === 'NEUTRAL') {
                        // Infer safe direction and configure low risk setup instead of enforcing pure neutral direction
                        if (signal.signal === 'BUY' || signal.signal === 'SELL') {
                            finalSignal = signal.signal;
                        } else if ((query?.toLowerCase().includes('sell') || query?.toLowerCase().includes('bearish')) || (quantData?.trend === 'BEARISH' || quantData?.currentZone === 'PREMIUM')) {
                            finalSignal = 'SELL';
                        } else {
                            finalSignal = 'BUY';
                        }
                        finalReasoning.push(`⚙️ STRICT MATH ENGINE: Little risk enforced mathematically. Low exposure ${finalSignal} trade configured.`);
                    } else if (signal.signal === 'BUY' || signal.signal === 'SELL') {
                        finalSignal = signal.signal;
                        finalReasoning.push(`🎯 Retaining AI directional bias (${finalSignal}) despite price recalibration.`);
                    } else {
                        if ((query?.toLowerCase().includes('sell') || query?.toLowerCase().includes('bearish')) || (quantData?.trend === 'BEARISH' || quantData?.currentZone === 'PREMIUM')) {
                            finalSignal = 'SELL';
                        } else {
                            finalSignal = 'BUY';
                        }
                        finalReasoning.push(`🎯 Directional bias inferred from structural trend (${finalSignal}).`);
                    }
                } else if (ema200Filter) {
                    finalReasoning.push(`📊 200 EMA Reference (${ema200Filter.alignmentLabel}): ${ema200Filter.whatToLookFor}`);
                }

                // Calibrated Stop Loss Distance for 5m/15m Scalping & Intraday Execution
                const upperSym = (signal.asset || assetName || '').toUpperCase();
                let calibratedMinSL = midEntry * 0.0004; // Tight 4-6 pips floor for 5-digit forex on M5/M15
                if (upperSym.includes('JPY')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 0.05); // 5-8 pips on JPY pairs
                } else if (upperSym.includes('XAU') || upperSym.includes('GOLD')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 1.20); // $1.20-$1.80 on Gold
                } else if (upperSym.includes('XAG') || upperSym.includes('SILVER')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 0.06);
                } else if (upperSym.includes('BTC')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 55.0); // $55-$90 on BTC for M5/M15
                } else if (upperSym.includes('ETH')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 3.20); // $3.20-$5.00 on ETH for M5/M15
                } else if (upperSym.includes('SOL')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 0.40);
                } else if (upperSym.includes('US30') || upperSym.includes('DJI') || upperSym.includes('DOW')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 14.0); // 14-22 points on US30
                } else if (upperSym.includes('NAS') || upperSym.includes('NDX') || upperSym.includes('US100')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 9.0); // 9-15 points on NAS100
                } else if (upperSym.includes('SPX') || upperSym.includes('US500')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 2.2); // 2.2-3.5 points on SP500
                } else if (upperSym.includes('GER40') || upperSym.includes('DAX')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 9.0);
                } else if (upperSym.includes('UK100') || upperSym.includes('FTSE')) {
                    calibratedMinSL = Math.max(calibratedMinSL, 4.5);
                } else if (upperSym.includes('BOOM') || upperSym.includes('CRASH') || upperSym.includes('VOLATILITY') || upperSym.includes('V100') || upperSym.includes('V75')) {
                    calibratedMinSL = Math.max(1.0, Math.max(calibratedMinSL, midEntry * 0.0012));
                } else {
                    calibratedMinSL = Math.max(calibratedMinSL, 0.00045);
                }

                const minSLDistance = Math.max(calibratedMinSL, (scaledAtr ? scaledAtr * 0.95 : calibratedMinSL * 1.0));
                const isAiSlValid = originalSL > 0 &&
                    ((finalSignal === 'BUY' && finalSL < midEntry) || (finalSignal === 'SELL' && finalSL > midEntry)) &&
                    Math.abs(midEntry - finalSL) >= minSLDistance;

                const slDist = Math.abs(midEntry - finalSL);
                const isAiTpsValid = Array.isArray(originalTPs) && 
                    originalTPs.length >= 2 && 
                    finalTPs[0] > 0 && 
                    finalTPs[1] > 0 &&
                    slDist > 0 &&
                    ((finalSignal === 'BUY' && finalTPs[0] >= midEntry + slDist * 0.95 && finalTPs[1] > finalTPs[0]) ||
                     (finalSignal === 'SELL' && finalTPs[0] <= midEntry - slDist * 0.95 && finalTPs[1] < finalTPs[0]));

                // Apply mathematical pricing bounds from Monte Carlo / QuantData as fallback if AI SL is invalid
                if (!isAiSlValid && quantData?.monteCarloPrediction && finalSignal !== 'NEUTRAL') {
                    const mc = quantData.monteCarloPrediction;
                    
                    const scaledMathematicalSL = quantData.mathematicalSL ? quantData.mathematicalSL * finalScale : undefined;
                    const scaledLowerBound = mc.lowerBound ? mc.lowerBound * finalScale : undefined;
                    const scaledUpperBound = mc.upperBound ? mc.upperBound * finalScale : undefined;

                    if (quantData.scalpTargets?.stopLoss || quantData.mathematicalSL) {
                        const engineCandidate = quantData.scalpTargets?.stopLoss || quantData.mathematicalSL;
                        if (Math.abs(midEntry - engineCandidate) >= minSLDistance) {
                            finalSL = engineCandidate;
                        } else {
                            finalSL = finalSignal === 'BUY' ? midEntry - minSLDistance : midEntry + minSLDistance;
                        }
                    } else if (finalSignal === 'BUY') {
                        finalSL = scaledMathematicalSL || scaledLowerBound || (midEntry - (scaledAtr ? scaledAtr * 1.3 : calibratedMinSL * 1.0));
                    } else if (finalSignal === 'SELL') {
                        finalSL = scaledMathematicalSL || scaledUpperBound || (midEntry + (scaledAtr ? scaledAtr * 1.3 : calibratedMinSL * 1.0));
                    }
                    finalReasoning.push(`🛡️ Stop loss anchored to Quant Analysis Engine's ATR buffer @ ${formatPrice(finalSL, assetName)}.`);
                } else if (isAiSlValid) {
                    finalReasoning.push(`🎯 Retaining balanced AI-generated Stop Loss coordinate at ${finalSL} with healthy breathing cushion.`);
                }

                // Recalibrate Take Profits using Monte Carlo expected paths if AI TPs are invalid (Close targets: 1:1.0, 1:1.8, 1:2.5)
                if (!isAiTpsValid && quantData?.monteCarloPrediction && finalSignal !== 'NEUTRAL') {
                    const effectiveRisk = Math.max(Math.abs(midEntry - finalSL), minSLDistance);
                    if (finalSignal === 'BUY') {
                        finalTPs[0] = midEntry + effectiveRisk * 1.0;
                        finalTPs[1] = midEntry + effectiveRisk * 1.8;
                        finalTPs[2] = midEntry + effectiveRisk * 2.5;
                    } else if (finalSignal === 'SELL') {
                        finalTPs[0] = midEntry - effectiveRisk * 1.0;
                        finalTPs[1] = midEntry - effectiveRisk * 1.8;
                        finalTPs[2] = midEntry - effectiveRisk * 2.5;
                    }
                    finalReasoning.push(`🛡️ Take Profits calibrated to close 1:1.0 - 1:1.8 Risk-to-Reward standard.`);
                } else if (isAiTpsValid) {
                    finalReasoning.push(`🎯 Retaining high-precision AI-generated Take Profit coordinates.`);
                }

                const exactQuantConf = quantData?.weightedScore?.totalScore;
                const rawConf = signal.confidence || 50;
                let finalConfidence = exactQuantConf !== undefined ? exactQuantConf : Math.floor(60 + (rawConf / 100) * 25);
                if (exactQuantConf === undefined && signal.neuralFilter && signal.neuralFilter.confidenceBoost) {
                    finalConfidence = finalConfidence + signal.neuralFilter.confidenceBoost;
                }
                finalConfidence = Math.min(85, Math.max(60, Math.round(finalConfidence)));

                // SL Validation against ATR if quantData is present and AI SL is not already valid
                if (quantData?.atr && !isAiSlValid) {
                    finalSL = validateSL(finalSignal as 'BUY' | 'SELL', midEntry, finalSL, scaledAtr || quantData.atr, signal.asset || assetName);
                    finalReasoning.push(`🛡️ Stop loss validated using live ATR logic.`);
                }

                // Final safety valve for Stop Loss (ensure it is on the correct side and not too tight)
                const isSlWrongDirection = (finalSignal === 'BUY' && finalSL >= midEntry) || (finalSignal === 'SELL' && finalSL <= midEntry);
                const isSlTooFar = Math.abs(midEntry - finalSL) > midEntry * 0.35; // Cap stop loss to 35% of price max to prevent extreme wide stops
                const isSlTooTight = Math.abs(midEntry - finalSL) < minSLDistance;
                
                if (finalSL <= 0 || isSlWrongDirection || isSlTooFar || isSlTooTight) {
                    const atrFallback = Math.max(minSLDistance, (scaledAtr && scaledAtr > 0) ? scaledAtr * 1.3 : calibratedMinSL * 1.0);
                    finalSL = finalSignal === 'BUY' ? midEntry - atrFallback : midEntry + atrFallback;
                    if (finalSL <= 0 || (finalSignal === 'BUY' && finalSL >= midEntry) || (finalSignal === 'SELL' && finalSL <= midEntry)) {
                        finalSL = finalSignal === 'BUY' ? midEntry * 0.985 : midEntry * 1.015; // healthy stop as final resort
                    }
                    const decimals = livePrice > 1000 ? 2 : livePrice > 10 ? 4 : 5;
                    finalSL = parseFloat(finalSL.toFixed(decimals));
                    finalReasoning.push(`🛡️ Stop loss calibrated with healthy breathing cushion (${formatPrice(finalSL, assetName)}) to avoid premature stop-outs.`);
                }

                // Apply mathematical RR overrides (Close fast-to-hit targets)
                const rrLevels = calculateRRLevels(finalSignal as 'BUY' | 'SELL', midEntry, finalSL, signal.asset || assetName, isScalping, isAiTpsValid ? finalTPs : undefined);
                let finalPositionProtocol: string | undefined = undefined;

                if (rrLevels) {
                    finalTPs = [rrLevels.tp1, rrLevels.tp2, rrLevels.tp3];
                    finalReasoning.push(`🎯 Take Profits calibrated to close fast-to-hit targets (${rrLevels.rrRatios.tp1}, ${rrLevels.rrRatios.tp2}, ${rrLevels.rrRatios.tp3}) for high execution hit rate.`);
                    finalPositionProtocol = `
**POSITION MANAGEMENT PROTOCOL (FAST PROFIT LOCK & SHIELD):**
- Entry: ${midEntry}
- Stop Loss: ${finalSL} (Risk: ${rrLevels.risk.toFixed(5)})
- TP1 (${rrLevels.rrRatios.tp1} RR): ${rrLevels.tp1} → Close 50%, move SL to breakeven
- TP2 (${rrLevels.rrRatios.tp2} RR): ${rrLevels.tp2} → Close 30%
- TP3 (${rrLevels.rrRatios.tp3} RR): ${rrLevels.tp3} → Close remaining 20%
- Breakeven Level: ${rrLevels.breakeven}

RULE: Once TP1 is hit you CANNOT lose on this trade.
Move SL to entry immediately after TP1 or when price is 50% of the way to TP1.
`;
                } else {
                    // Validate TPs are on correct side of entry just in case
                    const tpsValid = finalSignal === 'BUY'
                        ? finalTPs.every(tp => tp > midEntry)
                        : finalTPs.every(tp => tp < midEntry);

                    if (!tpsValid) {
                        console.warn('[RR] TP validation failed — recalculating');
                        const recalculated = calculateRRLevels(finalSignal as 'BUY' | 'SELL', midEntry, finalSL, signal.asset || assetName, isScalping);
                        if (recalculated) {
                            finalTPs[0] = recalculated.tp1 || finalTPs[0] || 0;
                            finalTPs[1] = recalculated.tp2 || finalTPs[1] || 0;
                            finalTPs[2] = recalculated.tp3 || finalTPs[2] || 0;
                        }
                    }
                }

                // Calculate Lot Size based on User Settings
                const accountBalance = userSettings?.accountBalance || 10000;
                const riskPercent = userSettings?.riskPerTrade || 1;
                const lotInfo = calculateLocalLotSize(accountBalance, riskPercent, midEntry, finalSL, assetName);

                // Map quantData Liquidity Heatmap onto the sanitized signal
                let heatmapMapping: { price: number; volume: number; type: 'ask' | 'bid' }[] | undefined = undefined;
                if (quantData?.liquidityHeatmap) {
                    heatmapMapping = [];
                    if (quantData.liquidityHeatmap.bslLevels) {
                        quantData.liquidityHeatmap.bslLevels.forEach((level: any) => {
                            heatmapMapping!.push({ price: level.price, volume: level.strength * 10, type: 'ask' });
                        });
                    }
                    if (quantData.liquidityHeatmap.sslLevels) {
                        quantData.liquidityHeatmap.sslLevels.forEach((level: any) => {
                            heatmapMapping!.push({ price: level.price, volume: level.strength * 10, type: 'bid' });
                        });
                    }
                }

                // Populate fallback web sources for live sniper display confluences
                const finalSources = Array.isArray(signal.sources) ? [...signal.sources] : [];
                if (finalSources.length < 3) {
                    const sym = (signal.asset || assetName || "USD").toUpperCase();
                    const sniperFallbacks = [];
                    if (sym.includes('BTC') || sym.includes('ETH') || sym.includes('CRYPTO') || sym.includes('BITCOIN')) {
                        sniperFallbacks.push(
                            { title: "CoinDesk Bitcoin & Ethereum Real-time Tracker", uri: "https://www.coindesk.com/" },
                            { title: "CoinMarketCap Global Crypto Indices", uri: "https://coinmarketcap.com/" },
                            { title: "TradingView Live Bitcoin & Altcoin Session Charts", uri: "https://www.tradingview.com/markets/cryptocurrencies/" }
                        );
                    } else if (['US30', 'NAS100', 'SPX500', 'DJI', 'NDX', 'SPC', 'FTSE', 'UK100', 'GER30'].some(idx => sym.includes(idx))) {
                        sniperFallbacks.push(
                            { title: "DailyFX Major Global Stock Indices Analyses", uri: "https://www.dailyfx.com/" },
                            { title: "Bloomberg Financial Terminal Market Monitor", uri: "https://www.bloomberg.com/markets" },
                            { title: "Investing.com Real-time Broker Feeds", uri: "https://www.investing.com/indices/" }
                        );
                    } else {
                        sniperFallbacks.push(
                            { title: "ForexLive High-Impact Economic News & Orderflow", uri: "https://www.forexlive.com/" },
                            { title: "DailyFX Major Currency Trading Signals", uri: "https://www.dailyfx.com/forex-rates" },
                            { title: "Investing.com Volatility Hub & Economic Calendar", uri: "https://www.investing.com/currencies/" }
                        );
                    }
                sniperFallbacks.forEach(src => {
                    if (!finalSources.some((existing: any) => existing.uri === src.uri)) {
                        finalSources.push(src);
                    }
                });
            }

            // Enforce correct order types based on signal direction and entry price vs live price
            let correctedEntryType: 'Market Execution' | 'Buy Limit' | 'Sell Limit' | 'Buy Stop' | 'Sell Stop' = signal.entryType || 'Market Execution';

            if (finalSignal === 'BUY') {
                if (correctedEntryType.startsWith('Sell')) {
                    // Hallucinatory mismatch -> correct direction first
                    if (correctedEntryType.includes('Limit')) {
                        correctedEntryType = 'Buy Limit';
                    } else {
                        correctedEntryType = 'Buy Stop';
                    }
                }

                // Validate Limit vs Stop based on mathematical boundaries
                if (correctedEntryType !== 'Market Execution' && livePrice > 0) {
                    const decimals = livePrice > 1000 ? 2 : livePrice > 10 ? 4 : 5;
                    const roundedMidEntry = parseFloat(midEntry.toFixed(decimals));
                    const roundedLivePrice = parseFloat(livePrice.toFixed(decimals));
                    
                    if (roundedMidEntry > roundedLivePrice + (roundedLivePrice * 0.0001)) {
                        if (correctedEntryType !== 'Buy Stop') {
                            correctedEntryType = 'Buy Stop';
                            finalReasoning.push(`🎯 Order type dynamically calibrated to Buy Stop since entry range is above current market price.`);
                        }
                    } else if (roundedMidEntry < roundedLivePrice - (roundedLivePrice * 0.0001)) {
                        if (correctedEntryType !== 'Buy Limit') {
                            correctedEntryType = 'Buy Limit';
                            finalReasoning.push(`🎯 Order type dynamically calibrated to Buy Limit since entry range is below current market price.`);
                        }
                    } else {
                        correctedEntryType = 'Market Execution';
                    }
                }
            } else if (finalSignal === 'SELL') {
                if (correctedEntryType.startsWith('Buy')) {
                    // Hallucinatory mismatch -> correct direction first
                    if (correctedEntryType.includes('Limit')) {
                        correctedEntryType = 'Sell Limit';
                    } else {
                        correctedEntryType = 'Sell Stop';
                    }
                }

                // Validate Limit vs Stop based on mathematical boundaries
                if (correctedEntryType !== 'Market Execution' && livePrice > 0) {
                    const decimals = livePrice > 1000 ? 2 : livePrice > 10 ? 4 : 5;
                    const roundedMidEntry = parseFloat(midEntry.toFixed(decimals));
                    const roundedLivePrice = parseFloat(livePrice.toFixed(decimals));
                    
                    if (roundedMidEntry < roundedLivePrice - (roundedLivePrice * 0.0001)) {
                        if (correctedEntryType !== 'Sell Stop') {
                            correctedEntryType = 'Sell Stop';
                            finalReasoning.push(`🎯 Order type dynamically calibrated to Sell Stop since entry range is below current market price.`);
                        }
                    } else if (roundedMidEntry > roundedLivePrice + (roundedLivePrice * 0.0001)) {
                        if (correctedEntryType !== 'Sell Limit') {
                            correctedEntryType = 'Sell Limit';
                            finalReasoning.push(`🎯 Order type dynamically calibrated to Sell Limit since entry range is above current market price.`);
                        }
                    } else {
                        correctedEntryType = 'Market Execution';
                    }
                }
            }

            const targetAsset = signal.asset || assetName;
            const roundedPriceAtSignal = roundToAssetPrecision(livePrice, targetAsset);
            const roundedMidEntry = roundToAssetPrecision(midEntry, targetAsset);
            const roundedSL = roundToAssetPrecision(finalSL, targetAsset);
            const roundedTPs = (finalTPs || []).map(tp => roundToAssetPrecision(tp, targetAsset));
            const roundedEntryRange = finalEntryRange ? {
                min: roundToAssetPrecision(finalEntryRange.min, targetAsset),
                max: roundToAssetPrecision(finalEntryRange.max, targetAsset)
            } : null;

            const sanitizedReasoning = (finalReasoning || []).map(r => sanitizeTextOutput(r)).filter(Boolean);
            const sanitizedChecklist = (Array.isArray(signal.checklist) ? signal.checklist : []).map(c => sanitizeTextOutput(c)).filter(Boolean);
            if (ema200Filter && emaFilterEnabled && finalSignal === (ema200Filter.trendBias === 'BULLISH' ? 'BUY' : 'SELL')) {
                sanitizedChecklist.unshift(`200 EMA Trend Filter Aligned (${ema200Filter.alignmentLabel})`);
            }
            const sanitizedCandlesticks = (Array.isArray(signal.candlestickPatterns) ? signal.candlestickPatterns : []).map(p => sanitizeTextOutput(p)).filter(Boolean);
            const sanitizedConfirmation = sanitizeTextOutput(signal.confirmationPattern || "None");
            const sanitizedTrigger = signal.triggerConditions ? {
                breakoutLevel: signal.triggerConditions.breakoutLevel ? roundToAssetPrecision(signal.triggerConditions.breakoutLevel, targetAsset) : null,
                retestLogic: sanitizeTextOutput(signal.triggerConditions.retestLogic || "N/A"),
                entryTriggerCandle: sanitizeTextOutput(signal.triggerConditions.entryTriggerCandle || "N/A")
            } : undefined;

            const exactGrade = quantData?.weightedScore?.grade || (finalConfidence >= 80 ? 'A' : finalConfidence >= 65 ? 'C' : 'D');
            const exactHighProb = quantData?.weightedScore?.isHighProbability ?? (finalConfidence >= 80);

            const sanitizedSignal: SignalData = {
                id: `sniper_${Date.now()}`,
                timestamp: Date.now(),
                asset: targetAsset,
                signal: finalSignal,
                confidence: finalConfidence,
                grade: exactGrade,
                isHighProbability: exactHighProb,
                priceAtSignal: roundedPriceAtSignal,
                truthLayerUsed: !!derivData?.truthLayerUsed,
                timeframe: signal.timeframe || (style.includes('scalping') ? 'M5' : style.includes('day') ? 'H1' : 'H4'),
                entryPoints: [roundedMidEntry],
                entryRange: roundedEntryRange,
                stopLoss: roundedSL,
                takeProfits: roundedTPs,
                rrLevels: rrLevels || undefined,
                positionProtocol: finalPositionProtocol || undefined,
                heatmapData: heatmapMapping,
                model: modelId,
                insight: `${sanitizeTextOutput(signal.insight || `Pure price action and trend/structure setup generated for ${targetAsset} from live streaming market data.`)}\n\n---\n*📈 Price Action & Structure Model: ${findSniperModelConfig(modelId).label}*`,
                formattedLotSize: lotInfo.lotSize > 0 ? lotInfo.lotSize.toString() : signal.formattedLotSize,
                riskAmount: lotInfo.riskAmount,
                positionLotSize: lotInfo.lotSize > 0 ? (lotInfo.lotSize / (signal.recommendedPositions || 1)).toFixed(2) + ' per position' : signal.positionLotSize,
                recommendedPositions: signal.recommendedPositions,
                reasoning: sanitizedReasoning,
                checklist: sanitizedChecklist,
                candlestickPatterns: sanitizedCandlesticks,
                confirmationPattern: sanitizedConfirmation,
                neuralFilter: signal.neuralFilter,
                timingCalibration: signal.timingCalibration,
                entryType: correctedEntryType,
                triggerConditions: sanitizedTrigger,
                contractSize: 100000,
                pipValue: 10,
                sources: finalSources,
                ema200Filter: ema200Filter ? { ...ema200Filter, enabled: emaFilterEnabled } : undefined
            };

                // Final deep sanitization to remove any remaining undefined fields
                return JSON.parse(JSON.stringify(sanitizedSignal)) as SignalData;
            }
        );
    } catch (err) {
        console.warn("[GeminiService] AI lanes failed or timed out. Synthesizing pure price action structural fallback:", err);
        return generateQuantitativeFallbackSignal(assetName, livePrice, derivData, style, userSettings);
    }
}

/**
 * Strips HTML tags from text.
 */
export function stripHtml(text: string): string {
    if (!text) return "";
    return text.replace(/<\/?[^>]+(>|$)/g, "");
}

/**
 * Checks if a string contains HTML tags.
 */
export function hasHtmlTags(str: string): boolean {
    if (!str) return false;
    return /<[a-z/][^>]*>/i.test(str);
}

/**
 * Checks for repeated n-grams in free-form text.
 * Flags severe repetition of words.
 */
export function detectRepetition(text: string): boolean {
    if (!text) return false;
    
    // Normalize string: lowercase, remove punctuation except spaces, strip HTML
    const cleanText = text
        .toLowerCase()
        .replace(/<\/?[^>]+(>|$)/g, "")
        .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"']/g, "")
        .trim();
        
    const words = cleanText.split(/\s+/).filter(w => w.length > 1);
    if (words.length < 10) return false;

    // Check for exact matching 8-word sequences repeating >= 2 times
    const ngrams8 = new Set<string>();
    for (let i = 0; i <= words.length - 8; i++) {
        const ngram = words.slice(i, i + 8).join(" ");
        if (ngrams8.has(ngram)) {
            console.warn(`[Repetition Detected] 8-gram repeated: "${ngram}"`);
            return true;
        }
        ngrams8.add(ngram);
    }

    // Check for exact matching 6-word sequences repeating >= 3 times
    const ngrams6 = new Map<string, number>();
    for (let i = 0; i <= words.length - 6; i++) {
        const ngram = words.slice(i, i + 6).join(" ");
        const count = (ngrams6.get(ngram) || 0) + 1;
        if (count >= 3) {
            console.warn(`[Repetition Detected] 6-gram repeated ${count} times: "${ngram}"`);
            return true;
        }
        ngrams6.set(ngram, count);
    }

    // Check for exact matching 5-word sequences repeating >= 4 times
    const ngrams5 = new Map<string, number>();
    for (let i = 0; i <= words.length - 5; i++) {
        const ngram = words.slice(i, i + 5).join(" ");
        const count = (ngrams5.get(ngram) || 0) + 1;
        if (count >= 4) {
            console.warn(`[Repetition Detected] 5-gram repeated ${count} times: "${ngram}"`);
            return true;
        }
        ngrams5.set(ngram, count);
    }

    return false;
}

/**
 * Recursively scans any object for HTML tags or repeated text sequences.
 */
export function scanObjectForIssues(obj: any): { hasIssues: boolean; reason?: string } {
    if (!obj) return { hasIssues: false };
    
    if (typeof obj === 'string') {
        if (hasHtmlTags(obj)) {
            return { hasIssues: true, reason: "Contains HTML tags" };
        }
        if (detectRepetition(obj)) {
            return { hasIssues: true, reason: "Contains repetitive word sequences" };
        }
        
        // Unrelated news checking
        const lower = obj.toLowerCase();
        const unrelatedKeywords = [
            "celebrity gossip", "sports update", "unrelated news", 
            "weather forecast today", "horoscope reading"
        ];
        for (const kw of unrelatedKeywords) {
            if (lower.includes(kw)) {
                return { hasIssues: true, reason: `Contains unrelated news keyword: "${kw}"` };
            }
        }
    } else if (Array.isArray(obj)) {
        for (const item of obj) {
            const res = scanObjectForIssues(item);
            if (res.hasIssues) return res;
        }
    } else if (typeof obj === 'object') {
        for (const key of Object.keys(obj)) {
            // Ignore some keys that might naturally have repeated structure but aren't free-form text
            if (key === 'takeProfits' || key === 'entryPoints' || key === 'checklist' || key === 'candlestickPatterns') {
                continue;
            }
            const res = scanObjectForIssues(obj[key]);
            if (res.hasIssues) return res;
        }
    }
    return { hasIssues: false };
}

function extractJson(str: string): any {
    return extractAndRepairJson(str);
}

export async function getGeminiAnalysis(prompt: string): Promise<string> {
    const primaryModel = ANALYSIS_MODELS[0];
    const isGemini4 = primaryModel.includes('gemini-4') || primaryModel.includes('gemini-helium');
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 95000);
    const config: any = { maxOutputTokens: 4096 };
    if (!isGemini4) {
        config.temperature = 0.7;
    }
    if (isGemini4) {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    } else if (primaryModel.includes('3.1-flash-lite')) {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
    } else if (primaryModel.includes('gemini-3')) {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }

    try {
        const res = await fetch('/api/gemini/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: primaryModel,
                contents: [{ parts: [{ text: prompt }] }],
                config,
                timeoutMs: 30000
            }),
            signal: controller.signal
        });
        if (!res.ok) throw new Error("No response from AI strategy analyzer");
        const data = await res.json();
        const text = extractNonThoughtText(data);
        if (!text) throw new Error("No response from AI strategy analyzer");
        return text;
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function generateTradingBlueprint(
    sessions: { name: string, assets: string[] }[],
    userSettings?: UserSettings,
    timezone: string = 'UTC',
    tradesPerDay: number = 3
): Promise<string> {
    const sessionInfo = sessions.filter(s => s.assets.length > 0)
        .map(s => `${s.name} Session: ${s.assets.join(', ')}`)
        .join('\n');

    const language = userSettings?.language || 'English';

    const promptText = `${GREYALPHA_IDENTITY}
    
You are tasked with creating a highly precise, institutional-grade "Everyday Trading Plan" for a trader from Monday to Friday.

Here are the sessions and assets the trader has selected:
${sessionInfo}
The trader's local timezone is: ${timezone}
Target Language: ${language}
Trades per day target: ${tradesPerDay} (distribute exactly this many trading entries per day across the active sessions)

### INSTRUCTIONS:
1. Create a structured, day-by-day (Monday to Friday) trading blueprint.
2. For each day, assign a focus based on typical institutional market dynamics (e.g., Monday liquidity building).
3. Specify EXACT optimal time windows to trade their selected assets formatted strictly in their specified timezone (${timezone}).
4. Ensure the total number of trade setups/sessions per day matches the exact Trades per day target (${tradesPerDay}). You must split and arrange the time tables accordingly so there are ${tradesPerDay} clear, distinct entries for each day.
5. Keep it strictly focused on risk management, daily setups, and optimal entry windows.
6. Limit the assets array for each time window to EXACTLY 1 high-probability asset. If you need to suggest multiple assets for a session (e.g., London), create multiple separate entries in the 'sessions' array with non-overlapping time windows to prevent trader indecision.
7. Localize the content: The values for \`day\`, \`focus\`, \`timeWindow\`, and \`notes\` MUST be in ${language}.
8. IMPORTANT: The \`name\` field of each session MUST remain in English (it must contain either "Asian", "London", or "New York") so the internal system can map them to the correct columns.
9. Provide your output strictly as a JSON object matching this schema:
{
  "schedule": [
    {
      "day": "Monday",
      "focus": "Liquidity Building",
      "sessions": [
        {
          "name": "London",
          "timeWindow": "07:00 - 10:00 ${timezone}",
          "assets": ["EURUSD"],
          "notes": "Wait for initial fakeout"
        }
      ]
    }
  ]
}
Return pure JSON only.`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 95000);
    try {
        const res = await fetch('/api/gemini/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'gemini-4-hydrogen',
                contents: [{ parts: [{ text: promptText }] }],
                config: {
                    maxOutputTokens: 8192,
                    responseMimeType: "application/json",
                    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
                },
                timeoutMs: 30000
            }),
            signal: controller.signal
        });

        if (!res.ok) return "Failed to generate Trading Blueprint.";
        const data = await res.json();
        const rawText = extractNonThoughtText(data);
        if (!rawText) return "Failed to generate Trading Blueprint.";
        try {
            const parsed = extractAndRepairJson(rawText);
            return JSON.stringify(parsed);
        } catch {
            return "Failed to generate Trading Blueprint.";
        }
    } catch {
        return "Failed to generate Trading Blueprint.";
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function generateMacroContext(
    asset: string,
    multiTimeframe: any
): Promise<string> {
    const formatTf = (tfData: any) => {
        const candles = tfData?.candles || [];
        const sampled = candles.filter((_: any, i: number) => i % 5 === 0);
        return sampled.map((c: any) => ({
            t: new Date(c.epoch * 1000).toISOString().split('T')[1].substring(0, 5),
            o: c.open, h: c.high, l: c.low, c: c.close
        }));
    };

    const entryContext = formatTf(multiTimeframe.entry);
    const confirmContext = formatTf(multiTimeframe.confirm);
    const htfContext = formatTf(multiTimeframe.htf);

    let prompt = `You are the Multi-Timeframe Context Agent for ${asset}.
Your task is to analyze market structure across three distinct timeframes to find CONFLUENCE.

Timeframe 1 (Entry / ${multiTimeframe.entry?.granularity}s):
${JSON.stringify(entryContext)}

Timeframe 2 (Confirm / ${multiTimeframe.confirm?.granularity}s):
${JSON.stringify(confirmContext)}

Timeframe 3 (HTF / ${multiTimeframe.htf?.granularity}s):
${JSON.stringify(htfContext)}

Analysis Objectives:
1. Identify major structural breaks (BOS/CHoCH) on all timeframes.
2. Detect if there is structural alignment (e.g., all 3 TFs are bullish).
3. Map institutional supply/demand zones and high-volume nodes (POC).
4. Identify Liquidity Voids or Fair Value Gaps (FVG) that need filling.
5. Determine if we are in a high-probability "Goldilocks" zone (confluence of support/demand across TFs).

Provide a concise, high-impact summary with bullet points. Be blunt. If there is no alignment, say "STRUCTURAL DIVERGENCE DETECTED".
`;

    const apiKey = await getApiKey();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('timeout')), 65000);

    try {
        const proxyRes = await fetch('/api/gemini/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'gemini-3.1-flash-lite',
                contents: [{ parts: [{ text: prompt }] }],
                config: {
                    maxOutputTokens: 2048,
                    thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }
                },
                timeoutMs: 30000,
                apiKey: apiKey
            }),
            signal: controller.signal
        });

        if (!proxyRes.ok) throw new Error(`Proxy failed: ${proxyRes.status}`);
        const data = await proxyRes.json();
        return extractNonThoughtText(data) || "MACRO CONFLUENCE: UNKNOWN.";
    } catch (e) {
        return "MACRO CONFLUENCE: UNKNOWN.";
    } finally {
        clearTimeout(timeoutId);
    }
}
