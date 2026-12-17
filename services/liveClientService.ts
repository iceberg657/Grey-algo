export interface LiveSessionCallbacks {
  onopen?: () => void;
  onmessage?: (message: any) => void;
  onerror?: (err: any) => void;
  onclose?: () => void;
  onVisionAck?: (ack: { frameId?: string; timestamp: number }) => void;
  onVisionError?: (err: { frameId?: string; error: string }) => void;
}

export interface LiveSessionOptions {
  mode?: 'oracle' | 'chart';
  instrument?: string;
  timeframe?: string;
}

export interface LiveClientSession {
  sendRealtimeInput: (input: any) => void;
  sendChartFrame: (base64Data: string, mimeType: 'image/jpeg', frameId: string) => void;
  sendClientContent: (content: any) => void;
  sendContextUpdate: (text: string) => void;
  sendToolResponse: (toolResponse: any) => void;
  close: () => void;
}

export function connectServerLiveSession(
  callbacks: LiveSessionCallbacks,
  options?: LiveSessionOptions
): Promise<LiveClientSession> {
  return new Promise((resolve, reject) => {
    const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const wsProto = isHttps ? 'wss:' : 'ws:';

    const params = new URLSearchParams();
    if (options?.mode) params.set('mode', options.mode);
    if (options?.instrument) params.set('instrument', options.instrument);
    if (options?.timeframe) params.set('timeframe', options.timeframe);
    const queryStr = params.toString();
    const wsUrl = `${wsProto}//${window.location.host}/live${queryStr ? `?${queryStr}` : ''}`;
    const ws = new WebSocket(wsUrl);

    let hasOpened = false;
    let settled = false;
    const pendingQueue: string[] = [];

    const sendOrQueue = (payload: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      } else if (ws.readyState === WebSocket.CONNECTING) {
        pendingQueue.push(payload);
      }
    };

    const session: LiveClientSession = {
      sendRealtimeInput: (input: any) => {
        sendOrQueue(JSON.stringify({ type: 'realtimeInput', data: input }));
      },
      sendChartFrame: (base64Data: string, mimeType: 'image/jpeg', frameId: string) => {
        sendOrQueue(
          JSON.stringify({
            type: 'chartFrame',
            frameId,
            mimeType,
            data: base64Data,
          })
        );
      },
      sendClientContent: (content: any) => {
        sendOrQueue(JSON.stringify({ type: 'clientContent', data: content }));
      },
      sendContextUpdate: (text: string) => {
        sendOrQueue(JSON.stringify({ type: 'contextUpdate', text }));
      },
      sendToolResponse: (toolResponse: any) => {
        sendOrQueue(JSON.stringify({ type: 'toolResponse', data: toolResponse }));
      },
      close: () => {
        try {
          ws.close();
        } catch {}
      },
    };

    ws.onopen = () => {
      console.log(`[LiveClient] Connected to server /live WebSocket (${options?.mode || 'oracle'})`);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'open') {
          if (!hasOpened) {
            hasOpened = true;
            settled = true;
            callbacks.onopen?.();
            resolve(session);
          }
          while (pendingQueue.length > 0) {
            const item = pendingQueue.shift();
            if (item && ws.readyState === WebSocket.OPEN) {
              ws.send(item);
            }
          }
        } else if (msg.type === 'message' && msg.message) {
          callbacks.onmessage?.(msg.message);
        } else if (msg.type === 'visionAck') {
          callbacks.onVisionAck?.({
            frameId: msg.frameId,
            timestamp: Number(msg.timestamp || Date.now()),
          });
        } else if (msg.type === 'visionError') {
          callbacks.onVisionError?.({
            frameId: msg.frameId,
            error: msg.error || 'Failed to transmit chart frame to Gemini Live.',
          });
        } else if (msg.type === 'error') {
          const err = new Error(msg.error || 'Gemini Live connection error');
          callbacks.onerror?.(err);
          if (!settled) {
            settled = true;
            reject(err);
          }
        } else if (msg.type === 'close') {
          callbacks.onclose?.();
        }
      } catch (e) {
        console.warn('[LiveClient] Error parsing message:', e);
      }
    };

    ws.onerror = () => {
      const err = new Error('Live WebSocket connection failed. Ensure backend WS server is active.');
      callbacks.onerror?.(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    ws.onclose = () => {
      console.log('[LiveClient] WebSocket closed');
      callbacks.onclose?.();
      if (!settled) {
        settled = true;
        reject(new Error('Live session closed before opening'));
      }
    };

    // Wait up to 8s for Gemini Live upstream handshake to confirm open
    setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {}
        reject(new Error('Gemini Live session handshake timed out'));
      }
    }, 8000);
  });
}
