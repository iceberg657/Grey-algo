import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  binanceCandlesHandler,
  binanceInstrumentsHandler,
  decodeBinanceKlines,
  isCryptoSymbolServer,
  mapPeriodToBinanceInterval,
  resolveBinanceSymbol,
} from '../backend/binance/marketData';
import { isCryptoChartSymbol } from '../services/chartInstrumentCatalog';

test('Crypto detection and Binance symbol resolution reject FX/Metals/Indices and map Crypto to USDT', () => {
  assert.equal(isCryptoSymbolServer('BTCUSD'), true);
  assert.equal(isCryptoSymbolServer('ETH/USD'), true);
  assert.equal(isCryptoSymbolServer('SOLUSDT'), true);
  assert.equal(isCryptoSymbolServer('PEPEUSD'), true);

  assert.equal(isCryptoSymbolServer('EURUSD'), false);
  assert.equal(isCryptoSymbolServer('XAUUSD'), false);
  assert.equal(isCryptoSymbolServer('US30'), false);
  assert.equal(isCryptoSymbolServer('NAS100'), false);

  assert.equal(isCryptoChartSymbol('BTCUSD'), true);
  assert.equal(isCryptoChartSymbol('EURUSD'), false);
  assert.equal(isCryptoChartSymbol('XAUUSD'), false);

  assert.deepEqual(resolveBinanceSymbol('BTCUSD'), {
    canonicalSymbol: 'BTCUSD',
    binanceSymbol: 'BTCUSDT',
    baseAsset: 'BTC',
    quoteAsset: 'USD',
  });
  assert.deepEqual(resolveBinanceSymbol('ETH/USD'), {
    canonicalSymbol: 'ETHUSD',
    binanceSymbol: 'ETHUSDT',
    baseAsset: 'ETH',
    quoteAsset: 'USD',
  });
  assert.deepEqual(resolveBinanceSymbol('SOLUSDT'), {
    canonicalSymbol: 'SOLUSD',
    binanceSymbol: 'SOLUSDT',
    baseAsset: 'SOL',
    quoteAsset: 'USD',
  });
  assert.equal(resolveBinanceSymbol('XAUUSD'), null);
});

test('Binance interval mapping & kline decoding support all chart timeframes natively', () => {
  assert.deepEqual(mapPeriodToBinanceInterval('1m'), { interval: '1m', granSec: 60 });
  assert.deepEqual(mapPeriodToBinanceInterval('3m'), { interval: '3m', granSec: 180 });
  assert.deepEqual(mapPeriodToBinanceInterval('15m'), { interval: '15m', granSec: 900 });
  assert.deepEqual(mapPeriodToBinanceInterval('1H'), { interval: '1h', granSec: 3600 });
  assert.deepEqual(mapPeriodToBinanceInterval('2H'), { interval: '2h', granSec: 7200 });
  assert.deepEqual(mapPeriodToBinanceInterval('1D'), { interval: '1d', granSec: 86400 });
  assert.deepEqual(mapPeriodToBinanceInterval('1W'), { interval: '1w', granSec: 604800 });

  const decoded = decodeBinanceKlines([
    [1735200000000, '95000.10', '95500.50', '94800.00', '95250.25', '123.45'],
    [1735203600000, '95250.25', '95400.00', '95100.00', '95310.00', '98.10'],
  ]);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].epoch, 1735200000);
  assert.equal(decoded[0].open, 95000.1);
  assert.equal(decoded[0].close, 95250.25);
  assert.equal(decoded[0].volume, 123.45);
});

