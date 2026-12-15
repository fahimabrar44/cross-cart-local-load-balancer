# LCCG-LB API Design

Frontend ↔ gateway ↔ backend control contract for the Cross Cart Global central load balancer.

- **Gateway service:** `LCCG-LB` (`lccg-lb`)
- **Data-plane entry point:** `https://<gateway-host>` (all paths not reserved)
- **Admin UI:** `https://<gateway-host>/admin`
- **Admin API root:** `https://<gateway-host>/lb/admin`
- **OpenAPI contract:** [`openapi.yaml`](openapi.yaml)
- **Existing backend API contract:** transparent; verified OpenAPI at backend `/docs/json` (656 operations)

This document is the source of truth for the React admin dashboard and any automation that controls the gateway. Business API traffic remains the existing Cross Cart API and is not reshaped by LCCG-LB.

---

## 1. Design principles

1. **Transparent data plane.** Path, method, query, headers, body, status, response body, and relevant response headers are preserved. No `/api/v1/*` routes are reimplemented.
2. **Separate control plane.** Admin APIs live under `/lb/admin`; the SPA lives under `/admin`; system probes live at `/healthz`, `/readyz`, `/lb/status`.
3. **No silent duplication.** Unsafe HTTP methods are never automatically retried.
4. **Only backend Admin and Super Admin can authenticate.** The gateway verifies credentials against the live backend fleet; there is no public dashboard data API.
5. **No database dependency by default.** Control state is optionally file-backed and can additionally use an independent MongoDB for state plus durable audit retention. Operational telemetry remains bounded in memory.
6. **Explicit scope.** Metrics, logs, rate limits, and controls belong to one gateway process. MongoDB shares control state and audit history, but multi-instance telemetry aggregation is deliberately out of scope.
7. **No false claims.** Default Round Robin is equal, not geographic or latency-aware.

---

## 2. Roles and capabilities

| Capability | `admin` | `superadmin` |
|---|:---:|:---:|
| View overview, backend health, requests, errors | ✅ | ✅ |
| Enable/disable backends | ✅ | ✅ |
| Trigger health checks / reset circuits | ✅ | ✅ |
| Change routing strategy / weights | ✅ | ✅ |
| View audit log | — | ✅ |
| Maintenance mode | — | ✅ |
| Revoke all admin sessions | — | ✅ |

Roles are enforced in the server. UI hiding is only a convenience. Backend roles are mapped as `SUPER_ADMIN → superadmin` and `ADMIN → admin`; every other backend role is rejected with `403 ACCOUNT_NOT_AUTHORIZED`.

Capabilities returned by `GET /lb/admin/auth/me` and login:

```json
{
  "canManageBackends": true,
  "canManageRouting": true,
  "canViewLogs": true,
  "canViewAudit": false,
  "canManageMaintenance": false,
  "canRevokeSessions": false
}
```

---

## 3. Authentication

### 3.1 Browser session (default dashboard flow)

`POST /lb/admin/auth/login` with the administrator's backend `identifier` (phone or email) and `password`:

- The gateway selects one healthy backend and sends the credentials once to `POST /api/v1/auth/login`.
- Only backend roles `ADMIN` and `SUPER_ADMIN` are accepted and mapped to gateway roles.
- If the backend returns `428 TWO_FACTOR_REQUIRED`, the gateway returns the same challenge without creating a session. The client resubmits with `totpCode` or `recoveryCode`.
- The fleeting backend access token is revoked immediately and is never placed in a gateway cookie.
- Sets `lccg_admin` — signed JWT, **HttpOnly**, SameSite=Strict, Secure in production, 8h default.
- Sets `lccg_csrf` — readable random token for double-submit CSRF.
- Returns the CSRF token and user/capabilities. It does **not** return the access token in cookie mode.

Subsequent requests use `credentials: 'include'` (same-origin) and automatically include the cookie.

For any cookie-authenticated `POST`, `PATCH`, `PUT`, or `DELETE`, the client **must** send:

```http
X-CSRF-Token: <same value as lccg_csrf cookie>
```

The server validates the header against both the cookie and the JWT-bound CSRF claim.

### 3.2 Bearer token (automation)

`POST /lb/admin/auth/token` accepts the same backend credentials and returns `accessToken` **without** setting cookies. Send:

```http
Authorization: Bearer <accessToken>
```

CSRF is not required for bearer-authenticated mutations because there is no ambient cookie.

### 3.3 Session lifecycle

