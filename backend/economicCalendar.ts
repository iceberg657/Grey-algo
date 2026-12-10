import { Request, Response } from 'express';
import { cachedSingleFlight } from './utils/trafficController.js';

export interface EconomicEventItem {
  id: string;
  title: string;
  currency: string;
  impact: 'high' | 'medium' | 'low';
  time: string;
  ts: number;
  forecast: string;
  previous: string;
  actual: string;
  status: string;
  period?: string;
  confidence?: string;
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    currency = 'USD,EUR,GBP,JPY,AUD,CAD,NZD,CHF,CNY',
    impact = 'high,medium,low',
    days = '7',
  } = req.query;

  const currKey = String(currency);
  const impactKey = String(impact);
  const daysKey = String(days);
  const cacheKey = `economic-calendar:${currKey}:${impactKey}:${daysKey}`;

  try {
    const payload = await cachedSingleFlight(
      cacheKey,
      60 * 1000,      // 60s fresh
      10 * 60 * 1000, // 10m stale fallback on upstream error
      async () => {
        const url = `https://showmytrades.com/api/public/calendar/v1?currency=${encodeURIComponent(currKey)}&impact=${encodeURIComponent(impactKey)}&days=${encodeURIComponent(daysKey)}`;

        const response = await fetch(url, {
          signal: AbortSignal.timeout(7000),
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) GreyAlpha/1.0',
            Accept: 'application/json',
          },
        });

        const rawText = await response.text();
        const trimmed = rawText.trim();

        if (!response.ok) {
          throw new Error(`ShowMyTrades API responded with ${response.status}`);
        }

        if (!trimmed || trimmed.startsWith('<')) {
          throw new Error('ShowMyTrades API returned HTML instead of JSON');
        }

        let data: any;
        try {
          data = JSON.parse(trimmed);
        } catch {
          throw new Error('ShowMyTrades API returned malformed JSON');
        }

        const rawEvents = Array.isArray(data?.events) ? data.events : [];

        const formattedEvents: EconomicEventItem[] = rawEvents.map((evt: any) => ({
          id: evt.id || `evt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          title: evt.title || evt.event || 'Economic Release',
          currency: String(evt.currency || 'USD').toUpperCase(),
          impact: String(evt.impact || 'medium').toLowerCase() as 'high' | 'medium' | 'low',
          time: evt.time || new Date(evt.ts ? evt.ts * 1000 : Date.now()).toISOString(),
          ts: evt.ts || Math.floor(new Date(evt.time || Date.now()).getTime() / 1000),
          forecast: evt.forecast || '-',
          previous: evt.previous || '-',
          actual: evt.actual || (evt.status === 'scheduled' ? 'Pending' : evt.actual || '-'),
          status: evt.status || 'scheduled',
          period: evt.period || '',
          confidence: evt.confidence || '',
        }));

        formattedEvents.sort((a, b) => a.ts - b.ts);

        return {
          success: true,
          count: formattedEvents.length,
          events: formattedEvents,
          source: 'ShowMyTrades API',
          attribution: data.attribution || {
            text: 'Economic calendar by ShowMyTrades',
            url: 'https://showmytrades.com/tools/economic-calendar',
          },
        };
      },
      { swr: true }
    );

    return res.status(200).json(payload);
  } catch (err: any) {
    console.warn('[EconomicCalendarBackend] Error fetching live calendar:', err?.message || err);
    return res.status(502).json({
      success: false,
      error: err?.message || 'Failed to fetch economic calendar',
      events: [],
    });
  }
}
