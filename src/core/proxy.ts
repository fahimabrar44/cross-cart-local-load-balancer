import http, {
  type Agent as HttpAgent,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders
} from 'node:http';
import https, { type Agent as HttpsAgent } from 'node:https';
import { pipeline, Transform, type TransformCallback } from 'node:stream';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Config } from '../config.js';
import type { BackendRuntime } from './registry.js';
import type { LoadBalancer } from './balancer.js';
import type { Metrics } from './metrics.js';
import type { RequestLogStore } from './log-store.js';
import type { StateStore } from './state-store.js';
import type { Logger } from '../logger.js';
import type { RequestOutcome } from '../types.js';
import {
  normalizeRoute,
  sendGatewayError,
  sanitizeLogText
} from '../utils/http.js';
import { sleep } from '../utils/async.js';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

const GATEWAY_REQUEST_HEADERS = new Set([
  'expect',
  'forwarded',
  'host',
  'x-csrf-token',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-gateway-id',
  'x-gateway-secret',
  'x-gateway-version',
  'x-lb-strategy',
  'x-real-ip',
  'x-request-id',
  'x-status-token'
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-allow-origin',
  'access-control-expose-headers',
  'access-control-max-age',
  'alt-svc',
  'cf-cache-status',
  'cf-ray',
  'connection',
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-embedder-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'date',
  'keep-alive',
  'nel',
  'origin-agent-cluster',
  'permissions-policy',
  'proxy-authenticate',
  'proxy-authorization',
  'referrer-policy',
  'report-to',
  'rndr-id',
  'server',
  'strict-transport-security',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
  'x-content-type-options',
  'x-dns-prefetch-control',
  'x-download-options',
  'x-frame-options',
  'x-permitted-cross-domain-policies',
  'x-powered-by',
  'x-render-origin-server',
  'x-request-id',
  'x-response-time',
  'x-xss-protection'
]);

const GATEWAY_COOKIE_NAMES = new Set(['lccg_admin', 'lccg_csrf']);

interface AttemptState {
  backend: BackendRuntime | null;
  errorCode: string | null;
  forcedStatus: number | null;
  forcedOutcome: RequestOutcome | null;
}

type AttemptResult =
  | { kind: 'completed' }
  | { kind: 'retry'; code: string }
  | { kind: 'failed'; code: string };

class RequestBodyLimitError extends Error {
  code = 'REQUEST_BODY_TOO_LARGE';
}

class ByteLimitTransform extends Transform {
  private bytes = 0;
  exceeded = false;

  constructor(private readonly maxBytes: number) {
    super();
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback
  ): void {
    this.bytes += chunk.length;
    if (this.bytes > this.maxBytes) {
      this.exceeded = true;
      callback(new RequestBodyLimitError());
      return;
    }
    callback(null, chunk);
  }
}

function outcomeForStatus(statusCode: number): RequestOutcome {
  if (statusCode >= 500) return 'server_error';
  if (statusCode >= 400) return 'client_error';
  return 'success';
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function filterCookieHeader(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const kept = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => {
      const name = part.slice(0, part.indexOf('=')).trim();
      return !GATEWAY_COOKIE_NAMES.has(name);
    });
  return kept.length > 0 ? kept.join('; ') : undefined;
}

function filterSetCookie(value: string | string[] | undefined): string[] {
  if (!value) return [];
  const values = Array.isArray(value) ? value : [value];
  return values.filter((cookie) => {
    const name = cookie.slice(0, cookie.indexOf('=')).trim().toLowerCase();
    return !GATEWAY_COOKIE_NAMES.has(name);
  });
}

