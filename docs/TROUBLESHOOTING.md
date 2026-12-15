# LCCG-LB Troubleshooting Runbook

Always start with the request ID (`X-Request-Id`) and `/lb/status`. Do not paste credentials, JWTs, shared secrets, or full request bodies into tickets.

## 1. Service will not start

### `Configuration error` at boot

The gateway validates all secrets and ranges. Common causes:

- `ADMIN_JWT_SECRET` is short (1–31 characters) when explicitly set, or the persistent secret file cannot be written. Blank/placeholder values are auto-generated and persisted under the state directory; check Render logs for `configuration_warning` and `jwtSecretSource`. To set it manually:
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```
  Set **Render → Environment → ADMIN_JWT_SECRET**, or leave it blank to use the generated file.
- `ADMIN_PASSWORD_HASH` / `SUPER_ADMIN_PASSWORD_HASH` are placeholders or not scrypt format while `ADMIN_EMERGENCY_LOGIN=true`. Generate each with `npm run hash-password -- "..."` and paste only the `scrypt$...` hash. When `ADMIN_EMERGENCY_LOGIN=false` (default), placeholder hashes are ignored with a startup warning and do not block deployment.
- Admin and Super Admin usernames are identical.
- `CORS_ORIGINS` contains `*` or a URL with a path.
- `RETRY_METHODS` includes anything other than GET/HEAD.
- Duplicate backend IDs or malformed backend URLs.
- A number is outside its allowed range.

Generate hashes:

```bash
npm run hash-password -- "long unique password"
```

Generate JWT secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Do not print the actual environment in logs.

### `EACCES` writing state

The application process runs as `node` (UID 1000). The Render disk must be mounted at `/app/data`; Render commonly mounts a fresh disk as root-owned, so `docker-entrypoint.sh` briefly runs as root, chowns `/app/data`, and drops to `node` via `su-exec`. A custom bind mount may still override ownership. Verify:

```bash
docker compose exec lccg-lb ls -ld /app/data
```

Set `STATE_FILE=/app/data/gateway-state.json` or unset it to run without persistence.

### Port already in use / Render 502

- Local: another process on 10000.
- Render: the service must listen on `PORT` (10000 here) and use `/healthz`.
- Check Render logs for `gateway_listening`.

### Admin UI returns 503 “not built”

`ADMIN_UI_DIR` is wrong or the Docker admin build stage was skipped. Verify:

```bash
ls admin/dist/index.html
```

Build it:

```bash
npm run build:admin
```

The Dockerfile builds and copies it to `/app/admin/dist`.

## 2. Admin login problems

### Login page loads but authentication fails

- Normal login uses the **backend account**, not `ADMIN_USERNAME`. Use the phone or email and password of a backend user whose role is `ADMIN` or `SUPER_ADMIN`.
- A `403 ACCOUNT_NOT_AUTHORIZED` means the backend accepted the password but the role is not an administrator role.
- A `428 TWO_FACTOR_REQUIRED` is expected for 2FA accounts: enter the 6-digit authenticator code or a recovery code.
- `503 AUTH_BACKENDS_UNAVAILABLE` means no backend is currently selectable. Check `/healthz`, `/readyz`, and the backend health cards.
- `502 BACKEND_AUTH_UNAVAILABLE` means the selected backend failed the login request or timed out. Check backend health and `BACKEND_AUTH_TIMEOUT_MS`.
- `429 BACKEND_AUTH_RATE_LIMITED` means the backend lockout was reached (10 attempts / period). Wait for the backend cooldown; do not retry in a loop.
- Emergency env accounts are ignored unless `ADMIN_EMERGENCY_LOGIN=true`; then use `ADMIN_USERNAME` / `SUPER_ADMIN_USERNAME`.
- If Render logs show `admin_login_failed`, the identifier or credentials were rejected. Passwords and JWTs are never logged.

### “Authenticated” but immediately redirected to login

- Over HTTP with `ADMIN_COOKIE_SECURE=true`, browsers refuse the cookie. Use HTTPS in production or `false` only for local HTTP.
- `ADMIN_JWT_SECRET` changed, or all sessions were revoked, or `tokenVersion` advanced.
- Check the browser stores `lccg_admin` as HttpOnly and `lccg_csrf` as readable.
- If the service restarted without a persistent disk, control state can reset, but valid JWTs remain valid until expiry unless the JWT secret/token version changed.
- Server time must be correct for JWT `nbf`/`exp`.

### CSRF failures

Cookie-authenticated POST/PATCH/DELETE requires:

```http
X-CSRF-Token: <value of lccg_csrf cookie>
```

The React client does this automatically. If it fails after reload, clear site cookies and sign in again. A bearer token does not need CSRF.

### Super Admin-only 403

`GET /audit`, maintenance, and session revocation require the mapped `superadmin` role. Sign in with a backend account whose role is `SUPER_ADMIN`, or use the emergency Super Admin account if enabled.

### MongoDB configured but unavailable

- Check Render logs for `mongo_connection_failed` (credentials are redacted).
- `/lb/admin/config` reports `persistence.mongo.connected` and `error`.
- The gateway keeps running on the file/memory fallback unless `MONGODB_REQUIRED=true`.
- Verify the URI uses `mongodb://` or `mongodb+srv://`, the database exists, and the Render service can reach the cluster (IP allowlist/TLS).
- Do not point the control plane at the business API database; use a separate database.

