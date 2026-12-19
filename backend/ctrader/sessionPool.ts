import crypto from 'node:crypto';
import { CTraderWSClient, CTRADER_PAYLOAD } from './wsClient.js';
import { isCTraderTokenExpiredError } from './refresh.js';

export interface CTraderSessionCredentials {
  host: string;
  accountId: number;
  accessToken: string;
  clientId: string;
  clientSecret: string;
}

export interface PooledLiveSubscriptionHandle {
  unsubscribe: () => Promise<void>;
}

interface SpotListenerEntry {
  symbolIds: Set<number>;
  trendbars: Array<{ symbolId: number; period: number }>;
  onMessage: (msg: any) => void;
  onStatus?: (status: 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED', error?: string) => void;
}

class ManagedCTraderSession {
  public readonly key: string;
  private creds: CTraderSessionCredentials;
  private client: CTraderWSClient | null = null;
  private connectPromise: Promise<CTraderWSClient> | null = null;
  private destroyed = false;

  // Ref-counted upstream subscriptions
  private spotRefCounts = new Map<number, number>();
  private trendbarRefCounts = new Map<string, { symbolId: number; period: number; count: number }>();
  private listeners = new Set<SpotListenerEntry>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private lastActivityAt = Date.now();

  constructor(key: string, creds: CTraderSessionCredentials) {
    this.key = key;
    this.creds = creds;
  }

  public updateCredentials(creds: CTraderSessionCredentials) {
    this.creds = creds;
  }

  public touch() {
    this.lastActivityAt = Date.now();
    this.scheduleIdleCheck();
  }

