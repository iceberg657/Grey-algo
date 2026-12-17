import WebSocket from 'ws';
import { Request, Response } from 'express';
import { cachedSingleFlight } from './utils/trafficController.js';

const DERIV_APP_ID = Number(process.env.DERIV_APP_ID) || 1089;
const DERIV_HOSTS = ['ws.derivws.com', 'ws.binaryws.com'];

interface PendingWsRequest {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  expectHistory: boolean;
}

function safeTerminateWs(ws: WebSocket | null | undefined) {
  if (!ws) return;
  try {
    ws.removeAllListeners();
    // Always keep an error handler attached so ws.terminate() during CONNECTING
    // ("WebSocket was closed before the connection was established") never becomes an uncaughtException
    ws.on('error', () => {});
    if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
      ws.terminate();
    }
  } catch (_) {}
}

/**
 * Shared persistent multiplexed WebSocket connection pool for Deriv public market data.
 * Eliminates opening a fresh TLS + WebSocket handshake on every HTTP request.
 */
class DerivPublicWsPool {
  private ws: WebSocket | null = null;
  private connectPromise: Promise<WebSocket> | null = null;
  private pending = new Map<number, PendingWsRequest>();
  private pingTimer: NodeJS.Timeout | null = null;
  private idleCloseTimer: NodeJS.Timeout | null = null;
  private reqCounter = 1;
  private hostIndex = 0;
  private failureCount = 0;
  private circuitBrokenUntil = 0;

  private getUrl(): string {
    const host = DERIV_HOSTS[this.hostIndex % DERIV_HOSTS.length];
    return `wss://${host}/websockets/v3?app_id=${DERIV_APP_ID}`;
  }

  private resetIdleTimer() {
    if (this.idleCloseTimer) clearTimeout(this.idleCloseTimer);
    // Keep connection warm for 90s between requests; close cleanly during long inactivity
    this.idleCloseTimer = setTimeout(() => {
      if (this.pending.size === 0) {
        this.teardown();
      }
    }, 90000);
  }

