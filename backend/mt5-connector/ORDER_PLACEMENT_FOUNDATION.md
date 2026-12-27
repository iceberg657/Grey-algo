# GreyAlpha — Step 4.1: Order Placement Foundation

This document describes the Step 4.1 order placement foundation added to `backend/mt5-connector`.
All execution safeguards remain **locked and non-dispatching**:

```env
MT5_TRADING_ENABLED=false
DEMO_EXECUTION_ENABLED=false
TRADING_KILL_SWITCH=true
```

No broker orders are dispatched while these flags remain active, and no execution bypass exists.

---

## 1. Reused Architecture

Step 4.1 extends the existing `backend/mt5-connector` pipeline without creating parallel engines, models, or security guards:

- **Models**: `internal/broker/types.go` (`broker.OrderRequest`, `broker.OrderType`, `broker.OrderSide`, `broker.SymbolSpec`, `broker.Quote`, `broker.ExecutionReport`).
- **Validation**: `internal/execution/validator/validator.go` (`validator.ValidateOrder`, `validator.PreflightResult`).
- **Execution engine**: `internal/execution/engine.go` (`execution.Engine`, `SubmitOrder`, `Preflight`, `PreviewOrder`, `GateCheck`).
- **Optional margin capability**: `execution.MarginEstimator` (read-only, broker-authoritative only).
- **Idempotency & audit ledger**: `internal/execution/idempotency/idempotency.go` and `internal/execution/audit/audit.go` (AES-256-GCM encrypted append-only ledger with rollback on persist failure).
- **Demo gate & kill switch**: `internal/execution/demo_gate/demo_gate.go` and `internal/execution/kill_switch/kill_switch.go`.
- **Reconciliation & ambiguous handling**: `internal/execution/reconciler/reconciler.go` and `Engine.finalizeExecutionOutcome` (never auto-retries ambiguous submissions).
- **Connector HTTP surface**: `internal/connector/service.go` and `internal/connector/trading.go` (protected by constant-time `X-Internal-Secret` and mandatory `X-Owner-UID`).

---

## 2. Order Request Contract

Existing `broker.OrderRequest` (embedded in `execution.SubmitOrderRequest`) supports:

| Order Type (`type`) | Direction (`side`) | `price` Required | `expiresAt` Allowed |
| --- | --- | --- | --- |
| `market` | `buy` or `sell` (required) | No (`0` / omitted; rejects negative/NaN/Inf) | No (rejected) |
| `buy_limit` | `buy` (inferred if omitted) | Yes (`< ask`, stopsLevel, digits & tickSize) | Optional future UTC timestamp |
| `sell_limit` | `sell` (inferred if omitted) | Yes (`> bid`, stopsLevel, digits & tickSize) | Optional future UTC timestamp |
| `buy_stop` | `buy` (inferred if omitted) | Yes (`> ask`, stopsLevel, digits & tickSize) | Optional future UTC timestamp |
| `sell_stop` | `sell` (inferred if omitted) | Yes (`< bid`, stopsLevel, digits & tickSize) | Optional future UTC timestamp |

Stop-limit (`buy_stop_limit`, `sell_stop_limit`) and unknown order types remain rejected.

### Fields

- `idempotencyKey` (`string`): Required for order submission; optional for preview (also accepted via `Idempotency-Key` header).
- `sessionId` (`string`, optional — **added in Step 4.1**): If supplied, must match the verified active session ID from the route and session manager.
- `symbol` (`string`): Required; matched against authoritative broker `SymbolSpec.Name` (case-insensitive).
- `side` (`"buy" | "sell"`): Required for market orders; inferred or conflict-checked for pending orders.
- `type` (`"market" | "buy_limit" | "sell_limit" | "buy_stop" | "sell_stop"`).
- `volume` (`float64`): Validated against broker `minVolume`, `maxVolume`, `volumeStep`, and server `MaxFixedVolume` demo cap.
- `volumeUnit` (`"lots" | "units"`): Overwritten server-side from authoritative broker `SymbolSpec.VolumeUnit`.
- `price` (`float64`, optional for market, required for pending).
- `sl` / `tp` (`*float64`, optional): Finite positive prices obeying direction, digits precision, `tickSize` alignment, and `stopsLevel`.
- `fillingMode` (`string`, optional): Verified against broker `SupportedFillingModes` when metadata is available.
- `expiresAt` (`*time.Time`, optional): Pending orders only; must be non-zero and strictly after server UTC time. Included in canonical idempotency request hash when non-nil (backwards-compatible when `nil`).
- `createdAt` (`*time.Time`, optional — **added in Step 4.1**): Normalized to UTC on the request envelope; server-authoritative `time.Now().UTC()` is always used for audit record timestamps.
- `comment` (`string`, optional): Trimmed/truncated to 31 chars; defaults to `GA:<short-hash>` when omitted on submission.
- Sizing fields on `SubmitOrderRequest`: `sizingMode`, `riskPercent`, `autoLotSize` (percentage risk / auto-lot remain rejected while account equity/margin telemetry is unverified).

---

## 3. Connector API Contract: Order Preview (Read-Only)

### Endpoint

```http
POST /api/trading/sessions/{id}/orders/preview
X-Internal-Secret: <server-side connector secret>
X-Owner-UID: <verified Firebase UID>
Content-Type: application/json
```

(Optional header: `Idempotency-Key`, used only for a read-only duplicate/in-flight warning lookup.)

### Request Body

`execution.SubmitOrderRequest` JSON (max 32 KiB, 12s timeout).

### Response Body (`200 OK` when valid and gates allow; `4xx`/`423` with identical preview payload when rejected)

