import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import type { BackendConfig, LoadBalancingStrategy } from './types.js';

export const GATEWAY_VERSION = '1.0.0';

const STRATEGIES = [
  'ROUND_ROBIN',
  'WEIGHTED_ROUND_ROBIN',
  'LEAST_CONNECTIONS'
] as const;

/**
 * Production browser origins owned by Cross Cart. These are explicit
 * first-party origins, not a wildcard. Both the branded custom domains and
 * the live Vercel deployments are included so a missing CORS_ORIGINS value
 * cannot lock a released portal out of the API. Additional origins (for
 * example a Vercel preview domain) can be supplied via CORS_ORIGINS.
 */
export const DEFAULT_CORS_ORIGINS = [
  // Branded production domains.
  'https://admin.crosscart.com.bd',
  'https://operations.crosscart.com.bd',
  'https://hub.crosscart.com.bd',
  'https://finance.crosscart.com.bd',
  'https://support.crosscart.com.bd',
  'https://merchant.crosscart.com.bd',
  'https://customer.crosscart.com.bd',
  'https://rider.crosscart.com.bd',
  'https://locker.crosscart.com.bd',
  'https://track.crosscart.com.bd',
  'https://crosscart.com.bd',
  'https://www.crosscart.com.bd',
  // Live Vercel deployments.
  'https://ccl-admin-panel.vercel.app',
  'https://ccl-customar.vercel.app',
  'https://ccl-marketing.vercel.app',
  'https://ccl-tracking.vercel.app',
  'https://finance-panel-lake.vercel.app',
  'https://locker-panel-nine.vercel.app',
  'https://operations-panel-three.vercel.app',
  'https://pickup-shop-panel.vercel.app',
  'https://support-panel-five.vercel.app'
] as const;

/**
 * Domestic API backend fleet (five Render services behind LCCG-LB).
 * Order here is the round-robin order used by the gateway.
 */
export const DEFAULT_BACKENDS: ReadonlyArray<
  Omit<BackendConfig, 'healthPath' | 'weight' | 'enabled'>
> = [
  {
    id: 'domestic-1',
    name: 'Domestic-1',
    region: 'Render',
    url: 'https://cross-cart-global-domistic-courier-j9zn.onrender.com'
  },
  {
    id: 'domestic-2',
    name: 'Domestic-2',
    region: 'Render',
    url: 'https://cross-cart-global-domistic-courier-1-5phx.onrender.com'
  },
  {
    id: 'domestic-3',
    name: 'Domestic-3',
    region: 'Render',
    url: 'https://cross-cart-global-domistic-courier-buq9.onrender.com'
  },
  {
    id: 'domestic-4',
    name: 'Domestic-4',
    region: 'Render',
    url: 'https://cross-cart-global-domistic-courier-1.onrender.com'
  },
  {
    id: 'domestic-5',
    name: 'Domestic-5',
    region: 'Render',
    url: 'https://cross-cart-global-domistic-courier-wz0j.onrender.com'
  }
];

const DOMESTIC_BACKEND_HOSTS = new Set(
  DEFAULT_BACKENDS.map((backend) => new URL(backend.url).hostname.toLowerCase())
);

/**
 * The old LCCG fleet is retired. Deployments that still carry the previous
 * Render environment variables are transparently mapped to the matching
 * domestic backend by position instead of routing traffic to dead hosts.
 */
const LEGACY_BACKEND_URLS = new Set([
  'https://lccg.onrender.com',
  'https://lccg-1.onrender.com',
  'https://lccg-2.onrender.com',
  'https://lccg-3.onrender.com',
  'https://lccg-4.onrender.com',
  'https://lccg-5.onrender.com'
]);
const LEGACY_BACKEND_IDS = new Set([
  'lccg',
  'lccg-1',
  'lccg-2',
  'lccg-3',
  'lccg-4',
  'lccg-5'
]);