- JWT algorithm: HS256; issuer `lccg-lb`; audience `lccg-lb-admin`.
- Claims include subject (backend email/phone/user id), mapped role, token version, type, CSRF token, JTI, issue/expiry, auth source, and the verifying backend identity.
- `POST /lb/admin/sessions/revoke` (Super Admin) increments the persisted token version and clears the current cookies. All previously issued admin tokens become invalid immediately.
- Logout clears cookies but cannot revoke an already-copied bearer token; use global revocation or rotate `ADMIN_JWT_SECRET`.
- Normal admin identity comes from the backend fleet. `ADMIN_USERNAME`/`SUPER_ADMIN_USERNAME` env accounts are emergency-only and disabled unless `ADMIN_EMERGENCY_LOGIN=true`.

### 3.4 CSRF errors

```json
{
  "error": "Forbidden",
  "message": "The CSRF token is missing or invalid. Reload the dashboard and try again.",
  "statusCode": 403,
  "requestId": "…",
  "code": "CSRF_VALIDATION_FAILED"
}
```

---

## 4. Namespace and routing rules

| Path | Behaviour |
|---|---|
| `GET /healthz` | Gateway liveness (public) |
| `GET /readyz` | Gateway readiness (public) |
| `GET /lb/status` | Protected gateway/backend snapshot |
| `/lb/admin/*` | Admin API (auth required except login/logout) |
| `/admin`, `/admin/*` | React dashboard (login page is public; data APIs are authenticated) |
| Everything else | Streaming proxy to a selected backend, unchanged |

Existing backend `/health` is **not** reserved and is proxied. Upstream `/docs`, `/docs/json`, `/api/v1/*`, static assets, arbitrary methods, and query strings remain functional.

The admin UI reserves the `/admin` prefix. If an existing backend has a business route under `/admin`, rename or access it through a different prefix before adopting the gateway.

---

## 5. Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant G as LCCG-LB
  participant R as Backend Registry
  participant B as Backend
  participant M as Metrics/Logs

  C->>G: HTTP request + X-Request-Id?
  G->>G: request ID, size/framing checks, CORS, rate limit
  G->>R: select healthy, enabled, circuit-eligible backend
  alt no backend
    G-->>C: 503 ALL_BACKENDS_UNAVAILABLE
  else backend selected
    G->>B: same method/path/query/headers/body
    B-->>G: status, headers, streamed body
    G->>G: strip unsafe/hop-by-hop/CORS headers, add gateway headers
    G-->>C: streamed response
    G->>M: request log + metrics + circuit outcome
  end
