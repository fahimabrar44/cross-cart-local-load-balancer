import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type ErrorRequestHandler, type Express } from 'express';
import cookieParser from 'cookie-parser';
import type { Config } from './config.js';
import { createLogger, type Logger } from './logger.js';
import { BackendRegistry } from './core/registry.js';
import { LoadBalancer } from './core/balancer.js';
import { HealthMonitor } from './core/health-monitor.js';
import { Metrics } from './core/metrics.js';
import { RequestLogStore } from './core/log-store.js';
import { StateStore } from './core/state-store.js';
import { AuditStore } from './core/audit-store.js';
import { MongoStore } from './core/mongo-store.js';
import { AdminEventBus } from './core/event-bus.js';
import { ProxyService } from './core/proxy.js';
import { AdminAuth } from './auth/admin-auth.js';
import { BackendAuthService } from './auth/backend-auth.js';
import {
  createAdminAuthMiddleware,
  createStatusAuthMiddleware
} from './auth/middleware.js';
import { createRateLimiters } from './middleware/rate-limit.js';
import {
  adminUiHeaders,
  corsMiddleware,
  securityHeaders
} from './middleware/security.js';
import { requestContext } from './middleware/request-context.js';
import { createAdminRouter } from './admin/routes.js';
import { createSystemRouter } from './routes/system.js';
import { normalizeRoute, sendGatewayError } from './utils/http.js';

export interface Gateway {
  app: Express;
  config: Config;
  logger: Logger;
  registry: BackendRegistry;
  balancer: LoadBalancer;
  healthMonitor: HealthMonitor;
  metrics: Metrics;
  logStore: RequestLogStore;
  stateStore: StateStore;
  auth: AdminAuth;
  eventBus: AdminEventBus;
  mongo: MongoStore | null;
  initialize: () => Promise<void>;
  start: () => void;
  beginShutdown: () => void;
  shutdown: () => Promise<void>;
  isShuttingDown: () => boolean;
}

export interface GatewayOptions {
  logger?: Logger;
}