  private scheduleIdleCheck() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.listeners.size === 0 && Date.now() - this.lastActivityAt > 12 * 60 * 1000) {
        void this.destroy();
      }
    }, 12 * 60 * 1000);
    this.idleTimer.unref?.();
  }

  public async getClient(): Promise<CTraderWSClient> {
    this.touch();
    if (this.client && this.client.isOpen()) {
      return this.client;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = this.connectAndAuth();
    try {
      const ws = await this.connectPromise;
      this.reconnectAttempt = 0;
      return ws;
    } finally {
      this.connectPromise = null;
    }
  }

  private async connectAndAuth(): Promise<CTraderWSClient> {
    if (this.client) {
      try {
        await this.client.close();
      } catch (_) {}
      this.client = null;
    }

    const ws = new CTraderWSClient({
      host: this.creds.host,
      port: 5036,
      timeoutMs: 12000,
      heartbeatMs: 20000,
    });

    ws.onMessage((msg) => {
      this.lastActivityAt = Date.now();
      const pt = msg?.payloadType;
      if (pt === CTRADER_PAYLOAD.CLIENT_DISCONNECT_EVENT || pt === CTRADER_PAYLOAD.ACCOUNT_DISCONNECT_EVENT) {
        this.notifyStatus('RECONNECTING', 'Broker session disconnected; re-establishing...');
      }
      for (const entry of this.listeners) {
        try {
          entry.onMessage(msg);
        } catch (_) {}
      }
    });

    ws.onClose((err) => {
      if (this.client === ws) {
        this.client = null;
      }
      if (!this.destroyed && this.listeners.size > 0) {
        this.notifyStatus('RECONNECTING', err.message);
        this.scheduleReconnect();
      }
    });

    await ws.connect();
    await ws.authenticateApp(this.creds.clientId, this.creds.clientSecret);
    await ws.authenticateAccount(this.creds.accountId, this.creds.accessToken);

    this.client = ws;
    await this.restoreSubscriptions(ws);
    this.notifyStatus('CONNECTED');
    return ws;
  }

  private notifyStatus(status: 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED', error?: string) {
    for (const entry of this.listeners) {
      try {
        entry.onStatus?.(status, error);
      } catch (_) {}
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.destroyed || this.listeners.size === 0) return;
    const delays = [1500, 3000, 5000, 10000, 20000];
    const delay = delays[Math.min(this.reconnectAttempt, delays.length - 1)];
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.destroyed || this.listeners.size === 0) return;
      try {
        await this.getClient();
      } catch (err: any) {
        if (isCTraderTokenExpiredError(err)) {
          this.notifyStatus('DISCONNECTED', err?.message || 'cTrader access token expired');
          return;
        }
        this.notifyStatus('RECONNECTING', err?.message || 'Reconnect retry pending');
        this.scheduleReconnect();
      }
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async restoreSubscriptions(ws: CTraderWSClient) {
    const activeSpots = Array.from(this.spotRefCounts.keys());
    if (activeSpots.length > 0) {
      try {
        await ws.subscribeSpots(this.creds.accountId, activeSpots);
      } catch (e: any) {
        console.warn('[cTrader Pool] Spot resubscribe notice:', e?.message || e);
      }
    }

    for (const tb of this.trendbarRefCounts.values()) {
      if (tb.count > 0) {
        try {
          await ws.subscribeLiveTrendbar(this.creds.accountId, tb.symbolId, tb.period);
        } catch (e: any) {
          console.warn('[cTrader Pool] Trendbar resubscribe notice:', e?.message || e);
        }
      }
    }
  }

  public async subscribeLive(options: {
    symbolIds: number[];
    trendbars?: Array<{ symbolId: number; period: number }>;
    onMessage: (msg: any) => void;
    onStatus?: (status: 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED', error?: string) => void;
  }): Promise<PooledLiveSubscriptionHandle> {
    const { symbolIds, trendbars = [], onMessage, onStatus } = options;
    const entry: SpotListenerEntry = {
      symbolIds: new Set(symbolIds),
      trendbars: [...trendbars],
      onMessage,
      onStatus,
    };
    this.listeners.add(entry);

    const ws = await this.getClient();

    // Determine newly needed spots
    const newSpots: number[] = [];
    for (const sid of symbolIds) {
      const prev = this.spotRefCounts.get(sid) || 0;
      this.spotRefCounts.set(sid, prev + 1);
      if (prev === 0) newSpots.push(sid);
    }

    if (newSpots.length > 0) {
      try {
        await ws.subscribeSpots(this.creds.accountId, newSpots);
      } catch (err: any) {
        // Ignore ALREADY_SUBSCRIBED errors safely
        if (!String(err?.message || '').includes('ALREADY_SUBSCRIBED')) {
          throw err;
        }
      }
    }

    // Determine newly needed live trendbars
    for (const tb of trendbars) {
      const tbKey = `${tb.symbolId}:${tb.period}`;
      const existing = this.trendbarRefCounts.get(tbKey);
      if (!existing) {
        this.trendbarRefCounts.set(tbKey, { symbolId: tb.symbolId, period: tb.period, count: 1 });
        try {
          await ws.subscribeLiveTrendbar(this.creds.accountId, tb.symbolId, tb.period);
        } catch (err: any) {
          if (!String(err?.message || '').includes('ALREADY_SUBSCRIBED')) {
            console.warn('[cTrader Pool] Live trendbar subscribe notice:', err?.message || err);
          }
        }
      } else {
        existing.count += 1;
      }
    }

    let cleaned = false;
    return {
      unsubscribe: async () => {
        if (cleaned) return;
        cleaned = true;
        this.listeners.delete(entry);
        this.touch();

        const spotsToRemove: number[] = [];
        for (const sid of entry.symbolIds) {
          const cur = this.spotRefCounts.get(sid) || 0;
          if (cur <= 1) {
            this.spotRefCounts.delete(sid);
            spotsToRemove.push(sid);
          } else {
            this.spotRefCounts.set(sid, cur - 1);
          }
        }

        const trendbarsToRemove: Array<{ symbolId: number; period: number }> = [];
        for (const tb of entry.trendbars) {
          const tbKey = `${tb.symbolId}:${tb.period}`;
          const cur = this.trendbarRefCounts.get(tbKey);
          if (!cur) continue;
          if (cur.count <= 1) {
            this.trendbarRefCounts.delete(tbKey);
            trendbarsToRemove.push({ symbolId: tb.symbolId, period: tb.period });
          } else {
            cur.count -= 1;
          }
        }

        if (this.client && this.client.isOpen()) {
          for (const tb of trendbarsToRemove) {
            try {
              await this.client.unsubscribeLiveTrendbar(this.creds.accountId, tb.symbolId, tb.period);
            } catch (_) {}
          }
          if (spotsToRemove.length > 0) {
            try {
              await this.client.unsubscribeSpots(this.creds.accountId, spotsToRemove);
            } catch (_) {}
          }
        }
      },
    };
  }

  public async runRequest<T>(fn: (ws: CTraderWSClient) => Promise<T>): Promise<T> {
    let ws = await this.getClient();
    try {
      return await fn(ws);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('not connected') || msg.includes('WS closed') || msg.includes('timeout')) {
        try {
          await ws.close();
        } catch (_) {}
        if (this.client === ws) this.client = null;
        ws = await this.getClient();
        return await fn(ws);
      }
      throw err;
    }
  }

  public async destroy(): Promise<void> {
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.listeners.clear();
    this.spotRefCounts.clear();
    this.trendbarRefCounts.clear();
    if (this.client) {
      try {
        await this.client.close();
      } catch (_) {}
      this.client = null;
    }
  }
}

class CTraderSessionPool {
  private sessions = new Map<string, ManagedCTraderSession>();

  public getSession(creds: CTraderSessionCredentials): ManagedCTraderSession {
    const tokenHash = crypto.createHash('sha256').update(creds.accessToken).digest('hex').slice(0, 12);
    const key = `${creds.host}:${creds.accountId}:${tokenHash}`;
    let existing = this.sessions.get(key);
    if (!existing) {
      existing = new ManagedCTraderSession(key, creds);
      this.sessions.set(key, existing);
    } else {
      existing.updateCredentials(creds);
    }
    return existing;
  }

  public async invalidateToken(accessToken: string): Promise<void> {
    if (!accessToken) return;
    const tokenHash = crypto.createHash('sha256').update(accessToken).digest('hex').slice(0, 12);
    for (const [key, session] of Array.from(this.sessions.entries())) {
      if (key.endsWith(`:${tokenHash}`)) {
        this.sessions.delete(key);
        await session.destroy();
      }
    }
  }

  public async closeAll(): Promise<void> {
    for (const session of this.sessions.values()) {
      await session.destroy();
    }
    this.sessions.clear();
  }
}

export const ctraderSessionPool = new CTraderSessionPool();
