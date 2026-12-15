# Security Migration Plan — Restricting Direct Backend Access

## 1. Current risk

The LCCG domestic backends (five Render services at `cross-cart-global-domistic-courier*.onrender.com`) are publicly reachable on `*.onrender.com` and are not modified by LCCG-LB. Until the backends enforce a shared secret or network restriction, anyone who knows a backend URL can bypass the gateway and call the API directly.

This means LCCG-LB alone provides:

- load balancing, health gating, safe retries, observability, rate limiting at the edge, CORS allowlisting for browsers, and admin controls;

but **does not** currently provide:

- absolute prevention of direct backend access.

The gateway already implements the outbound half of backend shared-secret authentication:

```http
X-Gateway-Secret: <BACKEND_SHARED_SECRET>
X-Gateway-Id: <instance>
```

Health probes also include `X-Gateway-Secret` when configured. The remaining step is for the existing backends to verify the header. That requires a backend code/config change and a controlled rollout.

> Do not claim “backends are private” until backend verification or network restrictions are actually deployed.

## 2. Migration principles

1. No frontend or client outage.
2. Keep direct backend URLs available for rollback until confidence is proven.
3. Do not modify business logic in this project.
4. Treat the shared secret as production secret material in Render/GitHub secret stores.
5. Roll out in phases with monitoring at each step.
6. Never put backend secrets in frontend code.

## 3. Phase 0 — Inventory and baseline

- Confirm all backend routes requiring direct access, public endpoints, webhook receivers, and health paths.
- Note that the existing backend CORS reflects arbitrary origins. The gateway replaces CORS, but direct access still exposes the permissive behavior.
- Capture baseline gateway metrics with all five domestic backends warm:
  - health pass rate,
  - p95 latency,
  - 4xx/5xx rate,
  - current rate-limit headers.
- Decide the health policy:
  - strict `healthy` (default) excludes Redis-degraded nodes;
  - `healthy,degraded` keeps serving if Redis is non-critical.
- Ensure Render environment secrets use a password manager and are not shared in chat or commits.

## 4. Phase 1 — Deploy LCCG-LB alongside direct access

1. Deploy the gateway following `README.md` and `render.yaml`.
2. Configure:
   - admin and superadmin hashes,
   - JWT secret,
   - status token,
   - `CORS_ORIGINS` for all frontend origins,
   - `PUBLIC_BASE_URL`,
   - Render disk and `STATE_FILE`.
3. Leave all backend URLs unchanged.
4. Verify:
   - `/healthz`, `/readyz`,
   - dashboard login for both roles,
   - five health cards,
   - a representative read-only `GET` through the gateway,
   - CORS preflight from each frontend origin.
5. Do not switch all clients yet.

## 5. Phase 2 — Move frontend traffic through the gateway

1. Change frontend API base URL to `https://<gateway-host>`.
2. Keep paths and auth headers unchanged.
3. Add every browser origin to `CORS_ORIGINS`.
4. Canary:
   - internal users,
   - one tenant/region,
   - or a percentage of traffic.
5. Monitor:
   - gateway 5xx and upstream 5xx,
   - 429s,
   - request latency,
   - backend health/circuit states,
   - replay/duplicate reports (should not occur from automatic retry).
6. Keep direct backend URLs in the rollback configuration.

Rollback at this phase is immediate: point frontends back to direct backend URLs.

## 6. Phase 3 — Backend shared-secret enforcement (requires backend change)

Generate a long random secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Set it on the gateway:

```dotenv
BACKEND_SHARED_SECRET=<same value>
```

Set the same value on each backend under a backend-specific env name, for example:

```dotenv
LCCG_GATEWAY_SHARED_SECRET=<same value>
```

### Reference verification pattern (Fastify)

This is migration guidance, not code applied to the existing services:

```ts
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const expected = process.env.LCCG_GATEWAY_SHARED_SECRET;

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function gatewayGuard(app: FastifyInstance): Promise<void> {
  if (!expected) return; // rollout mode; fail closed after cutover

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    // Preserve explicitly public routes if the business requires them.
    if (request.url.startsWith('/health') || request.url.startsWith('/docs')) return;

    const provided = request.headers['x-gateway-secret'];
    if (
      typeof provided !== 'string' ||
      !safeEqual(provided, expected)
    ) {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Direct backend access is not permitted.',
        statusCode: 403
      });
    }
  });
}
```

Implementation notes for the existing backends:

- Verify on every business API route.
- Decide deliberately whether `/docs`, `/docs/json`, `/openapi`, and `/metrics` stay public; usually restrict them to operators.
- Health checks from LCCG-LB already send the secret, so either validate `/health` or keep only `/health` public for infrastructure probes.
- Use constant-time comparison.
- Never log the header.
- Reject direct requests without the header after the cutover.
- Ensure webhooks and third-party callbacks use routes that are intentionally public and protected by their own signature verification.

