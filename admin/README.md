# LCCG-LB Admin Dashboard

React 19 + Vite admin control plane for the LCCG-LB gateway, built with **shadcn/ui**, Tailwind CSS, Radix primitives and Recharts.

The same build is used in two deployment modes:

1. **Bundled with the Render gateway** — built into the Docker image and served at `/admin/`.
2. **Standalone on Vercel** — served at the Vercel root, with the serverless proxy in `api/gateway.js` relaying admin API calls to Render.

## Vercel deployment

### Project settings

- **Root Directory:** `admin`
- **Framework Preset:** Vite
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Install Command:** `npm ci`
- **Node.js:** Vercel-supported 22/24 LTS

### Environment variables

Set these in **Vercel → Project → Settings → Environment Variables** for Production (and Preview if needed), then redeploy:

| Variable | Value | Exposure |
|---|---|---|
| `VITE_BASE_PATH` | `/` | Public build-time |
| `VITE_ADMIN_API_ROOT` | `/api/gateway` | Public build-time |
| `VITE_ADMIN_API_PROXY` | `1` | Public build-time |
| `GATEWAY_ORIGIN` | `https://cross-cart-local-load-balancer.onrender.com` | Server-only |

`GATEWAY_ORIGIN` must be the HTTPS Render gateway origin, with no path or trailing route. The function validates it and only proxies `/lb/admin/*`.

Do not put backend secrets, JWT secrets, or admin passwords in any `VITE_*` variable. `VITE_*` values are embedded in the browser bundle.

### Why the serverless proxy exists

The gateway uses an HTTP-only session cookie and CSRF double-submit. Calling Render directly from a Vercel page would make those cookies third-party, which Safari and some Chrome configurations block. `api/gateway.js` makes the admin API same-origin to Vercel:

```text
Browser → https://your-admin.vercel.app/api/gateway
        → https://cross-cart-local-load-balancer.onrender.com/lb/admin/*
```

The browser sends the target admin path in `X-Admin-Api-Path`. The function:

- allows only paths under `/lb/admin`;
- uses the fixed `GATEWAY_ORIGIN` (no open proxy/SSRF);
- forwards cookies, CSRF, authorization and admin JSON bodies;
- relays multiple `Set-Cookie` headers;
- strips browser `Origin`/`Referer` and Vercel infrastructure headers;
- caps proxied admin bodies at 1 MiB;
- returns generic 502/503 errors.

### Security headers

`vercel.json` applies CSP, HSTS, frame denial, referrer policy, permissions policy, nosniff and noindex headers. Hashed `/assets/*` are cached immutably.

### Operational notes

- Only backend accounts with `ADMIN` or `SUPER_ADMIN` roles work. Login is verified against a healthy LCCG backend; the dashboard also supports backend TOTP/recovery codes. Emergency gateway accounts are disabled unless `ADMIN_EMERGENCY_LOGIN=true` on Render.
- The gateway's admin/login rate limit sees the Vercel function's egress IP, not individual admin browser IPs, because the API is server-proxied. If you operate many administrators or expect login lockout noise, tune `ADMIN_RATE_LIMIT_MAX` and `LOGIN_RATE_LIMIT_MAX` on Render, or use the Render-served `/admin` dashboard instead.
- The dashboard opens an authenticated SSE feed at `/lb/admin/events`. Vercel functions may close long-lived responses at their execution limit; the client reconnects automatically and keeps polling as a fallback.
- The Render-bundled dashboard at `https://<gateway>/admin` remains available as a same-origin fallback.
- The Vercel proxy forwards only `/lb/admin/*`. It is not a proxy for `/api/v1/*` business traffic.
- If a **business frontend** on Vercel calls the gateway directly, add its exact origin to the gateway's `CORS_ORIGINS`. Admin proxy calls deliberately strip browser Origin/Referer.
- This SPA contains no secrets and no API keys.

### Local development

```bash
npm ci
npm run dev
```

Open `http://localhost:5173/admin/`. Vite proxies `/lb`, `/healthz` and `/readyz` to the local gateway on port 10000. Use the Render-served build configuration (default `/admin/` base, `/lb/admin` API root); do not set Vercel proxy variables for local Vite development.

### Production Render build

The Docker admin stage runs the default build with Vite base `/admin/` and API root `/lb/admin`. **Do not set `VITE_BASE_PATH=/` in the Render Docker environment**, because the gateway serves the UI under `/admin/`.
