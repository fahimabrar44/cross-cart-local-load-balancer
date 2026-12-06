import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import { z } from 'zod';
import type { Config } from '../config.js';
import { createAdminConfigView } from '../config.js';
import type { AdminAuth } from '../auth/admin-auth.js';
import { BackendAuthError } from '../auth/backend-auth.js';
import { createAdminAuthMiddleware, requireRole } from '../auth/middleware.js';
import type { BackendRegistry } from '../core/registry.js';
import type { LoadBalancer } from '../core/balancer.js';
import type { HealthMonitor } from '../core/health-monitor.js';
import type { Metrics } from '../core/metrics.js';
import type { RequestLogStore } from '../core/log-store.js';
import type { StateStore } from '../core/state-store.js';
import type { AuditStore } from '../core/audit-store.js';
import type { AdminEventBus } from '../core/event-bus.js';
import type { MongoStore } from '../core/mongo-store.js';
import type { Logger } from '../logger.js';
import type { LoadBalancingStrategy } from '../types.js';
import type { RateLimiters } from '../middleware/rate-limit.js';
import { sanitizeLogText, sendGatewayError } from '../utils/http.js';

const STRATEGIES = [
  'ROUND_ROBIN',
  'WEIGHTED_ROUND_ROBIN',
  'LEAST_CONNECTIONS'
] as const;

const backendLoginSchema = z.object({
  identifier: z.string().trim().min(3).max(120),
  password: z.string().min(6).max(128),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
  recoveryCode: z.string().trim().min(6).max(32).optional()
});

const emergencyLoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256)
});

const backendPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    weight: z.number().int().min(1).max(100).optional()
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field must be provided'
  });

const routingSchema = z.object({
  strategy: z.enum(STRATEGIES)
});

const maintenanceSchema = z.object({
  enabled: z.boolean(),
  message: z.string().trim().max(300).optional()
});

const windowSchema = z.object({
  windowSec: z.coerce.number().int().min(60).max(3_600).default(900),
  bucketSec: z.coerce.number().int().min(10).max(300).default(30)
});

const logsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  outcome: z
    .enum(['success', 'client_error', 'server_error', 'aborted'])
    .optional(),
  backendId: z.string().trim().max(64).optional(),
  method: z.string().trim().max(20).optional(),
  statusClass: z.enum(['2xx', '3xx', '4xx', '5xx', 'aborted']).optional()
});

interface AdminRouterDeps {
  config: Config;
  auth: AdminAuth;
  authMiddleware: RequestHandler;
  registry: BackendRegistry;
  balancer: LoadBalancer;
  healthMonitor: HealthMonitor;
  metrics: Metrics;
  logStore: RequestLogStore;
  stateStore: StateStore;
  auditStore: AuditStore;
  eventBus: AdminEventBus;
  getMongo: () => MongoStore | null;
  logger: Logger;
  rateLimiters: RateLimiters;
}

function validationError(
  req: Request,
  res: Response,
  error: z.ZodError
): void {
  sendGatewayError(
    res,
    400,
    'VALIDATION_ERROR',
    error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .slice(0, 5)
      .join('; '),
    req.id
  );
}

function sanitizeLoginActor(value: string): string {
  return sanitizeLogText(value, 120);
}

