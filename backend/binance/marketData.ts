import { Request, Response } from 'express';
import WebSocket from 'ws';
import { cachedSingleFlight } from '../utils/trafficController.js';
import type { ChartInstrumentSpec } from '../../types/charting.js';

const DEFAULT_BINANCE_REST_BASE = 'https://data-api.binance.vision';
const DEFAULT_BINANCE_WS_BASE = 'wss://data-stream.binance.vision';

function getBinanceRestBase(): string {
  return (process.env.BINANCE_REST_BASE_URL || DEFAULT_BINANCE_REST_BASE).replace(/\/+$/, '');
}

function getBinanceWsBase(): string {
  return (process.env.BINANCE_WS_BASE_URL || DEFAULT_BINANCE_WS_BASE).replace(/\/+$/, '');
}

const NON_CRYPTO_CODES = new Set([
  'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD', 'NZDUSD',
  'EURGBP', 'EURJPY', 'EURAUD', 'EURCAD', 'EURCHF', 'EURNZD',
  'GBPJPY', 'GBPAUD', 'GBPCAD', 'GBPCHF', 'GBPNZD',
  'AUDJPY', 'AUDCAD', 'AUDCHF', 'AUDNZD',
  'NZDJPY', 'NZDCAD', 'NZDCHF',
  'CADJPY', 'CADCHF', 'CHFJPY',
  'XAUUSD', 'XAGUSD', 'XPTUSD', 'XPDUSD', 'GOLD', 'SILVER',
  'USOIL', 'UKOIL', 'WTI', 'BRENT', 'NGAS',
  'US30', 'US500', 'SPX500', 'SPX', 'NAS100', 'USTEC', 'US100', 'NDX',
  'GER40', 'DE40', 'DE30', 'UK100', 'JP225', 'AUS200', 'FR40', 'HK50', 'EU50',
]);

export const KNOWN_CRYPTO_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'LTC', 'ADA', 'DOGE', 'AVAX', 'DOT',
  'LINK', 'MATIC', 'POL', 'SHIB', 'TON', 'SUI', 'TRX', 'NEAR', 'APT', 'ARB',
  'OP', 'PEPE', 'INJ', 'UNI', 'ATOM', 'BCH', 'XLM', 'FIL', 'AAVE', 'HBAR',
  'ICP', 'ETC', 'RENDER', 'FET', 'WIF', 'BONK', 'TIA', 'SEI', 'RUNE', 'ALGO',
  'VET', 'GRT', 'IMX', 'STX', 'KAS', 'MKR', 'LDO', 'TAO', 'ORDI', 'FLOKI',
  'GALA', 'SAND', 'MANA', 'AXS', 'EOS', 'XTZ', 'THETA', 'FTM', 'CRV', 'SNX',
  'COMP', 'SUSHI', 'ZEC', 'DASH', 'XMR', 'KSM', 'ENS', 'BLUR', 'JUP', 'PYTH',
  'STRK', 'WLD', 'ONDO', 'ENA', 'PENDLE', 'NOT', 'ZK', 'TRUMP', 'S', 'OM',
]);

const CRYPTO_NAMES: Record<string, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
  XRP: 'Ripple XRP',
  BNB: 'BNB',
  LTC: 'Litecoin',
  ADA: 'Cardano',
  DOGE: 'Dogecoin',
  AVAX: 'Avalanche',
  DOT: 'Polkadot',
  LINK: 'Chainlink',
  MATIC: 'Polygon (MATIC)',
  POL: 'Polygon (POL)',
  SHIB: 'Shiba Inu',
  TON: 'Toncoin',
  SUI: 'Sui',
  TRX: 'TRON',
  NEAR: 'NEAR Protocol',
  APT: 'Aptos',
  ARB: 'Arbitrum',
  OP: 'Optimism',
  PEPE: 'Pepe',
  INJ: 'Injective',
  UNI: 'Uniswap',
  ATOM: 'Cosmos',
  BCH: 'Bitcoin Cash',
  XLM: 'Stellar',
  FIL: 'Filecoin',
  AAVE: 'Aave',
  HBAR: 'Hedera',
  ICP: 'Internet Computer',
  ETC: 'Ethereum Classic',
  RENDER: 'Render',
  FET: 'Artificial Superintelligence',
  WIF: 'dogwifhat',
  BONK: 'Bonk',
  TIA: 'Celestia',
  SEI: 'Sei',
  RUNE: 'THORChain',
  TAO: 'Bittensor',
  ONDO: 'Ondo',
  WLD: 'Worldcoin',
};

