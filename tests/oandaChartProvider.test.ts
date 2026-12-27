import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  classifyOandaInstrument,
  decodeOandaCandles,
  mapPeriodToOandaGranularity,
  oandaCandlesHandler,
  oandaInstrumentsHandler,
  oandaProbeHandler,
  oandaStatusHandler,
  resampleMinutesCandles,
  resolveOandaInstrumentName,
  toCanonicalSymbol,
} from '../backend/oanda/marketData';

test('OANDA symbol classification and alias resolution map GreyAlpha symbols accurately', () => {
  assert.equal(toCanonicalSymbol('EUR_USD'), 'EURUSD');
  assert.equal(toCanonicalSymbol('XAU_USD'), 'XAUUSD');
  assert.equal(toCanonicalSymbol('US30_USD'), 'US30');
  assert.equal(toCanonicalSymbol('NAS100_USD'), 'NAS100');
  assert.equal(toCanonicalSymbol('DE30_EUR'), 'GER40');
  assert.equal(toCanonicalSymbol('WTICO_USD'), 'USOIL');

  const rawInstruments = [
    { name: 'EUR_USD', type: 'CURRENCY', displayName: 'EUR/USD', displayPrecision: 5, pipLocation: -4 },
    { name: 'XAU_USD', type: 'METAL', displayName: 'Gold', displayPrecision: 2, pipLocation: -1 },
    { name: 'US30_USD', type: 'CFD', displayName: 'US Wall St 30', displayPrecision: 1, pipLocation: 0 },
    { name: 'NAS100_USD', type: 'CFD', displayName: 'US Nas 100', displayPrecision: 1, pipLocation: 0 },
    { name: 'WTICO_USD', type: 'CFD', displayName: 'West Texas Oil', displayPrecision: 2, pipLocation: -2 },
  ];

  const normalized = rawInstruments.map(classifyOandaInstrument).filter(Boolean) as NonNullable<
    ReturnType<typeof classifyOandaInstrument>
  >[];

  assert.equal(normalized.length, 5);
  assert.equal(normalized.find((i) => i.oandaName === 'EUR_USD')?.category, 'Forex - Major');
  assert.equal(normalized.find((i) => i.oandaName === 'XAU_USD')?.category, 'Metals');
  assert.equal(normalized.find((i) => i.oandaName === 'US30_USD')?.category, 'Indices');
  assert.equal(normalized.find((i) => i.oandaName === 'WTICO_USD')?.category, 'Commodities');

  assert.equal(resolveOandaInstrumentName('EUR/USD', normalized)?.oandaName, 'EUR_USD');
  assert.equal(resolveOandaInstrumentName('GOLD', normalized)?.oandaName, 'XAU_USD');
  assert.equal(resolveOandaInstrumentName('US30', normalized)?.oandaName, 'US30_USD');
  assert.equal(resolveOandaInstrumentName('USTEC', normalized)?.oandaName, 'NAS100_USD');
  assert.equal(resolveOandaInstrumentName('WTI', normalized)?.oandaName, 'WTICO_USD');
});

test('OANDA timeframe mapping, candle decoding, and 3m resampling', () => {
  assert.deepEqual(mapPeriodToOandaGranularity('15m'), { granularity: 'M15', granSec: 900 });
  assert.deepEqual(mapPeriodToOandaGranularity('1H'), { granularity: 'H1', granSec: 3600 });
  assert.deepEqual(mapPeriodToOandaGranularity('2H'), { granularity: 'H2', granSec: 7200 });
  assert.deepEqual(mapPeriodToOandaGranularity('3m'), { granularity: 'M1', granSec: 180, resampleMinutes: 3 });
  assert.deepEqual(mapPeriodToOandaGranularity('1D'), { granularity: 'D', granSec: 86400 });

  const decoded = decodeOandaCandles(
    [
      { time: '1735200000.000000000', volume: 120, mid: { o: '1.05000', h: '1.05100', l: '1.04950', c: '1.05050' } },
      { time: '1735200060.000000000', volume: 80, mid: { o: '1.05050', h: '1.05200', l: '1.05010', c: '1.05180' } },
      { time: '1735200120.000000000', volume: 95, mid: { o: '1.05180', h: '1.05220', l: '1.05120', c: '1.05140' } },
    ],
    5
  );

  assert.equal(decoded.length, 3);
  assert.equal(decoded[0].epoch, 1735200000);
  assert.equal(decoded[0].open, 1.05);
  assert.equal(decoded[0].volume, 120);

  const resampled3m = resampleMinutesCandles(decoded, 3);
  assert.equal(resampled3m.length, 1);
  assert.equal(resampled3m[0].open, 1.05);
  assert.equal(resampled3m[0].high, 1.0522);
  assert.equal(resampled3m[0].low, 1.0495);
  assert.equal(resampled3m[0].close, 1.0514);
  assert.equal(resampled3m[0].volume, 295);
});

