import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AdminAuth } from './admin-auth.js';
import { ADMIN_COOKIE, CSRF_COOKIE } from './admin-auth.js';
import type { AdminRole } from '../types.js';
import { sendGatewayError } from '../utils/http.js';

function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function bearerToken(req: Request): string | null {
  const header = req.get('authorization');
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

export function createAdminAuthMiddleware(auth: AdminAuth): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const bearer = bearerToken(req);
      const cookieToken = req.cookies?.[ADMIN_COOKIE] as string | undefined;
      const token = bearer ?? cookieToken;
      if (!token) {
        sendGatewayError(
          res,
          401,
          'ADMIN_AUTH_REQUIRED',
          'Administrator authentication is required.',
          req.id
        );
        return;
      }

      const identity = await auth.verifyToken(token);
      if (!identity) {
        auth.clearAuthCookies(res);
        sendGatewayError(
          res,
          401,
          'ADMIN_SESSION_INVALID',
          'The administrator session is invalid or has expired.',
          req.id
        );
        return;
      }

      const mode = bearer ? 'bearer' : 'cookie';
      if (mode === 'cookie') {
        const method = req.method.toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
          const csrfHeader = req.get('x-csrf-token');
          const csrfCookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
          if (
            !csrfHeader ||
            !csrfCookie ||
            !constantTimeEquals(csrfHeader, csrfCookie) ||
            !constantTimeEquals(csrfHeader, identity.csrfToken)
          ) {
            sendGatewayError(
              res,
              403,
              'CSRF_VALIDATION_FAILED',
              'The CSRF token is missing or invalid. Reload the dashboard and try again.',
              req.id
            );
            return;
          }
        }
      }

      req.admin = { ...identity, authMode: mode };
      next();
    })().catch(next);
  };
}

export function requireRole(role: AdminRole): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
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
    if (req.admin.role !== role) {
      sendGatewayError(
        res,
        403,
        'ADMIN_ROLE_REQUIRED',
        `This action requires the ${role} role.`,
        req.id
      );
      return;
    }
    next();
  };
}

export function createStatusAuthMiddleware(
  auth: AdminAuth,
  adminMiddleware: RequestHandler
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const statusToken = req.get('x-status-token') ?? undefined;
    if (statusToken) {
      if (auth.verifyStatusToken(statusToken)) {
        next();
        return;
      }
      sendGatewayError(
        res,
        401,
        'STATUS_TOKEN_INVALID',
        'The status token is invalid.',
        req.id
      );
      return;
    }
    adminMiddleware(req, res, next);
  };
}
