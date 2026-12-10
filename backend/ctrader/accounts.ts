import crypto from 'node:crypto';
import { Request, Response } from 'express';
import { CTraderWSClient } from './wsClient.js';
import { cachedSingleFlight } from '../utils/trafficController.js';

export default async function ctraderAccountsHandler(req: Request, res: Response) {
  let token = req.headers.authorization?.split(' ')[1];
  if (!token) token = process.env.CTRADER_ACCESS_TOKEN;

  if (!token) {
    return res.status(401).json({ error: 'Missing cTrader access token' });
  }

  const clientId = (req.query.clientId as string) || process.env.CTRADER_CLIENT_ID;
  const clientSecret = (req.query.clientSecret as string) || process.env.CTRADER_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(400).json({ error: 'cTrader Client ID and Secret not provided. Please configure them in Settings.' });
  }

  const envQuery = ((req.query.environment as string) || '').toLowerCase();
  const primaryHost = envQuery === 'demo' ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';
  const secondaryHost = primaryHost === 'live.ctraderapi.com' ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);

  try {
    const accounts = await cachedSingleFlight(
      `ctrader:accounts:${tokenHash}:${primaryHost}`,
      15000,
      60000,
      async () => {
        let wsClient = new CTraderWSClient({ host: primaryHost, port: 5036, timeoutMs: 6000 });
        try {
          await wsClient.connect();
          await wsClient.authenticateApp(clientId, clientSecret);
          return await wsClient.getAccountsByToken(token!);
        } catch (_) {
          // Try secondary host
        } finally {
          try { await wsClient.close(); } catch (_) {}
        }

        wsClient = new CTraderWSClient({ host: secondaryHost, port: 5036, timeoutMs: 6000 });
        try {
          await wsClient.connect();
          await wsClient.authenticateApp(clientId, clientSecret);
          return await wsClient.getAccountsByToken(token!);
        } finally {
          try { await wsClient.close(); } catch (_) {}
        }
      }
    );

    return res.json({ accounts });
  } catch (e: any) {
    console.warn('Error fetching cTrader accounts via WebSocket:', e?.message || e);
    return res.status(200).json({
      error: e?.message || 'Failed to fetch accounts',
      status: 'failed',
      info: 'cTrader WebSocket connection failed. Please ensure your Client ID, Secret, and Access Token are correct in Settings.',
    });
  }
}