## 3. CORS errors in browsers

Symptoms: browser blocks response, preflight fails, or `403 CORS_ORIGIN_DENIED`.

- Add the **exact origin** (scheme + host + port) to `CORS_ORIGINS`. No trailing slash, path, or wildcard.
- Same-origin dashboard requests are allowed automatically.
- Requests without an `Origin` header (curl, server-to-server) are allowed.
- If a CDN/custom domain fronts the frontend, add that origin too.
- `CORS_STRICT=true` rejects unknown origins; do not disable it to fix a configuration error.
- Backend CORS headers are intentionally stripped; do not try to fix CORS on the backend.
- Preflight is answered by the gateway and does not reach the backend.

## 4. All API requests return 503

Check `/readyz` and `/lb/status` (or dashboard backend cards).

### `ALL_BACKENDS_UNAVAILABLE`

No backend is enabled, healthy, and circuit-eligible.

1. Are backends enabled in the dashboard?
2. Are health checks returning 2xx JSON with an accepted `status`?
3. Is `HEALTH_ACCEPTED_STATUSES` strict (`healthy`) while backends report `degraded` during a Redis outage?
4. Are circuit breakers open? Open state waits for cooldown/half-open; manual reset is available.
5. Are Render backends cold-starting? Check health latency/errors.

Curl the real health endpoint directly:

```bash
curl -fsS https://cross-cart-global-domistic-courier-1-5phx.onrender.com/health | jq
```

Do not bypass the gateway for business traffic; use this only for diagnosis.

### `MAINTENANCE_MODE`

A Super Admin enabled maintenance. Go to Settings and disable it. It persists across restarts when the state file/disk is available.

### Load balancer healthy but client gets 503 with upstream body

Individual backend 503 bodies are preserved for unsafe methods and for the final attempt. Look at the request log `errorCode` and backend ID.

## 5. Health checks mark backends unhealthy

### Status mismatch (degraded)

Current observed backend behavior returns HTTP 200 with `"status":"degraded"` when Redis is down while MongoDB is up. Default policy excludes degraded nodes. Choose deliberately:

```dotenv
HEALTH_ACCEPTED_STATUSES=healthy,degraded
```

Then verify business endpoints and backend logs; re-enable strict mode if Redis is critical.

### Timeouts on Render free tier

Cold starts can exceed 3s. Increase:

```dotenv
HEALTH_CHECK_TIMEOUT_MS=15000
HEALTH_CHECK_INTERVAL_MS=30000
HEALTH_CHECK_CONCURRENCY=2
```

Health probes continue during failure and wake sleeping services. Recovery needs two consecutive successes (default). On a paid always-on plan, cold starts are less frequent.

