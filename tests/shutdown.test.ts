import { describe, expect, it } from 'vitest';
import { startTestGateway } from './helpers/gateway.js';
import { startMockBackend } from './helpers/mock-backend.js';

describe('Graceful shutdown', () => {
  it('drains an in-flight request, then stops accepting new connections', async () => {
    const upstream = await startMockBackend({
      name: 'slow-shutdown',
      delayMs: 350
    });
    const harness = await startTestGateway({
      backends: [
        { id: 'slow-shutdown', name: 'slow-shutdown', url: upstream.url }
      ],
      env: { SHUTDOWN_TIMEOUT_MS: '5000' }
    });

    try {
      const pending = fetch(`${harness.baseUrl}/api/v1/slow-request`);
      const started = Date.now();
      while (upstream.apiRequestCount === 0) {
        if (Date.now() - started > 2_000) throw new Error('Request never reached mock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      harness.gateway.beginShutdown();
      const closePromise = new Promise<void>((resolve) => {
        harness.server.close(() => resolve());
        harness.server.closeIdleConnections();
      });

      const response = await pending;
      expect(response.status).toBe(200);
      const body = (await response.json()) as { backend: string };
      expect(body.backend).toBe('slow-shutdown');

      await closePromise;
      await harness.gateway.shutdown();

      await expect(fetch(`${harness.baseUrl}/healthz`)).rejects.toThrow();

      const health = await harness.gateway.healthMonitor.checkAll('manual');
      expect(health.length).toBe(1);
    } finally {
      if (upstream) await upstream.close();
    }
  });
});
