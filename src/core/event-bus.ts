import type { AuditEntry, GatewayState } from '../types.js';

export type AdminEventType = 'snapshot' | 'state' | 'health' | 'audit';

export interface AdminEvent {
  type: AdminEventType;
  at: string;
  data: unknown;
}

export interface HealthEventData {
  id: string;
  name: string;
  region: string;
  health: string;
  circuit: string;
  responseTimeMs: number;
  lastHealthCheckAt: string | null;
}

export interface StateEventData {
  routingStrategy: GatewayState['routingStrategy'];
  maintenance: GatewayState['maintenance'];
  tokenVersion: number;
  updatedAt: string;
}

export interface AuditEventData {
  id: string;
  actor: string;
  role: AuditEntry['role'];
  action: string;
  outcome: AuditEntry['outcome'];
  timestamp: string;
}

/**
 * Small in-process pub/sub used by the authenticated admin SSE stream. It
 * deliberately carries summaries, not raw credentials or request bodies.
 */
export class AdminEventBus {
  private readonly listeners = new Set<(event: AdminEvent) => void>();

  subscribe(listener: (event: AdminEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(type: AdminEventType, data: unknown): void {
    const event: AdminEvent = {
      type,
      at: new Date().toISOString(),
      data
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A broken SSE client must never break state updates.
      }
    }
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}
