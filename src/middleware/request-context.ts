import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Logger } from '../logger.js';
import { normalizeRoute, safeRequestId } from '../utils/http.js';

export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    req.id = safeRequestId(req.get('x-request-id')) ?? randomUUID();
    req.startTime = performance.now();
    res.setHeader('X-Request-Id', req.id);

    const originalWriteHead = res.writeHead;
    res.writeHead = function patchedWriteHead(
      this: typeof res,
      ...args: unknown[]
    ): typeof res {
      if (!res.headersSent) {
        try {
          res.setHeader('X-Request-Id', req.id);
          res.setHeader(
            'X-Response-Time',
            `${(performance.now() - req.startTime).toFixed(2)}ms`
          );
        } catch {
          // Headers may already be immutable in unusual error paths.
        }
      }
      return originalWriteHead.apply(this, args as Parameters<typeof originalWriteHead>);
    } as typeof res.writeHead;

    let finished = false;
    const logCompletion = (aborted: boolean): void => {
      if (finished) return;
      finished = true;
      const path = normalizeRoute(req.originalUrl || req.url);
      const durationMs =
        Math.round((performance.now() - req.startTime) * 100) / 100;
      const isSystem =
        path === '/healthz' || path === '/readyz' || path === '/lb/status';
      const isAdminUi = path === '/admin' || path.startsWith('/admin/');
      const isAdminApi = path.startsWith('/lb/admin');
      const level = isSystem
        ? 'debug'
        : isAdminUi
          ? 'trace'
          : 'info';
      const payload = {
        requestId: req.id,
        method: req.method,
        path,
        statusCode: aborted ? 499 : res.statusCode,
        durationMs,
        backendId: req.backend?.config.id ?? null,
        region: req.backend?.config.region ?? null,
        actor: req.admin?.username ?? null,
        aborted
      };
      logger[level](payload, 'request_completed');
    };

    res.on('finish', () => logCompletion(false));
    res.on('close', () => {
      if (!res.writableFinished) logCompletion(true);
    });

    next();
  };
}
