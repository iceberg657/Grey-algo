import {
    computeFullTechnicalFoundation,
    FoundationCandle,
} from './analyticsFoundation';

export interface QuantStrategy {
    id: string;
    name: string;
    category: 'Trend' | 'Mean Reversion' | 'Momentum' | 'Breakout' | 'Volatility' | 'Volume' | 'Statistical';
    suitableAssetClasses: string[];
    suitableMarketConditions: string[];
    analyze: (candles: any[], assetClass: string, marketCondition: string) => { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string };
}

function toFoundationCandles(candles: any[]): FoundationCandle[] {
    return (candles || []).map((c: any) => ({
        open: Number(c.open ?? c.close ?? 0),
        high: Number(c.high ?? c.close ?? 0),
        low: Number(c.low ?? c.close ?? 0),
        close: Number(c.close ?? 0),
        volume: c.volume ?? c.tick_volume ?? c.tickVolume ?? 0,
        epoch: c.epoch,
    }));
}

function analyzeTrend200Ema(candles: any[]): { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } {
    if (!candles || candles.length < 30) return { direction: 'FLAT', logic: 'Not enough data', pattern: 'None' };
    const foundation = computeFullTechnicalFoundation(toFoundationCandles(candles));
    const { ema200, momentum, structure } = foundation;

    if (ema200.trendBias === 'BULLISH' && momentum.rsi14 >= 45 && (structure.bos.direction === 'BULLISH' || structure.swingRegime === 'BULLISH_HH_HL')) {
        return {
            direction: 'BUY',
            logic: `200 EMA Bullish (${ema200.distancePct >= 0 ? '+' : ''}${ema200.distancePct.toFixed(2)}%) + ${structure.bos.label} | RSI(14) ${momentum.rsi14.toFixed(1)}`,
            pattern: '200 EMA Bullish Structure'
        };
    }
    if (ema200.trendBias === 'BEARISH' && momentum.rsi14 <= 55 && (structure.bos.direction === 'BEARISH' || structure.swingRegime === 'BEARISH_LH_LL')) {
        return {
            direction: 'SELL',
            logic: `200 EMA Bearish (${ema200.distancePct.toFixed(2)}%) + ${structure.bos.label} | RSI(14) ${momentum.rsi14.toFixed(1)}`,
            pattern: '200 EMA Bearish Structure'
        };
    }
    if (ema200.trendBias === 'BULLISH' && ema200.slopeDirection === 'RISING') {
        return { direction: 'BUY', logic: `Price holding above rising 200 EMA (${ema200.ema200?.toFixed(4)})`, pattern: '200 EMA Uptrend' };
    }
    if (ema200.trendBias === 'BEARISH' && ema200.slopeDirection === 'FALLING') {
        return { direction: 'SELL', logic: `Price holding below falling 200 EMA (${ema200.ema200?.toFixed(4)})`, pattern: '200 EMA Downtrend' };
    }
    return { direction: 'FLAT', logic: `Neutral / Choppy around 200 EMA (RSI ${momentum.rsi14.toFixed(1)})`, pattern: 'None' };
}

function analyzeMomentumRsiAtr(candles: any[]): { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } {
    if (!candles || candles.length < 25) return { direction: 'FLAT', logic: 'Not enough data', pattern: 'None' };
    const foundation = computeFullTechnicalFoundation(toFoundationCandles(candles));
    const { ema200, momentum, structure } = foundation;

    if (momentum.rsi14 > 58 && ema200.trendBias === 'BULLISH') {
        return { direction: 'BUY', logic: `RSI(14)=${momentum.rsi14.toFixed(1)} aligned above 200 EMA (ATR ${momentum.atrPct.toFixed(3)}%)`, pattern: 'Bullish Momentum' };
    }
    if (momentum.rsi14 < 42 && ema200.trendBias === 'BEARISH') {
        return { direction: 'SELL', logic: `RSI(14)=${momentum.rsi14.toFixed(1)} aligned below 200 EMA (ATR ${momentum.atrPct.toFixed(3)}%)`, pattern: 'Bearish Momentum' };
    }
    if (structure.choch.detected) {
        return {
            direction: structure.choch.direction === 'BULLISH' ? 'BUY' : 'SELL',
            logic: `${structure.choch.label} with RSI(14)=${momentum.rsi14.toFixed(1)}`,
            pattern: 'CHoCH Momentum Shift'
        };
    }
    return { direction: 'FLAT', logic: `Momentum neutral (RSI ${momentum.rsi14.toFixed(1)})`, pattern: 'None' };
}