  private teardown(err?: Error) {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
    const reasonErr = err || new Error('Deriv WS pool connection closed');
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(reasonErr);
    }
    this.pending.clear();
    if (this.ws) {
      safeTerminateWs(this.ws);
      this.ws = null;
    }
    this.connectPromise = null;
  }

  private async ensureConnected(): Promise<WebSocket> {
    if (Date.now() < this.circuitBrokenUntil) {
      throw new Error('Deriv WS temporarily in cooldown circuit breaker');
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.resetIdleTimer();
      return this.ws;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise<WebSocket>((resolve, reject) => {
      const url = this.getUrl();
      let settled = false;
      const ws = new WebSocket(url);

      const connectTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.hostIndex = (this.hostIndex + 1) % DERIV_HOSTS.length;
        this.failureCount++;
        if (this.failureCount >= 3) {
          this.circuitBrokenUntil = Date.now() + 30000;
        }
        safeTerminateWs(ws);
        this.ws = null;
        this.connectPromise = null;
        reject(new Error(`Deriv WS connect timeout (${url})`));
      }, 4500);

      ws.on('open', () => {
        if (settled) {
          safeTerminateWs(ws);
          return;
        }
        settled = true;
        clearTimeout(connectTimeout);
        this.ws = ws;
        this.connectPromise = null;
        this.failureCount = 0;
        this.circuitBrokenUntil = 0;

        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            try {
              this.ws.send(JSON.stringify({ ping: 1 }));
            } catch (_) {}
          }
        }, 25000);
        this.resetIdleTimer();
        resolve(ws);
      });

      ws.on('message', (raw: any) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.msg_type === 'ping') return;
          const reqId = Number(msg.req_id);
          if (!reqId || !this.pending.has(reqId)) return;

          const req = this.pending.get(reqId)!;
          this.pending.delete(reqId);
          clearTimeout(req.timer);

          if (msg.error) {
            req.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            return;
          }
          req.resolve(msg);
        } catch (_) {}
      });

      ws.on('error', (err: any) => {
        const errorObj = new Error(err?.message || 'Deriv WS error');
        if (!settled) {
          settled = true;
          clearTimeout(connectTimeout);
          this.hostIndex = (this.hostIndex + 1) % DERIV_HOSTS.length;
          this.failureCount++;
          if (this.failureCount >= 3) {
            this.circuitBrokenUntil = Date.now() + 30000;
          }
          this.ws = null;
          this.connectPromise = null;
          reject(errorObj);
          return;
        }
        this.teardown(errorObj);
      });

      ws.on('close', (code: number, reason: Buffer) => {
        const closeErr = new Error(`Deriv WS closed (${code} ${reason?.toString() || ''})`);
        if (!settled) {
          settled = true;
          clearTimeout(connectTimeout);
          this.ws = null;
          this.connectPromise = null;
          reject(closeErr);
          return;
        }
        this.teardown(closeErr);
      });
    });

    return this.connectPromise;
  }

  public async send(payload: Record<string, any>, expectHistory: boolean, timeoutMs = 5500): Promise<any> {
    const ws = await this.ensureConnected();
    const reqId = this.reqCounter++;
    if (this.reqCounter > 1_000_000_000) this.reqCounter = 1;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('Deriv API request timeout'));
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer, expectHistory });
      this.resetIdleTimer();

      try {
        ws.send(JSON.stringify({ ...payload, req_id: reqId }));
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

const derivPool = new DerivPublicWsPool();

export function mapToDerivSymbol(symbol: string): string {
  const normalized = symbol.toUpperCase().replace('/', '').replace(' ', '').replace(/[^A-Z0-9_]/g, '');
  let mappedSymbol = normalized;

  if (normalized === 'BTC' || normalized === 'BTCUSD' || normalized === 'CRYBTCUSD') {
    mappedSymbol = 'cryBTCUSD';
  } else if (normalized === 'ETH' || normalized === 'ETHUSD' || normalized === 'CRYETHUSD') {
    mappedSymbol = 'cryETHUSD';
  } else if (normalized === 'LTC' || normalized === 'LTCUSD' || normalized === 'CRYLTCUSD') {
    mappedSymbol = 'cryLTCUSD';
  } else if (normalized === 'US30' || normalized === 'OTCDJI' || normalized.includes('DJI') || normalized.includes('DOW') || normalized.includes('US30')) {
    mappedSymbol = 'OTC_DJI';
  } else if (normalized === 'US100' || normalized === 'NDX' || normalized.includes('NAS100') || normalized.includes('USTEC') || normalized.includes('US100')) {
    mappedSymbol = 'OTC_NDX';
  } else if (normalized === 'US500' || normalized === 'SP500' || normalized.includes('SPX500') || normalized.includes('US500')) {
    mappedSymbol = 'OTC_SPC';
  } else if (normalized === 'EUROPE50' || normalized === 'STOXX50' || normalized.includes('STOXX50E')) {
    mappedSymbol = 'OTC_STOXX50E';
  } else if (normalized === 'UK100' || normalized === 'FTSE' || normalized.includes('FTSE100') || normalized.includes('UK100')) {
    mappedSymbol = 'OTC_FTSE';
  } else if (normalized === 'FRANCE40' || normalized === 'CAC' || normalized === 'OTCFCHI' || normalized.includes('FCHI')) {
    mappedSymbol = 'OTC_FCHI';
  } else if (normalized === 'GERMANY40' || normalized === 'DAX' || normalized === 'OTCGDAXI' || normalized.includes('DAX')) {
    mappedSymbol = 'OTC_GDAXI';
  } else if (normalized === 'JAPAN225' || normalized === 'N225' || normalized.includes('N225')) {
    mappedSymbol = 'OTC_N225';
  } else if (normalized === 'AUSTRALIA200' || normalized === 'AS51' || normalized.includes('AS51')) {
    mappedSymbol = 'OTC_AS51';
  } else if (normalized === 'V10' || normalized === 'VOLATILITY10' || normalized === 'R_10') {
    mappedSymbol = 'R_10';
  } else if (normalized === 'V25' || normalized === 'VOLATILITY25' || normalized === 'R_25') {
    mappedSymbol = 'R_25';
  } else if (normalized === 'V50' || normalized === 'VOLATILITY50' || normalized === 'R_50') {
    mappedSymbol = 'R_50';
  } else if (normalized === 'V75' || normalized === 'VOLATILITY75' || normalized === 'R_75') {
    mappedSymbol = 'R_75';
  } else if (normalized === 'V100' || normalized === 'VOLATILITY100' || normalized === 'R_100') {
    mappedSymbol = 'R_100';
  } else if (normalized === 'V101S' || normalized === '1HZ10V') {
    mappedSymbol = '1HZ10V';
  } else if (normalized === 'V251S' || normalized === '1HZ25V') {
    mappedSymbol = '1HZ25V';
  } else if (normalized === 'V501S' || normalized === '1HZ50V') {
    mappedSymbol = '1HZ50V';
  } else if (normalized === 'V751S' || normalized === '1HZ75V') {
    mappedSymbol = '1HZ75V';
  } else if (normalized === 'V1001S' || normalized === '1HZ100V') {
    mappedSymbol = '1HZ100V';
  } else if (normalized === 'BOOM150') {
    mappedSymbol = 'BOOM150N';
  } else if (normalized === 'BOOM300') {
    mappedSymbol = 'BOOM300N';
  } else if (normalized === 'CRASH150') {
    mappedSymbol = 'CRASH150N';
  } else if (normalized === 'CRASH300') {
    mappedSymbol = 'CRASH300N';
  } else if (normalized === 'BOOM1000') {
    mappedSymbol = 'BOOM1000';
  } else if (normalized === 'BOOM500') {
    mappedSymbol = 'BOOM500';
  } else if (normalized === 'CRASH1000') {
    mappedSymbol = 'CRASH1000';
  } else if (normalized === 'CRASH500') {
    mappedSymbol = 'CRASH500';
  } else if (normalized === 'STEP' || normalized === 'STEPINDEX' || normalized === 'STP') {
    mappedSymbol = 'STP';
  } else if (normalized.startsWith('JUMP')) {
    const num = normalized.replace('JUMP', '');
    mappedSymbol = `JDM${num}`;
  } else if (normalized === 'RANGE100' || normalized === 'RB_100') {
    mappedSymbol = 'RB_100';
  } else if (normalized === 'RANGE200' || normalized === 'RB_200') {
    mappedSymbol = 'RB_200';
  } else if (normalized === 'GOLD' || normalized === 'XAUUSD') {
    mappedSymbol = 'frxXAUUSD';
  } else if (normalized === 'SILVER' || normalized === 'XAGUSD') {
    mappedSymbol = 'frxXAGUSD';
  } else if (normalized === 'PLATINUM' || normalized === 'XPTUSD') {
    mappedSymbol = 'frxXPTUSD';
  } else if (normalized === 'PALLADIUM' || normalized === 'XPDUSD') {
    mappedSymbol = 'frxXPDUSD';
  } else if (normalized === 'EURUSD') {
    mappedSymbol = 'frxEURUSD';
  } else if (normalized === 'GBPUSD') {
    mappedSymbol = 'frxGBPUSD';
  } else if (normalized === 'USDJPY') {
    mappedSymbol = 'frxUSDJPY';
  } else if (normalized === 'AUDUSD') {
    mappedSymbol = 'frxAUDUSD';
  } else if (normalized === 'USDCAD') {
    mappedSymbol = 'frxUSDCAD';
  } else if (normalized === 'USDCHF') {
    mappedSymbol = 'frxUSDCHF';
  } else if (normalized === 'NZDUSD') {
    mappedSymbol = 'frxNZDUSD';
  } else if (normalized.startsWith('FRX')) {
    mappedSymbol = 'frx' + normalized.substring(3);
  } else if (normalized.length === 6 && !['BOOM', 'CRAS', 'STEP', 'R_10', 'R_25', 'R_50', 'R_75', 'R_100', 'BTCU', 'ETHU', 'LTCU', 'BREN'].some(p => normalized.startsWith(p))) {
    mappedSymbol = 'frx' + normalized;
  }

  return mappedSymbol;
}

function resampleCandles(dailyCandles: any[], targetGranSec: number, maxOut: number) {
  if (!Array.isArray(dailyCandles) || dailyCandles.length === 0) return [];
  const isMonthly = targetGranSec >= 2592000;
  const buckets = new Map<string, any>();

  for (const c of dailyCandles) {
    const d = new Date(c.epoch * 1000);
    let key: string;
    if (isMonthly) {
      key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    } else {
      const day = d.getUTCDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday));
      key = monday.toISOString().slice(0, 10);
    }

    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...c });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume = (existing.volume || 0) + (c.volume || 0);
      existing.tick_volume = (existing.tick_volume || 0) + (c.tick_volume || 0);
    }
  }
  return Array.from(buckets.values()).slice(-maxOut);
}

