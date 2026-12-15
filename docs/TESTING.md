# Testing Guide and Verification Record

## 1. Test commands

```bash
npm ci
npm --prefix admin ci

npm test                 # Vitest integration suite
npm run typecheck        # server TypeScript
npm run typecheck:admin  # dashboard TypeScript
npm run build:server
npm run build:admin
```

The integration suite spins up real loopback HTTP mock backends and a real gateway HTTP server. It does not mock Node's HTTP stack.

## 2. Executed result (2026-12-06)

```text
Test Files  8 passed (8)
Tests       40 passed (40)
Duration    ~17s (includes Mongo unreachable-timeout fallback)
```

| File | Tests | Focus |
|---|---:|---|
| `tests/balancer.test.ts` | 4 | Round Robin, concurrency, weighted, least connections |
| `tests/health-failover.test.ts` | 5 | Health JSON validation, exclusion, recovery, all-down, readiness, circuit breaker |
| `tests/proxy.test.ts` | 11 | Safe retries, no duplicate POST, streaming, multipart, limits, CORS, rate limit, proxy fidelity, telemetry path normalization |
| `tests/auth.test.ts` | 13 | Backend login, role mapping, 2FA, unauthorized roles, emergency fallback, cookies, CSRF, bearer, status token, config redaction, maintenance, revocation, SSE |
| `tests/config.test.ts` | 3 | JWT secret auto-generation/reuse, explicit-secret validation |
| `tests/mongo-fallback.test.ts` | 1 | Control plane survives an unreachable MongoDB and reports degraded persistence |
| `tests/vercel-proxy.test.ts` | 2 | Vercel same-origin login/cookie/CSRF relay, path validation, missing config |
| `tests/shutdown.test.ts` | 1 | In-flight drain + new connections refused |

## 3. Requirement coverage

| Required test | Coverage |
|---|---|
| Round Robin distribution | `balancer.test.ts` exact 1-2-3 sequence over 9 requests |
| Concurrent requests | 60 concurrent GETs distributed 20/20/20 |
| Unhealthy backend exclusion | degraded/error health states, zero traffic sent |
| Backend recovery | two successful checks restore traffic |
| All backends down | 503 `ALL_BACKENDS_UNAVAILABLE`, `Retry-After`, readiness 503 |
| Safe retry | GET retried on upstream 503 and pre-response connection reset |
| No duplicate shipment creation | POST to `/api/v1/parcels/` hits exactly one backend even with `Idempotency-Key`; second backend receives zero |
| Telemetry privacy | Tracking number and query value are not retained in request-log paths; parameterized path becomes `:id` |
| Vercel split deployment | Same-origin proxy forwards login cookies and authenticated requests; external admin paths are rejected |
| Authentication | backend role mapping (`ADMIN`/`SUPER_ADMIN`), unauthorized-role rejection, 2FA challenge, emergency-login gating, missing/invalid credentials, cookie flags, CSRF, admin vs superadmin, bearer, status token |
| Realtime | authenticated SSE snapshot/state events; anonymous stream rejected |
| Persistence fallback | unreachable MongoDB does not stop the control plane; degraded status exposed |
| JWT bootstrap | placeholder/blank secret generates a persistent strong secret and reuses it; explicit short secrets fail fast |
| Rate limiting | 3 allowed / 4th 429 with `Retry-After` |
| Request/response preservation | method, encoded query, body, auth/custom headers, status, JSON body, custom response header, cookies, CORS isolation |
| Multipart uploads | boundary and file content preserved |
| Streaming responses | chunked upstream response relayed |
| Graceful shutdown | in-flight request completes; new connection refused; health monitor stopped |
| Request size limits | 413 before backend receives declared oversized body |
| Health semantics | HTTP 200 + `degraded` is excluded; invalid JSON is unhealthy |
| Circuit breaker | open after threshold, blocked request does not reach backend, half-open recovery closes |
| Admin operations | backend disable, maintenance, session revocation, actor-attributed audit entries |
| Secret exposure | admin config response contains no backend URLs/hashes/JWT/secret |

## 4. Deterministic test environment

`tests/helpers/gateway.ts` builds a production-equivalent config via `loadConfig()` with:

- three or fewer loopback backends,
- 1s health timeout,
- failure threshold 2 / recovery threshold 2,
- circuit threshold 2,
- retries enabled,
- CORS allowlist `http://allowed.example`,
- rate limiting disabled except in the explicit rate-limit test,
- admin hashes generated with scrypt N=4096 for test speed,
- no persistent state file.

`tests/helpers/mock-backend.ts` records method, raw URL, headers, body, and supports dynamic health modes and custom streaming/failure handlers.

## 5. Local load benchmark

```bash
npm run build:server
npm run benchmark:local
```

This launches:

- the built gateway as a separate process,
- five loopback mock backends in the harness process,
- the dependency-free load generator as separate child processes.

It runs warm-up then **5, 50, 100, and 500 concurrent clients** for six seconds each, with rate limiting disabled and production-equivalent proxying.

Measured on 2026-12-06:

| Concurrency | Requests | Throughput | p50 | p95 | p99 | Failures |
|---:|---:|---:|---:|---:|---:|---:|
| 5 | 31,471 | 5,243 req/s | 0.71 ms | 1.76 ms | 5.95 ms | 0 |
| 50 | 28,027 | 4,665 req/s | 9.74 ms | 17.13 ms | 22.40 ms | 0 |
| 100 | 13,091 | 2,172 req/s | 44.54 ms | 69.12 ms | 88.34 ms | 0 |
| 500 | 29,598 | 4,864 req/s | 95.42 ms | 129.35 ms | 332.43 ms | 0 |

Environment: Node v26.13.1, win32 10.0.26300, 8 logical CPUs, 8 GiB RAM, loopback gateway and mock backends, default health checks active, rate limiting disabled.

**Interpretation:** this CPU-bound single-process harness showed multi-thousand-requests/second throughput and zero failures across 5–500 clients. Local loopback numbers varied materially between runs on the shared Windows workstation (an earlier run measured ~2.6–2.9k req/s, for example), so use them as indicative concurrency behavior rather than a performance guarantee. They are **not** Render production numbers; cross-region network latency, TLS, real backend processing, Render request limits, and per-IP rate limits will dominate real deployments. Re-run in the target environment.

To load a deployed gateway (with real rate limits), use a test account/origin and expect 429s:

```bash
npm run loadtest -- --url https://cross-cart-local-load-balancer.onrender.com \
  --path /api/v1/public/health \
  --concurrency 50 --duration 30
```

Do not point high-concurrency load at production business endpoints without approval and idempotency controls.

## 6. Live integration check

`scripts/live-check.mjs` starts the gateway locally against real configured backends, waits for readiness, checks the admin UI, proxies five read-only `/health` requests, optionally logs in through the admin API, and gracefully shuts down.

```bash
LIVE_CHECK_ALLOW_LIVE=1 \
LIVE_CHECK_ADMIN_USERNAME=... \
LIVE_CHECK_ADMIN_PASSWORD=... \
HEALTH_CHECK_TIMEOUT_MS=30000 \
HEALTH_CHECK_CONCURRENCY=5 \
HEALTH_ACCEPTED_STATUSES=healthy,degraded \
npm run live-check
```

Executed 2026-12-06 against the five real Render services:

```text
PASS readiness: ready, 4/5 healthy backends
PASS liveness: HTTP 200
PASS admin UI: HTTP 200
Proxy /health results: HTTP 200/degraded 439.74ms | HTTP 200/degraded 452.63ms |
  HTTP 200/degraded 449.18ms | HTTP 200/healthy 162.58ms | HTTP 200/degraded 408.01ms
PASS admin control plane: signed in as admin; 5/5 active; 5 req/min
```

Notes:

- Existing Redis degradation caused `degraded` health statuses; the strict default would exclude those nodes. The live check used `healthy,degraded` for verification only.
- Render cold starts required a longer health timeout in the local check. The production default remains 3s per requirements; adjust for free-tier fleets.
- No write/business endpoint was called.

## 7. Post-deploy smoke test

```bash
SMOKE_ADMIN_USERNAME=... SMOKE_ADMIN_PASSWORD=... SMOKE_STATUS_TOKEN=... \
npm run smoke -- --url https://cross-cart-local-load-balancer.onrender.com
```

Checks liveness, readiness, dashboard HTML, optional status token, admin login, `/auth/me`, overview data, and logout. It does not send backend business writes.

## 8. Docker verification status

Docker was **not installed** in the authoring environment, so `docker build` / `docker compose up` could not be executed here. The following were executed and passed:

- `npm run typecheck`
- `npm run build:server`
- `npm run typecheck:admin`
- `npm run build:admin`
- `npm test` (40/40)
- local benchmark
- live read-only proxy check

Before production, build and run the image on a Docker-enabled machine:

```bash
docker compose build
docker compose up
curl -fsS http://127.0.0.1:10000/healthz
```

Also deploy to a Render staging service and run the post-deploy smoke test. Do not claim Docker/Render validation until those commands have been executed in your environment.

## 9. CI recommendation

Add a GitHub Actions workflow that runs:

1. `npm ci`
2. `npm --prefix admin ci`
3. `npm run typecheck`
4. `npm run typecheck:admin`
5. `npm test`
6. `npm run build`

Docker build/publish and Render deploy can follow once registry credentials and a staging service exist.

## 10. Manual verification checklist

- [ ] Login as Admin and Super Admin
- [ ] Wrong password rejected and rate-limited after threshold
- [ ] Browser cookie is HttpOnly/Secure on HTTPS
- [ ] CSRF header required for cookie mutations
- [ ] Super Admin-only routes return 403 for Admin
- [ ] Backend enable/disable changes traffic immediately
- [ ] Health check / circuit reset operate
- [ ] Strategy switch survives restart with Render disk
- [ ] Maintenance mode returns 503 but admin remains available
- [ ] Revoke sessions invalidates old cookies
- [ ] CORS preflight from each real origin
- [ ] Unknown origin rejected
- [ ] 413 for oversized upload
- [ ] Streaming upload/download
- [ ] GET retry does not duplicate unsafe POST
- [ ] 503 body for all-backends-down
- [ ] `/lb/status` hides hosts
- [ ] Dashboard responsive on mobile/tablet
- [ ] Graceful SIGTERM during a request