```

Retries are decided **before** response bytes are committed:

- connection failure/timeout before headers → possibly retry GET/HEAD on a different backend;
- configured upstream status (502/503/504) on safe method → drain and retry;
- any response already started or any unsafe method → no automatic retry.

---

## 6. Error contract

Gateway-generated errors use a consistent JSON envelope:

```json
{
  "error": "Service Unavailable",
  "message": "All backend services are currently unavailable. Please retry shortly.",
  "statusCode": 503,
  "requestId": "2c02d8ab-…",
  "code": "ALL_BACKENDS_UNAVAILABLE"
}
```

| Code | HTTP | Meaning |
|---|---:|---|
| `ADMIN_AUTH_REQUIRED` | 401 | No admin credential supplied |
| `ADMIN_SESSION_INVALID` | 401 | JWT invalid, expired, or revoked |
| `INVALID_CREDENTIALS` | 401 | Backend rejected the email/phone or password |
| `ACCOUNT_NOT_AUTHORIZED` | 403 | Backend role is not `ADMIN` or `SUPER_ADMIN` |
| `TWO_FACTOR_REQUIRED` | 428 | Backend requires a TOTP or recovery code |
| `INVALID_2FA_CODE` | 400 | Backend rejected the supplied second factor |
| `BACKEND_AUTH_RATE_LIMITED` | 429 | Backend login lockout/rate limit reached |
| `BACKEND_AUTH_UNAVAILABLE` | 502/503 | No healthy backend or upstream auth failure |
| `AUTH_BACKENDS_UNAVAILABLE` | 503 | No healthy backend available for login |
| `EMERGENCY_LOGIN_DISABLED` | 404 | Emergency login is not enabled |
| `CSRF_VALIDATION_FAILED` | 403 | Cookie-auth mutation without valid CSRF |
| `ADMIN_ROLE_REQUIRED` | 403 | Endpoint requires `superadmin` |
| `VALIDATION_ERROR` | 400 | Query/body failed Zod validation |
| `INVALID_JSON` | 400 | Malformed admin JSON body |
| `CORS_ORIGIN_DENIED` | 403 | Origin not in allowlist |
| `RATE_LIMITED` | 429 | Gateway rate limit exceeded |
| `REQUEST_TOO_LARGE` | 413 | Declared `Content-Length` exceeds limit |
| `REQUEST_BODY_TOO_LARGE` | 413 | Streamed body exceeded limit |
| `INVALID_REQUEST_FRAMING` | 400 | Both Content-Length and Transfer-Encoding |
| `BACKEND_NOT_FOUND` | 404 | Unknown admin backend ID |
| `ADMIN_ROUTE_NOT_FOUND` | 404 | Unknown admin API path |
| `ADMIN_ASSET_NOT_FOUND` | 404 | Missing dashboard asset |
| `MAINTENANCE_MODE` | 503 | Superadmin enabled maintenance |
| `ALL_BACKENDS_UNAVAILABLE` | 503 | No healthy/selectable backend |
| `UPSTREAM_UNAVAILABLE` | 503 | Attempts failed before a usable response |
| `STATUS_TOKEN_INVALID` | 401 | Invalid `X-Status-Token` |
| `INTERNAL_ERROR` | 500 | Unhandled gateway error (details not exposed) |

When an upstream response is proxied, its own status and body are preserved (including upstream 4xx/5xx formats). The gateway does not wrap those bodies.

All gateway errors include `X-Request-Id`. `503` responses include `Retry-After`.

---

## 7. System endpoints

### 7.1 `GET /healthz`

Liveness, no auth. `200` normally; `503` with `status: "shutting_down"` during drain.

```json
{
  "status": "ok",
  "instanceId": "lccg-lb-oregon",
  "version": "1.0.0",
  "uptimeSeconds": 3821,
  "timestamp": "2026-12-06T12:52:39.667Z"
}
```

### 7.2 `GET /readyz`

Ready when the gateway is not shutting down and at least one enabled backend is healthy and circuit-eligible.

```json
{
  "status": "ready",
  "readyBackends": 5,
  "enabledBackends": 5,
  "totalBackends": 5,
  "shuttingDown": false,
  "timestamp": "2026-12-06T12:52:40.000Z"
}
```

`503` when `status` is `"not_ready"`.

### 7.3 `GET /lb/status`

Requires either a valid admin session/bearer token or:

```http
X-Status-Token: <LB_STATUS_TOKEN>
```

Returns backend IDs/names/regions/status/latency/circuit state and **no backend host URLs**.

```json
{
  "status": "degraded",
  "timestamp": "2026-12-06T12:52:40.000Z",
  "instanceId": "lccg-lb-oregon",
  "version": "1.0.0",
  "uptimeSeconds": 3821,
  "strategy": "ROUND_ROBIN",
  "maintenance": false,
  "lastHealthSweep": "2026-12-06T12:52:35.000Z",
  "summary": {
    "totalBackends": 5,
    "enabledBackends": 5,
    "healthyBackends": 4,
    "unhealthyBackends": 1,
    "unknownBackends": 0,
    "servingBackends": 4
  },
  "backends": [
    {
      "id": "lccg",
      "name": "LCCG",
      "region": "Oregon",
      "enabled": true,
      "health": "healthy",
      "circuit": "closed",
      "responseTimeMs": 421.3,
      "requestCount": 9012,
      "failureCount": 3,
      "lastHealthCheckAt": "2026-12-06T12:52:35.000Z"
    }
  ]
}
```

---

## 8. Admin authentication endpoints

### 8.1 `POST /lb/admin/auth/login`

Public, login-rate-limited. Body:

```json
{
  "identifier": "admin@example.com",
  "password": "…",
  "totpCode": "123456"
}
```

`identifier` accepts the backend phone number or email. `totpCode` and `recoveryCode` are optional and only used when the backend requires a second factor.

Response `200` + `Set-Cookie`:

```json
{
  "user": {
    "username": "admin@example.com",
    "name": "Admin User",
    "role": "admin",
    "authSource": "backend",
    "backendId": "domestic-1",
    "backendName": "Domestic-1",
    "region": "Oregon",
    "backendRole": "ADMIN",
    "expiresAt": "2026-12-06T20:52:40.000Z"
  },
  "capabilities": {
    "canManageBackends": true,
    "canManageRouting": true,
    "canViewLogs": true,
    "canViewAudit": false,
    "canManageMaintenance": false,
    "canRevokeSessions": false
  },
  "csrfToken": "…",
  "instanceId": "lccg-lb-oregon"
}
```

Errors: `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS`, `403 ACCOUNT_NOT_AUTHORIZED`, `428 TWO_FACTOR_REQUIRED`, `429 BACKEND_AUTH_RATE_LIMITED`, `502 BACKEND_AUTH_UNAVAILABLE`, `400 INVALID_2FA_CODE`.

### 8.2 `POST /lb/admin/auth/token`

Same body. Response includes `accessToken` and does not set cookies. Intended for short-lived automation; store it in a secret store, never in a browser.

### 8.3 `POST /lb/admin/auth/emergency`

Available only when `ADMIN_EMERGENCY_LOGIN=true`; otherwise `404 EMERGENCY_LOGIN_DISABLED`. Body:

```json
{ "username": "emergency-admin", "password": "…" }
```

This is the only endpoint that uses the env-managed scrypt accounts. Response has `authSource: "emergency"` and no backend identity.

### 8.4 `GET /lb/admin/auth/config`

Public. Reports backend-login availability without secrets:

```json
{
  "backendLogin": true,
  "emergencyLoginEnabled": false,
  "totalBackends": 6,
  "healthyBackends": 6,
  "instanceId": "lccg-lb-oregon",
  "version": "1.0.0"
}
```

### 8.5 `POST /lb/admin/auth/logout`

Clears `lccg_admin` and `lccg_csrf`. Returns `204`. Does not invalidate a copied JWT; use global revocation.

### 8.6 `GET /lb/admin/auth/me`

Cookie or bearer auth.

```json
{
  "user": {
    "username": "admin@example.com",
    "name": "Admin User",
    "role": "admin",
    "authSource": "backend",
    "backendId": "domestic-1",
    "backendName": "Domestic-1",
    "region": "Oregon",
    "backendRole": "ADMIN",
    "expiresAt": "…"
  },
  "capabilities": { "canViewAudit": false, "…": true },
  "csrfToken": "…",
  "authMode": "cookie",
  "instance": {
    "id": "lccg-lb-oregon",
    "version": "1.0.0",
    "strategy": "ROUND_ROBIN",
    "maintenance": { "enabled": false, "message": "…" }
  }
}
```

### 8.7 `GET /lb/admin/events`

Cookie or bearer auth. Returns `text/event-stream`. Events have the shape:

```text
event: state
data: {"type":"state","at":"…","data":{"routingStrategy":"LEAST_CONNECTIONS",…}}
```

Event types: `snapshot` (initial), `state`, `health`, `audit`. The payload carries compact change notifications; clients should refetch the authoritative admin resource. Heartbeat comments are sent every 15 seconds.

---

## 9. Dashboard endpoints

### 9.1 `GET /lb/admin/overview`

Query:

| Param | Default | Bounds |
|---|---:|---|
| `windowSec` | 900 | 60–3600 and ≤ metrics retention |
| `bucketSec` | 30 | 10–300; `windowSec / bucketSec ≤ 180` |

Response (abridged):

```json
{
  "generatedAt": "2026-12-06T12:52:40.000Z",
  "instance": {
    "id": "lccg-lb-oregon",
    "version": "1.0.0",
    "startedAt": "2026-12-06T11:48:19.000Z",
    "uptimeSeconds": 3861,
    "strategy": "ROUND_ROBIN",
    "maintenance": { "enabled": false, "message": "The API is temporarily unavailable for maintenance." }
  },
  "summary": {
    "totalRequests": 18234,
    "requestsPerMinute": 142,
    "activeBackends": 4,
    "unhealthyBackends": 1,
    "unknownBackends": 0,
    "enabledBackends": 5,
    "totalBackends": 5,
    "averageResponseTimeMs": 311.42,
    "errorRate": 0.0082,
    "successfulRequests": 17980,
    "failedRequests": 254,
    "clientErrors": 194,
    "serverErrors": 54,
    "abortedRequests": 6,
    "uptimeSeconds": 3861
  },
  "series": [
    {
      "t": 1780000000000,
      "total": 420,
      "success": 412,
      "clientErrors": 6,
      "serverErrors": 2,
      "aborted": 0,
      "avgLatencyMs": 318.2,
      "errorRate": 0.0048
    }
  ],
  "trafficByBackend": [
    {
      "id": "lccg",
      "name": "LCCG",
      "region": "Oregon",
      "count": 4100,
      "success": 4050,
      "errors": 50,
      "avgLatencyMs": 322.4,
      "successRate": 0.9878
    }
  ],
  "trafficByRegion": [
    { "region": "Oregon", "count": 12300 },
    { "region": "Singapore", "count": 4100 }
  ],
  "backends": [ "BackendSnapshot" ],
  "recentRequests": [ "RequestLogEntry" ],
  "lastHealthSweep": "2026-12-06T12:52:35.000Z"
}
```

Metric semantics:

- `errorRate` is a fraction (0–1) of final responses with status ≥500.
- `failedRequests` = 4xx + 5xx + client aborts, lifetime.
- `requestsPerMinute` is the rolling count over the last 60 seconds.
- `averageResponseTimeMs` is the selected chart window average.
- Charts use server-side aggregated buckets; no per-route metric labels are created.

### 9.2 `BackendSnapshot`

```json
{
  "id": "lccg",
  "name": "LCCG",
  "region": "Oregon",
  "host": "lccg.onrender.com",
  "enabled": true,
  "weight": 1,
  "health": "healthy",
  "circuit": "closed",
  "circuitDetails": {
    "state": "closed",
    "consecutiveFailures": 0,
    "openedAt": null,
    "nextProbeAt": null,
    "lastTransitionAt": "2026-12-06T11:48:20.000Z"
  },
  "responseTimeMs": 411.8,
  "healthLatencyMs": 312,
  "requestCount": 4012,
  "successCount": 3990,
  "failureCount": 22,
  "successRate": 0.9945,
  "activeConnections": 2,
  "lastHealthCheckAt": "2026-12-06T12:52:35.000Z",
  "lastHealthCheckError": null,
  "lastSelectedAt": "2026-12-06T12:52:39.000Z",
  "lastFailureAt": "2026-12-06T12:41:12.000Z",
  "healthCheckSuccessCount": 532,
  "healthCheckFailureCount": 3
}
```

`health` is one of `unknown | healthy | unhealthy`.
`circuit` is `closed | open | half_open`.
`responseTimeMs` is a success-weighted EWMA of proxied attempts.
`successRate` is `successCount / requestCount` (attempt level).
Hosts are visible only to authenticated admins.

### 9.3 `GET /lb/admin/backends` and `/backends/:id`

```json
{
  "generatedAt": "…",
  "backends": [ "BackendSnapshot" ]
}
```

`404 BACKEND_NOT_FOUND` for an unknown ID.

### 9.4 `PATCH /lb/admin/backends/:id`

Body (at least one field):

```json
{ "enabled": false, "weight": 3 }
```

- `enabled`: include/exclude from new selections.
- `weight`: integer 1–100; used by Weighted Round Robin.
- Enabling triggers an immediate health check.
- Response: `{ "backend": BackendSnapshot }`.
- Audit action: `backend_update`.
- CSRF required in cookie mode.

### 9.5 `POST /lb/admin/backends/:id/health-check`

Immediately probes one backend regardless of enabled state. Response:

```json
{ "backend": "BackendSnapshot" }
```

Health success/failure thresholds still apply. Audit action: `backend_health_check`.

### 9.6 `POST /lb/admin/backends/:id/circuit/reset`

Closes the breaker, then performs a health check. A backend that remains unhealthy is still excluded by health state.

```json
{
  "backend": "BackendSnapshot",
  "note": "Circuit breaker reset. Health state remains authoritative."
}
```

### 9.7 `POST /lb/admin/health-checks`

Runs a health sweep across all enabled backends.

```json
{
  "checkedAt": "2026-12-06T12:53:00.000Z",
  "backends": [ "BackendSnapshot" ]
}
```

### 9.8 `GET /lb/admin/routing`

```json
{
  "strategy": "ROUND_ROBIN",
  "available": [
    "ROUND_ROBIN",
    "WEIGHTED_ROUND_ROBIN",
    "LEAST_CONNECTIONS"
  ]
}
```

### 9.9 `PATCH /lb/admin/routing`

```json
{ "strategy": "WEIGHTED_ROUND_ROBIN" }
```

Response `{ "strategy": "WEIGHTED_ROUND_ROBIN" }`. Applies immediately and persists when state persistence is enabled. Audit action: `routing_strategy_update`.

### 9.10 `GET /lb/admin/logs`

Query filters:

| Param | Values |
|---|---|
| `limit` | 1–500, default 100 |
| `outcome` | `success`, `client_error`, `server_error`, `aborted` |
| `backendId` | backend ID |
| `method` | HTTP method |
| `statusClass` | `2xx`, `3xx`, `4xx`, `5xx`, `aborted` |

```json
{
  "items": [
    {
      "requestId": "2c02d8ab-…",
      "timestamp": "2026-12-06T12:52:39.000Z",
      "method": "GET",
      "path": "/api/v1/parcels/tracking/:id",
      "status": 200,
      "durationMs": 412.2,
      "backendId": "lccg",
      "backendName": "LCCG",
      "region": "Oregon",
      "outcome": "success",
      "errorCode": null
    }
  ],
  "filter": { "limit": 100 },
  "capacity": 500
}
```

Paths are stored **without query strings**, truncated, and parameterized segments (tracking numbers, UUIDs, ObjectIds, opaque identifiers) are normalized to `:id`/`:token` so telemetry does not retain identifiers. Bodies/headers are never stored.

### 9.11 `GET /lb/admin/errors`

Returns bounded gateway/backend/health error entries with `phase` (`attempt`, `final`, `health`, `gateway`), `code`, sanitized `message`, backend, method, path, timestamp, and request ID.

### 9.12 `GET /lb/admin/config`

Sanitized effective policy: strategy, health thresholds, retry policy, proxy/body/rate limits, CORS count, cookie security, token/secret presence booleans, persistence path, Node version, instance, backend count/regions, maintenance state.

Never returns backend URLs, password hashes, JWT secret, status token, shared secret, or cookies.

### 9.13 `GET /lb/admin/audit` (Super Admin)

```json
{
  "items": [
    {
      "id": "…",
      "timestamp": "2026-12-06T12:53:00.000Z",
      "actor": "superadmin",
      "role": "superadmin",
      "action": "backend_update",
      "target": "lccg",
      "outcome": "success",
      "requestId": "…",
      "details": { "enabled": false, "weight": 1 }
    }
  ],
  "capacity": 200
}
```

Retained in memory only; resets on process restart.

### 9.14 `POST /lb/admin/maintenance` (Super Admin)

```json
{
  "enabled": true,
  "message": "The API is temporarily unavailable for maintenance."
}
```

While enabled:

- Every proxied business request returns `503 MAINTENANCE_MODE` with the message and `Retry-After: 60`.
- System, admin UI, and admin APIs remain available.
- Health checks continue.
- The flag persists when state persistence is enabled.

### 9.15 `POST /lb/admin/sessions/revoke` (Super Admin)

No body required. Response:

```json
{
  "revoked": true,
  "tokenVersion": 4,
  "message": "All administrator sessions have been revoked. Please sign in again."
}
```

Cookies are cleared. Existing bearer tokens become invalid. Audit action: `revoke_all_admin_sessions`.

---

## 10. Data-plane proxy contract

### 10.1 Preserved

- HTTP method (including PATCH/PUT/DELETE/OPTIONS)
- Raw path and query string
- Request body bytes (streamed)
- `Content-Type`, `Authorization`, `X-API-Key`, `X-Locker-Key`, `X-Client`, `X-Mobile-App`, `Idempotency-Key`, `Range`, cookies excluding gateway cookies, and other end-to-end headers
- HTTP status and response body
- `Content-Type`, `Content-Length` (when present), `Content-Encoding`, `Cache-Control`, `ETag`, `Last-Modified`, `Location`, `Set-Cookie` (non-gateway), `WWW-Authenticate`, `Retry-After`, `Content-Disposition`, `Content-Range`, rate-limit headers, etc.
- Streaming uploads and downloads; Server-Sent Events and other long response streams (within idle timeout)

### 10.2 Gateway-owned or stripped

- `Host` is recalculated for the backend.
- Hop-by-hop headers: `Connection`, `Keep-Alive`, `Proxy-*`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`.
- Inbound `X-Forwarded-*`, `Forwarded`, `X-Real-IP` and gateway headers are replaced to prevent spoofing.
- Inbound `X-Gateway-Secret`, `X-Gateway-Id`, `X-Gateway-Version`, `X-LB-*`, `X-Status-Token`, `X-CSRF-Token` are removed.
- Gateway admin cookies `lccg_admin` and `lccg_csrf` are stripped from proxied requests.
- Upstream CORS (`Access-Control-*`) headers are discarded; the gateway applies its own allowlist.
- Upstream security headers are replaced by gateway Helmet headers.
- Upstream `Server`, `Via`, `X-Powered-By`, Cloudflare/Render infrastructure headers, `Date`, and `X-Request-Id` are not relayed as-is. The upstream request ID is exposed as `X-Backend-Request-Id`.
- `Set-Cookie` entries that attempt to set gateway admin cookie names are removed.

