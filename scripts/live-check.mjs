#!/usr/bin/env node
import http from 'node:http';
import { loadConfig } from '../dist/config.js';
import { createGateway } from '../dist/app.js';

if (process.env.LIVE_CHECK_ALLOW_LIVE !== '1') {
  console.error(
    'This script sends read-only health requests to the configured live backends.\n' +
      'Set LIVE_CHECK_ALLOW_LIVE=1 to confirm.'
  );
  process.exit(1);
}

let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error(`Configuration error: ${error.message}`);
  process.exit(1);
}

const gateway = createGateway(config);
const server = http.createServer(gateway.app);
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

const port = Number(process.env.LIVE_CHECK_PORT ?? 10090);
const baseUrl = `http://127.0.0.1:${port}`;
const startedAt = Date.now();

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', resolve);
});
gateway.start();

async function get(path, options = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...options,
    signal: AbortSignal.timeout(20_000)
  });
}

try {
  let ready = false;
  while (Date.now() - startedAt < 90_000) {
    try {
      const response = await get('/readyz');
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Keep waiting for the startup health sweep.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('Gateway did not become ready within 90 seconds');

  const readyResponse = await get('/readyz');
  const readyBody = await readyResponse.json();
  console.log(
    `PASS readiness: ${readyBody.status}, ${readyBody.readyBackends}/${readyBody.enabledBackends} healthy backends`
  );

  const healthz = await get('/healthz');
  console.log(`PASS liveness: HTTP ${healthz.status}`);

  const adminUi = await get('/admin/');
  const adminHtml = await adminUi.text();
  console.log(
    `${adminUi.ok && adminHtml.includes('<div id="root">') ? 'PASS' : 'FAIL'} admin UI: HTTP ${adminUi.status}`
  );

  const proxyResults = [];
  for (let index = 0; index < 5; index += 1) {
    const started = performance.now();
    const response = await get('/health');
    const body = await response.json();
    proxyResults.push({
      status: response.status,
      backendStatus: body.status,
      latencyMs: Math.round((performance.now() - started) * 100) / 100
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  console.log(
    `Proxy /health results: ${proxyResults
      .map((item) => `HTTP ${item.status}/${item.backendStatus} ${item.latencyMs}ms`)
      .join(' | ')}`
  );

  const identifier =
    process.env.LIVE_CHECK_ADMIN_IDENTIFIER ??
    process.env.LIVE_CHECK_ADMIN_USERNAME;
  const password = process.env.LIVE_CHECK_ADMIN_PASSWORD;
  const totpCode = process.env.LIVE_CHECK_ADMIN_TOTP;
  const recoveryCode = process.env.LIVE_CHECK_ADMIN_RECOVERY_CODE;
  if (identifier && password) {
    const login = await fetch(`${baseUrl}/lb/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identifier,
        password,
        ...(totpCode ? { totpCode } : {}),
        ...(recoveryCode ? { recoveryCode } : {})
      }),
      signal: AbortSignal.timeout(15_000)
    });
    const loginBody = await login.json();
    if (!login.ok) throw new Error(`Admin login failed: ${loginBody.message}`);
    const setCookies = login.headers.getSetCookie?.() ?? [];
    const cookieHeader = setCookies
      .map((cookie) => cookie.split(';')[0])
      .join('; ');
    const overview = await get('/lb/admin/overview', {
      headers: { cookie: cookieHeader }
    });
    const overviewBody = await overview.json();
    console.log(
      `PASS admin control plane: signed in as ${loginBody.user.role}; ` +
        `${overviewBody.summary.activeBackends}/${overviewBody.summary.enabledBackends} active; ` +
        `${overviewBody.summary.requestsPerMinute} req/min`
    );
    await get('/lb/admin/auth/logout', {
      method: 'POST',
      headers: { cookie: cookieHeader }
    });
  } else {
    console.log(
      'SKIP admin login check (set LIVE_CHECK_ADMIN_IDENTIFIER/LIVE_CHECK_ADMIN_PASSWORD; optional LIVE_CHECK_ADMIN_TOTP or LIVE_CHECK_ADMIN_RECOVERY_CODE)'
    );
  }

  const failures = proxyResults.filter((item) => item.status !== 200);
  if (failures.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`LIVE CHECK FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  gateway.beginShutdown();
  await new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  });
  await gateway.shutdown();
}