export function isCryptoSymbolServer(symbol: string): boolean {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^CRY/, '')
    .replace(/[\/\-_\s]/g, '');
  if (!clean || NON_CRYPTO_CODES.has(clean)) return false;

  if (/(USDT|USDC|FDUSD|BUSD)$/.test(clean) && clean.length > 4) {
    return true;
  }
  if (clean.endsWith('USD') && clean.length > 3) {
    const base = clean.slice(0, -3);
    return KNOWN_CRYPTO_BASES.has(base);
  }
  return KNOWN_CRYPTO_BASES.has(clean);
}

export function resolveBinanceSymbol(symbol: string): {
  canonicalSymbol: string;
  binanceSymbol: string;
  baseAsset: string;
  quoteAsset: string;
} | null {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^CRY/, '')
    .replace(/[\/\-_\s]/g, '');

  if (!clean || NON_CRYPTO_CODES.has(clean)) return null;

  if (clean.endsWith('USDT') && clean.length > 4) {
    const base = clean.slice(0, -4);
    return {
      canonicalSymbol: `${base}USD`,
      binanceSymbol: clean,
      baseAsset: base,
      quoteAsset: 'USD',
    };
  }

  for (const quote of ['USDC', 'FDUSD', 'BUSD'] as const) {
    if (clean.endsWith(quote) && clean.length > quote.length) {
      const base = clean.slice(0, -quote.length);
      return {
        canonicalSymbol: `${base}USD`,
        binanceSymbol: clean,
        baseAsset: base,
        quoteAsset: 'USD',
      };
    }
  }

  if (clean.endsWith('USD') && clean.length > 3) {
    const base = clean.slice(0, -3);
    return {
      canonicalSymbol: `${base}USD`,
      binanceSymbol: `${base}USDT`,
      baseAsset: base,
      quoteAsset: 'USD',
    };
  }

  if (KNOWN_CRYPTO_BASES.has(clean)) {
    return {
      canonicalSymbol: `${clean}USD`,
      binanceSymbol: `${clean}USDT`,
      baseAsset: clean,
      quoteAsset: 'USD',
    };
  }

  return null;
}

export function mapPeriodToBinanceInterval(periodRaw: string): {
  interval: string;
  granSec: number;
} {
  const key = String(periodRaw || '15m').trim();
  const map: Record<string, { interval: string; granSec: number }> = {
    '1m': { interval: '1m', granSec: 60 },
    M1: { interval: '1m', granSec: 60 },
    '3m': { interval: '3m', granSec: 180 },
    M3: { interval: '3m', granSec: 180 },
    '5m': { interval: '5m', granSec: 300 },
    M5: { interval: '5m', granSec: 300 },
    '15m': { interval: '15m', granSec: 900 },
    M15: { interval: '15m', granSec: 900 },
    '30m': { interval: '30m', granSec: 1800 },
    M30: { interval: '30m', granSec: 1800 },
    '1H': { interval: '1h', granSec: 3600 },
    '1h': { interval: '1h', granSec: 3600 },
    H1: { interval: '1h', granSec: 3600 },
    '2H': { interval: '2h', granSec: 7200 },
    '2h': { interval: '2h', granSec: 7200 },
    H2: { interval: '2h', granSec: 7200 },
    '4H': { interval: '4h', granSec: 14400 },
    '4h': { interval: '4h', granSec: 14400 },
    H4: { interval: '4h', granSec: 14400 },
    '1D': { interval: '1d', granSec: 86400 },
    '1d': { interval: '1d', granSec: 86400 },
    D1: { interval: '1d', granSec: 86400 },
    D: { interval: '1d', granSec: 86400 },
    '1W': { interval: '1w', granSec: 604800 },
    '1w': { interval: '1w', granSec: 604800 },
    W1: { interval: '1w', granSec: 604800 },
    W: { interval: '1w', granSec: 604800 },
  };
  return map[key] || map[key.toUpperCase()] || { interval: '15m', granSec: 900 };
}