### 10.3 Gateway headers

Request to upstream:

```http
X-Request-Id: <gateway request ID>
X-Gateway-Id: <instance>
X-Gateway-Version: 1.0.0
X-Forwarded-For: <client IP>
X-Forwarded-Proto: https
X-Forwarded-Host: <external host>
X-Forwarded-Port: 443
X-Gateway-Secret: <only if configured>
```

Response to client:

```http
X-Request-Id: <gateway request ID>
X-Response-Time: 412.20ms
X-Backend-Request-Id: <upstream request ID, if present>
```

`X-Request-Id` accepts a client value matching `[A-Za-z0-9._:-]{8,128}`; otherwise a UUID is generated.

### 10.4 Streaming and limits

- Uploads and downloads are piped with backpressure; the gateway does not buffer full bodies.
- Declared `Content-Length` is rejected if above `MAX_REQUEST_BODY_BYTES`.
- Chunked/streamed bodies are counted; crossing the limit aborts the upstream request and returns 413 when possible.
- Admin JSON bodies are limited to 256 KiB.
- `PROXY_TIMEOUT_MS` applies until upstream response headers.
- `PROXY_IDLE_TIMEOUT_MS` aborts a transfer that stops making progress. Long streams that keep flowing are supported.
- `server.requestTimeout` is set to 300 seconds; Render may impose its own limits.

