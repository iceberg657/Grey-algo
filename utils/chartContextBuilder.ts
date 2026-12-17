import { summarizeActiveIndicatorsForContext } from './technicalIndicators';
import type {
  ChartCandle,
  ChartDataSourceType,
  ChartDrawing,
  ChartInstrumentSpec,
  ChartTimeframeId,
  GreyAlphaIndicatorTelemetry,
  TechnicalIndicatorConfig,
  VisibleRangeSnapshot,
} from '../types/charting';
import { computePositionMetrics } from './positionSizingMath';

export interface ChartContextInput {
  symbol: string;
  timeframe: ChartTimeframeId;
  dataSource: ChartDataSourceType;
  candles: ChartCandle[];
  livePrice: number | null;
  precision: number;
  instrument: ChartInstrumentSpec | null;
  indicators: TechnicalIndicatorConfig[];
  customTelemetry: GreyAlphaIndicatorTelemetry[];
  drawings: ChartDrawing[];
  visibleRange: VisibleRangeSnapshot | null;
  replayActive?: boolean;
  replayCursorTimeSec?: number | null;
}

export interface BuiltChartContext {
  fingerprint: string;
  text: string;
}

/**
 * Serializes active chart state into strictly separated sections so Gemini 4 Live
 * and Text Chat always distinguish raw OHLC market data, technical indicators,
 * GreyAlpha analytics, and user-created drawings without hallucinating unseen data.
 * During Bar Replay, strictly confines context to revealed candles up to replay cursor.
 */