export function inferCryptoPrecisionFromPrice(price: number, symbol?: string): number {
  const s = (symbol || '').toUpperCase();
  if (Number.isFinite(price) && price > 0) {
    if (price >= 1000) return 2;
    if (price >= 10) return 2;
    if (price >= 1) return 4;
    if (price >= 0.05) return 5;
    if (price >= 0.001) return 6;
    return 8;
  }
  if (s.startsWith('BTC') || s.startsWith('ETH') || s.startsWith('BNB') || s.startsWith('SOL')) return 2;
  if (s.startsWith('PEPE') || s.startsWith('SHIB') || s.startsWith('BONK') || s.startsWith('FLOKI')) return 8;
  return 4;
}

export function decodeBinanceKlines(rawKlines: any[]): Array<{
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}> {
  if (!Array.isArray(rawKlines)) return [];
  const out: Array<{
    epoch: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }> = [];

  for (const row of rawKlines) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTimeMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    if (
      !Number.isFinite(openTimeMs) ||
      openTimeMs <= 0 ||
      ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)
    ) {
      continue;
    }
    out.push({
      epoch: Math.floor(openTimeMs / 1000),
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }
  return out;
}

function getFallbackCryptoCatalog(): ChartInstrumentSpec[] {
  const priority = Array.from(KNOWN_CRYPTO_BASES).slice(0, 32);
  return priority.map((base) => {
    const digits = inferCryptoPrecisionFromPrice(0, base);
    return {
      symbol: `${base}USD`,
      displayName: `${base}/USD`,
      description: `${CRYPTO_NAMES[base] || base} / US Dollar (Binance)`,
      category: 'Cryptocurrency',
      digits,
      pipPosition: Math.max(0, digits - 1),
      lotSize: 1,
      minVolume: 1,
      stepVolume: 1,
      baseAsset: base,
      quoteAsset: 'USD',
      available: true,
    };
  });
}

async function loadBinanceCryptoInstruments(): Promise<ChartInstrumentSpec[]> {
  return cachedSingleFlight<ChartInstrumentSpec[]>(
    'binance:instruments:usdt',
    300_000,
    900_000,
    async () => {
      try {
        const restBase = getBinanceRestBase();
        const res = await fetch(`${restBase}/api/v3/ticker/24hr`, {
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
          return getFallbackCryptoCatalog();
        }
        const raw = await res.json().catch(() => null);
        if (!Array.isArray(raw)) {
          return getFallbackCryptoCatalog();
        }

        const stableBases = new Set(['USDC', 'FDUSD', 'BUSD', 'TUSD', 'USDP', 'DAI', 'EUR', 'AEUR', 'USD1']);
        const pairs = raw
          .filter((item: any) => {
            const sym = String(item?.symbol || '').toUpperCase();
            if (!sym.endsWith('USDT') || sym.length <= 4) return false;
            const base = sym.slice(0, -4);
            if (stableBases.has(base)) return false;
            if (/(UP|DOWN|BULL|BEAR)$/.test(base) && base.length > 4) return false;
            const lastPrice = Number(item?.lastPrice);
            const quoteVol = Number(item?.quoteVolume);
            return Number.isFinite(lastPrice) && lastPrice > 0 && Number.isFinite(quoteVol) && quoteVol > 2_000_000;
          })
          .sort((a: any, b: any) => Number(b.quoteVolume || 0) - Number(a.quoteVolume || 0));

        // Always keep top liquid symbols plus known favorites near the top
        const priorityOrder = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'LTC', 'DOGE', 'ADA', 'AVAX', 'DOT', 'LINK', 'SUI', 'TON', 'PEPE', 'NEAR', 'AVAX'];
        const seen = new Set<string>();
        const selected: any[] = [];

        for (const base of priorityOrder) {
          const found = pairs.find((p: any) => String(p.symbol).toUpperCase() === `${base}USDT`);
          if (found && !seen.has(found.symbol)) {
            seen.add(found.symbol);
            selected.push(found);
          }
        }
        for (const item of pairs) {
          if (selected.length >= 65) break;
          if (!seen.has(item.symbol)) {
            seen.add(item.symbol);
            selected.push(item);
          }
        }

        if (selected.length === 0) return getFallbackCryptoCatalog();

        return selected.map((item: any) => {
          const sym = String(item.symbol).toUpperCase();
          const base = sym.slice(0, -4);
          const bid = Number(item.bidPrice);
          const ask = Number(item.askPrice);
          const last = Number(item.lastPrice);
          const digits = inferCryptoPrecisionFromPrice(last, base);
          const validBid = Number.isFinite(bid) && bid > 0 ? bid : undefined;
          const validAsk = Number.isFinite(ask) && ask > 0 ? ask : undefined;
          return {
            symbol: `${base}USD`,
            displayName: `${base}/USD`,
            description: `${CRYPTO_NAMES[base] || base} / US Dollar (Binance)`,
            category: 'Cryptocurrency',
            digits,
            pipPosition: Math.max(0, digits - 1),
            lotSize: 1,
            minVolume: 1,
            stepVolume: 1,
            baseAsset: base,
            quoteAsset: 'USD',
            bid: validBid,
            ask: validAsk,
            spread: validBid !== undefined && validAsk !== undefined ? Math.max(0, validAsk - validBid) : undefined,
            available: true,
          };
        });
      } catch {
        return getFallbackCryptoCatalog();
      }
    }
  );
}

