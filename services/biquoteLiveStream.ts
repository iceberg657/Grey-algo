/**
 * Live Page Market Feed Orchestrator (§2A, §3, §4, §6, §8)
 *
 * Uses BiQuote as the MAIN real-time provider for all supported instruments
 * (REST initial snapshot -> persistent SignalR Subscribe + SubscribeCandles('1m')).
 * Uses Deriv (`derivStream`) strictly for Deriv-exclusive synthetics and as the
 * controlled secondary backup when BiQuote experiences an outage or stale feed.
 */

import type { MarketDataItem } from '../types';
import {
  ACCURATE_MARKET_FALLBACKS,
  findAssetPrice,
  normalizeSymbolKey,
} from './marketDataConstants';
import {
  BIQUOTE_INSTRUMENT_MAP,
  isDerivSyntheticInstrument,
  resolveBiQuoteInstrument,
} from './biquoteInstrumentMap';
import { fetchBiQuoteHealth, fetchBiQuoteLatestBatch } from './biquoteService';
import {
  BiQuoteConnectionState,
  biquoteSignalR,
} from './biquoteSignalRManager';
import { derivStream } from './derivStreamService';
import {
  NormalizedCandle,
  NormalizedQuote,
} from './marketDataNormalizer';
import { providerRouting } from './providerRoutingService';

export interface LiveFeedStatusSnapshot {
  activeProvider: 'BiQuote' | 'Deriv';
  biquoteState: BiQuoteConnectionState;
  fallbackActive: boolean;
  lastTickAt: number;
  lastError: string | null;
}

const LIVE_PAGE_SYMBOLS: string[] = [
  'US30',
  'NAS100',
  'GER40',
  'UK100',
  'SPX500',
  'BOOM 1000',
  'CRASH 1000',
  'BOOM 500',
  'CRASH 500',
  'VOLATILITY 75 (1s)',
  'STEP INDEX',
  'VOLATILITY 75',
  'VOLATILITY 100',
  'EUR/USD',
  'GBP/USD',
  'USD/JPY',
  'GBP/JPY',
  'AUD/USD',
  'USD/CAD',
  'USD/CHF',
  'EUR/GBP',
  'EUR/JPY',
  'EUR/AUD',
  'EUR/CAD',
  'GBP/NZD',
  'GBP/CAD',
  'NZD/JPY',
  'XAU/USD',
  'XAG/USD',
  'BTC/USD',
  'ETH/USD',
];

const BIQUOTE_SUPPORTED_DISPLAYS = LIVE_PAGE_SYMBOLS.filter(
  (s) => !isDerivSyntheticInstrument(s) && resolveBiQuoteInstrument(s)?.supportsBiQuote
);

class BiQuoteLiveFeedOrchestrator {
  private started = false;
  private refCount = 0;
  private quotesByDisplay = new Map<string, MarketDataItem>();
  private normalizedQuotes = new Map<string, NormalizedQuote>();
  private latest1mCandles = new Map<string, NormalizedCandle>();

  private subscribers = new Set<(items: MarketDataItem[]) => void>();
  private statusListeners = new Set<(status: LiveFeedStatusSnapshot) => void>();

  private unsubSignalRTicks: (() => void) | null = null;
  private unsubSignalRCandles: (() => void) | null = null;
  private unsubSignalRState: (() => void) | null = null;
  private unsubDerivPrices: (() => void) | null = null;
  private unsubDerivStatus: (() => void) | null = null;
  private recoveryInterval: ReturnType<typeof setInterval> | null = null;
  private lastEmitTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTickAt = 0;
  private initializedFallbackSeed = false;

  private seedDefaultsIfNeeded(): void {
    if (this.initializedFallbackSeed) return;
    this.initializedFallbackSeed = true;
    for (const sym of LIVE_PAGE_SYMBOLS) {
      if (!this.quotesByDisplay.has(sym)) {
        const fb = ACCURATE_MARKET_FALLBACKS[sym];
        if (fb) {
          this.quotesByDisplay.set(sym, { symbol: sym, ...fb });
        }
      }
    }
  }

  private quoteToMarketDataItem(displaySymbol: string, q: NormalizedQuote): MarketDataItem {
    const pct = q.dayDiffPercent ?? 0;
    const change = Number(((q.mid * pct) / 100).toFixed(q.mid > 100 ? 2 : 5));
    return {
      symbol: displaySymbol,
      price: q.mid,
      bid: q.bid,
      ask: q.ask,
      change,
      changePercent: pct,
      timestamp: q.timestampUtcMs,
    };
  }