### 10.5 WebSockets

WebSocket upgrade proxying is **not implemented**. The gateway supports HTTP request/response streaming only. Document this before routing realtime clients.

---

## 11. CORS and CSRF

### CORS

- Exact allowlist from `CORS_ORIGINS`, plus the known Cross Cart production origins (admin, operations, hub, finance, support, merchant, customer, rider, locker, tracking, and the marketing root/www domains).
- Same-origin requests and requests without an `Origin` header are allowed.
- Same-origin is computed from `PUBLIC_BASE_URL` or request protocol + host.
- Wildcards are rejected at startup.
- Credentials allowed.
- Preflight is answered by the gateway with `204`, `Access-Control-Allow-Methods`, echoed requested headers (bounded), `Access-Control-Max-Age: 600`, and `Vary: Origin`.
- In strict mode (default), a disallowed Origin receives `403 CORS_ORIGIN_DENIED` before proxying.
- Upstream CORS headers cannot override gateway policy.

If a browser app fails with a CORS message, verify its exact scheme/host/port in `CORS_ORIGINS`; add trailing-slash-free origins only.

### CSRF

Cookie-authenticated mutations require the double-submit token. Bearer automation is exempt. GET/HEAD/OPTIONS are exempt.

---

## 12. Rate limiting

| Limiter | Default | Scope |
|---|---|---|
| API | 300 req / 60s per IP | Proxied business traffic (not system/admin/static) |
| Admin | 120 req / 60s per IP | `/lb/admin` |
| Login | 10 **failed** attempts / 15min per IP | login/token endpoints |

