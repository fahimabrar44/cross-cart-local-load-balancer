# Production Readiness Checklist

Do not mark LCCG-LB production-ready until every applicable item is verified in the target Render environment.

## A. Build and artifact

- [ ] `npm ci` succeeds from lockfiles
- [ ] `npm --prefix admin ci` succeeds
- [ ] `npm run typecheck` passes
- [ ] `npm run typecheck:admin` passes
- [ ] `npm run build:server` passes
- [ ] `npm run build:admin` passes
- [ ] `docker compose build` succeeds in a Docker-enabled environment
- [ ] Container application process runs as non-root (`node`); the entrypoint fixes persistent-disk ownership then drops privileges
- [ ] Persistent disk is writable by UID 1000 (entrypoint handles Render root-owned mounts)
- [ ] `/healthz` passes Docker health check
- [ ] Admin assets load under `/admin/`
- [ ] Vercel admin build (if used) emits root-relative assets with `VITE_BASE_PATH=/`
- [ ] Vercel proxy function `api/gateway.js` is deployed and `GATEWAY_ORIGIN` is set server-side
- [ ] Vercel login, cookies, CSRF mutation and an admin action verified in a browser
- [ ] Lockfiles and `.dockerignore` committed; `.env` and `.env.*` secrets ignored

## B. Secrets and accounts

- [ ] Backend `ADMIN` or `SUPER_ADMIN` test account available; login and 2FA verified through `/admin`
- [ ] Emergency Admin password generated and stored in a password manager, or emergency login intentionally left disabled
- [ ] Emergency Super Admin password generated and stored separately
- [ ] Both emergency hashes generated with `npm run hash-password`
- [ ] `ADMIN_EMERGENCY_LOGIN=false` unless break-glass access is explicitly required
- [ ] No placeholder hashes/JWT secret in runtime environment
- [ ] `ADMIN_JWT_SECRET` is 32+ random bytes when explicitly set, or the auto-generated secret file is on the persistent disk (`/app/data`)
- [ ] `LB_STATUS_TOKEN` generated for uptime monitoring
- [ ] `BACKEND_SHARED_SECRET` generated if the backend rollout is ready
- [ ] Optional `MONGODB_URI` points to a separate control-plane database, not the business API database
- [ ] Render/GitHub accounts protected with 2FA
- [ ] No secrets in Git history, build args, frontend bundles, or logs

## C. Render service

- [ ] Service name/display: **LCCG-LB** (URL-safe `lccg-lb`)
- [ ] Runtime: Docker
- [ ] Region: Oregon
- [ ] Plan: paid 0.5c-512mb or higher (persistent disk requires paid)
- [ ] Single instance acknowledged (a disk prevents zero-downtime deploys and horizontal scaling)
- [ ] Port: 10000 (`PORT=10000`)
- [ ] Health check path: `/healthz`
- [ ] Auto-deploy branch confirmed
- [ ] Persistent disk 1 GB mounted at `/app/data`
- [ ] `STATE_FILE=/app/data/gateway-state.json`
- [ ] `MONGODB_URI` set if durable audit/state is required; `MONGODB_REQUIRED=false` unless Mongo is a hard dependency
- [ ] `ADMIN_UI_DIR=/app/admin/dist`
- [ ] `NODE_ENV=production`
- [ ] `ADMIN_COOKIE_SECURE=true`
- [ ] `PUBLIC_BASE_URL` set to the final HTTPS origin
- [ ] `TRUST_PROXY` validated against the Render/Cloudflare forwarding chain
- [ ] Free-tier sleep/disk limitations acknowledged or avoided

## D. Network and CORS

- [ ] All five domestic backend URLs are configured and passing health checks (`healthy` or `degraded` with MongoDB up)
- [ ] `CORS_ORIGINS` contains every exact production frontend origin
- [ ] No wildcard or path in CORS origins
- [ ] Same-origin dashboard works
- [ ] Unknown origin returns 403
- [ ] Backend `/health` is the checked path
- [ ] `HEALTH_ACCEPTED_STATUSES` policy reviewed against Redis `degraded` behavior
- [ ] Health timeouts tuned for Render cold starts (especially free tier)
- [ ] Rate-limit `TRUST_PROXY` behavior verified with real client IPs
- [ ] Render/Cloudflare request and timeout limits documented

## E. Control plane verification

