import { WeightedScore } from './quantEngine';
import {
    computeFullTechnicalFoundation,
    detectRealVolumeAvailability,
    evaluateEma200Trend,
    FoundationCandle,
} from './analyticsFoundation';

export type OrderSignal = 'BUY' | 'SELL';
export type StrategyTier = 'A+' | 'A' | 'B+' | 'B' | 'C' | 'NO TRADE';

export interface MarketBar {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    timestamp: Date;
}

export interface MarketSeries {
    symbol: string;
    bars: MarketBar[];
}

export interface TechnicalArrays {
    closes: number[];
    highs: number[];
    lows: number[];
    opens: number[];
    volumes: number[];
    times: Date[];
}

export interface FairValueGap {
    index: number;
    type: 'BULLISH' | 'BEARISH';
    top: number;
    bottom: number;
    isMitigated: boolean;
}

export class QuantMath {
    /**
     * Extracts a flat array of numbers into a standardized utility structure
     */
    public static extractArrays(series: MarketSeries): TechnicalArrays {
        return {
            closes: series.bars.map(b => b.close),
            highs: series.bars.map(b => b.high),
            lows: series.bars.map(b => b.low),
            opens: series.bars.map(b => b.open),
            volumes: series.bars.map(b => b.volume),
            times: series.bars.map(b => b.timestamp)
        };
    }

    public static rollingMax(values: number[], lookback: number, offset: number = 0): number {
        const start = values.length - lookback - offset;
        const end = values.length - offset;
        if (start < 0) return Math.max(...values.slice(0, end));
        return Math.max(...values.slice(start, end));
    }

    public static rollingMin(values: number[], lookback: number, offset: number = 0): number {
        const start = values.length - lookback - offset;
        const end = values.length - offset;
        if (start < 0) return Math.min(...values.slice(0, end));
        return Math.min(...values.slice(start, end));
    }

    public static calculateMean(values: number[]): number {
        if (values.length === 0) return 0;
        return values.reduce((sum, val) => sum + val, 0) / values.length;
    }

    public static calculateStdDev(values: number[], mean: number): number {
        if (values.length <= 1) return 0;
        const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
        return Math.sqrt(variance);
    }

    /**
     * Calculates True Range for a single bar index
     */
    public static trueRange(high: number, low: number, prevClose: number | null): number {
        if (prevClose === null) return high - low;
        return Math.max(
            high - low,
            Math.abs(high - prevClose),
            Math.abs(low - prevClose)
        );
    }

    /**
     * Calculates wilder-smoothed Average True Range (ATR)
     */
    public static calculateATR(highs: number[], lows: number[], closes: number[], period: number): number[] {
        const atr: number[] = new Array(closes.length).fill(0);
        if (closes.length < period) return atr;

        let trSum = 0;
        for (let i = 0; i < period; i++) {
            trSum += this.trueRange(highs[i], lows[i], i > 0 ? closes[i - 1] : null);
        }
        atr[period - 1] = trSum / period;

        for (let i = period; i < closes.length; i++) {
            const currentTR = this.trueRange(highs[i], lows[i], closes[i - 1]);
            atr[i] = (atr[i - 1] * (period - 1) + currentTR) / period;
        }
        return atr;
    }

    public static calculateEMA(values: number[], period: number): number[] {
        if (values.length < period) return new Array(values.length).fill(0);
        const ema = new Array(values.length).fill(0);
        const multiplier = 2 / (period + 1);
        
        let sum = 0;
        for (let i = 0; i < period; i++) {
            sum += values[i];
        }
        ema[period - 1] = sum / period;
        
        for (let i = period; i < values.length; i++) {
            ema[i] = (values[i] - ema[i - 1]) * multiplier + ema[i - 1];
        }
        
        return ema;
    }

    public static calculateRSI(closes: number[], period: number): number[] {
        if (closes.length < period) return new Array(closes.length).fill(50);
        const rsi = new Array(closes.length).fill(50);
        
        let avgGain = 0;
        let avgLoss = 0;
        
        for (let i = 1; i <= period; i++) {
            const change = closes[i] - closes[i - 1];
            if (change > 0) avgGain += change;
            else avgLoss -= change;
        }
        
        avgGain /= period;
        avgLoss /= period;
        
        let rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        rsi[period] = avgLoss === 0 ? 100 : 100 - (100 / (1 + rs));
        
        for (let i = period + 1; i < closes.length; i++) {
            const change = closes[i] - closes[i - 1];
            const gain = change > 0 ? change : 0;
            const loss = change < 0 ? -change : 0;
            
            avgGain = (avgGain * (period - 1) + gain) / period;
            avgLoss = (avgLoss * (period - 1) + loss) / period;
            
            rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
            rsi[i] = avgLoss === 0 ? 100 : 100 - (100 / (1 + rs));
        }
        
        return rsi;
    }

    /**
     * Calculates Volume-Weighted Average Price (VWAP) and Standard Deviation Bands
     */
    public static calculateVWAP(
        highs: number[], 
        lows: number[], 
        closes: number[], 
        volumes: number[]
    ): { vwap: number[]; upperBand1: number[]; lowerBand1: number[]; upperBand2: number[]; lowerBand2: number[]; stdDev: number[]; volumeAvailable: boolean } {
        const len = closes.length;
        const vwap: number[] = new Array(len).fill(0);
        const upperBand1: number[] = new Array(len).fill(0);
        const lowerBand1: number[] = new Array(len).fill(0);
        const upperBand2: number[] = new Array(len).fill(0);
        const lowerBand2: number[] = new Array(len).fill(0);
        const stdDevArr: number[] = new Array(len).fill(0);

        if (len === 0) return { vwap, upperBand1, lowerBand1, upperBand2, lowerBand2, stdDev: stdDevArr, volumeAvailable: false };

        const volCheck = detectRealVolumeAvailability(volumes.map(v => ({ close: 0, high: 0, low: 0, volume: v })));
        if (!volCheck.available) {
            return { vwap, upperBand1, lowerBand1, upperBand2, lowerBand2, stdDev: stdDevArr, volumeAvailable: false };
        }

        let cumVolume = 0;
        let cumVolumePrice = 0;
        const typicalPrices: number[] = [];

        for (let i = 0; i < len; i++) {
            const high = highs[i] ?? closes[i];
            const low = lows[i] ?? closes[i];
            const close = closes[i];
            const vol = volumes[i] && volumes[i] > 0 ? volumes[i] : 0;

            const typicalPrice = (high + low + close) / 3;
            typicalPrices.push(typicalPrice);

            cumVolume += vol;
            cumVolumePrice += typicalPrice * vol;

            const currentVwap = cumVolume > 0 ? cumVolumePrice / cumVolume : close;
            vwap[i] = currentVwap;

            // Calculate rolling variance of typical price around VWAP
            let sumSqDiff = 0;
            const lookback = Math.min(i + 1, 30);
            for (let j = i - lookback + 1; j <= i; j++) {
                const diff = typicalPrices[j] - currentVwap;
                sumSqDiff += diff * diff;
            }
            const currentStdDev = Math.sqrt(sumSqDiff / lookback);
            stdDevArr[i] = currentStdDev;

            upperBand1[i] = currentVwap + currentStdDev;
            lowerBand1[i] = currentVwap - currentStdDev;
            upperBand2[i] = currentVwap + 2 * currentStdDev;
            lowerBand2[i] = currentVwap - 2 * currentStdDev;
        }

        return { vwap, upperBand1, lowerBand1, upperBand2, lowerBand2, stdDev: stdDevArr, volumeAvailable: true };
    }

    /**
     * Calculates SuperTrend (ATR-based trend following volatility band)
     * Default: ATR Period 10, Multiplier 3.0
     */
    public static calculateSuperTrend(
        highs: number[], 
        lows: number[], 
        closes: number[], 
        period: number = 10, 
        multiplier: number = 3.0
    ): { superTrend: number[]; direction: ('BUY' | 'SELL')[]; upperBand: number[]; lowerBand: number[] } {
        const len = closes.length;
        const superTrend: number[] = new Array(len).fill(0);
        const direction: ('BUY' | 'SELL')[] = new Array(len).fill('BUY');
        const upperBand: number[] = new Array(len).fill(0);
        const lowerBand: number[] = new Array(len).fill(0);

        if (len === 0) return { superTrend, direction, upperBand, lowerBand };

        const atr = this.calculateATR(highs, lows, closes, period);

        let prevUpper = 0;
        let prevLower = 0;
        let prevDir: 'BUY' | 'SELL' = 'BUY';

        for (let i = 0; i < len; i++) {
            const hl2 = (highs[i] + lows[i]) / 2;
            const currentAtr = atr[i] > 0 ? atr[i] : (closes[i] * 0.002);

            let basicUpper = hl2 + multiplier * currentAtr;
            let basicLower = hl2 - multiplier * currentAtr;

            let finalUpper = basicUpper;
            let finalLower = basicLower;

            if (i > 0) {
                finalUpper = (basicUpper < prevUpper || closes[i - 1] > prevUpper) ? basicUpper : prevUpper;
                finalLower = (basicLower > prevLower || closes[i - 1] < prevLower) ? basicLower : prevLower;
            }

            let currentDir: 'BUY' | 'SELL' = prevDir;
            if (prevDir === 'BUY' && closes[i] < finalLower) {
                currentDir = 'SELL';
            } else if (prevDir === 'SELL' && closes[i] > finalUpper) {
                currentDir = 'BUY';
            }

            direction[i] = currentDir;
            superTrend[i] = currentDir === 'BUY' ? finalLower : finalUpper;
            upperBand[i] = finalUpper;
            lowerBand[i] = finalLower;

            prevUpper = finalUpper;
            prevLower = finalLower;
            prevDir = currentDir;
        }

        return { superTrend, direction, upperBand, lowerBand };
    }
}

