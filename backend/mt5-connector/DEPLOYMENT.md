# GreyAlpha MT5 Connector — Deployment & Security Architecture

## 1. Why the Go Connector Runs Independently of Vercel

GreyAlpha's primary deployment workflow is:

`GitHub -> Vercel (Frontend + Express Serverless Function api/index.ts) -> Cloudflare Worker Reverse Proxy`

Vercel Functions are stateless, short-lived serverless invocations with read-only filesystems and execution time limits. Therefore:
- Vercel **cannot** spawn or supervise the Go binary as a persistent child process (`mt5Bridge.ts` automatically disables child-process spawning when `VERCEL` is set).
- Long-lived MT5 WebSocket sessions, heartbeats, auto-reconnection loops, and live quote streams **must** live inside an independently deployed container running `backend/mt5-connector`.
- Express routes in `backend/mt5Bridge.ts` proxy authenticated requests (`verifyFirebaseBearer` -> `MT5_CONNECTOR_URL` over HTTPS with `X-Internal-Secret`).

---

## 2. Deployment Options

### Option A: Cloudflare Containers + Cloudflare Worker Routing
Fits directly alongside GreyAlpha's Cloudflare Worker reverse proxy:
- **Worker-to-Container Routing**: Define a Durable Object container class bound in `wrangler.toml` (`[[containers]]`), obtain a container stub via `env.MT5_CONNECTOR.get(id)`, and forward `/api/mt5-connector/*` or internal calls from Express (`MT5_CONNECTOR_URL`) through the Worker to the container over Cloudflare's private internal network.
- **Pros**: Single Cloudflare edge plane, low-latency Worker->Container routing, private internal networking without exposing Go publicly on the internet.
- **Caveats for Persistent MT5 Sessions**:
  1. Container instances sleep after idle timeout unless kept active via Durable Object heartbeats/alarms or active WebSocket clients.
  2. Single-container scaling / memory ceilings require sharding accounts consistently across deterministic Durable Object IDs (e.g., shard by `hash(uid) % N`) so every request for a user hits the container holding their live `*mtapi.Client`.

### Option B: Google Cloud Run (Recommended for Always-On Stateful MT5 Sessions)
- **Command Setup (Reference — do not run until ready for staging)**:
  - Build container from `backend/mt5-connector/Dockerfile`.
  - Deploy with `--min-instances=1`, `--no-cpu-throttling` (CPU always allocated so MT5 background heartbeats, ping/pong, and quote loops stay alive when no HTTP request is active), `--timeout=3600`, `--ingress=internal-and-cloud-load-balancing` (or protected behind Cloudflare Worker origin + `MT5_CONNECTOR_SECRET`), and `--session-affinity`.
- **Pros**: Native HTTP/2 + WebSockets, guaranteed always-on CPU (`--no-cpu-throttling`) for MT5 protocol keepalives, automatic TLS termination, Secret Manager integration for `MT5_CONNECTOR_SECRET`, and generous memory limits for multi-account session pools.

### Option C: Railway (Dockerfile Service Ready)
- **Container & Port Binding**:
  - `backend/mt5-connector/Dockerfile` compiles a static `CGO_ENABLED=0` Linux binary and runs as non-root `UID 65532` (`gcr.io/distroless/static-debian12:nonroot`, which bundles `/etc/ssl/certs/ca-certificates.crt`).
  - `Dockerfile` intentionally leaves `MT5_CONNECTOR_PORT` unset so Railway's dynamically injected `PORT` environment variable takes effect automatically while `MT5_CONNECTOR_HOST=0.0.0.0` binds the container interface cleanly.
  - Because every HTTP route (`/health`, `/api/mt5/*`) requires `X-Internal-Secret`, configure Railway readiness using TCP port probing (or leave HTTP healthcheck unset so Railway checks listening socket readiness without requiring an unauthenticated endpoint).
- **HTTPS Communication Between GreyAlpha (Vercel / Cloudflare) and Railway**:
  - Railway terminates public TLS 1.2/1.3 cleanly at its edge proxy (`https://<service>.up.railway.app`) and forwards requests + WebSocket upgrades to the Go container.
  - Configure `MT5_CONNECTOR_URL=https://<service>.up.railway.app` and `MT5_CONNECTOR_SECRET` (>= 24 chars, matching in both Railway and Vercel/Cloudflare) — `mt5Bridge.ts` enforces `https://` in production and sends `X-Internal-Secret` on every request.
  - Avoid multi-replica horizontal autoscaling once Stage 3 live account sessions are active unless consistent user-to-replica routing is implemented, since live `*mtapi.Client` WebSockets reside in process memory.

---

## 3. Session Lifecycle, Reconnection, and Container Restart Recovery

1. **Graceful Shutdown**:
   - `main.go` handles `SIGINT`/`SIGTERM`, shuts down the HTTP server within a bounded grace period, and (in Stage 3+) iterates active `SessionManager` clients to close MT5 WebSockets cleanly before exit.
2. **In-Session Reconnection**:
   - `mtapi.Config.AutoReconnect: true` handles transient broker socket drops by re-dialing, re-authenticating, and restoring quote subscriptions.
   - Trade requests interrupted mid-flight fail explicitly with `ErrConnection` and are **never** silently retried; the caller must reconcile positions and deal history first.
3. **Container Restart Recovery**:
   - In-memory Go `*mtapi.Client` sessions do not survive a container restart/redeploy.
   - Encrypted MT5 credentials (`AES-256-GCM`) and connection desired-state live in Firestore (`users/{uid}/mt5_accounts/{accountId}`).
   - After a container restart, either Express triggers lazy session re-hydration when the user loads their dashboard, or an authenticated bootstrap hook restores accounts marked `desiredState: "connected"` (with trading lock preserved unless explicitly enabled).

---

## 4. Secure Internal Communication

- **Required Secret**: `MT5_CONNECTOR_SECRET` (>= 24 characters in production). Both Express (`mt5Bridge.ts`) and Go (`internal/config/config.go`) **fail closed** if missing in production.
- **Constant-Time Verification**: Go verifies `X-Internal-Secret` via SHA-256 + `subtle.ConstantTimeCompare` on every endpoint (`/health`, `/api/mt5/*`).
- **Transport**:
  - Local dev: Go binds strictly to `127.0.0.1:8085`; Express generates an ephemeral CSPRNG secret in memory if `MT5_CONNECTOR_SECRET` is unset.
  - Production: Express (`MT5_CONNECTOR_URL`) requires `https://` to the Cloudflare Worker/Cloud Run endpoint; the container must never expose unauthenticated public endpoints.

---

## 5. Cross-Platform Go Builds

Compiled binaries are excluded via `.gitignore` and never committed to Git.

```bash
# Linux amd64 (Cloud Run / Cloudflare Containers / Linux servers)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o bin/mt5-connector-linux-amd64 .

# Linux arm64
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o bin/mt5-connector-linux-arm64 .

# Windows amd64 (local Windows testing)
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o bin/mt5-connector.exe .

# macOS arm64 (Apple Silicon)
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o bin/mt5-connector-darwin-arm64 .
```

The existing Vite + Express `npm run build` pipeline remains completely untouched.
