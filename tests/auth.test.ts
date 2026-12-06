import { afterEach, describe, expect, it } from 'vitest';
import {
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
  SUPER_ADMIN_PASSWORD,
  SUPER_ADMIN_USERNAME,
  startTestGateway,
  type LoginCapture,
  type TestGatewayHarness
} from './helpers/gateway.js';
import { startMockBackend, type MockBackend } from './helpers/mock-backend.js';

const harnesses: TestGatewayHarness[] = [];
const backends: MockBackend[] = [];
const STATUS_TOKEN = 'status-token-test-1234567890';

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.close()));
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function setup(): Promise<{
  harness: TestGatewayHarness;
  first: MockBackend;
  second: MockBackend;
}> {
  const first = await startMockBackend({ name: 'auth-a' });
  const second = await startMockBackend({ name: 'auth-b' });
  backends.push(first, second);
  const harness = await startTestGateway({
    backends: [first, second].map((mock) => ({
      id: mock.name,
      name: mock.name,
      url: mock.url
    })),
    env: {
      LB_STATUS_TOKEN: STATUS_TOKEN,
      BACKEND_SHARED_SECRET: 'super-secret-gateway-value'
    }
  });
  harnesses.push(harness);
  return { harness, first, second };
}

function authHeaders(login: LoginCapture): Record<string, string> {
  return {
    cookie: login.cookieHeader,
    'x-csrf-token': login.body.csrfToken ?? ''
  };
}