export class IndexQuantMath extends QuantMath {
    /**
     * Calculates dynamic hedge ratio (Beta) and Correlation (r) over a rolling window
     */
    public static calculateRegressionAndCorrelation(x: number[], y: number[]): { beta: number; correlation: number } {
        if (x.length !== y.length || x.length === 0) return { beta: 1, correlation: 0 };
        
        const n = x.length;
        const meanX = this.calculateMean(x);
        const meanY = this.calculateMean(y);
        
        let covariance = 0;
        let varianceX = 0;
        let varianceY = 0;

        for (let i = 0; i < n; i++) {
            const dx = x[i] - meanX;
            const dy = y[i] - meanY;
            covariance += dx * dy;
            varianceX += dx * dx;
            varianceY += dy * dy;
        }

        const beta = varianceX === 0 ? 0 : covariance / varianceX;
        const correlation = (varianceX === 0 || varianceY === 0) ? 0 : covariance / Math.sqrt(varianceX * varianceY);

        return { beta, correlation };
    }
}

export class SMTEngine {
    private lookback: number;

    constructor(lookbackBars: number = 48) {
        this.lookback = lookbackBars;
    }

    /**
     * Detects micro Fair Value Gaps in lower timeframe (30s/1m) data streams
     */
    public scanFairValueGaps(data: TechnicalArrays, depth: number = 5): FairValueGap[] {
        const fvgs: FairValueGap[] = [];
        const t = data.closes.length - 1;

        // Loop backwards through recent structural formations
        for (let i = t - 1; i > t - depth && i > 1; i--) {
            // Bullish FVG: Low of Bar[i+1] > High of Bar[i-1]
            if (data.lows[i + 1] > data.highs[i - 1] && data.closes[i] > data.opens[i]) {
                fvgs.push({
                    index: i,
                    type: 'BULLISH',
                    top: data.lows[i + 1],
                    bottom: data.highs[i - 1],
                    isMitigated: data.lows[t] <= data.highs[i - 1]
                });
            }
            // Bearish FVG: High of Bar[i+1] < Low of Bar[i-1]
            if (data.highs[i + 1] < data.lows[i - 1] && data.closes[i] < data.opens[i]) {
                fvgs.push({
                    index: i,
                    type: 'BEARISH',
                    top: data.lows[i - 1],
                    bottom: data.highs[i + 1],
                    isMitigated: data.highs[t] >= data.lows[i - 1]
                });
            }
        }
        return fvgs;
    }

    public evaluate(
        dxySeries: MarketSeries,
        eurusdSeries: MarketSeries,
        gbpusdSeries: MarketSeries,
        newsSentiment: number
    ): Partial<WeightedScore> {
        const dxy = QuantMath.extractArrays(dxySeries);
        const eu = QuantMath.extractArrays(eurusdSeries);
        const gu = QuantMath.extractArrays(gbpusdSeries);

        const t = gu.closes.length - 1;
        if (t < this.lookback) return { grade: 'NO TRADE' };
        
        const breakdown: string[] = [];

        // 1. Session Timing Module
        const estTime = gu.times[t] || new Date();
        const hour = estTime.getUTCHours() - 5; // Simplified EST conversion
        const adjustedHour = hour < 0 ? hour + 24 : hour;
        
        let sessionTiming = 0;
        if ((adjustedHour >= 3 && adjustedHour < 5) || (adjustedHour >= 8 && adjustedHour < 11)) {
            sessionTiming = 15;
            breakdown.push(`Premium Volume Windows Active: ${adjustedHour}:00 EST`);
        } else {
            sessionTiming = 5;
            breakdown.push(`Off-Peak Session Window: ${adjustedHour}:00 EST`);
        }

        // 2. High Probability Structural Sweeps Math
        const dxySessionHigh = QuantMath.rollingMax(dxy.highs, this.lookback, 1);
        const euSessionLow = QuantMath.rollingMin(eu.lows, this.lookback, 1);
        const guSessionLow = QuantMath.rollingMin(gu.lows, this.lookback, 1);

        const dxySwept = dxy.highs[t] > dxySessionHigh;
        const euSwept = eu.lows[t] < euSessionLow;
        const guFailedToSweep = gu.lows[t] >= guSessionLow && gu.lows[t] <= guSessionLow + 0.00025; 

        let smcStructure = 0;
        if (dxySwept && euSwept && guFailedToSweep) {
            smcStructure = 30;
            breakdown.push("SMT CONFIRMED: DXY/EURUSD Swept External Pools, GBPUSD Formed Higher Low");
        } else {
            breakdown.push("SMT Dissimilarity Check Inconclusive");
        }

        // 3. Lower Timeframe Confirmation Tracker (BOS & FVG Validation)
        let volumeProfile = 0;
        const recentFVGs = this.scanFairValueGaps(gu, 6);
        const unmitigatedBullishFVG = recentFVGs.find(f => f.type === 'BULLISH' && !f.isMitigated);
        
        const lowerTimeframeBOS = gu.closes[t] > gu.highs[t - 2];

        if (unmitigatedBullishFVG && lowerTimeframeBOS) {
            volumeProfile = 20;
            breakdown.push("Lower Timeframe BOS Confirmed with Active Discount Fair Value Gap");
        } else if (unmitigatedBullishFVG) {
            volumeProfile = 12;
            breakdown.push("Discount Structural Anomalies Discovered; Awaiting BOS Displacement");
        }

        // 4. Macro Trend Bias Matrix (200 EMA Primary Anchor)
        let globalTrend = 0;
        const ema200Eval = evaluateEma200Trend(guSeries.bars as unknown as FoundationCandle[]);
        if (ema200Eval.trendBias === 'BULLISH') {
            globalTrend = 20;
            breakdown.push(`200 EMA Trend Alignment: BULLISH (${ema200Eval.slopeDirection}, Price ${ema200Eval.distancePct >= 0 ? '+' : ''}${ema200Eval.distancePct.toFixed(2)}% vs 200 EMA)`);
        } else if (ema200Eval.trendBias === 'BEARISH') {
            globalTrend = 10;
            breakdown.push(`200 EMA Trend Alignment: BEARISH (${ema200Eval.slopeDirection}, Price ${ema200Eval.distancePct.toFixed(2)}% vs 200 EMA)`);
        }

        const totalScore = smcStructure + volumeProfile + globalTrend + newsSentiment + sessionTiming;
        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 85 && smcStructure === 30) { grade = 'A+'; suggestedRiskPercent = 2.0; }
        else if (totalScore >= 70) { grade = 'A';  suggestedRiskPercent = 1.5; }
        else if (totalScore >= 55) { grade = 'B+'; suggestedRiskPercent = 1.0; }
        else if (totalScore >= 40) { grade = 'B';  suggestedRiskPercent = 0.5; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown };
    }
}

export class StatArbEngine {
    private lookback: number;
    private zThreshold: number;

    constructor(lookbackBars: number = 120, threshold: number = 2.0) {
        this.lookback = lookbackBars;
        this.zThreshold = threshold;
    }

    public evaluate(
        eurusdSeries: MarketSeries,
        gbpusdSeries: MarketSeries,
        newsSentiment: number
    ): Partial<WeightedScore> {
        const eu = QuantMath.extractArrays(eurusdSeries);
        const gu = QuantMath.extractArrays(gbpusdSeries);
        const t = eu.closes.length - 1;
        const breakdown: string[] = [];

        if (eu.closes.length < this.lookback) {
            return { grade: 'NO TRADE', breakdown: ["Data stream initialization error"] };
        }

        // 1. Rolling Ratio Calculations Matrix
        const ratios: number[] = [];
        for (let i = t - this.lookback + 1; i <= t; i++) {
            ratios.push(eu.closes[i] / gu.closes[i]);
        }

        const currentRatio = ratios[ratios.length - 1];
        const mean = QuantMath.calculateMean(ratios);
        const stdDev = QuantMath.calculateStdDev(ratios, mean);
        const zScore = stdDev !== 0 ? (currentRatio - mean) / stdDev : 0;

        let globalTrend = 0;
        if (Math.abs(zScore) >= this.zThreshold) {
            globalTrend = 20;
            breakdown.push(`STATISTICAL ARBITRAGE ACTIVE: Real-Time Z-Score [${zScore.toFixed(3)}] >= Threshold [${this.zThreshold}]`);
        } else if (Math.abs(zScore) >= 1.5) {
            globalTrend = 10;
            breakdown.push(`Spread Expanding outside normal distribution lines: Z-Score = ${zScore.toFixed(3)}`);
        } else {
            breakdown.push(`Spread contained inside equilibrium parameters: Z-Score = ${zScore.toFixed(3)}`);
        }

        // 2. Volatility Alignment Calculations via ATR Tracking
        let volumeProfile = 0;
        const euAtrArray = QuantMath.calculateATR(eu.highs, eu.lows, eu.closes, 14);
        const guAtrArray = QuantMath.calculateATR(gu.highs, gu.lows, gu.closes, 14);
        
        const currentEuAtr = euAtrArray[t];
        const currentGuAtr = guAtrArray[t];
        const atrRatio = currentGuAtr !== 0 ? currentEuAtr / currentGuAtr : 1.0;

        if (atrRatio >= 0.75 && atrRatio <= 1.35) {
            volumeProfile = 20;
            breakdown.push(`Volatility distribution stable. Dynamic Hedging Ratio Weighting: ${atrRatio.toFixed(3)}`);
        } else {
            volumeProfile = 5;
            breakdown.push(`Asymmetric Volatility Discovered. Hedge Ratios requiring increased cushion.`);
        }

        let smcStructure = Math.abs(zScore) >= this.zThreshold ? 25 : 5;
        let sessionTiming = 15;

        const totalScore = smcStructure + volumeProfile + globalTrend + newsSentiment + sessionTiming;
        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 80 && Math.abs(zScore) >= this.zThreshold) { grade = 'A'; suggestedRiskPercent = 1.5; }
        else if (totalScore >= 65) { grade = 'B+'; suggestedRiskPercent = 1.0; }
        else if (totalScore >= 45) { grade = 'B';  suggestedRiskPercent = 0.5; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown };
    }
}

