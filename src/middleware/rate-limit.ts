import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Config } from '../config.js';
import { sendGatewayError } from '../utils/http.js';

function limitHandler(windowMs: number): RequestHandler {
  return (req, res) => {
    const retryAfter = Math.max(1, Math.ceil(windowMs / 1000));
    sendGatewayError(
      res,
      429,
      'RATE_LIMITED',
      'Too many requests. Please slow down and retry later.',
      req.id,
      { 'Retry-After': String(retryAfter) }
    );
  };
}

export interface RateLimiters {
  api: RequestHandler;
  admin: RequestHandler;
  login: RequestHandler;
}

export function createRateLimiters(config: Config): RateLimiters {
  if (!config.rateLimitEnabled) {
    const passThrough: RequestHandler = (_req, _res, next) => next();
    return { api: passThrough, admin: passThrough, login: passThrough };
  }

  return {
    api: rateLimit({
      windowMs: config.rateLimitWindowMs,
      limit: config.rateLimitMax,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => req.method === 'OPTIONS',
      handler: limitHandler(config.rateLimitWindowMs)
    }),
    admin: rateLimit({
      windowMs: config.rateLimitWindowMs,
      limit: config.adminRateLimitMax,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => req.method === 'OPTIONS',
      handler: limitHandler(config.rateLimitWindowMs)
    }),
    login: rateLimit({
      windowMs: config.loginRateLimitWindowMs,
      limit: config.loginRateLimitMax,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skipSuccessfulRequests: true,
      skip: (req) => req.method === 'OPTIONS',
      handler: limitHandler(config.loginRateLimitWindowMs)
    })
  };
}