```json
{
  "readOnly": true,
  "dispatched": false,
  "reservedIdempotency": false,
  "executionAllowed": false,
  "valid": true,
  "order": {
    "idempotencyKey": "preview-key-1",
    "sessionId": "sess-123",
    "symbol": "EURUSD",
    "side": "buy",
    "type": "buy_limit",
    "volume": 0.01,
    "volumeUnit": "lots",
    "requestedPrice": 1.08,
    "referencePrice": 1.08,
    "expiresAt": "2026-12-28T00:00:00Z"
  },
  "validation": { "...": "validator.PreflightResult" },
  "constraints": {
    "symbol": "EURUSD",
    "digits": 5,
    "point": 0.00001,
    "tickSize": 0.00001,
    "volumeUnit": "lots",
    "minVolume": 0.01,
    "maxVolume": 10,
    "volumeStep": 0.01,
    "volumeLimitsAvailable": true,
    "demoMaxFixedVolume": 1,
    "stopsLevel": 0,
    "stopsLevelAvailable": false,
    "minStopDistancePrice": 0,
    "maxQuoteAgeMs": 15000,
    "specLoaded": true
  },
  "estimatedMargin": {
    "available": false,
    "reason": "Connected broker adapter does not expose authoritative non-mutating margin estimation."
  },
  "slTp": {
    "sl": 1.075,
    "tp": 1.09,
    "slDistancePrice": 0.005,
    "tpDistancePrice": 0.01,
    "minStopDistance": 0,
    "stopsLevelKnown": false
  },
  "demoGate": { "...": "demo_gate.Decision" },
  "warnings": ["..."],
  "rejectionReasons": ["..."],
  "rejectionReason": "...",
  "checkedAt": "2026-12-27T17:00:00Z"
}
```

### Error Status & Code Mapping (reused from `classifyTradingHTTPStatus`)

| HTTP | `code` | Condition |
| --- | --- | --- |
| `400` | `INVALID_ORDER` | Malformed request, invalid volume/price/tickSize/SL/TP/expiration, symbol mismatch, `sessionId` mismatch, context canceled |
| `403` | `OWNER_FORBIDDEN` | Caller `X-Owner-UID` does not match session owner |
| `403` | `LIVE_ACCOUNT_BLOCKED` | Live/real account, group, server, or non-demo adapter |
| `403` | `ACCOUNT_NOT_ALLOWLISTED` | Demo account not in broker/server-scoped allowlist |
| `403` | `UNAUDITED_BROKER_BLOCKED` | Broker profile missing or TLS validation failed |
| `404` | `SESSION_NOT_FOUND` | Unknown session ID |
| `409` | `SESSION_NOT_CONNECTED` | Disconnected or nil broker adapter |
| `409` | `DUPLICATE_IDEMPOTENCY_KEY` | Duplicate submission key (on `/orders`) |
| `409` | `AMBIGUOUS_EXECUTION` | In-flight or ambiguous submission requires reconciliation (on `/orders`) |
| `422` | `IDEMPOTENCY_MISMATCH` | Idempotency key reused with changed request parameters (on `/orders`) |
| `423` | `TRADING_DISABLED` / `KILL_SWITCH_ACTIVE` | `MT5_TRADING_ENABLED=false`, `DEMO_EXECUTION_ENABLED=false`, or `TRADING_KILL_SWITCH=true` |
| `503` | (service unavailable) | Durable encrypted execution ledger unavailable (fail-closed) |

### Preview Guarantees

1. `readOnly` is always `true`.
2. `dispatched` is always `false`.
3. `reservedIdempotency` is always `false`.
4. `ExecutionAdapter()` is never called.
5. `Reserve`, `CreateRecord`, and `UpdateRecord` are never called.
6. `estimatedMargin.available` is `true` **only** when the connected adapter implements `execution.MarginEstimator`, reports `SupportsAuthoritativeMarginEstimate() == true`, and returns a finite non-negative amount. No margin estimate is fabricated locally.

---

## 4. Expected Express Proxy Integration (Not Yet Mounted in Step 4.1)

The Express backend (`server.ts` and `backend/mt5Bridge.ts`) already proxies `/api/trading/sessions/:sessionId/*` using `proxyTradingRequest` behind `verifyFirebaseBearer` and rate limiting.

When a future step exposes order preview to the MT5 Connections workspace, add:

1. In `backend/mt5Bridge.ts`:
   ```ts
   export async function tradingOrderPreviewHandler(req: AuthenticatedRequest, res: Response) {
     return proxyTradingRequest(req, res, {
       method: 'POST',
       forwardBody: true,
       timeoutMs: 15000,
       buildPath: (sessionId) => ({
         path: `/api/trading/sessions/${encodeURIComponent(sessionId)}/orders/preview`,
       }),
     });
   }
   ```
   - `proxyTradingRequest` attaches `X-Internal-Secret` and verified `X-Owner-UID` strictly server-side from Firebase Auth and environment configuration.
   - Do **not** set `requireIdempotencyKey: true` for preview, because preview is read-only.
   - Response headers already include `Cache-Control: no-store`.

2. In `server.ts`:
   ```ts
   app.post(
     '/api/trading/sessions/:sessionId/orders/preview',
     verifyFirebaseBearer,
     mt5DiscoveryRateLimit,
     tradingOrderPreviewHandler
   );
   ```

3. Browser boundary requirements:
   - Never expose `MT5_CONNECTOR_SECRET`, `X-Internal-Secret`, `X-Owner-UID` overrides, or broker credentials to the browser.
   - Treat all frontend validation as UX hints only; the connector remains the sole authority.
   - Existing MT5 Connections workspace remains intact and unchanged.