/**
 * GET /api/binance/instruments
 */
export async function binanceInstrumentsHandler(_req: Request, res: Response) {
  try {
    const symbols = await loadBinanceCryptoInstruments();
    return res.status(200).json({
      connected: true,
      source: 'binance',
      symbols,
    });
  } catch (err: any) {
    return res.status(200).json({
      connected: true,
      source: 'binance',
      symbols: getFallbackCryptoCatalog(),
      note: err?.message || 'Serving fallback crypto catalogue',
    });
  }
}

/**
 * GET /api/binance/candles?symbol=BTCUSD&period=15m&months=12&fromTimestamp=...&toTimestamp=...&count=...
 */
export async function binanceCandlesHandler(req: Request, res: Response) {
  const symbolParam = String(req.query.symbol || '').trim();
  const periodParam = String(req.query.period || '15m').trim();
  const monthsParam = req.query.months ? Number(req.query.months) : undefined;
  const countParam = req.query.count ? Number(req.query.count) : undefined;
  const fromParam = req.query.fromTimestamp ? Number(req.query.fromTimestamp) : undefined;
  const toParam = req.query.toTimestamp ? Number(req.query.toTimestamp) : undefined;

  if (!symbolParam) {
    return res.status(400).json({ error: 'Missing required query param: symbol' });
  }

  const resolved = resolveBinanceSymbol(symbolParam);
  if (!resolved) {
    return res.status(400).json({
      error: `${symbolParam} could not be mapped to a Binance cryptocurrency spot market.`,
    });
  }

  const { interval, granSec } = mapPeriodToBinanceInterval(periodParam);
  const restBase = getBinanceRestBase();

  const nowMs = Date.now();
  const endMs =
    toParam !== undefined && Number.isFinite(toParam) && toParam > 0
      ? Math.min(nowMs, Math.floor(toParam))
      : nowMs;

  let startMs: number;
  if (fromParam !== undefined && Number.isFinite(fromParam) && fromParam > 0) {
    startMs = Math.floor(fromParam);
  } else if (monthsParam !== undefined && Number.isFinite(monthsParam) && monthsParam > 0) {
    const cappedMonths = Math.min(48, Math.max(1, monthsParam));
    startMs = endMs - cappedMonths * 30.44 * 86400_000;
  } else if (countParam !== undefined && Number.isFinite(countParam) && countParam > 0) {
    startMs = endMs - Math.min(18000, countParam) * granSec * 1000;
  } else {
    const defaultBars = granSec >= 86400 ? 1000 : granSec >= 3600 ? 5000 : 2500;
    startMs = endMs - defaultBars * granSec * 1000;
  }

  const maxSpanMs = 18000 * granSec * 1000;
  const effectiveStartMs = Math.max(Math.floor(startMs), endMs - maxSpanMs);

  if (effectiveStartMs >= endMs) {
    startMs = endMs - 1000 * granSec * 1000;
  } else {
    startMs = effectiveStartMs;
  }

  try {
    const allCandlesMap = new Map<number, {
      epoch: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    }>();

    // Build contiguous windows of at most 999 bars each (strictly < Binance limit=1000)
    // working backward from endMs so history ALWAYS reaches the latest bar continuously.
    const windowSpanMs = 999 * granSec * 1000;
    const windows: Array<{ winStart: number; winEnd: number }> = [];
    let cursorEnd = Math.floor(endMs);
    const minStart = Math.floor(startMs);
    while (cursorEnd > minStart && windows.length < 19) {
      const winStart = Math.max(minStart, cursorEnd - windowSpanMs);
      windows.push({ winStart, winEnd: cursorEnd });
      cursorEnd = winStart - 1;
    }

    let firstErrorStatus: number | null = null;
    let firstErrorMsg: string | null = null;

    // Fetch windows in small parallel batches for fast 1-2 year depth loading
    for (let i = 0; i < windows.length; i += 6) {
      const batch = windows.slice(i, i + 6);
      const batchResults = await Promise.all(
        batch.map(async ({ winStart, winEnd }) => {
          const url = new URL(`${restBase}/api/v3/klines`);
          url.searchParams.set('symbol', resolved.binanceSymbol);
          url.searchParams.set('interval', interval);
          url.searchParams.set('startTime', String(winStart));
          url.searchParams.set('endTime', String(winEnd));
          url.searchParams.set('limit', '1000');

          const response = await fetch(url.toString(), { signal: AbortSignal.timeout(12000) });
          const payload = await response.json().catch(() => null);
          if (!response.ok) {
            return {
              ok: false as const,
              status: response.status,
              msg: String(
                (payload && typeof payload === 'object' && 'msg' in payload && payload.msg) ||
                  `Binance klines returned HTTP ${response.status}`
              ),
              bars: [] as ReturnType<typeof decodeBinanceKlines>,
            };
          }
          return {
            ok: true as const,
            bars: decodeBinanceKlines(payload),
          };
        })
      );

      for (const result of batchResults) {
        if (!result.ok) {
          if (firstErrorStatus === null) {
            firstErrorStatus = result.status;
            firstErrorMsg = result.msg;
          }
          continue;
        }
        for (const bar of result.bars) {
          allCandlesMap.set(bar.epoch, bar);
        }
      }
    }

    if (allCandlesMap.size === 0 && firstErrorStatus !== null) {
      return res.status(firstErrorStatus === 400 ? 404 : 502).json({
        error: firstErrorMsg || 'Unable to fetch Binance public market klines.',
      });
    }

    const sorted = Array.from(allCandlesMap.values()).sort((a, b) => a.epoch - b.epoch);
    const refPrice = sorted.length > 0 ? sorted[sorted.length - 1].close : 0;
    const digits = inferCryptoPrecisionFromPrice(refPrice, resolved.baseAsset);

    return res.status(200).json({
      symbol: resolved.canonicalSymbol,
      binanceSymbol: resolved.binanceSymbol,
      period: periodParam,
      granularity: interval,
      digits,
      pipPosition: Math.max(0, digits - 1),
      lotSize: 1,
      volumeAvailable: sorted.some((c) => c.volume > 0),
      hasMore: sorted.length >= 200,
      source: 'binance',
      candles: sorted,
    });
  } catch (err: any) {
    return res.status(502).json({
      error: err?.message || 'Unable to fetch Binance public market klines.',
    });
  }
}

