import type { NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';
import type { Config } from '../config.js';
import { sendGatewayError } from '../utils/http.js';

const ALLOWED_METHODS = 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS';
const DEFAULT_ALLOWED_HEADERS = [
  'Accept',
  'Accept-Language',
  'Authorization',
  'Content-Type',
  'Content-Length',
  'Idempotency-Key',
  'If-Match',
  'If-None-Match',
  'Range',
  'X-API-Key',
  'X-Client',
  'X-CSRF-Token',
  'X-Locker-Key',
  'X-Mobile-App',
  'X-Request-Id',
  'X-Requested-With'
].join(', ');
const EXPOSED_HEADERS = [
  'X-Request-Id',
  'X-Response-Time',
  'Retry-After',
  'RateLimit',
  'RateLimit-Policy',
  'Content-Disposition',
  'Content-Range',
  'ETag',
  'Location'
].join(', ');

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function securityHeaders(config: Config): RequestHandler {
  return helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: config.isProduction
      ? { maxAge: 15_552_000, includeSubDomains: true, preload: false }
      : false,
    referrerPolicy: { policy: 'no-referrer' }
  }) as RequestHandler;
}

export function adminUiHeaders(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'"
      ].join('; ')
    );
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  };
}

export function corsMiddleware(config: Config): RequestHandler {
  const allowlist = new Set(config.corsOrigins);
  if (config.publicBaseUrl) allowlist.add(config.publicBaseUrl);

  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.get('origin');
    res.vary('Origin');
    if (!origin) {
      next();
      return;
    }

    const normalized = normalizeOrigin(origin);
    const host = req.get('host');
    const requestOrigin = host
      ? normalizeOrigin(`${req.protocol}://${host}`)
      : null;
    const trusted =
      normalized !== null &&
      (normalized === requestOrigin || allowlist.has(normalized));

    if (!trusted && !config.corsAllowAll) {
      if (config.corsStrict) {
        sendGatewayError(
          res,
          403,
          'CORS_ORIGIN_DENIED',
          'This origin is not permitted to access the API.',
          req.id
        );
        return;
      }
      next();
      return;
    }

    if (trusted) {
      res.setHeader('Access-Control-Allow-Origin', normalized);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else {
      // Public API: unlisted origins may read responses without credentials.
      // "*" cannot be combined with credentials, so none are granted here.
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Expose-Headers', EXPOSED_HEADERS);

    if (req.method === 'OPTIONS' && req.get('access-control-request-method')) {
      res.setHeader('Access-Control-Allow-Methods', ALLOWED_METHODS);
      const requestedHeaders = req.get('access-control-request-headers');
      res.setHeader(
        'Access-Control-Allow-Headers',
        requestedHeaders
          ? requestedHeaders.slice(0, 2_000)
          : DEFAULT_ALLOWED_HEADERS
      );
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }

    next();
  };
}
