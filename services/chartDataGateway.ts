import { fetchBiQuoteOhlc, fetchBiQuoteQuote } from './biquoteService';
import { biquoteSignalR } from './biquoteSignalRManager';
import { isCryptoChartSymbol, isSyntheticChartSymbolBlocked } from './chartInstrumentCatalog';
import {
  CHART_TIMEFRAMES,
  type ChartCandle,
  type ChartDataSourceType,
  type ChartFeedStatus,
  type ChartMarketProvider,
  type ChartTimeframeId,
} from '../types/charting';

export interface ChartHistoryResponse {
  candles: ChartCandle[];
  source: ChartDataSourceType;
  volumeAvailable: boolean;
  hasMore: boolean;
  earliestEpoch: number | null;
  digits?: number;
  pipPosition?: number;
  lotSize?: number;
  needsAuth?: boolean;
  error?: string;
}

export interface ChartFeedUpdate {
  candle: ChartCandle;
  isNewBar: boolean;
  lastPrice: number;
  bid?: number;
  ask?: number;
  spread?: number;
  source: ChartDataSourceType;
  feedStatus: ChartFeedStatus;
}

export function alignEpochToTimeframeBucket(epochSec: number, granularitySec: number): number {
  if (granularitySec === 604800) {
    const d = new Date(epochSec * 1000);
    const day = d.getUTCDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday);
    return Math.floor(monday / 1000);
  }
  if (granularitySec === 86400) {
    const d = new Date(epochSec * 1000);
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000);
  }
  return Math.floor(epochSec / granularitySec) * granularitySec;
}

export function getTimeframeSpec(timeframeId: ChartTimeframeId) {
  return CHART_TIMEFRAMES.find((t) => t.id === timeframeId) || CHART_TIMEFRAMES[3]; // 15m default
}

function normalizeCandleArray(raw: any[]): ChartCandle[] {
  const dedup = new Map<number, ChartCandle>();
  for (const item of raw) {
    const time = Number(item.epoch ?? item.time);
    const open = Number(item.open);
    const high = Number(item.high);
    const low = Number(item.low);
    const close = Number(item.close);
    if (
      !Number.isFinite(time) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      time <= 0
    ) {
      continue;
    }
    const rawVol = Number(item.volume ?? item.tick_volume ?? item.tickVolume ?? 0);
    dedup.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(rawVol) && rawVol > 0 ? rawVol : undefined,
    });
  }
  return Array.from(dedup.values()).sort((a, b) => a.time - b.time);
}

/**
 * Fetches historical OHLC candles strictly from the selected charting provider ('oanda' default, or 'biquote').
 * Rejects Deriv synthetic indices cleanly.
 */