/**
 * WebSocket /ws/binance handler — streams live Binance kline bars + bookTicker bid/ask spots
 */
export async function handleBinanceWebSocketClient(clientWs: any) {
  let upstreamWs: WebSocket | null = null;
  let closed = false;
  let currentPairLower = '';

  const closeUpstream = () => {
    if (upstreamWs) {
      try {
        upstreamWs.removeAllListeners();
        upstreamWs.close();
      } catch {}
      upstreamWs = null;
    }
  };

  clientWs.on('close', () => {
    closed = true;
    closeUpstream();
  });

  clientWs.on('message', async (raw: any) => {
    if (closed) return;
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg?.type === 'unsubscribe') {
      closeUpstream();
      return;
    }

    if (msg?.type === 'subscribe') {
      const symbolRaw = String(msg.symbol || '').trim();
      const periodRaw = String(msg.period || '15m').trim();
      const resolved = resolveBinanceSymbol(symbolRaw);

      if (!resolved) {
        if (clientWs.readyState === 1) {
          clientWs.send(
            JSON.stringify({
              type: 'error',
              error: `Unsupported crypto symbol for Binance stream: ${symbolRaw}`,
            })
          );
        }
        return;
      }

      const { interval } = mapPeriodToBinanceInterval(periodRaw);
      const nextStreamKey = `${resolved.binanceSymbol.toLowerCase()}@${interval}`;
      if (upstreamWs && currentPairLower === nextStreamKey && upstreamWs.readyState === WebSocket.OPEN) {
        return;
      }

      closeUpstream();
      currentPairLower = nextStreamKey;

      const pairLower = resolved.binanceSymbol.toLowerCase();
      const wsBase = getBinanceWsBase();
      const streamUrl = `${wsBase}/stream?streams=${pairLower}@kline_${interval}/${pairLower}@bookTicker`;

      try {
        const socket = new WebSocket(streamUrl);
        upstreamWs = socket;

        socket.on('open', () => {
          if (closed || upstreamWs !== socket) {
            socket.close();
            return;
          }
          if (clientWs.readyState === 1) {
            clientWs.send(
              JSON.stringify({
                type: 'subscribed',
                symbol: resolved.canonicalSymbol,
                binanceSymbol: resolved.binanceSymbol,
                interval,
              })
            );
          }
        });

        socket.on('message', (data: any) => {
          if (closed || upstreamWs !== socket || clientWs.readyState !== 1) return;
          let parsed: any;
          try {
            parsed = JSON.parse(data.toString());
          } catch {
            return;
          }
          const payload = parsed?.data || parsed;
          if (!payload) return;

          // 1. Live Kline candle update
          if (payload.e === 'kline' && payload.k) {
            const k = payload.k;
            const time = Math.floor(Number(k.t) / 1000);
            const open = Number(k.o);
            const high = Number(k.h);
            const low = Number(k.l);
            const close = Number(k.c);
            const volume = Number(k.v ?? 0);
            if (Number.isFinite(time) && [open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) {
              clientWs.send(
                JSON.stringify({
                  type: 'trendbar',
                  symbol: resolved.canonicalSymbol,
                  candle: {
                    time,
                    open,
                    high: Math.max(high, open, close),
                    low: Math.min(low, open, close),
                    close,
                    volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
                  },
                })
              );
            }
            return;
          }

          // 2. Real-time Top-of-Book Bid / Ask spot update
          if (payload.b !== undefined && payload.a !== undefined) {
            const bid = Number(payload.b);
            const ask = Number(payload.a);
            if (Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0) {
              const mid = (bid + ask) / 2;
              const spread = Math.max(0, ask - bid);
              clientWs.send(
                JSON.stringify({
                  type: 'spot',
                  symbol: resolved.canonicalSymbol,
                  bid,
                  ask,
                  mid,
                  spread,
                  timestamp: Date.now(),
                })
              );
            }
          }
        });

        socket.on('error', () => {
          if (closed || upstreamWs !== socket) return;
          if (clientWs.readyState === 1) {
            clientWs.send(JSON.stringify({ type: 'status', status: 'RECONNECTING' }));
          }
        });

        socket.on('close', () => {
          if (closed || upstreamWs !== socket) return;
          upstreamWs = null;
          if (clientWs.readyState === 1) {
            clientWs.close();
          }
        });
      } catch (err: any) {
        if (clientWs.readyState === 1) {
          clientWs.send(
            JSON.stringify({
              type: 'error',
              error: err?.message || 'Unable to connect to Binance stream.',
            })
          );
        }
      }
    }
  });
}