describe('Administrator authentication and authorization', () => {
  it('rejects unauthenticated admin APIs and invalid credentials', async () => {
    const { harness } = await setup();

    const unauthenticated = await fetch(`${harness.baseUrl}/lb/admin/overview`);
    expect(unauthenticated.status).toBe(401);
    const unauthenticatedBody = (await unauthenticated.json()) as { code: string };
    expect(unauthenticatedBody.code).toBe('ADMIN_AUTH_REQUIRED');

    const badLogin = await harness.login(ADMIN_USERNAME, 'not-the-password');
    expect(badLogin.status).toBe(401);
    expect(badLogin.body.code).toBe('INVALID_CREDENTIALS');
    expect(badLogin.cookieHeader).toBe('');
  });

  it('issues secure HTTP-only cookies and enforces CSRF for cookie mutations', async () => {
    const { harness } = await setup();
    const login = await harness.login(ADMIN_USERNAME, ADMIN_PASSWORD);
    expect(login.status).toBe(200);
    expect(login.body.user?.role).toBe('admin');
    expect(login.body.accessToken).toBeUndefined();
    expect(login.cookieHeader).toContain('lccg_admin=');
    expect(login.cookieHeader).toContain('lccg_csrf=');

    const adminCookie = login.setCookies.find((cookie) =>
      cookie.startsWith('lccg_admin=')
    );
    const csrfCookie = login.setCookies.find((cookie) =>
      cookie.startsWith('lccg_csrf=')
    );
    expect(adminCookie).toContain('HttpOnly');
    expect(csrfCookie).not.toContain('HttpOnly');

    const me = await fetch(`${harness.baseUrl}/lb/admin/auth/me`, {
      headers: { cookie: login.cookieHeader }
    });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as { user: { username: string } };
    expect(meBody.user.username).toBe(ADMIN_USERNAME);

    const noCsrf = await fetch(`${harness.baseUrl}/lb/admin/routing`, {
      method: 'PATCH',
      headers: {
        cookie: login.cookieHeader,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ strategy: 'LEAST_CONNECTIONS' })
    });
    expect(noCsrf.status).toBe(403);
    const csrfFailure = (await noCsrf.json()) as { code: string };
    expect(csrfFailure.code).toBe('CSRF_VALIDATION_FAILED');

    const withCsrf = await fetch(`${harness.baseUrl}/lb/admin/routing`, {
      method: 'PATCH',
      headers: {
        ...authHeaders(login),
        'content-type': 'application/json'
      },
      body: JSON.stringify({ strategy: 'LEAST_CONNECTIONS' })
    });
    expect(withCsrf.status).toBe(200);
    const routing = (await withCsrf.json()) as { strategy: string };
    expect(routing.strategy).toBe('LEAST_CONNECTIONS');
  });

  it('supports bearer tokens for automation and enforces superadmin-only routes', async () => {
    const { harness } = await setup();
    const tokenResponse = await fetch(`${harness.baseUrl}/lb/admin/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })
    });
    expect(tokenResponse.status).toBe(200);
    const tokenBody = (await tokenResponse.json()) as {
      accessToken: string;
      user: { role: string };
    };
    expect(tokenBody.accessToken).toBeTruthy();

    const bearerMe = await fetch(`${harness.baseUrl}/lb/admin/auth/me`, {
      headers: { authorization: `Bearer ${tokenBody.accessToken}` }
    });
    expect(bearerMe.status).toBe(200);

    const adminLogin = await harness.login(ADMIN_USERNAME, ADMIN_PASSWORD);
    const deniedAudit = await fetch(`${harness.baseUrl}/lb/admin/audit`, {
      headers: { cookie: adminLogin.cookieHeader }
    });
    expect(deniedAudit.status).toBe(403);
    const deniedBody = (await deniedAudit.json()) as { code: string };
    expect(deniedBody.code).toBe('ADMIN_ROLE_REQUIRED');

    const superLogin = await harness.login(
      SUPER_ADMIN_USERNAME,
      SUPER_ADMIN_PASSWORD
    );
    expect(superLogin.status).toBe(200);
    const audit = await fetch(`${harness.baseUrl}/lb/admin/audit`, {
      headers: { cookie: superLogin.cookieHeader }
    });
    expect(audit.status).toBe(200);
    const auditBody = (await audit.json()) as {
      items: Array<{ action: string; actor: string; role: string }>;
    };
    expect(auditBody.items.length).toBeGreaterThan(0);
    const awesomeLogin = auditBody.items.find(
      (entry) => entry.action === 'admin_login' && entry.actor === ADMIN_USERNAME
    );
    expect(awesomeLogin?.role).toBe('admin');
  });

  it('protects /lb/status with admin auth or the status token and hides backend hosts', async () => {
    const { harness } = await setup();

    const unauthenticated = await fetch(`${harness.baseUrl}/lb/status`);
    expect(unauthenticated.status).toBe(401);

    const status = await fetch(`${harness.baseUrl}/lb/status`, {
      headers: { 'x-status-token': STATUS_TOKEN }
    });
    expect(status.status).toBe(200);
    const text = await status.text();
    expect(text).not.toContain('127.0.0.1');
    expect(text).not.toContain('http://');
    const body = JSON.parse(text) as {
      summary: { servingBackends: number };
      backends: Array<{ id: string }>;
    };
    expect(body.summary.servingBackends).toBe(2);
    expect(body.backends).toHaveLength(2);

    const superLogin = await harness.login(
      SUPER_ADMIN_USERNAME,
      SUPER_ADMIN_PASSWORD
    );
    const viaCookie = await fetch(`${harness.baseUrl}/lb/status`, {
      headers: { cookie: superLogin.cookieHeader }
    });
    expect(viaCookie.status).toBe(200);
  });

  it('never exposes backend URLs or secrets through the admin config endpoint', async () => {
    const { harness, first } = await setup();
    const login = await harness.login(SUPER_ADMIN_USERNAME, SUPER_ADMIN_PASSWORD);
    const response = await fetch(`${harness.baseUrl}/lb/admin/config`, {
      headers: { cookie: login.cookieHeader }
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('routingStrategy');
    expect(text).not.toContain(first.url);
    expect(text).not.toContain('super-secret-gateway-value');
    expect(text).not.toContain(login.body.csrfToken ?? 'csrf-not-present');
    expect(text).not.toContain('scrypt$');
    expect(text).not.toContain('test-jwt-secret');
  });

  it('lets admins disable a backend and routes traffic to the remaining fleet', async () => {
    const { harness, first, second } = await setup();
    const login = await harness.login(ADMIN_USERNAME, ADMIN_PASSWORD);

    const response = await fetch(`${harness.baseUrl}/lb/admin/backends/auth-a`, {
      method: 'PATCH',
      headers: {
        ...authHeaders(login),
        'content-type': 'application/json'
      },
      body: JSON.stringify({ enabled: false })
    });
    expect(response.status).toBe(200);

    first.resetStats();
    second.resetStats();
    for (let index = 0; index < 6; index += 1) {
      const proxied = await fetch(`${harness.baseUrl}/api/v1/disabled/${index}`);
      expect(proxied.status).toBe(200);
      await proxied.text();
    }
    expect(first.apiRequestCount).toBe(0);
    expect(second.apiRequestCount).toBe(6);
  });

  it('applies superadmin maintenance mode while leaving the control plane available', async () => {
    const { harness } = await setup();
    const login = await harness.login(SUPER_ADMIN_USERNAME, SUPER_ADMIN_PASSWORD);

    const enable = await fetch(`${harness.baseUrl}/lb/admin/maintenance`, {
      method: 'POST',
      headers: {
        ...authHeaders(login),
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        enabled: true,
        message: 'Scheduled maintenance in progress.'
      })
    });
    expect(enable.status).toBe(200);

    const proxied = await fetch(`${harness.baseUrl}/api/v1/parcels/`);
    expect(proxied.status).toBe(503);
    const body = (await proxied.json()) as { code: string; message: string };
    expect(body.code).toBe('MAINTENANCE_MODE');
    expect(body.message).toBe('Scheduled maintenance in progress.');

    const adminOverview = await fetch(`${harness.baseUrl}/lb/admin/overview`, {
      headers: { cookie: login.cookieHeader }
    });
    expect(adminOverview.status).toBe(200);

    const disable = await fetch(`${harness.baseUrl}/lb/admin/maintenance`, {
      method: 'POST',
      headers: {
        ...authHeaders(login),
        'content-type': 'application/json'
      },
      body: JSON.stringify({ enabled: false })
    });
    expect(disable.status).toBe(200);
  });

  it('disables a weak optional status token instead of refusing to start', async () => {
    const mock = await startMockBackend({ name: 'weak-token-backend' });
    backends.push(mock);
    const harness = await startTestGateway({
      backends: [
        { id: 'weak-token-backend', name: 'weak-token-backend', url: mock.url }
      ],
      env: { LB_STATUS_TOKEN: 'too-short' }
    });
    harnesses.push(harness);

    expect(harness.gateway.config.statusToken).toBeNull();
    expect(harness.gateway.config.configWarnings.join(' ')).toContain(
      'LB_STATUS_TOKEN'
    );

    const response = await fetch(`${harness.baseUrl}/lb/status`, {
      headers: { 'x-status-token': 'too-short' }
    });
    expect(response.status).toBe(401);
  });

  it('revokes all administrator sessions with a global token version bump', async () => {
    const { harness } = await setup();
    const login = await harness.login(SUPER_ADMIN_USERNAME, SUPER_ADMIN_PASSWORD);

    const revoke = await fetch(`${harness.baseUrl}/lb/admin/sessions/revoke`, {
      method: 'POST',
      headers: {
        ...authHeaders(login),
        'content-type': 'application/json'
      },
      body: '{}'
    });
    expect(revoke.status).toBe(200);

    const after = await fetch(`${harness.baseUrl}/lb/admin/auth/me`, {
      headers: { cookie: login.cookieHeader }
    });
    expect(after.status).toBe(401);
    const afterBody = (await after.json()) as { code: string };
    expect(afterBody.code).toBe('ADMIN_SESSION_INVALID');
  });
});