  private applyNormalizedQuote(q: NormalizedQuote): void {
    const bqSym = q.providerSymbol.toUpperCase();
    // Map back to all GreyAlpha display symbols sharing this BiQuote instrument
    for (const disp of BIQUOTE_SUPPORTED_DISPLAYS) {
      const mapping = resolveBiQuoteInstrument(disp);
      if (mapping?.biquoteSymbol === bqSym) {
        this.normalizedQuotes.set(disp, q);
        this.quotesByDisplay.set(disp, this.quoteToMarketDataItem(disp, q));
      }
    }
    this.lastTickAt = Date.now();
  }

  async start(): Promise<void> {
    this.seedDefaultsIfNeeded();
    if (this.started) return;
    this.started = true;

    // 1. Keep Deriv active in background strictly for Synthetics & controlled fallback
    derivStream.startStream();
    this.unsubDerivPrices = derivStream.subscribe((derivItems) => {
      const routeState = providerRouting.getRouteState('LIVE_PAGE');
      const useDerivForAll = routeState.activeRole === 'BACKUP';

      let changed = false;
      for (const item of derivItems) {
        const isSynthetic = isDerivSyntheticInstrument(item.symbol);
        const hasBiQuote = this.normalizedQuotes.has(item.symbol);
        // Synthetics ALWAYS use Deriv; BiQuote symbols only use Deriv if in BACKUP mode or before initial snapshot
        if (isSynthetic || useDerivForAll || !hasBiQuote) {
          this.quotesByDisplay.set(item.symbol, item);
          changed = true;
        }
      }
      if (changed) this.scheduleEmit();
    });

    this.unsubDerivStatus = derivStream.onStatusChange(() => {
      this.emitStatus();
    });

    // 2. Listen to SignalR connection health
    this.unsubSignalRState = biquoteSignalR.onStateChange((state, err) => {
      if (state === 'CONNECTED') {
        providerRouting.recordPrimarySuccess('LIVE_PAGE');
      } else if (state === 'ERROR') {
        providerRouting.recordPrimaryFailure('LIVE_PAGE', err || 'SignalR ERROR', false);
      }
      this.emitStatus();
    });

    // 3. Connect SignalR and open continuous tick + 1m candle subscriptions (NO REST polling loop!)
    this.unsubSignalRTicks = biquoteSignalR.subscribeTicks(BIQUOTE_SUPPORTED_DISPLAYS, (q) => {
      this.applyNormalizedQuote(q);
      if (providerRouting.getRouteState('LIVE_PAGE').activeRole !== 'PRIMARY') {
        providerRouting.recordPrimarySuccess('LIVE_PAGE');
      }
      this.scheduleEmit();
    });

    this.unsubSignalRCandles = biquoteSignalR.subscribeCandles(
      BIQUOTE_SUPPORTED_DISPLAYS.slice(0, 16),
      '1m',
      (update) => {
        this.latest1mCandles.set(update.symbol, update.candle);
      }
    );

    // 4. Initial batch REST snapshot to hydrate all prices immediately while SignalR warms up
    await this.hydrateInitialBatch();

    // 5. Controlled recovery probe timer (only fires when LIVE_PAGE is on BACKUP cooldown)
    this.recoveryInterval = setInterval(() => {
      const routeState = providerRouting.getRouteState('LIVE_PAGE');
      if (routeState.activeRole === 'BACKUP' && providerRouting.shouldAttemptPrimary('LIVE_PAGE')) {
        void this.attemptPrimaryRecovery();
      }
    }, 15000);
  }

  private async hydrateInitialBatch(): Promise<void> {
    try {
      const batch = await fetchBiQuoteLatestBatch(BIQUOTE_SUPPORTED_DISPLAYS, true);
      const count = Object.keys(batch.quotesByBiQuoteSymbol).length;
      if (count > 0) {
        for (const q of Object.values(batch.quotesByBiQuoteSymbol)) {
          this.applyNormalizedQuote(q);
        }
        providerRouting.recordPrimarySuccess('LIVE_PAGE');
        this.scheduleEmit(true);
      } else {
        providerRouting.recordPrimaryFailure('LIVE_PAGE', 'Empty initial BiQuote batch', false);
      }
    } catch (err: any) {
      providerRouting.recordPrimaryFailure(
        'LIVE_PAGE',
        err?.message || 'Initial BiQuote batch failed',
        false
      );
    }
    this.emitStatus();
  }

  private async attemptPrimaryRecovery(): Promise<void> {
    const health = await fetchBiQuoteHealth(4500);
    if (!health.healthy) return;

    await biquoteSignalR.ensureConnected();
    await this.hydrateInitialBatch();
  }