function audit(
  store: AuditStore,
  req: Request,
  action: string,
  target: string | null,
  outcome: 'success' | 'denied' | 'failure' = 'success',
  details: Record<string, string | number | boolean | null> = {}
): void {
  store.record({
    actor: req.admin?.username ?? 'unknown',
    role: req.admin?.role ?? 'unknown',
    action,
    target,
    outcome,
    requestId: req.id,
    details
  });
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = express.Router();
  const {
    config,
    auth,
    authMiddleware,
    registry,
    balancer,
    healthMonitor,
    metrics,
    logStore,
    stateStore,
    auditStore,
    eventBus,
    getMongo,
    logger,
    rateLimiters
  } = deps;

  router.use(rateLimiters.admin);
  router.use(express.json({ limit: '256kb' }));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  const sendBackendAuthFailure = (
    req: Request,
    res: Response,
    identifier: string,
    error: unknown
  ): void => {
    const authError =
      error instanceof BackendAuthError
        ? error
        : new BackendAuthError(
            'Administrator authentication is temporarily unavailable.',
            502,
            'BACKEND_AUTH_UNAVAILABLE'
          );
    auditStore.record({
      actor: sanitizeLoginActor(identifier),
      role: 'unknown',
      action: 'admin_login',
      target: authError.backendId,
      outcome: 'denied',
      requestId: req.id,
      details: {
        failureCode: authError.code,
        backendId: authError.backendId,
        authSource: 'backend'
      }
    });
    logger.warn(
      {
        requestId: req.id,
        identifier: sanitizeLoginActor(identifier),
        backendId: authError.backendId,
        failureCode: authError.code
      },
      'admin_login_failed'
    );
    sendGatewayError(
      res,
      authError.statusCode,
      authError.code,
      authError.message,
      req.id,
      authError.retryAfter ? { 'Retry-After': authError.retryAfter } : {}
    );
  };

  const issueBackendSession = async (
    req: Request,
    res: Response,
    mode: 'cookie' | 'bearer'
  ): Promise<void> => {
    const parsed = backendLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }

    try {
      const session = await auth.authenticateBackend({
        identifier: parsed.data.identifier,
        password: parsed.data.password,
        totpCode: parsed.data.totpCode,
        recoveryCode: parsed.data.recoveryCode,
        requestId: req.id
      });
      const issued = await auth.issueToken({
        username: session.username,
        name: session.name,
        role: session.role,
        authSource: 'backend',
        backendId: session.backend.backendId,
        backendName: session.backend.backendName,
        region: session.backend.region,
        backendRole: session.backend.backendRole
      });
      if (mode === 'cookie') auth.setAuthCookies(res, issued);

      auditStore.record({
        actor: session.username,
        role: session.role,
        action: mode === 'cookie' ? 'admin_login' : 'admin_token_issued',
        target: session.backend.backendId,
        outcome: 'success',
        requestId: req.id,
        details: {
          authSource: 'backend',
          backendRole: session.backend.backendRole,
          region: session.backend.region
        }
      });

      res.status(200).json({
        user: {
          username: session.username,
          name: session.name,
          role: session.role,
          authSource: 'backend',
          backendId: session.backend.backendId,
          backendName: session.backend.backendName,
          region: session.backend.region,
          backendRole: session.backend.backendRole,
          expiresAt: issued.expiresAt
        },
        capabilities: {
          canManageBackends: true,
          canManageRouting: true,
          canViewLogs: true,
          canViewAudit: session.role === 'superadmin',
          canManageMaintenance: session.role === 'superadmin',
          canRevokeSessions: session.role === 'superadmin'
        },
        csrfToken: issued.csrfToken,
        instanceId: config.instanceId,
        ...(mode === 'bearer' ? { accessToken: issued.token } : {})
      });
    } catch (error) {
      sendBackendAuthFailure(req, res, parsed.data.identifier, error);
    }
  };

  const issueEmergencySession = async (
    req: Request,
    res: Response
  ): Promise<void> => {
    if (!config.emergencyAdminLoginEnabled) {
      sendGatewayError(
        res,
        404,
        'EMERGENCY_LOGIN_DISABLED',
        'Emergency gateway login is disabled.',
        req.id
      );
      return;
    }
    const parsed = emergencyLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }
    const account = await auth.authenticateEmergency(
      parsed.data.username,
      parsed.data.password
    );
    if (!account) {
      auditStore.record({
        actor: sanitizeLoginActor(parsed.data.username),
        role: 'unknown',
        action: 'admin_emergency_login',
        target: null,
        outcome: 'denied',
        requestId: req.id,
        details: { authSource: 'emergency' }
      });
      logger.warn(
        {
          requestId: req.id,
          identifier: sanitizeLoginActor(parsed.data.username)
        },
        'emergency_admin_login_failed'
      );
      sendGatewayError(
        res,
        401,
        'INVALID_CREDENTIALS',
        'Invalid emergency administrator credentials.',
        req.id
      );
      return;
    }

    const issued = await auth.issueToken({
      username: account.username,
      name: account.name,
      role: account.role,
      authSource: 'emergency'
    });
    auth.setAuthCookies(res, issued);
    auditStore.record({
      actor: account.username,
      role: account.role,
      action: 'admin_emergency_login',
      target: null,
      outcome: 'success',
      requestId: req.id,
      details: { authSource: 'emergency' }
    });

    res.status(200).json({
      user: {
        username: account.username,
        name: account.name,
        role: account.role,
        authSource: 'emergency',
        backendId: null,
        backendName: null,
        region: null,
        backendRole: null,
        expiresAt: issued.expiresAt
      },
      capabilities: {
        canManageBackends: true,
        canManageRouting: true,
        canViewLogs: true,
        canViewAudit: account.role === 'superadmin',
        canManageMaintenance: account.role === 'superadmin',
        canRevokeSessions: account.role === 'superadmin'
      },
      csrfToken: issued.csrfToken,
      instanceId: config.instanceId
    });
  };

  router.get('/auth/config', (_req, res) => {
    res.status(200).json({
      backendLogin: true,
      emergencyLoginEnabled: config.emergencyAdminLoginEnabled,
      totalBackends: registry.totalCount,
      healthyBackends: registry.healthyCount,
      instanceId: config.instanceId,
      version: config.version
    });
  });

  router.post(
    '/auth/login',
    rateLimiters.login,
    (req, res) => issueBackendSession(req, res, 'cookie')
  );

  router.post(
    '/auth/token',
    rateLimiters.login,
    (req, res) => issueBackendSession(req, res, 'bearer')
  );

  router.post(
    '/auth/emergency',
    rateLimiters.login,
    (req, res) => issueEmergencySession(req, res)
  );

  router.post('/auth/logout', (req, res) => {
    auth.clearAuthCookies(res);
    res.status(204).end();
  });

  router.use(authMiddleware);

  // Authenticated Server-Sent Events feed. It carries compact change
  // notifications; the dashboard refetches the authoritative resource. This
  // keeps the stream small and avoids duplicating sensitive request data.
  router.get('/events', (req, res) => {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const send = (type: string, data: unknown): void => {
      res.write(`event: ${type}\n`);
      res.write(
        `data: ${JSON.stringify({ type, at: new Date().toISOString(), data })}\n\n`
      );
    };

    res.write('retry: 5000\n\n');
    send('snapshot', {
      instanceId: config.instanceId,
      strategy: balancer.strategy,
      maintenance: stateStore.maintenance,
      backendCount: registry.totalCount,
      healthyBackends: registry.healthyCount
    });

    const unsubscribe = eventBus.subscribe((event) => {
      send(event.type, event.data);
    });
    const heartbeat = setInterval(() => {
      res.write(': keep-alive\n\n');
    }, 15_000);
    heartbeat.unref();

    const cleanup = (): void => {
      unsubscribe();
      clearInterval(heartbeat);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  router.get('/auth/me', (req, res) => {
    if (!req.admin) {
      sendGatewayError(
        res,
        401,
        'ADMIN_AUTH_REQUIRED',
        'Administrator authentication is required.',
        req.id
      );
      return;
    }
    res.status(200).json({
      user: {
        username: req.admin.username,
        name: req.admin.name,
        role: req.admin.role,
        authSource: req.admin.authSource,
        backendId: req.admin.backendId,
        backendName: req.admin.backendName,
        region: req.admin.region,
        backendRole: req.admin.backendRole,
        expiresAt: req.admin.expiresAt
      },
      capabilities: {
        canManageBackends: true,
        canManageRouting: true,
        canViewLogs: true,
        canViewAudit: req.admin.role === 'superadmin',
        canManageMaintenance: req.admin.role === 'superadmin',
        canRevokeSessions: req.admin.role === 'superadmin'
      },
      csrfToken: req.admin.csrfToken,
      authMode: req.admin.authMode,
      instance: {
        id: config.instanceId,
        version: config.version,
        strategy: balancer.strategy,
        maintenance: stateStore.maintenance
      }
    });
  });

  router.get('/overview', (req, res) => {
    const parsed = windowSchema.safeParse(req.query);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }
    const { windowSec, bucketSec } = parsed.data;
    if (windowSec / bucketSec > 180) {
      sendGatewayError(
        res,
        400,
        'VALIDATION_ERROR',
        'The requested window produces too many chart points. Increase bucketSec.',
        req.id
      );
      return;
    }
    if (windowSec * 1_000 > config.metricsRetentionMs) {
      sendGatewayError(
        res,
        400,
        'VALIDATION_ERROR',
        'The requested window exceeds metrics retention.',
        req.id
      );
      return;
    }

    const window = metrics.getWindow(windowSec, bucketSec);
    const lifetime = metrics.getLifetime();
    const backends = registry.snapshots();
    const enabled = backends.filter((backend) => backend.enabled);
    const startedAt = new Date(Date.now() - process.uptime() * 1_000).toISOString();

    res.status(200).json({
      generatedAt: new Date().toISOString(),
      instance: {
        id: config.instanceId,
        version: config.version,
        startedAt,
        uptimeSeconds: Math.round(process.uptime()),
        strategy: balancer.strategy,
        maintenance: stateStore.maintenance
      },
      summary: {
        totalRequests: lifetime.totalRequests,
        requestsPerMinute: metrics.requestsPerMinute(),
        activeBackends: registry.readyCount,
        unhealthyBackends: enabled.filter((backend) => backend.health === 'unhealthy').length,
        unknownBackends: enabled.filter((backend) => backend.health === 'unknown').length,
        enabledBackends: enabled.length,
        totalBackends: backends.length,
        averageResponseTimeMs: window.totals.avgLatencyMs,
        errorRate: window.totals.errorRate,
        successfulRequests: lifetime.success,
        failedRequests:
          lifetime.clientErrors + lifetime.serverErrors + lifetime.aborted,
        clientErrors: lifetime.clientErrors,
        serverErrors: lifetime.serverErrors,
        abortedRequests: lifetime.aborted,
        uptimeSeconds: Math.round(process.uptime())
      },
      series: window.series,
      trafficByBackend: window.trafficByBackend,
      trafficByRegion: window.trafficByRegion,
      backends,
      recentRequests: logStore.getRequests({ limit: 20 }),
      lastHealthSweep: healthMonitor.lastSweep
    });
  });

  router.get('/backends', (_req, res) => {
    res.status(200).json({
      generatedAt: new Date().toISOString(),
      backends: registry.snapshots()
    });
  });

  router.get('/backends/:id', (req, res) => {
    const backend = registry.get(req.params.id);
    if (!backend) {
      sendGatewayError(res, 404, 'BACKEND_NOT_FOUND', 'Backend not found.', req.id);
      return;
    }
    res.status(200).json({ backend: backend.snapshot() });
  });

  router.patch('/backends/:id', async (req, res) => {
    const id = req.params.id;
    const backend = registry.get(id);
    if (!backend) {
      sendGatewayError(res, 404, 'BACKEND_NOT_FOUND', 'Backend not found.', req.id);
      return;
    }
    const parsed = backendPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }
    if (parsed.data.enabled !== undefined) {
      registry.setEnabled(id, parsed.data.enabled);
      stateStore.setBackendOverride(id, { enabled: parsed.data.enabled });
    }
    if (parsed.data.weight !== undefined) {
      registry.setWeight(id, parsed.data.weight);
      stateStore.setBackendOverride(id, { weight: parsed.data.weight });
    }
    audit(auditStore, req, 'backend_update', id, 'success', {
      enabled: parsed.data.enabled ?? backend.enabled,
      weight: parsed.data.weight ?? backend.weight
    });

    if (parsed.data.enabled === true) {
      await healthMonitor.checkOne(id, 'enable');
    }
    res.status(200).json({ backend: backend.snapshot() });
  });

  router.post('/backends/:id/health-check', async (req, res) => {
    const id = req.params.id;
    const backend = registry.get(id);
    if (!backend) {
      sendGatewayError(res, 404, 'BACKEND_NOT_FOUND', 'Backend not found.', req.id);
      return;
    }
    const result = await healthMonitor.checkOne(id, 'manual');
    audit(auditStore, req, 'backend_health_check', id, 'success');
    res.status(200).json({ backend: result });
  });

  router.post('/backends/:id/circuit/reset', async (req, res) => {
    const id = req.params.id;
    const backend = registry.get(id);
    if (!backend) {
      sendGatewayError(res, 404, 'BACKEND_NOT_FOUND', 'Backend not found.', req.id);
      return;
    }
    backend.circuit.reset();
    audit(auditStore, req, 'circuit_breaker_reset', id, 'success');
    const snapshot = await healthMonitor.checkOne(id, 'manual');
    res.status(200).json({
      backend: snapshot,
      note: 'Circuit breaker reset. Health state remains authoritative.'
    });
  });

  router.post('/health-checks', async (req, res) => {
    const backendSnapshots = await healthMonitor.checkAll('manual');
    audit(auditStore, req, 'health_check_all', null, 'success', {
      backendCount: backendSnapshots.length
    });
    res.status(200).json({
      checkedAt: new Date().toISOString(),
      backends: backendSnapshots
    });
  });

  router.get('/routing', (_req, res) => {
    res.status(200).json({
      strategy: balancer.strategy,
      available: STRATEGIES
    });
  });

  router.patch('/routing', (req, res) => {
    const parsed = routingSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }
    const previous = balancer.strategy;
    stateStore.setRoutingStrategy(parsed.data.strategy as LoadBalancingStrategy);
    balancer.resetWeights();
    audit(auditStore, req, 'routing_strategy_update', null, 'success', {
      previous,
      next: parsed.data.strategy
    });
    res.status(200).json({ strategy: balancer.strategy });
  });

  router.get('/logs', (req, res) => {
    const parsed = logsSchema.safeParse(req.query);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }
    const items = logStore.getRequests({
      limit: parsed.data.limit,
      outcome: parsed.data.outcome,
      backendId: parsed.data.backendId,
      method: parsed.data.method,
      statusClass: parsed.data.statusClass
    });
    res.status(200).json({
      items,
      filter: parsed.data,
      capacity: logStore.capacities.requests
    });
  });

  router.get('/errors', (req, res) => {
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 500));
    res.status(200).json({
      items: logStore.getErrors(limit),
      capacity: logStore.capacities.errors
    });
  });

  router.get('/config', (_req, res) => {
    res.status(200).json({
      ...createAdminConfigView(
        config,
        balancer.strategy,
        getMongo()?.status
      ),
      maintenance: stateStore.maintenance,
      instance: {
        id: config.instanceId,
        version: config.version,
        nodeVersion: process.version,
        backendCount: registry.totalCount,
        regions: [...new Set(config.backends.map((backend) => backend.region))]
      }
    });
  });

  router.get('/audit', requireRole('superadmin'), async (req, res) => {
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 500));
    const recent = auditStore.list(limit);
    const mongo = getMongo();
    const durable = Boolean(mongo?.status.connected);
    const persisted = durable ? await mongo!.listAudit(limit) : [];
    const merged = new Map<string, (typeof recent)[number]>();
    for (const entry of [...persisted, ...recent]) {
      merged.set(entry.id, entry);
    }
    const items = [...merged.values()]
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .slice(0, limit);
    res.status(200).json({
      items,
      capacity: auditStore.capacity,
      durable
    });
  });

  router.post('/maintenance', requireRole('superadmin'), (req, res) => {
    const parsed = maintenanceSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(req, res, parsed.error);
      return;
    }
    stateStore.setMaintenance(parsed.data.enabled, parsed.data.message);
    audit(
      auditStore,
      req,
      'maintenance_mode_update',
      null,
      'success',
      { enabled: parsed.data.enabled }
    );
    res.status(200).json({
      maintenance: stateStore.maintenance
    });
  });

  router.post('/sessions/revoke', requireRole('superadmin'), (req, res) => {
    audit(auditStore, req, 'revoke_all_admin_sessions', null, 'success');
    const tokenVersion = stateStore.revokeAllTokens();
    auth.clearAuthCookies(res);
    res.status(200).json({
      revoked: true,
      tokenVersion,
      message: 'All administrator sessions have been revoked. Please sign in again.'
    });
  });

  router.use((req, res) => {
    sendGatewayError(
      res,
      404,
      'ADMIN_ROUTE_NOT_FOUND',
      'Administrator API route not found.',
      req.id
    );
  });

  return router;
}