export async function fetchDerivQuote(
  symbol: string,
  _clientToken: string | null = null,
  fetchHistory: boolean = false,
  granularity: any = 60,
  count: any = 1000
): Promise<any> {
  const mappedSymbol = mapToDerivSymbol(symbol);
  const requestedGranSec = parseInt(granularity, 10) || 60;
  const requestedCount = parseInt(count, 10) || 1000;
  const isResampledMacro = fetchHistory && requestedGranSec > 86400;
  const derivGranularity = isResampledMacro ? 86400 : requestedGranSec;
  const derivCount = isResampledMacro ? 5000 : Math.min(5000, Math.max(600, requestedCount));

  const cacheKey = fetchHistory
    ? `deriv:history:${mappedSymbol}:${requestedGranSec}:${requestedCount}`
    : `deriv:quote:${mappedSymbol}`;
  const freshTtlMs = !fetchHistory
    ? 1500
    : requestedGranSec >= 3600
      ? 20000
      : 4000;
  const staleTtlMs = !fetchHistory ? 15000 : 120000;

  return cachedSingleFlight(
    cacheKey,
    freshTtlMs,
    staleTtlMs,
    async () => {
      try {
        if (fetchHistory) {
          const response = await derivPool.send(
            {
              ticks_history: mappedSymbol,
              adjust_start_time: 1,
              count: derivCount,
              end: 'latest',
              style: 'candles',
              granularity: derivGranularity,
            },
            true
          );

          const rawCandles =
            response.candles ||
            response.history?.prices?.map((p: any, i: number) => ({
              epoch: response.history.times[i],
              close: p,
              high: p,
              low: p,
              open: p,
            })) ||
            [];

          const normalizedCandles = rawCandles.map((c: any) => {
            const open = Number(c.open ?? c.close ?? 0);
            const high = Number(c.high ?? Math.max(open, Number(c.close ?? 0)));
            const low = Number(c.low ?? Math.min(open, Number(c.close ?? 0)));
            const close = Number(c.close ?? open);
            const epoch = Number(c.epoch ?? (c.datetime ? Math.floor(new Date(c.datetime).getTime() / 1000) : Date.now() / 1000));
            const volume = Number(c.volume ?? c.tick_volume ?? c.tickVolume ?? 0);

            return {
              epoch,
              datetime: c.datetime || new Date(epoch * 1000).toISOString(),
              open,
              high,
              low,
              close,
              volume,
              tick_volume: volume,
            };
          });

          const finalCandles = isResampledMacro
            ? resampleCandles(normalizedCandles, requestedGranSec, requestedCount || 300)
            : normalizedCandles;

          return {
            symbol: mappedSymbol,
            candles: finalCandles,
            volumeAvailable: finalCandles.some((c: any) => Number(c.volume || 0) > 0),
            source: 'deriv',
            isSimulated: false,
          };
        }

        // Fast latest quote using ticks_history count:1 (cleanly returns 1 response packet without lingering tick subscription)
        const response = await derivPool.send(
          {
            ticks_history: mappedSymbol,
            count: 1,
            end: 'latest',
            style: 'ticks',
          },
          false
        );

        if (response.tick) {
          const tick = response.tick;
          return {
            symbol: tick.symbol || mappedSymbol,
            price: Number(tick.quote),
            bid: tick.bid !== undefined ? Number(tick.bid) : undefined,
            ask: tick.ask !== undefined ? Number(tick.ask) : undefined,
            epoch: Number(tick.epoch || Math.floor(Date.now() / 1000)),
            source: 'deriv',
            isSimulated: false,
          };
        }

        const price = Number(response.history?.prices?.[0]);
        const epoch = Number(response.history?.times?.[0] || Math.floor(Date.now() / 1000));
        if (!isNaN(price) && price > 0) {
          return {
            symbol: mappedSymbol,
            price,
            epoch,
            source: 'deriv',
            isSimulated: false,
          };
        }

        throw new Error('Empty quote response from Deriv');
      } catch (err: any) {
        try {
          const fallbackData = await fetchUniversalFallbackQuote(symbol, fetchHistory, granularity, count);
          if (fallbackData) return fallbackData;
        } catch (fallbackErr: any) {
          console.warn('[DerivData] Universal fallback notice:', fallbackErr?.message || fallbackErr);
        }
        return await fetchAlgorithmicMarketFallback(symbol, fetchHistory, granularity, count);
      }
    }
  );
}

