import type { BackendConfig, BackendSnapshot, HealthStatus } from '../types.js';
import { CircuitBreaker } from './circuit-breaker.js';

export interface RegistryOptions {
  circuitFailureThreshold: number;
  circuitOpenDurationMs: number;
  healthFailureThreshold: number;
  healthRecoveryThreshold: number;
}

export interface HealthTransition {
  from: HealthStatus;
  to: HealthStatus;
}

export class BackendRuntime {
  readonly circuit: CircuitBreaker;
  enabled: boolean;
  weight: number;
  healthStatus: HealthStatus = 'unknown';
  consecutiveHealthFailures = 0;
  consecutiveHealthSuccesses = 0;
  lastHealthCheckAt: number | null = null;
  lastHealthCheckError: string | null = null;
  lastHealthLatencyMs: number | null = null;
  healthCheckSuccessCount = 0;
  healthCheckFailureCount = 0;
  avgResponseTimeMs = 0;
  requestCount = 0;
  successCount = 0;
  failureCount = 0;
  activeConnections = 0;
  lastSelectedAt: number | null = null;
  lastFailureAt: number | null = null;

  constructor(
    readonly config: BackendConfig,
    private readonly options: RegistryOptions
  ) {
    this.enabled = config.enabled;
    this.weight = config.weight;
    this.circuit = new CircuitBreaker({
      failureThreshold: options.circuitFailureThreshold,
      openDurationMs: options.circuitOpenDurationMs
    });
  }

  canServe(now = Date.now()): boolean {
    return (
      this.enabled &&
      this.healthStatus === 'healthy' &&
      this.circuit.isEligible(now)
    );
  }

  acquire(now = Date.now()): boolean {
    if (!this.canServe(now)) return false;
    this.circuit.claimProbe(now);
    this.activeConnections += 1;
    this.requestCount += 1;
    this.lastSelectedAt = now;
    return true;
  }

  release(abortedProbe = false): void {
    this.activeConnections = Math.max(0, this.activeConnections - 1);
    if (abortedProbe) this.circuit.abortProbe();
  }

  recordRequestSuccess(durationMs: number): void {
    this.successCount += 1;
    const sample = Math.max(0, durationMs);
    this.avgResponseTimeMs =
      this.avgResponseTimeMs === 0
        ? sample
        : this.avgResponseTimeMs * 0.8 + sample * 0.2;
    this.circuit.recordSuccess();
  }

  recordRequestFailure(durationMs: number): void {
    this.failureCount += 1;
    this.lastFailureAt = Date.now();
    // Failed attempts are still useful latency samples but weighted less than
    // successful requests. Health-check latency remains separate.
    const sample = Math.max(0, durationMs);
    this.avgResponseTimeMs =
      this.avgResponseTimeMs === 0
        ? sample
        : this.avgResponseTimeMs * 0.9 + sample * 0.1;
    this.circuit.recordFailure();
  }

  recordHealthSuccess(latencyMs: number, now = Date.now()): HealthTransition | null {
    const previous = this.healthStatus;
    this.healthCheckSuccessCount += 1;
    this.consecutiveHealthSuccesses += 1;
    this.consecutiveHealthFailures = 0;
    this.lastHealthCheckAt = now;
    this.lastHealthCheckError = null;
    this.lastHealthLatencyMs = Math.max(0, Math.round(latencyMs));

    if (this.healthStatus === 'healthy') return null;
    const requiredSuccesses =
      this.healthStatus === 'unhealthy'
        ? this.options.healthRecoveryThreshold
        : 1;
    if (this.consecutiveHealthSuccesses < requiredSuccesses) return null;

    this.healthStatus = 'healthy';
    this.circuit.forceClose(now);
    return { from: previous, to: 'healthy' };
  }