### Missing status field

If a future backend returns 2xx health without JSON `status`, either restore the contract or set:

```dotenv
HEALTH_REQUIRE_STATUS_FIELD=false
```

Disabling status validation reverts to 2xx-only health, which is weaker; prefer fixing the health response.

### Health endpoint overload

Default: 5 backends every ~10s with concurrency 2 and jitter. Do not set a very low interval without accounting for backend rate limits and cold starts.

## 6. Intermittent 502/503/504 and retries

- `PROXY_TIMEOUT_MS` is time to first upstream response header; default 30s.
- `PROXY_IDLE_TIMEOUT_MS` aborts stalled transfers; long live streams are fine while data flows.
- Safe GET/HEAD retry on connection failure or configured statuses (`502,503,504`). Unsafe methods are never retried.
- Check the Errors page for `attempt` phase entries and request IDs.
- A final backend 5xx body is passed through; inspect the backend.
- Render and Cloudflare may have their own gateway timeouts (often ~100s). Keep app timeouts below those limits.

## 7. Uploads fail with 413

- Gateway default: 50 MiB (`MAX_REQUEST_BODY_BYTES`).
- Admin JSON body limit: 256 KiB.
- Render/Cloudflare may impose lower request-body/time limits.
- Declared oversized `Content-Length` is rejected before proxying.
- Chunked bodies are counted while streaming; the upstream may receive a partial request when aborted.
- Do not buffer files at the gateway; if you need larger files, raise the limit within platform constraints or move to direct object-storage uploads.

## 8. Requests hang or streams cut off

- Check `PROXY_TIMEOUT_MS` and `PROXY_IDLE_TIMEOUT_MS`.
- Ensure the client and backend keep the stream active.
- The gateway does not support WebSocket upgrades; use a dedicated realtime service if needed.
- Long uploads depend on `server.requestTimeout` (300s) and platform limits.
- Check for client abort (`aborted` outcome/499 in logs).

## 9. 429 Too Many Requests

- Gateway API limiter: `RATE_LIMIT_MAX` per `RATE_LIMIT_WINDOW_MS` per IP.
- Admin limiter: `ADMIN_RATE_LIMIT_MAX`.
- Login limiter: 10 failed attempts / 15 min per IP.
- Backend rate limits are preserved; the gateway does not retry 429.
- If every user shares a bucket, `TRUST_PROXY` is wrong or a reverse proxy is not forwarding the client IP correctly. On Render, the client IP arrives through Cloudflare and Render's router; the project defaults to `TRUST_PROXY=3`. Local direct access should use `0`. Validate by comparing gateway logs/rate-limit behavior from two distinct client networks.
- The memory limiter resets on restart and is per instance.

## 9a. Vercel admin dashboard problems

### Vercel build fails or shows a blank page

- Vercel project Root Directory must be `admin`.
- Set `VITE_BASE_PATH=/` in Vercel. The Render-bundled build uses `/admin/`; using `/` there breaks the Render dashboard.
- Build command `npm run build`; output `dist`.
- Open DevTools Network: assets should load from `/assets/*`, not `/admin/assets/*`, on Vercel.

### Login returns 503 `VERCEL_PROXY_NOT_CONFIGURED`

Set the **server-side** Vercel environment variable:

```text
GATEWAY_ORIGIN=https://cross-cart-local-load-balancer.onrender.com
```

No path, no trailing slash. Redeploy after changing it. Do not prefix it with `VITE_`; it must not be exposed to the browser.

### Vercel admin proxy returns 404 `Not Found` with `x-render-routing: no-server`

The Vercel project's `GATEWAY_ORIGIN` still points at a retired `lccg*.onrender.com` Render service. The proxy now migrates those retired hosts to `https://cross-cart-local-load-balancer.onrender.com` automatically; redeploy the admin project from the latest commit. You should still update `GATEWAY_ORIGIN` to the live gateway URL in Vercel Project Settings for clarity.

### Vercel admin calls fail but Render `/admin` works