function normalizeUrlKey(value: string): string {
  try {
    const parsed = new URL(value.trim());
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/$/, '')}`;
  } catch {
    return value.trim().replace(/\/$/, '').toLowerCase();
  }
}

function isLegacyBackendUrl(value: string | undefined): boolean {
  return Boolean(value && LEGACY_BACKEND_URLS.has(normalizeUrlKey(value)));
}

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  version: string;
  port: number;
  instanceId: string;
  publicBaseUrl: string | null;
  trustProxy: number;
  backends: BackendConfig[];
  routingStrategy: LoadBalancingStrategy;
  backendSharedSecret: string | null;
  adminUsername: string;
  adminPasswordHash: string;
  superAdminUsername: string;
  superAdminPasswordHash: string;
  emergencyAdminLoginEnabled: boolean;
  backendAuthLoginPath: string;
  backendAuthLogoutPath: string;
  backendAuthTimeoutMs: number;
  jwtSecret: string;
  jwtSecretSource: 'env' | 'file' | 'generated';
  jwtSecretFile: string | null;
  authTtlSeconds: number;
  adminCookieSecure: boolean;
  statusToken: string | null;
  corsOrigins: string[];
  corsAllowAll: boolean;
  corsStrict: boolean;
  rateLimitEnabled: boolean;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  adminRateLimitMax: number;
  loginRateLimitWindowMs: number;
  loginRateLimitMax: number;
  maxRequestBodyBytes: number;
  proxyHeaderTimeoutMs: number;
  proxyIdleTimeoutMs: number;
  retryMaxAttempts: number;
  retryMethods: string[];
  retryOnStatuses: number[];
  retryBackoffMs: number;
  healthCheckIntervalMs: number;
  healthCheckTimeoutMs: number;
  healthCheckFailureThreshold: number;
  healthCheckRecoveryThreshold: number;
  healthCheckConcurrency: number;
  healthCheckJitterMs: number;
  healthCheckAcceptedStatuses: string[];
  healthCheckRequireStatusField: boolean;
  circuitFailureThreshold: number;
  circuitOpenDurationMs: number;
  logLevel: string;
  requestLogBufferSize: number;
  errorLogBufferSize: number;
  auditLogBufferSize: number;
  metricsRetentionMs: number;
  stateFile: string | null;
  stateSaveDebounceMs: number;
  mongoUri: string | null;
  mongoDatabase: string;
  mongoRequired: boolean;
  mongoTimeoutMs: number;
  mongoAuditRetentionDays: number;
  adminUiDir: string;
  shutdownTimeoutMs: number;
  keepAliveTimeoutMs: number;
  headersTimeoutMs: number;
  agentMaxSockets: number;
  configWarnings: string[];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function boolFromEnv(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    const normalized = String(value).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
    return value;
  }, z.boolean());
}

function intFromEnv(defaultValue: number, min: number, max: number) {
  return z.coerce.number().int().min(min).max(max).default(defaultValue);
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: intFromEnv(10_000, 1, 65_535),
  INSTANCE_ID: z.string().trim().min(1).max(64).optional(),
  PUBLIC_BASE_URL: z.string().trim().optional(),
  // Render serves through Cloudflare + its own router. A numeric value of 3
  // is the tested chain for X-Forwarded-For on *.onrender.com; direct access
  // (local development) should set 0.
  TRUST_PROXY: intFromEnv(3, 0, 10),
  LB_STRATEGY: z.enum(STRATEGIES).default('ROUND_ROBIN'),
  BACKENDS_JSON: z.string().optional(),
  BACKEND_SHARED_SECRET: z.string().max(512).optional(),

  ADMIN_USERNAME: z.string().trim().min(3).max(64),
  ADMIN_PASSWORD_HASH: z.string().min(1),
  SUPER_ADMIN_USERNAME: z.string().trim().min(3).max(64),
  SUPER_ADMIN_PASSWORD_HASH: z.string().min(1),
  ADMIN_JWT_SECRET: z.string().max(512).optional(),
  ADMIN_JWT_SECRET_FILE: z.string().trim().optional(),
  ADMIN_JWT_TTL_SECONDS: intFromEnv(28_800, 300, 604_800),
  ADMIN_COOKIE_SECURE: z.string().optional(),
  // Emergency fallback only. Normal control-plane login is authenticated
  // against the existing backend fleet and accepts only ADMIN/SUPER_ADMIN.
  ADMIN_EMERGENCY_LOGIN: boolFromEnv(false),
  BACKEND_AUTH_LOGIN_PATH: z.string().trim().default('/api/v1/auth/login'),
  BACKEND_AUTH_LOGOUT_PATH: z.string().trim().default('/api/v1/auth/logout'),
  BACKEND_AUTH_TIMEOUT_MS: intFromEnv(15_000, 1_000, 60_000),
  // Optional and intentionally validated after parsing: an empty or weak
  // operational token must not prevent the gateway from booting. A weak token
  // is disabled (not accepted), and a warning is logged.
  LB_STATUS_TOKEN: z.string().max(512).optional(),

  CORS_ORIGINS: z.string().optional(),
  CORS_ALLOW_ALL: boolFromEnv(true),
  CORS_STRICT: boolFromEnv(true),

  RATE_LIMIT_ENABLED: boolFromEnv(true),
  RATE_LIMIT_WINDOW_MS: intFromEnv(60_000, 1_000, 3_600_000),
  RATE_LIMIT_MAX: intFromEnv(300, 1, 1_000_000),
  ADMIN_RATE_LIMIT_MAX: intFromEnv(120, 1, 100_000),
  LOGIN_RATE_LIMIT_WINDOW_MS: intFromEnv(900_000, 10_000, 86_400_000),
  LOGIN_RATE_LIMIT_MAX: intFromEnv(10, 1, 1_000),

  MAX_REQUEST_BODY_BYTES: intFromEnv(52_428_800, 1_024, 524_288_000),
  PROXY_TIMEOUT_MS: intFromEnv(30_000, 500, 300_000),
  PROXY_IDLE_TIMEOUT_MS: intFromEnv(30_000, 500, 300_000),
  RETRY_MAX_ATTEMPTS: intFromEnv(2, 0, 5),
  RETRY_METHODS: z.string().default('GET,HEAD'),
  RETRY_ON_STATUS: z.string().default('502,503,504'),
  RETRY_BACKOFF_MS: intFromEnv(50, 0, 5_000),

  HEALTH_CHECK_INTERVAL_MS: intFromEnv(10_000, 1_000, 300_000),
  HEALTH_CHECK_TIMEOUT_MS: intFromEnv(3_000, 100, 30_000),
  HEALTH_FAILURE_THRESHOLD: intFromEnv(3, 1, 20),
  HEALTH_RECOVERY_THRESHOLD: intFromEnv(2, 1, 20),
  HEALTH_CHECK_CONCURRENCY: intFromEnv(2, 1, 20),
  HEALTH_CHECK_JITTER_MS: intFromEnv(1_000, 0, 5_000),
  HEALTH_ACCEPTED_STATUSES: z.string().default('healthy'),
  HEALTH_REQUIRE_STATUS_FIELD: boolFromEnv(true),

  CIRCUIT_FAILURE_THRESHOLD: intFromEnv(5, 1, 50),
  CIRCUIT_OPEN_DURATION_MS: intFromEnv(30_000, 1_000, 600_000),

  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  REQUEST_LOG_BUFFER_SIZE: intFromEnv(500, 50, 5_000),
  ERROR_LOG_BUFFER_SIZE: intFromEnv(200, 20, 2_000),
  AUDIT_LOG_BUFFER_SIZE: intFromEnv(200, 20, 2_000),
  METRICS_RETENTION_MS: intFromEnv(3_600_000, 60_000, 21_600_000),

  STATE_FILE: z.string().trim().optional(),
  STATE_SAVE_DEBOUNCE_MS: intFromEnv(500, 0, 10_000),
  MONGODB_URI: z.string().trim().optional(),
  MONGODB_DB: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]+$/, 'MONGODB_DB must be a valid database name')
    .default('lccg_lb'),
  MONGODB_REQUIRED: boolFromEnv(false),
  MONGODB_TIMEOUT_MS: intFromEnv(5_000, 500, 30_000),
  MONGODB_AUDIT_RETENTION_DAYS: intFromEnv(90, 1, 3_650),
  ADMIN_UI_DIR: z.string().trim().default('admin/dist'),

  SHUTDOWN_TIMEOUT_MS: intFromEnv(25_000, 1_000, 120_000),
  KEEP_ALIVE_TIMEOUT_MS: intFromEnv(65_000, 1_000, 300_000),
  HEADERS_TIMEOUT_MS: intFromEnv(66_000, 1_000, 300_000),
  AGENT_MAX_SOCKETS: intFromEnv(512, 10, 10_000)
});

const backendSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/,
      'Backend id must be lowercase alphanumeric with . _ -'
    ),
  name: z.string().trim().min(1).max(64),
  url: z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    }, 'Backend URL must be a valid http(s) URL without credentials, query, or hash'),
  region: z.string().trim().min(1).max(48),
  healthPath: z
    .string()
    .trim()
    .default('/health')
    .refine(
      (value) => value.startsWith('/') && !value.includes('?') && !value.includes('#'),
      'Health path must start with / and must not contain a query or hash'
    ),
  weight: z.coerce.number().int().min(1).max(100).default(1),
  enabled: boolFromEnv(true)
});

function parseBooleanRaw(name: string, value: string | undefined): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  throw new ConfigError(`${name} must be true or false`);
}

function parseCsv(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined || value.trim() === '') return fallback;
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseStatusList(value: string | undefined): number[] {
  const parts = parseCsv(value, ['502', '503', '504']);
  const parsed = parts.map((part) => Number(part));
  if (parsed.some((status) => !Number.isInteger(status) || status < 500 || status > 599)) {
    throw new ConfigError('RETRY_ON_STATUS must contain only HTTP 5xx status codes');
  }
  return [...new Set(parsed)];
}

function hasWildcardCorsOrigin(value: string | undefined): boolean {
  return (value ?? '').split(',').some((part) => part.trim() === '*');
}

function explicitCorsOrigins(value: string | undefined): string | undefined {
  return value
    ?.split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '' && part !== '*')
    .join(',');
}

function parseCorsOrigins(value: string | undefined): string[] {
  if (!value || value.trim() === '') return [];
  const origins = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (part === '*') {
        throw new ConfigError(
          'CORS_ORIGINS cannot contain *. Configure an explicit origin allowlist.'
        );
      }
      let url: URL;
      try {
        url = new URL(part);
      } catch {
        throw new ConfigError(`Invalid CORS origin: ${part}`);
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new ConfigError(`CORS origin must use http or https: ${part}`);
      }
      if (url.username || url.password || url.search || url.hash) {
        throw new ConfigError(`CORS origin must not contain credentials, query, or hash: ${part}`);
      }
      if (url.pathname !== '/' && url.pathname !== '') {
        throw new ConfigError(`CORS origin must not contain a path: ${part}`);
      }
      return url.origin;
    });
  return [...new Set(origins)];
}

function parseMongoUri(value: string | undefined): string | null {
  if (!value || value.trim() === '') return null;
  const uri = value.trim();
  if (!/^mongodb(\+srv)?:\/\/[^/\s]+/i.test(uri)) {
    throw new ConfigError(
      'MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection string'
    );
  }
  return uri;
}

function parsePublicBaseUrl(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('PUBLIC_BASE_URL must be a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('PUBLIC_BASE_URL must use http or https');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError('PUBLIC_BASE_URL must not contain credentials, query, or hash');
  }
  return url.origin;
}

function isPlaceholderCredential(hash: string): boolean {
  return /REPLACE_WITH|CHANGE_ME|EXAMPLE_ONLY/i.test(hash);
}

function validateCredential(
  label: string,
  hash: string,
  placeholderCheck: boolean
): void {
  if (placeholderCheck && isPlaceholderCredential(hash)) {
    throw new ConfigError(
      `${label} still contains a placeholder. Generate a real value before starting.`
    );
  }
  if (!/^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/.test(hash)) {
    throw new ConfigError(
      `${label} must be a supported scrypt hash. Generate one with: npm run hash-password -- "your-password"`
    );
  }
}

function buildBackends(env: NodeJS.ProcessEnv, parsed: z.infer<typeof envSchema>): BackendConfig[] {
  let rawBackends: unknown;
  if (parsed.BACKENDS_JSON && parsed.BACKENDS_JSON.trim()) {
    try {
      rawBackends = JSON.parse(parsed.BACKENDS_JSON);
    } catch {
      throw new ConfigError('BACKENDS_JSON must be valid JSON');
    }
    if (!Array.isArray(rawBackends)) {
      throw new ConfigError('BACKENDS_JSON must be a JSON array');
    }
    // Migrate stale legacy fleet JSON to the new domestic fleet by position.
    rawBackends = rawBackends
      .map((entry, index) => {
        if (!entry || typeof entry !== 'object') return entry;
        const legacyUrl = isLegacyBackendUrl(
          typeof (entry as { url?: unknown }).url === 'string'
            ? (entry as { url: string }).url
            : undefined
        );
        if (!legacyUrl) return entry;
        const replacement = DEFAULT_BACKENDS[index];
        if (!replacement) return null;
        return { ...(entry as Record<string, unknown>), ...replacement };
      })
      .filter((entry) => entry !== null);
  } else {
    rawBackends = DEFAULT_BACKENDS.map((backend, index) => {
      const n = index + 1;
      const envUrl = env[`BACKEND_${n}_URL`]?.trim();
      const envId = env[`BACKEND_${n}_ID`]?.trim();
      const legacyUrl = isLegacyBackendUrl(envUrl);
      const legacyLabels =
        legacyUrl || Boolean(envId && LEGACY_BACKEND_IDS.has(envId.toLowerCase()));
      return {
        ...backend,
        id: legacyLabels ? backend.id : envId || backend.id,
        name: legacyLabels
          ? backend.name
          : env[`BACKEND_${n}_NAME`]?.trim() || backend.name,
        region: legacyLabels
          ? backend.region
          : env[`BACKEND_${n}_REGION`]?.trim() || backend.region,
        url: legacyUrl ? backend.url : envUrl || backend.url,
        healthPath: env[`BACKEND_${n}_HEALTH_PATH`]?.trim() || '/health',
        weight: env[`BACKEND_${n}_WEIGHT`]?.trim() || '1',
        enabled: env[`BACKEND_${n}_ENABLED`]?.trim() || 'true'
      };
    });
  }

  const result = z.array(backendSchema).min(1).max(50).safeParse(rawBackends);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'backends'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid backend configuration: ${details}`);
  }

  const seen = new Set<string>();
  for (const backend of result.data) {
    if (seen.has(backend.id)) {
      throw new ConfigError(`Duplicate backend id: ${backend.id}`);
    }
    seen.add(backend.id);
    backend.url = new URL(backend.url).origin + new URL(backend.url).pathname.replace(/\/$/, '');
  }
  return result.data;
}

