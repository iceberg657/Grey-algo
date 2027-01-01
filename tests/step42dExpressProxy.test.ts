import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';

import {
  legacyMetaApiTradeDisabledHandler,
  tradingCancelPendingOrderHandler,
  tradingExecutionStatusHandler,
  tradingOrderStatusLookupHandler,
  tradingPreflightHandler,
  tradingPreviewOrderHandler,
  tradingReconcileHandler,
  tradingSubmitOrderHandler,
} from '../backend/mt5Bridge';

test('Step 4.2D: Express proxy security, preview mount, status lookup, DELETE route fix, and legacy route block', async () => {
  const secret = 'step42d-internal-secret-value-24plus';
  const prevUrl = process.env.MT5_CONNECTOR_URL;
  const prevSecret = process.env.MT5_CONNECTOR_SECRET;

  const seenRequests: Array<{ method: string; url: string; owner?: string; secret?: string; idem?: string }> = [];
  let dropNextPreview = false;
  let dropNextSubmit = false;
  let statusLookupHits = 0;
  let orderPostHits = 0;

  const mockGoServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = req.url || '';
      const method = req.method || 'GET';
      seenRequests.push({
        method,
        url,
        owner: req.headers['x-owner-uid'] as string | undefined,
        secret: req.headers['x-internal-secret'] as string | undefined,
        idem: req.headers['idempotency-key'] as string | undefined,
      });

      if (method === 'POST' && url === '/api/trading/sessions/sess_demo_42d/orders/preview') {
        if (dropNextPreview) {
          dropNextPreview = false;
          res.socket?.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ readOnly: true, dispatched: false, valid: true }));
        return;
      }

      if (method === 'POST' && url === '/api/trading/sessions/sess_demo_42d/preflight') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ executionAllowed: false }));
        return;
      }

      if (method === 'GET' && url === '/api/trading/sessions/sess_demo_42d/orders/status/idem-lookup-1') {
        statusLookupHits++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          readOnly: true,
          resubmitted: false,
          idempotencyKey: 'idem-lookup-1',
          record: { state: 'AMBIGUOUS', ownerUid: 'uid_owner_a' },
        }));
        return;
      }

      if (method === 'POST' && url === '/api/trading/sessions/sess_demo_42d/orders') {
        orderPostHits++;
        if (dropNextSubmit) {
          dropNextSubmit = false;
          res.socket?.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'accepted', orderId: '5001' }));
        return;
      }

      if (method === 'DELETE' && url === '/api/trading/sessions/sess_demo_42d/orders/9002') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'cancelled', orderId: '9002' }));
        return;
      }

      if (method === 'POST' && url === '/api/trading/sessions/sess_demo_42d/orders/9002/cancel') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'cancelled', orderId: '9002' }));
        return;
      }

      if (method === 'POST' && url.startsWith('/api/trading/sessions/sess_demo_42d/reconcile')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ resolvedKeys: [], unresolvedKeys: [] }));
        return;
      }

      if (method === 'GET' && url === '/api/trading/sessions/sess_demo_42d/execution/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ effectiveExecutionAllowed: false }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unexpected route' }));
    });
  });

  await new Promise<void>((resolve) => mockGoServer.listen(0, '127.0.0.1', resolve));
  const goPort = (mockGoServer.address() as any).port;
  process.env.MT5_CONNECTOR_URL = `http://127.0.0.1:${goPort}`;
  process.env.MT5_CONNECTOR_SECRET = secret;

  const app = express();
  app.use('/api/trading', express.json({ limit: '32kb' }));
  app.use('/api/trading', (err: any, _req: any, res: any, next: any) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'too large', code: 'PAYLOAD_TOO_LARGE' });
    }
    if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({ error: 'malformed json', code: 'MALFORMED_JSON' });
    }
    return next(err);
  });
  app.use(express.json());

  const mockStrictAuth = (req: any, res: any, next: any) => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer revoked_token') {
      return res.status(401).json({ error: 'revoked', code: 'TOKEN_REVOKED' });
    }
    if (auth === 'Bearer valid_owner_a') {
      req.authUser = { uid: 'uid_owner_a' };
      return next();
    }
    return res.status(401).json({ error: 'unauthorized', code: 'UNAUTHORIZED' });
  };

  app.post('/api/metaapi/trade', mockStrictAuth, legacyMetaApiTradeDisabledHandler);
  app.get('/api/trading/sessions/:sessionId/execution/status', mockStrictAuth, tradingExecutionStatusHandler);
  app.post('/api/trading/sessions/:sessionId/preflight', mockStrictAuth, tradingPreflightHandler);
  app.post('/api/trading/sessions/:sessionId/orders/preview', mockStrictAuth, tradingPreviewOrderHandler);
  app.get('/api/trading/sessions/:sessionId/orders/status/:idempotencyKey', mockStrictAuth, tradingOrderStatusLookupHandler);
  app.post('/api/trading/sessions/:sessionId/orders', mockStrictAuth, tradingSubmitOrderHandler);
  app.post('/api/trading/sessions/:sessionId/orders/:ticket/cancel', mockStrictAuth, tradingCancelPendingOrderHandler);
  app.delete('/api/trading/sessions/:sessionId/orders/:ticket', mockStrictAuth, tradingCancelPendingOrderHandler);
  app.post('/api/trading/sessions/:sessionId/reconcile', mockStrictAuth, tradingReconcileHandler);

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    // 1. Legacy /api/metaapi/trade is disabled fail-closed
    const legacy = await fetch(`${baseUrl}/api/metaapi/trade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: JSON.stringify({ accountId: '123', tradeData: { actionType: 'ORDER_TYPE_BUY' } }),
    });
    assert.equal(legacy.status, 410);
    assert.equal((await legacy.json()).code, 'LEGACY_TRADE_ROUTE_DISABLED');

    // 2. Revoked token rejected
    const revoked = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/execution/status`, {
      headers: { Authorization: 'Bearer revoked_token' },
    });
    assert.equal(revoked.status, 401);
    assert.equal((await revoked.json()).code, 'TOKEN_REVOKED');

    // 3. Oversized payload (>32KB) rejected with 413
    const hugeComment = 'x'.repeat(35 * 1024);
    const oversized = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: JSON.stringify({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, comment: hugeComment }),
    });
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).code, 'PAYLOAD_TOO_LARGE');

    // 4. Malformed JSON rejected with 400
    const malformed = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: '{"symbol":"EURUSD",',
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, 'MALFORMED_JSON');

    // 5. Unknown field rejected by allowlist
    const unknown = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: JSON.stringify({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, bypassGate: true }),
    });
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).code, 'UNKNOWN_FIELD');

    // 6. Invalid deviation rejected (>500 and negative)
    for (const dev of [-1, 501, 1.5]) {
      const badDev = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
        body: JSON.stringify({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, deviation: dev }),
      });
      assert.equal(badDev.status, 400);
      assert.equal((await badDev.json()).code, 'INVALID_DEVIATION');
    }

    // 7. Conflicting body vs Idempotency-Key header rejected with 422
    const conflict = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid_owner_a',
        'Idempotency-Key': 'hdr-key',
      },
      body: JSON.stringify({ idempotencyKey: 'body-key', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 }),
    });
    assert.equal(conflict.status, 422);
    assert.equal((await conflict.json()).code, 'IDEMPOTENCY_MISMATCH');

    // 8. Valid preview works and attaches server-side secret + owner UID without leaking secret
    const previewRes = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: JSON.stringify({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01, deviation: 10 }),
    });
    assert.equal(previewRes.status, 200);
    const previewText = await previewRes.text();
    assert.ok(!previewText.includes(secret), 'internal connector secret must never leak to response');
    const previewBody = JSON.parse(previewText);
    assert.equal(previewBody.readOnly, true);
    assert.equal(previewBody.dispatched, false);

    // 9. Read-only status lookup never resubmits any order
    const beforeOrders = orderPostHits;
    const statusRes = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/status/idem-lookup-1`, {
      headers: { Authorization: 'Bearer valid_owner_a' },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.readOnly, true);
    assert.equal(statusBody.resubmitted, false);
    assert.equal(statusLookupHits, 1);
    assert.equal(orderPostHits, beforeOrders);

    // 10. Read-only preview disconnect MUST NOT return AMBIGUOUS_OUTCOME_RECONCILE
    dropNextPreview = true;
    const previewFail = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: JSON.stringify({ symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 }),
    });
    const previewFailBody = await previewFail.json();
    assert.notEqual(previewFailBody.code, 'AMBIGUOUS_OUTCOME_RECONCILE');
    assert.equal(previewFailBody.code, 'CONNECTOR_UNREACHABLE');

    // 11. Mutating submit disconnect MUST return 504 AMBIGUOUS_OUTCOME_RECONCILE
    dropNextSubmit = true;
    const submitFail = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid_owner_a' },
      body: JSON.stringify({ idempotencyKey: 'idem-mut-1', symbol: 'EURUSD', side: 'buy', type: 'market', volume: 0.01 }),
    });
    assert.equal(submitFail.status, 504);
    assert.equal((await submitFail.json()).code, 'AMBIGUOUS_OUTCOME_RECONCILE');

    // 12. DELETE /orders/:ticket maps to Go DELETE /orders/:ticket (NOT /cancel), POST /cancel maps to /cancel
    const delRes = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/9002`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer valid_owner_a', 'Idempotency-Key': 'idem-del-1' },
    });
    assert.equal(delRes.status, 200);
    const postCancelRes = await fetch(`${baseUrl}/api/trading/sessions/sess_demo_42d/orders/9002/cancel`, {
      method: 'POST',
      headers: { Authorization: 'Bearer valid_owner_a', 'Idempotency-Key': 'idem-pcan-1' },
    });
    assert.equal(postCancelRes.status, 200);

    const lastTwo = seenRequests.slice(-2);
    assert.equal(lastTwo[0].method, 'DELETE');
    assert.equal(lastTwo[0].url, '/api/trading/sessions/sess_demo_42d/orders/9002');
    assert.equal(lastTwo[1].method, 'POST');
    assert.equal(lastTwo[1].url, '/api/trading/sessions/sess_demo_42d/orders/9002/cancel');

    // 13. Verify server.ts uses verifyIdToken(token, true), 32kb trading limit, disables legacy trade, and mounts preview/status
    const serverSrc = await fs.readFile(path.join(process.cwd(), 'server.ts'), 'utf-8');
    assert.match(serverSrc, /verifyIdToken\(token,\s*true\)/);
    assert.match(serverSrc, /app\.use\('\/api\/trading',\s*express\.json\(\{\s*limit:\s*'32kb'\s*\}\)\)/);
    assert.match(serverSrc, /legacyMetaApiTradeDisabledHandler/);
    assert.match(serverSrc, /orders\/preview/);
    assert.match(serverSrc, /orders\/status\/:idempotencyKey/);
  } finally {
    if (prevUrl === undefined) delete process.env.MT5_CONNECTOR_URL;
    else process.env.MT5_CONNECTOR_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.MT5_CONNECTOR_SECRET;
    else process.env.MT5_CONNECTOR_SECRET = prevSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockGoServer.close(() => resolve()));
  }
});
