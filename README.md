# LCCG-LB — Cross Cart Global Central API Gateway

Production-oriented API gateway, load balancer, and administrative control plane for the five domestic Cross Cart Global (`LCCG`) Render backends.

- **Runtime:** Node.js 24 LTS (Docker), TypeScript, Express 5
- **Service:** `LCCG-LB` / Render service name `lccg-lb` (live control plane: `https://cross-cart-local-load-balancer.onrender.com`)
- **Region:** Oregon
- **Port:** `10000`
- **Health check:** `GET /healthz`
- **Admin dashboard:** `/admin` on Render, or standalone on Vercel with the included same-origin proxy
- **Admin API:** `/lb/admin/*`
- **Backend paths:** fully transparent; every non-reserved path/method/query/body is proxied unchanged

> LCCG-LB does not modify, rebuild, or replace the five domestic services. It does not use the backends' MongoDB for API traffic and does not require Redis. It is a separate Docker Render Web Service. An optional, independent MongoDB connection can be configured for the gateway's own control state and durable audit trail.

---

## 1. Architecture

```mermaid
flowchart LR
  F[Web / Mobile / Partner Clients] -->|HTTPS| LB[LCCG-LB<br/>Central API Gateway]
  A[Admin / Super Admin] -->|/admin + /lb/admin| LB
  LB -->|Round Robin| B1[Domestic-1<br/>Render]
  LB -->|Round Robin| B2[Domestic-2<br/>Render]
  LB -->|Round Robin| B3[Domestic-3<br/>Render]
  LB -->|Round Robin| B4[Domestic-4<br/>Render]
  LB -->|Round Robin| B5[Domestic-5<br/>Render]
  B1 & B2 & B3 & B4 & B5 --> DB[(Shared API MongoDB<br/>unchanged)]
  LB -. admin login .-> B1 & B2 & B3 & B4 & B5
  LB -. optional control state<br/>and audit .-> M[(LCCG-LB MongoDB<br/>optional)]
  LB -. health probes .-> B1 & B2 & B3 & B4 & B5
```

**Data plane:** streaming reverse proxy with round robin, health gating, circuit breakers, safe retries, metrics, request logs, timeouts, body limits, and CORS/security controls.

**Control plane:** administrators sign in with their existing LCCG backend phone/email and password. The gateway forwards the login once to a healthy backend, accepts only `ADMIN` or `SUPER_ADMIN`, then issues its own stateless JWT admin session (HTTP-only cookie + CSRF or bearer token). Backend 2FA challenges (`428 TWO_FACTOR_REQUIRED`) are supported. The rest of the control plane provides a live dashboard, backend enable/disable, per-backend health checks, circuit reset, routing strategy, request/error logs, audit trail, maintenance mode, and global session revocation.

**State:** the gateway uses no database by default. Operational control state is held in memory and optionally persisted to a small JSON file or an independent MongoDB database (`MONGODB_URI`). When MongoDB is configured it also stores the durable audit trail with a TTL and feeds the authenticated realtime admin stream. Metrics, request logs, and error logs remain process-local and bounded by design.

**Container process:** the image builds all assets in multi-stage builds. A tiny entrypoint fixes ownership of a freshly mounted Render persistent disk and then drops to the unprivileged `node` user before starting the gateway (`su-exec`).

---

## 2. Verified domestic backend infrastructure

Probed on **2026-12-13**:

| Backend | Region | URL | `GET /health` observed |
|---|---|---|---|
| Domestic-1 | Render | https://cross-cart-global-domistic-courier-j9zn.onrender.com | HTTP 200, `degraded` (MongoDB up, Redis down) |
| Domestic-2 | Render | https://cross-cart-global-domistic-courier-1-5phx.onrender.com | HTTP 200, `degraded` (MongoDB up, Redis down) |
| Domestic-3 | Render | https://cross-cart-global-domistic-courier-buq9.onrender.com | HTTP 200, `degraded` (MongoDB up, Redis down) |
| Domestic-4 | Render | https://cross-cart-global-domistic-courier-1.onrender.com | HTTP 200, `degraded` (MongoDB up, Redis down) |
| Domestic-5 | Render | https://cross-cart-global-domistic-courier-wz0j.onrender.com | HTTP 200, `degraded` (MongoDB up, Redis down) |

> All five domestic services returned HTTP 200 with `status: "degraded"` because Redis was not configured while MongoDB was up. LCCG-LB therefore accepts `healthy,degraded` for this domestic fleet (and automatically maps stale `lccg*` env/JSON URLs from older deployments onto these five services).

Observed health shape:

```json
{
  "status": "healthy",
  "version": "1.0.0",
  "uptime": 235.6,
  "timestamp": "2026-12-06T12:00:19.612Z",
  "checks": {
    "database": { "status": "up", "latencyMs": 173 },
    "redis": { "status": "up", "latencyMs": 174 }
  }
}
```

Important findings that shaped the implementation:

