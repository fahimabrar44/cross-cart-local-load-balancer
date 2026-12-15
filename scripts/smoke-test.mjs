#!/usr/bin/env node
const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const baseUrl = (arg('url', process.env.SMOKE_BASE_URL ?? '')).replace(/\/$/, '');
if (!baseUrl) {
  console.error(
    'Usage: node scripts/smoke-test.mjs --url https://cross-cart-local-load-balancer.onrender.com [--status-token TOKEN]'
  );
  process.exit(1);
}

const identifier =
  process.env.SMOKE_ADMIN_IDENTIFIER ??
  process.env.SMOKE_ADMIN_USERNAME;
const password = process.env.SMOKE_ADMIN_PASSWORD;
const totpCode = process.env.SMOKE_ADMIN_TOTP;
const recoveryCode = process.env.SMOKE_ADMIN_RECOVERY_CODE;
const statusToken = arg('status-token', process.env.SMOKE_STATUS_TOKEN ?? '');
const timeout = Number(arg('timeout-ms', '15000'));
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  process.stdout.write(
    `${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}\n`
  );
}

async function request(path, options = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...options,
    signal: AbortSignal.timeout(timeout),
    headers: { accept: 'application/json', ...(options.headers ?? {}) }
  });
}

async function main() {
  process.stdout.write(`LCCG-LB smoke test: ${baseUrl}\n`);

  try {
    const health = await request('/healthz');
    const healthBody = await health.json();
    record(
      'liveness /healthz',
      health.ok && healthBody.status === 'ok',
      `HTTP ${health.status}`
    );
  } catch (error) {
    record('liveness /healthz', false, error.message);
  }

  try {
    const ready = await request('/readyz');
    const readyBody = await ready.json();
    record(
      'readiness /readyz',
      ready.ok && readyBody.status === 'ready',
      `${readyBody.readyBackends ?? '?'} ready backend(s)`
    );
  } catch (error) {
    record('readiness /readyz', false, error.message);
  }

  try {
    const admin = await request('/admin/', {
      headers: { accept: 'text/html' }
    });
    const html = await admin.text();
    record(
      'admin dashboard asset',
      admin.ok && html.includes('<div id="root">'),
      `HTTP ${admin.status}`
    );
  } catch (error) {
    record('admin dashboard asset', false, error.message);
  }

  if (statusToken) {
    try {
      const status = await request('/lb/status', {
        headers: { 'x-status-token': statusToken }
      });
      const body = await status.json();
      record(
        'protected status token',
        status.ok && typeof body.status === 'string',
        `gateway status ${body.status}`
      );
    } catch (error) {
      record('protected status token', false, error.message);
    }
  }

  if (identifier && password) {
    try {
      const login = await request('/lb/admin/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          identifier,
          password,
          ...(totpCode ? { totpCode } : {}),
          ...(recoveryCode ? { recoveryCode } : {})
        })
      });
      const loginBody = await login.json();
      const headers = login.headers;
      const setCookies = headers.getSetCookie?.() ?? [];
      const cookieHeader = setCookies
        .map((cookie) => cookie.split(';')[0])
        .join('; ');
      record(
        'admin login',
        login.ok && Boolean(loginBody.user),
        login.ok ? `signed in as ${loginBody.user.role}` : loginBody.message
      );
      if (login.ok) {
        const me = await request('/lb/admin/auth/me', {
          headers: { cookie: cookieHeader }
        });
        record('authenticated admin API', me.ok, `HTTP ${me.status}`);
        const overview = await request('/lb/admin/overview', {
          headers: { cookie: cookieHeader }
        });
        if (overview.ok) {
          const data = await overview.json();
          record(
            'dashboard overview data',
            true,
            `${data.summary.activeBackends}/${data.summary.enabledBackends} backends active`
          );
        } else {
          record('dashboard overview data', false, `HTTP ${overview.status}`);
        }
        const logout = await request('/lb/admin/auth/logout', {
          method: 'POST',
          headers: { cookie: cookieHeader }
        });
        record('admin logout', logout.status === 204, `HTTP ${logout.status}`);
      }
    } catch (error) {
      record('admin login', false, error.message);
    }
  } else {
    process.stdout.write(
      'SKIP  authenticated admin checks (set SMOKE_ADMIN_IDENTIFIER and SMOKE_ADMIN_PASSWORD; optional SMOKE_ADMIN_TOTP or SMOKE_ADMIN_RECOVERY_CODE)\n'
    );
  }

  const failures = results.filter((result) => !result.ok);
  process.stdout.write(
    `\n${results.length - failures.length}/${results.length} smoke checks passed.\n`
  );
  if (failures.length > 0) process.exitCode = 1;
}

await main();