function resolveJwtSecret(
  rawSecret: string | undefined,
  explicitFile: string | undefined,
  stateFile: string | undefined
): {
  secret: string;
  source: 'env' | 'file' | 'generated';
  file: string | null;
  warning: string | null;
} {
  const raw = rawSecret?.trim() ?? '';
  const placeholder = /REPLACE_WITH|CHANGE_ME|EXAMPLE_ONLY/i.test(raw);

  if (raw && !placeholder) {
    if (raw.length < 32) {
      throw new ConfigError(
        'ADMIN_JWT_SECRET must contain at least 32 characters. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
      );
    }
    return { secret: raw, source: 'env', file: null, warning: null };
  }

  const baseDir = stateFile ? dirname(resolve(stateFile)) : resolve('./data');
  const file = explicitFile ? resolve(explicitFile) : join(baseDir, 'admin-jwt-secret');
  const fileWarning = `ADMIN_JWT_SECRET is missing or a placeholder. Using a persistent generated secret at ${file}. Set ADMIN_JWT_SECRET explicitly to control rotation.`;

  if (existsSync(file)) {
    try {
      const existing = readFileSync(file, 'utf8').trim();
      if (
        existing.length >= 32 &&
        !/REPLACE_WITH|CHANGE_ME|EXAMPLE_ONLY/i.test(existing)
      ) {
        return {
          secret: existing,
          source: 'file',
          file,
          warning: fileWarning
        };
      }
    } catch {
      // Fall through and regenerate a readable secret file.
    }
  }

  const secret = randomBytes(48).toString('hex');
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tempFile = `${file}.${process.pid}.tmp`;
    writeFileSync(tempFile, `${secret}\n`, {
      encoding: 'utf8',
      mode: 0o600
    });
    renameSync(tempFile, file);
  } catch (error) {
    throw new ConfigError(
      `ADMIN_JWT_SECRET is missing or a placeholder, and a persistent secret file could not be written at ${file}. Set ADMIN_JWT_SECRET explicitly. ${
        error instanceof Error ? error.message : ''
      }`.trim()
    );
  }

  return { secret, source: 'generated', file, warning: fileWarning };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`Invalid environment configuration. ${details}`);
  }
  const data = parsed.data;

  const jwt = resolveJwtSecret(
    data.ADMIN_JWT_SECRET,
    data.ADMIN_JWT_SECRET_FILE,
    data.STATE_FILE
  );
  // Local admin credentials are only used by the opt-in emergency break-glass
  // login. When emergency login is disabled (the production default), normal
  // login is delegated to the backend fleet, so an unset/placeholder local
  // hash must not block deployment.
  if (data.ADMIN_EMERGENCY_LOGIN) {
    validateCredential('ADMIN_PASSWORD_HASH', data.ADMIN_PASSWORD_HASH, true);
    validateCredential('SUPER_ADMIN_PASSWORD_HASH', data.SUPER_ADMIN_PASSWORD_HASH, true);
  }

  if (data.ADMIN_USERNAME.toLowerCase() === data.SUPER_ADMIN_USERNAME.toLowerCase()) {
    throw new ConfigError('ADMIN_USERNAME and SUPER_ADMIN_USERNAME must be different');
  }

  const retryMethods = [...new Set(parseCsv(data.RETRY_METHODS, ['GET', 'HEAD']).map((m) => m.toUpperCase()))];
  const unsafeRetryMethods = retryMethods.filter((method) => method !== 'GET' && method !== 'HEAD');
  if (unsafeRetryMethods.length > 0) {
    throw new ConfigError(
      'RETRY_METHODS may only contain GET and HEAD. Unsafe methods are never retried automatically.'
    );
  }

  const acceptedStatuses = [...new Set(parseCsv(data.HEALTH_ACCEPTED_STATUSES, ['healthy']).map((s) => s.toLowerCase()))];
  if (acceptedStatuses.length === 0) {
    throw new ConfigError('HEALTH_ACCEPTED_STATUSES must not be empty');
  }

  const backends = buildBackends(env, data);
  const adminCookieSecure =
    parseBooleanRaw('ADMIN_COOKIE_SECURE', data.ADMIN_COOKIE_SECURE) ??
    data.NODE_ENV === 'production';
  const instanceId = (data.INSTANCE_ID || `lccg-lb-${hostname().split('.')[0] || 'node'}`)
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .slice(0, 64);

  const rawStatusToken = data.LB_STATUS_TOKEN?.trim() ?? '';
  const statusToken = rawStatusToken.length >= 24 ? rawStatusToken : null;
  const configWarnings: string[] = [];
  if (jwt.warning) configWarnings.push(jwt.warning);
  if (
    !data.ADMIN_EMERGENCY_LOGIN &&
    (isPlaceholderCredential(data.ADMIN_PASSWORD_HASH) ||
      isPlaceholderCredential(data.SUPER_ADMIN_PASSWORD_HASH))
  ) {
    configWarnings.push(
      'Local ADMIN_PASSWORD_HASH/SUPER_ADMIN_PASSWORD_HASH placeholders are ignored because ADMIN_EMERGENCY_LOGIN=false. Set real scrypt hashes before enabling emergency login.'
    );
  }
  if (rawStatusToken && rawStatusToken.length < 24) {
    configWarnings.push(
      'LB_STATUS_TOKEN is shorter than 24 characters and has been disabled. Set a 32+ byte random status token, or leave it empty to require admin auth for /lb/status.'
    );
  }

  // Every domestic Render backend reports "degraded" when its optional Redis
  // add-on is absent while MongoDB is up. Without accepting degraded, a strict
  // "healthy"-only deployment would mark the whole fleet unhealthy. This only
  // applies when every configured backend is one of the domestic hosts, so the
  // test suite and custom fleets keep their explicit strict behaviour.
  const domesticFleetOnly =
    backends.length > 0 &&
    backends.every((backend) => {
      try {
        return DOMESTIC_BACKEND_HOSTS.has(new URL(backend.url).hostname.toLowerCase());
      } catch {
        return false;
      }
    });
  if (
    domesticFleetOnly &&
    acceptedStatuses.length === 1 &&
    acceptedStatuses[0] === 'healthy'
  ) {
    acceptedStatuses.push('degraded');
    configWarnings.push(
      'Domestic API backends report degraded when optional Redis is unavailable; accepting healthy,degraded for this fleet.'
    );
  }

  return {
    nodeEnv: data.NODE_ENV,
    isProduction: data.NODE_ENV === 'production',
    version: GATEWAY_VERSION,
    port: data.PORT,
    instanceId,
    publicBaseUrl: parsePublicBaseUrl(data.PUBLIC_BASE_URL),
    trustProxy: data.TRUST_PROXY,
    backends,
    routingStrategy: data.LB_STRATEGY,
    backendSharedSecret:
      data.BACKEND_SHARED_SECRET && data.BACKEND_SHARED_SECRET.trim()
        ? data.BACKEND_SHARED_SECRET.trim()
        : null,
    adminUsername: data.ADMIN_USERNAME,
    adminPasswordHash: data.ADMIN_PASSWORD_HASH,
    superAdminUsername: data.SUPER_ADMIN_USERNAME,
    superAdminPasswordHash: data.SUPER_ADMIN_PASSWORD_HASH,
    emergencyAdminLoginEnabled: data.ADMIN_EMERGENCY_LOGIN,
    backendAuthLoginPath: data.BACKEND_AUTH_LOGIN_PATH.startsWith('/')
      ? data.BACKEND_AUTH_LOGIN_PATH
      : `/${data.BACKEND_AUTH_LOGIN_PATH}`,
    backendAuthLogoutPath: data.BACKEND_AUTH_LOGOUT_PATH.startsWith('/')
      ? data.BACKEND_AUTH_LOGOUT_PATH
      : `/${data.BACKEND_AUTH_LOGOUT_PATH}`,
    backendAuthTimeoutMs: data.BACKEND_AUTH_TIMEOUT_MS,
    jwtSecret: jwt.secret,
    jwtSecretSource: jwt.source,
    jwtSecretFile: jwt.file,
    authTtlSeconds: data.ADMIN_JWT_TTL_SECONDS,
    adminCookieSecure,
    statusToken,
    corsOrigins: [
      ...new Set([
        ...DEFAULT_CORS_ORIGINS,
        ...parseCorsOrigins(explicitCorsOrigins(data.CORS_ORIGINS))
      ])
    ],
    corsAllowAll: data.CORS_ALLOW_ALL || hasWildcardCorsOrigin(data.CORS_ORIGINS),
    corsStrict: data.CORS_STRICT,
    rateLimitEnabled: data.RATE_LIMIT_ENABLED,
    rateLimitWindowMs: data.RATE_LIMIT_WINDOW_MS,
    rateLimitMax: data.RATE_LIMIT_MAX,
    adminRateLimitMax: data.ADMIN_RATE_LIMIT_MAX,
    loginRateLimitWindowMs: data.LOGIN_RATE_LIMIT_WINDOW_MS,
    loginRateLimitMax: data.LOGIN_RATE_LIMIT_MAX,
    maxRequestBodyBytes: data.MAX_REQUEST_BODY_BYTES,
    proxyHeaderTimeoutMs: data.PROXY_TIMEOUT_MS,
    proxyIdleTimeoutMs: data.PROXY_IDLE_TIMEOUT_MS,
    retryMaxAttempts: data.RETRY_MAX_ATTEMPTS,
    retryMethods,
    retryOnStatuses: parseStatusList(data.RETRY_ON_STATUS),
    retryBackoffMs: data.RETRY_BACKOFF_MS,
    healthCheckIntervalMs: data.HEALTH_CHECK_INTERVAL_MS,
    healthCheckTimeoutMs: data.HEALTH_CHECK_TIMEOUT_MS,
    healthCheckFailureThreshold: data.HEALTH_FAILURE_THRESHOLD,
    healthCheckRecoveryThreshold: data.HEALTH_RECOVERY_THRESHOLD,
    healthCheckConcurrency: data.HEALTH_CHECK_CONCURRENCY,
    healthCheckJitterMs: data.HEALTH_CHECK_JITTER_MS,
    healthCheckAcceptedStatuses: acceptedStatuses,
    healthCheckRequireStatusField: data.HEALTH_REQUIRE_STATUS_FIELD,
    circuitFailureThreshold: data.CIRCUIT_FAILURE_THRESHOLD,
    circuitOpenDurationMs: data.CIRCUIT_OPEN_DURATION_MS,
    logLevel: data.LOG_LEVEL,
    requestLogBufferSize: data.REQUEST_LOG_BUFFER_SIZE,
    errorLogBufferSize: data.ERROR_LOG_BUFFER_SIZE,
    auditLogBufferSize: data.AUDIT_LOG_BUFFER_SIZE,
    metricsRetentionMs: data.METRICS_RETENTION_MS,
    stateFile: data.STATE_FILE?.trim() || null,
    stateSaveDebounceMs: data.STATE_SAVE_DEBOUNCE_MS,
    mongoUri: parseMongoUri(data.MONGODB_URI),
    mongoDatabase: data.MONGODB_DB,
    mongoRequired: data.MONGODB_REQUIRED,
    mongoTimeoutMs: data.MONGODB_TIMEOUT_MS,
    mongoAuditRetentionDays: data.MONGODB_AUDIT_RETENTION_DAYS,
    adminUiDir: data.ADMIN_UI_DIR,
    shutdownTimeoutMs: data.SHUTDOWN_TIMEOUT_MS,
    keepAliveTimeoutMs: data.KEEP_ALIVE_TIMEOUT_MS,
    headersTimeoutMs: data.HEADERS_TIMEOUT_MS,
    agentMaxSockets: data.AGENT_MAX_SOCKETS,
    configWarnings
  };
}