1. Backends are Fastify services; unknown routes return Fastify JSON 404s.
2. The real health endpoint is **`GET /health`**, not `/healthz`.
3. Health returns **HTTP 200 even when `status` is `"degraded"`**. The gateway therefore validates the JSON `status` field, not just the HTTP code.
4. `GET /docs` serves Swagger UI and `GET /docs/json` returned a 3.59 MB OpenAPI 3.0.3 document (`Cross Cart Bangladesh API`, **656 operations**). Paths are preserved by transparent proxying.
5. Existing backend CORS reflects arbitrary origins with credentials. LCCG-LB replaces upstream CORS headers with its own strict allowlist.
6. Backend rate-limit headers (`x-ratelimit-limit`, etc.) were observed; the gateway does not retry `429`.
7. All five domestic backends report `"status":"degraded"` with `redis.status = "down"` while MongoDB is up. The gateway automatically accepts `healthy,degraded` when every configured backend is one of the domestic hosts; custom fleets keep their configured strictness. See [Health policy](#9-health-failover-and-circuit-breaking).
8. Render free-tier services can cold-start longer than the required/default 3-second health timeout. Health probes keep waking them and automated recovery works, but a cold fleet may show “unhealthy” for a short period. Raise `HEALTH_CHECK_TIMEOUT_MS` for free-tier fleets.

Full evidence and route groups: [`docs/BACKEND_CONTRACT.md`](docs/BACKEND_CONTRACT.md).

---

## 3. What is implemented

| Area | Implementation |
|---|---|
| Load balancing | Round Robin (default), Weighted Round Robin, Least Connections; selectable at runtime by an admin |
| Health checks | `GET /health` per backend, 10s interval, 3s timeout, 3 failures→unhealthy, 2 successes→recovery, concurrency limit + jitter |
| Failover | Unhealthy/circuit-open nodes are never selected; automatic recovery after successful checks |
| Circuit breaker | Per-backend closed/open/half-open state, failure threshold, cooldown, half-open probe, manual reset |
| Retries | Safe-only: GET and HEAD, only before a response is committed; never unsafe methods |
| Timeouts | Time-to-first-header timeout, socket idle timeout, health timeout, shutdown drain timeout |
| Proxy fidelity | Method, path, query, body, content type, auth headers, status, body, relevant response headers, streamed uploads/downloads |
| Request IDs | Accepted/sanitized client ID or generated UUID; returned as `X-Request-Id`; forwarded to backend |
| Idempotency | `Idempotency-Key` forwarded untouched; automatic retry is still forbidden for unsafe methods |
| Observability | Structured JSON logs, bounded request/error buffers, latency/error metrics, backend counters, uptime |
| Admin auth | Backend-authenticated fleet login (phone/email + password, optional TOTP/recovery code); only backend `ADMIN`/`SUPER_ADMIN` are accepted; gateway HS256 JWT, HTTP-only cookie, CSRF, bearer mode for automation; optional emergency env account |
| Security | CORS allowlist, Helmet headers, CSP on admin UI, HSTS in production, rate limiting, body limits, secret redaction, gateway-cookie stripping |
| Dashboard | React 19 + Vite SPA using shadcn/ui and Tailwind CSS, responsive Cross Cart theme, dark/light mode, charts, backend controls, logs, audit, maintenance mode, live SSE change feed |
| Persistence | Optional atomic JSON state file and optional MongoDB for control state + durable audit retention; no Redis dependency |
| Deployment | Multi-stage Dockerfile, non-root user, `dumb-init`, health check, graceful SIGTERM, Render blueprint |

---

## 4. Repository layout

```text
cross-cart-local-load-balancer/
├─ src/                      # Gateway server (TypeScript)
│  ├─ admin/                 # Authenticated admin API
│  ├─ auth/                  # Password hashing, JWT/admin auth, CSRF
│  ├─ core/                  # Registry, balancer, health, circuit, proxy, metrics, stores
│  ├─ middleware/            # Request context, CORS/security, rate limiting
│  ├─ routes/                # /healthz, /readyz, /lb/status
│  ├─ utils/
│  ├─ app.ts
│  ├─ config.ts
│  ├─ server.ts
│  └─ types.ts
├─ admin/                    # React admin dashboard
│  ├─ src/
│  ├─ api/gateway.js         # Vercel same-origin admin proxy function
│  ├─ vercel.json            # Vercel SPA + security headers
│  ├─ .env.example           # Vercel build/function variables
│  ├─ README.md              # Vercel deployment guide
│  └─ package.json
├─ tests/                    # Vitest integration suite (32 tests)
├─ scripts/
│  ├─ hash-password.mjs
│  ├─ loadtest.mjs
│  ├─ benchmark-local.mjs
│  ├─ smoke-test.mjs
│  └─ live-check.mjs
├─ docs/
│  ├─ BACKEND_CONTRACT.md
│  ├─ SECURITY_MIGRATION.md
│  ├─ TESTING.md
│  ├─ TROUBLESHOOTING.md
│  ├─ PRODUCTION_READINESS.md
│  └─ LOAD_TEST_RESULTS.md
├─ API_DESIGN.md             # Full frontend/backend control-plane API design
├─ openapi.yaml              # OpenAPI 3.0 specification for gateway APIs
├─ Dockerfile
├─ docker-entrypoint.sh
├─ docker-compose.yml
├─ render.yaml
├─ .env.example
├─ package.json
├─ package-lock.json
├─ admin/package-lock.json
└─ README.md
```

---

## 5. Quick start

### 5.1 Prerequisites

- Node.js **22.12+** (Node 24 LTS recommended; Docker image uses Node 24)
- npm 10+
- Docker Desktop / Docker Engine (optional for container run)
- Access to the five domestic backend URLs (or local mocks for development)

### 5.2 Install and build

```bash
npm ci
npm --prefix admin ci
npm run build
```

`npm run build` compiles the TypeScript server and builds the React dashboard into `admin/dist`.

### 5.3 Credentials, backend login, and secrets

Normal dashboard login uses the existing LCCG backend. Use an account whose backend role is `ADMIN` or `SUPER_ADMIN`; no extra backend user needs to be created. The gateway calls `POST /api/v1/auth/login` on a healthy backend and supports the backend's TOTP/recovery-code challenge.

The environment accounts are **emergency-only**. Generate an scrypt hash for each fallback password:

```bash
npm run hash-password -- "A-long-unique-admin-password"
npm run hash-password -- "A-different-super-admin-password"
```

Generate the JWT signing secret and optional status token:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Copy `.env.example` to `.env` and fill every value. **Wrap scrypt hashes in single quotes** because they contain `$`:

```dotenv
ADMIN_PASSWORD_HASH='scrypt$16384$8$1$...$...'
SUPER_ADMIN_PASSWORD_HASH='scrypt$16384$8$1$...$...'
ADMIN_EMERGENCY_LOGIN=false
```

MongoDB is optional. To persist control state and the audit trail:

```dotenv
MONGODB_URI=mongodb+srv://user:password@cluster/lccg?retryWrites=true&w=majority
MONGODB_DB=lccg_lb
MONGODB_REQUIRED=false
MONGODB_AUDIT_RETENTION_DAYS=90
```

Leave `MONGODB_URI` empty to use memory plus `STATE_FILE`. Never point this at the production API database: use a separate database or cluster for the control plane.

### 5.4 Run locally over HTTP

For a direct `npm start` / `npm run dev` session on `http://localhost:10000`, change:

```dotenv
NODE_ENV=development
ADMIN_COOKIE_SECURE=false
PORT=10000
ADMIN_UI_DIR=./admin/dist
STATE_FILE=./data/gateway-state.json
CORS_ORIGINS=http://localhost:5173,http://localhost:10000
PUBLIC_BASE_URL=http://localhost:10000
TRUST_PROXY=0
```

Then:

```bash
npm start
```

Open **http://localhost:10000/admin**.

Development mode with hot reload:

```bash
npm run dev:all
```

- Gateway: http://localhost:10000
- Vite admin UI: http://localhost:5173/admin/
- Vite proxies `/lb`, `/healthz`, and `/readyz` to the gateway.

### 5.5 Run with Docker Compose

```bash
cp .env.example .env
# fill credentials and secrets
docker compose up --build
```

Compose overrides `NODE_ENV=development`, `ADMIN_COOKIE_SECURE=false`, and `TRUST_PROXY=0` so the local HTTP dashboard works without a reverse proxy, and mounts a named volume at `/app/data`. Do not use those overrides on the public Render deployment. Docker Compose configuration is for local/controlled use.

### 5.6 Verify

```bash
curl -i http://localhost:10000/healthz
curl -i http://localhost:10000/readyz
curl -i http://localhost:10000/lb/status -H "X-Status-Token: $LB_STATUS_TOKEN"
```

The admin dashboard also shows live readiness, active nodes, circuit state, logs, and errors.

---

## 6. Environment configuration

The complete annotated list is in [`.env.example`](.env.example). Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | `production` enables HSTS and secure-cookie default |
| `PORT` | `10000` | Listen port; Render service port |
| `INSTANCE_ID` | generated | Identifies this gateway instance in admin data/logs |
| `PUBLIC_BASE_URL` | empty | Canonical public origin; also implicitly allowed for CORS |
| `TRUST_PROXY` | `3` | Express trusted proxy hops. Render serves through Cloudflare plus its router; use `0` for direct local access. Validate in your environment |
| `BACKENDS_JSON` | empty | Complete backend array; overrides the `BACKEND_n_*` variables |
| `BACKEND_n_URL/ID/NAME/REGION/HEALTH_PATH/WEIGHT/ENABLED` | See `.env.example` | Central backend registry |
| `BACKEND_SHARED_SECRET` | empty | Optional outbound `X-Gateway-Secret` to backends/health checks |
| `LB_STRATEGY` | `ROUND_ROBIN` | `ROUND_ROBIN`, `WEIGHTED_ROUND_ROBIN`, `LEAST_CONNECTIONS` |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD_HASH` | required (valid scrypt hash only when `ADMIN_EMERGENCY_LOGIN=true`) | Emergency fallback account. While `ADMIN_EMERGENCY_LOGIN=false` placeholder hashes are ignored with a configuration warning so they cannot block deployment |
| `SUPER_ADMIN_USERNAME` / `SUPER_ADMIN_PASSWORD_HASH` | required | Emergency Super Admin fallback; must differ from the admin account |
| `ADMIN_EMERGENCY_LOGIN` | `false` | Enables `POST /lb/admin/auth/emergency` for break-glass access only |
| `BACKEND_AUTH_LOGIN_PATH` | `/api/v1/auth/login` | Backend fleet login endpoint |
| `BACKEND_AUTH_LOGOUT_PATH` | `/api/v1/auth/logout` | Used to revoke the fleeting backend session created for role verification |
| `BACKEND_AUTH_TIMEOUT_MS` | `15000` | Backend authentication timeout |
| `ADMIN_JWT_SECRET` | auto-generated | HS256 signing key. Set 32+ chars explicitly to control rotation; when empty/placeholder, a strong secret is generated once and persisted in the state directory |
| `ADMIN_JWT_SECRET_FILE` | state-dir `admin-jwt-secret` | Optional override for the persisted auto-generated secret file |
| `ADMIN_JWT_TTL_SECONDS` | `28800` | Admin session lifetime (8 hours) |
| `ADMIN_COOKIE_SECURE` | by env | Must be `true` on HTTPS deployments |
| `LB_STATUS_TOKEN` | empty | Optional machine token for `GET /lb/status` |
| `CORS_ORIGINS` | empty | Extra browser origins. Known Cross Cart custom domains and live Vercel portals are built in; add preview or future origins here. `*` is rejected |
| `CORS_STRICT` | `true` | Reject disallowed browser origins before proxying |
| `HEALTH_CHECK_INTERVAL_MS` | `10000` | Health sweep cadence |
| `HEALTH_CHECK_TIMEOUT_MS` | `3000` | Per-probe timeout |
| `HEALTH_FAILURE_THRESHOLD` | `3` | Consecutive failures to mark unhealthy |
| `HEALTH_RECOVERY_THRESHOLD` | `2` | Consecutive successes to recover from unhealthy |
| `HEALTH_ACCEPTED_STATUSES` | `healthy` | JSON statuses accepted. Add `degraded` only after policy review |
| `HEALTH_REQUIRE_STATUS_FIELD` | `true` | Reject 200 responses without a health JSON status |
| `RETRY_MAX_ATTEMPTS` | `2` | Total retries (only for safe GET/HEAD, before response commit) |
| `RETRY_METHODS` | `GET,HEAD` | Constrained to GET/HEAD by design |
| `RETRY_ON_STATUS` | `502,503,504` | Upstream statuses eligible for safe retry |
| `CIRCUIT_FAILURE_THRESHOLD` / `CIRCUIT_OPEN_DURATION_MS` | `5` / `30000` | Circuit breaker tuning |
| `MAX_REQUEST_BODY_BYTES` | `52428800` (50 MiB) | Declared + streamed request-body cap |
| `PROXY_TIMEOUT_MS` | `30000` | Time-to-first-response-header timeout |
| `PROXY_IDLE_TIMEOUT_MS` | `30000` | Transfer inactivity timeout |
| `RATE_LIMIT_ENABLED/MAX/WINDOW_MS` | `true` / `300` / `60000` | Per-IP API rate limit |
| `ADMIN_RATE_LIMIT_MAX` | `120` | Admin API rate limit per window |
| `LOGIN_RATE_LIMIT_MAX` | `10` | Failed login attempts per 15 minutes |
| `STATE_FILE` | empty | Optional JSON control-state persistence; Render recommends `/app/data/gateway-state.json` |
| `MONGODB_URI` | empty | Optional independent MongoDB for control state + durable audit. `mongodb://` or `mongodb+srv://` |
| `MONGODB_DB` | `lccg_lb` | Mongo database name |
| `MONGODB_REQUIRED` | `false` | When true, startup fails if MongoDB cannot be reached |
| `MONGODB_TIMEOUT_MS` | `5000` | Mongo server-selection/connect timeout |
| `MONGODB_AUDIT_RETENTION_DAYS` | `90` | TTL for persisted audit events |
| `ADMIN_UI_DIR` | `admin/dist` | Built dashboard directory |
| `LOG_LEVEL` | `info` | Pino structured log level |
| `REQUEST_LOG_BUFFER_SIZE` / `ERROR_LOG_BUFFER_SIZE` | `500` / `200` | Bounded admin log buffers |
| `METRICS_RETENTION_MS` | `3600000` | In-memory chart retention |
| `SHUTDOWN_TIMEOUT_MS` | `25000` | Graceful drain budget |

Configuration is validated at boot. Placeholder emergency credentials and invalid scrypt hashes fail fast only when `ADMIN_EMERGENCY_LOGIN=true`; wildcard CORS, unsafe retry methods, duplicate backend IDs, and malformed URLs always cause a fail-fast startup error. Secrets are never printed by the validator.

---

## 7. Admin dashboard

URL: `/admin` (same origin as the gateway).

Only backend accounts with the `ADMIN` or `SUPER_ADMIN` role can authenticate. The gateway sends the phone/email and password once to a healthy backend (`POST /api/v1/auth/login`), maps `SUPER_ADMIN` → `superadmin` and `ADMIN` → `admin`, and rejects every other role. 2FA-enabled backend accounts receive the normal backend `428 TWO_FACTOR_REQUIRED` challenge and the dashboard prompts for a TOTP or recovery code. The fleeting backend access token is revoked immediately and never stored in the gateway cookie.

`ADMIN_USERNAME` / `SUPER_ADMIN_USERNAME` and their scrypt hashes remain required but are **emergency-only** accounts. They are ignored by normal login and are reachable only via `POST /lb/admin/auth/emergency` when `ADMIN_EMERGENCY_LOGIN=true`.

| Capability | Admin | Super Admin |
|---|:---:|:---:|
| View dashboard, metrics, backends, requests, errors | ✅ | ✅ |
| Enable/disable backends | ✅ | ✅ |
| Trigger health checks / reset a circuit breaker | ✅ | ✅ |
| Change routing strategy and backend weights | ✅ | ✅ |
| Enable/disable maintenance mode | — | ✅ |
| View audit trail | — | ✅ |
| Revoke every admin session | — | ✅ |

Within the control plane the mapped backend roles have the capabilities above. The dashboard is built with **shadcn/ui** primitives on Tailwind CSS and subscribes to an authenticated SSE feed (`GET /lb/admin/events`) that triggers immediate refreshes for state, health and audit changes; periodic polling remains as a fallback.

The browser session is a signed **HTTP-only, SameSite=Strict cookie**. State-changing requests also require a CSRF token (double-submit cookie + JWT-bound token). Bearer tokens are available only through `POST /lb/admin/auth/token` for automation; the dashboard never stores tokens in localStorage.

Dashboard features:

- KPI overview: total requests, requests/min, active/unhealthy backends, average response time, 5xx error rate, successes, failures, uptime.
- Charts: traffic over time, backend distribution, latency comparison, 5xx history, regional distribution.
- Backend cards: region, healthy/unhealthy, circuit state, EWMA latency, requests, success rate, failure count, last health check, weight, host.
- Controls: enable/disable, run individual/all health checks, reset circuit breaker, change strategy, edit weights.
- Live request/error buffer with filters, detail expansion, request-ID copy.
- Audit trail for logins, backend changes, routing, maintenance, and session revocation.
- Dark/light mode, responsive sidebar, keyboard-accessible dialogs and controls.

**Important:** dashboard metrics, logs, and controls are scoped to the gateway process. With multiple gateway instances, each has its own view; see [Multi-instance operation](#12-persistence-and-multi-instance-operation).

---

## 8. API surface

### System / health

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/healthz` | Public | Process liveness (Render health check) |
| `GET` | `/readyz` | Public | Gateway readiness based on at least one selectable backend |
| `GET` | `/lb/status` | Admin session/bearer or `X-Status-Token` | Protected operational snapshot (no backend hosts) |

### Admin API (`/lb/admin`)

| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/auth/login` | Public + rate limited | Backend-authenticated cookie session + CSRF token; accepts `identifier`, `password`, optional `totpCode`/`recoveryCode` |
| `POST` | `/auth/token` | Public + rate limited | Backend-authenticated bearer token for automation |
| `POST` | `/auth/emergency` | Public + rate limited, only when enabled | Emergency env-account login; disabled by default |
| `GET` | `/auth/config` | Public | Backend-login availability, emergency-login flag, fleet health |
| `POST` | `/auth/logout` | Public | Clear cookies |
| `GET` | `/auth/me` | Admin/Super Admin | Session, backend identity, and capabilities |
| `GET` | `/events` | Admin/Super Admin | Authenticated SSE stream of state, health and audit change events |
| `GET` | `/overview` | Admin/Super Admin | Dashboard data, charts, summaries, recent requests |
| `GET` | `/backends` | Admin/Super Admin | Backend fleet snapshots |
| `GET` | `/backends/:id` | Admin/Super Admin | One backend |
| `PATCH` | `/backends/:id` | Admin/Super Admin | Enable/disable or update weight (CSRF for cookie auth) |
| `POST` | `/backends/:id/health-check` | Admin/Super Admin | Immediate health probe |
| `POST` | `/backends/:id/circuit/reset` | Admin/Super Admin | Reset breaker + recheck |
| `POST` | `/health-checks` | Admin/Super Admin | Probe all enabled backends |
| `GET` / `PATCH` | `/routing` | Admin/Super Admin | Read/update strategy |
| `GET` | `/logs` | Admin/Super Admin | Filtered bounded request log |
| `GET` | `/errors` | Admin/Super Admin | Gateway/backend/health errors |
| `GET` | `/config` | Admin/Super Admin | Sanitized effective configuration, including Mongo persistence status |
| `GET` | `/audit` | Super Admin | Administrator audit trail (Mongo history merged with live buffer) |
| `POST` | `/maintenance` | Super Admin | Reject API traffic with 503 while keeping admin available |
| `POST` | `/sessions/revoke` | Super Admin | Invalidate every admin session |

Full request/response schemas, examples, and frontend integration guidance: [`API_DESIGN.md`](API_DESIGN.md) and [`openapi.yaml`](openapi.yaml).

### Business API traffic

Everything not reserved is proxied. Reserved prefixes:

- `/healthz`
- `/readyz`
- `/lb/admin/*`
- `/lb/status`
- `/admin` and `/admin/*`
- Exact `/healthz`, `/readyz`, `/lb/status` are reserved only for their methods/patterns; backend `/health` is proxied normally.

The existing API prefix (`/api/v1/...`) and all 656 observed routes pass through unchanged. `/docs` and `/docs/json` also pass through.

---

## 9. Load balancing

### Default: Round Robin

Each new request selects the next healthy, enabled, circuit-eligible backend in registry order:

```
Domestic-1 → Domestic-2 → Domestic-3 → Domestic-4 → Domestic-5 → repeat
```

Selection is synchronous inside Node's event loop, so concurrent request arrival cannot corrupt the cursor. Unhealthy, disabled, and open-circuit nodes are skipped. Retries add the failed backend to an exclusion set so another node is preferred when available.

### Optional strategies

- **Weighted Round Robin** — smooth weighted selection using each backend's persisted weight (1–100).
- **Least Connections** — selects the healthy backend with the lowest `(activeConnections + 1) / weight` score.

Admins can switch strategies at runtime; the choice is persisted when `STATE_FILE` is writable or MongoDB is connected. When both are configured, MongoDB is hydrated at startup and remains authoritative for gateway state.

### Region reality (no false geo claims)

The default strategy is **ordinary Round Robin**, not geo-routing and not latency-aware. All five domestic nodes receive an equal 20% share of traffic. The dashboard displays backend labels for operator visibility only; it does not claim geographic optimization.

The architecture is ready for future region-aware, latency-aware, geo-aware, and region-failover strategies. Those require additional policy and observability inputs (client geography, region health, target latency) and are not enabled by default.

---

## 10. Health, failover, and circuit breaking

### Health check

```http
GET <backend>/health
Accept: application/json
User-Agent: LCCG-LB-HealthCheck/1.0
X-Gateway-Id: <instance>
X-LB-Health-Check: <probe-id>
X-Gateway-Secret: <only when configured>
```

A backend is healthy only when:

1. HTTP status is 2xx,
2. the body is valid JSON,
3. the JSON `status` field is present, and
4. the status is in `HEALTH_ACCEPTED_STATUSES` (default: `healthy`).

This specifically catches the real LCCG behavior of returning **HTTP 200 with `status: "degraded"`**. It is not a domain-only check.

- Health rows show latency, last check, consecutive failures, success/failure counters, and last error in the admin UI.
- Probes run with bounded concurrency and jitter so backend services are never flooded.
- Unhealthy nodes are excluded from selection immediately after the threshold.
- Recovery requires `HEALTH_RECOVERY_THRESHOLD` consecutive successes (default 2), then the circuit breaker is closed and traffic resumes automatically.
- Manual admin checks are also available.

**Current live observation:** multiple existing backends report `degraded` when Redis is down while MongoDB remains up. With the strict default (`healthy` only), those nodes are excluded. If Redis is non-critical for your API workloads, set:

```dotenv
HEALTH_ACCEPTED_STATUSES=healthy,degraded
```

and verify the actual business endpoints before relying on degraded nodes. This is a deliberate safety decision, not an assumption.

### Cold starts

Render free services can take longer than 3 seconds to wake. The gateway will mark them unhealthy, but continues probing, which wakes them; automated recovery requires two successful checks. For a free-tier fleet consider:

```dotenv
HEALTH_CHECK_TIMEOUT_MS=15000
HEALTH_CHECK_INTERVAL_MS=30000
```

The required/default 3s/10s settings are retained in `.env.example` and can be tuned without code changes. A paid always-on plan avoids this class of cold-start noise.

### Circuit breaker

Per backend state machine:

- **closed** — normal traffic.
- **open** — after N consecutive proxy failures or a health-threshold failure; no traffic until cooldown.
- **half-open** — after cooldown, exactly one probe request may pass.

Success closes the breaker; failure reopens it. Health recovery also closes a breaker that was opened by a health failure. Manual reset is available from the dashboard. Circuit state, consecutive failures, opened time, and next-probe time are exposed to admins.

### All backends down

When no backend can be selected, the gateway returns:

```http
HTTP/1.1 503 Service Unavailable
Retry-After: 5
Content-Type: application/json
X-Request-Id: ...
```

```json
{
  "error": "Service Unavailable",
  "message": "All backend services are currently unavailable. Please retry shortly.",
  "statusCode": 503,
  "requestId": "...",
  "code": "ALL_BACKENDS_UNAVAILABLE"
}
```

No backend URLs or internal details are exposed.

---

## 11. Retry and transaction safety

### Automatic retry policy

- **Only `GET` and `HEAD`** are retried. `RETRY_METHODS` is validated and cannot be configured to include unsafe methods.
- Retries only occur **before any response headers/body have been sent to the client**.
- Eligible failures: connection errors/timeouts before response, and configured upstream statuses `502,503,504`.
- A retried request excludes previously tried backends; if no other eligible backend exists, the gateway returns its own meaningful 503.
- `429`, `4xx`, and application `500` responses are not blindly retried.
- GET/HEAD requests carrying a body (`Content-Length > 0` or `Transfer-Encoding`) are not retried because the body stream cannot be safely replayed.
- `X-Request-Id` is stable across attempts; attempt failures are recorded in the error log.
- `Idempotency-Key` is forwarded exactly as received and never logged.

### Non-idempotent operations are never auto-retried

Examples confirmed from the live OpenAPI document:

- `POST /api/v1/parcels/` (parcel/shipment creation)
- `POST /api/v1/parcels/bulk`
- `POST /api/v1/payments/`
- `POST /api/v1/payments/{id}/execute`
- `POST /api/v1/customer/wallet/pay`
- `POST /api/v1/finance/wallets/{merchantId}/top-up`
- `POST /api/v1/finance/settlements/{id}/process`
- `POST /api/v1/locker-payments/{id}/sandbox-pay`

A failed POST is returned to the caller once; the gateway never duplicates the business request. The automated test suite explicitly verifies that a POST shipment creation is sent to exactly one backend even with an idempotency key.

> The gateway cannot implement backend-side idempotency for you. Backends should still honor `Idempotency-Key` where available. LCCG-LB's guarantee is that **it** will not duplicate unsafe transactions.

---

## 12. Persistence and multi-instance operation

- No Redis requirement.
- The API data plane does not use the backends' MongoDB. The gateway can optionally connect to an **independent** MongoDB (`MONGODB_URI`) for its own control state and durable audit trail.
- Admin sessions are stateless JWTs, not in-memory session records.
- Metrics, request logs, and error logs are bounded in memory. Audit events also stay in a bounded in-memory buffer, while MongoDB optionally stores the durable copy with a TTL (`MONGODB_AUDIT_RETENTION_DAYS`).
- Control state (`routingStrategy`, backend enable/weight overrides, token version, maintenance mode) can be persisted atomically to `STATE_FILE` and/or MongoDB. If Mongo is configured and reachable at startup, its document is hydrated into the gateway; otherwise the file/in-memory fallback is used.
- If MongoDB is configured but unreachable, the gateway keeps serving unless `MONGODB_REQUIRED=true`; `/lb/admin/config` reports the degraded persistence status.
- Render service config mounts a 1 GB disk at `/app/data` and sets `STATE_FILE=/app/data/gateway-state.json`. If the disk is removed, file-backed admin changes are lost on restart/redeploy.
- Rate limiting uses an in-process memory store.

**Multiple LCCG-LB instances:** health checks and proxying work independently, but metrics/logs/rate limits are per process and request telemetry is not shared. Control state and audit history can be shared through MongoDB, while the realtime SSE feed remains local to each gateway process. The blueprint is intentionally a single gateway instance. Deploy one instance for deterministic admin control.

---

## 13. Security

Implemented controls:

- **Admin authentication** is delegated to the live backend fleet. Only backend `ADMIN`/`SUPER_ADMIN` roles are accepted, backend 2FA challenges pass through, and the fleeting backend session is revoked. Emergency env accounts use scrypt hashes (N=16384, r=8, p=1), never plaintext, and are disabled unless `ADMIN_EMERGENCY_LOGIN=true`.
- **JWT** HS256, issuer/audience restricted, token version for global revocation, 8-hour default lifetime. A missing/placeholder signing secret is replaced by a strong secret persisted with `0600` permissions in the state directory, or can be supplied explicitly via `ADMIN_JWT_SECRET`.
- **Cookies** HTTP-only, Secure in production, SameSite=Strict. CSRF token is bound into the JWT and also double-submitted.
- **Roles** enforced server-side; superadmin-only audit/maintenance/session revocation.
- **CORS** exact-origin allowlist; wildcard rejected; same-origin dashboard allowed; preflight handled at the gateway. Known Cross Cart custom domains and live Vercel portals are built in, and `CORS_ORIGINS` adds deployment-specific origins.
- **Security headers** via Helmet; HSTS in production; dashboard CSP with no inline scripts.
- **Rate limiting** for API traffic, admin APIs, and failed logins.
- **Body limit** enforced for declared and chunked uploads while streaming.
- **Request smuggling mitigation** rejects requests with both `Content-Length` and `Transfer-Encoding`; hop-by-hop headers are stripped.
- **Cookie isolation:** gateway admin cookies (`lccg_admin`, `lccg_csrf`) are stripped from proxied requests and filtered from upstream `Set-Cookie` responses. Backend application cookies are preserved.
- **CORS isolation:** upstream CORS headers are discarded so a backend cannot weaken the gateway's allowlist.
- **Secret redaction:** structured logs never include request bodies, authorization headers, passwords, tokens, or configured secrets.
- **Admin APIs** return `Cache-Control: no-store`.
- **Protected status:** `/lb/status` requires an admin session or `X-Status-Token`; it omits backend hosts.
- **Backend shared secret:** optional outbound `X-Gateway-Secret` is implemented. **Adding the header alone is not access control.** Existing backends must validate it before direct access can be restricted. See the migration plan.

Full migration plan: [`docs/SECURITY_MIGRATION.md`](docs/SECURITY_MIGRATION.md).

---

## 14. Render deployment guide

### 14.1 Push the project to GitHub

```bash
git init
git add .
git commit -m "feat: LCCG-LB central API gateway and admin control plane"
git branch -M main
git remote add origin https://github.com/YOUR_ORG/cross-cart-local-load-balancer.git
git push -u origin main
```

Never commit `.env` or any generated secret. The lockfiles are intentionally included for reproducible Docker builds.

### 14.2 Deploy with the Render Blueprint

1. Render Dashboard → **New** → **Blueprint**.
2. Connect the repository. Render reads [`render.yaml`](render.yaml).
3. Service name: `lccg-lb` (Render's URL-safe name; display label can be **LCCG-LB**).
4. Runtime: Docker · Region: **Oregon** · Plan: **0.5c-512mb** paid plan (the previous “Starter”; a disk requires a paid plan).
5. Port: **10000** · Health check path: **`/healthz`**.
6. Persistent disk: **1 GB at `/app/data`** (included in `render.yaml`).
7. Fill the `sync: false` secrets:
   - `ADMIN_USERNAME`
   - `ADMIN_PASSWORD_HASH` (single quotes are not needed in the Render UI; paste the whole `scrypt$...` hash)
   - `SUPER_ADMIN_USERNAME`
   - `SUPER_ADMIN_PASSWORD_HASH`
   - `PUBLIC_BASE_URL` (`https://<your-service>.onrender.com`)
   - `CORS_ORIGINS` (frontend origins, comma separated)
   - `BACKEND_SHARED_SECRET` (optional; see migration plan)
   - `ADMIN_JWT_SECRET` is optional. If blank or left as a placeholder, the gateway generates a strong secret once and persists it under `/app/data` (or `ADMIN_JWT_SECRET_FILE`). Set it explicitly if you want controlled rotation.
   - `LB_STATUS_TOKEN` is auto-generated by the Blueprint when present. Otherwise a blank token simply requires admin auth for `/lb/status`.
8. Deploy. Wait for `/healthz` to pass and `/readyz` to return 200.
9. Run the post-deploy smoke test:

```bash
SMOKE_ADMIN_IDENTIFIER='admin@example.com' SMOKE_ADMIN_PASSWORD='...' \
SMOKE_STATUS_TOKEN='...' \
npm run smoke -- --url https://cross-cart-local-load-balancer.onrender.com
```

Do not use the admin password in shell history on shared machines; prefer a temporary environment or a password manager.

### 14.3 Manual Render Web Service equivalent

| Setting | Value |
|---|---|
| Type | Web Service |
| Name | LCCG-LB (URL-safe `lccg-lb`) |
| Runtime | Docker |
| Region | Oregon |
| Plan | Paid (0.5c-512mb or higher; disk requires paid) |
| Dockerfile | `./Dockerfile` |
| Docker context | `.` |
| Port | `10000` (set `PORT=10000`) |
| Health check path | `/healthz` |
| Persistent disk | 1 GB → `/app/data` |
| Auto deploy | On commit |

Environment variables: see `.env.example` and `render.yaml`. Required secrets: both admin hashes, JWT secret, superadmin hash. `NODE_ENV=production`, `ADMIN_COOKIE_SECURE=true`, `TRUST_PROXY=1`.

**Free-plan caveat:** free Render services sleep and have no persistent disks. Admin toggles/weights then reset on restart, and cold starts can exceed the default health timeout. Use a paid plan for production. If testing free, remove the `disk` block and understand the state/cold-start limitations.

**Disk caveat:** attaching a persistent disk prevents Render zero-downtime deploys and prevents scaling the service beyond one instance. LCCG-LB is designed as a single control-plane instance; the tradeoff is deliberate and documented in [Persistence and multi-instance operation](#12-persistence-and-multi-instance-operation).

### 14.4 Deploy the admin dashboard separately on Vercel

The dashboard is included in the Render Docker image at `/admin`, but it can also be deployed standalone on Vercel. A same-origin Vercel serverless proxy is included so HTTP-only cookies and CSRF continue to work without third-party-cookie issues.

**Vercel project settings**

| Setting | Value |
|---|---|
| Root Directory | `admin` |
| Framework | Vite |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Install Command | `npm ci` |

**Vercel environment variables**

| Key | Value | Scope |
|---|---|---|
| `VITE_BASE_PATH` | `/` | Build-time public |
| `VITE_ADMIN_API_ROOT` | `/api/gateway` | Build-time public |
| `VITE_ADMIN_API_PROXY` | `1` | Build-time public |
| `GATEWAY_ORIGIN` | `https://cross-cart-local-load-balancer.onrender.com` | Server-only function secret/config |

The browser calls `https://YOUR-ADMIN.vercel.app/api/gateway`; the function in `admin/api/gateway.js` relays only `/lb/admin/*` to the fixed Render gateway. It forwards cookies, CSRF and authorization headers, relays multiple `Set-Cookie` headers, strips browser Origin/Vercel headers, caps admin bodies at 1 MiB, and rejects paths outside `/lb/admin`.

**Do not** set `VITE_BASE_PATH=/` in the Render Docker environment; the Render build uses `/admin/`. Do not put backend secrets, JWT secrets, or admin passwords in `VITE_*` variables.

**Operational note:** the gateway’s admin/login rate limiter sees the Vercel function’s egress IP when the Vercel proxy is used, not each administrator’s browser IP. Tune `ADMIN_RATE_LIMIT_MAX` and `LOGIN_RATE_LIMIT_MAX`, or use the Render-served dashboard as the fallback. The Vercel proxy does not proxy business API traffic, only the admin control plane.

Detailed guide: [`admin/README.md`](admin/README.md). After deploying, run the smoke checks against the Render gateway, then test the Vercel login and dashboard in a browser.

### 14.5 Point clients at the gateway

Change frontend/environment API base URLs from individual `https://lccg*.onrender.com` hosts to:

```text
https://cross-cart-local-load-balancer.onrender.com
```

Keep the existing `/api/v1/...` paths and `Authorization`/`X-API-Key` headers exactly as they are. Known Cross Cart custom domains and live Vercel portals are allowed by default; add any new browser origin to `CORS_ORIGINS`.

Do not expose the backend shared secret in frontend code. LCCG-LB adds it server-side.

---

## 15. Backend integration and migration

The gateway is path-transparent. No existing API route needs to be recreated or prefixed.

1. **Deploy LCCG-LB** and verify all configured `/health` checks from the gateway dashboard.
2. **Configure CORS** for each frontend origin.
3. **Switch clients** to the gateway base URL and verify request/response behavior in staging or with a small traffic slice.
4. **Keep backends public temporarily** for rollback.
5. **Add shared-secret validation to backends** (`X-Gateway-Secret`, `X-Gateway-Id`) and exempt only deliberately public endpoints. This requires a backend deployment; the gateway does not claim this is active until you implement it.
6. **Restrict direct backend access** using Render private networking, an IP allowlist/WAF, or backend middleware that rejects requests without the shared secret.
7. **Rotate** the shared secret, admin credentials, JWT secret, and status token as needed.
8. **Remove direct backend URLs** from frontend configuration and documentation.

Rollback: point clients back to their previous backend URLs and remove the new CORS requirement. Backends are never modified by LCCG-LB, so rollback does not require backend changes.

Detailed phased plan and code-level guidance: [`docs/SECURITY_MIGRATION.md`](docs/SECURITY_MIGRATION.md).

---

## 16. Testing and verification

### 16.1 Automated tests

```bash
npm test
```

The suite uses real loopback HTTP mock backends and exercises the full gateway, not just unit mocks. It covers:

- Round Robin distribution and 60-request concurrency correctness
- Weighted Round Robin and Least Connections
- Unhealthy backend exclusion and automatic recovery
- HTTP 200 `degraded` health validation (not domain-only)
- All-backends-down 503 and readiness behavior
- Circuit breaker open/half-open/close
- Safe GET retry on 503 and connection failure
- No retry / no duplicate shipment creation for POST
- Request ID propagation, header/cookie/CORS isolation
- Method/path/query/body/status/response-body preservation
- Multipart upload streaming
- Streamed upstream responses
- Request body limits
- Backend-authenticated admin login: role mapping, unauthorized backend roles, 2FA challenge, emergency-login gating
- Authenticated SSE change stream and anonymous rejection
- Cookie flags, CSRF, role enforcement, bearer automation, status token
- MongoDB unreachable fallback: gateway remains available and reports degraded persistence
- Admin backend disable and traffic re-routing
- Maintenance mode and global session revocation
- Graceful shutdown drains an in-flight request and stops new connections
- Rate limiting

**Executed result on 2026-12-06:** `8 test files passed, 40 tests passed` in ~17s (the Mongo fallback test includes its connection timeout).

### 16.2 Local load test

The repository includes a dependency-free load generator and a reproducible local benchmark harness.

Single scenario:

```bash
npm run loadtest -- --url http://127.0.0.1:10000 --path /api/v1/health --concurrency 50 --duration 10
```

Full 5 / 50 / 100 / 500 controlled benchmark:

```bash
npm run build:server
npm run benchmark:local
```

**Executed local loopback measurements (2026-12-06):**

| Concurrency | Requests in ~6s | Throughput | p50 | p95 | p99 | Failures |
|---:|---:|---:|---:|---:|---:|---:|
| 5 | 31,471 | 5,243 req/s | 0.71 ms | 1.76 ms | 5.95 ms | 0 |
| 50 | 28,027 | 4,665 req/s | 9.74 ms | 17.13 ms | 22.40 ms | 0 |
| 100 | 13,091 | 2,172 req/s | 44.54 ms | 69.12 ms | 88.34 ms | 0 |
| 500 | 29,598 | 4,864 req/s | 95.42 ms | 129.35 ms | 332.43 ms | 0 |

Environment: Node v26.13.1, Windows 10.0.26300, 8 logical CPUs, 8 GiB RAM, rate limiting disabled, loopback gateway + five loopback mock backends. Local loopback measurements are CPU/scheduler-sensitive and varied between runs; treat them as indicative only.

> These are **local loopback harness results**, not Render production benchmarks. No claim is made about Render network throughput, cross-region latency, or capacity under real backend load. Re-run the harness in your deployment environment with rate limits and real services as appropriate.

### 16.3 Live integration check

`npm run live-check` starts the gateway locally against the configured real backends and sends **read-only** requests (`/health`) through the proxy, validates the admin dashboard/login, and shuts down gracefully. It requires `LIVE_CHECK_ALLOW_LIVE=1`.

**Executed on 2026-12-06 against the five real Render backends (with conservative cold-start overrides and `HEALTH_ACCEPTED_STATUSES=healthy,degraded` because Redis was degraded):**

```text
PASS readiness: ready, 4/5 healthy backends
PASS liveness: HTTP 200
PASS admin UI: HTTP 200
Proxy /health results: HTTP 200/degraded 439.74ms | ... | HTTP 200/healthy 162.58ms | ...
PASS admin control plane: signed in as admin; 5/5 active; 5 req/min
```

This proves live backend connectivity, real health parsing, transparent proxying, the built dashboard, and authenticated admin APIs. It does not write business data.

### 16.4 Post-deploy smoke test

```bash
npm run smoke -- --url https://cross-cart-local-load-balancer.onrender.com \
  --status-token "$LB_STATUS_TOKEN"
```

Optionally set `SMOKE_ADMIN_IDENTIFIER` (backend phone/email) and `SMOKE_ADMIN_PASSWORD` to exercise backend login, `/auth/me`, overview, and logout. Add `SMOKE_ADMIN_TOTP` or `SMOKE_ADMIN_RECOVERY_CODE` for 2FA accounts.

### 16.5 Vercel admin proxy verification

Executed locally:

- Vite production build with Vercel env (`VITE_BASE_PATH=/`, API proxy variables) succeeded and emitted root-relative assets.
- The serverless proxy was exercised against a live loopback gateway: login, multiple `Set-Cookie` cookies, CSRF/cookie forwarding, and authenticated `/auth/me` all passed.
- Invalid `/lb/admin`-external target paths were rejected.
- Vercel and Render configuration files were JSON/YAML/schema validated.

The Vercel app itself was not deployed here (no Vercel account in this environment). After deployment, verify the login page, browser cookies, CSRF mutation, and a backend control action from the Vercel URL.

### 16.6 Docker validation status

The Dockerfile is a standard multi-stage Node 24 build, but **Docker was not available in the authoring environment**, so the image build was not executed here. The TypeScript build and Vite production build were executed and passed. Run:

```bash
docker compose build
docker compose up
```

on a Docker-enabled machine before the first production deploy. See [`docs/TESTING.md`](docs/TESTING.md) for the full verification matrix.

---

## 17. Monitoring and logging

Structured Pino JSON logs include:

- request ID, method, sanitized route, status, duration
- backend ID/region when selected
- error codes for failed attempts
- admin actor for admin requests
- health transitions (healthy/unhealthy)
- shutdown lifecycle

Metrics and admin logs are bounded and visible in the dashboard. No request bodies, passwords, tokens, payment data, or authorization headers are logged. Query strings are stripped, and parameterized path segments (tracking numbers, UUIDs, ObjectIds, opaque identifiers) are normalized to `:id`/`:token` in telemetry so identifiers and secrets in paths are not persisted.

Operational endpoints:

- `GET /healthz` — liveness (Render health check)
- `GET /readyz` — readiness (at least one selectable backend)
- `GET /lb/status` — protected machine-readable snapshot

The admin dashboard polls overview/backends every 5s and errors every 15s. Logs poll every 5s when auto-refresh is enabled. The UI pauses polling in background tabs.

For external uptime monitoring, set `LB_STATUS_TOKEN` and call `/lb/status` with `X-Status-Token`. Do not use the admin password for uptime monitors.

---

## 18. Troubleshooting

Start with [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md). Common cases:

- **Dashboard login fails over HTTP** — `ADMIN_COOKIE_SECURE=true` requires HTTPS. Use `false` only for local HTTP.
- **All 503s / not ready** — inspect `/lb/status` and dashboard backend cards. If backends report `degraded`, decide whether `HEALTH_ACCEPTED_STATUSES` should include it.
- **Backends cold-starting on Render** — raise `HEALTH_CHECK_TIMEOUT_MS`; required recovery is two consecutive successes.
- **CORS error** — add the exact frontend origin to `CORS_ORIGINS`; wildcards are rejected.
- **413** — body exceeds `MAX_REQUEST_BODY_BYTES` or the platform request limit.
- **429** — gateway rate limit (check `RateLimit` headers) or backend rate limits; the gateway preserves upstream 429s.
- **Session lost after redeploy** — ensure the Render disk is mounted at `/app/data` and `STATE_FILE=/app/data/gateway-state.json`; also confirm the JWT secret did not change.
- **Admin UI 503** — the image was not built with the admin stage; run `npm run build:admin`.

---

## 19. Production readiness checklist

See [`docs/PRODUCTION_READINESS.md`](docs/PRODUCTION_READINESS.md) for the full checklist. Minimum before go-live:

- [ ] Backend `ADMIN`/`SUPER_ADMIN` account verified; optional emergency scrypt hashes generated with no placeholders
- [ ] 32+ byte JWT secret and optional status token generated and stored in Render secrets
- [ ] `NODE_ENV=production`, `ADMIN_COOKIE_SECURE=true`, correct `PUBLIC_BASE_URL`
- [ ] Exact CORS origin allowlist; wildcard impossible
- [ ] Render disk 1 GB at `/app/data`; `STATE_FILE` set there
- [ ] Health acceptance policy reviewed against current Redis-degraded behavior
- [ ] `TRUST_PROXY` validated for the Render/Cloudflare chain
- [ ] Rate limits and request-body limits reviewed against real traffic
- [ ] Dashboard smoke test and backend-authenticated admin APIs pass
- [ ] Backend `ADMIN`/`SUPER_ADMIN` test account and 2FA path verified
- [ ] `MONGODB_URI` configured on a separate control-plane database, or intentional file/memory fallback documented
- [ ] `/lb/status` monitored externally with a scoped token
- [ ] Backend shared-secret enforcement and direct-access restriction migration planned
- [ ] Docker image built and smoke-tested in a Docker-enabled environment
- [ ] Rollback path to direct backend URLs retained until confidence is established
- [ ] Single-instance control plane decision documented

---

## 20. Known limitations

- **HTTP only.** WebSocket upgrades and HTTP/2 end-to-end proxying are not implemented; Render terminates TLS and HTTP/2 at its edge. Existing REST/JSON/multipart traffic is supported.
- **No geographic or latency optimization by default.** Round Robin gives each of the five domestic backends an equal 1/5 (20%) share of traffic.
- **Process-local telemetry and rate limits.** Multiple gateway instances do not share metrics/logs/rate-limit state. Control state and audit history can be shared through optional MongoDB, but SSE updates are process-local.
- **Health acceptance is configurable but static.** There is no per-dependency (e.g., Redis-only) routing policy.
- **Admin identity comes from the backend fleet.** The gateway has no separate user directory or password-reset UI; role and 2FA policy are owned by the LCCG backend. Emergency env accounts are disabled by default.
- **Direct backend access cannot be blocked by LCCG-LB alone.** The existing public Render services must validate the shared secret or be network-restricted.
- **Gateway request bodies are streamed, not inspected.** Application-level validation remains the backends' responsibility.
- **Auto-retry is intentionally restricted** to GET/HEAD; this is a safety property, not an omission.
- **State file is single-instance.** Render disk persistence is required for admin changes to survive restarts.
- **Docker/Render deployment was not executed in the authoring environment.** Local TypeScript/Vite builds, integration tests, live proxying, and load harness were executed.

---

## 21. Documentation index

- [`API_DESIGN.md`](API_DESIGN.md) — complete gateway/admin API design, roles, lifecycle, schemas, integration guidance
- [`openapi.yaml`](openapi.yaml) — OpenAPI 3.0 contract for system and admin APIs
- [`docs/BACKEND_CONTRACT.md`](docs/BACKEND_CONTRACT.md) — verified existing backend behavior
- [`docs/SECURITY_MIGRATION.md`](docs/SECURITY_MIGRATION.md) — phased plan to lock down direct backend access
- [`docs/TESTING.md`](docs/TESTING.md) — test matrix, commands, measured results
- [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) — operational runbook
- [`docs/PRODUCTION_READINESS.md`](docs/PRODUCTION_READINESS.md) — go-live checklist
- [`docs/LOAD_TEST_RESULTS.md`](docs/LOAD_TEST_RESULTS.md) — measured local benchmark details
- [`admin/README.md`](admin/README.md) — Vercel frontend deployment and proxy details

---

## 22. Ownership

Cross Cart Global International Express — internal gateway infrastructure. Treat credentials, backend shared secrets, JWT secrets, and administrator sessions as production secrets.