export class VelocityLagEngine {
    private kBars: number;
    private entryThresholdPips: number;

    constructor(kBarsLookback: number = 4, pipThreshold: number = 15.0) {
        this.kBars = kBarsLookback;             
        this.entryThresholdPips = pipThreshold; 
    }

    public evaluate(
        eurusdSeries: MarketSeries,
        gbpusdSeries: MarketSeries,
        newsSentiment: number
    ): Partial<WeightedScore> {
        const eu = QuantMath.extractArrays(eurusdSeries);
        const gu = QuantMath.extractArrays(gbpusdSeries);
        const t = eu.closes.length - 1;
        const breakdown: string[] = [];

        if (eu.closes.length <= this.kBars) {
            return { grade: 'NO TRADE', breakdown: ["Historical streams insufficient"] };
        }

        const timeStamp = gu.times[t] || new Date();
        const hour = timeStamp.getUTCHours() - 5; 
        const minute = timeStamp.getUTCMinutes();

        let sessionTiming = 0;
        if (hour === 3 && minute <= 20) {
            sessionTiming = 15;
            breakdown.push(`CRITICAL VELOCITY BOUNDARY: London Bank Clearing Open detected.`);
        } else if (hour === 3 || hour === 8) {
            sessionTiming = 10;
            breakdown.push("Active trading session volume present.");
        } else {
            sessionTiming = 2;
            breakdown.push("Velocity mechanics inactive outside major session transitions.");
        }

        const euVelocityPips = ((eu.closes[t] - eu.closes[t - this.kBars]) / eu.closes[t - this.kBars]) * 10000;
        const guVelocityPips = ((gu.closes[t] - gu.closes[t - this.kBars]) / gu.closes[t - this.kBars]) * 10000;
        
        const absoluteVelocityDelta = Math.abs(guVelocityPips - euVelocityPips);

        let volumeProfile = 0;
        let smcStructure = 0;

        if (Math.abs(guVelocityPips) >= 20.0 && absoluteVelocityDelta >= this.entryThresholdPips) {
            volumeProfile = 20;
            smcStructure = 25;
            breakdown.push(`ARBITRAGE DELTA DISCOVERED: Velocity Delta = ${absoluteVelocityDelta.toFixed(1)} Pips. [Cable Velocity: ${guVelocityPips.toFixed(1)} | Euro Velocity: ${euVelocityPips.toFixed(1)}]`);
        } else {
            breakdown.push(`System velocities synchronized inside normal boundaries. Real-time Delta: ${absoluteVelocityDelta.toFixed(1)} pips.`);
        }

        let globalTrend = 15; 
        const totalScore = smcStructure + volumeProfile + globalTrend + newsSentiment + sessionTiming;

        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 75 && sessionTiming === 15) { grade = 'A'; suggestedRiskPercent = 1.00; }
        else if (totalScore >= 60) { grade = 'B+'; suggestedRiskPercent = 0.75; }
        else if (totalScore >= 45) { grade = 'B';  suggestedRiskPercent = 0.50; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown };
    }
}

export class IndexSMTEngine {
    private lookback: number;

    constructor(lookbackBars: number = 60) {
        this.lookback = lookbackBars;
    }

    public evaluate(
        us30Series: MarketSeries,
        nas100Series: MarketSeries,
        newsSentiment: number
    ): Partial<WeightedScore> {
        const us30 = IndexQuantMath.extractArrays(us30Series);
        const nas = IndexQuantMath.extractArrays(nas100Series);
        const t = us30.closes.length - 1;
        if (t < this.lookback) return { grade: 'NO TRADE' };
        
        const breakdown: string[] = [];

        const timeStamp = us30.times[t] || new Date();
        const hour = timeStamp.getUTCHours() - 5; 
        const minute = timeStamp.getUTCMinutes();
        const timeDecimal = hour + (minute / 60);

        let sessionTiming = 0;
        if ((timeDecimal >= 9.5 && timeDecimal <= 11.5) || (timeDecimal >= 14.0 && timeDecimal <= 16.0)) {
            sessionTiming = 15;
            breakdown.push("Peak New York Equities Open/Close Volume Window Active.");
        } else if (timeDecimal >= 12.0 && timeDecimal <= 13.5) {
            sessionTiming = 2; 
            breakdown.push("DANGER: Low Liquidity Lunch Hour. Fakeouts probable.");
        } else {
            sessionTiming = 5;
        }

        const us30SessionHigh = IndexQuantMath.rollingMax(us30.highs, this.lookback, 1);
        const nasSessionHigh = IndexQuantMath.rollingMax(nas.highs, this.lookback, 1);

        const us30Swept = us30.highs[t] > us30SessionHigh;
        const nasFailedToSweep = nas.highs[t] <= nasSessionHigh; 

        let smcStructure = 0;
        if (us30Swept && nasFailedToSweep) {
            smcStructure = 30;
            breakdown.push("INTRADAY SMT CONFIRMED: US30 Swept Highs, NAS100 displays Relative Weakness.");
        } else {
            breakdown.push("Indices tracking structurally aligned.");
        }

        let volumeProfile = 0;
        const nasBearishDisplacement = nas.closes[t] < nas.lows[t - 2]; 

        if (nasBearishDisplacement) {
            volumeProfile = 20;
            breakdown.push("Micro Bearish BOS Confirmed on NAS100. Institutional sell-side delivery validated.");
        }

        let globalTrend = us30.closes[t] < us30.opens[Math.max(0, t - 30)] ? 20 : 5; 
        const totalScore = smcStructure + volumeProfile + globalTrend + newsSentiment + sessionTiming;

        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 80 && smcStructure === 30 && sessionTiming === 15) { grade = 'A+'; suggestedRiskPercent = 2.0; }
        else if (totalScore >= 65) { grade = 'A';  suggestedRiskPercent = 1.0; }
        else if (totalScore >= 50) { grade = 'B';  suggestedRiskPercent = 0.5; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown };
    }
}

export class IndexStatArbEngine {
    private lookback: number;
    private entryZ: number;
    private invalidateZ: number;

    constructor(lookbackBars: number = 400, entryZ: number = 2.5, invalidateZ: number = 4.0) {
        this.lookback = lookbackBars;
        this.entryZ = entryZ;
        this.invalidateZ = invalidateZ;
    }

    public evaluate(
        nas100Series: MarketSeries,
        spx500Series: MarketSeries,
        newsSentiment: number
    ): Partial<WeightedScore> {
        const nas = IndexQuantMath.extractArrays(nas100Series);
        const spx = IndexQuantMath.extractArrays(spx500Series);
        const t = nas.closes.length - 1;
        const breakdown: string[] = [];

        if (nas.closes.length < this.lookback) {
            return { grade: 'NO TRADE', breakdown: ["Buffering data..."] };
        }

        const recentNas = nas.closes.slice(t - this.lookback, t + 1);
        const recentSpx = spx.closes.slice(t - this.lookback, t + 1);
        const { beta, correlation } = IndexQuantMath.calculateRegressionAndCorrelation(recentSpx, recentNas);

        const spreadArray = recentNas.map((nVal, i) => nVal - (beta * recentSpx[i]));
        const currentSpread = spreadArray[spreadArray.length - 1];
        
        const spreadMean = IndexQuantMath.calculateMean(spreadArray);
        const spreadStdDev = IndexQuantMath.calculateStdDev(spreadArray, spreadMean);
        const zScore = spreadStdDev !== 0 ? (currentSpread - spreadMean) / spreadStdDev : 0;

        let globalTrend = 0;
        let smcStructure = 0;

        if (Math.abs(zScore) >= this.invalidateZ) {
            breakdown.push(`STRUCTURAL INVALIDATION: Z-Score [${zScore.toFixed(2)}] hit ±4.0. Regime shift detected. DO NOT TRADE.`);
        } else if (Math.abs(zScore) >= this.entryZ) {
            globalTrend = 20;
            smcStructure = 25;
            breakdown.push(`HFT ARBITRAGE TRIGGER: Spread overextended. Z-Score: ${zScore.toFixed(2)}. Dynamic Beta: ${beta.toFixed(2)}`);
        } else {
            breakdown.push(`Spread stabilizing. Current Z-Score: ${zScore.toFixed(2)}`);
        }

        let volumeProfile = 0;
        if (correlation > 0.85) {
            volumeProfile = 20;
            breakdown.push(`Strong algorithmic correlation intact (r = ${correlation.toFixed(2)}). Mean reversion highly probable.`);
        } else {
            breakdown.push(`Correlation breaking down (r = ${correlation.toFixed(2)}). Proceed with caution.`);
        }

        let sessionTiming = 15; 
        const totalScore = smcStructure + volumeProfile + globalTrend + newsSentiment + sessionTiming;

        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 80 && Math.abs(zScore) >= this.entryZ && Math.abs(zScore) < this.invalidateZ) { 
            grade = 'A'; suggestedRiskPercent = 1.0; 
        }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown };
    }
}