test('OANDA status handler reports unconfigured cleanly when OANDA_API_TOKEN is absent', async () => {
  const prevToken = process.env.OANDA_API_TOKEN;
  delete process.env.OANDA_API_TOKEN;

  const app = express();
  app.get('/api/oanda/status', oandaStatusHandler);
  app.get('/api/oanda/candles', oandaCandlesHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await fetch(`${baseUrl}/api/oanda/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.configured, false);
    assert.equal(statusJson.connected, false);

    const candleRes = await fetch(`${baseUrl}/api/oanda/candles?symbol=EURUSD&period=1H`);
    assert.equal(candleRes.status, 503);
    const candleJson = await candleRes.json();
    assert.equal(candleJson.needsAuth, true);
    assert.deepEqual(candleJson.candles, []);
  } finally {
    if (prevToken !== undefined) process.env.OANDA_API_TOKEN = prevToken;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('OANDA handlers serve 2-year paginated candles, instruments, and probe without leaking token', async () => {
  const secretToken = 'oanda-secret-test-token-do-not-leak';
  const accountId = '101-001-9988776-001';

  // Mock OANDA REST server
  let seenAuthHeader = '';
  const candleRequests: Array<{ from: number; to: number; granularity: string }> = [];
  const mockOanda = http.createServer((req, res) => {
    seenAuthHeader = String(req.headers.authorization || '');
    const u = new URL(req.url || '/', 'http://127.0.0.1');

    if (u.pathname === '/v3/accounts') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accounts: [{ id: accountId, tags: [] }] }));
      return;
    }

    if (u.pathname === `/v3/accounts/${accountId}/instruments`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          instruments: [
            { name: 'EUR_USD', type: 'CURRENCY', displayName: 'EUR/USD', displayPrecision: 5, pipLocation: -4 },
            { name: 'XAU_USD', type: 'METAL', displayName: 'Gold', displayPrecision: 2, pipLocation: -1 },
            { name: 'JP225Y_JPY', type: 'CFD', displayName: 'Japan 225 (JPY)', displayPrecision: 0, pipLocation: 0 },
            { name: 'JP225_USD', type: 'CFD', displayName: 'Japan 225', displayPrecision: 0, pipLocation: 0 },
          ],
        })
      );
      return;
    }

    if (u.pathname.endsWith('/candles')) {
      const fromSec = Number(u.searchParams.get('from') || 0);
      const toSec = Number(u.searchParams.get('to') || Math.floor(Date.now() / 1000));
      candleRequests.push({
        from: fromSec,
        to: toSec,
        granularity: String(u.searchParams.get('granularity') || ''),
      });
      const start = fromSec > 0 ? fromSec : toSec - 86400 * 5;
      const candles = [
        {
          time: String(start),
          volume: 400,
          mid: { o: '2640.10', h: '2645.20', l: '2638.50', c: '2643.80' },
        },
        {
          time: String(Math.min(toSec, start + 3600)),
          volume: 510,
          mid: { o: '2643.80', h: '2648.00', l: '2642.00', c: '2647.15' },
        },
      ];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ instrument: 'XAU_USD', granularity: 'H1', candles }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockOanda.listen(0, '127.0.0.1', () => resolve()));
  const mockPort = (mockOanda.address() as { port: number }).port;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const prevToken = process.env.OANDA_API_TOKEN;
  const prevEnv = process.env.OANDA_ENVIRONMENT;
  const prevAcc = process.env.OANDA_ACCOUNT_ID;
  const originalFetch = globalThis.fetch;

  process.env.OANDA_API_TOKEN = secretToken;
  process.env.OANDA_ENVIRONMENT = 'practice';
  process.env.OANDA_ACCOUNT_ID = accountId;

  // Intercept calls destined for api-fxpractice.oanda.com and route to local mockOanda
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (rawUrl.startsWith('https://api-fxpractice.oanda.com')) {
      const redirected = rawUrl.replace('https://api-fxpractice.oanda.com', mockBase);
      return originalFetch(redirected, init);
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.get('/api/oanda/status', oandaStatusHandler);
  app.get('/api/oanda/instruments', oandaInstrumentsHandler);
  app.get('/api/oanda/candles', oandaCandlesHandler);
  app.get('/api/oanda/probe', oandaProbeHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const expressPort = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${expressPort}`;

  try {
    const statusRes = await originalFetch(`${baseUrl}/api/oanda/status`);
    const statusJson = await statusRes.json();
    assert.equal(statusRes.status, 200);
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.connected, true);
    assert.equal(statusJson.environment, 'practice');
    assert.equal(statusJson.instrumentCount, 3);
    assert.ok(!JSON.stringify(statusJson).includes(secretToken));

    const instRes = await originalFetch(`${baseUrl}/api/oanda/instruments`);
    const instJson = await instRes.json();
    assert.equal(instRes.status, 200);
    assert.equal(instJson.totalCount, 3);
    assert.ok(instJson.symbols.some((s: any) => s.symbol === 'XAUUSD'));
    const jp225Entries = instJson.symbols.filter((s: any) => s.symbol === 'JP225');
    assert.equal(jp225Entries.length, 1);
    assert.equal(jp225Entries[0].oandaName, 'JP225_USD');
    assert.ok(!JSON.stringify(instJson).includes(secretToken));

    const candlesRes = await originalFetch(`${baseUrl}/api/oanda/candles?symbol=XAUUSD&period=1H&months=24`);
    const candlesJson = await candlesRes.json();
    assert.equal(candlesRes.status, 200);
    assert.equal(candlesJson.source, 'oanda');
    assert.equal(candlesJson.oandaInstrument, 'XAU_USD');
    assert.ok(candlesJson.candles.length >= 2);
    assert.equal(seenAuthHeader, `Bearer ${secretToken}`);

    // Verify full 5-year (60-month) H1 lookback paginates across ~5 years instead of capping at 2–3 years
    candleRequests.length = 0;
    const fiveYearRes = await originalFetch(`${baseUrl}/api/oanda/candles?symbol=EURUSD&period=1H&months=60`);
    const fiveYearJson = await fiveYearRes.json();
    assert.equal(fiveYearRes.status, 200);
    assert.equal(fiveYearJson.source, 'oanda');
    assert.ok(candleRequests.length >= 10, `expected >=10 H1 chunks for 5 years, got ${candleRequests.length}`);
    const earliestRequestedFrom = Math.min(...candleRequests.filter((r) => r.from > 0).map((r) => r.from));
    const nowSec = Math.floor(Date.now() / 1000);
    const spanDays = (nowSec - earliestRequestedFrom) / 86400;
    assert.ok(spanDays >= 1800, `expected >=1800 days (~5 years) requested, got ${spanDays.toFixed(1)}`);

    const probeRes = await originalFetch(`${baseUrl}/api/oanda/probe`);
    const probeJson = await probeRes.json();
    assert.equal(probeRes.status, 200);
    assert.equal(probeJson.checks.EURUSD.available, true);
    assert.equal(probeJson.checks.XAUUSD.available, true);
    assert.equal(probeJson.checks.XAUUSD.twoYearH1Available, true);
    assert.equal(probeJson.checks.XAUUSD.fiveYearH1Available, true);
    assert.equal(probeJson.checks.US30.available, false);
    assert.ok(!JSON.stringify(probeJson).includes(secretToken));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevToken === undefined) delete process.env.OANDA_API_TOKEN;
    else process.env.OANDA_API_TOKEN = prevToken;
    if (prevEnv === undefined) delete process.env.OANDA_ENVIRONMENT;
    else process.env.OANDA_ENVIRONMENT = prevEnv;
    if (prevAcc === undefined) delete process.env.OANDA_ACCOUNT_ID;
    else process.env.OANDA_ACCOUNT_ID = prevAcc;

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockOanda.close(() => resolve()));
  }
});