function contentLength(req: Request): number | null {
  const raw = req.headers['content-length'];
  if (Array.isArray(raw)) return null;
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function requestHasBody(req: Request): boolean {
  const length = contentLength(req);
  if (length !== null && length > 0) return true;
  return Boolean(req.headers['transfer-encoding']);
}

export class ProxyService {
  private readonly httpAgent: HttpAgent;
  private readonly httpsAgent: HttpsAgent;

  constructor(
    private readonly config: Config,
    private readonly balancer: LoadBalancer,
    private readonly metrics: Metrics,
    private readonly logStore: RequestLogStore,
    private readonly stateStore: StateStore,
    private readonly logger: Logger
  ) {
    this.httpAgent = new http.Agent({
      keepAlive: true,
      maxSockets: config.agentMaxSockets,
      maxFreeSockets: Math.min(64, config.agentMaxSockets),
      timeout: config.proxyIdleTimeoutMs
    });
    this.httpsAgent = new https.Agent({
      keepAlive: true,
      maxSockets: config.agentMaxSockets,
      maxFreeSockets: Math.min(64, config.agentMaxSockets),
      timeout: config.proxyIdleTimeoutMs
    });
  }

  handler(): RequestHandler {
    return (req, res, next) => {
      void this.handle(req, res, next);
    };
  }

  destroy(): void {
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }

  private async handle(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const state: AttemptState = {
      backend: null,
      errorCode: null,
      forcedStatus: null,
      forcedOutcome: null
    };
    let finalized = false;

    const finalize = (aborted: boolean): void => {
      if (finalized) return;
      finalized = true;
      const statusCode =
        state.forcedStatus ?? (aborted ? 499 : res.statusCode);
      const outcome: RequestOutcome =
        state.forcedOutcome ?? (aborted ? 'aborted' : outcomeForStatus(statusCode));
      const durationMs =
        Math.round((performance.now() - req.startTime) * 100) / 100;
      const backend = state.backend;
      const path = normalizeRoute(req.originalUrl || req.url);
      this.metrics.recordRequest({
        timestamp: Date.now(),
        outcome,
        status: statusCode,
        durationMs,
        backend: backend
          ? {
              id: backend.config.id,
              name: backend.config.name,
              region: backend.config.region
            }
          : null
      });
      this.logStore.addRequest({
        requestId: req.id,
        timestamp: new Date().toISOString(),
        method: sanitizeLogText(req.method, 20),
        path,
        status: statusCode,
        durationMs,
        backendId: backend?.config.id ?? null,
        backendName: backend?.config.name ?? null,
        region: backend?.config.region ?? null,
        outcome,
        errorCode: state.errorCode
      });
      if (outcome === 'server_error') {
        this.logStore.addError({

          requestId: req.id,
          timestamp: new Date().toISOString(),
          backendId: backend?.config.id ?? null,
          phase: 'final',
          code: state.errorCode ?? 'GATEWAY_SERVER_ERROR',
          message:
            state.errorCode === 'MAINTENANCE_MODE'
              ? 'Gateway is in maintenance mode'
              : state.errorCode === 'ALL_BACKENDS_UNAVAILABLE' ||
                  state.errorCode === 'UPSTREAM_UNAVAILABLE'
                ? 'No healthy backend could serve the request'
                : `Gateway returned HTTP ${statusCode}`,
          method: sanitizeLogText(req.method, 20),
          path
        });
      }
    };
    res.once('finish', () => finalize(false));
    res.once('close', () => {
      if (!res.writableFinished) finalize(true);
    });

    try {
      if (this.stateStore.maintenance.enabled) {
        state.errorCode = 'MAINTENANCE_MODE';
        sendGatewayError(
          res,
          503,
          'MAINTENANCE_MODE',
          this.stateStore.maintenance.message,
          req.id,
          { 'Retry-After': '60' }
        );
        return;
      }

      if (
        req.headers['content-length'] !== undefined &&
        req.headers['transfer-encoding'] !== undefined
      ) {
        state.errorCode = 'INVALID_REQUEST_FRAMING';
        res.setHeader('Connection', 'close');
        sendGatewayError(
          res,
          400,
          'INVALID_REQUEST_FRAMING',
          'The request contains both Content-Length and Transfer-Encoding.',
          req.id
        );
        return;
      }

      const declaredLength = contentLength(req);
      if (
        declaredLength !== null &&
        declaredLength > this.config.maxRequestBodyBytes
      ) {
        state.errorCode = 'REQUEST_TOO_LARGE';
        sendGatewayError(
          res,
          413,
          'REQUEST_TOO_LARGE',
          `The request body exceeds the ${this.config.maxRequestBodyBytes} byte limit.`,
          req.id,
          { 'Retry-After': '0' }
        );
        req.resume();
        return;
      }

      const hasBody = requestHasBody(req);
      const retryAllowedByMethod =
        this.config.retryMethods.includes(req.method.toUpperCase()) &&
        !hasBody;
      const maxAttempts =
        1 + (retryAllowedByMethod ? this.config.retryMaxAttempts : 0);
      const tried = new Set<string>();
      let lastErrorCode = 'UPSTREAM_UNAVAILABLE';

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const backend = this.balancer.select(tried);
        if (!backend) break;
        tried.add(backend.config.id);
        req.backend = backend;
        req.backendAttempt = attempt + 1;

        const canRetry = retryAllowedByMethod && attempt < maxAttempts - 1;
        const result = await this.attempt(
          req,
          res,
          backend,
          canRetry,
          hasBody,
          state
        );
        if (result.kind === 'completed') return;
        lastErrorCode = result.code;
        if (result.kind === 'failed') break;
        if (!canRetry) break;
        if (this.config.retryBackoffMs > 0 && attempt < maxAttempts - 1) {
          await sleep(this.config.retryBackoffMs);
        }
      }

      if (res.headersSent) {
        return;
      }
      state.errorCode =
        tried.size > 0 ? 'UPSTREAM_UNAVAILABLE' : 'ALL_BACKENDS_UNAVAILABLE';
      this.logger.warn(
        {
          requestId: req.id,
          method: req.method,
          path: normalizeRoute(req.originalUrl),
          attempts: tried.size,
          lastErrorCode
        },
        'request_failed_no_backend'
      );
      sendGatewayError(
        res,
        503,
        state.errorCode,
        tried.size > 0
          ? 'No healthy backend could serve this request. Please retry shortly.'
          : 'All backend services are currently unavailable. Please retry shortly.',
        req.id,
        { 'Retry-After': '5' }
      );
    } catch (error) {
      state.errorCode = 'GATEWAY_INTERNAL_ERROR';
      this.logger.error(
        {
          requestId: req.id,
          method: req.method,
          path: normalizeRoute(req.originalUrl),
          error: error instanceof Error ? error.message : 'Unknown proxy error'
        },
        'proxy_unhandled_error'
      );
      if (res.headersSent) {
        res.destroy();
        return;
      }
      next(error);
    }
  }

  private attempt(
    req: Request,
    res: Response,
    backend: BackendRuntime,
    retryAllowed: boolean,
    hasBody: boolean,
    state: AttemptState
  ): Promise<AttemptResult> {
    return new Promise((resolve) => {
      const started = performance.now();
      let settled = false;
      let released = false;
      let responseStarted = false;
      let clientAborted = false;
      let headerTimer: NodeJS.Timeout | null = null;
      let upstreamRequest: ClientRequest | null = null;
      let upstreamResponse: IncomingMessage | null = null;
      let bodyLimit: ByteLimitTransform | null = null;
      let currentErrorCode = 'UPSTREAM_ERROR';

      const release = (abortedProbe = false): void => {
        if (released) return;
        released = true;
        this.balancer.release(backend, abortedProbe);
      };

      const clearHeaderTimer = (): void => {
        if (headerTimer) {
          clearTimeout(headerTimer);
          headerTimer = null;
        }
      };

      const cleanup = (): void => {
        clearHeaderTimer();
        req.off('aborted', onRequestAborted);
        res.off('close', onResponseClosed);
      };

      const settle = (
        kind: AttemptResult['kind'],
        code: string,
        options: { abortedProbe?: boolean } = {}
      ): void => {
        if (settled) return;
        settled = true;
        cleanup();
        release(options.abortedProbe ?? false);
        if (kind === 'retry') resolve({ kind: 'retry', code });
        else if (kind === 'failed') resolve({ kind: 'failed', code });
        else resolve({ kind: 'completed' });
      };

      const logAttemptFailure = (
        errorCode: string,
        detail: string
      ): void => {
        const durationMs =
          Math.round((performance.now() - started) * 100) / 100;
        this.logger.warn(
          {
            requestId: req.id,
            backendId: backend.config.id,
            attempt: req.backendAttempt ?? 1,
            errorCode,
            durationMs
          },
          'proxy_attempt_failed'
        );
        this.logStore.addError({
          requestId: req.id,
          timestamp: new Date().toISOString(),
          backendId: backend.config.id,
          phase: 'attempt',
          code: errorCode,
          message: sanitizeLogText(detail, 300),
          method: sanitizeLogText(req.method, 20),
          path: normalizeRoute(req.originalUrl)
        });
      };

      const failBeforeResponse = (errorCode: string, detail: string): void => {
        if (settled) return;
        currentErrorCode = errorCode;
        const durationMs =
          Math.round((performance.now() - started) * 100) / 100;
        if (!clientAborted) {
          backend.recordRequestFailure(durationMs);
          logAttemptFailure(errorCode, detail);
        }
        if (bodyLimit) {
          req.unpipe(bodyLimit);
          bodyLimit.destroy();
          req.resume();
        }
        upstreamRequest?.destroy();
        if (clientAborted) {
          settle('completed', 'CLIENT_ABORTED', { abortedProbe: true });
          return;
        }
        if (retryAllowed && !res.headersSent) {
          settle('retry', errorCode);
          return;
        }
        state.backend = backend;
        state.errorCode = errorCode;
        settle('failed', errorCode);
      };

      const onRequestAborted = (): void => {
        clientAborted = true;
        upstreamResponse?.destroy();
        upstreamRequest?.destroy();
        settle('completed', 'CLIENT_ABORTED', { abortedProbe: true });
      };

      const onResponseClosed = (): void => {
        if (!res.writableFinished) {
          clientAborted = true;
          upstreamResponse?.destroy();
          upstreamRequest?.destroy();
          if (!settled) {
            state.forcedOutcome = 'aborted';
            state.errorCode = 'CLIENT_ABORTED';
            settle('completed', 'CLIENT_ABORTED', { abortedProbe: true });
          }
        }
      };

      req.once('aborted', onRequestAborted);
      res.once('close', onResponseClosed);

      const startHeaderTimer = (): void => {
        if (headerTimer || settled || responseStarted) return;
        headerTimer = setTimeout(() => {
          currentErrorCode = 'UPSTREAM_HEADER_TIMEOUT';
          failBeforeResponse(
            currentErrorCode,
            `Upstream did not respond within ${this.config.proxyHeaderTimeoutMs} ms`
          );
        }, this.config.proxyHeaderTimeoutMs);
        headerTimer.unref();
      };

      const buildRequestHeaders = (): OutgoingHttpHeaders => {
        const headers: OutgoingHttpHeaders = {};
        for (const [rawName, value] of Object.entries(req.headers)) {
          const name = rawName.toLowerCase();
          if (value === undefined) continue;
          if (HOP_BY_HOP_HEADERS.has(name)) continue;
          if (GATEWAY_REQUEST_HEADERS.has(name)) continue;
          if (name.startsWith('x-gateway-') || name.startsWith('x-lb-')) {
            continue;
          }
          if (name === 'cookie') {
            const filtered = filterCookieHeader(
              Array.isArray(value) ? value.join('; ') : value
            );
            if (filtered) headers.cookie = filtered;
            continue;
          }
          headers[name] = value;
        }

        const forwardedFor = req.ip ?? req.socket?.remoteAddress ?? '';
        if (forwardedFor) {
          headers['x-forwarded-for'] = forwardedFor;
          headers['x-real-ip'] = forwardedFor;
        }
        const forwardedHost = req.get('host');
        if (forwardedHost) headers['x-forwarded-host'] = forwardedHost;
        headers['x-forwarded-proto'] = req.protocol;
        const explicitPort = forwardedHost?.match(/:(\d+)$/)?.[1];
        headers['x-forwarded-port'] =
          explicitPort ?? (req.protocol === 'https' ? '443' : '80');
        headers['x-request-id'] = req.id;
        headers['x-gateway-id'] = this.config.instanceId;
        headers['x-gateway-version'] = this.config.version;
        if (this.config.backendSharedSecret) {
          headers['x-gateway-secret'] = this.config.backendSharedSecret;
        }
        return headers;
      };

      const targetUrl = new URL(backend.config.url);
      const isHttps = targetUrl.protocol === 'https:';
      const transport = isHttps ? https : http;
      const basePath =
        targetUrl.pathname === '/'
          ? ''
          : targetUrl.pathname.replace(/\/+$/, '');
      const originalPath = req.originalUrl || req.url || '/';
      const path = originalPath.startsWith('/')
        ? `${basePath}${originalPath}`
        : `${basePath}/${originalPath.replace(/^[a-z]+:\/\/[^/]+/i, '')}`;

      const headers = buildRequestHeaders();
      try {
        upstreamRequest = transport.request(
          {
            protocol: targetUrl.protocol,
            hostname: targetUrl.hostname,
            port: targetUrl.port || undefined,
            method: req.method,
            path,
            headers,
            agent: isHttps ? this.httpsAgent : this.httpAgent
          },
          (upstream) => {
            upstreamResponse = upstream;
            clearHeaderTimer();
            responseStarted = true;
            const statusCode = upstream.statusCode ?? 502;

            if (
              retryAllowed &&
              !res.headersSent &&
              this.config.retryOnStatuses.includes(statusCode)
            ) {
              const code = `upstream_http_${statusCode}`;
              backend.recordRequestFailure(
                Math.round((performance.now() - started) * 100) / 100
              );
              logAttemptFailure(
                code,
                `Upstream returned HTTP ${statusCode}; retrying on another backend`
              );
              upstream.resume();
              upstream.on('error', () => undefined);
              upstream.destroy();
              settle('retry', code);
              return;
            }

            state.backend = backend;
            state.errorCode =
              statusCode >= 500 ? `upstream_http_${statusCode}` : null;
            if (statusCode >= 500) {
              backend.recordRequestFailure(
                Math.round((performance.now() - started) * 100) / 100
              );
            } else {
              backend.recordRequestSuccess(
                Math.round((performance.now() - started) * 100) / 100
              );
            }

            res.statusCode = statusCode;
            copyResponseHeaders(upstream, res);

            let completed = false;
            const onPipelineDone = (error: Error | null): void => {
              if (completed) return;
              completed = true;
              if (error) {
                if (
                  !clientAborted &&
                  !res.writableFinished &&
                  !res.destroyed
                ) {
                  state.forcedStatus = 502;
                  state.forcedOutcome = 'server_error';
                  state.errorCode = 'UPSTREAM_STREAM_ERROR';
                }
                if (!res.writableFinished) res.destroy();
              }
              settle('completed', 'UPSTREAM_STREAM_DONE');
            };

            pipeline(upstream, res, onPipelineDone);
          }
        );
      } catch (error) {
        currentErrorCode = normalizeErrorCode(error);
        failBeforeResponse(
          currentErrorCode,
          error instanceof Error ? error.message : 'Unknown upstream error'
        );
        return;
      }

      upstreamRequest.on('socket', (socket) => {
        socket.setNoDelay(true);
      });

      upstreamRequest.setTimeout(this.config.proxyIdleTimeoutMs, () => {
        currentErrorCode = 'UPSTREAM_IDLE_TIMEOUT';
        upstreamRequest?.destroy(
          Object.assign(new Error('Upstream idle timeout'), {
            code: 'UPSTREAM_IDLE_TIMEOUT'
          })
        );
        if (!responseStarted) {
          failBeforeResponse(
            currentErrorCode,
            `Upstream was idle for more than ${this.config.proxyIdleTimeoutMs} ms`
          );
        }
      });

      upstreamRequest.on('error', (error: Error) => {
        if (settled) return;
        if (clientAborted) {
          settle('completed', 'CLIENT_ABORTED', { abortedProbe: true });
          return;
        }
        if (responseStarted) {
          // The upstream already returned headers. A late request-body write
          // error must not tear down a valid response we are relaying.
          if (bodyLimit) {
            req.unpipe(bodyLimit);
            bodyLimit.destroy();
            req.resume();
          }
          this.logger.debug(
            {
              requestId: req.id,
              backendId: backend.config.id,
              errorCode: normalizeErrorCode(error)
            },
            'upstream_request_error_after_response'
          );
          return;
        }
        currentErrorCode = normalizeErrorCode(error);
        failBeforeResponse(
          currentErrorCode,
          error.message || 'Upstream connection error'
        );
      });

      if (hasBody) {
        bodyLimit = new ByteLimitTransform(this.config.maxRequestBodyBytes);
        bodyLimit.on('error', (error: Error) => {
          if (settled) return;
          if (bodyLimit?.exceeded) {
            currentErrorCode = 'REQUEST_BODY_TOO_LARGE';
            req.unpipe(bodyLimit);
            bodyLimit.destroy();
            req.resume();
            if (responseStarted) {
              // An early upstream response takes precedence; stop the upload
              // and allow the response pipeline to complete normally.
              return;
            }
            upstreamRequest?.destroy();
            state.backend = backend;
            state.errorCode = 'REQUEST_BODY_TOO_LARGE';
            if (!res.headersSent) {
              sendGatewayError(
                res,
                413,
                'REQUEST_BODY_TOO_LARGE',
                `The request body exceeds the ${this.config.maxRequestBodyBytes} byte limit.`,
                req.id
              );
            }
            settle('completed', 'REQUEST_BODY_TOO_LARGE');
            return;
          }
          currentErrorCode = normalizeErrorCode(error);
          failBeforeResponse(
            currentErrorCode,
            error.message || 'Request body stream error'
          );
        });
        req.once('end', startHeaderTimer);
        req.pipe(bodyLimit).pipe(upstreamRequest);
      } else {
        startHeaderTimer();
        upstreamRequest.end();
      }
    });
  }
}

