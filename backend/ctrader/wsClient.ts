import { WebSocket } from 'ws';

export interface CTraderWSOptions {
  host?: string;
  port?: number;
  timeoutMs?: number;
}

export class CTraderWSClient {
  private host: string;
  private port: number;
  private timeoutMs: number;
  private ws: WebSocket | null = null;
  private msgIdCounter = 1;
  private pendingRequests = new Map<
    string,
    { resolve: (val: any) => void; reject: (err: any) => void; timer: NodeJS.Timeout }
  >();
  private eventListeners: Array<(msg: any) => void> = [];

  constructor(options: CTraderWSOptions = {}) {
    this.host = options.host || 'live.ctraderapi.com';
    this.port = options.port || 5036;
    this.timeoutMs = options.timeoutMs || 15000;
  }

  public onMessage(listener: (msg: any) => void): () => void {
    this.eventListeners.push(listener);
    return () => {
      this.eventListeners = this.eventListeners.filter((l) => l !== listener);
    };
  }

  private rejectAllPending(err: Error) {
    for (const [, req] of this.pendingRequests.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pendingRequests.clear();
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
          resolve();
        });

        this.ws.on('message', (data) => {
          this.handleIncomingMessage(data);
        });

        this.ws.on('close', (code, reason) => {
          clearTimeout(connectTimeout);
          const closeErr = new Error(
            `cTrader WS closed (code=${code}, reason=${reason?.toString() || 'None'})`
          );
          this.rejectAllPending(closeErr);
          if (!settled) {
            settled = true;
            reject(closeErr);
          }
        });

        this.ws.on('error', (err: any) => {
          clearTimeout(connectTimeout);
          const isEconnReset = err?.code === 'ECONNRESET' || err?.message?.includes('ECONNRESET');
          const outErr = isEconnReset
            ? new Error(
                `cTrader API port ${this.port} restricted (ECONNRESET). Falling back to primary stream.`
              )
            : err instanceof Error
              ? err
              : new Error(String(err));
          this.rejectAllPending(outErr);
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

      if (clientMsgId && this.pendingRequests.has(clientMsgId)) {
        const req = this.pendingRequests.get(clientMsgId)!;
        this.pendingRequests.delete(clientMsgId);
        clearTimeout(req.timer);

        if (payloadType === 2142 || payloadType === 50) {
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
    return this.sendRequest(2100, { clientId, clientSecret });
  }

  public async authenticateAccount(cTraderAccountId: number, accessToken: string): Promise<any> {
    return this.sendRequest(2102, { ctidTraderAccountId: cTraderAccountId, accessToken });
  }

  public async getAccountsByToken(accessToken: string): Promise<any[]> {
    const res = await this.sendRequest(2149, { accessToken });
    return res.ctidTraderAccount || res.accounts || [];
  }

  public async getSymbols(cTraderAccountId: number): Promise<any[]> {
    const res = await this.sendRequest(2114, { ctidTraderAccountId: cTraderAccountId });
    return res.symbol || [];
  }

  public async subscribeSpots(cTraderAccountId: number, symbolIds: number[]): Promise<any> {
    return this.sendRequest(2127, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
      subscribeToSpotTimestamp: true,
    });
  }

  public async subscribeDepth(cTraderAccountId: number, symbolIds: number[]): Promise<any> {
    return this.sendRequest(2156, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId: symbolIds,
    });
  }

  public async getTrendbars(cTraderAccountId: number, symbolId: number, period: number, count: number = 100): Promise<any> {
    return this.sendRequest(2137, {
      ctidTraderAccountId: cTraderAccountId,
      symbolId,
      period,
      count,
    });
  }

  public async getTickData(
    cTraderAccountId: number,
    symbolId: number,
    type: number,
    fromTimestamp?: number,
    toTimestamp?: number
  ): Promise<any> {
    const payload: any = { ctidTraderAccountId: cTraderAccountId, symbolId, type };
    if (fromTimestamp) payload.fromTimestamp = fromTimestamp;
    if (toTimestamp) payload.toTimestamp = toTimestamp;
    return this.sendRequest(2145, payload);
  }

  public async close(): Promise<void> {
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