function analyzeMeanReversionSweep(candles: any[]): { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } {
    if (!candles || candles.length < 25) return { direction: 'FLAT', logic: 'Not enough data', pattern: 'None' };
    const foundation = computeFullTechnicalFoundation(toFoundationCandles(candles));
    const { momentum, structure, ema200 } = foundation;

    if (structure.liquiditySweep.detected && structure.liquiditySweep.type === 'SSL_SWEEP_RECLAIM') {
        return { direction: 'BUY', logic: `SSL Liquidity Sweep Reclaim + RSI(14)=${momentum.rsi14.toFixed(1)}`, pattern: 'SSL Sweep Reversal' };
    }
    if (structure.liquiditySweep.detected && structure.liquiditySweep.type === 'BSL_SWEEP_RECLAIM') {
        return { direction: 'SELL', logic: `BSL Liquidity Sweep Reclaim + RSI(14)=${momentum.rsi14.toFixed(1)}`, pattern: 'BSL Sweep Reversal' };
    }
    if (momentum.rsi14 < 30) {
        return { direction: 'BUY', logic: `Oversold RSI(14)=${momentum.rsi14.toFixed(1)} (200 EMA ${ema200.trendBias})`, pattern: 'RSI Oversold' };
    }
    if (momentum.rsi14 > 70) {
        return { direction: 'SELL', logic: `Overbought RSI(14)=${momentum.rsi14.toFixed(1)} (200 EMA ${ema200.trendBias})`, pattern: 'RSI Overbought' };
    }
    return { direction: 'FLAT', logic: `RSI(14)=${momentum.rsi14.toFixed(1)} inside equilibrium`, pattern: 'None' };
}

function analyzeStructureBreakout(candles: any[]): { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } {
    if (!candles || candles.length < 25) return { direction: 'FLAT', logic: 'Not enough data', pattern: 'None' };
    const foundation = computeFullTechnicalFoundation(toFoundationCandles(candles));
    const { structure, ema200, momentum } = foundation;

    if (structure.bos.detected && structure.bos.direction === 'BULLISH' && ema200.trendBias !== 'BEARISH') {
        return { direction: 'BUY', logic: `${structure.bos.label} | ATR ${momentum.atrPct.toFixed(3)}% (${momentum.volatilityRegime})`, pattern: 'Bullish BOS Breakout' };
    }
    if (structure.bos.detected && structure.bos.direction === 'BEARISH' && ema200.trendBias !== 'BULLISH') {
        return { direction: 'SELL', logic: `${structure.bos.label} | ATR ${momentum.atrPct.toFixed(3)}% (${momentum.volatilityRegime})`, pattern: 'Bearish BOS Breakdown' };
    }
    return { direction: 'FLAT', logic: 'No confirmed Swing BOS breakout', pattern: 'None' };
}

function analyzeConditionalVolume(candles: any[]): { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } {
    if (!candles || candles.length < 25) return { direction: 'FLAT', logic: 'Not enough data', pattern: 'None' };
    const foundation = computeFullTechnicalFoundation(toFoundationCandles(candles));
    if (!foundation.volume.available) {
        return {
            direction: 'FLAT',
            logic: 'Volume telemetry unavailable on this feed — volume strategy omitted',
            pattern: 'Volume Unavailable'
        };
    }

    const { volume, ema200, structure } = foundation;
    if (volume.rvol >= 1.25 && ema200.trendBias === 'BULLISH' && (volume.obvSlope === 'RISING' || structure.bos.direction === 'BULLISH')) {
        return { direction: 'BUY', logic: `RVOL ${volume.rvol.toFixed(2)}x surge + Rising OBV + 200 EMA Bullish`, pattern: 'High-Volume Bullish Continuation' };
    }
    if (volume.rvol >= 1.25 && ema200.trendBias === 'BEARISH' && (volume.obvSlope === 'FALLING' || structure.bos.direction === 'BEARISH')) {
        return { direction: 'SELL', logic: `RVOL ${volume.rvol.toFixed(2)}x surge + Falling OBV + 200 EMA Bearish`, pattern: 'High-Volume Bearish Continuation' };
    }
    return { direction: 'FLAT', logic: `Volume balanced (RVOL ${volume.rvol.toFixed(2)}x, OBV ${volume.obvSlope})`, pattern: 'None' };
}

