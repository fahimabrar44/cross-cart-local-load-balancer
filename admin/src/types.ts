export type AdminRole = 'admin' | 'superadmin';
export type HealthStatus = 'unknown' | 'healthy' | 'unhealthy';
export type CircuitState = 'closed' | 'open' | 'half_open';
export type RequestOutcome = 'success' | 'client_error' | 'server_error' | 'aborted';
export type Strategy =
  | 'ROUND_ROBIN'
  | 'WEIGHTED_ROUND_ROBIN'
  | 'LEAST_CONNECTIONS';

export interface User {
  username: string;
  name?: string;
  role: AdminRole;
  authSource?: 'backend' | 'emergency';
  backendId?: string | null;
  backendName?: string | null;
  region?: string | null;
  backendRole?: string | null;
  expiresAt: string;
}

export interface Capabilities {
  canManageBackends: boolean;
  canManageRouting: boolean;
  canViewLogs: boolean;
  canViewAudit: boolean;
  canManageMaintenance: boolean;
  canRevokeSessions: boolean;
}

export interface MaintenanceState {
  enabled: boolean;
  message: string;
}

export interface InstanceInfo {
  id: string;
  version: string;
  startedAt: string;
  uptimeSeconds: number;
  strategy: Strategy;
  maintenance: MaintenanceState;
}

export interface AuthMe {
  user: User;
  capabilities: Capabilities;
  csrfToken: string;
  authMode: 'cookie' | 'bearer';
  instance: {
    id: string;
    version: string;
    strategy: Strategy;
    maintenance: MaintenanceState;
  };
}

export interface LoginResponse {
  user: User;
  capabilities: Capabilities;
  csrfToken: string;
  instanceId: string;
  accessToken?: string;
}

export interface AuthConfig {
  backendLogin: boolean;
  emergencyLoginEnabled: boolean;
  totalBackends: number;
  healthyBackends: number;
  instanceId: string;
  version: string;
}

export interface CircuitSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
  nextProbeAt: string | null;
  lastTransitionAt: string | null;
}

export interface Backend {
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

export interface RequestLog {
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

export interface ErrorLog {
  requestId: string;
  timestamp: string;
  backendId: string | null;
  phase: 'attempt' | 'final' | 'health' | 'gateway';
  code: string;
  message: string;
  method: string | null;
  path: string | null;
}

export interface AuditLog {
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

export interface OverviewSummary {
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

export interface Overview {
  generatedAt: string;
  instance: InstanceInfo;
  summary: OverviewSummary;
  series: SeriesPoint[];
  trafficByBackend: BackendTraffic[];
  trafficByRegion: RegionTraffic[];
  backends: Backend[];
  recentRequests: RequestLog[];
  lastHealthSweep: string | null;
}

export interface BackendsResponse {
  generatedAt: string;
  backends: Backend[];
}

export interface LogsResponse {
  items: RequestLog[];
  filter: {
    limit: number;
    outcome?: RequestOutcome;
    backendId?: string;
    method?: string;
    statusClass?: '2xx' | '3xx' | '4xx' | '5xx' | 'aborted';
  };
  capacity: number;
}

export interface ErrorsResponse {
  items: ErrorLog[];
  capacity: number;
}

export interface RoutingResponse {
  strategy: Strategy;
  available: Strategy[];
}

export interface AdminConfig {
  routingStrategy: Strategy;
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
    mongo: {
      configured: boolean;
      connected: boolean;
      database: string | null;
      required: boolean;
      error: string | null;
    };
    auditRetentionDays: number;
  };
  adminUiEnabled: boolean;
  maintenance: MaintenanceState;
  instance: {
    id: string;
    version: string;
    nodeVersion: string;
    backendCount: number;
    regions: string[];
  };
}

export interface AuditResponse {
  items: AuditLog[];
  capacity: number;
  durable?: boolean;
}