export class IndexLeadLagEngine {
    private corrLookback: number;
    private velocityBars: number;

    constructor(corrLookback: number = 10, velocityBars: number = 3) {
        this.corrLookback = corrLookback;
        this.velocityBars = velocityBars;
    }

    public evaluate(
        nas100Series: MarketSeries,
        us30Series: MarketSeries,
        newsSentiment: number
    ): Partial<WeightedScore> {
        const nas = IndexQuantMath.extractArrays(nas100Series);
        const us30 = IndexQuantMath.extractArrays(us30Series);
        const t = nas.closes.length - 1;
        const breakdown: string[] = [];

        if (t < this.corrLookback) return { grade: 'NO TRADE' };

        const recentNas = nas.closes.slice(t - this.corrLookback, t + 1);
        const recentUS30 = us30.closes.slice(t - this.corrLookback, t + 1);
        const { correlation } = IndexQuantMath.calculateRegressionAndCorrelation(recentNas, recentUS30);

        const nasVel = ((nas.closes[t] - nas.closes[t - this.velocityBars]) / nas.closes[t - this.velocityBars]) * 10000;
        const us30Vel = ((us30.closes[t] - us30.closes[t - this.velocityBars]) / us30.closes[t - this.velocityBars]) * 10000;
        const velocityDelta = Math.abs(nasVel - us30Vel);

        let smcStructure = 0;
        let volumeProfile = 0;

        if (correlation > 0.80) {
            volumeProfile = 15;
            breakdown.push(`High Micro-Correlation Intact (r = ${correlation.toFixed(2)}). Basket algorithms active.`);
            
            if (nasVel > 15.0 && velocityDelta > 10.0) {
                smcStructure = 25;
                breakdown.push(`LEAD-LAG ANOMALY: NAS100 Leading Bullish (+${nasVel.toFixed(1)} bps). US30 Lagging. Long US30 execution signaled.`);
            } else if (nasVel < -15.0 && velocityDelta > 10.0) {
                smcStructure = 25;
                breakdown.push(`LEAD-LAG ANOMALY: NAS100 Leading Bearish (${nasVel.toFixed(1)} bps). US30 Lagging. Short US30 execution signaled.`);
            } else {
                breakdown.push("No violent velocity discrepancies detected.");
            }
        } else {
            breakdown.push(`Correlation decoupling (r = ${correlation.toFixed(2)}). Arbitrage gap unsafe to trade.`);
        }

        let sessionTiming = 15; 
        let globalTrend = 15;
        const totalScore = smcStructure + volumeProfile + globalTrend + newsSentiment + sessionTiming;

        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 70 && smcStructure === 25) { grade = 'A'; suggestedRiskPercent = 1.0; }
        else if (totalScore >= 55 && smcStructure === 25) { grade = 'B'; suggestedRiskPercent = 0.5; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown };
    }
}

export class SingleAssetRegimeEngine {
    private lookback: number;
    
    constructor(lookbackBars: number = 20) {
        this.lookback = lookbackBars;
    }

    public evaluate(
        series: MarketSeries, 
        newsSentiment: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): Partial<WeightedScore> & { direction?: 'BUY' | 'SELL' } {
        const data = QuantMath.extractArrays(series);
        const t = data.closes.length - 1;
        const breakdown: string[] = [];
        
        if (t < this.lookback) {
            return { grade: 'NO TRADE', breakdown: ["Insufficient data for regime analysis."] };
        }

        const hasRealL2 = Boolean(depth && ((depth.bids?.length || 0) > 0 || (depth.asks?.length || 0) > 0));
        const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[], {
            isRealL2Active: hasRealL2,
        });
        const trendDir: 'BUY' | 'SELL' =
            foundation.ema200.trendBias === 'BULLISH'
                ? 'BUY'
                : foundation.ema200.trendBias === 'BEARISH'
                    ? 'SELL'
                    : (foundation.ema200.ema20 ?? data.closes[t]) >= (foundation.ema200.ema50 ?? data.closes[t])
                        ? 'BUY'
                        : 'SELL';

        let globalTrend = 0;
        let smcStructure = 0;

        const ema200Val = foundation.ema200.ema200;
        const ema200Tag = ema200Val ? ema200Val.toFixed(4) : 'N/A';

        if (foundation.ema200.trendBias === 'BULLISH' && foundation.ema200.slopeDirection === 'RISING') {
            globalTrend = 22;
            smcStructure = foundation.structure.bos.detected && foundation.structure.bos.direction === 'BULLISH' ? 24 : 18;
            breakdown.push(`200 EMA BULLISH REGIME: Price ${foundation.ema200.distancePct >= 0 ? '+' : ''}${foundation.ema200.distancePct.toFixed(2)}% above rising 200 EMA (${ema200Tag}). Structure: ${foundation.structure.swingRegime}.`);
        } else if (foundation.ema200.trendBias === 'BEARISH' && foundation.ema200.slopeDirection === 'FALLING') {
            globalTrend = 22;
            smcStructure = foundation.structure.bos.detected && foundation.structure.bos.direction === 'BEARISH' ? 24 : 18;
            breakdown.push(`200 EMA BEARISH REGIME: Price ${foundation.ema200.distancePct.toFixed(2)}% below falling 200 EMA (${ema200Tag}). Structure: ${foundation.structure.swingRegime}.`);
        } else if (foundation.ema200.trendBias !== 'NEUTRAL') {
            globalTrend = 14;
            smcStructure = foundation.structure.choch.detected ? 16 : 10;
            breakdown.push(`200 EMA ${foundation.ema200.trendBias} PULLBACK/CONSOLIDATION (${foundation.ema200.slopeDirection}) • ${foundation.structure.choch.label}.`);
        } else {
            globalTrend = 6;
            smcStructure = 6;
            breakdown.push(`CHOPPY REGIME around 200 EMA (${ema200Tag}) • RSI(14): ${foundation.momentum.rsi14.toFixed(1)} (${foundation.momentum.rsiState}).`);
        }

        if (foundation.structure.liquiditySweep.detected) {
            smcStructure = Math.min(30, smcStructure + 6);
            breakdown.push(`LIQUIDITY SWEEP: ${foundation.structure.liquiditySweep.label}.`);
        }

        const atr14 = foundation.momentum.atr14;
        const atrPct = foundation.momentum.atrPct;
        const rsi14 = foundation.momentum.rsi14;
        breakdown.push(`MOMENTUM & VOLATILITY: RSI(14)=${rsi14.toFixed(1)} [${foundation.momentum.rsiState}] | ATR(14)=${atr14.toFixed(5)} (${atrPct.toFixed(3)}%, ${foundation.momentum.volatilityRegime}).`);

        // Conditional Volume (only scored when genuine volume telemetry exists)
        let volumeProfile = 0;
        const volumeAvailable = foundation.volume.available;
        if (volumeAvailable) {
            if (foundation.volume.trend === 'SURGING') {
                volumeProfile = 20;
                breakdown.push(`VOLUME SURGE CONFIRMED: RVOL ${foundation.volume.rvol.toFixed(2)}x (${foundation.volume.source}).`);
            } else if (foundation.volume.trend === 'DECLINING') {
                volumeProfile = 8;
                breakdown.push(`VOLUME FADING: RVOL ${foundation.volume.rvol.toFixed(2)}x.`);
            } else {
                volumeProfile = 14;
                breakdown.push(`VOLUME NORMAL: RVOL ${foundation.volume.rvol.toFixed(2)}x (${foundation.volume.source}).`);
            }
        } else {
            breakdown.push(`VOLUME TELEMETRY UNAVAILABLE on current feed — scored purely on 200 EMA, RSI/ATR & Market Structure.`);
        }

        let sessionTiming = 15;