function analyzeVolatilityAtr(candles: any[]): { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } {
    if (!candles || candles.length < 25) return { direction: 'FLAT', logic: 'Not enough data', pattern: 'None' };
    const foundation = computeFullTechnicalFoundation(toFoundationCandles(candles));
    const { ema200, momentum, structure } = foundation;

    if (momentum.volatilityRegime === 'EXPANDING' && ema200.trendBias === 'BULLISH') {
        return { direction: 'BUY', logic: `ATR(14) Expanding (${momentum.atrPct.toFixed(3)}%) above 200 EMA | ${structure.bos.label}`, pattern: 'ATR Volatility Expansion Up' };
    }
    if (momentum.volatilityRegime === 'EXPANDING' && ema200.trendBias === 'BEARISH') {
        return { direction: 'SELL', logic: `ATR(14) Expanding (${momentum.atrPct.toFixed(3)}%) below 200 EMA | ${structure.bos.label}`, pattern: 'ATR Volatility Expansion Down' };
    }
    return { direction: 'FLAT', logic: `ATR(14) ${momentum.volatilityRegime} (${momentum.atrPct.toFixed(3)}%)`, pattern: 'None' };
}

const CATEGORIES: QuantStrategy['category'][] = [
    'Mean Reversion',
    'Momentum',
    'Breakout',
    'Volatility',
    'Volume',
    'Statistical',
    'Trend',
];

const MARKET_CONDITIONS = ['Bullish', 'Bearish', 'Ranging', 'Volatile', 'Low Volatility'];
const ASSET_CLASSES = ['Forex', 'Indices', 'Crypto', 'Commodities', 'Synthetics'];

function analyzerForCategory(category: QuantStrategy['category']): QuantStrategy['analyze'] {
    switch (category) {
        case 'Trend':
            return (candles) => analyzeTrend200Ema(candles);
        case 'Momentum':
            return (candles) => analyzeMomentumRsiAtr(candles);
        case 'Mean Reversion':
        case 'Statistical':
            return (candles) => analyzeMeanReversionSweep(candles);
        case 'Breakout':
            return (candles) => analyzeStructureBreakout(candles);
        case 'Volatility':
            return (candles) => analyzeVolatilityAtr(candles);
        case 'Volume':
            return (candles) => analyzeConditionalVolume(candles);
    }
}

export const quantStrategies: QuantStrategy[] = Array.from({ length: 50 }, (_, idx) => {
    const num = idx + 1;
    const category = CATEGORIES[idx % CATEGORIES.length];
    const condition = MARKET_CONDITIONS[idx % MARKET_CONDITIONS.length];
    return {
        id: `strat_${num}`,
        name: `Quant Strategy ${num} - ${category}`,
        category,
        suitableAssetClasses: ASSET_CLASSES,
        suitableMarketConditions: [condition, 'All'],
        analyze: analyzerForCategory(category),
    };
});

export const autoSelectStrategy = (candles: any[], assetClass: string, marketCondition: string): { strategy: QuantStrategy, result: { direction: 'BUY' | 'SELL' | 'FLAT', logic: string, pattern: string } } | null => {
    const validStrategies = quantStrategies.filter(s =>
        s.suitableAssetClasses.includes(assetClass) &&
        (s.suitableMarketConditions.includes(marketCondition) || s.suitableMarketConditions.includes('All'))
    );

    for (const strat of validStrategies) {
        const result = strat.analyze(candles, assetClass, marketCondition);
        if (result.direction !== 'FLAT') {
            return { strategy: strat, result };
        }
    }
    return null;
};
