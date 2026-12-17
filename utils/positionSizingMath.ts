import type { ChartInstrumentSpec, PositionRiskConfig } from '../types/charting';

export interface PositionMetricsResult {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  riskDistance: number;
  rewardDistance: number;
  riskPips: number;
  rewardPips: number;
  riskRewardRatio: number;
  accountBalance: number;
  accountCurrency: string;
  riskAmount: number;
  riskPercentEffective: number;
  lots: number;
  units: number;
  potentialProfit: number;
  potentialLoss: number;
  profitPercent: number;
  lossPercent: number;
  quoteToAccountRate: number;
  conversionApproximate: boolean;
}

/**
 * Estimates quote-to-account currency conversion rate from available prices or direct base/quote parity.
 */
export function resolveQuoteToAccountRate(params: {
  baseAsset: string;
  quoteAsset: string;
  accountCurrency: string;
  entryPrice: number;
  knownQuotes?: Record<string, number>;
}): { rate: number; approximate: boolean } {
  const base = (params.baseAsset || '').toUpperCase();
  const quote = (params.quoteAsset || 'USD').toUpperCase();
  const acct = (params.accountCurrency || 'USD').toUpperCase();
  const entry = Math.max(1e-8, params.entryPrice);

  if (quote === acct || !quote) {
    return { rate: 1, approximate: false };
  }
  if (base === acct) {
    return { rate: 1 / entry, approximate: false };
  }

  const map = params.knownQuotes || {};
  const directPair = `${quote}${acct}`;
  const inversePair = `${acct}${quote}`;
  if (map[directPair] && map[directPair] > 0) {
    return { rate: map[directPair], approximate: false };
  }
  if (map[inversePair] && map[inversePair] > 0) {
    return { rate: 1 / map[inversePair], approximate: false };
  }

  // Approximate fallback rates only when broker cross quote isn't subscribed yet
  const approxPerUsd: Record<string, number> = {
    USD: 1,
    EUR: 1.08,
    GBP: 1.27,
    AUD: 0.65,
    NZD: 0.60,
    CAD: 0.72,
    CHF: 1.12,
    JPY: 1 / 152,
  };

  if (approxPerUsd[quote] && approxPerUsd[acct]) {
    return { rate: approxPerUsd[quote] / approxPerUsd[acct], approximate: true };
  }
  return { rate: 1, approximate: true };
}

export function computePositionMetrics(params: {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  config?: Partial<PositionRiskConfig>;
  instrument?: ChartInstrumentSpec | null;
  knownQuotes?: Record<string, number>;
}): PositionMetricsResult {
  const { side, entryPrice, stopLossPrice, takeProfitPrice, config, instrument, knownQuotes } = params;

  const digits = config?.digits ?? instrument?.digits ?? 5;
  const pipPosition = config?.pipPosition ?? instrument?.pipPosition ?? Math.max(0, digits - 1);
  const lotSize = config?.lotSize ?? instrument?.lotSize ?? 100000;
  const accountBalance = Math.max(1, config?.accountBalance ?? 10000);
  const accountCurrency = (config?.accountCurrency || 'USD').toUpperCase();
  const riskMode = config?.riskMode || 'percent';
  const riskPercent = Math.max(0.01, config?.riskPercent ?? 1);
  const riskFixedAmount = Math.max(1, config?.riskFixedAmount ?? (accountBalance * riskPercent) / 100);

  const riskAmountTarget = riskMode === 'fixed' ? riskFixedAmount : (accountBalance * riskPercent) / 100;

  let quoteToAccountRate = config?.quoteToAccountRate;
  let conversionApproximate = false;
  if (!quoteToAccountRate || !Number.isFinite(quoteToAccountRate) || quoteToAccountRate <= 0) {
    const resolved = resolveQuoteToAccountRate({
      baseAsset: instrument?.baseAsset || '',
      quoteAsset: instrument?.quoteAsset || 'USD',
      accountCurrency,
      entryPrice,
      knownQuotes,
    });
    quoteToAccountRate = resolved.rate;
    conversionApproximate = resolved.approximate;
  }

  const pipSize = Math.pow(10, -pipPosition);
  const riskDistance = Math.abs(entryPrice - stopLossPrice);
  const rewardDistance = Math.abs(takeProfitPrice - entryPrice);
  const riskPips = pipSize > 0 ? riskDistance / pipSize : 0;
  const rewardPips = pipSize > 0 ? rewardDistance / pipSize : 0;
  const riskRewardRatio = riskDistance > 1e-12 ? rewardDistance / riskDistance : 0;

  const lossPerLot = riskDistance * lotSize * quoteToAccountRate;
  const rawLots = lossPerLot > 1e-12 ? riskAmountTarget / lossPerLot : 0;

  // Respect broker volume step if known (cTrader volume units in cents: 1000 = 0.01 lot)
  const stepLots = instrument?.stepVolume ? Math.max(0.001, instrument.stepVolume / 100000) : 0.01;
  const minLots = instrument?.minVolume ? Math.max(0.001, instrument.minVolume / 100000) : 0.01;
  const steppedLots = rawLots > 0 ? Math.max(minLots, Math.round(rawLots / stepLots) * stepLots) : 0;
  const lots = Number(steppedLots.toFixed(4));
  const units = Math.round(lots * lotSize);

  const potentialLoss = -(lots * riskDistance * lotSize * quoteToAccountRate);
  const potentialProfit = lots * rewardDistance * lotSize * quoteToAccountRate;
  const actualRiskAbs = Math.abs(potentialLoss);

  return {
    side,
    entryPrice,
    stopLossPrice,
    takeProfitPrice,
    riskDistance,
    rewardDistance,
    riskPips,
    rewardPips,
    riskRewardRatio,
    accountBalance,
    accountCurrency,
    riskAmount: actualRiskAbs,
    riskPercentEffective: (actualRiskAbs / accountBalance) * 100,
    lots,
    units,
    potentialProfit,
    potentialLoss,
    profitPercent: (potentialProfit / accountBalance) * 100,
    lossPercent: (potentialLoss / accountBalance) * 100,
    quoteToAccountRate,
    conversionApproximate,
  };
}
