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

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.close()));
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

describe('optional MongoDB persistence', () => {
  it('keeps the control plane available when Mongo cannot be reached', async () => {
    const backend = await startMockBackend({ name: 'mongo-fallback' });
    backends.push(backend);
    const harness = await startTestGateway({
      backends: [
        { id: 'mongo-fallback', name: 'mongo-fallback', url: backend.url }
      ],
      env: {
        MONGODB_URI: 'mongodb://127.0.0.1:1/lccg_lb_test',
        MONGODB_TIMEOUT_MS: '500',
        MONGODB_REQUIRED: 'false'
      }
    });
    harnesses.push(harness);

    expect(harness.gateway.mongo?.status.configured).toBe(true);
    expect(harness.gateway.mongo?.status.connected).toBe(false);

    const login = await harness.login(ADMIN_USERNAME, ADMIN_PASSWORD);
    expect(login.status).toBe(200);

    const config = await fetch(`${harness.baseUrl}/lb/admin/config`, {
      headers: { cookie: login.cookieHeader }
    });
    expect(config.status).toBe(200);
    const body = (await config.json()) as {
      persistence: {
        enabled: boolean;
        mongo: {
          configured: boolean;
          connected: boolean;
          required: boolean;
          error: string | null;
        };
      };
    };
    expect(body.persistence.enabled).toBe(true);
    expect(body.persistence.mongo.configured).toBe(true);
    expect(body.persistence.mongo.connected).toBe(false);
    expect(body.persistence.mongo.required).toBe(false);
    expect(body.persistence.mongo.error).toBeTruthy();
  });
});
