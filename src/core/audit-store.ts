import { randomUUID } from 'node:crypto';
import type { AuditEntry } from '../types.js';
import { RingBuffer } from '../utils/ring-buffer.js';
import { sanitizeLogText } from '../utils/http.js';

export class AuditStore {
  private readonly entries: RingBuffer<AuditEntry>;
  private sink: ((entry: AuditEntry) => void) | null = null;

  constructor(capacity: number) {
    this.entries = new RingBuffer<AuditEntry>(capacity);
  }

  setSink(sink: ((entry: AuditEntry) => void) | null): void {
    this.sink = sink;
  }

  record(input: {
    actor: string;
    role: AuditEntry['role'];
    action: string;
    target?: string | null;
    outcome: AuditEntry['outcome'];
    requestId: string;
    details?: AuditEntry['details'];
  }): AuditEntry {
    const entry: AuditEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      actor: sanitizeLogText(input.actor, 64),
      role: input.role,
      action: sanitizeLogText(input.action, 100),
      target: input.target ? sanitizeLogText(input.target, 100) : null,
      outcome: input.outcome,
      requestId: sanitizeLogText(input.requestId, 128),
      details: input.details ?? {}
    };
    this.entries.push(entry);
    try {
      this.sink?.(entry);
    } catch {
      // Persistence and realtime delivery must never block the audit action.
    }
    return entry;
  }

  list(limit = 100): AuditEntry[] {
    return this.entries.list(Math.max(1, Math.min(limit, 500)));
  }

  get capacity(): number {
    return this.entries.capacity;
  }
}