export function createAdminConfigView(
  config: Config,
  strategy: LoadBalancingStrategy,
  mongoStatus?: import('./types.js').MongoPersistenceStatus
): import('./types.js').AdminConfigView {
  return {
    routingStrategy: strategy,
    health: {
      intervalMs: config.healthCheckIntervalMs,
      timeoutMs: config.healthCheckTimeoutMs,
      failureThreshold: config.healthCheckFailureThreshold,
      recoveryThreshold: config.healthCheckRecoveryThreshold,
      acceptedStatuses: config.healthCheckAcceptedStatuses
    },
    retry: {
      maxAttempts: config.retryMaxAttempts,
      methods: config.retryMethods,
      onStatuses: config.retryOnStatuses,
      backoffMs: config.retryBackoffMs
    },
    limits: {
      maxRequestBodyBytes: config.maxRequestBodyBytes,
      proxyHeaderTimeoutMs: config.proxyHeaderTimeoutMs,
      proxyIdleTimeoutMs: config.proxyIdleTimeoutMs,
      rateLimitWindowMs: config.rateLimitWindowMs,
      rateLimitMax: config.rateLimitMax,
      adminRateLimitMax: config.adminRateLimitMax,
      loginRateLimitMax: config.loginRateLimitMax
    },
    security: {
      corsOriginCount: config.corsOrigins.length,
      corsStrict: config.corsStrict,
      cookieSecure: config.adminCookieSecure,
      authTtlSeconds: config.authTtlSeconds,
      statusTokenEnabled: Boolean(config.statusToken),
      backendSharedSecretEnabled: Boolean(config.backendSharedSecret),
      trustProxy: config.trustProxy,
      backendAdminLogin: true,
      emergencyAdminLoginEnabled: config.emergencyAdminLoginEnabled
    },
    persistence: {
      enabled: Boolean(config.stateFile || config.mongoUri),
      file: config.stateFile,
      mongo: mongoStatus ?? {
        configured: Boolean(config.mongoUri),
        connected: false,
        database: config.mongoUri ? config.mongoDatabase : null,
        required: config.mongoRequired,
        error: null
      },
      auditRetentionDays: config.mongoAuditRetentionDays
    },
    adminUiEnabled: Boolean(config.adminUiDir)
  };
}
