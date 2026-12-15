import { afterEach, describe, expect, it } from 'vitest';
import {
  startTestGateway,
  type TestGatewayHarness
} from './helpers/gateway.js';
import { startMockBackend, type MockBackend } from './helpers/mock-backend.js';

const harnesses: TestGatewayHarness[] = [];
const backendsToClose: MockBackend[] = [];

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.close()));
  await Promise.all(backendsToClose.splice(0).map((backend) => backend.close()));
});

async function backend(
  name: string,
  options: Partial<Parameters<typeof startMockBackend>[0]> = {}
): Promise<MockBackend> {
  const mock = await startMockBackend({ name, ...options });
  backendsToClose.push(mock);
  return mock;
}

async function clusterHarness(
  mocks: MockBackend[],
  env: Record<string, string> = {}
): Promise<TestGatewayHarness> {
  const harness = await startTestGateway({
    backends: mocks.map((mock) => ({
      id: mock.name,
      name: mock.name,
      region: mock.region,
      url: mock.url
    })),
    env
  });
  harnesses.push(harness);
  return harness;
}

describe('Safe retries and transaction safety', () => {
  it('retries an idempotent GET on another backend after an upstream 503', async () => {
    const first = await backend('retry-a');
    first.state.failPath = '/api/v1/retry';
    first.state.failStatus = 503;
    const second = await backend('retry-b');
    const harness = await clusterHarness([first, second]);

    const response = await fetch(`${harness.baseUrl}/api/v1/retry`, {
      headers: { 'x-request-id': 'retry-request-001' }
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBe('retry-request-001');
    const body = (await response.json()) as { backend: string };
    expect(body.backend).toBe('retry-b');
    expect(first.apiRequestCount).toBe(1);
    expect(second.apiRequestCount).toBe(1);

    const errors = harness.gateway.logStore.getErrors(20);
    expect(errors.some((entry) => entry.code === 'upstream_http_503')).toBe(true);
  });

  it('retries a GET after a connection failure before response headers', async () => {
    const broken = await backend('network-a', {
      apiHandler: ({ req }) => {
        req.socket.destroy();
      }
    });
    const healthy = await backend('network-b');
    const harness = await clusterHarness([broken, healthy]);

    const response = await fetch(`${harness.baseUrl}/api/v1/network-retry`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { backend: string };
    expect(body.backend).toBe('network-b');
    expect(broken.apiRequestCount).toBe(1);
    expect(healthy.apiRequestCount).toBe(1);
  });

  it('never retries shipment creation, even with an idempotency key', async () => {
    const first = await backend('shipment-a');
    first.state.failPath = '/api/v1/parcels/';
    first.state.failStatus = 503;
    const second = await backend('shipment-b', { defaultStatus: 201 });
    const harness = await clusterHarness([first, second]);

    const response = await fetch(`${harness.baseUrl}/api/v1/parcels/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'shipment-create-0001'
      },
      body: JSON.stringify({ receiver: 'Test', weight: 2 })
    });
    expect(response.status).toBe(503);
    await response.text();
    expect(first.apiRequestCount).toBe(1);
    expect(second.apiRequestCount).toBe(0);

    const captured = first.requests[0];
    expect(captured?.method).toBe('POST');
    expect(captured?.headers['idempotency-key']).toBe('shipment-create-0001');
    expect(captured?.body.toString('utf8')).toContain('"receiver":"Test"');
  });

  it('returns a gateway timeout failure without retrying unsafe requests', async () => {
    const slow = await backend('slow-api', {
      apiHandler: async ({ res }) => {
        await new Promise((resolve) => setTimeout(resolve, 900));
        if (!res.destroyed) {
          res.statusCode = 200;
          res.end('late response');
        }
      }
    });
    const harness = await clusterHarness([slow], {
      PROXY_TIMEOUT_MS: '500',
      RETRY_MAX_ATTEMPTS: '0'
    });

    const started = Date.now();
    const response = await fetch(`${harness.baseUrl}/api/v1/slow`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"hello":"world"}'
    });
    expect(response.status).toBe(503);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(Date.now() - started).toBeLessThan(880);
    expect(slow.apiRequestCount).toBe(1);
  });
});

describe('Request and response preservation', () => {
  it('preserves method, path, query, body, auth headers and safe response metadata', async () => {
    const upstream = await backend('preserve-1', { defaultStatus: 201 });
    const harness = await clusterHarness([upstream], {
      BACKEND_SHARED_SECRET: 'backend-shared-secret-value'
    });

    const response = await fetch(
      `${harness.baseUrl}/api/v1/echo?alpha=1&beta=two%20words`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer client-token-123',
          'x-api-key': 'api-key-abc',
          'x-client': 'web-app',
          'idempotency-key': 'order-0001',
          'x-request-id': 'preserve-request-123',
          origin: 'http://allowed.example',
          cookie:
            'app_session=client-session; lccg_admin=forbidden; lccg_csrf=forbidden'
        },
        body: JSON.stringify({ hello: 'world', amount: 42 })
      }
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('x-request-id')).toBe('preserve-request-123');
    expect(response.headers.get('x-backend-request-id')).toBe('backend-preserve-1-1');
    expect(response.headers.get('x-custom-response')).toBe('preserved');
    expect(response.headers.get('x-response-time')).toMatch(/ms$/);
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'http://allowed.example'
    );
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const setCookies = (
      response.headers as Headers & { getSetCookie?: () => string[] }
    ).getSetCookie?.() ?? [];
    expect(setCookies.some((cookie) => cookie.startsWith('app_session='))).toBe(true);
    expect(setCookies.some((cookie) => cookie.startsWith('lccg_admin='))).toBe(false);
    expect(setCookies.some((cookie) => cookie.startsWith('lccg_csrf='))).toBe(false);

    const body = (await response.json()) as {
      method: string;
      url: string;
      body: string;
      headers: Record<string, string>;
    };
    expect(body.method).toBe('POST');
    expect(body.url).toBe('/api/v1/echo?alpha=1&beta=two%20words');
    expect(body.body).toBe('{"hello":"world","amount":42}');
    expect(body.headers.authorization).toBe('Bearer client-token-123');
    expect(body.headers['x-api-key']).toBe('api-key-abc');
    expect(body.headers['x-client']).toBe('web-app');
    expect(body.headers['idempotency-key']).toBe('order-0001');
    expect(body.headers['x-request-id']).toBe('preserve-request-123');
    expect(body.headers['x-forwarded-for']).toBeTruthy();
    expect(body.headers['x-forwarded-proto']).toBe('http');
    expect(body.headers['x-gateway-id']).toBe('lccg-lb-test');
    expect(body.headers['x-gateway-secret']).toBe('backend-shared-secret-value');
    expect(body.headers.cookie).toContain('app_session=client-session');
    expect(body.headers.cookie).not.toContain('lccg_admin');
    expect(body.headers.cookie).not.toContain('lccg_csrf');
  });

  it('normalizes parameterized routes in telemetry so identifiers are not retained', async () => {
    const upstream = await backend('telemetry-1');
    const harness = await clusterHarness([upstream]);

    const response = await fetch(
      `${harness.baseUrl}/api/v1/parcels/tracking/CC123456789BD?phone=01700000000`
    );
    expect(response.status).toBe(200);
    await response.text();

    const entries = harness.gateway.logStore.getRequests({ limit: 1 });
    expect(entries[0]?.path).toBe('/api/v1/parcels/tracking/:id');
    expect(JSON.stringify(entries)).not.toContain('CC123456789BD');
    expect(JSON.stringify(entries)).not.toContain('01700000000');
  });

  it('streams multipart uploads without buffering them at the gateway', async () => {
    const upstream = await backend('upload-1');
    const harness = await clusterHarness([upstream]);

    const form = new FormData();
    form.append('note', 'multipart-note');
    form.append(
      'file',
      new Blob(['hello multipart file content'], { type: 'text/plain' }),
      'hello.txt'
    );
    const response = await fetch(`${harness.baseUrl}/api/v1/uploads`, {
      method: 'POST',
      body: form
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      headers: Record<string, string>;
      body: string;
      bodyLength: number;
    };
    expect(body.headers['content-type']).toContain('multipart/form-data; boundary=');
    expect(body.body).toContain('hello multipart file content');
    expect(body.body).toContain('multipart-note');
    expect(body.bodyLength).toBeGreaterThan(40);
  });

  it('streams upstream responses to the client', async () => {
    const upstream = await backend('stream-1', {
      apiHandler: async ({ res }) => {
        res.writeHead(200, {
          'content-type': 'text/plain',
          'x-stream-test': 'enabled'
        });
        res.write('alpha-');
        await new Promise((resolve) => setTimeout(resolve, 30));
        res.write('beta-');
        res.end('gamma');
      }
    });
    const harness = await clusterHarness([upstream]);

    const response = await fetch(`${harness.baseUrl}/api/v1/stream`);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-stream-test')).toBe('enabled');
    expect(await response.text()).toBe('alpha-beta-gamma');
  });

  it('rejects declared bodies above the configured request limit', async () => {
    const upstream = await backend('limit-1');
    const harness = await clusterHarness([upstream], {
      MAX_REQUEST_BODY_BYTES: '1024'
    });

    const response = await fetch(`${harness.baseUrl}/api/v1/large-upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: 'x'.repeat(2_048)
    });
    expect(response.status).toBe(413);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('REQUEST_TOO_LARGE');
    expect(upstream.apiRequestCount).toBe(0);
  });
});

describe('CORS and rate limiting', () => {
  it('lets any origin read public responses with a wildcard, while credentials stay first-party only', async () => {
    const upstream = await backend('cors-public');
    const harness = await clusterHarness([upstream], { CORS_ALLOW_ALL: 'true' });

    const anyOrigin = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      headers: { origin: 'https://any-site.example' }
    });
    expect(anyOrigin.status).toBe(200);
    expect(anyOrigin.headers.get('access-control-allow-origin')).toBe('*');
    expect(anyOrigin.headers.get('access-control-allow-credentials')).toBeNull();

    const anyPreflight = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://any-site.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type'
      }
    });
    expect(anyPreflight.status).toBe(204);
    expect(anyPreflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(anyPreflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(anyPreflight.headers.get('access-control-allow-headers')).toContain('authorization');
    expect(anyPreflight.headers.get('access-control-allow-credentials')).toBeNull();

    const firstParty = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://admin.crosscart.com.bd',
        'access-control-request-method': 'GET'
      }
    });
    expect(firstParty.headers.get('access-control-allow-origin')).toBe(
      'https://admin.crosscart.com.bd'
    );
    expect(firstParty.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('treats CORS_ORIGINS=* as the same wildcard switch', async () => {
    const upstream = await backend('cors-star');
    const harness = await clusterHarness([upstream], { CORS_ORIGINS: '*' });

    const response = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      headers: { origin: 'https://any-site.example' }
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('enforces the configured CORS allowlist and handles preflight locally', async () => {
    const upstream = await backend('cors-1');
    const harness = await clusterHarness([upstream]);

    const preflight = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://allowed.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,x-api-key'
      }
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      'http://allowed.example'
    );
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(upstream.apiRequestCount).toBe(0);

    const builtInProductionOrigin = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://admin.crosscart.com.bd',
        'access-control-request-method': 'GET'
      }
    });
    expect(builtInProductionOrigin.status).toBe(204);
    expect(
      builtInProductionOrigin.headers.get('access-control-allow-origin')
    ).toBe('https://admin.crosscart.com.bd');

    for (const vercelOrigin of [
      'https://ccl-customar.vercel.app',
      'https://ccl-tracking.vercel.app',
      'https://ccl-marketing.vercel.app',
      'https://ccl-admin-panel.vercel.app',
      'https://finance-panel-lake.vercel.app',
      'https://pickup-shop-panel.vercel.app',
      'https://locker-panel-nine.vercel.app',
      'https://support-panel-five.vercel.app',
      'https://operations-panel-three.vercel.app'
    ]) {
      const vercelPreflight = await fetch(`${harness.baseUrl}/api/v1/echo`, {
        method: 'OPTIONS',
        headers: {
          origin: vercelOrigin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type'
        }
      });
      expect(vercelPreflight.status).toBe(204);
      expect(
        vercelPreflight.headers.get('access-control-allow-origin')
      ).toBe(vercelOrigin);
      expect(vercelPreflight.headers.get('access-control-allow-credentials')).toBe(
        'true'
      );
    }

    const denied = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      headers: { origin: 'http://evil.example' }
    });
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as { code: string };
    expect(deniedBody.code).toBe('CORS_ORIGIN_DENIED');
    expect(upstream.apiRequestCount).toBe(0);

    const ownOrigin = await fetch(`${harness.baseUrl}/api/v1/echo`, {
      headers: { origin: harness.baseUrl }
    });
    expect(ownOrigin.status).toBe(200);
    expect(ownOrigin.headers.get('access-control-allow-origin')).toBe(harness.baseUrl);
    await ownOrigin.text();
  });

  it('rate limits proxied API traffic with Retry-After metadata', async () => {
    const upstream = await backend('rate-1');
    const harness = await clusterHarness([upstream], {
      RATE_LIMIT_ENABLED: 'true',
      RATE_LIMIT_MAX: '3',
      RATE_LIMIT_WINDOW_MS: '60000'
    });

    const statuses: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      const response = await fetch(`${harness.baseUrl}/api/v1/rate/${index}`);
      statuses.push(response.status);
      await response.text();
    }
    expect(statuses).toEqual([200, 200, 200, 429]);

    const limited = await fetch(`${harness.baseUrl}/api/v1/rate/again`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    const body = (await limited.json()) as { code: string };
    expect(body.code).toBe('RATE_LIMITED');
  });
});