export async function fetchChartHistoricalCandles(options: {
  provider: ChartMarketProvider;
  symbol: string;
  timeframe: ChartTimeframeId;
  count?: number;
  fromTimestampMs?: number;
  toTimestampMs?: number;
  months?: number;
}): Promise<ChartHistoryResponse> {
  const { provider, symbol, timeframe, count, fromTimestampMs, toTimestampMs, months } = options;
  if (isSyntheticChartSymbolBlocked(symbol)) {
    return {
      candles: [],
      source: 'unavailable',
      volumeAvailable: false,
      hasMore: false,
      earliestEpoch: null,
      error: `${symbol} is a Deriv synthetic index and has been removed from GreyAlpha Charting.`,
    };
  }

  const tf = getTimeframeSpec(timeframe);

  if (provider === 'oanda' && isCryptoChartSymbol(symbol)) {
    const url = new URL('/api/binance/candles', window.location.origin);
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('period', tf.ctraderPeriod);
    if (count !== undefined) url.searchParams.set('count', String(count));
    if (fromTimestampMs !== undefined) url.searchParams.set('fromTimestamp', String(Math.floor(fromTimestampMs)));
    if (toTimestampMs !== undefined) url.searchParams.set('toTimestamp', String(Math.floor(toTimestampMs)));
    if (months !== undefined) url.searchParams.set('months', String(months));

    try {
      const response = await fetch(url.toString(), { signal: AbortSignal.timeout(25000) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          candles: [],
          source: 'unavailable',
          volumeAvailable: false,
          hasMore: false,
          earliestEpoch: null,
          error: payload?.error || `Binance crypto candles returned HTTP ${response.status}`,
        };
      }

      const candles = normalizeCandleArray(Array.isArray(payload?.candles) ? payload.candles : []);
      return {
        candles,
        source: 'binance',
        volumeAvailable: Boolean(payload?.volumeAvailable ?? candles.some((c) => (c.volume || 0) > 0)),
        hasMore: Boolean(payload?.hasMore),
        earliestEpoch: candles.length > 0 ? candles[0].time : null,
        digits: Number.isFinite(Number(payload?.digits)) ? Number(payload.digits) : undefined,
        pipPosition: Number.isFinite(Number(payload?.pipPosition)) ? Number(payload.pipPosition) : undefined,
        lotSize: Number.isFinite(Number(payload?.lotSize)) ? Number(payload.lotSize) : undefined,
      };
    } catch (err: any) {
      return {
        candles: [],
        source: 'unavailable',
        volumeAvailable: false,
        hasMore: false,
        earliestEpoch: null,
        error: err?.message || 'Unable to connect to Binance public crypto market data.',
      };
    }
  }

  if (provider === 'biquote') {
    if (!tf.biquoteInterval) {
      return {
        candles: [],
        source: 'unavailable',
        volumeAvailable: false,
        hasMore: false,
        earliestEpoch: null,
        error: `Timeframe ${tf.label} is not supported by BiQuote OHLC. Switch to OANDA or select 1m/5m/15m/30m/1H/4H/1D.`,
      };
    }
    try {
      const res = await fetchBiQuoteOhlc(symbol, tf.biquoteInterval, {
        limit: Math.min(1000, count ?? 400),
        from: fromTimestampMs,
        to: toTimestampMs,
        timeoutMs: 12000,
      });
      if (!res.ok || !res.series) {
        return {
          candles: [],
          source: 'unavailable',
          volumeAvailable: false,
          hasMore: false,
          earliestEpoch: null,
          error: res.error || 'BiQuote historical OHLC unavailable for this instrument.',
        };
      }
      const candles = normalizeCandleArray(res.series.candles);
      return {
        candles,
        source: 'biquote',
        volumeAvailable: candles.some((c) => c.volume !== undefined && c.volume > 0),
        hasMore: false,
        earliestEpoch: candles.length > 0 ? candles[0].time : null,
      };
    } catch (err: any) {
      return {
        candles: [],
        source: 'unavailable',
        volumeAvailable: false,
        hasMore: false,
        earliestEpoch: null,
        error: err?.message || 'Failed to fetch BiQuote OHLC history.',
      };
    }
  }

    const url = new URL('/api/oanda/candles', window.location.origin);
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('period', tf.ctraderPeriod);
    if (count !== undefined) url.searchParams.set('count', String(count));
    if (fromTimestampMs !== undefined) url.searchParams.set('fromTimestamp', String(Math.floor(fromTimestampMs)));
    if (toTimestampMs !== undefined) url.searchParams.set('toTimestamp', String(Math.floor(toTimestampMs)));
    if (months !== undefined) url.searchParams.set('months', String(months));

    try {
      const response = await fetch(url.toString(), { signal: AbortSignal.timeout(45000) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          candles: [],
          source: 'unavailable',
          volumeAvailable: false,
          hasMore: false,
          earliestEpoch: null,
          needsAuth: response.status === 401 || response.status === 503 || Boolean(payload?.needsAuth),
          error: payload?.error || `OANDA candles returned HTTP ${response.status}`,
        };
      }

      const candles = normalizeCandleArray(Array.isArray(payload?.candles) ? payload.candles : []);
      return {
        candles,
        source: 'oanda',
        volumeAvailable: Boolean(payload?.volumeAvailable ?? candles.some((c) => (c.volume || 0) > 0)),
        hasMore: Boolean(payload?.hasMore),
        earliestEpoch: candles.length > 0 ? candles[0].time : null,
        digits: Number.isFinite(Number(payload?.digits)) ? Number(payload.digits) : undefined,
        pipPosition: Number.isFinite(Number(payload?.pipPosition)) ? Number(payload.pipPosition) : undefined,
        lotSize: Number.isFinite(Number(payload?.lotSize)) ? Number(payload.lotSize) : undefined,
      };
    } catch (err: any) {
      return {
        candles: [],
        source: 'unavailable',
        volumeAvailable: false,
        hasMore: false,
        earliestEpoch: null,
        error: err?.message || 'Unable to connect to OANDA v20 historical gateway.',
      };
    }
}

