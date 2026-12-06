import http, { type Agent as HttpAgent } from 'node:http';
import https, { type Agent as HttpsAgent } from 'node:https';
import type { Config } from '../config.js';
import type { AdminRole, BackendAdminInfo } from '../types.js';
import type { BackendRegistry, BackendRuntime } from '../core/registry.js';
import type { LoadBalancer } from '../core/balancer.js';
import type { Logger } from '../logger.js';

const MAX_RESPONSE_BYTES = 1024 * 1024;

interface BackendHttpResult {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
  rawBody: string;
  latencyMs: number;
}

export class BackendAuthError extends Error {
  readonly backendId: string | null;

  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
    backend?: BackendRuntime | null,
    readonly retryAfter?: string
  ) {
    super(message);
    this.name = 'BackendAuthError';
    this.backendId = backend?.config.id ?? null;
  }
}

export interface BackendAdminSession {
  username: string;
  name: string;
  role: AdminRole;
  backend: BackendAdminInfo;
  backendAccessToken: string | null;
  backendRequestId: string | null;
}

export class BackendAuthService {
  private readonly httpAgent: HttpAgent;
  private readonly httpsAgent: HttpsAgent;

  constructor(
    private readonly config: Config,
    private readonly registry: BackendRegistry,
    private readonly balancer: LoadBalancer,
    private readonly logger: Logger
  ) {
    this.httpAgent = new http.Agent({
      keepAlive: true,
      maxSockets: 16,
      timeout: config.backendAuthTimeoutMs
    });
    this.httpsAgent = new https.Agent({
      keepAlive: true,
      maxSockets: 16,
      timeout: config.backendAuthTimeoutMs
    });
  }

  destroy(): void {
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }

  async authenticate(
    identifier: string,
    password: string,
    options: {
      totpCode?: string;
      recoveryCode?: string;
      requestId: string;
    }
  ): Promise<BackendAdminSession> {
    const backend = this.balancer.select();
    if (!backend) {
      throw new BackendAuthError(
        'No healthy backend is available to authenticate the administrator.',
        503,
        'AUTH_BACKENDS_UNAVAILABLE'
      );
    }

    try {
      const result = await this.requestBackend(
        backend,
        'POST',
        this.config.backendAuthLoginPath,
        {
          phone: identifier,
          password,
          ...(options.totpCode ? { totpCode: options.totpCode } : {}),
          ...(options.recoveryCode ? { recoveryCode: options.recoveryCode } : {}),
          deviceInfo: 'LCCG-LB administrative control plane'
        },
        options.requestId
      );

      if (result.statusCode < 200 || result.statusCode >= 300) {
        throw this.mapBackendFailure(backend, result);
      }

      const envelope = asRecord(result.body);
      const data = asRecord(envelope?.data ?? result.body);
      const user = asRecord(data?.user);
      const backendRole =
        typeof user?.role === 'string' ? user.role.toUpperCase() : '';
      const mappedRole = mapBackendRole(backendRole);
      const accessToken =
        typeof data?.accessToken === 'string' ? data.accessToken : null;

      if (!user || !backendRole) {
        throw new BackendAuthError(
          'The backend returned an invalid administrator response.',
          502,
          'INVALID_BACKEND_AUTH_RESPONSE',
          backend
        );
      }

      if (!mappedRole) {
        if (accessToken) {
          await this.logoutBackendSession(backend, accessToken).catch(
            () => undefined
          );
        }
        throw new BackendAuthError(
          'This account does not have Load Balancer control-plane access.',
          403,
          'ACCOUNT_NOT_AUTHORIZED',
          backend
        );
      }

      const username =
        (typeof user.email === 'string' && user.email.trim()) ||
        (typeof user.phone === 'string' && user.phone.trim()) ||
        (typeof user.id === 'string' && user.id.trim()) ||
        identifier;
      const name =
        (typeof user.fullName === 'string' && user.fullName.trim()) || username;

      // The gateway issues its own stateless admin session. The fleeting
      // backend session created solely to verify the credentials is revoked
      // immediately and never stored in the control-plane cookie.
      if (accessToken) {
        await this.logoutBackendSession(backend, accessToken).catch(
          () => undefined
        );
      }

      this.logger.info(
        {
          requestId: options.requestId,
          backendId: backend.config.id,
          backendRole,
          controlPlaneRole: mappedRole
        },
        'backend_admin_authenticated'
      );

      return {
        username,
        name,
        role: mappedRole,
        backend: {
          backendId: backend.config.id,
          backendName: backend.config.name,
          region: backend.config.region,
          backendRole
        },
        backendAccessToken: null,
        backendRequestId:
          firstHeader(result.headers['x-request-id']) ??
          (typeof envelope?.requestId === 'string' ? envelope.requestId : null)
      };
    } finally {
      this.balancer.release(backend);
    }
  }