- `VITE_ADMIN_API_ROOT` must be `/api/gateway`.
- `VITE_ADMIN_API_PROXY` must be `1`.
- The Vercel function path is `admin/api/gateway.js`; confirm the deployment includes a function at `/api/gateway`.
- Check Vercel function logs for `GATEWAY_UNREACHABLE` or a 5xx from the gateway.
- The function strips `Origin`; you do not need to add the Vercel origin to the gateway's CORS allowlist for admin calls. (Business frontends still need CORS origins.)
- If login succeeds but mutations fail with CSRF, ensure browser cookies from the Vercel domain are not being blocked. The proxy keeps them first-party; do not call Render directly from the Vercel SPA.

### Admin login is rate-limited unexpectedly

The Vercel function calls Render server-to-server, so all admin/login traffic shares the function's egress IP at the gateway. Raise `LOGIN_RATE_LIMIT_MAX`/`ADMIN_RATE_LIMIT_MAX` if needed, or use the Render-served dashboard.

### Business API calls from the Vercel frontend fail CORS

The included Vercel proxy is for the **admin API only**. If you deploy a customer-facing frontend on Vercel that calls business APIs directly, add its exact origin to the gateway's `CORS_ORIGINS`. Never expose backend secrets in Vercel `VITE_*` variables.

## 10. Dashboard is empty or stale

- `/healthz` may be alive while `/readyz` is 503. Empty metrics before the first request is normal.
- Metrics/logs are in memory and reset on restart.
- The dashboard pauses polling when the tab is hidden and refreshes on visibility.
- Browser clock skew affects relative times but not server data.
- A 401 anywhere triggers redirect to login; re-authenticate.

## 11. Admin changes lost after deploy/restart

- Without `STATE_FILE`, all admin overrides are in-memory.
- On Render, confirm the persistent disk is mounted at `/app/data` and `STATE_FILE=/app/data/gateway-state.json`.
- Free Render services cannot attach disks.
- Multiple gateway instances do not share state; make changes per instance or deploy one instance.
- Logs/metrics/audit are never persisted by design.

## 12. Redirected to login after a deploy

Rotating `ADMIN_JWT_SECRET` or revoking sessions invalidates tokens. Sign in again. If this happens unexpectedly, review the audit trail and Render deploy history.

## 13. Direct backend calls still work

That is expected until the backend shared-secret/network migration is completed. Adding `BACKEND_SHARED_SECRET` to the gateway only sends a header; the existing backends currently ignore it. See `docs/SECURITY_MIGRATION.md`.

## 14. Render health check failures

- Health path must be `/healthz`, not `/health`.
- The process must listen on `0.0.0.0` and port 10000.
- Startup fails if credentials are missing → Render reports unhealthy. Check the deploy logs.
- `/healthz` always returns liveness even when backends are down; readiness is `/readyz`.
- Ensure the image built the admin stage without failing (admin build runs inside Docker).

## 15. Correlation and evidence collection

For an incident, collect:

1. `X-Request-Id` from the client response.
2. Gateway request-log entry (admin dashboard) and error entries for that ID.
3. Backend ID/region and upstream request ID (`X-Backend-Request-Id`).
4. `/lb/status` snapshot (redact status token).
5. Backend logs for the same time and path.
6. Render deploy/revision timestamps.

Do not collect authorization headers, cookies, admin tokens, request bodies, or full URLs with query strings that may contain secrets.

## 16. Useful commands

```bash
# liveness / readiness
curl -i http://localhost:10000/healthz
curl -i http://localhost:10000/readyz

# protected status
curl -sS http://localhost:10000/lb/status \
  -H "X-Status-Token: $LB_STATUS_TOKEN" | jq

# direct health contract diagnosis (not business traffic)
curl -sS https://cross-cart-global-domistic-courier-1-5phx.onrender.com/health | jq

# validate configuration by starting the gateway
node dist/server.js

# tests
npm test
npm run typecheck
npm run typecheck:admin

# container logs
docker compose logs -f --tail=200 lccg-lb
```
