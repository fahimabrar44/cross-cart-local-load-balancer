export type LoadBalancingStrategy =
  | 'ROUND_ROBIN'
  | 'WEIGHTED_ROUND_ROBIN'
  | 'LEAST_CONNECTIONS';

export type HealthStatus = 'unknown' | 'healthy' | 'unhealthy';
export type CircuitState = 'closed' | 'open' | 'half_open';
export type AdminRole = 'admin' | 'superadmin';
export type RequestOutcome = 'success' | 'client_error' | 'server_error' | 'aborted';

export interface BackendConfig {
  id: string;
  name: string;
  url: string;
  region: string;
  healthPath: string;
  weight: number;
  enabled: boolean;
}

export interface CircuitSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
  nextProbeAt: string | null;
  lastTransitionAt: string | null;
}

export interface BackendSnapshot {
  id: string;
  name: string;
  region: string;
  host: string;
  enabled: boolean;
  weight: number;
  health: HealthStatus;
  circuit: CircuitState;
  circuitDetails: CircuitSnapshot;
  responseTimeMs: number;
  healthLatencyMs: number | null;
  requestCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  activeConnections: number;
  lastHealthCheckAt: string | null;
  lastHealthCheckError: string | null;
  lastSelectedAt: string | null;
  lastFailureAt: string | null;
  healthCheckSuccessCount: number;
  healthCheckFailureCount: number;
}

export interface RequestLogEntry {
  requestId: string;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  backendId: string | null;
  backendName: string | null;
  region: string | null;
  outcome: RequestOutcome;
  errorCode: string | null;
}

export interface ErrorLogEntry {
  requestId: string;
  timestamp: string;
  backendId: string | null;
  phase: 'attempt' | 'final' | 'health' | 'gateway';
  code: string;
  message: string;
  method: string | null;
  path: string | null;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  role: AdminRole | 'unknown';
  action: string;
  target: string | null;
  outcome: 'success' | 'denied' | 'failure';
  requestId: string;
  details: Record<string, string | number | boolean | null>;
}

export interface AdminIdentity {
  username: string;
  name: string;
  role: AdminRole;
  authSource: AdminAuthSource;
  backendId: string | null;
  backendName: string | null;
  region: string | null;
  backendRole: string | null;
  expiresAt: string;
  tokenVersion: number;
  csrfToken: string;
  authMode: 'cookie' | 'bearer';
}

export interface GatewayState {
  version: 1;
  routingStrategy: LoadBalancingStrategy;
  backendOverrides: Record<string, { enabled?: boolean; weight?: number }>;
  tokenVersion: number;
  maintenance: {
    enabled: boolean;
    message: string;
  };
  updatedAt: string;
}

export interface SeriesPoint {
  t: number;
  total: number;
  success: number;
  clientErrors: number;
  serverErrors: number;
  aborted: number;
  avgLatencyMs: number;
  errorRate: number;
}

export interface BackendTraffic {
  id: string;
  name: string;
  region: string;
  count: number;
  success: number;
  errors: number;
  avgLatencyMs: number;
  successRate: number;
}

export interface RegionTraffic {
  region: string;
  count: number;
}

export interface MetricsWindow {
  from: number;
  to: number;
  bucketSec: number;
  series: SeriesPoint[];
  trafficByBackend: BackendTraffic[];
  trafficByRegion: RegionTraffic[];
  totals: {
    requests: number;
    success: number;
    clientErrors: number;
    serverErrors: number;
    aborted: number;
    errorRate: number;
    avgLatencyMs: number;
  };
}

export interface GatewaySummary {
  totalRequests: number;
  requestsPerMinute: number;
  activeBackends: number;
  unhealthyBackends: number;
  unknownBackends: number;
  enabledBackends: number;
  totalBackends: number;
  averageResponseTimeMs: number;
  errorRate: number;
  successfulRequests: number;
  failedRequests: number;
  clientErrors: number;
  serverErrors: number;
  abortedRequests: number;
  uptimeSeconds: number;
}

export type AdminAuthSource = 'backend' | 'emergency';

export interface BackendAdminInfo {
  backendId: string;
  backendName: string;
  region: string;
  backendRole: string;
}

export interface AdminConfigView {
  routingStrategy: LoadBalancingStrategy;
  health: {
    intervalMs: number;
    timeoutMs: number;
    failureThreshold: number;
    recoveryThreshold: number;
    acceptedStatuses: string[];
  };
  retry: {
    maxAttempts: number;
    methods: string[];
    onStatuses: number[];
    backoffMs: number;
  };
  limits: {
    maxRequestBodyBytes: number;
    proxyHeaderTimeoutMs: number;
    proxyIdleTimeoutMs: number;
    rateLimitWindowMs: number;
    rateLimitMax: number;
    adminRateLimitMax: number;
    loginRateLimitMax: number;
  };
  security: {
    corsOriginCount: number;
    corsStrict: boolean;
    cookieSecure: boolean;
    authTtlSeconds: number;
    statusTokenEnabled: boolean;
    backendSharedSecretEnabled: boolean;
    trustProxy: number;
    backendAdminLogin: boolean;
    emergencyAdminLoginEnabled: boolean;
  };
  persistence: {
    enabled: boolean;
    file: string | null;
    mongo: MongoPersistenceStatus;
    auditRetentionDays: number;
  };
  adminUiEnabled: boolean;
}

export interface MongoPersistenceStatus {
  configured: boolean;
  connected: boolean;
  database: string | null;
  required: boolean;
  error: string | null;
}