### Rollout sequence

1. Deploy backend verification in **log-only** mode first (record missing/invalid secret; do not reject).
2. Confirm LCCG-LB traffic always presents the secret and direct traffic is identified.
3. Enable enforcement in a canary backend.
4. Roll out provider-by-provider.
5. Keep a short rollback window with the secret unchanged.

### Critical caveat

If a custom domain/CDN/WAF in front of the backend strips or rewrites `X-Gateway-Secret`, enforcement will reject legitimate traffic. Validate headers end-to-end before enabling rejection.

## 7. Phase 4 — Restrict direct network access

Choose one or more controls that fit the Render plan:

### Option A: Render private networking / private services

- Move backends to private-only networking where possible.
- Give LCCG-LB the internal service URLs.
- Verify that public URLs are removed or no longer reachable.
- This is the strongest option but is a larger infrastructure migration and may break direct integrations; test in staging.
- Backend URLs are configurable through `BACKENDS_JSON` or `BACKEND_n_URL`, so no code change is needed in LCCG-LB.

### Option B: WAF / IP allowlist / egress controls

- Place backends behind a WAF or allow only known gateway egress IPs.
- Render's available IP allowlist/WAF features depend on plan.
- Ensure health checks originate from the same allowed egress or are handled separately.
- Monitor false rejections.

### Option C: Backend middleware enforcement only

- Use the shared-secret guard in Phase 3.
- Keep public URLs but reject requests lacking the gateway header.
- Protect `/docs` and `/metrics` separately.
- This is the least disruptive and is recommended as the first enforcement layer.

## 8. Phase 5 — Lock down CORS and remove direct URLs

- Backend CORS currently reflects arbitrary origins. After traffic is through LCCG-LB, restrict or disable backend CORS for browser use.
- Remove direct backend URLs from:
  - frontend environment variables,
  - mobile app configuration,
  - public documentation,
  - monitoring scripts that can use the gateway/status token instead.
- Leave direct URLs only in break-glass operational runbooks and backend deployment configuration.
- Rotate the shared secret after the migration window.

## 9. Admin security migration

- Generate unique Admin and Super Admin passwords (≥16 random characters; the hash tool enforces ≥12).
- Use scrypt hashes only; never store or commit plaintext.
- Use a 48-byte random JWT secret.
- Set `ADMIN_COOKIE_SECURE=true` on HTTPS.
- Restrict `CORS_ORIGINS` to exact production frontend origins; remove localhost.
- Enable `LB_STATUS_TOKEN` for uptime monitoring; do not use admin credentials for monitors.
- Keep Super Admin for a very small set of operators; use Admin for daily operations.
- Rotate JWT secret to invalidate all sessions if a token is suspected compromised; use the dashboard “Revoke all sessions” for routine revocation.
- Review the audit trail for unexpected logins or changes.
- Review Render access controls and 2FA on the Render account/GitHub repository.

## 10. Secret rotation runbook

### Shared backend secret

1. Add the new secret to both gateway and backends, accepting both old and new during a transition window if supported.
2. Update the gateway first (new secret), but do not remove old acceptance in backends yet.
3. Update all backends.
4. Remove old-secret acceptance.
5. Redeploy gateway and verify health/traffic.

For the current single-value implementation, schedule a maintenance window and rotate gateway + backends together; health will show failures until both sides match.

### Admin credentials

1. Generate a new hash.
2. Update the Render env for the relevant account.
3. Restart/redeploy.
4. Use Super Admin session revocation if needed.
5. Confirm old credentials fail.

### JWT secret and status token

- Updating `ADMIN_JWT_SECRET` invalidates every admin session.
- Updating `LB_STATUS_TOKEN` invalidates external status monitors; update them atomically.

## 11. Verification checklist

- [ ] Gateway health probes include the shared secret
- [ ] Backends log-only verification shows legitimate traffic has a valid header
- [ ] Direct request without the header is rejected by each backend
- [ ] Public webhook routes still work and use their own signature checks
- [ ] Health checks continue passing with enforcement active
- [ ] Dashboard login works for Admin and Super Admin
- [ ] CSRF-protected mutations work
- [ ] CORS allowlist rejects unknown origins
- [ ] Backend `/docs` and `/metrics` policy decided
- [ ] Direct backend URLs removed from clients
- [ ] Secrets rotated and stored in Render/GitHub secret stores
- [ ] Rollback plan tested
- [ ] Audit logs reviewed

## 12. Rollback

If enforcement causes an outage:

1. Disable backend shared-secret rejection (keep logging).
2. Confirm gateway health checks recover.
3. Restore client base URLs to direct backends if the gateway itself is faulty.
4. Roll back the backend deployment.
5. Investigate with gateway request IDs and backend logs.
6. Do not disable CORS allowlisting or CSRF to “fix” a connectivity issue.