  recordHealthFailure(
    errorMessage: string,
    latencyMs: number,
    now = Date.now()
  ): HealthTransition | null {
    const previous = this.healthStatus;
    this.healthCheckFailureCount += 1;
    this.consecutiveHealthFailures += 1;
    this.consecutiveHealthSuccesses = 0;
    this.lastHealthCheckAt = now;
    this.lastHealthCheckError = errorMessage.slice(0, 300);
    this.lastHealthLatencyMs = Math.max(0, Math.round(latencyMs));

    if (
      this.healthStatus !== 'unhealthy' &&
      this.consecutiveHealthFailures >= this.options.healthFailureThreshold
    ) {
      this.healthStatus = 'unhealthy';
      this.circuit.forceOpen(now);
      return { from: previous, to: 'unhealthy' };
    }
    return null;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  setWeight(weight: number): void {
    this.weight = weight;
  }

  snapshot(): BackendSnapshot {
    return {
      id: this.config.id,
      name: this.config.name,
      region: this.config.region,
      host: new URL(this.config.url).host,
      enabled: this.enabled,
      weight: this.weight,
      health: this.healthStatus,
      circuit: this.circuit.currentState,
      circuitDetails: this.circuit.snapshot(),
      responseTimeMs: Math.round(this.avgResponseTimeMs * 100) / 100,
      healthLatencyMs: this.lastHealthLatencyMs,
      requestCount: this.requestCount,
      successCount: this.successCount,
      failureCount: this.failureCount,
      successRate:
        this.requestCount > 0
          ? Math.round((this.successCount / this.requestCount) * 10_000) / 10_000
          : 0,
      activeConnections: this.activeConnections,
      lastHealthCheckAt: this.lastHealthCheckAt
        ? new Date(this.lastHealthCheckAt).toISOString()
        : null,
      lastHealthCheckError: this.lastHealthCheckError,
      lastSelectedAt: this.lastSelectedAt
        ? new Date(this.lastSelectedAt).toISOString()
        : null,
      lastFailureAt: this.lastFailureAt
        ? new Date(this.lastFailureAt).toISOString()
        : null,
      healthCheckSuccessCount: this.healthCheckSuccessCount,
      healthCheckFailureCount: this.healthCheckFailureCount
    };
  }
}

export class BackendRegistry {
  private readonly backends: BackendRuntime[];

  constructor(
    configs: BackendConfig[],
    options: RegistryOptions,
    overrides: Record<string, { enabled?: boolean; weight?: number }> = {}
  ) {
    this.backends = configs.map((config) => {
      const runtime = new BackendRuntime(config, options);
      const override = overrides[config.id];
      if (override) {
        if (typeof override.enabled === 'boolean') runtime.enabled = override.enabled;
        if (typeof override.weight === 'number') runtime.weight = override.weight;
      }
      return runtime;
    });
  }

  all(): readonly BackendRuntime[] {
    return this.backends;
  }

  get(id: string): BackendRuntime | undefined {
    return this.backends.find((backend) => backend.config.id === id);
  }

  snapshots(): BackendSnapshot[] {
    return this.backends.map((backend) => backend.snapshot());
  }

  setEnabled(id: string, enabled: boolean): BackendRuntime | undefined {
    const backend = this.get(id);
    if (!backend) return undefined;
    backend.setEnabled(enabled);
    return backend;
  }

  setWeight(id: string, weight: number): BackendRuntime | undefined {
    const backend = this.get(id);
    if (!backend) return undefined;
    backend.setWeight(weight);
    return backend;
  }

  get healthyCount(): number {
    return this.backends.filter(
      (backend) => backend.enabled && backend.healthStatus === 'healthy'
    ).length;
  }

  get readyCount(): number {
    return this.backends.filter(
      (backend) =>
        backend.enabled &&
        backend.healthStatus === 'healthy' &&
        backend.circuit.isEligible()
    ).length;
  }

  get enabledCount(): number {
    return this.backends.filter((backend) => backend.enabled).length;
  }

  get totalCount(): number {
    return this.backends.length;
  }
}