  private mapBackendFailure(backend: BackendRuntime, result: BackendHttpResult): BackendAuthError {
    const payload = asRecord(result.body);
    const nestedError = asRecord(payload?.error);
    const backendCode =
      (typeof payload?.code === 'string' && payload.code) ||
      (typeof nestedError?.code === 'string' && nestedError.code) ||
      '';
    const backendMessage =
      (typeof payload?.message === 'string' && payload.message) ||
      (typeof nestedError?.message === 'string' && nestedError.message) ||
      (typeof payload?.error === 'string' && payload.error) ||
      '';

    const normalizedCode = backendCode.toUpperCase();
    const normalizedMessage = backendMessage.toUpperCase();
    const requires2fa =
      result.statusCode === 428 ||
      normalizedCode.includes('TWO_FACTOR_REQUIRED') ||
      normalizedMessage.includes('TWO_FACTOR_REQUIRED');

    if (requires2fa) {
      return new BackendAuthError(
        'Enter your 6-digit authenticator code or a recovery code.',
        428,
        'TWO_FACTOR_REQUIRED',
        backend
      );
    }

    if (result.statusCode === 429) {
      return new BackendAuthError(
        'The backend login limit has been reached. Try again shortly.',
        429,
        'BACKEND_AUTH_RATE_LIMITED',
        backend,
        firstHeader(result.headers['retry-after']) ?? undefined
      );
    }

    if (result.statusCode === 401) {
      return new BackendAuthError(
        backendMessage || 'Invalid phone/email or password.',
        401,
        'INVALID_CREDENTIALS',
        backend
      );
    }

    if (result.statusCode === 400 || result.statusCode === 422) {
      const isTwoFactorError = normalizedMessage.includes('2FA');
      return new BackendAuthError(
        sanitizeBackendMessage(backendMessage) || 'The backend rejected the login request.',
        400,
        isTwoFactorError ? 'INVALID_2FA_CODE' : 'BACKEND_AUTH_REJECTED',
        backend
      );
    }

    if (result.statusCode >= 500) {
      return new BackendAuthError(
        'The backend authentication service is unavailable. Please retry shortly.',
        502,
        'BACKEND_AUTH_UNAVAILABLE',
        backend
      );
    }

    return new BackendAuthError(
      sanitizeBackendMessage(backendMessage) || 'Administrator authentication failed.',
      401,
      'BACKEND_AUTH_REJECTED',
      backend
    );
  }

  private async logoutBackendSession(
    backend: BackendRuntime,
    accessToken: string
  ): Promise<void> {
    const result = await this.requestBackend(
      backend,
      'POST',
      this.config.backendAuthLogoutPath,
      {},
      'lccg-lb-admin-login-cleanup',
      accessToken
    );
    if (result.statusCode >= 400) {
      this.logger.debug(
        { backendId: backend.config.id, statusCode: result.statusCode },
        'backend_admin_session_cleanup_failed'
      );
    }
  }

  private requestBackend(
    backend: BackendRuntime,
    method: 'POST',
    path: string,
    body: Record<string, unknown>,
    requestId: string,
    accessToken?: string
  ): Promise<BackendHttpResult> {
    const started = performance.now();
    const base = new URL(backend.config.url);
    const basePath =
      base.pathname === '/' ? '' : base.pathname.replace(/\/+$/, '');
    const targetPath = `${basePath}${path.startsWith('/') ? path : `/${path}`}`;
    const isHttps = base.protocol === 'https:';
    const transport = isHttps ? https : http;
    const agent = isHttps ? this.httpsAgent : this.httpAgent;
    const payload = JSON.stringify(body);
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      'user-agent': 'LCCG-LB-AdminAuth/1.0',
      'x-gateway-id': this.config.instanceId,
      'x-request-id': requestId
    };
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    if (this.config.backendSharedSecret) {
      headers['x-gateway-secret'] = this.config.backendSharedSecret;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (result: BackendHttpResult): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      const request = transport.request(
        {
          protocol: base.protocol,
          hostname: base.hostname,
          port: base.port || undefined,
          method,
          path: targetPath,
          headers,
          agent
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              request.destroy();
              fail(
                new BackendAuthError(
                  'The backend authentication response was too large.',
                  502,
                  'INVALID_BACKEND_AUTH_RESPONSE',
                  backend
                )
              );
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown = null;
            try {
              parsed = rawBody ? JSON.parse(rawBody) : null;
            } catch {
              parsed = null;
            }
            finish({
              statusCode: response.statusCode ?? 0,
              headers: response.headers,
              body: parsed,
              rawBody,
              latencyMs:
                Math.round((performance.now() - started) * 100) / 100
            });
          });
          response.on('error', (error) => fail(error));
        }
      );

      request.setTimeout(this.config.backendAuthTimeoutMs, () => {
        request.destroy(
          Object.assign(new Error('Backend authentication timed out'), {
            code: 'BACKEND_AUTH_TIMEOUT'
          })
        );
      });
      request.on('error', (error) => {
        this.logger.warn(
          {
            backendId: backend.config.id,
            requestId,
            errorCode:
              typeof (error as NodeJS.ErrnoException).code === 'string'
                ? (error as NodeJS.ErrnoException).code
                : 'BACKEND_AUTH_ERROR'
          },
          'backend_admin_auth_request_failed'
        );
        fail(
          new BackendAuthError(
            'The backend authentication service is unavailable. Please retry shortly.',
            503,
            'BACKEND_AUTH_UNAVAILABLE',
            backend
          )
        );
      });
      request.end(payload);
    });
  }

  get healthyBackendCount(): number {
    return this.registry.healthyCount;
  }
}

function mapBackendRole(role: string): AdminRole | null {
  if (role === 'SUPER_ADMIN') return 'superadmin';
  if (role === 'ADMIN') return 'admin';
  return null;
}

function asRecord(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object'
    ? (value as Record<string, any>)
    : null;
}

function firstHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function sanitizeBackendMessage(value: string): string {
  if (!value || value === 'TWO_FACTOR_REQUIRED') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 240);
}
