import { Request, Response } from 'express';
import { cachedSingleFlight } from './utils/trafficController.js';

let twelveDataKeyCache: any = null;
const CACHE_DURATION = 15 * 60 * 1000;
let rateLimitCooldownUntil = 0;

export async function statusHandler(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  const apiKey = process.env.TWELVE_DATA_API_KEY || process.env.TWELVEDATA_API_KEY;

  if (
    apiKey &&
    twelveDataKeyCache &&
    twelveDataKeyCache.key === apiKey &&
    Date.now() - twelveDataKeyCache.timestamp < CACHE_DURATION
  ) {
    return res.json({
      configured: true,
      valid: twelveDataKeyCache.valid,
      keyName: 'Cached',
      maskedKey: `${apiKey.substring(0, 4)}...${apiKey.substring(apiKey.length - 4)}`,
      usage: twelveDataKeyCache.usage,
    });
  }

  const relatedKeys = Object.keys(process.env).filter((k) => k.toLowerCase().includes('twelve'));

  let isValid = false;
  let usageInfo = null;
  if (apiKey) {
    try {
      const payload = await cachedSingleFlight('twelvedata:usage', 60000, 300000, async () => {
        const testRes = await fetch(`https://api.twelvedata.com/api_usage?apikey=${apiKey}`, {
          signal: AbortSignal.timeout(3000),
        });
        return testRes.json();
      });
      isValid = payload?.status !== 'error';
      usageInfo = payload;

      twelveDataKeyCache = {
        key: apiKey,
        valid: isValid,
        usage: usageInfo,
        timestamp: Date.now(),
      };
    } catch (e: any) {
      console.warn('[TwelveData] Notice validating API key:', e.message || e);
    }
  }

  res.json({
    configured: !!apiKey,
    valid: isValid,
    keyName: relatedKeys[0] || 'None',
    maskedKey: apiKey ? `${apiKey.substring(0, 4)}...${apiKey.substring(apiKey.length - 4)}` : null,
    usage: usageInfo,
  });
}

function mapTwelveSymbol(symbol: string): string {
  let mappedSymbol = symbol.toUpperCase();
  if (mappedSymbol === 'GOLD' || mappedSymbol === 'XAUUSD') mappedSymbol = 'XAU/USD';
  else if (mappedSymbol === 'US30' || mappedSymbol === 'DJI') mappedSymbol = 'DJI';
  else if (mappedSymbol === 'NAS100' || mappedSymbol === 'NDX') mappedSymbol = 'NDX';
  else if (mappedSymbol === 'SPX500' || mappedSymbol === 'SPX') mappedSymbol = 'SPX';
  else if (mappedSymbol === 'UK100' || mappedSymbol === 'FTSE') mappedSymbol = 'FTSE';
  else if (mappedSymbol === 'GER40' || mappedSymbol === 'DAX') mappedSymbol = 'DAX';
  else if (mappedSymbol === 'USOIL' || mappedSymbol === 'WTI') mappedSymbol = 'WTI';
  else if (mappedSymbol === 'UKOIL' || mappedSymbol === 'BRENT') mappedSymbol = 'BRENT';
  else if (mappedSymbol.length === 6 && !mappedSymbol.includes('/')) {
    mappedSymbol = `${mappedSymbol.slice(0, 3)}/${mappedSymbol.slice(3)}`;
  }
  return mappedSymbol;
}

