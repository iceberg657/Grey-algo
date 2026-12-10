/**
 * Persistent Microsoft SignalR Connection Manager for BiQuote (§1, §4, §6)
 *
 * Hub URL: https://biquote.io/hubs/tick
 * Documented Server Methods:
 *   - Subscribe(string[] symbols)
 *   - Unsubscribe(string[] symbols)
 *   - SubscribeCandles(string[] symbols, string interval)
 *   - UnsubscribeCandles(string[] symbols, string interval)
 *   - GetLatestTick(string symbol)
 *   - GetSubscriptions()
 * Documented Client Events:
 *   - ReceiveTick(tick)       -> emitted on bid/ask change
 *   - ReceiveCandle(candle)   -> emitted ONCE when a candle closes
 */

import * as signalR from '@microsoft/signalr';
import { resolveBiQuoteInstrument } from './biquoteInstrumentMap';
import { fetchBiQuoteTickHistory } from './biquoteService';
import {
  BiQuoteTimeframe,
  NormalizedCandle,
  NormalizedQuote,
  TIMEFRAME_SECONDS,
  granularityToBiQuoteTimeframe,
  normalizeBiQuoteQuote,
  parseUtcIsoMs,
} from './marketDataNormalizer';

export const BIQUOTE_HUB_URL = 'https://biquote.io/hubs/tick';

export type BiQuoteConnectionState =
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'DISCONNECTED'
  | 'ERROR';

export interface BiQuoteStreamCandleUpdate {
  symbol: string;
  timeframe: BiQuoteTimeframe;
  candle: NormalizedCandle;
  isClosed: boolean;
}

type StateListener = (state: BiQuoteConnectionState, error?: string | null) => void;
type TickListener = (quote: NormalizedQuote) => void;
type CandleListener = (update: BiQuoteStreamCandleUpdate) => void;

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 20000, 30000];
const MAX_OUTER_RETRY_ATTEMPTS = 6;
const STALE_STREAM_HEALTH_THRESHOLD_MS = 45000;
const HEALTH_CHECK_INTERVAL_MS = 15000;

function candleBucketKey(bqSymbol: string, tf: BiQuoteTimeframe): string {
  return `${bqSymbol.toUpperCase()}:${tf}`;
}

export class BiQuoteSignalRManager {
  private connection: signalR.HubConnection | null = null;
  private startPromise: Promise<boolean> | null = null;
  private state: BiQuoteConnectionState = 'DISCONNECTED';
  private lastError: string | null = null;

  // Ref-counted subscription tracking (prevents duplicate Subscribe calls & leaks)
  private tickRefCounts = new Map<string, number>();
  private candleRefCounts = new Map<string, number>(); // key = `${BQ_SYM}:${tf}`

  // Latest normalized live state (UTC)
  private latestQuotesByBq = new Map<string, NormalizedQuote>();
  private formingCandlesByKey = new Map<string, NormalizedCandle>();

  // Listeners (Sets guarantee no duplicates)
  private stateListeners = new Set<StateListener>();
  private globalTickListeners = new Set<TickListener>();
  private symbolTickListeners = new Map<string, Set<TickListener>>();
  private candleListeners = new Map<string, Set<CandleListener>>();

  // Lifecycle & health timers
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private lastEventReceivedAt = 0;
  private disposed = false;

