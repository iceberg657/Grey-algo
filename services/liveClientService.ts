export interface LiveSessionCallbacks {
  onopen?: () => void;
  onmessage?: (message: any) => void;
  onerror?: (err: any) => void;
  onclose?: () => void;
}

export interface LiveClientSession {
  sendRealtimeInput: (input: any) => void;
  sendClientContent: (content: any) => void;
  sendToolResponse: (toolResponse: any) => void;
  close: () => void;
}

export function connectServerLiveSession(callbacks: LiveSessionCallbacks): Promise<LiveClientSession> {
  return new Promise((resolve, reject) => {
    const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const wsProto = isHttps ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${window.location.host}/live`;
    const ws = new WebSocket(wsUrl);

    let hasOpened = false;
    const pendingQueue: string[] = [];

    const session: LiveClientSession = {
      sendRealtimeInput: (input: any) => {
        const payload = JSON.stringify({ type: 'realtimeInput', data: input });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(payload);
        } else {
          pendingQueue.push(payload);
        }
      },
      sendClientContent: (content: any) => {
        const payload = JSON.stringify({ type: 'clientContent', data: content });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(payload);
        } else {
          pendingQueue.push(payload);
        }
      },
      sendToolResponse: (toolResponse: any) => {
        const payload = JSON.stringify({ type: 'toolResponse', data: toolResponse });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(payload);
        } else {
          pendingQueue.push(payload);
        }
      },
      close: () => {
        try {
          ws.close();
        } catch {}
      }
    };

    ws.onopen = () => {
      console.log('[LiveClient] Connected to server /live WebSocket');
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'open') {
          if (!hasOpened) {
            hasOpened = true;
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
        } else if (msg.type === 'error') {
          callbacks.onerror?.(new Error(msg.error));
        } else if (msg.type === 'close') {
          callbacks.onclose?.();
        }
      } catch (e) {
        console.warn('[LiveClient] Error parsing message:', e);
      }
    };

    ws.onerror = (err) => {
      console.error('[LiveClient] WebSocket error:', err);
      callbacks.onerror?.(err);
      if (!hasOpened) {
        reject(err);
      }
    };

    ws.onclose = () => {
      console.log('[LiveClient] WebSocket closed');
      callbacks.onclose?.();
    };

    // If open message is delayed, trigger open if WebSocket connects
    setTimeout(() => {
      if (!hasOpened && ws.readyState === WebSocket.OPEN) {
        hasOpened = true;
        callbacks.onopen?.();
        resolve(session);
      }
    }, 3000);
  });
}