Response headers use the `RateLimit` / `RateLimit-Policy` draft format. `429` responses include `Retry-After` and the gateway error envelope.

The limiter store is in-memory per instance and resets on restart. Behind a proxy, configure `TRUST_PROXY` correctly so `req.ip` is the real client; otherwise all users may share one bucket.

---

## 13. Frontend integration guide

### 13.1 Base URL

Use the gateway origin for all business API calls; keep existing paths:

```ts
const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'https://lccg-lb.onrender.com';

fetch(`${API_BASE}/api/v1/parcels/`, {
  headers: { Authorization: `Bearer ${userToken}` }
});
```

No business route needs a gateway-specific prefix.

### 13.2 Admin API client

The dashboard supports two deployment modes:

- **Render-bundled:** API root `/lb/admin`, same origin as the gateway (`/admin/`).
- **Vercel standalone:** API root `/api/gateway`, a same-origin Vercel function that relays only `/lb/admin/*` to the Render gateway. This keeps session cookies first-party.

```ts
const API_ROOT = (import.meta.env.VITE_ADMIN_API_ROOT || '/lb/admin').replace(/\/$/, '');
const PROXY_MODE = import.meta.env.VITE_ADMIN_API_PROXY === '1';

async function adminRequest(path: string, init: RequestInit = {}) {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');

  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = document.cookie
      .split('; ')
      .find((row) => row.startsWith('lccg_csrf='))
      ?.split('=')[1];
    if (csrf) headers.set('X-CSRF-Token', decodeURIComponent(csrf));
  }

  if (PROXY_MODE) headers.set('X-Admin-Api-Path', `/lb/admin${path}`);
  const url = PROXY_MODE ? API_ROOT : `${API_ROOT}${path}`;
  const response = await fetch(url, {
    ...init,
    method,
    headers,
    credentials: 'include',
    cache: 'no-store'
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message ?? `HTTP ${response.status}`);
  }
  return response.status === 204 ? null : response.json();
}
```

