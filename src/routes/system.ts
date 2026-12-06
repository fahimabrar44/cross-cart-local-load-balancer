import { Router, type RequestHandler } from 'express';
import type { Config } from '../config.js';
import type { BackendRegistry } from '../core/registry.js';
import type { HealthMonitor } from '../core/health-monitor.js';
import type { StateStore } from '../core/state-store.js';
import type { LoadBalancer } from '../core/balancer.js';

interface SystemRouterDeps {
  config: Config;
  registry: BackendRegistry;
  healthMonitor: HealthMonitor;
  stateStore: StateStore;
  balancer: LoadBalancer;
  statusAuth: RequestHandler;
  isShuttingDown: () => boolean;
}

export function createSystemRouter(deps: SystemRouterDeps): Router {
  const router = Router();
  const { config, registry, healthMonitor, stateStore, balancer, statusAuth, isShuttingDown } =
    deps;

  router.get('/healthz', (_req, res) => {
    const shuttingDown = isShuttingDown();
    res.setHeader('Cache-Control', 'no-store');
    res.status(shuttingDown ? 503 : 200).json({
      status: shuttingDown ? 'shutting_down' : 'ok',
      instanceId: config.instanceId,
      version: config.version,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  router.get('/readyz', (_req, res) => {
    const readyBackends = registry.readyCount;
    const ready = !isShuttingDown() && readyBackends > 0;
    res.setHeader('Cache-Control', 'no-store');
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      readyBackends,
      enabledBackends: registry.enabledCount,
      totalBackends: registry.totalCount,
      shuttingDown: isShuttingDown(),
      timestamp: new Date().toISOString()
    });
  });

  router.get('/lb/status', statusAuth, (_req, res) => {
    const backends = registry.snapshots();
    const enabled = backends.filter((backend) => backend.enabled);
    const healthy = enabled.filter((backend) => backend.health === 'healthy').length;
    const unhealthy = enabled.filter((backend) => backend.health === 'unhealthy').length;
    const unknown = enabled.filter((backend) => backend.health === 'unknown').length;
    const available = registry.readyCount;
    const overall =
      available === 0
        ? 'unavailable'
        : unhealthy > 0 || unknown > 0 || available < enabled.length
          ? 'degraded'
          : 'ok';

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: overall,
      timestamp: new Date().toISOString(),
      instanceId: config.instanceId,
      version: config.version,
      uptimeSeconds: Math.round(process.uptime()),
      strategy: balancer.strategy,
      maintenance: stateStore.maintenance.enabled,
      lastHealthSweep: healthMonitor.lastSweep,
      summary: {
        totalBackends: backends.length,
        enabledBackends: enabled.length,
        healthyBackends: healthy,
        unhealthyBackends: unhealthy,
        unknownBackends: unknown,
        servingBackends: available
      },
      backends: backends.map((backend) => ({
        id: backend.id,
        name: backend.name,
        region: backend.region,
        enabled: backend.enabled,
        health: backend.health,
        circuit: backend.circuit,
        responseTimeMs: backend.responseTimeMs,
        requestCount: backend.requestCount,
        failureCount: backend.failureCount,
        lastHealthCheckAt: backend.lastHealthCheckAt
      }))
    });
  });

  return router;
}