        let l2Bonus = 0;
        let l2Notes = '';
        if (depth && (depth.bids?.length || depth.asks?.length)) {
            const bids = depth.bids || [];
            const asks = depth.asks || [];
            const totalBids = bids.reduce((sum, b) => sum + (b[1] || 0), 0);
            const totalAsks = asks.reduce((sum, a) => sum + (a[1] || 0), 0);
            const totalDepth = totalBids + totalAsks;
            if (totalDepth > 0) {
                const l2Imbalance = (totalBids - totalAsks) / totalDepth;
                const imbalancePercent = l2Imbalance * 100;

                if (trendDir === 'BUY') {
                    if (l2Imbalance > 0.15) {
                        l2Bonus = 15;
                        l2Notes = `L2 ORDERBOOK CONFLUENCE: Bids dominate asks by ${imbalancePercent.toFixed(1)}% (+15).`;
                    } else if (l2Imbalance < -0.15) {
                        l2Bonus = -15;
                        l2Notes = `L2 ORDERBOOK CONFLICT: Asks dominate bids by ${Math.abs(imbalancePercent).toFixed(1)}% (-15).`;
                    } else {
                        l2Notes = `L2 ORDERBOOK BALANCED: No dominant side.`;
                    }
                } else {
                    if (l2Imbalance < -0.15) {
                        l2Bonus = 15;
                        l2Notes = `L2 ORDERBOOK CONFLUENCE: Asks dominate bids by ${Math.abs(imbalancePercent).toFixed(1)}% (+15).`;
                    } else if (l2Imbalance > 0.15) {
                        l2Bonus = -15;
                        l2Notes = `L2 ORDERBOOK CONFLICT: Bids dominate asks by ${imbalancePercent.toFixed(1)}% (-15).`;
                    } else {
                        l2Notes = `L2 ORDERBOOK BALANCED: No dominant side.`;
                    }
                }
            }
        }

        const coreScore = globalTrend + smcStructure + newsSentiment + sessionTiming;
        const normalizedBase = volumeAvailable ? coreScore + volumeProfile : Math.round((coreScore / 85) * 100);
        const totalScore = Math.max(0, Math.min(100, normalizedBase + l2Bonus));
        if (l2Notes) breakdown.push(l2Notes);

        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 80) { grade = 'A+'; suggestedRiskPercent = 1.5; }
        else if (totalScore >= 70) { grade = 'A'; suggestedRiskPercent = 1.0; }
        else if (totalScore >= 55) { grade = 'B+'; suggestedRiskPercent = 0.5; }
        else if (totalScore >= 40) { grade = 'B'; suggestedRiskPercent = 0.25; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown, direction: trendDir };
    }
}

export class SingleAssetMomentumEngine {
    public evaluate(
        series: MarketSeries, 
        newsSentiment: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): Partial<WeightedScore> & { direction?: 'BUY' | 'SELL' } {
        const data = QuantMath.extractArrays(series);
        const t = data.closes.length - 1;
        const breakdown: string[] = [];

        if (t < 14) {
            return { grade: 'NO TRADE', breakdown: ["Insufficient data for momentum analysis."] };
        }

        const hasRealL2 = Boolean(depth && ((depth.bids?.length || 0) > 0 || (depth.asks?.length || 0) > 0));
        const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[], {
            isRealL2Active: hasRealL2,
        });
        const currentRsi = foundation.momentum.rsi14;
        const ema200Trend = foundation.ema200.trendBias;

        let direction: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
        let globalTrend = ema200Trend === 'NEUTRAL' ? 8 : 18;
        let smcStructure = foundation.structure.bos.detected ? 22 : foundation.structure.choch.detected ? 18 : 10;

        if (currentRsi > 60) {
            direction = 'BUY';
            if (ema200Trend === 'BULLISH') globalTrend += 6;
            breakdown.push(`BULLISH MOMENTUM: RSI(14)=${currentRsi.toFixed(1)} [${foundation.momentum.rsiState}] | ATR(14)=${foundation.momentum.atrPct.toFixed(3)}% | 200 EMA: ${ema200Trend}.`);
        } else if (currentRsi < 40) {
            direction = 'SELL';
            if (ema200Trend === 'BEARISH') globalTrend += 6;
            breakdown.push(`BEARISH MOMENTUM: RSI(14)=${currentRsi.toFixed(1)} [${foundation.momentum.rsiState}] | ATR(14)=${foundation.momentum.atrPct.toFixed(3)}% | 200 EMA: ${ema200Trend}.`);
        } else {
            direction = ema200Trend === 'BEARISH' ? 'SELL' : 'BUY';
            breakdown.push(`MOMENTUM BALANCED: RSI(14)=${currentRsi.toFixed(1)} | 200 EMA Bias: ${ema200Trend} | ${foundation.structure.bos.label}.`);
        }

        const volumeAvailable = foundation.volume.available;
        const volumeProfile = volumeAvailable ? (foundation.volume.trend === 'SURGING' ? 20 : 14) : 0;
        if (volumeAvailable) {
            breakdown.push(`VOLUME: RVOL ${foundation.volume.rvol.toFixed(2)}x (${foundation.volume.trend}).`);
        } else {
            breakdown.push(`VOLUME UNAVAILABLE on feed — evaluated via RSI(14), ATR(14), 200 EMA & Market Structure.`);
        }
        const sessionTiming = 15;

        let l2Bonus = 0;
        let l2Notes = '';
        if (depth && (depth.bids?.length || depth.asks?.length)) {
            const bids = depth.bids || [];
            const asks = depth.asks || [];
            const totalBids = bids.reduce((sum, b) => sum + (b[1] || 0), 0);
            const totalAsks = asks.reduce((sum, a) => sum + (a[1] || 0), 0);
            const totalDepth = totalBids + totalAsks;
            if (totalDepth > 0) {
                const l2Imbalance = (totalBids - totalAsks) / totalDepth;
                const imbalancePercent = l2Imbalance * 100;

                if (direction === 'BUY') {
                    if (l2Imbalance > 0.15) {
                        l2Bonus = 15;
                        l2Notes = `L2 ORDERBOOK CONFLUENCE: Bids dominate asks by ${imbalancePercent.toFixed(1)}% (+15).`;
                    } else if (l2Imbalance < -0.15) {
                        l2Bonus = -20;
                        l2Notes = `L2 ORDERBOOK CONFLICT: Asks dominate bids by ${Math.abs(imbalancePercent).toFixed(1)}% (-20).`;
                    }
                } else if (direction === 'SELL') {
                    if (l2Imbalance < -0.15) {
                        l2Bonus = 15;
                        l2Notes = `L2 ORDERBOOK CONFLUENCE: Asks dominate bids by ${Math.abs(imbalancePercent).toFixed(1)}% (+15).`;
                    } else if (l2Imbalance > 0.15) {
                        l2Bonus = -20;
                        l2Notes = `L2 ORDERBOOK CONFLICT: Bids dominate asks by ${imbalancePercent.toFixed(1)}% (-20).`;
                    }
                }
            }
        }

        const coreScore = globalTrend + smcStructure + newsSentiment + sessionTiming;
        const normalizedBase = volumeAvailable ? coreScore + volumeProfile : Math.round((coreScore / 85) * 100);
        const totalScore = Math.max(0, Math.min(100, normalizedBase + l2Bonus));
        if (l2Notes) breakdown.push(l2Notes);

        let grade: StrategyTier = 'NO TRADE';
        let suggestedRiskPercent = 0;

        if (totalScore >= 85) { grade = 'A+'; suggestedRiskPercent = 2.0; }
        else if (totalScore >= 70) { grade = 'A'; suggestedRiskPercent = 1.0; }
        else if (totalScore >= 55) { grade = 'B+'; suggestedRiskPercent = 0.5; }
        else if (totalScore >= 40) { grade = 'B'; suggestedRiskPercent = 0.25; }

        return { grade, totalScore, suggestedRiskPercent, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown, direction: direction !== 'NEUTRAL' ? direction : 'BUY' };
    }
}

export class SupportResistancePowerEngine {
    public evaluate(
        series: MarketSeries, 
        newsSentiment: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): Partial<WeightedScore> & { direction?: 'BUY' | 'SELL' } {
        const data = QuantMath.extractArrays(series);
        const t = data.closes.length - 1;
        const breakdown: string[] = [];

        if (t < 20) {
            return { grade: 'NO TRADE', breakdown: ["Insufficient data for Support & Resistance Power analysis."] };
        }

        const hasRealL2 = Boolean(depth && ((depth.bids?.length || 0) > 0 || (depth.asks?.length || 0) > 0));
        const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[], {
            isRealL2Active: hasRealL2,
        });
        const currentClose = data.closes[t];
        const maxHigh = foundation.structure.lastSwingHigh?.price ?? Math.max(...data.highs.slice(-30));
        const minLow = foundation.structure.lastSwingLow?.price ?? Math.min(...data.lows.slice(-30));
        const midPoint = (maxHigh + minLow) / 2;

        const distToLow = Math.abs(currentClose - minLow) / currentClose;
        const distToHigh = Math.abs(currentClose - maxHigh) / currentClose;

        let direction: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
        let smcStructure = 25;
        let globalTrend = foundation.ema200.trendBias !== 'NEUTRAL' ? 22 : 14;

