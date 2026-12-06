import http, { type Agent as HttpAgent } from 'node:http';
import https, { type Agent as HttpsAgent } from 'node:https';
import { randomUUID } from 'node:crypto';
import type { Config } from '../config.js';
import type { BackendSnapshot } from '../types.js';
import type { BackendRegistry, BackendRuntime } from './registry.js';
import type { RequestLogStore } from './log-store.js';
import type { Logger } from '../logger.js';
import { runWithConcurrency } from '../utils/async.js';
import { probeBackendHealth } from './health-probe.js';

export type HealthCheckReason = 'startup' | 'interval' | 'manual' | 'enable' | 'recovery';

export class HealthMonitor {
  private readonly httpAgent: HttpAgent;
  private readonly httpsAgent: HttpsAgent;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private started = false;
  private sweepPromise: Promise<BackendSnapshot[]> | null = null;
  private readonly inFlightChecks = new Map<string, Promise<BackendSnapshot>>();
  private lastSweepAt: string | null = null;

  constructor(
    private readonly config: Config,
    private readonly registry: BackendRegistry,
    private readonly logStore: RequestLogStore,
    private readonly logger: Logger,
    private readonly onSnapshot?: (snapshot: BackendSnapshot) => void
  ) {
    this.httpAgent = new http.Agent({
      keepAlive: true,
      maxSockets: Math.max(2, config.healthCheckConcurrency * 2),
      timeout: config.healthCheckTimeoutMs
    });
    this.httpsAgent = new https.Agent({
      keepAlive: true,
      maxSockets: Math.max(2, config.healthCheckConcurrency * 2),
      timeout: config.healthCheckTimeoutMs
    });
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    void this.checkAll('startup').catch((error: unknown) => {
      this.logger.error(
        { error: error instanceof Error ? error.message : 'unknown error' },
        'health_startup_sweep_failed'
      );
    });
    this.scheduleNext();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.sweepPromise) {
      await this.sweepPromise.catch(() => undefined);
    }
    await Promise.allSettled([...this.inFlightChecks.values()]);
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }

  get lastSweep(): string | null {
    return this.lastSweepAt;
  }

  async checkAll(reason: HealthCheckReason = 'manual'): Promise<BackendSnapshot[]> {
    if (this.stopped) return this.registry.snapshots();
    if (this.sweepPromise) return this.sweepPromise;

    const enabled = this.registry.all().filter((backend) => backend.enabled);
    this.sweepPromise = runWithConcurrency(
      enabled,
      this.config.healthCheckConcurrency,
      async (backend) => this.checkBackend(backend, reason)
    )
      .then((snapshots) => {
        this.lastSweepAt = new Date().toISOString();
        return snapshots;
      })
      .finally(() => {
        this.sweepPromise = null;
      });

    return this.sweepPromise;
  }

  async checkOne(id: string, reason: HealthCheckReason = 'manual'): Promise<BackendSnapshot | null> {
    const backend = this.registry.get(id);
    if (!backend) return null;
    return this.checkBackend(backend, reason);
  }

  private async checkBackend(
    backend: BackendRuntime,
    reason: HealthCheckReason
  ): Promise<BackendSnapshot> {
    if (this.stopped) return backend.snapshot();
    const existing = this.inFlightChecks.get(backend.config.id);
    if (existing) return existing;

    const promise = this.executeCheck(backend, reason).finally(() => {
      this.inFlightChecks.delete(backend.config.id);
    });
    this.inFlightChecks.set(backend.config.id, promise);
    return promise;
  }

  private async executeCheck(
    backend: BackendRuntime,
    reason: HealthCheckReason
  ): Promise<BackendSnapshot> {
    const result = await probeBackendHealth(backend.config, {
      timeoutMs: this.config.healthCheckTimeoutMs,
      acceptedStatuses: this.config.healthCheckAcceptedStatuses,
      requireStatusField: this.config.healthCheckRequireStatusField,
      sharedSecret: this.config.backendSharedSecret,
      instanceId: this.config.instanceId,
      httpAgent: this.httpAgent,
      httpsAgent: this.httpsAgent
    });

    if (result.ok) {
      const transition = backend.recordHealthSuccess(result.latencyMs);
      if (transition) {
        this.logger.info(
          {
            backendId: backend.config.id,
            region: backend.config.region,
            from: transition.from,
            to: transition.to,
            status: result.reportedStatus,
            latencyMs: result.latencyMs,
            reason
          },
          'backend_health_recovered'
        );
      } else {
        this.logger.debug(
          {
            backendId: backend.config.id,
            status: result.reportedStatus,
            latencyMs: result.latencyMs,
            reason
          },
          'backend_health_check_ok'
        );
      }
      return this.emit(backend);
    }

    const transition = backend.recordHealthFailure(
      result.detail ?? result.errorCode ?? 'Health check failed',
      result.latencyMs
    );
    const errorCode = result.errorCode ?? 'health_check_failed';
    this.logStore.addError({
      requestId: `health-${backend.config.id}-${randomUUID()}`,
      timestamp: new Date().toISOString(),
      backendId: backend.config.id,
      phase: 'health',
      code: errorCode,
      message: result.detail ?? `Health check failed for ${backend.config.id}`,
      method: 'GET',
      path: backend.config.healthPath
    });

    if (transition) {
      this.logger.warn(
        {
          backendId: backend.config.id,
          region: backend.config.region,
          from: transition.from,
          to: transition.to,
          errorCode,
          latencyMs: result.latencyMs,
          reason
        },
        'backend_marked_unhealthy'
      );
    } else {
      this.logger.debug(
        {
          backendId: backend.config.id,
          errorCode,
          consecutiveFailures: backend.consecutiveHealthFailures,
          latencyMs: result.latencyMs,
          reason
        },
        'backend_health_check_failed'
      );
    }
    return this.emit(backend);
  }

  private emit(backend: BackendRuntime): BackendSnapshot {
    const snapshot = backend.snapshot();
    try {
      this.onSnapshot?.(snapshot);
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : 'unknown error' },
        'health_snapshot_listener_failed'
      );
    }
    return snapshot;
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    const jitter =
      this.config.healthCheckJitterMs > 0
        ? Math.floor(Math.random() * this.config.healthCheckJitterMs)
        : 0;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.checkAll('interval')
        .catch((error: unknown) => {
          this.logger.error(
            { error: error instanceof Error ? error.message : 'unknown error' },
            'health_interval_sweep_failed'
          );
        })
        .finally(() => this.scheduleNext());
    }, this.config.healthCheckIntervalMs + jitter);
    this.timer.unref();
  }
}