export function buildStructuredChartContext(input: ChartContextInput): BuiltChartContext {
  const {
    symbol,
    timeframe,
    dataSource,
    candles,
    livePrice,
    precision,
    instrument,
    indicators,
    customTelemetry,
    drawings,
    visibleRange,
    replayActive = false,
    replayCursorTimeSec = null,
  } = input;

  const fmt = (v: number) => v.toFixed(precision);
  const recentCandles = candles.slice(-36);
  const lastBar = candles[candles.length - 1];
  const prevBar = candles.length >= 2 ? candles[candles.length - 2] : null;
  const spot = replayActive ? lastBar?.close ?? null : livePrice ?? lastBar?.close ?? null;

  const indicatorSnapshots = summarizeActiveIndicatorsForContext(candles, indicators, precision);

  const visibleCandlesSummary = visibleRange
    ? `${visibleRange.barsInView} bars visible | Range: ${fmt(visibleRange.visibleLow)} - ${fmt(visibleRange.visibleHigh)} | Window: ${new Date(visibleRange.fromTime * 1000).toISOString()} to ${new Date(visibleRange.toTime * 1000).toISOString()}`
    : 'Not reported';

  const replayBanner = replayActive
    ? `*** HISTORICAL BAR REPLAY MODE ACTIVE ***\nReplay Cursor Time: ${
        replayCursorTimeSec ? new Date(replayCursorTimeSec * 1000).toISOString() : 'Active Cursor'
      }\nCRITICAL ANTI-LOOKAHEAD CONSTRAINT: Future candles beyond this replay cursor are hidden and DO NOT EXIST in this analysis session. Analyze strictly up to the latest revealed candle.\n\n`
    : '';

  const marketSection = [
    `${replayBanner}=== SECTION 1: ACTUAL MARKET DATA (SOURCE: ${dataSource.toUpperCase()}${replayActive ? ' | REPLAY SLICED' : ''}) ===`,
    `Instrument: ${symbol}${instrument?.description ? ` (${instrument.description})` : ''}`,
    `Timeframe: ${timeframe}`,
    `Revealed Bars: ${candles.length}`,
    `${replayActive ? 'Replay Cursor Close Price' : 'Current Spot Price'}: ${spot !== null ? fmt(spot) : 'UNAVAILABLE'}`,
    lastBar && prevBar
      ? `Latest Completed Delta: ${lastBar.close - prevBar.close >= 0 ? '+' : ''}${(lastBar.close - prevBar.close).toFixed(precision)} (${(((lastBar.close - prevBar.close) / (prevBar.close || 1)) * 100).toFixed(2)}%)`
      : 'Latest Completed Delta: N/A',
    `Visible Viewport Range: ${visibleCandlesSummary}`,
    `Recent OHLC Candles (last ${recentCandles.length} bars, UTC ISO | O / H / L / C${recentCandles.some((c) => c.volume !== undefined) ? ' / V' : ''}):`,
    ...recentCandles.map((c) => {
      const iso = new Date(c.time * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const volStr = c.volume !== undefined ? ` V:${c.volume}` : '';
      return `  ${iso} | O:${fmt(c.open)} H:${fmt(c.high)} L:${fmt(c.low)} C:${fmt(c.close)}${volStr}`;
    }),
  ].join('\n');

  const indicatorsSection = [
    `=== SECTION 2: CALCULATED TECHNICAL INDICATORS ===`,
    indicatorSnapshots.length === 0
      ? 'No technical indicators currently enabled.'
      : indicatorSnapshots.map((s) => `- ${s.name}: ${s.latestValueText}`).join('\n'),
  ].join('\n');

  const greyAlphaSection = [
    `=== SECTION 3: GREYALPHA ANALYTICAL OUTPUTS ===`,
    customTelemetry.length === 0
      ? 'No GreyAlpha custom indicators currently enabled on chart.'
      : customTelemetry
          .map((t) => `- ${t.name} [${t.available ? t.statusLabel : 'UNAVAILABLE: ' + t.statusLabel}]: ${t.details.join(' ; ')}`)
          .join('\n'),
  ].join('\n');

  const drawingsSection = [
    `=== SECTION 4: USER-CREATED DRAWINGS & POSITION PLANS ===`,
    drawings.length === 0
      ? 'No user drawings on this instrument.'
      : drawings
          .filter((d) => d.visible !== false)
          .slice(-25)
          .map((d) => {
            if ((d.tool === 'long_position' || d.tool === 'short_position') && d.points.length >= 3) {
              const metrics = computePositionMetrics({
                side: d.tool === 'long_position' ? 'LONG' : 'SHORT',
                entryPrice: d.points[0].price,
                stopLossPrice: d.points[1].price,
                takeProfitPrice: d.points[2].price,
                config: d.positionConfig,
                instrument,
              });
              return `- ${d.tool.toUpperCase()}: Entry ${fmt(metrics.entryPrice)} | SL ${fmt(metrics.stopLossPrice)} (-${metrics.riskPips.toFixed(1)}p / ${metrics.potentialLoss.toFixed(2)} ${metrics.accountCurrency}) | TP ${fmt(metrics.takeProfitPrice)} (+${metrics.rewardPips.toFixed(1)}p / +${metrics.potentialProfit.toFixed(2)} ${metrics.accountCurrency}) | Size ${metrics.lots.toFixed(2)} lots | R:R ${metrics.riskRewardRatio.toFixed(2)}`;
            }
            const pts = d.points
              .map((p) => `${fmt(p.price)} @ ${new Date(p.time * 1000).toISOString().slice(0, 16)}`)
              .join(' -> ');
            const extra = d.text ? ` | Note: "${d.text}"` : '';
            return `- ${d.tool.toUpperCase()}: [${pts}]${extra}`;
          })
          .join('\n'),
  ].join('\n');

  const fullText = `${marketSection}\n\n${indicatorsSection}\n\n${greyAlphaSection}\n\n${drawingsSection}`;

  const lastBucketTime = lastBar?.time ?? 0;
  const roundedSpot = spot !== null ? Number(spot.toPrecision(5)) : 0;
  const fingerprint = [
    symbol,
    timeframe,
    replayActive ? `REPLAY:${lastBucketTime}` : 'LIVE',
    lastBucketTime,
    roundedSpot,
    visibleRange ? `${visibleRange.fromTime}-${visibleRange.toTime}` : 'no-range',
    indicatorSnapshots.map((i) => `${i.id}:${i.latestValueText}`).join(','),
    customTelemetry.map((c) => `${c.id}:${c.statusLabel}`).join(','),
    drawings.map((d) => `${d.id}:${d.updatedAt}`).join(','),
  ].join('|');

  return { fingerprint, text: fullText };
}