  async refresh(force: boolean = false): Promise<void> {
    if (force) {
      await Promise.allSettled([
        this.hydrateInitialBatch(),
        biquoteSignalR.ensureConnected(),
        derivStream.refresh(false),
      ]);
    } else {
      await biquoteSignalR.ensureConnected();
    }
    this.emitStatus();
  }

  private scheduleEmit(immediate: boolean = false): void {
    if (immediate) {
      if (this.lastEmitTimer) {
        clearTimeout(this.lastEmitTimer);
        this.lastEmitTimer = null;
      }
      this.emitPrices();
      return;
    }
    if (this.lastEmitTimer) return;
    this.lastEmitTimer = setTimeout(() => {
      this.lastEmitTimer = null;
      this.emitPrices();
    }, 180);
  }

  private emitPrices(): void {
    const list = this.getLatestPrices();
    this.subscribers.forEach((cb) => {
      try {
        cb(list);
      } catch {}
    });
  }

  private emitStatus(): void {
    const snap = this.getStatusSnapshot();
    this.statusListeners.forEach((cb) => {
      try {
        cb(snap);
      } catch {}
    });
  }

  getLatestPrices(): MarketDataItem[] {
    this.seedDefaultsIfNeeded();
    return Array.from(this.quotesByDisplay.values());
  }

  getLatestPrice(symbol: string): MarketDataItem | undefined {
    this.seedDefaultsIfNeeded();
    const direct = this.quotesByDisplay.get(symbol);
    if (direct) return direct;
    return findAssetPrice(this.getLatestPrices(), symbol);
  }

  getNormalizedQuote(symbol: string): NormalizedQuote | undefined {
    const mapped = resolveBiQuoteInstrument(symbol);
    if (mapped && this.normalizedQuotes.has(mapped.displaySymbol)) {
      return this.normalizedQuotes.get(mapped.displaySymbol);
    }
    const target = normalizeSymbolKey(symbol);
    for (const [k, v] of this.normalizedQuotes.entries()) {
      if (normalizeSymbolKey(k) === target) return v;
    }
    return undefined;
  }

  getStatusSnapshot(): LiveFeedStatusSnapshot {
    const route = providerRouting.getRouteState('LIVE_PAGE');
    return {
      activeProvider: route.activeRole === 'PRIMARY' ? 'BiQuote' : 'Deriv',
      biquoteState: biquoteSignalR.getState(),
      fallbackActive: route.activeRole === 'BACKUP',
      lastTickAt: Math.max(this.lastTickAt, biquoteSignalR.getLastEventTimestamp()),
      lastError: biquoteSignalR.getLastError() || route.lastFailureReason,
    };
  }

  subscribe(callback: (items: MarketDataItem[]) => void): () => void {
    this.refCount += 1;
    this.subscribers.add(callback);
    void this.start();
    try {
      callback(this.getLatestPrices());
    } catch {}

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      this.subscribers.delete(callback);
      this.refCount = Math.max(0, this.refCount - 1);
      if (this.refCount === 0 && this.statusListeners.size === 0) {
        this.teardownSubscriptions();
      }
    };
  }

  onStatusChange(callback: (status: LiveFeedStatusSnapshot) => void): () => void {
    this.statusListeners.add(callback);
    try {
      callback(this.getStatusSnapshot());
    } catch {}
    return () => {
      this.statusListeners.delete(callback);
      if (this.refCount === 0 && this.statusListeners.size === 0) {
        this.teardownSubscriptions();
      }
    };
  }

  private teardownSubscriptions(): void {
    this.started = false;
    if (this.unsubSignalRTicks) {
      this.unsubSignalRTicks();
      this.unsubSignalRTicks = null;
    }
    if (this.unsubSignalRCandles) {
      this.unsubSignalRCandles();
      this.unsubSignalRCandles = null;
    }
    if (this.unsubSignalRState) {
      this.unsubSignalRState();
      this.unsubSignalRState = null;
    }
    if (this.unsubDerivPrices) {
      this.unsubDerivPrices();
      this.unsubDerivPrices = null;
    }
    if (this.unsubDerivStatus) {
      this.unsubDerivStatus();
      this.unsubDerivStatus = null;
    }
    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
      this.recoveryInterval = null;
    }
    if (this.lastEmitTimer) {
      clearTimeout(this.lastEmitTimer);
      this.lastEmitTimer = null;
    }
  }
}

export const biquoteLiveFeed = new BiQuoteLiveFeedOrchestrator();

// Re-export map keys sanity helper for diagnostics
export const BIQUOTE_WATCHLIST_COUNT = Object.values(BIQUOTE_INSTRUMENT_MAP).filter(
  (m) => m.supportsBiQuote
).length;