- [ ] Admin login works; cookie is HttpOnly and Secure on HTTPS
- [ ] Super Admin login works
- [ ] Wrong credentials rejected
- [ ] Login brute-force limiter verified
- [ ] CSRF required for cookie mutations
- [ ] Admin cannot access Super Admin-only APIs
- [ ] Session revocation invalidates existing cookies
- [ ] Dashboard loads on desktop, tablet, and mobile
- [ ] Dark and light themes work
- [ ] Backend enable/disable affects traffic
- [ ] Health check and circuit reset work
- [ ] Routing strategy change works and persists across restart
- [ ] Maintenance mode returns 503 while admin remains available
- [ ] Audit entries recorded for administrative actions

## F. Data plane verification

- [ ] Representative GET/POST/PUT/PATCH/DELETE through the gateway
- [ ] Query strings and encoded paths preserved
- [ ] Authorization/API-key headers preserved
- [ ] JSON, form-data, multipart upload verified
- [ ] Download/stream verified
- [ ] Request ID present and correlated to backend
- [ ] Backend 4xx format preserved
- [ ] Backend 5xx behavior understood (retry only for safe methods)
- [ ] No duplicate POST shipment/payment/wallet transactions under failure
- [ ] `Idempotency-Key` forwarded
- [ ] Oversized upload returns 413
- [ ] All-backends-down returns 503 with `Retry-After`
- [ ] CORS headers are gateway-owned, not reflected from backends
- [ ] Gateway admin cookies never reach backends

## G. Observability

- [ ] Structured JSON logs are visible in Render
- [ ] No sensitive data in logs
- [ ] `/lb/status` monitored externally with status token
- [ ] Alerting configured for readiness 503, all-backends-down, high 5xx, latency, and health degradation
- [ ] Request logs/error buffers reviewed under normal load
- [ ] Audit trail reviewed
- [ ] Retention expectations documented (in-memory, resets on restart)

## H. Security migration

- [ ] Direct backend access risk accepted and documented
- [ ] Backend shared-secret verification plan approved
- [ ] Log-only verification performed before enforcement
- [ ] Direct calls without the secret rejected after enforcement
- [ ] `/docs` and `/metrics` exposure policy decided
- [ ] Backend CORS restricted/disabled after traffic migration
- [ ] Direct backend URLs removed from frontends after confidence
- [ ] Secret rotation runbook tested
- [ ] Backend URLs not exposed by `/lb/status` or `/lb/admin/config`
- [ ] WAF/private networking/IP allowlist considered where available

## I. Performance and resilience

- [ ] Load test executed in staging/target environment (not just loopback)
- [ ] Rate limits tuned for real traffic and multiple source IPs
- [ ] Backend capacity/limits reviewed (existing backend 100 rate-limit headers observed)
- [ ] Health interval does not overload backends
- [ ] 100/500-concurrency behavior reviewed in target environment
- [ ] Memory/CPU monitored; bounded buffers confirmed
- [ ] Graceful SIGTERM tested during an in-flight request
- [ ] Rollback to direct backend URLs documented
- [ ] Single-instance versus multi-instance decision documented

## J. Go/no-go

- [ ] Staging smoke test passes (`npm run smoke`)
- [ ] Live read-only check passes
- [ ] Integration suite passes (40/40)
- [ ] Docker image built and tested in target environment
- [ ] Security sign-off obtained
- [ ] Operations owner and escalation path assigned
- [ ] Change window and rollback plan approved

## Known limitations to acknowledge in the go/no-go review

1. Default Round Robin is equal, not geo/latency-aware; each of the five domestic backends receives one-fifth (20%) of traffic.
2. WebSockets are not proxied.
3. Metrics/logs/audit/rate limits are process-local.
4. Admin accounts are env-managed; no 2FA or password-reset UI.
5. Direct backend access is not blocked until backend verification/network restrictions are deployed.
6. Docker and Render deployment were not executed in the authoring environment; validate before go-live.
7. Render free-tier disks/sleep and cold starts require plan/config decisions.

## Rollback criteria

Roll back if any of the following persist beyond the change window:

- sustained 5xx above agreed threshold,
- incorrect routing of unsafe/payment operations,
- CORS outage for a critical frontend,
- admin control plane unavailable,
- health monitoring false positives causing all-backends-down,
- data exposure or secret leakage.

Rollback steps are in `README.md` and `docs/SECURITY_MIGRATION.md`. Keep backend direct URLs available until confidence is established.