        if (distToLow < 0.003 || (foundation.structure.liquiditySweep.detected && foundation.structure.liquiditySweep.type === 'SSL_SWEEP_RECLAIM')) {
            direction = 'BUY';
            smcStructure = 30;
            breakdown.push(`SWING SUPPORT / SSL RECLAIM: Testing swing low ${minLow.toFixed(4)} • 200 EMA: ${foundation.ema200.trendBias} • RSI(14): ${foundation.momentum.rsi14.toFixed(1)}.`);
        } else if (distToHigh < 0.003 || (foundation.structure.liquiditySweep.detected && foundation.structure.liquiditySweep.type === 'BSL_SWEEP_RECLAIM')) {
            direction = 'SELL';
            smcStructure = 30;
            breakdown.push(`SWING RESISTANCE / BSL RECLAIM: Testing swing high ${maxHigh.toFixed(4)} • 200 EMA: ${foundation.ema200.trendBias} • RSI(14): ${foundation.momentum.rsi14.toFixed(1)}.`);
        } else if (currentClose > midPoint) {
            direction = foundation.ema200.trendBias === 'BEARISH' ? 'SELL' : 'BUY';
            breakdown.push(`S&R STRUCTURE (${foundation.structure.swingRegime}): Above Equilibrium ${midPoint.toFixed(4)} | Swing High ${maxHigh.toFixed(4)} / Low ${minLow.toFixed(4)}.`);
        } else {
            direction = foundation.ema200.trendBias === 'BULLISH' ? 'BUY' : 'SELL';
            breakdown.push(`S&R STRUCTURE (${foundation.structure.swingRegime}): Below Equilibrium ${midPoint.toFixed(4)} | Swing High ${maxHigh.toFixed(4)} / Low ${minLow.toFixed(4)}.`);
        }

        const volumeAvailable = foundation.volume.available;
        const volumeProfile = volumeAvailable ? 18 : 0;
        if (!volumeAvailable) {
            breakdown.push(`Volume telemetry unavailable — S&R Power weighted by fractal Swings, BOS/CHoCH, 200 EMA & ATR.`);
        }
        const sessionTiming = 15;
        let l2Bonus = 0;

        if (depth && (depth.bids?.length || depth.asks?.length)) {
            const totalBids = (depth.bids || []).reduce((sum, b) => sum + (b[1] || 0), 0);
            const totalAsks = (depth.asks || []).reduce((sum, a) => sum + (a[1] || 0), 0);
            if (totalBids + totalAsks > 0) {
                const imb = (totalBids - totalAsks) / (totalBids + totalAsks);
                if (direction === 'BUY' && imb > 0.1) l2Bonus = 10;
                if (direction === 'SELL' && imb < -0.1) l2Bonus = 10;
            }
        }

        const rawCore = smcStructure + globalTrend + newsSentiment + sessionTiming + l2Bonus;
        const rawScore = volumeAvailable ? rawCore + volumeProfile : Math.round((rawCore / 80) * 100);
        const totalScore = Math.max(45, Math.min(92, rawScore));

        const grade: StrategyTier = totalScore >= 80 ? 'A' : totalScore >= 65 ? 'B+' : 'B';
        return { grade, totalScore, suggestedRiskPercent: 1.0, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown, direction: direction !== 'NEUTRAL' ? direction : 'BUY' };
    }
}

export class SmcOrderBlockEngine {
    public evaluate(
        series: MarketSeries, 
        newsSentiment: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): Partial<WeightedScore> & { direction?: 'BUY' | 'SELL' } {
        const data = QuantMath.extractArrays(series);
        const t = data.closes.length - 1;
        const breakdown: string[] = [];

        if (t < 20) {
            return { grade: 'NO TRADE', breakdown: ["Insufficient data for SMC Order Block evaluation."] };
        }

        const hasRealL2 = Boolean(depth && ((depth.bids?.length || 0) > 0 || (depth.asks?.length || 0) > 0));
        const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[], {
            isRealL2Active: hasRealL2,
        });

        let direction: 'BUY' | 'SELL' = foundation.ema200.trendBias === 'BEARISH' ? 'SELL' : 'BUY';
        let smcStructure = 24;

        if (foundation.structure.bos.detected) {
            direction = foundation.structure.bos.direction === 'BULLISH' ? 'BUY' : 'SELL';
            smcStructure = 30;
            breakdown.push(`SMC BOS CONFIRMED: ${foundation.structure.bos.label} | 200 EMA: ${foundation.ema200.trendBias} | ATR(14): ${foundation.momentum.atrPct.toFixed(3)}%.`);
        } else if (foundation.structure.choch.detected) {
            direction = foundation.structure.choch.direction === 'BULLISH' ? 'BUY' : 'SELL';
            smcStructure = 26;
            breakdown.push(`SMC CHoCH SHIFT: ${foundation.structure.choch.label} | RSI(14): ${foundation.momentum.rsi14.toFixed(1)}.`);
        } else {
            breakdown.push(`SMC STRUCTURE (${foundation.structure.swingRegime}): ${foundation.ema200.trendBias} 200 EMA bias • Evaluating FVG/OB equilibrium.`);
        }

        const volumeAvailable = foundation.volume.available;
        const volumeProfile = volumeAvailable ? (foundation.volume.trend === 'SURGING' ? 20 : 14) : 0;
        if (!volumeAvailable) {
            breakdown.push(`Volume unavailable on feed — OB/SMC graded via BOS, CHoCH, 200 EMA & ATR volatility.`);
        }
        const globalTrend = foundation.ema200.trendBias === (direction === 'BUY' ? 'BULLISH' : 'BEARISH') ? 22 : 12;
        const sessionTiming = 15;

        const rawCore = smcStructure + globalTrend + newsSentiment + sessionTiming;
        const totalScore = Math.max(45, Math.min(92, volumeAvailable ? rawCore + volumeProfile : Math.round((rawCore / 80) * 100)));

        const grade: StrategyTier = totalScore >= 80 ? 'A' : totalScore >= 65 ? 'B+' : 'B';
        return { grade, totalScore, suggestedRiskPercent: 1.25, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown, direction };
    }
}

export class LiquiditySweepEngine {
    public evaluate(
        series: MarketSeries, 
        newsSentiment: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): Partial<WeightedScore> & { direction?: 'BUY' | 'SELL' } {
        const data = QuantMath.extractArrays(series);
        const t = data.closes.length - 1;
        const breakdown: string[] = [];

        if (t < 20) {
            return { grade: 'NO TRADE', breakdown: ["Insufficient data for Liquidity Sweep evaluation."] };
        }

        const hasRealL2 = Boolean(depth && ((depth.bids?.length || 0) > 0 || (depth.asks?.length || 0) > 0));
        const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[], {
            isRealL2Active: hasRealL2,
        });

        let direction: 'BUY' | 'SELL' = foundation.ema200.trendBias === 'BEARISH' ? 'SELL' : 'BUY';
        let smcStructure = 22;

        if (foundation.structure.liquiditySweep.detected) {
            direction = foundation.structure.liquiditySweep.type === 'SSL_SWEEP_RECLAIM' ? 'BUY' : 'SELL';
            smcStructure = 30;
            breakdown.push(`LIQUIDITY SWEEP DETECTED: ${foundation.structure.liquiditySweep.label} • 200 EMA: ${foundation.ema200.trendBias} • RSI(14): ${foundation.momentum.rsi14.toFixed(1)}.`);
        } else {
            breakdown.push(`LIQUIDITY POOL WATCH: Last Swing High ${foundation.structure.lastSwingHigh?.price?.toFixed(4) ?? 'N/A'} / Low ${foundation.structure.lastSwingLow?.price?.toFixed(4) ?? 'N/A'} • ${foundation.structure.bos.label}.`);
        }

        const volumeAvailable = foundation.volume.available;
        const volumeProfile = volumeAvailable ? 18 : 0;
        if (!volumeAvailable) {
            breakdown.push(`Volume unavailable — sweep validated via fractal BSL/SSL wick reclaim & 200 EMA context.`);
        }
        const globalTrend = foundation.ema200.trendBias === (direction === 'BUY' ? 'BULLISH' : 'BEARISH') ? 22 : 12;
        const sessionTiming = 15;

        const rawCore = smcStructure + globalTrend + newsSentiment + sessionTiming;
        const totalScore = Math.max(45, Math.min(92, volumeAvailable ? rawCore + volumeProfile : Math.round((rawCore / 80) * 100)));

        const grade: StrategyTier = totalScore >= 80 ? 'A' : totalScore >= 65 ? 'B+' : 'B';
        return { grade, totalScore, suggestedRiskPercent: 1.0, smcStructure, volumeProfile, globalTrend, newsSentiment, sessionTiming, breakdown, direction };
    }
}

export class SuperTrendVwapEngine {
    public evaluate(
        series: MarketSeries,
        newsSentiment: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): Partial<WeightedScore> & { 
        direction?: 'BUY' | 'SELL'; 
        vwapValue?: number;
        superTrendValue?: number;
        mtfConfirmed?: boolean;
    } {
        const data = QuantMath.extractArrays(series);
        const t = data.closes.length - 1;
        const breakdown: string[] = [];

        if (t < 20) {
            return { grade: 'NO TRADE', breakdown: ["Insufficient candle history for SuperTrend + 200 EMA Sniper evaluation."] };
        }

        const hasRealL2 = Boolean(depth && ((depth.bids?.length || 0) > 0 || (depth.asks?.length || 0) > 0));
        const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[], {
            isRealL2Active: hasRealL2,
        });

        // 1. Compute VWAP only when genuine volume exists
        const vwapRes = QuantMath.calculateVWAP(data.highs, data.lows, data.closes, data.volumes);
        const hasVwap = vwapRes.volumeAvailable && vwapRes.vwap[t] > 0;
        const currentVwap = hasVwap ? vwapRes.vwap[t] : undefined;
        const upperB1 = hasVwap ? vwapRes.upperBand1[t] : 0;
        const lowerB1 = hasVwap ? vwapRes.lowerBand1[t] : 0;

