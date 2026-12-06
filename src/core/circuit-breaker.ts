import type { CircuitSnapshot, CircuitState } from '../types.js';

export interface CircuitBreakerOptions {
  failureThreshold: number;
  openDurationMs: number;
}

export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private nextProbeAt: number | null = null;
  private halfOpenInFlight = false;
  private lastTransitionAt: number | null = null;

  constructor(private readonly options: CircuitBreakerOptions) {}

  isEligible(now = Date.now()): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      return this.nextProbeAt !== null && now >= this.nextProbeAt;
    }
    return !this.halfOpenInFlight;
  }

  claimProbe(now = Date.now()): void {
    if (this.state === 'open' && this.nextProbeAt !== null && now >= this.nextProbeAt) {
      this.transition('half_open', now);
      this.halfOpenInFlight = true;
      return;
    }
    if (this.state === 'half_open') {
      this.halfOpenInFlight = true;
    }
  }

  recordSuccess(now = Date.now()): void {
    this.consecutiveFailures = 0;
    this.halfOpenInFlight = false;
    if (this.state !== 'closed') {
      this.openedAt = null;
      this.nextProbeAt = null;
      this.transition('closed', now);
    }
  }

  recordFailure(now = Date.now()): void {
    this.halfOpenInFlight = false;
    if (this.state === 'half_open') {
      this.open(now);
      return;
    }
    if (this.state === 'open') return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.options.failureThreshold) {
      this.open(now);
    }
  }

  /** Releases a half-open probe without treating a client abort as a backend failure. */
  abortProbe(): void {
    this.halfOpenInFlight = false;
  }

  forceOpen(now = Date.now()): void {
    this.open(now);
  }

  forceClose(now = Date.now()): void {
    this.consecutiveFailures = 0;
    this.halfOpenInFlight = false;
    this.openedAt = null;
    this.nextProbeAt = null;
    if (this.state !== 'closed') this.transition('closed', now);
  }

  reset(now = Date.now()): void {
    this.forceClose(now);
  }

  snapshot(): CircuitSnapshot {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAt ? new Date(this.openedAt).toISOString() : null,
      nextProbeAt: this.nextProbeAt ? new Date(this.nextProbeAt).toISOString() : null,
      lastTransitionAt: this.lastTransitionAt
        ? new Date(this.lastTransitionAt).toISOString()
        : null
    };
  }

  get currentState(): CircuitState {
    return this.state;
  }

  private open(now: number): void {
    this.openedAt = now;
    this.nextProbeAt = now + this.options.openDurationMs;
    this.halfOpenInFlight = false;
    this.transition('open', now);
  }

  private transition(next: CircuitState, now: number): void {
    if (this.state !== next) {
      this.state = next;
      this.lastTransitionAt = now;
    }
  }
}
