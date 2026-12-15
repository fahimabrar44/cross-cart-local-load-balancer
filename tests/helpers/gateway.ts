import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGateway, type Gateway } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { hashPassword } from '../../src/auth/password.js';
import { createSilentLogger } from '../../src/logger.js';
import type { BackendConfig } from '../../src/types.js';
import type { MockBackend } from './mock-backend.js';

export const ADMIN_USERNAME = 'admin@test.local';
export const ADMIN_PASSWORD = 'Admin-Test-Password-123!';
export const SUPER_ADMIN_USERNAME = 'superadmin@test.local';
export const SUPER_ADMIN_PASSWORD = 'Super-Test-Password-123!';
export const TWO_FACTOR_USERNAME = '2fa@test.local';
export const TWO_FACTOR_PASSWORD = 'Two-Factor-Password-123!';
export const MERCHANT_ROLE_USERNAME = 'merchant@test.local';
export const MERCHANT_ROLE_PASSWORD = 'Merchant-Test-Password-123!';

interface TestCredentials {
  adminHash: string;
  superHash: string;
}

let credentialsPromise: Promise<TestCredentials> | null = null;

async function getCredentials(): Promise<TestCredentials> {
  if (!credentialsPromise) {
    credentialsPromise = Promise.all([
      hashPassword(ADMIN_PASSWORD, { N: 4_096 }),
      hashPassword(SUPER_ADMIN_PASSWORD, { N: 4_096 })
    ]).then(([adminHash, superHash]) => ({ adminHash, superHash }));
  }
  return credentialsPromise;
}

export interface TestBackendSpec {
  id: string;
  name?: string;
  region?: string;
  url: string;
  weight?: number;
  enabled?: boolean;
}

export interface TestGatewayHarness {
  gateway: Gateway;
  server: http.Server;
  baseUrl: string;
  port: number;
  login: (
    username: string,
    password: string,
    codes?: { totpCode?: string; recoveryCode?: string }
  ) => Promise<LoginCapture>;
  close: () => Promise<void>;
}

export interface LoginCapture {
  status: number;
  body: {
    user?: { username: string; role: string; expiresAt: string };
    csrfToken?: string;
    accessToken?: string;
    message?: string;
    code?: string;
    [key: string]: unknown;
  };
  cookieHeader: string;
  setCookies: string[];
}

export interface StartOptions {
  backends: TestBackendSpec[];
  env?: Record<string, string>;
  initialHealth?: boolean;
}

function backendConfigs(backends: TestBackendSpec[]): BackendConfig[] {
  return backends.map((backend, index) => ({
    id: backend.id,
    name: backend.name ?? backend.id.toUpperCase(),
    url: backend.url,
    region: backend.region ?? 'Oregon',
    healthPath: '/health',
    weight: backend.weight ?? 1,
    enabled: backend.enabled ?? true
  }));
}

export async function startTestGateway(
  options: StartOptions
): Promise<TestGatewayHarness> {
  const credentials = await getCredentials();
  const env: Record<string, string> = {
    NODE_ENV: 'test',
    PORT: '10000',
    INSTANCE_ID: 'lccg-lb-test',
    TRUST_PROXY: '0',
    BACKENDS_JSON: JSON.stringify(
      backendConfigs(options.backends).map((backend) => ({
        ...backend
      }))
    ),
    ADMIN_USERNAME,
    ADMIN_PASSWORD_HASH: credentials.adminHash,
    SUPER_ADMIN_USERNAME,
    SUPER_ADMIN_PASSWORD_HASH: credentials.superHash,
    ADMIN_JWT_SECRET: 'test-jwt-secret-'.padEnd(64, 'x'),
    ADMIN_JWT_TTL_SECONDS: '3600',
    ADMIN_COOKIE_SECURE: 'false',
    ADMIN_EMERGENCY_LOGIN: 'false',
    CORS_ORIGINS: 'http://allowed.example',
    CORS_STRICT: 'true',
    CORS_ALLOW_ALL: 'false',
    RATE_LIMIT_ENABLED: 'false',
    MAX_REQUEST_BODY_BYTES: String(10 * 1024 * 1024),
    PROXY_TIMEOUT_MS: '5000',
    PROXY_IDLE_TIMEOUT_MS: '5000',
    RETRY_MAX_ATTEMPTS: '2',
    RETRY_METHODS: 'GET,HEAD',
    RETRY_ON_STATUS: '502,503,504',
    RETRY_BACKOFF_MS: '0',
    HEALTH_CHECK_INTERVAL_MS: '60000',
    HEALTH_CHECK_TIMEOUT_MS: '1000',
    HEALTH_FAILURE_THRESHOLD: '2',
    HEALTH_RECOVERY_THRESHOLD: '2',
    HEALTH_CHECK_CONCURRENCY: '2',
    HEALTH_CHECK_JITTER_MS: '0',
    HEALTH_ACCEPTED_STATUSES: 'healthy',
    HEALTH_REQUIRE_STATUS_FIELD: 'true',
    CIRCUIT_FAILURE_THRESHOLD: '2',
    CIRCUIT_OPEN_DURATION_MS: '60000',
    LOG_LEVEL: 'silent',
    ADMIN_UI_DIR: 'tests/does-not-exist-admin-ui',
    METRICS_RETENTION_MS: '3600000',
    SHUTDOWN_TIMEOUT_MS: '5000',
    AGENT_MAX_SOCKETS: '128',
    ...options.env
  };

  const config = loadConfig(env);
  const gateway = createGateway(config, { logger: createSilentLogger() });
  await gateway.initialize();
  const server = http.createServer(gateway.app);
  server.keepAliveTimeout = 1_000;
  server.headersTimeout = 2_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  if (options.initialHealth !== false) {
    await gateway.healthMonitor.checkAll('manual');
  }

  const login = async (
    username: string,
    password: string,
    codes?: { totpCode?: string; recoveryCode?: string }
  ): Promise<LoginCapture> => {
    const response = await fetch(`${baseUrl}/lb/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: username, password, ...codes })
    });
    const body = (await response.json()) as LoginCapture['body'];
    const typedHeaders = response.headers as Headers & {
      getSetCookie?: () => string[];
    };
    const setCookies =
      typedHeaders.getSetCookie?.() ??
      (response.headers.get('set-cookie')
        ? [response.headers.get('set-cookie') as string]
        : []);
    const cookieHeader = setCookies
      .map((cookie) => cookie.split(';')[0])
      .join('; ');
    return { status: response.status, body, cookieHeader, setCookies };
  };

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    gateway.beginShutdown();
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      });
    }
    await gateway.shutdown();
  };

  return {
    gateway,
    server,
    baseUrl,
    port: address.port,
    login,
    close
  };
}

export async function sweep(
  gateway: Gateway,
  times = 1
): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await gateway.healthMonitor.checkAll('manual');
  }
}

export async function closeAll(
  harness: TestGatewayHarness,
  backends: MockBackend[]
): Promise<void> {
  await harness.close();
  await Promise.all(backends.map((backend) => backend.close()));
}

export async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 3_000
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