Vercel configuration:

```dotenv
VITE_BASE_PATH=/
VITE_ADMIN_API_ROOT=/api/gateway
VITE_ADMIN_API_PROXY=1
GATEWAY_ORIGIN=https://<gateway>.onrender.com   # server-only function env
```

The Vercel function validates `X-Admin-Api-Path` against `/lb/admin`, uses the fixed `GATEWAY_ORIGIN`, forwards cookies/CSRF/authorization, relays multiple `Set-Cookie` headers, and strips browser Origin/Referer headers. It is not a general-purpose proxy.

Do not store the admin JWT in localStorage/sessionStorage. The cookie is HttpOnly by design. The CSRF cookie remains readable, as intended for double-submit.

When the dashboard is served by Vercel, the gateway sees the Vercel function as the client. Admin/login rate limits are therefore shared by the function egress IP; tune them or use the Render-served `/admin` dashboard as the same-origin fallback.

### 13.3 Polling guidance

| Data | Recommended interval |
|---|---|
| Overview + backends | 5 s |
| Request/error logs | 5 s when visible/auto-refresh enabled |
| Config | 10 s |
| Audit | 5 s (Super Admin only) |

Pause polling when `document.hidden`; resume on visibility. Abort in-flight fetches on route change. The supplied React client implements this.

