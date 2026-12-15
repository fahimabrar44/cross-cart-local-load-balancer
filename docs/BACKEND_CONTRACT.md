# Existing Backend Contract Verification

**Probe date:** 2026-12-13 (UTC)
**Scope:** read-only discovery of the existing Cross Cart Global Render services. No backend code, configuration, database, or deployment was modified.

## 1. Endpoints probed

| Backend | URL | `GET /health` |
|---|---|---|
| Domestic-1 | https://cross-cart-global-domistic-courier-j9zn.onrender.com | HTTP 200, `degraded` (database up, Redis down) |
| Domestic-2 | https://cross-cart-global-domistic-courier-1-5phx.onrender.com | HTTP 200, `degraded` (database up, Redis down) |
| Domestic-3 | https://cross-cart-global-domistic-courier-buq9.onrender.com | HTTP 200, `degraded` (database up, Redis down) |
| Domestic-4 | https://cross-cart-global-domistic-courier-1.onrender.com | HTTP 200, `degraded` (database up, Redis down) |
| Domestic-5 | https://cross-cart-global-domistic-courier-wz0j.onrender.com | HTTP 200, `degraded` (database up, Redis down) |

All five expose the same JSON health contract:

```json
{
  "status": "healthy",
  "version": "1.0.0",
  "uptime": 235.617197658,
  "timestamp": "2026-12-06T12:00:19.612Z",
  "checks": {
    "database": { "status": "up", "latencyMs": 173 },
    "redis": { "status": "up", "latencyMs": 174 }
  }
}
```

Observed variants:

- `Domestic-4` at one point returned **HTTP 200** with:

```json
{
  "status": "degraded",
  "checks": {
    "database": { "status": "up" },
    "redis": { "status": "down" }
  }
}
```

- During a later live gateway verification, several nodes reported `degraded` with MongoDB up and Redis down. This proves that **checking only the HTTP status is insufficient** and that the `degraded` policy is operationally significant.
- Render free-tier cold starts can exceed three seconds. Health probes are still delivered and wake the services; eventual checks succeed.

## 2. Health endpoint decision

LCCG-LB uses:

```http
GET <backend>/health
```

not `/healthz`. The latter is the **gateway's** liveness path and is not invented on the backends.

Health validation requires:

1. 2xx HTTP status,
2. valid JSON,
3. a string `status` field,
4. `status` contained in `HEALTH_ACCEPTED_STATUSES`. The default fleet policy is `healthy,degraded` because all five domestic backends currently report `degraded` while optional Redis is unavailable and MongoDB is up.

The app's `/ready`, `/live`, and `/metrics` routes were also observed in the OpenAPI document, but the health monitor uses `/health` because it is the documented existing health contract and provides dependency information.

## 3. API surface

The backends serve a large existing API:

- `GET /docs` → Swagger UI (HTTP 200).
- `GET /docs/json` → OpenAPI 3.0.3 document, 3,594,091 bytes.
- Title: **Cross Cart Bangladesh API**, version **1.0.0**.
- **656 operations** discovered across path groups:

`auth`, `users`, `merchants`, `parcels`, `riders`, `attendance`, `pickups`, `deliveries`, `hubs`, `lockers`, `locker-kiosk`, `locker-bookings`, `locker-payments`, `finance`, `support`, `notifications`, `reports`, `pricing`, `routes`, `customer`, `settings`, `audit`, `returns`, `claims`, `vehicles`, `payments`, `uploads`, `public`, `site`, `address`, `webhooks`, `cod`, `settlements`, `exceptions`, `pickup-shops`, `maps`, `hub-bookings`, `locations`, `integrations`, `sms`, `search`, `ops`, `automations`, `system`.

- Security scheme: HTTP bearer JWT.
- Servers in the spec: `https://cross-cart-global-domistic-courier-j9zn.onrender.com` and `http://localhost:4000`.
- The OpenAPI spec marks `/health` with bearer security, but the live endpoint returned health publicly without an `Authorization` header. LCCG-LB does not assume the spec's security metadata is enforced on health.

Representative confirmed non-idempotent routes that are **never auto-retried** by LCCG-LB:

- `POST /api/v1/parcels/`
- `POST /api/v1/parcels/bulk`
- `POST /api/v1/parcels/bulk-file`
- `POST /api/v1/parcels/{id}/cancel`
- `POST /api/v1/payments/`
- `POST /api/v1/payments/{id}/execute`
- `POST /api/v1/customer/wallet/pay`
- `POST /api/v1/customer/wallet/top-up`
- `POST /api/v1/finance/wallets/{merchantId}/top-up`
- `POST /api/v1/finance/wallets/{merchantId}/adjust`
- `POST /api/v1/finance/settlements/{id}/process`
- `POST /api/v1/locker-payments/{id}/sandbox-pay`

## 4. Framework and error behavior

Unknown backend routes returned Fastify JSON, for example:

```http
HTTP/1.1 404 Not Found
Content-Type: application/json; charset=utf-8
```

```json
{
  "message": "Route GET:/lccg-lb-contract-probe-nonexistent not found",
  "error": "Not Found",
  "statusCode": 404
}
```

The gateway preserves this body and status when proxying, rather than replacing backend 404s with a gateway-specific shape.

## 5. CORS behavior observed

The existing backend CORS behavior was permissive:

```http
Access-Control-Allow-Origin: https://crosscart.example
Access-Control-Allow-Credentials: true
Access-Control-Expose-Headers: X-Request-Id, X-Response-Time
Vary: Origin
```

The origin was reflected and preflight allowed:

```http
Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, X-Locker-Key, X-Requested-With, Accept, X-Request-Id, X-Client, X-Mobile-App
Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS
```

LCCG-LB intentionally replaces upstream CORS with a strict allowlist and strips upstream `Access-Control-*` headers from proxied responses. This is a deliberate security improvement; configure every browser origin in `CORS_ORIGINS`.

## 6. Rate-limit headers

Responses included:

```http
x-ratelimit-limit: 100
x-ratelimit-remaining: 98
x-ratelimit-reset: 54
```

The gateway does not automatically retry HTTP 429 and preserves upstream rate-limit headers. Backend rate limits remain authoritative for business traffic. Health checks run at a low rate (default 5 backends × 6 probes/min overall; 6/min per backend) and are bounded by concurrency.

## 7. Request/response headers

Observed backend response headers included:

- `X-Request-Id: req-*`
- `X-Response-Time`
- Helmet-style security headers
- permissive CORS headers
- Fastify JSON content type

LCCG-LB:

- assigns its own gateway request ID and exposes the backend request ID as `X-Backend-Request-Id`;
- sets its own `X-Response-Time`;
- owns security and CORS headers;
- preserves functional headers such as content type, cache headers, cookies, location, etc.

## 8. Integration conclusions

1. No backend routes were invented or re-prefixed. The gateway is path-transparent.
2. `/health` is verified as a low-cost JSON contract and is used for real availability checks.
3. `status: "degraded"` with HTTP 200 is accepted for the domestic fleet (MongoDB up, Redis down); custom fleets can still require `healthy` only.
4. All 656 documented API routes, Swagger UI, `/docs/json`, and backend error formats remain reachable through the gateway.
5. Non-idempotent endpoints are protected from automatic gateway retries.
6. Existing permissive backend CORS must be replaced at the edge; the gateway does so.
7. The existing backends still rate-limit. The gateway forwards 429 without retrying it.
8. Render cold starts and Redis degradation are operational realities documented in the troubleshooting and production-readiness guides.
