import { afterEach, describe, expect, it } from 'vitest';
import {
  startTestGateway,
  type TestGatewayHarness
} from './helpers/gateway.js';
import { startMockBackend, type MockBackend } from './helpers/mock-backend.js';

const runningHarnesses: TestGatewayHarness[] = [];
const runningBackends: MockBackend[] = [];

afterEach(async () => {
  await Promise.all(runningHarnesses.splice(0).map((harness) => harness.close()));
  await Promise.all(runningBackends.splice(0).map((backend) => backend.close()));
});

async function createCluster(count = 3): Promise<MockBackend[]> {
  const backends: MockBackend[] = [];
  for (let index = 0; index < count; index += 1) {
    const backend = await startMockBackend({
      name: `backend-${index + 1}`,
      region: index === 2 ? 'Singapore' : 'Oregon'
    });
    backends.push(backend);
    runningBackends.push(backend);
  }
  return backends;
}

describe('Round Robin load balancing', () => {
  it('distributes sequential requests evenly across healthy backends', async () => {
    const backends = await createCluster(3);
    const harness = await startTestGateway({
      backends: backends.map((backend) => ({
        id: backend.name,
        name: backend.name,
        region: backend.region,
        url: backend.url
      }))
    });
    runningHarnesses.push(harness);

    const servedBy: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const response = await fetch(`${harness.baseUrl}/api/v1/echo?item=${index}`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { backend: string };
      servedBy.push(body.backend);
    }

    expect(servedBy).toEqual([
      'backend-1',
      'backend-2',
      'backend-3',
      'backend-1',
      'backend-2',
      'backend-3',
      'backend-1',
      'backend-2',
      'backend-3'
    ]);
    expect(backends.map((backend) => backend.apiRequestCount)).toEqual([3, 3, 3]);
  });

  it('keeps distribution correct under concurrent requests', async () => {
    const backends = await createCluster(3);
    const harness = await startTestGateway({
      backends: backends.map((backend) => ({
        id: backend.name,
        name: backend.name,
        region: backend.region,
        url: backend.url
      }))
    });
    runningHarnesses.push(harness);

    const responses = await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        fetch(`${harness.baseUrl}/api/v1/concurrent/${index}`)
      )
    );
    expect(responses.every((response) => response.status === 200)).toBe(true);
    await Promise.all(responses.map((response) => response.text()));

    expect(backends.map((backend) => backend.apiRequestCount)).toEqual([20, 20, 20]);
  });

  it('supports smooth weighted round robin with configured weights', async () => {
    const backends = await createCluster(3);
    const harness = await startTestGateway({
      backends: backends.map((backend, index) => ({
        id: backend.name,
        name: backend.name,
        region: backend.region,
        url: backend.url,
        weight: index + 1
      })),
      env: { LB_STRATEGY: 'WEIGHTED_ROUND_ROBIN' }
    });
    runningHarnesses.push(harness);

    for (let index = 0; index < 12; index += 1) {
      const response = await fetch(`${harness.baseUrl}/api/v1/weighted/${index}`);
      expect(response.status).toBe(200);
      await response.text();
    }

    expect(backends.map((backend) => backend.apiRequestCount)).toEqual([2, 4, 6]);
  });

  it('supports least connections selection', async () => {
    const backends = await createCluster(2);
    const harness = await startTestGateway({
      backends: backends.map((backend) => ({
        id: backend.name,
        name: backend.name,
        region: backend.region,
        url: backend.url
      })),
      env: { LB_STRATEGY: 'LEAST_CONNECTIONS' }
    });
    runningHarnesses.push(harness);

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        fetch(`${harness.baseUrl}/api/v1/least/${index}`)
      )
    );
    expect(responses.every((response) => response.status === 200)).toBe(true);
    await Promise.all(responses.map((response) => response.text()));
    expect(backends.map((backend) => backend.apiRequestCount)).toEqual([5, 5]);
  });
});
