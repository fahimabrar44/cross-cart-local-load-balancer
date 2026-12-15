/**
 * Vercel-only same-origin proxy for the LCCG-LB admin API.
 *
 * Why: the admin uses HTTP-only cookies and CSRF double-submit. Serving the SPA
 * from Vercel while calling Render directly would require third-party cookies
 * (blocked by some browsers). This function keeps /api/gateway first-party to
 * Vercel and relays the admin API to the Render gateway.
 *
 * Required Vercel environment variable (server-side, not VITE_):
 *   GATEWAY_ORIGIN=https://cross-cart-local-load-balancer.onrender.com
 *
 * The browser sends the real admin path in X-Admin-Api-Path; the function
 * validates it and strips it before calling the fixed gateway origin.
 */

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

const FORWARD_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  'user-agent',
  'x-csrf-token'
];

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']);

function jsonError(status, code, message) {
  return Response.json(
    {
      error: status >= 500 ? 'Bad Gateway' : 'Bad Request',
      message,
      statusCode: status,
      code
    },
    { status }
  );
}

// The old LCCG Render fleet is retired. Vercel projects that still carry an
// older GATEWAY_ORIGIN are transparently redirected to the live gateway so the
// admin proxy never relays Render's "no-server" 404 page to the dashboard.
const LIVE_GATEWAY_ORIGIN = 'https://cross-cart-local-load-balancer.onrender.com';
const RETIRED_LCCG_HOSTS = new Set([
  'lccg.onrender.com',
  'lccg-1.onrender.com',
  'lccg-2.onrender.com',
  'lccg-3.onrender.com',
  'lccg-4.onrender.com',
  'lccg-5.onrender.com',
  'lccg-main.onrender.com'
]);

export function gatewayOrigin() {
  const raw = (process.env.GATEWAY_ORIGIN || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
      return null;
    }
    if (url.username || url.password) return null;
    if (RETIRED_LCCG_HOSTS.has(url.hostname.toLowerCase())) {
      return new URL(LIVE_GATEWAY_ORIGIN).origin;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export default {
  async fetch(request) {
    const origin = gatewayOrigin();
    if (!origin) {
      return jsonError(
        503,
        'VERCEL_PROXY_NOT_CONFIGURED',
        'GATEWAY_ORIGIN is missing or invalid for the Vercel admin proxy.'
      );
    }

    const method = request.method.toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      return jsonError(405, 'METHOD_NOT_ALLOWED', 'This proxy does not support that method.');
    }

    const requestedPath = request.headers.get('x-admin-api-path') ?? '';
    if (
      !requestedPath.startsWith('/lb/admin') ||
      requestedPath.length > 4_096 ||
      /[\r\n]/.test(requestedPath)
    ) {
      return jsonError(400, 'INVALID_ADMIN_PATH', 'The admin API path is invalid.');
    }

    let target;
    try {
      target = new URL(requestedPath, `${origin}/`);
    } catch {
      return jsonError(400, 'INVALID_ADMIN_PATH', 'The admin API path is invalid.');
    }
    if (
      target.origin !== origin ||
      (target.pathname !== '/lb/admin' && !target.pathname.startsWith('/lb/admin/'))
    ) {
      return jsonError(400, 'INVALID_ADMIN_PATH', 'The admin API path is invalid.');
    }

    const upstreamHeaders = new Headers();
    // Deliberately do not forward Origin/Referer: this is a server-to-server
    // call, and the gateway's browser CORS allowlist must not be involved.
    for (const name of FORWARD_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) upstreamHeaders.set(name, value);
    }
    const DO_NOT_FORWARD = new Set([
      'host',
      'content-length',
      'origin',
      'referer',
      'forwarded',
      'x-forwarded-for',
      'x-forwarded-host',
      'x-forwarded-port',
      'x-forwarded-proto',
      'x-real-ip',
      'x-admin-api-path'
    ]);
    for (const [name, value] of request.headers) {
      const lower = name.toLowerCase();
      if (HOP_BY_HOP.has(lower)) continue;
      if (lower.startsWith('x-vercel-')) continue;
      if (DO_NOT_FORWARD.has(lower)) continue;
      if (!upstreamHeaders.has(name)) upstreamHeaders.set(name, value);
    }

    const declaredLength = Number(request.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredLength) && declaredLength > 1_048_576) {
      return jsonError(413, 'PAYLOAD_TOO_LARGE', 'The admin proxy request is too large.');
    }

    let body;
    if (method !== 'GET' && method !== 'HEAD') {
      body = await request.arrayBuffer();
    }

    const isEventStream = target.pathname === '/lb/admin/events';

    let upstream;
    try {
      upstream = await fetch(target, {
        method,
        headers: upstreamHeaders,
        body,
        redirect: 'manual',
        // The authenticated SSE feed is intentionally long-lived. Other admin
        // calls keep a hard 30s ceiling so a stuck gateway cannot pin a Vercel
        // function forever.
        signal: isEventStream ? undefined : AbortSignal.timeout(30_000)
      });
    } catch {
      return jsonError(
        502,
        'GATEWAY_UNREACHABLE',
        'The LCCG-LB gateway could not be reached from Vercel.'
      );
    }

    const responseHeaders = new Headers();
    upstream.headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (HOP_BY_HOP.has(lower)) return;
      if (lower === 'set-cookie') return;
      // fetch() decodes the body, so the relay must not advertise the original
      // compressed length or encoding.
      if (lower === 'content-encoding' || lower === 'content-length') return;
      responseHeaders.set(name, value);
    });

    const cookies =
      typeof upstream.headers.getSetCookie === 'function'
        ? upstream.headers.getSetCookie()
        : upstream.headers.get('set-cookie')
          ? [upstream.headers.get('set-cookie')]
          : [];
    for (const cookie of cookies) {
      responseHeaders.append('set-cookie', cookie);
    }

    return new Response(method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  }
};