  getState(): BiQuoteConnectionState {
    return this.state;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getLastEventTimestamp(): number {
    return this.lastEventReceivedAt;
  }

  getSubscribedTickSymbols(): string[] {
    return Array.from(this.tickRefCounts.keys());
  }

  getSubscribedCandleStreams(): { symbol: string; interval: BiQuoteTimeframe }[] {
    const out: { symbol: string; interval: BiQuoteTimeframe }[] = [];
    for (const key of this.candleRefCounts.keys()) {
      const [symbol, interval] = key.split(':') as [string, BiQuoteTimeframe];
      if (symbol && interval) out.push({ symbol, interval });
    }
    return out;
  }

  getLatestQuote(symbolOrDisplay: string): NormalizedQuote | null {
    const mapped = resolveBiQuoteInstrument(symbolOrDisplay);
    const key = mapped?.biquoteSymbol || symbolOrDisplay.trim().toUpperCase();
    return this.latestQuotesByBq.get(key) || null;
  }

  getAllLatestQuotes(): NormalizedQuote[] {
    return Array.from(this.latestQuotesByBq.values());
  }

  getFormingCandle(symbolOrDisplay: string, interval: BiQuoteTimeframe | string): NormalizedCandle | null {
    const mapped = resolveBiQuoteInstrument(symbolOrDisplay);
    const tf = granularityToBiQuoteTimeframe(interval);
    if (!tf) return null;
    const key = mapped?.biquoteSymbol || symbolOrDisplay.trim().toUpperCase();
    return this.formingCandlesByKey.get(candleBucketKey(key, tf)) || null;
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    try {
      listener(this.state, this.lastError);
    } catch {}
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onTick(listener: TickListener): () => void {
    this.globalTickListeners.add(listener);
    return () => {
      this.globalTickListeners.delete(listener);
    };
  }

  private setState(next: BiQuoteConnectionState, errMsg: string | null = null): void {
    if (this.state === next && this.lastError === errMsg) return;
    this.state = next;
    this.lastError = errMsg;
    this.stateListeners.forEach((cb) => {
      try {
        cb(next, errMsg);
      } catch {}
    });
  }

  private isMarketProbablyOpenUtc(): boolean {
    const now = new Date();
    const day = now.getUTCDay();
    const hour = now.getUTCHours();
    return !((day === 5 && hour >= 22) || day === 6 || (day === 0 && hour < 22));
  }

  private buildConnection(directWebSocketOnly: boolean = false): signalR.HubConnection {
    const httpOptions: signalR.IHttpConnectionOptions = directWebSocketOnly
      ? {
          withCredentials: false,
          skipNegotiation: true,
          transport: signalR.HttpTransportType.WebSockets,
        }
      : {
          withCredentials: false,
        };

    const conn = new signalR.HubConnectionBuilder()
      .withUrl(BIQUOTE_HUB_URL, httpOptions)
      .withAutomaticReconnect({
        nextRetryDelayInMilliseconds: (ctx) => {
          const idx = Math.min(ctx.previousRetryCount, RECONNECT_DELAYS_MS.length - 1);
          return RECONNECT_DELAYS_MS[idx];
        },
      })
      .configureLogging(signalR.LogLevel.None)
      .build();

    // Prevent duplicate event handlers on the same HubConnection instance
    conn.off('ReceiveTick');
    conn.off('ReceiveCandle');
    conn.off('ReceiveSubscriptionState');

    conn.on('ReceiveTick', (rawTick: unknown) => {
      this.handleReceiveTick(rawTick);
    });

    conn.on('ReceiveCandle', (rawCandle: unknown) => {
      this.handleReceiveCandle(rawCandle);
    });

    conn.on('ReceiveSubscriptionState', () => {
      // Optional hub ack event acknowledged silently
    });

    conn.onreconnecting((err) => {
      const msg = err?.message || 'SignalR connection interrupted';
      console.warn('[BiQuoteSignalR] Reconnecting:', msg);
      this.setState('RECONNECTING', msg);
    });

    conn.onreconnected(async () => {
      console.info('[BiQuoteSignalR] Reconnected to hub. Restoring subscriptions...');
      this.retryAttempt = 0;
      this.lastEventReceivedAt = Date.now();
      this.setState('CONNECTED', null);
      await this.restoreAllSubscriptions();
      await this.recoverMissedTicksAfterReconnect();
    });

    conn.onclose((err) => {
      const msg = err?.message || null;
      if (this.disposed) {
        this.setState('DISCONNECTED', null);
        return;
      }
      console.warn('[BiQuoteSignalR] Connection closed:', msg || 'clean close');
      this.setState(msg ? 'ERROR' : 'DISCONNECTED', msg);
      if (this.tickRefCounts.size > 0 || this.candleRefCounts.size > 0) {
        this.scheduleOuterReconnect();
      }
    });

    return conn;
  }

  /**
   * Ensures a single persistent SignalR connection is started.
   */
  async ensureConnected(): Promise<boolean> {
    this.disposed = false;

    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      this.setState('CONNECTED', null);
      return true;
    }

    if (this.startPromise) {
      return this.startPromise;
    }

    if (!this.connection) {
      this.connection = this.buildConnection(false);
    }

    this.startHealthMonitor();
    this.setState('CONNECTING', null);

    this.startPromise = (async () => {
      try {
        if (!this.connection) return false;
        if (this.connection.state === signalR.HubConnectionState.Disconnected) {
          try {
            await this.connection.start();
          } catch (negotiateErr: any) {
            const errMsg = String(negotiateErr?.message || negotiateErr);
            // If HTTP /negotiate fails due to browser/proxy fetch constraints, retry directly over WebSockets
            if (errMsg.toLowerCase().includes('negotiation') || errMsg.toLowerCase().includes('failed to fetch')) {
              const oldConn = this.connection;
              try {
                oldConn.off('ReceiveTick');
                oldConn.off('ReceiveCandle');
                oldConn.off('ReceiveSubscriptionState');
              } catch {}
              this.connection = this.buildConnection(true);
              await this.connection.start();
            } else {
              throw negotiateErr;
            }
          }
        }
        this.retryAttempt = 0;
        this.lastEventReceivedAt = Date.now();
        this.setState('CONNECTED', null);
        await this.restoreAllSubscriptions();
        return true;
      } catch (err: any) {
        const msg = err?.message || 'Failed to start SignalR connection';
        console.warn('[BiQuoteSignalR] Connect failed:', msg);
        this.setState('ERROR', msg);
        this.scheduleOuterReconnect();
        return false;
      } finally {
        this.startPromise = null;
      }
    })();

    return this.startPromise;
  }

  private scheduleOuterReconnect(): void {
    if (this.disposed || this.retryTimer) return;
    if (this.retryAttempt >= MAX_OUTER_RETRY_ATTEMPTS) {
      console.warn('[BiQuoteSignalR] Max outer reconnect attempts reached; pausing automatic retries.');
      return;
    }

    const delay = RECONNECT_DELAYS_MS[Math.min(this.retryAttempt, RECONNECT_DELAYS_MS.length - 1)];
    this.retryAttempt += 1;
    console.info(`[BiQuoteSignalR] Scheduling reconnect attempt ${this.retryAttempt}/${MAX_OUTER_RETRY_ATTEMPTS} in ${delay}ms`);

    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      if (!this.disposed) {
        await this.ensureConnected();
      }
    }, delay);
  }

  private startHealthMonitor(): void {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(() => {
      if (this.disposed) return;
      const hasSubs = this.tickRefCounts.size > 0 || this.candleRefCounts.size > 0;
      if (!hasSubs) return;

      const now = Date.now();
      if (
        this.connection?.state === signalR.HubConnectionState.Connected &&
        this.lastEventReceivedAt > 0 &&
        this.isMarketProbablyOpenUtc() &&
        now - this.lastEventReceivedAt > STALE_STREAM_HEALTH_THRESHOLD_MS
      ) {
        // Check if all latest quotes have marketState === 'closed' (normal off-hours)
        const quotes = Array.from(this.latestQuotesByBq.values());
        const anyOpen = quotes.length === 0 || quotes.some((q) => q.marketState !== 'closed');
        if (anyOpen) {
          console.warn('[BiQuoteSignalR] Stream idle > 45s while market open; verifying subscriptions & re-syncing.');
          this.lastEventReceivedAt = now;
          void this.restoreAllSubscriptions();
        }
      }
    }, HEALTH_CHECK_INTERVAL_MS);
  }

  private async restoreAllSubscriptions(): Promise<void> {
    if (!this.connection || this.connection.state !== signalR.HubConnectionState.Connected) return;

    const tickSyms = Array.from(this.tickRefCounts.keys());
    if (tickSyms.length > 0) {
      try {
        await this.connection.invoke('Subscribe', tickSyms);
        console.info(`[BiQuoteSignalR] Subscribed ticks (${tickSyms.length}): ${tickSyms.join(', ')}`);
      } catch (err: any) {
        console.warn('[BiQuoteSignalR] Subscribe restore failed:', err?.message || err);
      }
    }

    // Group candle subscriptions by interval
    const byInterval = new Map<BiQuoteTimeframe, string[]>();
    for (const key of this.candleRefCounts.keys()) {
      const [sym, tf] = key.split(':') as [string, BiQuoteTimeframe];
      if (!sym || !tf) continue;
      const list = byInterval.get(tf) || [];
      list.push(sym);
      byInterval.set(tf, list);
    }

    for (const [tf, syms] of byInterval.entries()) {
      try {
        await this.connection.invoke('SubscribeCandles', syms, tf);
        console.info(`[BiQuoteSignalR] Subscribed candles [${tf}] (${syms.length}): ${syms.join(', ')}`);
      } catch (err: any) {
        console.warn(`[BiQuoteSignalR] SubscribeCandles(${tf}) restore failed:`, err?.message || err);
      }
    }
  }

  private async recoverMissedTicksAfterReconnect(): Promise<void> {
    const syms = Array.from(this.tickRefCounts.keys()).slice(0, 6);
    if (syms.length === 0) return;

    await Promise.allSettled(
      syms.map(async (bqSym) => {
        try {
          const hist = await fetchBiQuoteTickHistory(bqSym, 20);
          if (hist.length > 0) {
            const latest = hist[hist.length - 1];
            this.latestQuotesByBq.set(bqSym, latest);
            this.emitTick(latest);
          }
        } catch {}
      })
    );
  }

  /**
   * Subscribes to live tick updates (`Subscribe`) with ref-counting.
   * Safe for multiple components to subscribe to overlapping instruments simultaneously.
   */
  subscribeTicks(
    symbolsOrDisplays: string[],
    listener?: TickListener
  ): () => void {
    const newlyAddedBq: string[] = [];
    const trackedBq: string[] = [];

    for (const input of symbolsOrDisplays) {
      const mapped = resolveBiQuoteInstrument(input);
      if (!mapped || !mapped.supportsBiQuote || !mapped.biquoteSymbol) continue;
      const bqSym = mapped.biquoteSymbol.toUpperCase();
      trackedBq.push(bqSym);

      const prevCount = this.tickRefCounts.get(bqSym) || 0;
      this.tickRefCounts.set(bqSym, prevCount + 1);
      if (prevCount === 0) {
        newlyAddedBq.push(bqSym);
      }

      if (listener) {
        let set = this.symbolTickListeners.get(bqSym);
        if (!set) {
          set = new Set();
          this.symbolTickListeners.set(bqSym, set);
        }
        set.add(listener);
      }
    }

    if (newlyAddedBq.length > 0) {
      if (this.connection?.state === signalR.HubConnectionState.Connected) {
        void this.connection.invoke('Subscribe', newlyAddedBq).catch((err) => {
          console.warn('[BiQuoteSignalR] Subscribe error:', err?.message || err);
        });
      } else {
        void this.ensureConnected();
      }
    } else if (trackedBq.length > 0 && this.connection?.state !== signalR.HubConnectionState.Connected) {
      void this.ensureConnected();
    }

    // Deliver any cached latest quote immediately so subscriber doesn't wait cold
    if (listener) {
      for (const bqSym of trackedBq) {
        const cached = this.latestQuotesByBq.get(bqSym);
        if (cached) {
          try {
            listener(cached);
          } catch {}
        }
      }
    }

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      const toUnsubscribe: string[] = [];

      for (const bqSym of trackedBq) {
        if (listener) {
          const set = this.symbolTickListeners.get(bqSym);
          if (set) {
            set.delete(listener);
            if (set.size === 0) this.symbolTickListeners.delete(bqSym);
          }
        }
        const nextCount = (this.tickRefCounts.get(bqSym) || 1) - 1;
        if (nextCount <= 0) {
          this.tickRefCounts.delete(bqSym);
          toUnsubscribe.push(bqSym);
        } else {
          this.tickRefCounts.set(bqSym, nextCount);
        }
      }

      if (toUnsubscribe.length > 0 && !this.disposed && this.connection?.state === signalR.HubConnectionState.Connected) {
        void this.connection.invoke('Unsubscribe', toUnsubscribe).catch((err) => {
          if (!this.disposed) {
            console.warn('[BiQuoteSignalR] Unsubscribe error:', err?.message || err);
          }
        });
      }
    };
  }

  /**
   * Subscribes to live candle close events (`SubscribeCandles`) for verified symbols & intervals.
   */
  subscribeCandles(
    symbolsOrDisplays: string[],
    interval: BiQuoteTimeframe | string,
    listener?: CandleListener
  ): () => void {
    const tf = granularityToBiQuoteTimeframe(interval);
    if (!tf) return () => {};

    const newlyAddedBq: string[] = [];
    const trackedKeys: string[] = [];

    for (const input of symbolsOrDisplays) {
      const mapped = resolveBiQuoteInstrument(input);
      if (!mapped || !mapped.supportsBiQuote || !mapped.biquoteSymbol) continue;
      const bqSym = mapped.biquoteSymbol.toUpperCase();
      const key = candleBucketKey(bqSym, tf);
      trackedKeys.push(key);

      const prevCount = this.candleRefCounts.get(key) || 0;
      this.candleRefCounts.set(key, prevCount + 1);
      if (prevCount === 0) {
        newlyAddedBq.push(bqSym);
      }

      if (listener) {
        let set = this.candleListeners.get(key);
        if (!set) {
          set = new Set();
          this.candleListeners.set(key, set);
        }
        set.add(listener);
      }
    }

    if (newlyAddedBq.length > 0) {
      if (this.connection?.state === signalR.HubConnectionState.Connected) {
        void this.connection.invoke('SubscribeCandles', newlyAddedBq, tf).catch((err) => {
          console.warn(`[BiQuoteSignalR] SubscribeCandles(${tf}) error:`, err?.message || err);
        });
      } else {
        void this.ensureConnected();
      }
    }

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      const toUnsubBq: string[] = [];

      for (const key of trackedKeys) {
        if (listener) {
          const set = this.candleListeners.get(key);
          if (set) {
            set.delete(listener);
            if (set.size === 0) this.candleListeners.delete(key);
          }
        }
        const nextCount = (this.candleRefCounts.get(key) || 1) - 1;
        if (nextCount <= 0) {
          this.candleRefCounts.delete(key);
          const [sym] = key.split(':');
          if (sym) toUnsubBq.push(sym);
        } else {
          this.candleRefCounts.set(key, nextCount);
        }
      }

      if (toUnsubBq.length > 0 && !this.disposed && this.connection?.state === signalR.HubConnectionState.Connected) {
        void this.connection.invoke('UnsubscribeCandles', toUnsubBq, tf).catch((err) => {
          if (!this.disposed) {
            console.warn(`[BiQuoteSignalR] UnsubscribeCandles(${tf}) error:`, err?.message || err);
          }
        });
      }
    };
  }

  /**
   * Direct SignalR RPC `GetLatestTick(symbol)` for spot validation & health tests.
   */
  async invokeGetLatestTick(symbolOrDisplay: string): Promise<NormalizedQuote | null> {
    const mapped = resolveBiQuoteInstrument(symbolOrDisplay);
    if (!mapped || !mapped.supportsBiQuote || !mapped.biquoteSymbol) return null;
    if (!this.connection || this.connection.state !== signalR.HubConnectionState.Connected) return null;
    try {
      const raw = await this.connection.invoke('GetLatestTick', mapped.biquoteSymbol);
      return normalizeBiQuoteQuote(raw, mapped.displaySymbol);
    } catch {
      return null;
    }
  }

  private handleReceiveTick(rawTick: unknown): void {
    const mapped =
      rawTick && typeof rawTick === 'object' && typeof (rawTick as any).symbol === 'string'
        ? resolveBiQuoteInstrument((rawTick as any).symbol)
        : null;

    const quote = normalizeBiQuoteQuote(rawTick, mapped?.displaySymbol);
    if (!quote) {
      return; // Ignore malformed payload safely
    }

    this.lastEventReceivedAt = Date.now();
    const bqSym = quote.providerSymbol.toUpperCase();
    this.latestQuotesByBq.set(bqSym, quote);

    // Update any actively subscribed forming candles using mid-price without fabricating closed candles
    this.updateFormingCandlesFromTick(bqSym, quote);
    this.emitTick(quote);
  }

  private emitTick(quote: NormalizedQuote): void {
    const bqSym = quote.providerSymbol.toUpperCase();
    this.globalTickListeners.forEach((cb) => {
      try {
        cb(quote);
      } catch {}
    });
    const symSet = this.symbolTickListeners.get(bqSym);
    if (symSet) {
      symSet.forEach((cb) => {
        try {
          cb(quote);
        } catch {}
      });
    }
  }

  private updateFormingCandlesFromTick(bqSym: string, quote: NormalizedQuote): void {
    const price = quote.mid;
    if (!Number.isFinite(price) || price <= 0) return;

    for (const key of this.candleRefCounts.keys()) {
      const [subSym, tf] = key.split(':') as [string, BiQuoteTimeframe];
      if (subSym !== bqSym || !tf) continue;

      const intervalMs = TIMEFRAME_SECONDS[tf] * 1000;
      const bucketStartMs = Math.floor(quote.timestampUtcMs / intervalMs) * intervalMs;
      const existing = this.formingCandlesByKey.get(key);

      let nextForming: NormalizedCandle;
      if (!existing || existing.openTimeUtcMs < bucketStartMs) {
        // New forming candle bucket started by incoming tick (do NOT emit fake close for previous bucket)
        nextForming = {
          openTimeUtcMs: bucketStartMs,
          openTimeIso: new Date(bucketStartMs).toISOString(),
          epoch: Math.floor(bucketStartMs / 1000),
          open: price,
          high: price,
          low: price,
          close: price,
          volume: 0,
          tickVolume: 1,
          isOpen: true,
          timeframe: tf,
          source: 'BiQuote',
        };
      } else {
        nextForming = {
          ...existing,
          high: Math.max(existing.high, price),
          low: Math.min(existing.low, price),
          close: price,
          tickVolume: existing.tickVolume + 1,
          isOpen: true,
        };
      }

      this.formingCandlesByKey.set(key, nextForming);

      const listeners = this.candleListeners.get(key);
      if (listeners && listeners.size > 0) {
        const update: BiQuoteStreamCandleUpdate = {
          symbol: quote.symbol,
          timeframe: tf,
          candle: nextForming,
          isClosed: false,
        };
        listeners.forEach((cb) => {
          try {
            cb(update);
          } catch {}
        });
      }
    }
  }

  private handleReceiveCandle(rawCandle: unknown): void {
    if (!rawCandle || typeof rawCandle !== 'object') return;
    const c = rawCandle as any;
    const rawSym = typeof c.symbol === 'string' ? c.symbol.toUpperCase() : '';
    const tf = granularityToBiQuoteTimeframe(c.interval || '');
    if (!rawSym || !tf) return;

    const openTimeMs = parseUtcIsoMs(c.openTime);
    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);

    if (
      !Number.isFinite(openTimeMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      high < low
    ) {
      return;
    }

    this.lastEventReceivedAt = Date.now();
    const mapped = resolveBiQuoteInstrument(rawSym);
    const key = candleBucketKey(rawSym, tf);
    const closedCandle: NormalizedCandle = {
      openTimeUtcMs: openTimeMs,
      openTimeIso: new Date(openTimeMs).toISOString(),
      epoch: Math.floor(openTimeMs / 1000),
      open,
      high,
      low,
      close,
      volume: Number.isFinite(Number(c.volume)) ? Number(c.volume) : 0,
      tickVolume: Number.isFinite(Number(c.tickVolume)) ? Number(c.tickVolume) : 0,
      isOpen: false, // Documented: ReceiveCandle is emitted ONCE when candle closes
      timeframe: tf,
      source: 'BiQuote',
    };

    // Clear stale forming bucket if it matches this newly closed candle
    const currentForming = this.formingCandlesByKey.get(key);
    if (currentForming && currentForming.openTimeUtcMs <= openTimeMs) {
      this.formingCandlesByKey.delete(key);
    }

    const listeners = this.candleListeners.get(key);
    if (listeners && listeners.size > 0) {
      const update: BiQuoteStreamCandleUpdate = {
        symbol: mapped?.displaySymbol || rawSym,
        timeframe: tf,
        candle: closedCandle,
        isClosed: true,
      };
      listeners.forEach((cb) => {
        try {
          cb(update);
        } catch {}
      });
    }
  }

  /**
   * Cleanly disposes of all timers, listeners, subscriptions, and the SignalR connection.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }

    this.tickRefCounts.clear();
    this.candleRefCounts.clear();
    this.symbolTickListeners.clear();
    this.candleListeners.clear();
    this.globalTickListeners.clear();

    const conn = this.connection;
    this.connection = null;
    this.startPromise = null;

    if (conn) {
      try {
        conn.off('ReceiveTick');
        conn.off('ReceiveCandle');
        await conn.stop();
      } catch {}
    }
    this.setState('DISCONNECTED', null);
  }
}

export const biquoteSignalR = new BiQuoteSignalRManager();