test('Binance endpoints serve instruments catalogue and OHLCV klines', async () => {
  const mockApp = express();
  mockApp.get('/api/v3/ticker/24hr', (_req, res) => {
    res.json([
      { symbol: 'BTCUSDT', lastPrice: '95250.00', bidPrice: '95249.50', askPrice: '95250.50', quoteVolume: '2500000000' },
      { symbol: 'ETHUSDT', lastPrice: '3400.00', bidPrice: '3399.80', askPrice: '3400.20', quoteVolume: '1200000000' },
    ]);
  });
  mockApp.get('/api/v3/klines', (_req, res) => {
    res.json([
      [1735200000000, '95000.00', '95500.00', '94900.00', '95250.00', '150.5'],
      [1735203600000, '95250.00', '95600.00', '95100.00', '95450.00', '210.0'],
    ]);
  });

  const mockServer = http.createServer(mockApp);
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const mockPort = (mockServer.address() as { port: number }).port;
  const prevBase = process.env.BINANCE_REST_BASE_URL;
  process.env.BINANCE_REST_BASE_URL = `http://127.0.0.1:${mockPort}`;

  const apiApp = express();
  apiApp.get('/api/binance/instruments', binanceInstrumentsHandler);
  apiApp.get('/api/binance/candles', binanceCandlesHandler);
  const apiServer = http.createServer(apiApp);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
  const apiPort = (apiServer.address() as { port: number }).port;

  try {
    const instRes = await fetch(`http://127.0.0.1:${apiPort}/api/binance/instruments`);
    assert.equal(instRes.status, 200);
    const instJson = await instRes.json();
    assert.equal(instJson.connected, true);
    assert.ok(instJson.symbols.some((s: any) => s.symbol === 'BTCUSD' && s.category === 'Cryptocurrency'));

    const candleRes = await fetch(`http://127.0.0.1:${apiPort}/api/binance/candles?symbol=BTCUSD&period=1H&count=2`);
    assert.equal(candleRes.status, 200);
    const candleJson = await candleRes.json();
    assert.equal(candleJson.source, 'binance');
    assert.equal(candleJson.binanceSymbol, 'BTCUSDT');
    assert.equal(candleJson.volumeAvailable, true);
    assert.equal(candleJson.candles.length, 2);
    assert.equal(candleJson.candles[1].close, 95450);

    const badRes = await fetch(`http://127.0.0.1:${apiPort}/api/binance/candles?symbol=EURUSD&period=1H`);
    assert.equal(badRes.status, 400);
  } finally {
    if (prevBase === undefined) delete process.env.BINANCE_REST_BASE_URL;
    else process.env.BINANCE_REST_BASE_URL = prevBase;
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('fetchChartHistoricalCandles routes crypto to Binance ONLY when provider is oanda, and keeps biquote crypto on BiQuote', async () => {
  const { fetchChartHistoricalCandles } = await import('../services/chartDataGateway');

  const requestedUrls: string[] = [];
  const origWindow = (globalThis as any).window;
  const origFetch = globalThis.fetch;

  (globalThis as any).window = { location: { origin: 'http://127.0.0.1:3000' } };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(rawUrl);

    if (rawUrl.includes('/api/binance/candles')) {
      return new Response(
        JSON.stringify({
          source: 'binance',
          volumeAvailable: true,
          hasMore: true,
          digits: 2,
          pipPosition: 1,
          lotSize: 1,
          candles: [{ epoch: 1735200000, open: 95000, high: 95200, low: 94900, close: 95100, volume: 42 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        symbol: 'BTCUSD',
        interval: '15m',
        candles: [{ time: 1735200000000, open: 95000, high: 95100, low: 94950, close: 95050, volume: 10 }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const oandaCrypto = await fetchChartHistoricalCandles({ provider: 'oanda', symbol: 'BTCUSD', timeframe: '15m' });
    assert.equal(oandaCrypto.source, 'binance');
    assert.ok(requestedUrls.some((u) => u.includes('/api/binance/candles?symbol=BTCUSD')));

    requestedUrls.length = 0;
    const biquoteCrypto = await fetchChartHistoricalCandles({ provider: 'biquote', symbol: 'BTCUSD', timeframe: '15m' });
    assert.equal(biquoteCrypto.source, 'biquote');
    assert.equal(requestedUrls.some((u) => u.includes('/api/binance/candles')), false);
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
  }
});
