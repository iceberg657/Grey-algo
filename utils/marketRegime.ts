import { computeFullTechnicalFoundation } from './analyticsFoundation';

export type MarketRegimeType = 
    | 'RETAIL_TRAP_MONDAY' 
    | 'TREND_CONTINUATION' 
    | 'FRIDAY_REVERSAL_RISK' 
    | 'LOW_VOLATILITY_CHOP' 
    | 'YEAR_END_UNSTABLE'
    | 'HIGH_LIQUIDITY_EXPANSION'
    | 'MEAN_REVERSION_RANGE';

export interface MarketRegime {
    type: MarketRegimeType;
    description: string;
    suggestedAssets: string[];
    riskMultiplier: number;
    protocol: string;
    ema200Trend?: 'BULLISH' | 'BEARISH' | 'RANGING';
    rsi14?: number;
    atr14?: number;
    volumeAvailable?: boolean;
}

export function detectMarketRegime(candles: any[], assetSymbol: string): MarketRegime {
    const now = new Date();
    const day = now.getDay(); // 0 = Sun, 1 = Mon, ..., 5 = Fri, 6 = Sat
    const month = now.getMonth(); // 0-11
    const isYearEnd = month === 11 || (month === 0 && now.getDate() < 7);

    const foundation = computeFullTechnicalFoundation(candles || []);
    const rsi = foundation.momentum.rsi14;
    const atr14 = foundation.momentum.atr14;
    const ema200Trend = foundation.ema200.trendBias;
    const volumeAvailable = foundation.volume.available;

    // Check for "Year End" instability (December)
    if (isYearEnd) {
        return {
            type: 'YEAR_END_UNSTABLE',
            description: 'Year-end market instability detected. Institutional liquidity is low, leading to erratic moves and "ghost" volatility.',
            suggestedAssets: ['V75', 'V100', 'EURUSD', 'BTCUSD'],
            riskMultiplier: 0.5,
            protocol: 'Reduce position size by 50%. Prioritize 1:1.5 RR and exit at first sign of reversal.',
            ema200Trend,
            rsi14: rsi,
            atr14,
            volumeAvailable
        };
    }

    // Monday Retail Trap Logic
    if (day === 1) {
        return {
            type: 'RETAIL_TRAP_MONDAY',
            description: 'Monday Opening Range. Market is seeking weekly direction. Often traps early breakout traders.',
            suggestedAssets: ['GBPUSD', 'EURUSD', 'V75', 'V25'],
            riskMultiplier: 0.75,
            protocol: 'Wait for New York session open to confirm direction. Avoid early London breakouts on Indices.',
            ema200Trend,
            rsi14: rsi,
            atr14,
            volumeAvailable
        };
    }

    // Friday Reversal / Profit Taking Logic
    if (day === 5) {
        return {
            type: 'FRIDAY_REVERSAL_RISK',
            description: 'Friday Profit-Taking Regime. High risk of trend exhaustion and sudden institutional reversals.',
            suggestedAssets: ['XAUUSD', 'EURUSD', 'V100', 'R_100'],
            riskMultiplier: 0.7,
            protocol: 'Target internal liquidity only. Close all positions before NY close. Do not hold over the weekend.',
            ema200Trend,
            rsi14: rsi,
            atr14,
            volumeAvailable
        };
    }

    // Mid-week Trend logic anchored on 200 EMA + RSI(14) + ATR volatility
    const isTrending = (ema200Trend !== 'RANGING' && Math.abs(rsi - 50) > 8) || Math.abs(rsi - 50) > 15;
    if (isTrending && foundation.momentum.volatilityRegime !== 'LOW_VOLATILITY') {
        return {
            type: 'TREND_CONTINUATION',
            description: `${ema200Trend} 200 EMA trend momentum detected (RSI ${rsi.toFixed(1)}, ${foundation.momentum.volatilityRegime}).`,
            suggestedAssets: ['US30', 'US100', 'GBPUSD', 'V75'],
            riskMultiplier: 1.0,
            protocol: 'Trade strictly in the direction of the 200 EMA using OTE (0.62-0.79) pullbacks and confirmed BOS/CHoCH.',
            ema200Trend,
            rsi14: rsi,
            atr14,
            volumeAvailable
        };
    }

    // Low-volatility choppy regime
    if (foundation.momentum.volatilityRegime === 'LOW_VOLATILITY') {
        return {
            type: 'LOW_VOLATILITY_CHOP',
            description: 'Compressed ATR volatility environment around 200 EMA equilibrium.',
            suggestedAssets: ['EURUSD', 'USDJPY', 'V50', 'V10'],
            riskMultiplier: 0.7,
            protocol: 'Wait for a liquidity sweep and BOS expansion before committing full risk.',
            ema200Trend,
            rsi14: rsi,
            atr14,
            volumeAvailable
        };
    }

    // Default: Mean Reversion / Range
    return {
        type: 'MEAN_REVERSION_RANGE',
        description: 'Range-bound market environment. Price is oscillating around 200 EMA equilibrium.',
        suggestedAssets: ['EURUSD', 'USDJPY', 'V50', 'V10'],
        riskMultiplier: 0.8,
        protocol: 'Wait for liquidity sweeps at swing extremes and CHoCH confirmation before entering.',
        ema200Trend,
        rsi14: rsi,
        atr14,
        volumeAvailable
    };
}
