import type { LoadBalancingStrategy } from '../types.js';
import type { StateStore } from './state-store.js';
import type { BackendRegistry, BackendRuntime } from './registry.js';

export interface SelectionResult {
  backend: BackendRuntime;
}

export class LoadBalancer {
  private roundRobinCursor = -1;
  private readonly smoothWeights = new Map<string, number>();

  constructor(
    private readonly registry: BackendRegistry,
    private readonly stateStore: StateStore
  ) {}

  get strategy(): LoadBalancingStrategy {
    return this.stateStore.routingStrategy;
  }

  select(exclude: ReadonlySet<string> = new Set()): BackendRuntime | null {
    const all = this.registry.all();
    if (all.length === 0) return null;

    switch (this.strategy) {
      case 'WEIGHTED_ROUND_ROBIN':
        return this.selectWeighted(all, exclude);
      case 'LEAST_CONNECTIONS':
        return this.selectLeastConnections(all, exclude);
      case 'ROUND_ROBIN':
      default:
        return this.selectRoundRobin(all, exclude);
    }
  }

  release(backend: BackendRuntime, abortedProbe = false): void {
    backend.release(abortedProbe);
  }

  resetWeights(): void {
    this.smoothWeights.clear();
  }

  private selectRoundRobin(
    all: readonly BackendRuntime[],
    exclude: ReadonlySet<string>
  ): BackendRuntime | null {
    const now = Date.now();
    const start = (this.roundRobinCursor + 1) % all.length;
    for (let offset = 0; offset < all.length; offset += 1) {
      const index = (start + offset) % all.length;
      const backend = all[index];
      if (!backend) continue;
      if (exclude.has(backend.config.id)) continue;
      if (!backend.canServe(now)) continue;
      if (backend.acquire(now)) {
        this.roundRobinCursor = index;
        return backend;
      }
    }
    return null;
  }

  private selectWeighted(
    all: readonly BackendRuntime[],
    exclude: ReadonlySet<string>
  ): BackendRuntime | null {
    const now = Date.now();
    const candidates = all.filter(
      (backend) => !exclude.has(backend.config.id) && backend.canServe(now)
    );
    if (candidates.length === 0) return null;

    let totalWeight = 0;
    let chosen: BackendRuntime | null = null;
    let chosenWeight = Number.NEGATIVE_INFINITY;
    for (const backend of candidates) {
      const current =
        (this.smoothWeights.get(backend.config.id) ?? 0) + backend.weight;
      this.smoothWeights.set(backend.config.id, current);
      totalWeight += backend.weight;
      if (current > chosenWeight) {
        chosen = backend;
        chosenWeight = current;
      }
    }
    if (!chosen) return null;
    this.smoothWeights.set(
      chosen.config.id,
      (this.smoothWeights.get(chosen.config.id) ?? 0) - totalWeight
    );
    if (chosen.acquire(now)) return chosen;
    return null;
  }

  private selectLeastConnections(
    all: readonly BackendRuntime[],
    exclude: ReadonlySet<string>
  ): BackendRuntime | null {
    const now = Date.now();
    const start = (this.roundRobinCursor + 1) % all.length;
    let chosen: BackendRuntime | null = null;
    let chosenIndex = -1;
    let chosenScore = Number.POSITIVE_INFINITY;
    for (let offset = 0; offset < all.length; offset += 1) {
      const index = (start + offset) % all.length;
      const backend = all[index];
      if (!backend) continue;
      if (exclude.has(backend.config.id)) continue;
      if (!backend.canServe(now)) continue;
      const score = (backend.activeConnections + 1) / Math.max(1, backend.weight);
      if (score < chosenScore) {
        chosen = backend;
        chosenIndex = index;
        chosenScore = score;
      }
    }
    if (chosen && chosen.acquire(now)) {
      this.roundRobinCursor = chosenIndex;
      return chosen;
    }
    return null;
  }
}