export function createGateway(
  config: Config,
  options: GatewayOptions = {}
): Gateway {
  const logger = options.logger ?? createLogger(config);
  const stateStore = new StateStore(config, logger);
  const registry = new BackendRegistry(
    config.backends,
    {
      circuitFailureThreshold: config.circuitFailureThreshold,
      circuitOpenDurationMs: config.circuitOpenDurationMs,
      healthFailureThreshold: config.healthCheckFailureThreshold,
      healthRecoveryThreshold: config.healthCheckRecoveryThreshold
    },
    stateStore.backendOverrides
  );
  const balancer = new LoadBalancer(registry, stateStore);
  const metrics = new Metrics(config.metricsRetentionMs);
  const logStore = new RequestLogStore(
    config.requestLogBufferSize,
    config.errorLogBufferSize
  );
  const auditStore = new AuditStore(config.auditLogBufferSize);
  const eventBus = new AdminEventBus();
  let mongo: MongoStore | null = null;

  auditStore.setSink((entry) => {
    eventBus.publish('audit', {
      id: entry.id,
      actor: entry.actor,
      role: entry.role,
      action: entry.action,
      outcome: entry.outcome,
      timestamp: entry.timestamp
    });
    mongo?.recordAudit(entry);
  });
  stateStore.onChange((state) => {
    eventBus.publish('state', {
      routingStrategy: state.routingStrategy,
      maintenance: state.maintenance,
      tokenVersion: state.tokenVersion,
      updatedAt: state.updatedAt
    });
  });

  const backendAuth = new BackendAuthService(
    config,
    registry,
    balancer,
    logger
  );
  const auth = new AdminAuth(config, stateStore, backendAuth);
  const healthMonitor = new HealthMonitor(
    config,
    registry,
    logStore,
    logger,
    (snapshot) => {
      eventBus.publish('health', {
        id: snapshot.id,
        name: snapshot.name,
        region: snapshot.region,
        health: snapshot.health,
        circuit: snapshot.circuit,
        responseTimeMs: snapshot.responseTimeMs,
        lastHealthCheckAt: snapshot.lastHealthCheckAt
      });
    }
  );
  const proxy = new ProxyService(
    config,
    balancer,
    metrics,
    logStore,
    stateStore,
    logger
  );
  const rateLimiters = createRateLimiters(config);
  const authMiddleware = createAdminAuthMiddleware(auth);
  const statusAuth = createStatusAuthMiddleware(auth, authMiddleware);

  let shuttingDown = false;
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('query parser', 'simple');
  app.set('trust proxy', config.trustProxy);

  app.use(requestContext(logger));
  app.use(securityHeaders(config));
  app.use(corsMiddleware(config));
  app.use(cookieParser());

  app.use(
    createSystemRouter({
      config,
      registry,
      healthMonitor,
      stateStore,
      balancer,
      statusAuth,
      isShuttingDown: () => shuttingDown
    })
  );

  app.use(
    '/lb/admin',
    createAdminRouter({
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
      getMongo: () => mongo,
      logger,
      rateLimiters
    })
  );

  const adminUiDir = resolve(config.adminUiDir);
  const adminIndex = resolve(adminUiDir, 'index.html');
  const adminUiAvailable = existsSync(adminIndex);

  if (adminUiAvailable) {
    app.use(
      '/admin',
      adminUiHeaders(),
      express.static(adminUiDir, {
        index: false,
        etag: true,
        fallthrough: true,
        setHeaders(res, filePath) {
          if (
            filePath.includes(`${resolve(adminUiDir, 'assets')}`) ||
            /[.-][a-f0-9]{8,}\./i.test(filePath)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-store');
          }
        }
      })
    );

    app.use('/admin', adminUiHeaders(), (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendGatewayError(
          res,
          404,
          'ADMIN_ROUTE_NOT_FOUND',
          'Administrator route not found.',
          req.id
        );
        return;
      }
      if (req.path.startsWith('/assets/')) {
        sendGatewayError(
          res,
          404,
          'ADMIN_ASSET_NOT_FOUND',
          'Administrator asset not found.',
          req.id
        );
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(adminIndex, (error) => {
        if (error) next(error);
      });
    });
  } else {
    app.use('/admin', (_req, res) => {
      res
        .status(503)
        .type('html')
        .send(
          '<!doctype html><html><head><meta charset="utf-8"><title>LCCG-LB Admin</title></head>' +
            '<body style="font-family:system-ui;padding:40px;background:#071c12;color:#e7f3ec">' +
            '<h1>Admin dashboard is not built</h1>' +
            '<p>Run <code>npm run build:admin</code> or use the Docker image, which builds it automatically.</p>' +
            '</body></html>'
        );
    });
  }

  app.use(rateLimiters.api);
  app.use(proxy.handler());

  const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status =
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      typeof (error as { status?: unknown }).status === 'number'
        ? (error as { status: number }).status
        : 500;

    if (
      error instanceof SyntaxError ||
      (typeof error === 'object' &&
        error !== null &&
        'type' in error &&
        (error as { type?: unknown }).type === 'entity.parse.failed')
    ) {
      sendGatewayError(
        res,
        400,
        'INVALID_JSON',
        'The request body is not valid JSON.',
        req.id
      );
      return;
    }

    if (status >= 500) {
      logger.error(
        {
          requestId: req.id,
          method: req.method,
          path: normalizeRoute(req.originalUrl),
          error: error instanceof Error ? error.message : 'Unknown error'
        },
        'unhandled_request_error'
      );
      sendGatewayError(
        res,
        500,
        'INTERNAL_ERROR',
        'An internal gateway error occurred.',
        req.id
      );
      return;
    }

    sendGatewayError(
      res,
      status,
      'REQUEST_ERROR',
      'The request could not be processed.',
      req.id
    );
  };
  app.use(errorHandler);

  let shutdownPromise: Promise<void> | null = null;
  let initializePromise: Promise<void> | null = null;
  const initialize = (): Promise<void> => {
    if (initializePromise) return initializePromise;
    initializePromise = (async () => {
      if (!config.mongoUri) return;
      const store = new MongoStore(config, logger);
      mongo = store;
      await store.connect();
      if (!store.status.connected) return;
      stateStore.attachMongo(store);
      await stateStore.hydrateFromMongo();
    })();
    return initializePromise;
  };

  const beginShutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('gateway_shutdown_started');
    void healthMonitor.stop().catch((error: unknown) => {
      logger.warn(
        { error: error instanceof Error ? error.message : 'unknown error' },
        'health_monitor_shutdown_failed'
      );
    });
  };

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    beginShutdown();
    shutdownPromise = (async () => {
      await healthMonitor.stop().catch(() => undefined);
      stateStore.flush();
      await mongo?.close().catch((error: unknown) => {
        logger.warn(
          { error: error instanceof Error ? error.message : 'unknown error' },
          'mongo_shutdown_failed'
        );
      });
      proxy.destroy();
      backendAuth.destroy();
      logger.info('gateway_shutdown_complete');
    })();
    return shutdownPromise;
  };

  return {
    app,
    config,
    logger,
    registry,
    balancer,
    healthMonitor,
    metrics,
    logStore,
    stateStore,
    auth,
    eventBus,
    get mongo() {
      return mongo;
    },
    initialize,
    start: () => {
      for (const warning of config.configWarnings) {
        logger.warn({ warning }, 'configuration_warning');
      }
      healthMonitor.start();
      logger.info(
        {
          strategy: balancer.strategy,
          backendCount: config.backends.length,
          regions: [...new Set(config.backends.map((backend) => backend.region))],
          adminUiAvailable,
          statePersistence: Boolean(config.stateFile),
          jwtSecretSource: config.jwtSecretSource,
          mongo: mongo?.status ?? null
        },
        'gateway_started'
      );
    },
    beginShutdown,
    shutdown,
    isShuttingDown: () => shuttingDown
  };
}