export interface ChartLiveSessionController {
  destroy: () => void;
}

/**
 * Attaches live incremental market updates (spots + live trendbars) without reloading the chart.
 */
export function startChartLiveFeed(options: {
  provider: ChartMarketProvider;
  symbol: string;
  timeframe: ChartTimeframeId;
  initialCandles: ChartCandle[];
  onUpdate: (update: ChartFeedUpdate) => void;
  onStatusChange: (status: ChartFeedStatus) => void;
  onGapRecovery: (candles: ChartCandle[]) => void;
}): ChartLiveSessionController {
  const { provider, symbol, timeframe, initialCandles, onUpdate, onStatusChange, onGapRecovery } = options;
  const spec = getTimeframeSpec(timeframe);
  const granSec = spec.granularitySec;

  let destroyed = false;
  let lastCandle: ChartCandle | null =
    initialCandles.length > 0 ? { ...initialCandles[initialCandles.length - 1] } : null;
  let lastRealEventMs = initialCandles.length > 0 ? Date.now() : 0;
  let hadDisconnect = false;
  let latestBid: number | undefined;
  let latestAsk: number | undefined;
  let latestSpread: number | undefined;

  const applySpotTick = (
    price: number,
    epochSec: number,
    source: ChartDataSourceType,
    feedStatus: ChartFeedStatus,
    bid?: number,
    ask?: number,
    spread?: number
  ) => {
    if (destroyed || !Number.isFinite(price) || price <= 0) return;
    lastRealEventMs = Date.now();
    if (bid !== undefined) latestBid = bid;
    if (ask !== undefined) latestAsk = ask;
    if (spread !== undefined) latestSpread = spread;

    const bucketTime = alignEpochToTimeframeBucket(epochSec, granSec);
    if (!lastCandle || bucketTime > lastCandle.time) {
      if (lastCandle && bucketTime - lastCandle.time > granSec * 2) {
        fetchChartHistoricalCandles({ provider, symbol, timeframe, count: 120 }).then((res) => {
          if (!destroyed && res.candles.length > 0) {
            lastCandle = { ...res.candles[res.candles.length - 1] };
            onGapRecovery(res.candles);
          }
        });
      }

      const open = lastCandle ? lastCandle.close : price;
      const newBar: ChartCandle = {
        time: bucketTime,
        open,
        high: Math.max(open, price),
        low: Math.min(open, price),
        close: price,
      };
      lastCandle = newBar;
      onUpdate({
        candle: { ...newBar },
        isNewBar: true,
        lastPrice: price,
        bid: latestBid,
        ask: latestAsk,
        spread: latestSpread,
        source,
        feedStatus,
      });
      return;
    }

    if (bucketTime === lastCandle.time) {
      lastCandle = {
        ...lastCandle,
        high: Math.max(lastCandle.high, price),
        low: Math.min(lastCandle.low, price),
        close: price,
      };
      onUpdate({
        candle: { ...lastCandle },
        isNewBar: false,
        lastPrice: price,
        bid: latestBid,
        ask: latestAsk,
        spread: latestSpread,
        source,
        feedStatus,
      });
    }
  };

  const applyLiveTrendbar = (bar: ChartCandle, source: ChartDataSourceType) => {
    if (destroyed || !Number.isFinite(bar.close) || bar.close <= 0) return;
    lastRealEventMs = Date.now();
    const bucketTime = alignEpochToTimeframeBucket(bar.time, granSec);
    if (lastCandle && bucketTime < lastCandle.time) return;

    const isNewBar = !lastCandle || bucketTime > lastCandle.time;
    const isResampled2H = timeframe === '2H';

    const merged: ChartCandle = isResampled2H
      ? {
          time: bucketTime,
          open: isNewBar ? bar.open : lastCandle!.open,
          high: isNewBar ? bar.high : Math.max(lastCandle!.high, bar.high),
          low: isNewBar ? bar.low : Math.min(lastCandle!.low, bar.low),
          close: bar.close,
          volume: isNewBar ? bar.volume : (lastCandle?.volume || 0) + (bar.volume || 0),
        }
      : {
          time: bucketTime,
          open: bar.open,
          high: isNewBar ? bar.high : Math.max(lastCandle!.high, bar.high),
          low: isNewBar ? bar.low : Math.min(lastCandle!.low, bar.low),
          close: bar.close,
          volume: bar.volume ?? lastCandle?.volume,
        };

    lastCandle = merged;
    onUpdate({
      candle: { ...merged },
      isNewBar,
      lastPrice: merged.close,
      bid: latestBid,
      ask: latestAsk,
      spread: latestSpread,
      source,
      feedStatus: 'LIVE',
    });
  };

  const cleanupCallbacks: Array<() => void> = [];

  if (provider === 'oanda' && isCryptoChartSymbol(symbol)) {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    const connectWs = () => {
      if (destroyed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${proto}//${window.location.host}/ws/binance`);
      ws = socket;

      socket.onopen = () => {
        if (destroyed) {
          socket.close();
          return;
        }
        socket.send(
          JSON.stringify({
            type: 'subscribe',
            symbol,
            period: spec.ctraderPeriod,
          })
        );
      };

      socket.onmessage = (evt) => {
        if (destroyed) return;
        let msg: any;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }

        if (msg.type === 'subscribed') {
          reconnectAttempt = 0;
          if (hadDisconnect) {
            hadDisconnect = false;
            fetchChartHistoricalCandles({ provider, symbol, timeframe, count: 80 }).then((res) => {
              if (!destroyed && res.candles.length > 0) {
                lastCandle = { ...res.candles[res.candles.length - 1] };
                onGapRecovery(res.candles);
              }
            });
          }
          onStatusChange('LIVE');
          return;
        }

        if (msg.type === 'status' && msg.status === 'RECONNECTING') {
          hadDisconnect = true;
          onStatusChange('RECONNECTING');
          return;
        }

        if (msg.type === 'error') {
          onStatusChange('RECONNECTING');
          return;
        }

        if (msg.type === 'spot') {
          onStatusChange('LIVE');
          const price = Number(msg.mid ?? msg.bid ?? msg.ask);
          const epochSec = Math.floor(Number(msg.timestamp || Date.now()) / 1000);
          applySpotTick(price, epochSec, 'binance', 'LIVE', msg.bid, msg.ask, msg.spread);
        } else if (msg.type === 'trendbar' && msg.candle) {
          onStatusChange('LIVE');
          applyLiveTrendbar(msg.candle as ChartCandle, 'binance');
        }
      };

      socket.onclose = () => {
        if (destroyed) return;
        hadDisconnect = true;
        onStatusChange('RECONNECTING');
        const delays = [1500, 3000, 5000, 10000, 20000];
        const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(connectWs, delay);
      };

      socket.onerror = () => {};
    };

    connectWs();

    cleanupCallbacks.push(() => {
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'unsubscribe' }));
          }
          ws.close();
        } catch {}
        ws = null;
      }
    });
  } else if (provider === 'oanda') {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;
    let authFailed = false;
    let lastWsActivityMs = 0;
    let pollInFlight = false;

    const pollOandaPricingFallback = async () => {
      if (destroyed || authFailed || pollInFlight) return;
      // Stay completely idle while live WebSocket spot ticks are flowing
      if (Date.now() - lastRealEventMs < 3500) return;
      pollInFlight = true;
      try {
        const url = new URL('/api/oanda/pricing', window.location.origin);
        url.searchParams.set('symbol', symbol);
        const res = await fetch(url.toString(), {
          cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        });
        if (destroyed || authFailed) return;
        if (res.status === 401 || res.status === 503) {
          authFailed = true;
          onStatusChange('AUTH_REQUIRED');
          return;
        }
        if (!res.ok) return;
        const msg = await res.json().catch(() => null);
        if (!msg || destroyed) return;
        const price = Number(msg.mid ?? msg.bid ?? msg.ask);
        if (Number.isFinite(price) && price > 0) {
          const epochSec = Math.floor(Number(msg.timestamp || Date.now()) / 1000);
          onStatusChange('CONNECTED_REST');
          applySpotTick(price, epochSec, 'oanda', 'CONNECTED_REST', msg.bid, msg.ask, msg.spread);
        }
      } catch {
        // Silent retry on next poll interval
      } finally {
        pollInFlight = false;
      }
    };

    const connectWs = () => {
      if (destroyed || authFailed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${proto}//${window.location.host}/ws/oanda`);
      ws = socket;

      socket.onopen = () => {
        if (destroyed || authFailed) {
          socket.close();
          return;
        }
        lastWsActivityMs = Date.now();
        socket.send(
          JSON.stringify({
            type: 'subscribe',
            symbol,
          })
        );
      };

      socket.onmessage = (evt) => {
        if (destroyed) return;
        let msg: any;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }

        if (msg.type === 'subscribed') {
          reconnectAttempt = 0;
          lastWsActivityMs = Date.now();
          if (hadDisconnect) {
            hadDisconnect = false;
            fetchChartHistoricalCandles({ provider: 'oanda', symbol, timeframe, count: 80 }).then((res) => {
              if (!destroyed && res.candles.length > 0) {
                lastCandle = { ...res.candles[res.candles.length - 1] };
                onGapRecovery(res.candles);
              }
            });
          }
          onStatusChange('LIVE');
          return;
        }

        if (msg.type === 'heartbeat') {
          lastWsActivityMs = Date.now();
          return;
        }

        if (msg.type === 'status' && msg.status === 'RECONNECTING') {
          hadDisconnect = true;
          onStatusChange('RECONNECTING');
          try {
            socket.close();
          } catch {}
          return;
        }

        if (msg.type === 'error') {
          if (msg.needsAuth) {
            authFailed = true;
            onStatusChange('AUTH_REQUIRED');
            try {
              socket.close();
            } catch {}
          } else {
            hadDisconnect = true;
            onStatusChange('RECONNECTING');
            try {
              socket.close();
            } catch {}
          }
          return;
        }

        if (msg.type === 'spot') {
          lastWsActivityMs = Date.now();
          onStatusChange('LIVE');
          const price = Number(msg.mid ?? msg.bid ?? msg.ask);
          const epochSec = Math.floor(Number(msg.timestamp || Date.now()) / 1000);
          applySpotTick(price, epochSec, 'oanda', 'LIVE', msg.bid, msg.ask, msg.spread);
        }
      };

      socket.onclose = () => {
        if (destroyed || authFailed) return;
        hadDisconnect = true;
        onStatusChange('RECONNECTING');
        const delays = [1500, 3000, 5000, 10000, 20000];
        const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
        reconnectAttempt += 1;
        if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(connectWs, delay);
      };

      socket.onerror = () => {
        try {
          socket.close();
        } catch {}
      };
    };

    connectWs();

    // Kick off immediate REST pricing fallback if WS hasn't delivered a live tick within 1.5s
    const initialFallbackTimer = window.setTimeout(() => {
      if (!destroyed && Date.now() - lastRealEventMs >= 1400) {
        pollOandaPricingFallback();
      }
    }, 1500);

    // Continuous REST pricing fallback when WS drops, hangs, or is blocked by a proxy
    const restPollInterval = window.setInterval(pollOandaPricingFallback, 2500);

    // Force-recycle stalled WebSockets if neither ticks nor heartbeats arrive for 25s
    const wsWatchdogInterval = window.setInterval(() => {
      if (destroyed || authFailed || !ws) return;
      if (ws.readyState === WebSocket.OPEN && lastWsActivityMs > 0 && Date.now() - lastWsActivityMs > 25_000) {
        hadDisconnect = true;
        try {
          ws.close();
        } catch {}
      }
    }, 10_000);

    cleanupCallbacks.push(() => {
      window.clearTimeout(initialFallbackTimer);
      window.clearInterval(restPollInterval);
      window.clearInterval(wsWatchdogInterval);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'unsubscribe' }));
          }
          ws.close();
        } catch {}
        ws = null;
      }
    });
  } else {
    // BiQuote Alternative Provider (SignalR ticks + candles + REST sync fallback)
    const unsubState = biquoteSignalR.onStateChange((state) => {
      if (destroyed) return;
      if (state === 'RECONNECTING' || state === 'CONNECTING') {
        hadDisconnect = true;
        onStatusChange('RECONNECTING');
      } else if (state === 'CONNECTED') {
        if (hadDisconnect) {
          hadDisconnect = false;
          fetchChartHistoricalCandles({ provider: 'biquote', symbol, timeframe, count: 80 }).then((res) => {
            if (!destroyed && res.candles.length > 0) {
              lastCandle = { ...res.candles[res.candles.length - 1] };
              onGapRecovery(res.candles);
            }
          });
        }
        onStatusChange('LIVE');
      }
    });
    cleanupCallbacks.push(unsubState);

    const unsubTicks = biquoteSignalR.subscribeTicks([symbol], (quote) => {
      if (destroyed) return;
      onStatusChange('LIVE');
      applySpotTick(
        quote.mid || quote.bid,
        Math.floor(quote.timestampUtcMs / 1000),
        'biquote',
        'LIVE',
        quote.bid,
        quote.ask,
        quote.spread
      );
    });
    cleanupCallbacks.push(unsubTicks);

    if (spec.biquoteInterval) {
      const unsubCandles = biquoteSignalR.subscribeCandles([symbol], spec.biquoteInterval, (upd) => {
        if (destroyed) return;
        onStatusChange('LIVE');
        applyLiveTrendbar(
          {
            time: upd.candle.epoch,
            open: upd.candle.open,
            high: upd.candle.high,
            low: upd.candle.low,
            close: upd.candle.close,
            volume: upd.candle.volume,
          },
          'biquote'
        );
      });
      cleanupCallbacks.push(unsubCandles);
    }

    const restPoll = window.setInterval(async () => {
      if (destroyed || Date.now() - lastRealEventMs < 6000) return;
      try {
        const res = await fetchBiQuoteQuote(symbol);
        if (!destroyed && res.ok && res.quote) {
          onStatusChange('CONNECTED_REST');
          applySpotTick(
            res.quote.mid || res.quote.bid,
            Math.floor(res.quote.timestampUtcMs / 1000),
            'biquote',
            'CONNECTED_REST',
            res.quote.bid,
            res.quote.ask,
            res.quote.spread
          );
        }
      } catch {}
    }, 6500);
    cleanupCallbacks.push(() => window.clearInterval(restPoll));
  }

  // Stale feed detector
  const staleCheckInterval = window.setInterval(() => {
    if (destroyed) return;
    if (lastRealEventMs > 0 && Date.now() - lastRealEventMs > 30000) {
      onStatusChange('STALE');
    }
  }, 8000);
  cleanupCallbacks.push(() => window.clearInterval(staleCheckInterval));

  return {
    destroy: () => {
      destroyed = true;
      for (const fn of cleanupCallbacks) {
        try {
          fn();
        } catch {}
      }
    },
  };
}
