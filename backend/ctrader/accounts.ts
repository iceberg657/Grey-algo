import crypto from 'node:crypto';
import { Request, Response } from 'express';
import { CTraderWSClient } from './wsClient.js';
import { cachedSingleFlight } from '../utils/trafficController.js';
import {
  getEffectiveCTraderToken,
  isCTraderTokenExpiredError,
  markCTraderTokenExpired,
  tryRecoverCTraderAccessToken,
} from './refresh.js';

export default async function ctraderAccountsHandler(req: Request, res: Response) {
  let rawToken = req.headers.authorization?.split(' ')[1];
  const usingSystemToken = !rawToken;
  if (!rawToken) rawToken = process.env.CTRADER_ACCESS_TOKEN;

  if (!rawToken) {
    return res.status(401).json({ error: 'Missing cTrader access token', needsAuth: true });
  }

  const clientId = (req.query.clientId as string) || process.env.CTRADER_CLIENT_ID;
  const clientSecret = (req.query.clientSecret as string) || process.env.CTRADER_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(400).json({ error: 'cTrader Client ID and Secret not provided. Please configure them in Settings.' });
  }

  const refreshToken =
    (req.headers['x-ctrader-refresh-token'] as string) ||
    (req.query.refreshToken as string) ||
    (usingSystemToken ? process.env.CTRADER_REFRESH_TOKEN : undefined);

  const effective = getEffectiveCTraderToken(rawToken, usingSystemToken);
  const token = effective.token;

  const envQuery = ((req.query.environment as string) || '').toLowerCase();
  const primaryHost = envQuery === 'demo' ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';
  const secondaryHost = primaryHost === 'live.ctraderapi.com' ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';

  const fetchWithToken = async (activeToken: string) => {
    const tokenHash = crypto.createHash('sha256').update(activeToken).digest('hex').slice(0, 12);
    return cachedSingleFlight(
      `ctrader:accounts:${tokenHash}:${primaryHost}`,
      15000,
      60000,
      async () => {
        let wsClient = new CTraderWSClient({ host: primaryHost, port: 5036, timeoutMs: 6000 });
        try {
          await wsClient.connect();
          await wsClient.authenticateApp(clientId, clientSecret);
          return await wsClient.getAccountsByToken(activeToken);
        } catch (err: any) {
          if (isCTraderTokenExpiredError(err)) {
            throw err;
          }
          // Try secondary host for non-token errors
        } finally {
          try { await wsClient.close(); } catch (_) {}
        }

        wsClient = new CTraderWSClient({ host: secondaryHost, port: 5036, timeoutMs: 6000 });
        try {
          await wsClient.connect();
          await wsClient.authenticateApp(clientId, clientSecret);
          return await wsClient.getAccountsByToken(activeToken);
        } finally {
          try { await wsClient.close(); } catch (_) {}
        }
      }
    );
  };

  try {
    const accounts = await fetchWithToken(token);
    return res.json({
      accounts,
      ...(effective.wasRefreshed ? { accessToken: token } : {}),
    });
  } catch (e: any) {
    if (isCTraderTokenExpiredError(e)) {
      const recovered = await tryRecoverCTraderAccessToken({
        expiredAccessToken: token,
        refreshToken,
        clientId,
        clientSecret,
        usingSystemToken,
      });
      if (recovered?.accessToken) {
        try {
          const accounts = await fetchWithToken(recovered.accessToken);
          return res.json({
            accounts,
            refreshedTokens: {
              accessToken: recovered.accessToken,
              refreshToken: recovered.refreshToken,
              expiresIn: recovered.expiresIn,
            },
          });
        } catch (_) {}
      }
      markCTraderTokenExpired(token, e?.message);
      return res.status(401).json({
        error: 'cTrader access token expired. Please re-authorize cTrader in Settings.',
        status: 'failed',
        needsAuth: true,
        tokenExpired: true,
      });
    }

    console.warn('Error fetching cTrader accounts via WebSocket:', e?.message || e);
    return res.status(200).json({
      error: e?.message || 'Failed to fetch accounts',
      status: 'failed',
      info: 'cTrader WebSocket connection failed. Please ensure your Client ID, Secret, and Access Token are correct in Settings.',
    });
  }
}
