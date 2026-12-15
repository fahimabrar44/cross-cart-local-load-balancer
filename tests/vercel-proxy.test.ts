import { afterEach, describe, expect, it } from 'vitest';
import {
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
  startTestGateway,
  type TestGatewayHarness
} from './helpers/gateway.js';
import { startMockBackend, type MockBackend } from './helpers/mock-backend.js';

const harnesses: TestGatewayHarness[] = [];
const backends: MockBackend[] = [];
const originalGatewayOrigin = process.env.GATEWAY_ORIGIN;

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.close()));
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
  if (originalGatewayOrigin === undefined) delete process.env.GATEWAY_ORIGIN;
  else process.env.GATEWAY_ORIGIN = originalGatewayOrigin;
});

async function setup(): Promise<TestGatewayHarness> {
  const mock = await startMockBackend({ name: 'vercel-backend' });
  backends.push(mock);
  const harness = await startTestGateway({
    backends: [{ id: 'vercel-backend', name: 'vercel-backend', url: mock.url }]
  });
  harnesses.push(harness);
  process.env.GATEWAY_ORIGIN = harness.baseUrl;
  return harness;
}

describe('Vercel same-origin admin proxy', () => {
  it('relays login/me requests, preserves cookies, and strips browser CORS headers', async () => {
    const harness = await setup();
    const { default: proxy } = await import('../admin/api/gateway.js');

    const loginResponse = await proxy.fetch(
      new Request('https://admin.example/api/gateway', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-admin-api-path': '/lb/admin/auth/login',
          origin: 'https://admin.example',
          'x-vercel-id': 'test'
        },
        body: JSON.stringify({
          identifier: ADMIN_USERNAME,
          password: ADMIN_PASSWORD
        })
      })
    );

    expect(loginResponse.status).toBe(200);
    const loginBody = (await loginResponse.clone().json()) as {
      user: { role: string };
      csrfToken: string;
    };
    expect(loginBody.user.role).toBe('admin');
    const setCookies = loginResponse.headers.getSetCookie();
    expect(setCookies.some((cookie) => cookie.startsWith('lccg_admin='))).toBe(true);
    expect(setCookies.some((cookie) => cookie.startsWith('lccg_csrf='))).toBe(true);
    const cookieHeader = setCookies
      .map((cookie) => cookie.split(';')[0])
      .join('; ');

    const meResponse = await proxy.fetch(
      new Request('https://admin.example/api/gateway', {
        headers: {
          cookie: cookieHeader,
          'x-admin-api-path': '/lb/admin/auth/me'
        }
      })
    );
    expect(meResponse.status).toBe(200);
    const meBody = (await meResponse.json()) as { user: { username: string } };
    expect(meBody.user.username).toBe(ADMIN_USERNAME);
    expect(harness.gateway.registry.totalCount).toBe(1);

    const eventsResponse = await proxy.fetch(
      new Request('https://admin.example/api/gateway', {
        headers: {
          cookie: cookieHeader,
          'x-admin-api-path': '/lb/admin/events'
        }
      })
    );
    expect(eventsResponse.status).toBe(200);
    expect(eventsResponse.headers.get('content-type')).toContain(
      'text/event-stream'
    );
    const reader = eventsResponse.body?.getReader();
    expect(reader).toBeTruthy();
    const firstChunk = await reader!.read();
    expect(firstChunk.done).toBe(false);
    expect(new TextDecoder().decode(firstChunk.value)).toContain(
      'event: snapshot'
    );
    await reader!.cancel();
  });

  it('rejects paths outside /lb/admin and missing gateway configuration', async () => {
    const { default: proxy } = await import('../admin/api/gateway.js');
    process.env.GATEWAY_ORIGIN = 'https://lccg-lb.onrender.com';

    const invalid = await proxy.fetch(
      new Request('https://admin.example/api/gateway', {
        headers: { 'x-admin-api-path': '/api/v1/parcels/' }
      })
    );
    expect(invalid.status).toBe(400);

    delete process.env.GATEWAY_ORIGIN;
    const unconfigured = await proxy.fetch(
      new Request('https://admin.example/api/gateway', {
        headers: { 'x-admin-api-path': '/lb/admin/auth/me' }
      })
    );
    expect(unconfigured.status).toBe(503);
  });

  it('migrates retired lccg GATEWAY_ORIGIN values to the live gateway', async () => {
    const { gatewayOrigin } = await import('../admin/api/gateway.js');

    process.env.GATEWAY_ORIGIN = 'https://lccg-main.onrender.com';
    expect(gatewayOrigin()).toBe('https://cross-cart-local-load-balancer.onrender.com');

    process.env.GATEWAY_ORIGIN = 'https://lccg-3.onrender.com/';
    expect(gatewayOrigin()).toBe('https://cross-cart-local-load-balancer.onrender.com');

    process.env.GATEWAY_ORIGIN = 'https://ccl-control-server.example/path';
    expect(gatewayOrigin()).toBe('https://ccl-control-server.example');

    process.env.GATEWAY_ORIGIN = 'http://lccg-main.onrender.com';
    expect(gatewayOrigin()).toBeNull();
  });
});