        // 2. Compute SuperTrend (10, 3.0)
        const stRes = QuantMath.calculateSuperTrend(data.highs, data.lows, data.closes, 10, 3.0);
        const currentStDir = stRes.direction[t];
        const currentStVal = stRes.superTrend[t];

        // 3. 200 EMA Primary Trend & Momentum/Volatility
        const ema200Bias = foundation.ema200.trendBias;
        const ema200Val = foundation.ema200.ema200;
        const currentClose = data.closes[t];
        const direction: 'BUY' | 'SELL' = currentStDir;
        let smcScore = foundation.structure.bos.detected ? 34 : foundation.structure.choch.detected ? 30 : 24;
        let trendScore = ema200Bias === (direction === 'BUY' ? 'BULLISH' : 'BEARISH') ? 28 : 14;

        if (hasVwap && currentVwap !== undefined) {
            if (currentStDir === 'BUY') {
                if (currentClose >= currentVwap && currentClose <= upperB1) {
                    breakdown.push(`SUPERTREND + VWAP BULLISH: Price above VWAP (${currentVwap.toFixed(4)}) & SuperTrend support (${currentStVal.toFixed(4)}).`);
                    trendScore += 4;
                } else if (currentClose < currentVwap && currentClose >= lowerB1) {
                    breakdown.push(`VWAP DISCOUNT BUY: Pullback into -1σ VWAP (${lowerB1.toFixed(4)}) with SuperTrend BULLISH.`);
                    trendScore += 5;
                } else {
                    breakdown.push(`MOMENTUM EXPANSION BUY: Above VWAP +1σ with SuperTrend BULLISH.`);
                }
            } else {
                if (currentClose <= currentVwap && currentClose >= lowerB1) {
                    breakdown.push(`SUPERTREND + VWAP BEARISH: Price below VWAP (${currentVwap.toFixed(4)}) & SuperTrend ceiling (${currentStVal.toFixed(4)}).`);
                    trendScore += 4;
                } else if (currentClose > currentVwap && currentClose <= upperB1) {
                    breakdown.push(`VWAP PREMIUM SELL: Rally into +1σ VWAP (${upperB1.toFixed(4)}) with SuperTrend BEARISH.`);
                    trendScore += 5;
                } else {
                    breakdown.push(`MOMENTUM EXPANSION SELL: Below VWAP -1σ with SuperTrend BEARISH.`);
                }
            }
        } else {
            breakdown.push(`SUPERTREND ${currentStDir} (${currentStVal.toFixed(4)}) • VWAP omitted (volume telemetry unavailable on current feed).`);
        }

        if (ema200Val !== null) {
            const aligned200 = (currentStDir === 'BUY' && ema200Bias === 'BULLISH') || (currentStDir === 'SELL' && ema200Bias === 'BEARISH');
            if (aligned200) {
                breakdown.push(`200 EMA CONFLUENCE CONFIRMED: SuperTrend + 200 EMA (${ema200Val.toFixed(4)}) aligned ${ema200Bias} | ${foundation.structure.bos.label}.`);
                smcScore += 4;
            } else {
                breakdown.push(`200 EMA COUNTER-TREND WARNING: SuperTrend ${currentStDir} vs 200 EMA ${ema200Bias} (${ema200Val.toFixed(4)}).`);
            }
        }
        breakdown.push(`RSI(14)=${foundation.momentum.rsi14.toFixed(1)} [${foundation.momentum.rsiState}] • ATR(14)=${foundation.momentum.atrPct.toFixed(3)}% • ${foundation.structure.liquiditySweep.label}.`);

        const volumeProfile = hasVwap ? 20 : 0;
        const sessionTiming = 16;
        const rawCore = smcScore + trendScore + newsSentiment + sessionTiming;
        const totalScore = Math.max(45, Math.min(95, hasVwap ? Math.round((rawCore + volumeProfile) * 0.85) : Math.round((rawCore / 90) * 100)));

        const grade: StrategyTier = totalScore >= 85 ? 'A+' : totalScore >= 75 ? 'A' : totalScore >= 60 ? 'B+' : 'B';

        return {
            grade,
            totalScore,
            suggestedRiskPercent: grade === 'A+' ? 1.5 : 1.2,
            smcStructure: smcScore,
            volumeProfile,
            globalTrend: trendScore,
            newsSentiment,
            sessionTiming,
            breakdown,
            direction,
            vwapValue: currentVwap,
            superTrendValue: currentStVal,
            mtfConfirmed: true
        };
    }
}

export class MtfConvergenceEngine {
    public evaluate(
        m1Series: MarketSeries,
        m5Series?: MarketSeries,
        m15Series?: MarketSeries,
        h1Series?: MarketSeries
    ): Partial<WeightedScore> & { 
        direction?: 'BUY' | 'SELL';
        alignmentScore?: number;
        timeframeDetails?: { tf: string; bias: 'BUY' | 'SELL'; reason: string }[];
    } {
        const details: { tf: string; bias: 'BUY' | 'SELL'; reason: string }[] = [];
        const breakdown: string[] = [];
        let buyVotes = 0;
        let sellVotes = 0;

        const evalTf = (series: MarketSeries, name: string) => {
            const arr = QuantMath.extractArrays(series);
            const len = arr.closes.length;
            if (len < 10) return;
            const foundation = computeFullTechnicalFoundation(series.bars as unknown as FoundationCandle[]);
            const ema200Bias = foundation.ema200.trendBias;
            const st = QuantMath.calculateSuperTrend(arr.highs, arr.lows, arr.closes, 10, 3.0);
            const stDir = st.direction[len - 1] || (ema200Bias === 'BEARISH' ? 'SELL' : 'BUY');

            if (stDir === 'BUY' && ema200Bias === 'BULLISH') {
                buyVotes += 2;
                details.push({ tf: name, bias: 'BUY', reason: `Above 200 EMA & SuperTrend BULLISH | RSI ${foundation.momentum.rsi14.toFixed(0)} | ${foundation.structure.bos.label}` });
            } else if (stDir === 'BUY') {
                buyVotes += 1;
                details.push({ tf: name, bias: 'BUY', reason: `SuperTrend BULLISH vs ${ema200Bias} 200 EMA` });
            } else if (stDir === 'SELL' && ema200Bias === 'BEARISH') {
                sellVotes += 2;
                details.push({ tf: name, bias: 'SELL', reason: `Below 200 EMA & SuperTrend BEARISH | RSI ${foundation.momentum.rsi14.toFixed(0)} | ${foundation.structure.bos.label}` });
            } else {
                sellVotes += 1;
                details.push({ tf: name, bias: 'SELL', reason: `SuperTrend BEARISH vs ${ema200Bias} 200 EMA` });
            }
        };

        evalTf(m1Series, 'M1/M5 Entry');
        if (m5Series) evalTf(m5Series, 'M5 Structure');
        if (m15Series) evalTf(m15Series, 'M15 Confirmation');
        if (h1Series) evalTf(h1Series, 'H1 Macro');

        const totalVotes = buyVotes + sellVotes || 1;
        const isBullishDominant = buyVotes >= sellVotes;
        const dominantRatio = (isBullishDominant ? buyVotes : sellVotes) / totalVotes;
        const direction: 'BUY' | 'SELL' = isBullishDominant ? 'BUY' : 'SELL';

        if (dominantRatio >= 0.8) {
            breakdown.push(`FULL MTF 200 EMA CONVERGENCE (${Math.round(dominantRatio * 100)}%): All execution and macro timeframes aligned.`);
        } else {
            breakdown.push(`PARTIAL MTF 200 EMA ALIGNMENT (${Math.round(dominantRatio * 100)}%): Pullback aligning into HTF 200 EMA trend.`);
        }

        const totalScore = Math.round(65 + dominantRatio * 25);
        const grade: StrategyTier = totalScore >= 84 ? 'A+' : totalScore >= 76 ? 'A' : 'B+';

        return {
            grade,
            totalScore,
            suggestedRiskPercent: 1.25,
            breakdown,
            direction,
            alignmentScore: Math.round(dominantRatio * 100),
            timeframeDetails: details
        };
    }
}

export interface TieredSignal {
    signal: OrderSignal;
    tier: StrategyTier;
    totalScore: number;
    suggestedRiskPercent: number;
    entry: number;
    stopLoss: number;
    tp1: number;
    tp2: number;
    tp3: number;
    lotSize: number;
    positionSplit: string;
    scoreBreakdown: string[];
    missingFactors: string[];
    keyReason: string;
    upgradeConditions: string[];
}

export class QuantEnginePipeline {
    private smtEngine = new SMTEngine(48);
    private statArbEngine = new StatArbEngine(120, 2.0);
    private velocityEngine = new VelocityLagEngine(4, 15.0);
    private indexSmtEngine = new IndexSMTEngine(60);
    private indexStatArbEngine = new IndexStatArbEngine(400, 2.5, 4.0);
    private indexLeadLagEngine = new IndexLeadLagEngine(10, 3);
    private superTrendVwapEngine = new SuperTrendVwapEngine();
    private mtfEngine = new MtfConvergenceEngine();

