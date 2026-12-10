
import type { MarketConfig } from '../types';

export const DEFAULT_MARKET_CONFIG: MarketConfig = {
    minStopLoss: 12, // pips/points (healthy breathing floor)
    maxStopLoss: 45,
    tp1Distance: 14, // 1:1.2 quick scalp target
    tp2Distance: 22,
    tp3Distance: 32,
    minTimeframe: 'M5',
    spikeThreshold: 0.005 
};

export const MARKET_CONFIGS: Record<string, MarketConfig> = {
    // --- FOREX MAJORS & MINORS (10-15 pips SL floor, healthy breathing room) ---
    'EURUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'GBPUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0014 },
    'USDJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.12, tp1Distance: 0.15 },
    'GBPJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.15, tp1Distance: 0.18 },
    'AUDUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'USDCAD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'USDCHF': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'NZDUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'AUDNZD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0014 },
    'AUDCAD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0014 },
    'AUDCHF': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0014 },
    'AUDJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.12, tp1Distance: 0.15 },
    'CADCHF': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0014 },
    'CADJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.12, tp1Distance: 0.15 },
    'CHFJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.14, tp1Distance: 0.17 },
    'EURAUD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0014, tp1Distance: 0.0017 },
    'EURCAD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0015 },
    'EURCHF': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'EURGBP': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0010, tp1Distance: 0.0012 },
    'EURJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.12, tp1Distance: 0.15 },
    'EURNZD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0014, tp1Distance: 0.0017 },
    'GBPAUD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0015, tp1Distance: 0.0018 },
    'GBPCAD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0014, tp1Distance: 0.0017 },
    'GBPCHF': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0015 },
    'GBPNZD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0016, tp1Distance: 0.0020 },
    'NZDCAD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0015 },
    'NZDCHF': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.0012, tp1Distance: 0.0015 },
    'NZDJPY': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.12, tp1Distance: 0.15 },
    
    // --- COMMODITIES & CRYPTO (Open & Healthy Cushion) ---
    'XAUUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.2 }, // Gold $3.50+ cushion
    'XAGUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.25, tp1Distance: 0.35 },
    'SILVER': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.25, tp1Distance: 0.35 },
    'XBRUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.45, tp1Distance: 0.60 },
    'BRENT':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.45, tp1Distance: 0.60 },
    'XTIUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.45, tp1Distance: 0.60 },
    'WTI':    { ...DEFAULT_MARKET_CONFIG, minStopLoss: 0.45, tp1Distance: 0.60 },
    'BTCUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 250, tp1Distance: 300 },
    'ETHUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 15, tp1Distance: 20 },
    'LTCUSD': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 1.8, tp1Distance: 2.4 },
    
    // --- US INDICES ---
    'US30': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 38, tp1Distance: 45 },
    'NAS100': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 22, tp1Distance: 28 },
    'US500': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 5.5, tp1Distance: 7.0 },
    'UK100': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 14, tp1Distance: 18 },
    'GER40': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 16, tp1Distance: 20 },
    'FRA40': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 14, tp1Distance: 18 },
    'JPN225': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 45, tp1Distance: 60 },
    'AUS200': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 18, tp1Distance: 24 },

    // --- DERIV SYNTHETICS ---
    
    // CRASH (Sell Spikes) - Healthy SL buffer
    'CRASH50':   { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0, spikeThreshold: 0.01 },
    'CRASH150N': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0, spikeThreshold: 0.01 },
    'CRASH300N': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0, spikeThreshold: 0.01 },
    'CRASH500':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0 },
    'CRASH600':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.5 },
    'CRASH900':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.5 },
    'CRASH1000': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.5 },
    
    // BOOM (Buy Spikes) - Healthy SL buffer
    'BOOM50':    { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0, spikeThreshold: 0.01 },
    'BOOM150N':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0, spikeThreshold: 0.01 },
    'BOOM300N':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0, spikeThreshold: 0.01 },
    'BOOM500':   { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5.0 },
    'BOOM600':   { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.5 },
    'BOOM900':   { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.5 },
    'BOOM1000':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 3.5, tp1Distance: 4.5 },
    
    '1HZ100V': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 25, tp1Distance: 32 },
    '1HZ75V':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 45, tp1Distance: 60 }, 
    '1HZ50V':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 12, tp1Distance: 16 },
    '1HZ25V':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 8, tp1Distance: 10 },
    '1HZ10V':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 5 },
    'R_100':   { ...DEFAULT_MARKET_CONFIG, minStopLoss: 45, tp1Distance: 60 },
    'R_75':    { ...DEFAULT_MARKET_CONFIG, minStopLoss: 400, tp1Distance: 500 }, 
    'R_50':    { ...DEFAULT_MARKET_CONFIG, minStopLoss: 12, tp1Distance: 16 },
    'R_25':    { ...DEFAULT_MARKET_CONFIG, minStopLoss: 8, tp1Distance: 10 },
    'R_10':    { ...DEFAULT_MARKET_CONFIG, minStopLoss: 4, tp1Distance: 6 },
    'STP':     { ...DEFAULT_MARKET_CONFIG, minStopLoss: 1.5, tp1Distance: 2.0 },
    'JDM10':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 25, tp1Distance: 32 },
    'JDM25':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 25, tp1Distance: 32 },
    'JDM50':  { ...DEFAULT_MARKET_CONFIG, minStopLoss: 25, tp1Distance: 32 },
    'JDM100': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 60, tp1Distance: 150 },
    
    // RANGE BREAK
    'RB_100': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 10, tp1Distance: 30 },
    'RB_200': { ...DEFAULT_MARKET_CONFIG, minStopLoss: 20, tp1Distance: 60 }
};
