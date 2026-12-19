import { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { fetchDerivQuote } from '../derivData.js';
import {
  cachedSingleFlight,
  getOrderedKeysForLane,
  isKeyLevelError,
  isModelLevelError,
  keySuffix,
  markKeyResult,
  markModelResult,
  MODEL_TIMEOUT_MS,
  sortModelsByHealth,
  withAbortableTimeout,
} from '../utils/trafficController.js';
import { extractAndRepairJson, extractNonThoughtText } from '../../utils/jsonSanitizer.js';
import {
  analyzeMultiTimeframeMarketStructure,
  getTimeframeHierarchy,
  getExecGranularitySec,
  calculateVolatilityScaledSL,
  getWideBaselineStopLoss,
  QuantitativeMarketStructure,
} from '../../utils/marketStructureEngine.js';

const SETUP_MODELS = [
  'gemini-4-hydrogen',
  'gemini-helium',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
];

export interface PreSetupScanResult {
  asset: string;
  livePrice: number;
  timeframe: string;
  candleContext: {
    count1M: number;
    count1W: number;
    count1D: number;
    count4H: number;
    count1H: number;
    countExec: number;
    execTimeframe: string;
    totalBarsAnalyzed: number;
    firstCandleEpoch: number;
    lastCandleEpoch: number;
    firstCandleIso: string;
    lastCandleIso: string;
    scannedAtIso: string;
  };
  quantStructure: QuantitativeMarketStructure;
}

export async function runPreSetupMarketScan(
  asset: string,
  providedLivePrice?: number,
  providedPrecision?: number,
  timeframe: string = '5M'
): Promise<PreSetupScanResult> {
  const activeTimeframe = (timeframe || '5M').toUpperCase().trim();
  const scanCacheKey = `setup:scan:${asset.toUpperCase().trim()}:${activeTimeframe}`;

  return cachedSingleFlight(scanCacheKey, 5000, 30000, async () => {
    const execGranularity = getExecGranularitySec(activeTimeframe);

    let effectivePrice =
      typeof providedLivePrice === 'number' && !isNaN(providedLivePrice) && providedLivePrice > 0
        ? providedLivePrice
        : 0;

    if (effectivePrice <= 0) {
      try {
        const liveQuote = await fetchDerivQuote(asset, null, false);
        if (liveQuote && typeof liveQuote.price === 'number' && liveQuote.price > 0) {
          effectivePrice = liveQuote.price;
        }
      } catch (_) {}
    }

    const needsWeekly = activeTimeframe === '4H' || activeTimeframe === '1D';
    const needsMonthly = activeTimeframe === '1D';

    const [c1D, c4H, c1H, cExec, c1W, c1M] = await Promise.all([
      fetchDerivQuote(asset, null, true, 86400, 260).catch(() => ({ candles: [] })),
      fetchDerivQuote(asset, null, true, 14400, 260).catch(() => ({ candles: [] })),
      fetchDerivQuote(asset, null, true, 3600, 260).catch(() => ({ candles: [] })),
      fetchDerivQuote(asset, null, true, execGranularity, 260).catch(() => ({ candles: [] })),
      needsWeekly ? fetchDerivQuote(asset, null, true, 604800, 220).catch(() => ({ candles: [] })) : Promise.resolve({ candles: [] }),
      needsMonthly ? fetchDerivQuote(asset, null, true, 2592000, 120).catch(() => ({ candles: [] })) : Promise.resolve({ candles: [] }),
    ]);

    const candles1D = Array.isArray(c1D?.candles) ? c1D.candles : [];
    const candles4H = Array.isArray(c4H?.candles) ? c4H.candles : [];
    const candles1H = Array.isArray(c1H?.candles) ? c1H.candles : [];
    const candlesExec = Array.isArray(cExec?.candles) ? cExec.candles : [];
    const candles1W = Array.isArray(c1W?.candles) ? c1W.candles : [];
    const candles1M = Array.isArray(c1M?.candles) ? c1M.candles : [];

    if (effectivePrice <= 0) {
      const latestCandle =
        candlesExec[candlesExec.length - 1] ||
        candles1H[candles1H.length - 1] ||
        candles4H[candles4H.length - 1] ||
        candles1D[candles1D.length - 1];
      effectivePrice = latestCandle?.close || 100;
    }

    const targetPrecision =
      typeof providedPrecision === 'number' && providedPrecision >= 0
        ? providedPrecision
        : effectivePrice > 0 &&
            effectivePrice < 10 &&
            !asset.toUpperCase().includes('STEP') &&
            !asset.toUpperCase().includes('BOOM') &&
            !asset.toUpperCase().includes('CRASH')
          ? 5
          : asset.toUpperCase().includes('JPY')
            ? 3
            : 2;

    const quantStructure = analyzeMultiTimeframeMarketStructure(
      candles1D,
      candles4H,
      candles1H,
      candlesExec,
      asset,
      effectivePrice,
      targetPrecision,
      activeTimeframe,
      candles1W,
      candles1M
    );

    const firstCandleEpoch =
      quantStructure.htfMacro.firstEpoch ||
      quantStructure.execCandleStructure.firstEpoch ||
      Math.floor(Date.now() / 1000);
    const lastCandleEpoch =
      quantStructure.execCandleStructure.lastEpoch ||
      quantStructure.htfMacro.lastEpoch ||
      Math.floor(Date.now() / 1000);
    const totalBarsAnalyzed =
      candles1D.length +
      candles4H.length +
      candles1H.length +
      candlesExec.length +
      candles1W.length +
      candles1M.length;

    return {
      asset,
      livePrice: effectivePrice,
      timeframe: activeTimeframe,
      candleContext: {
        count1M: candles1M.length,
        count1W: candles1W.length,
        count1D: candles1D.length,
        count4H: candles4H.length,
        count1H: candles1H.length,
        countExec: candlesExec.length,
        execTimeframe: activeTimeframe,
        totalBarsAnalyzed,
        firstCandleEpoch,
        lastCandleEpoch,
        firstCandleIso: new Date(firstCandleEpoch * 1000).toISOString(),
        lastCandleIso: new Date(lastCandleEpoch * 1000).toISOString(),
        scannedAtIso: quantStructure.scannedAtIso,
      },
      quantStructure,
    };
  });
}

export async function setupScanHandler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { asset, livePrice, precision, timeframe = '5M' } = req.body || {};
  if (!asset || typeof asset !== 'string') {
    return res.status(400).json({ error: 'Missing asset symbol' });
  }

  try {
    const scan = await runPreSetupMarketScan(asset, Number(livePrice), precision, timeframe);
    return res.status(200).json({
      success: true,
      ...scan,
    });
  } catch (err: any) {
    console.error('[SetupScanProxy] Pre-analysis scan failed:', err?.message || err);
    return res.status(500).json({ error: err?.message || 'Failed to scan market structure' });
  }
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    asset,
    livePrice,
    userMessage,
    precision = 2,
    requestedBias,
    concept,
    timeframe = '5M',
    images,
    preScannedQuantStructure,
    preScannedCandleContext,
  } = req.body;

  if (!asset || typeof livePrice !== 'number' || isNaN(livePrice)) {
    return res.status(400).json({ error: 'Missing or invalid asset or livePrice' });
  }

  const orderedKeys = getOrderedKeysForLane('setup');

  if (orderedKeys.length === 0) {
    console.error('[SetupPlanProxy] No valid API key found for setup page.');
    return res.status(500).json({ error: 'No Gemini API key available on server.' });
  }

  const imageCount = Array.isArray(images) ? Math.min(images.length, 5) : 0;
  const isAutoSelectConcept = !concept || concept === 'Auto Select';
  const targetPrecision =
    typeof precision === 'number' && precision >= 0
      ? precision
      : typeof livePrice === 'number' && livePrice > 0 && livePrice < 10
        ? 5
        : 2;
  const activeTimeframe = (timeframe || '5M').toUpperCase().trim();
  const hierarchy = getTimeframeHierarchy(activeTimeframe);

  let multiTimeframeCandles: any = null;
  let quantStructure: QuantitativeMarketStructure | null = null;

  const preScanAgeMs = preScannedQuantStructure?.scannedAtEpoch
    ? Math.abs(Date.now() - preScannedQuantStructure.scannedAtEpoch * 1000)
    : Infinity;
  const isPreScanValid = Boolean(
    preScannedQuantStructure &&
      preScannedQuantStructure.asset === asset &&
      preScannedQuantStructure.execTimeframe === activeTimeframe &&
      preScannedQuantStructure.historicMeasurements &&
      preScanAgeMs < 45000
  );

  if (isPreScanValid) {
    quantStructure = preScannedQuantStructure as QuantitativeMarketStructure;
    multiTimeframeCandles = preScannedCandleContext || {
      countExec: quantStructure.execCandleStructure?.candleCount || 0,
      count1H: quantStructure.intermediate?.candleCount || 0,
      count4H: quantStructure.htfMacro?.candleCount || 0,
      count1D: quantStructure.dailyStructure?.candleCount || 0,
      execTimeframe: activeTimeframe,
      scannedAtIso: quantStructure.scannedAtIso,
    };
  } else {
    try {
      const scan = await runPreSetupMarketScan(asset, livePrice, targetPrecision, activeTimeframe);
      multiTimeframeCandles = scan.candleContext;
      quantStructure = scan.quantStructure;
    } catch (candleErr) {
      console.warn('[SetupPlanProxy] Failed to fetch multi-timeframe candle history, proceeding with algorithmic structural estimates:', candleErr);
    }
  }

  const autoRec = quantStructure?.aiAutoSelect;

  const candleContextText = quantStructure
    ? `
MARKET SNAPSHOT (${quantStructure.scannedAtIso}):
- Live Price: ${livePrice} | Exec Timeframe: ${activeTimeframe} (${quantStructure.execCandleStructure.trend}, ATR: ${quantStructure.atrVolatilityExec})
- Macro (${quantStructure.htfMacro.timeframe}): ${quantStructure.htfMacro.trend} (${quantStructure.htfMacro.aboveEma200 ? 'Above' : 'Below'} 200 EMA ${quantStructure.htfMacro.ema200})
- Nearest Tight Triggers: Buy Break ${quantStructure.bosBuyTrigger} | Sell Break ${quantStructure.bosSellTrigger}
- Calibrated Tight SL Anchor: Buy SL ${quantStructure.recommendedBuySL} | Sell SL ${quantStructure.recommendedSellSL}
- Strategy Fit: ${autoRec?.chosenConcept || 'Supply & Demand'} (${autoRec?.directionalBias || 'NEUTRAL'})
`
    : '';

  const prompt = `You are a Quantitative FX & Price Action Strategist at GreyAlpha.
Generate a clean, tight-distance dual trade setup for ${asset}.
CURRENT LIVE PRICE: ${livePrice} | EXECUTION TIMEFRAME: ${activeTimeframe} (HTF: ${hierarchy.htfMacroLabel}, ITF: ${hierarchy.intermediateLabel}).
PRECISION: EXACTLY ${targetPrecision} DECIMAL PLACES.
USER REQUEST: "${userMessage || 'Provide a dual Buy & Sell structural setup'}".
${isAutoSelectConcept ? `STRATEGY: Auto-Select ("${autoRec?.chosenConcept || 'Supply & Demand'}"). Set "conceptApplied" to "Auto Selected: [Concept]".` : `STRATEGY: "${concept}".`}
${requestedBias ? `BIAS PREFERENCE: ${requestedBias}` : ''}
${candleContextText}
${imageCount > 0 ? `CHART IMAGES: Inspect the ${imageCount} attached screenshot(s) to refine levels.` : ''}

CORE DISTANCE & RISK RULES (KEEP DISTANCES TIGHT & REALISTIC):
1. Anchor Buy Trigger close above live price (at/near ${quantStructure?.bosBuyTrigger || livePrice}) and Sell Trigger close below live price (at/near ${quantStructure?.bosSellTrigger || livePrice}) — never place triggers arbitrarily far from spot.
2. Keep Stop Losses tight and proportional to ${activeTimeframe} intraday swing volatility (e.g., FX: ~8–12 pips on 15M, ~10–14 pips on 30M, ~12–17 pips on 1H, ~15–22 pips on 4H — NEVER wide 40–100+ pip FX stops).
3. Keep Plan B Limit Order close to current price structure (within one tight swing pullback, NOT hundreds of pips away).
4. Targets: TP1 = 1:1.2 RR, TP2 = 1:2.0 RR, TP3 = 1:3.0 RR.
5. BUY Entry > ${livePrice} and SELL Entry < ${livePrice} (never equal).
6. Keep explanations concise and clear across Buy-Side, Sell-Side, Plan B Limit, and timeframeBreakdown.

Respond ONLY with valid JSON matching this exact structure:
{
  "conceptApplied": "string",
  "autoSelectDetails": {
    "chosenConcept": "string",
    "confidence": number,
    "regimeDetected": "string",
    "directionalBias": "BULLISH" | "BEARISH" | "NEUTRAL",
    "selectionRationale": "string"
  },
  "imageAnalysisSummary": "string",
  "buySetup": {
    "name": "Buy-Side Setup (Break Above Trigger)",
    "role": "BUY_SIDE",
    "orderType": "BUY",
    "zoneRange": "string",
    "limitEntryPrice": number,
    "stopLoss": number,
    "takeProfit1": number,
    "takeProfit2": number,
    "takeProfit3": number,
    "riskRewardRatio": number,
    "limitActivationCondition": "string",
    "invalidationCondition": "string",
    "scenarioDescription": "string"
  },
  "sellSetup": {
    "name": "Sell-Side Setup (Break Below Trigger)",
    "role": "SELL_SIDE",
    "orderType": "SELL",
    "zoneRange": "string",
    "limitEntryPrice": number,
    "stopLoss": number,
    "takeProfit1": number,
    "takeProfit2": number,
    "takeProfit3": number,
    "riskRewardRatio": number,
    "limitActivationCondition": "string",
    "invalidationCondition": "string",
    "scenarioDescription": "string"
  },
  "contingencyLimitSetup": {
    "name": "Plan B: Structural Limit Order Contingency",
    "role": "CONTINGENCY_LIMIT",
    "orderType": "BUY LIMIT" | "SELL LIMIT",
    "zoneRange": "string",
    "limitEntryPrice": number,
    "stopLoss": number,
    "takeProfit1": number,
    "takeProfit2": number,
    "takeProfit3": number,
    "riskRewardRatio": number,
    "limitActivationCondition": "string",
    "invalidationCondition": "string",
    "scenarioDescription": "string",
    "triggerCondition": "string"
  },
  "scenario1": {
    "name": "Buy-Side Setup (Break Above Trigger)",
    "role": "BUY_SIDE",
    "orderType": "BUY",
    "limitEntryPrice": number,
    "stopLoss": number,
    "takeProfit1": number,
    "takeProfit2": number,
    "takeProfit3": number,
    "riskRewardRatio": number,
    "limitActivationCondition": "string",
    "invalidationCondition": "string",
    "scenarioDescription": "string"
  },
  "scenario2": {
    "name": "Plan B: Structural Limit Order Contingency",
    "role": "CONTINGENCY_LIMIT",
    "orderType": "BUY LIMIT" | "SELL LIMIT",
    "limitEntryPrice": number,
    "stopLoss": number,
    "takeProfit1": number,
    "takeProfit2": number,
    "takeProfit3": number,
    "riskRewardRatio": number,
    "limitActivationCondition": "string",
    "invalidationCondition": "string",
    "scenarioDescription": "string",
    "triggerCondition": "string"
  },
  "timeframeBreakdown": {
    "higherTimeframe": {
      "timeframe": "${hierarchy.htfMacroLabel}",
      "trend": "string",
      "formingStructure": "string",
      "structureStatus": "string",
      "keyLevels": "string",
      "summary": "string"
    },
    "intermediateTimeframe": {
      "timeframe": "${hierarchy.intermediateLabel}",
      "structure": "string",
      "trend": "string",
      "summary": "string"
    },
    "lowerTimeframe": {
      "timeframe": "${activeTimeframe} Execution",
      "entryTrigger": "string",
      "summary": "string"
    },
    "marketStructureDetection": {
      "detectedTimeframe": "${hierarchy.htfMacroLabel}",
      "macroTrend": "string",
      "formingStructure": "string",
      "isConflictOrCounterTrend": boolean,
      "badgeLabel": "string",
      "signalType": "string",
      "summary": "string",
      "triggerLevels": {
        "confirmationTrigger": "string",
        "invalidationTrigger": "string"
      }
    }
  },
  "structuralAnalysis": {
    "bias": "BULLISH" | "BEARISH",
    "marketStructure": "string",
    "keySupport": number,
    "keyResistance": number,
    "breakOfStructureLevel": number,
    "changeOfCharacterLevel": number,
    "liquidityTarget": "string",
    "tradeRationale": "string"
  }
}`;

  let lastError: any = null;

  for (const model of sortModelsByHealth(SETUP_MODELS)) {
    for (const apiKey of orderedKeys.slice(0, 3)) {
      try {
        console.log(`[SetupPlanProxy] Generating plan with ${model} (key: ${keySuffix(apiKey)})`);
        const ai = new GoogleGenAI({
          apiKey,
          apiVersion: 'v1beta',
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const parts: any[] = [{ text: prompt }];

        if (Array.isArray(images) && images.length > 0) {
          images.slice(0, 5).forEach((img: any) => {
            if (img && img.data) {
              const cleanData = img.data.includes('base64,') ? img.data.split('base64,')[1] : img.data;
              parts.unshift({
                inlineData: {
                  mimeType: img.mimeType || 'image/jpeg',
                  data: cleanData,
                },
              });
            }
          });
        }

        const lower = model.toLowerCase();
        const isGemini4 = lower.includes('gemini-4') || lower.includes('gemini-helium');
        const isGemini3 = lower.includes('gemini-3');
        const isGemini31Lite = lower.includes('3.1-flash-lite');
        const setupConfig: any = {
          responseMimeType: 'application/json',
        };
        if (isGemini4) {
          setupConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        } else if (isGemini3) {
          setupConfig.thinkingConfig = {
            thinkingLevel: isGemini31Lite ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
          };
          setupConfig.temperature = 0.2;
        } else {
          setupConfig.temperature = 0.2;
        }

        const response = await withAbortableTimeout(
          (signal) =>
            ai.models.generateContent({
              model,
              contents: [{ parts }],
              config: { ...setupConfig, abortSignal: signal },
            }),
          MODEL_TIMEOUT_MS,
          `SetupPlan ${model}`
        );

        const text = extractNonThoughtText(response).trim();
        if (text) {
          const parsed = extractAndRepairJson(text);
          markKeyResult(apiKey);
          markModelResult(model);
          const sanitized = sanitizeSetupPlan(
            parsed,
            asset,
            livePrice,
            targetPrecision,
            activeTimeframe,
            quantStructure,
            isAutoSelectConcept
          );
          return res.status(200).json({
            ...sanitized,
            candleContext: multiTimeframeCandles,
            quantStructure,
            historicMeasurements: quantStructure?.historicMeasurements,
          });
        }
      } catch (err: any) {
        lastError = err;
        markKeyResult(apiKey, err);
        markModelResult(model, err);
        console.warn(`[SetupPlanProxy] Model ${model} attempt with key ${keySuffix(apiKey)} failed:`, err?.message || err);
        if (isModelLevelError(err) || !isKeyLevelError(err)) {
          break;
        }
      }
    }
  }

  console.error('[SetupPlanProxy] All setup model attempts failed:', lastError?.message || lastError);
  return res.status(500).json({ error: lastError?.message || 'Failed to generate setup plan' });
}

function sanitizeSetupPlan(
  parsed: any,
  asset: string,
  livePrice: number,
  prec: number,
  timeframe: string = '5M',
  quantStructure?: QuantitativeMarketStructure | null,
  isAutoSelectConcept: boolean = false
): any {
  if (!parsed || typeof parsed !== 'object') return parsed;

  const wideMinSL = getWideBaselineStopLoss(asset, livePrice, timeframe);

  let slDist = wideMinSL;
  if (quantStructure && quantStructure.atrVolatilityExec > 0) {
    const vol = calculateVolatilityScaledSL(asset, livePrice, quantStructure.atrVolatilityExec, timeframe);
    slDist = vol.slDistance;
  }
  const targetDist = slDist * 0.48;
  const maxTriggerDist = slDist * 0.85;
  const minTriggerDist = slDist * 0.22;
  const zonePadding = Math.max(slDist * 0.09, Math.pow(10, -prec) * 2);

  if (isAutoSelectConcept && quantStructure?.aiAutoSelect) {
    const rec = quantStructure.aiAutoSelect;
    parsed.autoSelectDetails = {
      chosenConcept: parsed.autoSelectDetails?.chosenConcept || rec.chosenConcept,
      confidence: typeof parsed.autoSelectDetails?.confidence === 'number' ? parsed.autoSelectDetails.confidence : rec.confidence,
      regimeDetected: parsed.autoSelectDetails?.regimeDetected || rec.regimeDetected,
      directionalBias: parsed.autoSelectDetails?.directionalBias || rec.directionalBias,
      selectionRationale: parsed.autoSelectDetails?.selectionRationale || rec.selectionRationale,
    };
    if (!parsed.conceptApplied || !String(parsed.conceptApplied).toLowerCase().includes('auto')) {
      parsed.conceptApplied = `Auto Selected: ${parsed.autoSelectDetails.chosenConcept}`;
    }
  } else if (quantStructure?.aiAutoSelect && !parsed.autoSelectDetails) {
    parsed.autoSelectDetails = quantStructure.aiAutoSelect;
  }

  const rawBuy = parsed.buySetup || parsed.scenario1 || {};
  let buyEntry = parseFloat(Number(rawBuy.limitEntryPrice).toFixed(prec));
  let buySl = parseFloat(Number(rawBuy.stopLoss).toFixed(prec));

  const boundedBuyTrigger = quantStructure?.bosBuyTrigger || quantStructure?.execCandleStructure?.nearestResistance;
  if (boundedBuyTrigger && boundedBuyTrigger > livePrice && (boundedBuyTrigger - livePrice) <= maxTriggerDist) {
    buyEntry = parseFloat(Number(boundedBuyTrigger).toFixed(prec));
  } else if (isNaN(buyEntry) || buyEntry <= livePrice || (buyEntry - livePrice) < minTriggerDist || (buyEntry - livePrice) > maxTriggerDist) {
    buyEntry = parseFloat((livePrice + targetDist).toFixed(prec));
  }

  const buySlDiff = buyEntry - buySl;
  if (isNaN(buySl) || buySl >= buyEntry || buySlDiff < slDist * 0.7 || buySlDiff > slDist * 1.3) {
    buySl = parseFloat((buyEntry - slDist).toFixed(prec));
  }

  const finalBuySlDist = Math.abs(buyEntry - buySl);
  const buyTp1 = parseFloat((buyEntry + finalBuySlDist * 1.2).toFixed(prec));
  const buyTp2 = parseFloat((buyEntry + finalBuySlDist * 2.0).toFixed(prec));
  const buyTp3 = parseFloat((buyEntry + finalBuySlDist * 3.0).toFixed(prec));
  const buyZoneMin = parseFloat((buyEntry - zonePadding).toFixed(prec));
  const buyZoneMax = parseFloat((buyEntry + zonePadding).toFixed(prec));

  parsed.buySetup = {
    ...rawBuy,
    name: rawBuy.name || 'Buy-Side Setup (Break Above Trigger)',
    role: 'BUY_SIDE',
    orderType: 'BUY',
    limitEntryPrice: buyEntry,
    stopLoss: buySl,
    takeProfit1: buyTp1,
    takeProfit2: buyTp2,
    takeProfit3: buyTp3,
    riskRewardRatio: 2.0,
    zoneRange: `${buyZoneMin} - ${buyZoneMax}`,
    limitActivationCondition: `At current price (${livePrice.toFixed(prec)}), if price breaks and confirms above ${buyEntry.toFixed(prec)} (Zone: ${buyZoneMin} - ${buyZoneMax}), WE BUY with Stop Loss at ${buySl.toFixed(prec)} and TP1 at ${buyTp1.toFixed(prec)}, TP2 at ${buyTp2.toFixed(prec)}.`,
    invalidationCondition:
      rawBuy.invalidationCondition ||
      `Cancel buy setup if price fails to break above ${buyEntry.toFixed(prec)} and closes back below ${buySl.toFixed(prec)}.`,
    scenarioDescription: rawBuy.scenarioDescription || `Buy on confirmed ${timeframe} breakout above resistance.`,
  };

  const rawSell = parsed.sellSetup || {};
  let sellEntry = parseFloat(Number(rawSell.limitEntryPrice).toFixed(prec));
  let sellSl = parseFloat(Number(rawSell.stopLoss).toFixed(prec));

  const boundedSellTrigger = quantStructure?.bosSellTrigger || quantStructure?.execCandleStructure?.nearestSupport;
  if (boundedSellTrigger && boundedSellTrigger < livePrice && boundedSellTrigger !== buyEntry && (livePrice - boundedSellTrigger) <= maxTriggerDist) {
    sellEntry = parseFloat(Number(boundedSellTrigger).toFixed(prec));
  } else if (isNaN(sellEntry) || sellEntry >= livePrice || sellEntry === buyEntry || (livePrice - sellEntry) < minTriggerDist || (livePrice - sellEntry) > maxTriggerDist) {
    sellEntry = parseFloat((livePrice - targetDist).toFixed(prec));
  }

  const sellSlDiff = sellSl - sellEntry;
  if (isNaN(sellSl) || sellSl <= sellEntry || sellSlDiff < slDist * 0.7 || sellSlDiff > slDist * 1.3) {
    sellSl = parseFloat((sellEntry + slDist).toFixed(prec));
  }

  const finalSellSlDist = Math.abs(sellEntry - sellSl);
  const sellTp1 = parseFloat((sellEntry - finalSellSlDist * 1.2).toFixed(prec));
  const sellTp2 = parseFloat((sellEntry - finalSellSlDist * 2.0).toFixed(prec));
  const sellTp3 = parseFloat((sellEntry - finalSellSlDist * 3.0).toFixed(prec));
  const sellZoneMin = parseFloat((sellEntry - zonePadding).toFixed(prec));
  const sellZoneMax = parseFloat((sellEntry + zonePadding).toFixed(prec));

  parsed.sellSetup = {
    ...rawSell,
    name: rawSell.name || 'Sell-Side Setup (Break Below Trigger)',
    role: 'SELL_SIDE',
    orderType: 'SELL',
    limitEntryPrice: sellEntry,
    stopLoss: sellSl,
    takeProfit1: sellTp1,
    takeProfit2: sellTp2,
    takeProfit3: sellTp3,
    riskRewardRatio: 2.0,
    zoneRange: `${sellZoneMin} - ${sellZoneMax}`,
    limitActivationCondition: `At current price (${livePrice.toFixed(prec)}), if price breaks and confirms below ${sellEntry.toFixed(prec)} (Zone: ${sellZoneMin} - ${sellZoneMax}), WE SELL with Stop Loss at ${sellSl.toFixed(prec)} and TP1 at ${sellTp1.toFixed(prec)}, TP2 at ${sellTp2.toFixed(prec)}.`,
    invalidationCondition:
      rawSell.invalidationCondition ||
      `Cancel sell setup if price fails to break below ${sellEntry.toFixed(prec)} and closes back above ${sellSl.toFixed(prec)}.`,
    scenarioDescription: rawSell.scenarioDescription || `Sell on confirmed ${timeframe} breakdown below support.`,
  };

  const rawLimit = parsed.contingencyLimitSetup || parsed.scenario2 || {};
  const bias = quantStructure?.aiAutoSelect?.directionalBias === 'BEARISH' ? 'SELL LIMIT' : 'BUY LIMIT';
  const limitOrderType = String(rawLimit.orderType || bias).toUpperCase().includes('SELL') ? 'SELL LIMIT' : 'BUY LIMIT';
  const isLimitBuy = limitOrderType === 'BUY LIMIT';
  let limitEntry = parseFloat(Number(rawLimit.limitEntryPrice).toFixed(prec));
  let limitSl = parseFloat(Number(rawLimit.stopLoss).toFixed(prec));

  const limitGap = Math.abs(livePrice - limitEntry);
  const limitOffset = Math.min(targetDist * 1.4, maxTriggerDist * 1.15);
  if (
    isNaN(limitEntry) ||
    limitEntry <= 0 ||
    limitEntry === buyEntry ||
    limitEntry === sellEntry ||
    (isLimitBuy && limitEntry >= livePrice) ||
    (!isLimitBuy && limitEntry <= livePrice) ||
    limitGap < minTriggerDist ||
    limitGap > maxTriggerDist * 1.25
  ) {
    const eq = quantStructure?.historicMeasurements?.equilibriumMidpoint;
    const eqValid = eq && Math.abs(eq - livePrice) >= minTriggerDist && Math.abs(eq - livePrice) <= maxTriggerDist * 1.25;
    if (eqValid && ((isLimitBuy && eq! < livePrice) || (!isLimitBuy && eq! > livePrice))) {
      limitEntry = parseFloat(eq!.toFixed(prec));
    } else {
      limitEntry = isLimitBuy
        ? parseFloat((livePrice - limitOffset).toFixed(prec))
        : parseFloat((livePrice + limitOffset).toFixed(prec));
    }
  }
  const limitSlDiff = isLimitBuy ? limitEntry - limitSl : limitSl - limitEntry;
  if (isNaN(limitSl) || limitSl <= 0 || limitSlDiff < slDist * 0.7 || limitSlDiff > slDist * 1.3) {
    limitSl = isLimitBuy
      ? parseFloat((limitEntry - slDist).toFixed(prec))
      : parseFloat((limitEntry + slDist).toFixed(prec));
  }
  const finalLimitSlDist = Math.abs(limitEntry - limitSl);
  parsed.contingencyLimitSetup = {
    ...rawLimit,
    name: rawLimit.name || 'Plan B: Structural Limit Order Contingency',
    role: 'CONTINGENCY_LIMIT',
    orderType: limitOrderType,
    zoneRange: `${(limitEntry - zonePadding).toFixed(prec)} - ${(limitEntry + zonePadding).toFixed(prec)}`,
    limitEntryPrice: limitEntry,
    stopLoss: limitSl,
    takeProfit1: parseFloat((isLimitBuy ? limitEntry + finalLimitSlDist * 1.2 : limitEntry - finalLimitSlDist * 1.2).toFixed(prec)),
    takeProfit2: parseFloat((isLimitBuy ? limitEntry + finalLimitSlDist * 2.0 : limitEntry - finalLimitSlDist * 2.0).toFixed(prec)),
    takeProfit3: parseFloat((isLimitBuy ? limitEntry + finalLimitSlDist * 3.0 : limitEntry - finalLimitSlDist * 3.0).toFixed(prec)),
    riskRewardRatio: 2.0,
    limitActivationCondition:
      `Deploy Plan B ${limitOrderType} at ${limitEntry.toFixed(prec)} if price sweeps nearby liquidity before reversing.`,
    invalidationCondition:
      rawLimit.invalidationCondition || `Cancel pending ${limitOrderType} if price breaks invalidation ${limitSl.toFixed(prec)}.`,
    scenarioDescription: rawLimit.scenarioDescription || `Plan B Contingency: Pending limit near current price structure.`,
    triggerCondition: `Deploy Plan B if price pulls back to ${limitEntry.toFixed(prec)} instead of breaking out.`,
  };

  parsed.scenario1 = parsed.buySetup;
  parsed.scenario2 = parsed.contingencyLimitSetup;

  return parsed;
}
