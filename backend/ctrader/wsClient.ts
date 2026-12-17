import { WebSocket } from 'ws';

export interface CTraderWSOptions {
  host?: string;
  port?: number;
  timeoutMs?: number;
  heartbeatMs?: number;
}

export const CTRADER_PAYLOAD = {
  ERROR_RES: 50,
  HEARTBEAT_EVENT: 51,
  APP_AUTH_REQ: 2100,
  ACCOUNT_AUTH_REQ: 2102,
  ASSET_LIST_REQ: 2112,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOL_BY_ID_REQ: 2116,
  TRADER_REQ: 2121,
  SUBSCRIBE_SPOTS_REQ: 2127,
  UNSUBSCRIBE_SPOTS_REQ: 2129,
  SPOT_EVENT: 2131,
  SUBSCRIBE_LIVE_TRENDBAR_REQ: 2135,
  UNSUBSCRIBE_LIVE_TRENDBAR_REQ: 2136,
  GET_TRENDBARS_REQ: 2137,
  OA_ERROR_RES: 2142,
  GET_TICK_DATA_REQ: 2145,
  CLIENT_DISCONNECT_EVENT: 2148,
  GET_ACCOUNTS_BY_TOKEN_REQ: 2149,
  ASSET_CLASS_LIST_REQ: 2153,
  DEPTH_EVENT: 2155,
  SUBSCRIBE_DEPTH_REQ: 2156,
  UNSUBSCRIBE_DEPTH_REQ: 2158,
  SYMBOL_CATEGORY_LIST_REQ: 2160,
  ACCOUNT_DISCONNECT_EVENT: 2164,
} as const;

export const CTRADER_TRENDBAR_PERIOD = {
  M1: 1,
  M2: 2,
  M3: 3,
  M4: 4,
  M5: 5,
  M10: 6,
  M15: 7,
  M30: 8,
  H1: 9,
  H4: 10,
  H12: 11,
  D1: 12,
  W1: 13,
  MN1: 14,
} as const;

export class CTraderWSClient {
  private host: string;
  private port: number;
  private timeoutMs: number;
  private heartbeatMs: number;
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private msgIdCounter = 1;
  private pendingRequests = new Map<
    string,
    { resolve: (val: any) => void; reject: (err: any) => void; timer: NodeJS.Timeout }
  >();
  private eventListeners: Array<(msg: any) => void> = [];
  private closeListeners: Array<(err: Error) => void> = [];
  public lastMessageAt = 0;

  constructor(options: CTraderWSOptions = {}) {
    this.host = options.host || 'live.ctraderapi.com';
    this.port = options.port || 5036;
    this.timeoutMs = options.timeoutMs || 15000;
    this.heartbeatMs = options.heartbeatMs || 20000;
  }

  public isOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  public onMessage(listener: (msg: any) => void): () => void {
    this.eventListeners.push(listener);
    return () => {
      this.eventListeners = this.eventListeners.filter((l) => l !== listener);
    };
  }

  public onClose(listener: (err: Error) => void): () => void {
    this.closeListeners.push(listener);
    return () => {
      this.closeListeners = this.closeListeners.filter((l) => l !== listener);
    };
  }

  private rejectAllPending(err: Error) {
    for (const [, req] of this.pendingRequests.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pendingRequests.clear();
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      try {
        this.ws.send(
          JSON.stringify({
            clientMsgId: `hb_${Date.now()}_${this.msgIdCounter++}`,
            payloadType: CTRADER_PAYLOAD.HEARTBEAT_EVENT,
            payload: {},
          })
        );
      } catch (_) {}
    }, this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const url = `wss://${this.host}:${this.port}`;
      let settled = false;
      try {
        this.ws = new WebSocket(url);

        const connectTimeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          console.warn(`[cTrader WS] Connection timed out after ${this.timeoutMs}ms (${url})`);
          if (this.ws) {
            try {
              this.ws.removeAllListeners();
              this.ws.on('error', () => {});
              if (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN) {
                this.ws.terminate();
              }
            } catch (_) {}
            this.ws = null;
          }
          reject(new Error(`cTrader WebSocket connection timeout (${url})`));
        }, this.timeoutMs);