function copyResponseHeaders(upstream: IncomingMessage, res: Response): void {
  for (const [rawName, rawValue] of Object.entries(upstream.headers)) {
    const name = rawName.toLowerCase();
    if (rawValue === undefined) continue;
    if (STRIPPED_RESPONSE_HEADERS.has(name)) {
      if (name === 'x-request-id') {
        const backendRequestId = firstHeader(rawValue);
        if (
          backendRequestId &&
          /^[A-Za-z0-9._:-]{1,128}$/.test(backendRequestId)
        ) {
          res.setHeader('X-Backend-Request-Id', backendRequestId);
        }
      }
      continue;
    }
    if (HOP_BY_HOP_HEADERS.has(name)) continue;
    if (name.startsWith('access-control-')) continue;
    if (name === 'vary') {
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      for (const value of values) {
        for (const token of value.split(',')) {
          const trimmed = token.trim();
          if (trimmed) res.vary(trimmed);
        }
      }
      continue;
    }
    if (name === 'set-cookie') {
      const cookies = filterSetCookie(rawValue);
      if (cookies.length > 0) res.setHeader('Set-Cookie', cookies);
      continue;
    }
    if (name === 'x-backend-request-id') continue;
    try {
      res.setHeader(name, rawValue);
    } catch {
      // Ignore malformed headers rather than failing an otherwise valid response.
    }
  }
  // The gateway request id was set by upstream middleware and is authoritative.
}

function normalizeErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Za-z0-9_.-]{2,80}$/.test(code)) {
      return code;
    }
  }
  return 'UPSTREAM_ERROR';
}