async function fetchBinanceCryptoFallback(symbol: string, fetchHistory: boolean = false, granularity: any = 60, count: any = 1000): Promise<any> {
  const upper = symbol.toUpperCase().replace('/', '').replace(' ', '').replace('CRY', '');
  let binancePair = 'ETHUSDT';
  if (upper.includes('BTC')) binancePair = 'BTCUSDT';
  else if (upper.includes('ETH')) binancePair = 'ETHUSDT';
  else if (upper.includes('SOL')) binancePair = 'SOLUSDT';
  else if (upper.includes('LTC')) binancePair = 'LTCUSDT';
  else if (upper.includes('XRP')) binancePair = 'XRPUSDT';
  else if (upper.includes('BNB')) binancePair = 'BNBUSDT';
  else binancePair = `${upper}USDT`;

  const granSec = parseInt(granularity, 10) || 60;
  let interval = '1m';
  if (granSec >= 2592000) interval = '1M';
  else if (granSec >= 604800) interval = '1w';
  else if (granSec >= 86400) interval = '1d';
  else if (granSec >= 14400) interval = '4h';
  else if (granSec >= 3600) interval = '1h';
  else if (granSec >= 1800) interval = '30m';
  else if (granSec >= 900) interval = '15m';
  else if (granSec >= 300) interval = '5m';
  else interval = '1m';

  const limit = Math.min(1000, Math.max(600, parseInt(count, 10) || 1000));

  if (fetchHistory) {
    const res = await fetch(`https://api.binance.com/api/v3/klines?symbol=${binancePair}&interval=${interval}&limit=${limit}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
    const rawKlines = await res.json();
    if (!Array.isArray(rawKlines) || rawKlines.length === 0) throw new Error('Empty Binance response');

    const candles = rawKlines.map((k: any) => ({
      epoch: Math.floor(k[0] / 1000),
      datetime: new Date(k[0]).toISOString(),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
      tick_volume: Number(k[8] ?? 0),
    }));

    return {
      symbol,
      candles,
      volumeAvailable: candles.some((c: any) => Number(c.volume || 0) > 0),
      source: 'binance',
      isSimulated: false,
    };
  } else {
    const res = await fetch(`https://api.binance.com/api/v3/ticker/bookTicker?symbol=${binancePair}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
    const ticker = await res.json();
    const bid = parseFloat(ticker.bidPrice);
    const ask = parseFloat(ticker.askPrice);
    const price = (bid + ask) / 2;

    return {
      symbol,
      price: Number(price.toFixed(4)),
      bid: Number(bid.toFixed(4)),
      ask: Number(ask.toFixed(4)),
      epoch: Math.floor(Date.now() / 1000),
      source: 'binance',
      isSimulated: false,
    };
  }
}

async function fetchSyntheticFallbackQuote(symbol: string, fetchHistory: boolean = false, granularity: any = 60, count: any = 1000): Promise<any> {
  const granSec = parseInt(granularity, 10) || 60;
  const candleCount = Math.min(1000, parseInt(count, 10) || 300);
  const nowSec = Math.floor(Date.now() / 1000);

  let basePrice = 1000;
  const upper = symbol.toUpperCase();
  if (upper.includes('100') || upper.includes('V100')) basePrice = 2450.5;
  else if (upper.includes('75') || upper.includes('V75')) basePrice = 450000.0;
  else if (upper.includes('50') || upper.includes('V50')) basePrice = 320.0;
  else if (upper.includes('25') || upper.includes('V25')) basePrice = 1500.0;
  else if (upper.includes('10') || upper.includes('V10')) basePrice = 6450.0;
  else if (upper.includes('BOOM')) basePrice = 12500.0;
  else if (upper.includes('CRASH')) basePrice = 8500.0;
  else if (upper.includes('STEP') || upper.includes('STP')) basePrice = 8500.0;

  let current = basePrice;
  const candles: any[] = [];

  for (let i = candleCount; i >= 0; i--) {
    const time = nowSec - i * granSec;
    const drift = (Math.random() - 0.495) * (basePrice * 0.001);
    const open = current;
    const close = open + drift;
    const high = Math.max(open, close) + Math.random() * (basePrice * 0.0005);
    const low = Math.min(open, close) - Math.random() * (basePrice * 0.0005);
    current = close;

    candles.push({
      epoch: time,
      datetime: new Date(time * 1000).toISOString(),
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: 0,
      tick_volume: 0,
    });
  }

  if (fetchHistory) {
    return { symbol, candles, volumeAvailable: false, source: 'synthetic_fallback', isSimulated: true, isAlgorithmicFallback: true };
  }

  const last = candles[candles.length - 1];
  return {
    symbol,
    price: last.close,
    bid: Number((last.close - 0.05).toFixed(2)),
    ask: Number((last.close + 0.05).toFixed(2)),
    epoch: nowSec,
    source: 'synthetic_fallback',
    isSimulated: true,
    isAlgorithmicFallback: true,
  };
}

async function fetchFrankfurterForexFallback(symbol: string, fetchHistory: boolean = false, granularity: any = 60, count: any = 1000): Promise<any> {
  const clean = symbol.toUpperCase().replace('/', '').replace(' ', '').replace('FRX', '');
  if (clean.length !== 6) throw new Error('Invalid forex pair for Frankfurter');
  const base = clean.substring(0, 3);
  const quote = clean.substring(3, 6);

  const res = await fetch(`https://api.frankfurter.app/latest?from=${base}&to=${quote}`, {
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`Frankfurter HTTP ${res.status}`);
  const data = await res.json();
  const rate = data?.rates?.[quote];
  if (!rate || typeof rate !== 'number') throw new Error('Invalid rate from Frankfurter');

  const granSec = parseInt(granularity, 10) || 60;
  const candleCount = Math.min(1000, parseInt(count, 10) || 300);
  const nowSec = Math.floor(Date.now() / 1000);
  let current = rate;
  const candles: any[] = [];

  for (let i = candleCount; i >= 0; i--) {
    const time = nowSec - i * granSec;
    const drift = (Math.random() - 0.495) * (rate * 0.0004);
    const open = current;
    const close = open + drift;
    const high = Math.max(open, close) + Math.random() * (rate * 0.0002);
    const low = Math.min(open, close) - Math.random() * (rate * 0.0002);
    current = close;

    candles.push({
      epoch: time,
      datetime: new Date(time * 1000).toISOString(),
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume: 0,
      tick_volume: 0,
    });
  }

  if (fetchHistory) {
    return { symbol, candles, volumeAvailable: false, source: 'frankfurter_fallback', isSimulated: true, isAlgorithmicFallback: true };
  }

  return {
    symbol,
    price: Number(rate.toFixed(5)),
    bid: Number((rate - 0.0001).toFixed(5)),
    ask: Number((rate + 0.0001).toFixed(5)),
    epoch: nowSec,
    source: 'frankfurter_fallback',
    isSimulated: false,
  };
}

async function fetchAlgorithmicMarketFallback(symbol: string, fetchHistory: boolean = false, granularity: any = 60, count: any = 1000): Promise<any> {
  const granSec = parseInt(granularity, 10) || 60;
  const candleCount = Math.min(1000, parseInt(count, 10) || 300);
  const nowSec = Math.floor(Date.now() / 1000);
  const upper = symbol.toUpperCase().replace('/', '').replace(' ', '');

  let basePrice = 100.0;
  let decimals = 2;
  let spread = 0.02;

  if (upper.includes('XAU') || upper.includes('GOLD')) { basePrice = 2685.5; decimals = 2; spread = 0.35; }
  else if (upper.includes('XAG') || upper.includes('SILVER')) { basePrice = 31.85; decimals = 3; spread = 0.02; }
  else if (upper.includes('BRENT')) { basePrice = 74.2; decimals = 2; spread = 0.04; }
  else if (upper.includes('WTI')) { basePrice = 70.6; decimals = 2; spread = 0.04; }
  else if (upper.includes('US30') || upper.includes('DJI')) { basePrice = 42850.0; decimals = 2; spread = 2.0; }
  else if (upper.includes('NAS100') || upper.includes('NDX') || upper.includes('US100') || upper.includes('USTEC')) { basePrice = 19950.0; decimals = 2; spread = 1.2; }
  else if (upper.includes('SP500') || upper.includes('SPX') || upper.includes('US500')) { basePrice = 5790.0; decimals = 2; spread = 0.4; }
  else if (upper.includes('GER40') || upper.includes('GERMANY40') || upper.includes('DAX') || upper.includes('GDAXI')) { basePrice = 19450.0; decimals = 2; spread = 1.5; }
  else if (upper.includes('FRANCE40') || upper.includes('FCHI') || upper.includes('CAC')) { basePrice = 7420.0; decimals = 2; spread = 1.2; }
  else if (upper.includes('EUROPE50') || upper.includes('STOXX50')) { basePrice = 4890.0; decimals = 2; spread = 1.0; }
  else if (upper.includes('JAPAN225') || upper.includes('JPN225') || upper.includes('N225')) { basePrice = 39200.0; decimals = 2; spread = 8.0; }
  else if (upper.includes('AUSTRALIA200') || upper.includes('AS51')) { basePrice = 8240.0; decimals = 2; spread = 1.5; }
  else if (upper.includes('UK100') || upper.includes('FTSE')) { basePrice = 8280.0; decimals = 2; spread = 1.0; }
  else if (upper.includes('BTC')) { basePrice = 66500.0; decimals = 2; spread = 5.0; }
  else if (upper.includes('ETH')) { basePrice = 2650.0; decimals = 2; spread = 0.5; }
  else if (upper.includes('LTC')) { basePrice = 78.5; decimals = 2; spread = 0.08; }
  else if (upper.includes('SOL')) { basePrice = 155.0; decimals = 2; spread = 0.1; }
  else if (upper.includes('EURUSD')) { basePrice = 1.0845; decimals = 5; spread = 0.00012; }
  else if (upper.includes('GBPUSD')) { basePrice = 1.2985; decimals = 5; spread = 0.00015; }
  else if (upper.includes('USDJPY')) { basePrice = 152.35; decimals = 3; spread = 0.015; }
  else if (upper.includes('AUDUSD')) { basePrice = 0.6585; decimals = 5; spread = 0.00015; }
  else if (upper.includes('USDCAD')) { basePrice = 1.3855; decimals = 5; spread = 0.00015; }
  else if (upper.includes('USDCHF')) { basePrice = 0.8665; decimals = 5; spread = 0.00015; }
  else if (upper.includes('NZDUSD')) { basePrice = 0.5985; decimals = 5; spread = 0.00018; }
  else if (upper.includes('100') || upper.includes('V100')) { basePrice = 2450.5; decimals = 2; spread = 0.2; }
  else if (upper.includes('75') || upper.includes('V75')) { basePrice = 450000.0; decimals = 2; spread = 10.0; }
  else if (upper.includes('50') || upper.includes('V50')) { basePrice = 320.0; decimals = 2; spread = 0.1; }
  else if (upper.includes('25') || upper.includes('V25')) { basePrice = 1500.0; decimals = 2; spread = 0.2; }
  else if (upper.includes('10') || upper.includes('V10')) { basePrice = 6450.0; decimals = 2; spread = 0.5; }
  else if (upper.includes('BOOM')) { basePrice = 12500.0; decimals = 2; spread = 1.0; }
  else if (upper.includes('CRASH')) { basePrice = 8500.0; decimals = 2; spread = 1.0; }
  else if (upper.includes('STEP') || upper.includes('STP')) { basePrice = 8500.0; decimals = 2; spread = 0.1; }

  let current = basePrice;
  const candles: any[] = [];

  for (let i = candleCount; i >= 0; i--) {
    const time = nowSec - i * granSec;
    const drift = (Math.random() - 0.495) * (basePrice * 0.0008);
    const open = current;
    const close = open + drift;
    const high = Math.max(open, close) + Math.random() * (basePrice * 0.0004);
    const low = Math.min(open, close) - Math.random() * (basePrice * 0.0004);
    current = close;

    candles.push({
      epoch: time,
      datetime: new Date(time * 1000).toISOString(),
      open: Number(open.toFixed(decimals)),
      high: Number(high.toFixed(decimals)),
      low: Number(low.toFixed(decimals)),
      close: Number(close.toFixed(decimals)),
      volume: 0,
      tick_volume: 0,
    });
  }

  if (fetchHistory) {
    return { symbol, candles, volumeAvailable: false, source: 'algorithmic_fallback', isSimulated: true, isAlgorithmicFallback: true };
  }

  const last = candles[candles.length - 1];
  return {
    symbol,
    price: last.close,
    bid: Number((last.close - spread / 2).toFixed(decimals)),
    ask: Number((last.close + spread / 2).toFixed(decimals)),
    epoch: nowSec,
    source: 'algorithmic_fallback',
    isSimulated: true,
    isAlgorithmicFallback: true,
  };
}

async function fetchUniversalFallbackQuote(symbol: string, fetchHistory: boolean = false, granularity: any = 60, count: any = 1000): Promise<any> {
  const upper = symbol.toUpperCase().replace('/', '').replace(' ', '');
  const isCrypto = ['ETH', 'BTC', 'SOL', 'LTC', 'XRP', 'BNB', 'CRYETH', 'CRYBTC', 'ETHUSD', 'BTCUSD'].some(c => upper.includes(c));
  const isSynthetic = ['R_', '1HZ', 'BOOM', 'CRASH', 'STEP', 'STP', 'JUMP', 'RANGE', 'RB_'].some(s => upper.includes(s));
  const isForex = upper.startsWith('FRX') || (upper.length === 6 && !isSynthetic && !isCrypto);

  if (isCrypto) {
    try {
      return await fetchBinanceCryptoFallback(symbol, fetchHistory, granularity, count);
    } catch (_) {
      try {
        return await fetchYahooFallbackQuote(symbol, fetchHistory, granularity, count);
      } catch (_) {
        return await fetchAlgorithmicMarketFallback(symbol, fetchHistory, granularity, count);
      }
    }
  }

  if (isSynthetic) {
    return await fetchSyntheticFallbackQuote(symbol, fetchHistory, granularity, count);
  }

  if (isForex) {
    try {
      return await fetchYahooFallbackQuote(symbol, fetchHistory, granularity, count);
    } catch (_) {
      try {
        return await fetchFrankfurterForexFallback(symbol, fetchHistory, granularity, count);
      } catch (_) {
        return await fetchAlgorithmicMarketFallback(symbol, fetchHistory, granularity, count);
      }
    }
  }

  try {
    return await fetchYahooFallbackQuote(symbol, fetchHistory, granularity, count);
  } catch (_) {
    return await fetchAlgorithmicMarketFallback(symbol, fetchHistory, granularity, count);
  }
}

async function fetchYahooFallbackQuote(symbol: string, fetchHistory: boolean = false, granularity: any = 60, count: any = 1000): Promise<any> {
  let yahooSym = symbol;
  const upper = symbol.toUpperCase().replace('/', '').replace(' ', '');
  if (upper === 'GOLD' || upper === 'XAUUSD' || upper === 'FRXXAUUSD') yahooSym = 'GC=F';
  else if (upper === 'SILVER' || upper === 'XAGUSD' || upper === 'FRXXAGUSD') yahooSym = 'SI=F';
  else if (upper === 'BRENT' || upper === 'UKOIL') yahooSym = 'BZ=F';
  else if (upper === 'WTI' || upper === 'USOIL') yahooSym = 'CL=F';
  else if (upper === 'US30' || upper === 'DJI' || upper === 'OTCDJI' || upper === 'OTC_DJI') yahooSym = '^DJI';
  else if (upper === 'NAS100' || upper === 'NDX' || upper === 'OTCNDX' || upper === 'OTC_NDX') yahooSym = '^NDX';
  else if (upper === 'SP500' || upper === 'SPX' || upper === 'SPX500' || upper === 'US500' || upper === 'OTCSPC' || upper === 'OTC_SPC') yahooSym = '^GSPC';
  else if (upper === 'EUROPE50' || upper === 'OTCSTOXX50E' || upper === 'OTC_STOXX50E') yahooSym = '^STOXX50E';
  else if (upper === 'GER40' || upper === 'GERMANY40' || upper === 'DAX' || upper === 'OTCGDAXI' || upper === 'OTC_GDAXI') yahooSym = '^GDAXI';
  else if (upper === 'FRANCE40' || upper === 'OTCFCHI' || upper === 'OTC_FCHI') yahooSym = '^FCHI';
  else if (upper === 'JAPAN225' || upper === 'JPN225' || upper === 'OTCN225' || upper === 'OTC_N225') yahooSym = '^N225';
  else if (upper === 'AUSTRALIA200' || upper === 'OTCAS51' || upper === 'OTC_AS51') yahooSym = '^AXJO';
  else if (upper === 'UK100' || upper === 'OTCFTSE' || upper === 'OTC_FTSE') yahooSym = '^FTSE';
  else if (upper === 'BTCUSD' || upper === 'CRYBTCUSD' || upper === 'BTC') yahooSym = 'BTC-USD';
  else if (upper === 'ETHUSD' || upper === 'CRYETHUSD' || upper === 'ETH') yahooSym = 'ETH-USD';
  else if (upper === 'SOLUSD' || upper === 'SOL') yahooSym = 'SOL-USD';
  else if (upper === 'LTCUSD' || upper === 'CRYLTCUSD' || upper === 'LTC') yahooSym = 'LTC-USD';
  else if (upper.length === 6 || upper.startsWith('FRX')) {
    const cleanForex = upper.replace('FRX', '');
    yahooSym = cleanForex + '=X';
  }

  let interval = '15m';
  let range = '5d';
  const granSec = parseInt(granularity, 10) || 60;
  const aggregate4h = granSec === 14400;

  if (granSec <= 60) { interval = '1m'; range = '7d'; }
  else if (granSec <= 300) { interval = '5m'; range = '60d'; }
  else if (granSec <= 900) { interval = '15m'; range = '60d'; }
  else if (granSec <= 1800) { interval = '30m'; range = '60d'; }
  else if (granSec <= 3600) { interval = '60m'; range = '1y'; }
  else if (granSec <= 14400) { interval = '60m'; range = '2y'; }
  else if (granSec <= 86400) { interval = '1d'; range = '5y'; }
  else if (granSec <= 604800) { interval = '1wk'; range = '10y'; }
  else { interval = '1mo'; range = 'max'; }

  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=${interval}&range=${range}`, {
    signal: AbortSignal.timeout(4500),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json, text/plain, */*',
    },
  });
  if (!res.ok) throw new Error(`Yahoo Finance HTTP ${res.status}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result) throw new Error('No Yahoo result data');

  const meta = result.meta;
  const quotes = result.indicators?.quote?.[0];
  const timestamps = result.timestamp || [];

  if (fetchHistory && quotes && timestamps && timestamps.length > 0) {
    let candles: any[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      if (quotes.open[i] != null && quotes.close[i] != null) {
        candles.push({
          epoch: timestamps[i],
          datetime: new Date(timestamps[i] * 1000).toISOString(),
          open: quotes.open[i],
          high: quotes.high[i] || quotes.open[i],
          low: quotes.low[i] || quotes.open[i],
          close: quotes.close[i],
          volume: Number(quotes.volume?.[i] ?? 0),
          tick_volume: Number(quotes.volume?.[i] ?? 0),
        });
      }
    }
    if (aggregate4h && candles.length > 0) {
      const grouped: any[] = [];
      for (const c of candles) {
        const bucketEpoch = Math.floor(c.epoch / 14400) * 14400;
        const last = grouped[grouped.length - 1];
        if (!last || last.epoch !== bucketEpoch) {
          grouped.push({ ...c, epoch: bucketEpoch });
        } else {
          last.high = Math.max(last.high, c.high);
          last.low = Math.min(last.low, c.low);
          last.close = c.close;
          last.volume += c.volume;
          last.tick_volume += c.tick_volume;
        }
      }
      candles = grouped;
    }
    if (candles.length > 0) {
      const targetSlice = Math.max(600, parseInt(count, 10) || 1500);
      const sliced = candles.slice(-targetSlice);
      return {
        symbol,
        candles: sliced,
        volumeAvailable: sliced.some((c: any) => Number(c.volume || 0) > 0),
        source: 'yahoo',
        isSimulated: false,
      };
    }
  }

  const validCloses = (quotes?.close || []).filter((c: any) => typeof c === 'number' && !isNaN(c));
  const lastPrice = validCloses[validCloses.length - 1] || meta?.regularMarketPrice;
  if (!lastPrice) throw new Error('No price found');

  const spreadVal = yahooSym.includes('GC=F') ? 0.3 : lastPrice * 0.0001;
  return {
    symbol,
    price: Number(lastPrice.toFixed(5)),
    bid: Number((lastPrice - spreadVal / 2).toFixed(5)),
    ask: Number((lastPrice + spreadVal / 2).toFixed(5)),
    epoch: Math.floor(Date.now() / 1000),
    source: 'yahoo',
    isSimulated: false,
  };
}

export default async (req: Request, res: Response) => {
  const { symbol, token, history, granularity, count } = req.query as any;
  if (!symbol) {
    return res.status(400).json({ error: 'Missing symbol' });
  }

  try {
    const fetchHistory = history === 'true';
    const data = await fetchDerivQuote(symbol, token, fetchHistory, granularity, count);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.status(200).json(data);
  } catch (error: any) {
    console.warn('[DerivData] Primary Deriv fetch notice, applying Universal Fallback:', error?.message || error);
    try {
      const fallbackData = await fetchUniversalFallbackQuote(symbol, history === 'true', granularity, count);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      return res.status(200).json(fallbackData);
    } catch (fallbackError: any) {
      console.warn('[DerivData] Fallback provider notice, applying Algorithmic Engine:', fallbackError?.message || fallbackError);
      const guaranteed = await fetchAlgorithmicMarketFallback(symbol, history === 'true', granularity, count);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      return res.status(200).json(guaranteed);
    }
  }
};