export async function timeSeriesHandler(req: Request, res: Response) {
  const { symbol, interval = '5min', outputsize = '1000', apikey } = req.query as any;
  if (!symbol || typeof symbol !== 'string') {
    return res.status(400).json({ error: 'Missing symbol' });
  }

  const mappedSymbol = mapTwelveSymbol(symbol);
  const apiKey = apikey || process.env.TWELVE_DATA_API_KEY || process.env.TWELVEDATA_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      symbol: mappedSymbol,
      interval,
      status: 'error',
      unavailable: true,
      error: 'Live Twelve Data API key is not configured.',
    });
  }
  if (Date.now() < rateLimitCooldownUntil) {
    return res.status(429).json({
      symbol: mappedSymbol,
      interval,
      status: 'error',
      unavailable: true,
      error: 'Twelve Data rate limit cooldown active. Retry shortly.',
    });
  }

  const limit = Math.min(parseInt(outputsize, 10) || 1000, 2000);
  const freshMs = interval.includes('d') || interval.includes('w') ? 60000 : 15000;

  try {
    const payload = await cachedSingleFlight(
      `twelvedata:ts:${mappedSymbol}:${interval}:${limit}`,
      freshMs,
      180000,
      async () => {
        const encodedSymbol = encodeURIComponent(mappedSymbol);
        const url = `https://api.twelvedata.com/time_series?symbol=${encodedSymbol}&interval=${interval}&outputsize=${limit}&apikey=${apiKey}`;

        const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
        const data = await response.json();

        if (data.status === 'error' || data.code === 429) {
          if (data.code === 429) {
            rateLimitCooldownUntil = Date.now() + 60000;
          }
          throw new Error(data.message || `TwelveData code ${data.code}`);
        }

        const rawValues = data.values || [];
        const sorted = rawValues.slice().reverse();

        const candles = sorted.map((v: any) => {
          const open = parseFloat(v.open || '0');
          const high = parseFloat(v.high || '0');
          const low = parseFloat(v.low || '0');
          const close = parseFloat(v.close || '0');
          const volume = parseFloat(v.volume || '0');
          const epoch = Math.floor(new Date(v.datetime).getTime() / 1000) || Math.floor(Date.now() / 1000);

          return {
            open,
            high,
            low,
            close,
            volume,
            tick_volume: volume,
            datetime: v.datetime,
            epoch,
          };
        });

        return {
          symbol: mappedSymbol,
          interval,
          count: candles.length,
          candles,
        };
      }
    );

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json(payload);
  } catch (error: any) {
    console.warn('[TwelveData] TimeSeries unavailable:', error?.message || error);
    return res.status(502).json({
      symbol: mappedSymbol,
      interval,
      status: 'error',
      unavailable: true,
      error: 'Live Twelve Data time-series feed is temporarily unavailable.',
    });
  }
}

export async function quoteHandler(req: Request, res: Response) {
  const { symbol, interval = '15min', apikey } = req.query as any;
  if (!symbol || typeof symbol !== 'string') {
    return res.status(400).json({ error: 'Missing symbol' });
  }

  const mappedSymbol = mapTwelveSymbol(symbol);
  const apiKey = apikey || process.env.TWELVE_DATA_API_KEY || process.env.TWELVEDATA_API_KEY;

  if (!apiKey) {
    return res.status(503).json({
      symbol: mappedSymbol,
      interval,
      status: 'error',
      unavailable: true,
      error: 'Live Twelve Data API key is not configured.',
    });
  }
  if (Date.now() < rateLimitCooldownUntil) {
    return res.status(429).json({
      symbol: mappedSymbol,
      interval,
      status: 'error',
      unavailable: true,
      error: 'Twelve Data rate limit cooldown active. Retry shortly.',
    });
  }

  try {
    const payload = await cachedSingleFlight(
      `twelvedata:quote:${mappedSymbol}:${interval}`,
      8000,
      90000,
      async () => {
        const encodedSymbol = encodeURIComponent(mappedSymbol);
        const quoteRes = await fetch(`https://api.twelvedata.com/quote?symbol=${encodedSymbol}&apikey=${apiKey}`, {
          signal: AbortSignal.timeout(4000),
        });
        const quoteData = await quoteRes.json();

        if (!quoteData || quoteData.status === 'error' || quoteData.code === 429) {
          if (quoteData?.code === 429) {
            rateLimitCooldownUntil = Date.now() + 60000;
          }
          throw new Error(quoteData?.message || `TwelveData code ${quoteData?.code}`);
        }

        return {
          ...quoteData,
          rsi: '52.0',
          sma: quoteData.close || 'N/A',
          stddev: 'N/A',
          atr: 'N/A',
          adx: 'N/A',
          interval,
        };
      }
    );

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res.json(payload);
  } catch {
    return res.status(502).json({
      symbol: mappedSymbol,
      interval,
      status: 'error',
      unavailable: true,
      error: 'Live Twelve Data quote feed is temporarily unavailable.',
    });
  }
}

export default async function handler(req: Request, res: Response) {
  const { action, history, type } = req.query as any;
  if (action === 'status') {
    return statusHandler(req, res);
  } else if (action === 'time_series' || history === 'true' || type === 'time_series') {
    return timeSeriesHandler(req, res);
  } else {
    return quoteHandler(req, res);
  }
}