    public processLiveExecution(
        strategyId: 'SMT' | 'STAT_ARB' | 'VELOCITY' | 'INDEX_SMT' | 'INDEX_STAT_ARB' | 'INDEX_LEAD_LAG' | 'SINGLE_ASSET_REGIME' | 'SINGLE_ASSET_MOMENTUM' | 'SUPPORT_RESISTANCE_POWER' | 'SMC_ORDER_BLOCK' | 'LIQUIDITY_SWEEP' | 'SUPERTREND_VWAP' | 'MTF_CONVERGENCE',
        dataA: MarketSeries,
        dataB: MarketSeries,
        dataC: MarketSeries,
        newsSentimentScore: number,
        accountBalance: number,
        depth?: { bids: [number, number][], asks: [number, number][] } | null
    ): TieredSignal | null {
        
        let score: Partial<WeightedScore> & { direction?: 'BUY' | 'SELL'; superTrendValue?: number; vwapValue?: number } = { grade: 'NO TRADE' };
        let signalDirection: OrderSignal = 'BUY';
        let entryPrice = 0;
        let stopLossPrice = 0;

        const arraysA = QuantMath.extractArrays(dataA);
        const arraysB = QuantMath.extractArrays(dataB);
        const tA = arraysA.closes.length - 1;
        const tB = arraysB.closes.length - 1;

        // Calculate ATR for dynamic risk sizing
        const atrA = QuantMath.calculateATR(arraysA.highs, arraysA.lows, arraysA.closes, 14)[tA];
        const atrB = QuantMath.calculateATR(arraysB.highs, arraysB.lows, arraysB.closes, 14)[tB];
        let atr = atrA || (arraysA.closes[tA] * 0.001); // fallback to 0.1% volatility if ATR fails

        const setStopLoss = (direction: 'BUY' | 'SELL', entry: number, atrValue: number, anchorBuffer?: number) => {
            const buffer = anchorBuffer && anchorBuffer > 0 ? Math.max(atrValue * 1.3, anchorBuffer) : (atrValue * 1.5);
            return direction === 'BUY' ? entry - buffer : entry + buffer;
        };

        switch (strategyId) {
            case 'SUPERTREND_VWAP':
                score = this.superTrendVwapEngine.evaluate(dataA, newsSentimentScore, depth);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                const stOffset = score.superTrendValue ? Math.abs(entryPrice - score.superTrendValue) : atrA * 1.5;
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA, stOffset);
                break;

            case 'MTF_CONVERGENCE':
                score = this.mtfEngine.evaluate(dataA, dataB, dataC);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA);
                break;

            case 'SMT':
                score = this.smtEngine.evaluate(dataA, dataB, dataC, newsSentimentScore);
                signalDirection = score.direction || 'BUY';
                const arraysC = QuantMath.extractArrays(dataC);
                entryPrice = arraysC.closes[arraysC.closes.length - 1];
                let atrC = QuantMath.calculateATR(arraysC.highs, arraysC.lows, arraysC.closes, 14)[arraysC.closes.length - 1] || (entryPrice * 0.001);
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrC); 
                break;

            case 'STAT_ARB':
                score = this.statArbEngine.evaluate(dataA, dataB, newsSentimentScore);
                const currentRatio = arraysA.closes[tA] / arraysB.closes[tB];
                const historicalRatios = [];
                for(let i = Math.max(0, tA - 120); i <= tA; i++) historicalRatios.push(arraysA.closes[i] / arraysB.closes[i]);
                const ratioMean = QuantMath.calculateMean(historicalRatios);
                
                signalDirection = score.direction || (currentRatio > ratioMean ? 'SELL' : 'BUY');
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atr);
                break;

            case 'VELOCITY':
                score = this.velocityEngine.evaluate(dataA, dataB, newsSentimentScore);
                const euVel = ((arraysA.closes[tA] - arraysA.closes[Math.max(0, tA - 4)]) / arraysA.closes[Math.max(0, tA - 4)]) * 10000;
                
                signalDirection = score.direction || (euVel < 0 ? 'SELL' : 'BUY');
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atr);
                break;

            case 'INDEX_SMT':
                score = this.indexSmtEngine.evaluate(dataA, dataB, newsSentimentScore);
                signalDirection = score.direction || 'SELL';
                entryPrice = arraysB.closes[tB];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrB || (entryPrice * 0.002));
                break;

            case 'INDEX_STAT_ARB':
                score = this.indexStatArbEngine.evaluate(dataA, dataB, newsSentimentScore);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atr);
                break;

            case 'INDEX_LEAD_LAG':
                score = this.indexLeadLagEngine.evaluate(dataA, dataB, newsSentimentScore);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysB.closes[tB];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrB || (entryPrice * 0.002));
                break;
                
            case 'SINGLE_ASSET_REGIME':
                const regimeEngine = new SingleAssetRegimeEngine();
                score = regimeEngine.evaluate(dataA, newsSentimentScore, depth);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA);
                break;
                
            case 'SINGLE_ASSET_MOMENTUM':
                const momentumEngine = new SingleAssetMomentumEngine();
                score = momentumEngine.evaluate(dataA, newsSentimentScore, depth);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA);
                break;

            case 'SUPPORT_RESISTANCE_POWER':
                const srEngine = new SupportResistancePowerEngine();
                score = srEngine.evaluate(dataA, newsSentimentScore, depth);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA);
                break;

            case 'SMC_ORDER_BLOCK':
                const obEngine = new SmcOrderBlockEngine();
                score = obEngine.evaluate(dataA, newsSentimentScore, depth);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA);
                break;

            case 'LIQUIDITY_SWEEP':
                const sweepEngine = new LiquiditySweepEngine();
                score = sweepEngine.evaluate(dataA, newsSentimentScore, depth);
                signalDirection = score.direction || 'BUY';
                entryPrice = arraysA.closes[tA];
                stopLossPrice = setStopLoss(signalDirection, entryPrice, atrA);
                break;
        }

        if (score.grade === 'NO TRADE') return null;

        return this.buildTieredSignal(signalDirection, entryPrice, stopLossPrice, score as WeightedScore, accountBalance);
    }

    private buildTieredSignal(
        signal: OrderSignal,
        entry: number,
        stopLoss: number,
        weightedScore: WeightedScore,
        accountBalance: number
    ): TieredSignal {
        const risk = Math.abs(entry - stopLoss);

        // Calibrated high R:R targets for money-printing execution:
        // TP1 at 1:1.50 RR (secures early profit & moves SL to break-even)
        // TP2 at 1:2.50 RR (core institutional profit target)
        // TP3 at 1:3.50+ RR (high-conviction runner)
        const tp1 = signal === 'BUY' ? parseFloat((entry + risk * 1.50).toFixed(5)) : parseFloat((entry - risk * 1.50).toFixed(5));
        const tp2 = signal === 'BUY' ? parseFloat((entry + risk * 2.50).toFixed(5)) : parseFloat((entry - risk * 2.50).toFixed(5));
        const tp3 = signal === 'BUY' ? parseFloat((entry + risk * 3.50).toFixed(5)) : parseFloat((entry - risk * 3.50).toFixed(5));

        const riskAmount = accountBalance * ((weightedScore.suggestedRiskPercent || 1) / 100);
        const pipRisk = Math.max(1, Math.abs(entry - stopLoss) * 10000);
        
        const lotSize = parseFloat((riskAmount / (pipRisk * 10)).toFixed(2)) || 0.01;

        const positionSplit =
            (weightedScore as any).grade === 'A+' ? '3 positions: 40% TP1, 40% TP2, 20% TP3' :
            (weightedScore as any).grade === 'A'  ? '2 positions: 50% TP1, 50% TP2' :
            (weightedScore as any).grade === 'B+' ? '2 positions: 60% TP1, 40% TP2' :
            '1 position: 100% TP1 only';

        const missingFactors: string[] = [];
        if ((weightedScore.smcStructure || 0) < 25) missingFactors.push('Stronger SMC structure needed');
        if ((weightedScore.volumeProfile || 0) < 15) missingFactors.push('Volume confluence not confirmed');
        if ((weightedScore.globalTrend || 0) < 15)   missingFactors.push('Correlation alignment weak');
        if ((weightedScore.newsSentiment || 0) < 15) missingFactors.push('News risk present');
        if ((weightedScore.sessionTiming || 0) < 8)  missingFactors.push('Off-peak session');

        const upgradeConditions: string[] = [];
        if ((weightedScore as any).grade === 'B' || (weightedScore as any).grade === 'B+') {
            if ((weightedScore.volumeProfile || 0) < 15) upgradeConditions.push('Wait for price to reach POC/HVN or VWAP Band');
            if ((weightedScore.sessionTiming || 0) < 8)  upgradeConditions.push('Wait for London or NY open');
            if ((weightedScore.newsSentiment || 0) < 15) upgradeConditions.push('Wait for news event to pass');
        }

        return {
            signal,
            tier: (weightedScore as any).grade || 'NO TRADE',
            totalScore: weightedScore.totalScore || 0,
            suggestedRiskPercent: (weightedScore as any).suggestedRiskPercent || 0,
            entry,
            stopLoss,
            tp1,
            tp2,
            tp3,
            lotSize,
            positionSplit,
            scoreBreakdown: weightedScore.breakdown || [],
            missingFactors,
            keyReason: (weightedScore.breakdown || [])[0] || 'Structure based entry',
            upgradeConditions
        };
    }
}