### 13.4 Error handling

- `401` → clear local auth state and redirect to `/admin/login`.
- `403 CSRF_VALIDATION_FAILED` → reload the page/cookies and retry once; do not loop.
- `429` → honor `Retry-After`.
- `503 MAINTENANCE_MODE` → show the maintenance message; admin UI remains usable.
- Backend business errors are passed through with their original format, not wrapped in the gateway error envelope.

---

## 14. State and persistence model

Optional `STATE_FILE` JSON:

```json
{
  "version": 1,
  "routingStrategy": "ROUND_ROBIN",
  "backendOverrides": {
    "lccg": { "enabled": true, "weight": 1 },
    "domestic-4": { "enabled": false }
  },
  "tokenVersion": 3,
  "maintenance": {
    "enabled": false,
    "message": "The API is temporarily unavailable for maintenance."
  },
  "updatedAt": "2026-12-06T12:53:00.000Z"
}
```

- Atomic write via temp file + rename.
- No secrets stored.
- Environment backend config remains the source of truth for URLs/regions/health paths; the file stores only admin overrides, strategy, token version, maintenance.
- Corrupt/unreadable state logs a warning and starts from environment defaults.
- On restart, the disk must be mounted if file persistence is expected.

Optional `MONGODB_URI` stores the same state document in `gateway_state` and audit entries in `audit_events` with a TTL index (`MONGODB_AUDIT_RETENTION_DAYS`, default 90). At startup the Mongo state document is hydrated when available; saves are upserted and debounced. If Mongo is configured but unreachable, the gateway falls back to the file/memory store unless `MONGODB_REQUIRED=true`.

Metrics, request logs, and error logs remain process-local bounded memory rings. Audit events are always kept in the in-memory ring and are additionally persisted to MongoDB when connected; `GET /lb/admin/audit` merges both sources.

---

## 15. Extension points

### Region-aware routing (future)

`BackendConfig.region` is already in the registry and snapshots. A `REGION_AFFINITY` strategy can:

1. derive an allowed/preferred region from a trusted client header or geo service;
2. filter eligible backends by region;
3. fall back to all healthy regions when the preferred region is unavailable;
4. expose the selected policy and failover reason in admin/status data.

### Latency-based routing (future)

Backend EWMA latency, health latency, and rolling per-backend metrics already exist. A latency strategy can score healthy backends with hysteresis/decay and a minimum sample threshold. It must not claim geographic optimization unless geo input is actually used.

### Weighted and least-connections

Already implemented. Add future strategy values to the config enum, admin route schema, and dashboard selector.

### Geo-aware

Requires an explicit, trusted source of client location and a documented privacy policy. Do not infer from unvalidated headers.

### Region failover

Can be layered onto health: if a preferred region has no selectable nodes, relax the filter to remaining regions; surface the fallback in logs and admin state.

### Multi-instance control plane

Would require shared state for admin overrides, rate limiting, audit, and telemetry aggregation. The current gateway deliberately avoids this operational complexity. Do not advertise cross-instance dashboards until implemented.

---

## 16. Security invariants

- Backend URLs are fixed configuration, never client-selectable (no SSRF).
- Admin credentials are environment-only scrypt hashes; no plaintext.
- No request body/header logging.
- No admin cookie leakage to backends.
- No upstream CORS override.
- No duplicate unsafe transactions.
- No wildcard CORS.
- No `*` origin with credentials.
- Admin APIs are no-store and role-checked.
- Status endpoint hides backend hosts.
- Rate limits apply after request-context (so 429s have request IDs) and before proxying.
- Health/config validation fails fast on insecure placeholders.
- Shared-secret outbound header is implemented, but backend-side enforcement is required before direct access is actually restricted.

---

## 17. Change checklist for frontend developers

When adding a new admin screen/capability:

1. Add a typed endpoint in the API client; never call backend services directly.
2. Add Zod/server validation for any new body/query field.
3. Enforce role/capability server-side.
4. Record mutations in the audit trail.
5. Apply CSRF automatically for cookie-auth mutations.
6. Bound list sizes and keep response fields sanitized.
7. Add a test for authorization, validation, and side effects.
8. Update `openapi.yaml` and this document.

When adding a gateway data-plane feature:

1. Preserve the existing transparent route contract.
2. Keep body streaming/backpressure intact.
3. Never retry unsafe methods.
4. Do not log sensitive inputs.
5. Add integration tests with real HTTP mock backends.
6. Update the README, API contract, and migration docs.
