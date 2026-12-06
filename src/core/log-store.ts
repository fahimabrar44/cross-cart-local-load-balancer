import type {
  ErrorLogEntry,
  RequestLogEntry,
  RequestOutcome
} from '../types.js';
import { RingBuffer } from '../utils/ring-buffer.js';
import { sanitizeLogText } from '../utils/http.js';

export interface RequestLogFilter {
  limit?: number;
  outcome?: RequestOutcome;
  backendId?: string;
  method?: string;
  statusClass?: '2xx' | '3xx' | '4xx' | '5xx' | 'aborted';
}

class RequestLogStore {
  private readonly requests: RingBuffer<RequestLogEntry>;
  private readonly errors: RingBuffer<ErrorLogEntry>;

  constructor(requestCapacity: number, errorCapacity: number) {
    this.requests = new RingBuffer<RequestLogEntry>(requestCapacity);
    this.errors = new RingBuffer<ErrorLogEntry>(errorCapacity);
  }

  addRequest(entry: RequestLogEntry): void {
    this.requests.push(entry);
  }

  addError(entry: ErrorLogEntry): void {
    this.errors.push({
      ...entry,
      code: sanitizeLogText(entry.code, 80),
      message: sanitizeLogText(entry.message, 400),
      path: entry.path ? sanitizeLogText(entry.path, 300) : null,
      method: entry.method ? sanitizeLogText(entry.method, 20) : null
    });
  }

  getRequests(filter: RequestLogFilter = {}): RequestLogEntry[] {
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 500));
    const all = this.requests.list(this.requests.size);
    const outcome = filter.outcome;
    const method = filter.method?.toUpperCase();
    const filtered = all.filter((entry) => {
      if (outcome && entry.outcome !== outcome) return false;
      if (filter.backendId && entry.backendId !== filter.backendId) return false;
      if (method && entry.method !== method) return false;
      if (filter.statusClass === 'aborted' && entry.outcome !== 'aborted') return false;
      if (
        filter.statusClass &&
        filter.statusClass !== 'aborted' &&
        `${Math.floor(entry.status / 100)}xx` !== filter.statusClass
      ) {
        return false;
      }
      return true;
    });
    return filtered.slice(0, limit);
  }

  getErrors(limit = 100): ErrorLogEntry[] {
    return this.errors.list(Math.max(1, Math.min(limit, 500)));
  }

  get capacities(): { requests: number; errors: number } {
    return {
      requests: this.requests.capacity,
      errors: this.errors.capacity
    };
  }

  clear(): void {
    this.requests.clear();
    this.errors.clear();
  }
}

export { RequestLogStore };
