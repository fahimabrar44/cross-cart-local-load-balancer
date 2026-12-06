import { afterEach, describe, expect, it } from 'vitest';
import {
  startTestGateway,
  sweep,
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
  healthMode: 'healthy' | 'degraded' | 'error' | 'invalid' = 'healthy'
): Promise<MockBackend> {
  const mock = await startMockBackend({ name, healthMode });
  backendsToClose.push(mock);
  return mock;
}

describe('Health monitoring and failover', () => {
  it('validates health status instead of treating any HTTP 200 as healthy', async () => {
    const backendOne = await backend('health-1', 'invalid');
    const harness = await startTestGateway({
      backends: [{ id: 'health-1', name: 'health-1', url: backendOne.url }]
    });
    harnesses.push(harness);

    await sweep(harness.gateway, 2);
    const snapshot = harness.gateway.registry.get('health-1')?.snapshot();
    expect(snapshot?.health).toBe('unhealthy');
    expect(snapshot?.lastHealthCheckError).toContain('valid JSON');

    const ready = await fetch(`${harness.baseUrl}/readyz`);
    expect(ready.status).toBe(503);
    const body = (await ready.json()) as { status: string };
    expect(body.status).toBe('not_ready');
  });

  it('excludes an unhealthy backend and restores it after recovery checks', async () => {
    const first = await backend('fail-1');
    const degraded = await backend('fail-2', 'degraded');
    const third = await backend('fail-3');

    const harness = await startTestGateway({
      backends: [first, degraded, third].map((mock) => ({
        id: mock.name,
        name: mock.name,
        url: mock.url
      }))
    });
    harnesses.push(harness);
    await sweep(harness.gateway, 2);

    expect(harness.gateway.registry.get('fail-2')?.snapshot().health).toBe(
      'unhealthy'
    );

    for (let index = 0; index < 12; index += 1) {
      const response = await fetch(`${harness.baseUrl}/api/v1/exclude/${index}`);
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(degraded.apiRequestCount).toBe(0);
    expect(first.apiRequestCount).toBe(6);
    expect(third.apiRequestCount).toBe(6);

    degraded.setHealthMode('healthy');
    await sweep(harness.gateway, 2);
    expect(harness.gateway.registry.get('fail-2')?.snapshot().health).toBe(
      'healthy'
    );

    first.resetStats();
    degraded.resetStats();
    third.resetStats();
    for (let index = 0; index < 9; index += 1) {
      const response = await fetch(`${harness.baseUrl}/api/v1/recovered/${index}`);
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(degraded.apiRequestCount).toBeGreaterThan(0);
  });

  it('returns a meaningful 503 and fails readiness when every backend is down', async () => {
    const first = await backend('down-1', 'error');
    const second = await backend('down-2', 'degraded');
    const harness = await startTestGateway({
      backends: [first, second].map((mock) => ({
        id: mock.name,
        name: mock.name,
        url: mock.url
      }))
    });
    harnesses.push(harness);
    await sweep(harness.gateway, 2);

    const response = await fetch(`${harness.baseUrl}/api/v1/parcels/`, {
      method: 'GET',
      headers: { accept: 'application/json' }
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    const body = (await response.json()) as {
      code: string;
      statusCode: number;
      requestId: string;
    };
    expect(body.code).toBe('ALL_BACKENDS_UNAVAILABLE');
    expect(body.statusCode).toBe(503);
    expect(body.requestId).toBeTruthy();

    const ready = await fetch(`${harness.baseUrl}/readyz`);
    expect(ready.status).toBe(503);

    const healthz = await fetch(`${harness.baseUrl}/healthz`);
    expect(healthz.status).toBe(200);
  });

  it('reports not ready until the first health sweep completes', async () => {
    const healthy = await backend('boot-1');
    const harness = await startTestGateway({
      backends: [{ id: 'boot-1', name: 'boot-1', url: healthy.url }],
      initialHealth: false
    });
    harnesses.push(harness);

    const before = await fetch(`${harness.baseUrl}/readyz`);
    expect(before.status).toBe(503);

    await sweep(harness.gateway, 1);
    const after = await fetch(`${harness.baseUrl}/readyz`);
    expect(after.status).toBe(200);
  });

  it('opens a circuit breaker after repeated proxy failures and recovers after cooldown', async () => {
    const unstable = await backend('circuit-1');
    unstable.state.failPath = '/api/v1/unstable';
    unstable.state.failStatus = 503;

    const harness = await startTestGateway({
      backends: [{ id: 'circuit-1', name: 'circuit-1', url: unstable.url }],
      env: {
        RETRY_MAX_ATTEMPTS: '0',
        CIRCUIT_FAILURE_THRESHOLD: '2',
        CIRCUIT_OPEN_DURATION_MS: '1000'
      }
    });
    harnesses.push(harness);

    expect((await fetch(`${harness.baseUrl}/api/v1/unstable`)).status).toBe(503);
    expect((await fetch(`${harness.baseUrl}/api/v1/unstable`)).status).toBe(503);
    expect(harness.gateway.registry.get('circuit-1')?.snapshot().circuit).toBe(
      'open'
    );

    const blocked = await fetch(`${harness.baseUrl}/api/v1/unstable`);
    expect(blocked.status).toBe(503);
    const blockedBody = (await blocked.json()) as { code: string };
    expect(blockedBody.code).toBe('ALL_BACKENDS_UNAVAILABLE');
    expect(unstable.apiRequestCount).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    unstable.state.failPath = null;
    const recovered = await fetch(`${harness.baseUrl}/api/v1/unstable`);
    expect(recovered.status).toBe(200);
    await recovered.text();
    expect(harness.gateway.registry.get('circuit-1')?.snapshot().circuit).toBe(
      'closed'
    );
  });
});