        this.ws.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(connectTimeout);
          this.lastMessageAt = Date.now();
          this.startHeartbeat();
          resolve();
        });

        this.ws.on('message', (data) => {
          this.lastMessageAt = Date.now();
          this.handleIncomingMessage(data);
        });

        this.ws.on('close', (code, reason) => {
          clearTimeout(connectTimeout);
          this.stopHeartbeat();
          const closeErr = new Error(
            `cTrader WS closed (code=${code}, reason=${reason?.toString() || 'None'})`
          );
          this.rejectAllPending(closeErr);
          for (const cb of [...this.closeListeners]) {
            try {
              cb(closeErr);
            } catch (_) {}
          }
          if (!settled) {
            settled = true;
            reject(closeErr);
          }
        });

        this.ws.on('error', (err: any) => {
          clearTimeout(connectTimeout);
          this.stopHeartbeat();
          const isEconnReset = err?.code === 'ECONNRESET' || err?.message?.includes('ECONNRESET');
          const outErr = isEconnReset
            ? new Error(`cTrader API port ${this.port} restricted (ECONNRESET).`)
            : err instanceof Error
              ? err
              : new Error(String(err));
          this.rejectAllPending(outErr);
          for (const cb of [...this.closeListeners]) {
            try {
              cb(outErr);
            } catch (_) {}
          }
          if (!settled) {
            settled = true;
            reject(outErr);
          }
        });
      } catch (e: any) {
        console.warn(`[cTrader WS] Failed to instantiate WebSocket:`, e?.message || e);
        reject(e);
      }
    });
  }

  private handleIncomingMessage(data: any): void {
    try {
      const msg = JSON.parse(data.toString());
      const { clientMsgId, payloadType, payload } = msg;

      if (payloadType === CTRADER_PAYLOAD.HEARTBEAT_EVENT) {
        return;
      }

      if (clientMsgId && this.pendingRequests.has(clientMsgId)) {
        const req = this.pendingRequests.get(clientMsgId)!;
        this.pendingRequests.delete(clientMsgId);
        clearTimeout(req.timer);

        if (payloadType === CTRADER_PAYLOAD.OA_ERROR_RES || payloadType === CTRADER_PAYLOAD.ERROR_RES) {
          const errMsg = payload?.description || payload?.errorCode || 'cTrader API Error';
          const err = new Error(`cTrader Error [${payload?.errorCode || 'UNKNOWN'}]: ${errMsg}`);
          req.reject(err);
        } else {
          req.resolve(payload || msg);
        }
      }

      for (const listener of this.eventListeners) {
        try {
          listener(msg);
        } catch (e: any) {
          console.warn(`[cTrader WS] Listener error:`, e?.message || e);
        }
      }
    } catch (e: any) {
      console.warn(`[cTrader WS] Incoming frame parse error:`, e?.message || e);
    }
  }

  public sendRequest(payloadType: number, payload: any): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('WebSocket is not connected (readyState !== OPEN)'));
    }

    const clientMsgId = `req_${Date.now()}_${this.msgIdCounter++}`;
    const frame = {
      clientMsgId,
      payloadType,
      payload,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(clientMsgId);
        reject(new Error(`cTrader request payloadType=${payloadType} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      this.pendingRequests.set(clientMsgId, { resolve, reject, timer });

      try {
        this.ws!.send(JSON.stringify(frame));
      } catch (e: any) {
        clearTimeout(timer);
        this.pendingRequests.delete(clientMsgId);
        reject(e);
      }
    });
  }

  public async authenticateApp(clientId: string, clientSecret: string): Promise<any> {
    return this.sendRequest(CTRADER_PAYLOAD.APP_AUTH_REQ, { clientId, clientSecret });
  }

  public async authenticateAccount(cTraderAccountId: number, accessToken: string): Promise<any> {
    return this.sendRequest(CTRADER_PAYLOAD.ACCOUNT_AUTH_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      accessToken,
    });
  }

  public async getAccountsByToken(accessToken: string): Promise<any[]> {
    const res = await this.sendRequest(CTRADER_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
    return res.ctidTraderAccount || res.accounts || [];
  }

  public async getAssets(cTraderAccountId: number): Promise<any[]> {
    const res = await this.sendRequest(CTRADER_PAYLOAD.ASSET_LIST_REQ, {
      ctidTraderAccountId: cTraderAccountId,
    });
    return res.asset || [];
  }

  public async getAssetClasses(cTraderAccountId: number): Promise<any[]> {
    const res = await this.sendRequest(CTRADER_PAYLOAD.ASSET_CLASS_LIST_REQ, {
      ctidTraderAccountId: cTraderAccountId,
    });
    return res.assetClass || [];
  }

  public async getSymbolCategories(cTraderAccountId: number): Promise<any[]> {
    const res = await this.sendRequest(CTRADER_PAYLOAD.SYMBOL_CATEGORY_LIST_REQ, {
      ctidTraderAccountId: cTraderAccountId,
    });
    return res.symbolCategory || [];
  }

  public async getSymbols(cTraderAccountId: number, includeArchivedSymbols: boolean = false): Promise<any[]> {
    const res = await this.sendRequest(CTRADER_PAYLOAD.SYMBOLS_LIST_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      includeArchivedSymbols,
    });
    return res.symbol || [];
  }

  public async getSymbolsById(cTraderAccountId: number, symbolIds: number[]): Promise<any[]> {
    if (!symbolIds || symbolIds.length === 0) return [];
    const res = await this.sendRequest(CTRADER_PAYLOAD.SYMBOL_BY_ID_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
    });
    return res.symbol || [];
  }

  public async getTraderInfo(cTraderAccountId: number): Promise<any> {
    const res = await this.sendRequest(CTRADER_PAYLOAD.TRADER_REQ, {
      ctidTraderAccountId: cTraderAccountId,
    });
    return res.trader || res;
  }

  public async subscribeSpots(cTraderAccountId: number, symbolIds: number[]): Promise<any> {
    return this.sendRequest(CTRADER_PAYLOAD.SUBSCRIBE_SPOTS_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
      subscribeToSpotTimestamp: true,
    });
  }

  public async unsubscribeSpots(cTraderAccountId: number, symbolIds: number[]): Promise<any> {
    if (!symbolIds || symbolIds.length === 0) return;
    return this.sendRequest(CTRADER_PAYLOAD.UNSUBSCRIBE_SPOTS_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
    });
  }

  public async subscribeLiveTrendbar(cTraderAccountId: number, symbolId: number, period: number): Promise<any> {
    return this.sendRequest(CTRADER_PAYLOAD.SUBSCRIBE_LIVE_TRENDBAR_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId,
      period,
    });
  }

  public async unsubscribeLiveTrendbar(cTraderAccountId: number, symbolId: number, period: number): Promise<any> {
    return this.sendRequest(CTRADER_PAYLOAD.UNSUBSCRIBE_LIVE_TRENDBAR_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId,
      period,
    });
  }

  public async subscribeDepth(cTraderAccountId: number, symbolIds: number[]): Promise<any> {
    return this.sendRequest(CTRADER_PAYLOAD.SUBSCRIBE_DEPTH_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
    });
  }

  public async unsubscribeDepth(cTraderAccountId: number, symbolIds: number[]): Promise<any> {
    if (!symbolIds || symbolIds.length === 0) return;
    return this.sendRequest(CTRADER_PAYLOAD.UNSUBSCRIBE_DEPTH_REQ, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
    });
  }

  public async getTrendbars(
    cTraderAccountId: number,
    symbolId: number,
    period: number,
    optionsOrCount:
      | number
      | {
          fromTimestamp?: number;
          toTimestamp?: number;
          count?: number;
        } = 100
  ): Promise<any> {
    const payload: any = {
      ctidTraderAccountId: cTraderAccountId,
      symbolId,
      period,
    };

    if (typeof optionsOrCount === 'number') {
      const toTs = Date.now();
      payload.toTimestamp = toTs;
      payload.fromTimestamp = toTs - getPeriodApproxMs(period) * Math.max(optionsOrCount, 50) * 1.6;
      payload.count = optionsOrCount;
    } else {
      if (optionsOrCount.fromTimestamp !== undefined) payload.fromTimestamp = Math.floor(optionsOrCount.fromTimestamp);
      if (optionsOrCount.toTimestamp !== undefined) payload.toTimestamp = Math.floor(optionsOrCount.toTimestamp);
      if (optionsOrCount.count !== undefined) payload.count = optionsOrCount.count;
    }

    return this.sendRequest(CTRADER_PAYLOAD.GET_TRENDBARS_REQ, payload);
  }

  public async getTickData(
    cTraderAccountId: number,
    symbolId: number,
    type: number,
    fromTimestamp?: number,
    toTimestamp?: number
  ): Promise<any> {
    const toTs = toTimestamp ?? Date.now();
    const fromTs = fromTimestamp ?? toTs - 3600_000;
    const payload: any = {
      ctidTraderAccountId: cTraderAccountId,
      symbolId,
      type,
      fromTimestamp: Math.floor(fromTs),
      toTimestamp: Math.floor(toTs),
    };
    return this.sendRequest(CTRADER_PAYLOAD.GET_TICK_DATA_REQ, payload);
  }

  public async close(): Promise<void> {
    this.stopHeartbeat();
    this.rejectAllPending(new Error('WebSocket connection closed'));

    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.on('error', () => {});
        if (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN) {
          if (typeof this.ws.terminate === 'function') {
            this.ws.terminate();
          } else {
            this.ws.close();
          }
        }
      } catch (_) {}
      this.ws = null;
    }
  }
}

export function getPeriodApproxMs(period: number): number {
  switch (period) {
    case CTRADER_TRENDBAR_PERIOD.M1:
      return 60_000;
    case CTRADER_TRENDBAR_PERIOD.M2:
      return 120_000;
    case CTRADER_TRENDBAR_PERIOD.M3:
      return 180_000;
    case CTRADER_TRENDBAR_PERIOD.M4:
      return 240_000;
    case CTRADER_TRENDBAR_PERIOD.M5:
      return 300_000;
    case CTRADER_TRENDBAR_PERIOD.M10:
      return 600_000;
    case CTRADER_TRENDBAR_PERIOD.M15:
      return 900_000;
    case CTRADER_TRENDBAR_PERIOD.M30:
      return 1_800_000;
    case CTRADER_TRENDBAR_PERIOD.H1:
      return 3_600_000;
    case CTRADER_TRENDBAR_PERIOD.H4:
      return 4 * 3_600_000;
    case CTRADER_TRENDBAR_PERIOD.H12:
      return 12 * 3_600_000;
    case CTRADER_TRENDBAR_PERIOD.D1:
      return 86_400_000;
    case CTRADER_TRENDBAR_PERIOD.W1:
      return 7 * 86_400_000;
    case CTRADER_TRENDBAR_PERIOD.MN1:
      return 30 * 86_400_000;
    default:
      return 3_600_000;
  }
}
