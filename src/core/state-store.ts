import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Config } from '../config.js';
import type {
  GatewayState,
  LoadBalancingStrategy
} from '../types.js';
import type { Logger } from '../logger.js';
import type { MongoStore } from './mongo-store.js';

const STRATEGIES: LoadBalancingStrategy[] = [
  'ROUND_ROBIN',
  'WEIGHTED_ROUND_ROBIN',
  'LEAST_CONNECTIONS'
];

export class StateStore {
  private readonly filePath: string | null;
  private state: GatewayState;
  private saveTimer: NodeJS.Timeout | null = null;
  private mongo: MongoStore | null = null;
  private readonly changeListeners = new Set<(state: GatewayState) => void>();

  constructor(
    private readonly config: Config,
    private readonly logger: Logger
  ) {
    this.filePath = config.stateFile ? resolve(config.stateFile) : null;
    this.state = this.load();
  }

  attachMongo(store: MongoStore): void {
    this.mongo = store;
  }

  async hydrateFromMongo(): Promise<void> {
    if (!this.mongo) return;
    const persisted = await this.mongo.loadState();
    if (persisted) {
      this.state = this.normalize(persisted, this.defaultState());
      this.logger.info(
        { strategy: this.state.routingStrategy, updatedAt: this.state.updatedAt },
        'state_hydrated_from_mongo'
      );
      this.notify();
      // Mirror the Mongo-authoritative state to the local file so the fallback
      // remains current if MongoDB is temporarily unavailable on a later boot.
      this.saveNow();
      return;
    }
    await this.mongo.saveState(this.snapshot());
  }

  onChange(listener: (state: GatewayState) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  get routingStrategy(): LoadBalancingStrategy {
    return this.state.routingStrategy;
  }

  get tokenVersion(): number {
    return this.state.tokenVersion;
  }

  get maintenance(): GatewayState['maintenance'] {
    return { ...this.state.maintenance };
  }

  get backendOverrides(): GatewayState['backendOverrides'] {
    return structuredClone(this.state.backendOverrides);
  }

  setRoutingStrategy(strategy: LoadBalancingStrategy): void {
    if (!STRATEGIES.includes(strategy)) {
      throw new Error('Unsupported routing strategy');
    }
    this.state.routingStrategy = strategy;
    this.touch();
  }

  setBackendOverride(
    id: string,
    patch: { enabled?: boolean; weight?: number }
  ): void {
    if (!this.config.backends.some((backend) => backend.id === id)) {
      throw new Error('Unknown backend');
    }
    const current = this.state.backendOverrides[id] ?? {};
    const next = { ...current };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.weight === 'number') {
      if (!Number.isInteger(patch.weight) || patch.weight < 1 || patch.weight > 100) {
        throw new Error('Weight must be between 1 and 100');
      }
      next.weight = patch.weight;
    }
    this.state.backendOverrides[id] = next;
    this.touch();
  }

  setMaintenance(enabled: boolean, message?: string): void {
    this.state.maintenance = {
      enabled,
      message:
        typeof message === 'string' && message.trim()
          ? message.trim().slice(0, 300)
          : this.state.maintenance.message
    };
    this.touch();
  }

  revokeAllTokens(): number {
    this.state.tokenVersion += 1;
    this.touch();
    this.flush();
    return this.state.tokenVersion;
  }

  snapshot(): GatewayState {
    return structuredClone(this.state);
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveNow();
  }

  private load(): GatewayState {
    const fallback = this.defaultState();
    if (!this.filePath) return fallback;
    if (!existsSync(this.filePath)) return fallback;

    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      return this.normalize(parsed, fallback);
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : 'unknown error' },
        'state_file_load_failed'
      );
      return fallback;
    }
  }

  private normalize(parsed: unknown, fallback: GatewayState): GatewayState {
    if (!parsed || typeof parsed !== 'object') return fallback;
    const candidate = parsed as Partial<GatewayState>;
    const strategy = STRATEGIES.includes(candidate.routingStrategy as LoadBalancingStrategy)
      ? (candidate.routingStrategy as LoadBalancingStrategy)
      : this.config.routingStrategy;
    const overrides: GatewayState['backendOverrides'] = {};
    const rawOverrides =
      candidate.backendOverrides && typeof candidate.backendOverrides === 'object'
        ? candidate.backendOverrides
        : {};
    for (const [id, raw] of Object.entries(rawOverrides)) {
      if (!this.config.backends.some((backend) => backend.id === id)) continue;
      if (!raw || typeof raw !== 'object') continue;
      const value = raw as { enabled?: unknown; weight?: unknown };
      const override: { enabled?: boolean; weight?: number } = {};
      if (typeof value.enabled === 'boolean') override.enabled = value.enabled;
      if (
        typeof value.weight === 'number' &&
        Number.isInteger(value.weight) &&
        value.weight >= 1 &&
        value.weight <= 100
      ) {
        override.weight = value.weight;
      }
      if (Object.keys(override).length > 0) overrides[id] = override;
    }
    const maintenanceRaw = candidate.maintenance;
    const maintenance =
      maintenanceRaw && typeof maintenanceRaw === 'object'
        ? {
            enabled: Boolean(maintenanceRaw.enabled),
            message:
              typeof maintenanceRaw.message === 'string'
                ? maintenanceRaw.message.slice(0, 300)
                : 'The API is temporarily unavailable for maintenance.'
          }
        : fallback.maintenance;
    const tokenVersion =
      typeof candidate.tokenVersion === 'number' &&
      Number.isInteger(candidate.tokenVersion) &&
      candidate.tokenVersion >= 0
        ? candidate.tokenVersion
        : 0;

    return {
      version: 1,
      routingStrategy: strategy,
      backendOverrides: overrides,
      tokenVersion,
      maintenance,
      updatedAt:
        typeof candidate.updatedAt === 'string'
          ? candidate.updatedAt
          : new Date().toISOString()
    };
  }

  private defaultState(): GatewayState {
    return {
      version: 1,
      routingStrategy: this.config.routingStrategy,
      backendOverrides: {},
      tokenVersion: 0,
      maintenance: {
        enabled: false,
        message: 'The API is temporarily unavailable for maintenance.'
      },
      updatedAt: new Date().toISOString()
    };
  }

  private touch(): void {
    this.state.updatedAt = new Date().toISOString();
    this.notify();
    this.scheduleSave();
  }

  private notify(): void {
    const snapshot = this.snapshot();
    for (const listener of this.changeListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        this.logger.warn(
          { error: error instanceof Error ? error.message : 'unknown error' },
          'state_change_listener_failed'
        );
      }
    }
  }

  private scheduleSave(): void {
    if (!this.filePath && !this.mongo) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, this.config.stateSaveDebounceMs);
    this.saveTimer.unref();
  }

  private saveNow(): void {
    this.persistMongo();
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tempFile = `${this.filePath}.${process.pid}.tmp`;
      writeFileSync(tempFile, `${JSON.stringify(this.state, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      });
      renameSync(tempFile, this.filePath);
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : 'unknown error' },
        'state_file_save_failed'
      );
    }
  }

  private persistMongo(): void {
    if (!this.mongo?.status.connected) return;
    void this.mongo.saveState(this.snapshot());
  }
}
