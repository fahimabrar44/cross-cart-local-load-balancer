import type {
  CircuitState,
  HealthStatus,
  RequestOutcome
} from '../types';

export function HealthBadge({
  health,
  enabled = true
}: {
  health: HealthStatus;
  enabled?: boolean;
}) {
  if (!enabled) {
    return <span className="badge neutral"><span className="badge-dot" />Disabled</span>;
  }
  if (health === 'healthy') {
    return <span className="badge success"><span className="badge-dot" />Healthy</span>;
  }
  if (health === 'unhealthy') {
    return <span className="badge danger"><span className="badge-dot" />Unhealthy</span>;
  }
  return <span className="badge warning"><span className="badge-dot" />Checking</span>;
}

export function CircuitBadge({ state }: { state: CircuitState }) {
  if (state === 'open') {
    return <span className="badge danger subtle">Breaker open</span>;
  }
  if (state === 'half_open') {
    return <span className="badge warning subtle">Half-open</span>;
  }
  return <span className="badge neutral subtle">Breaker closed</span>;
}

export function OutcomeBadge({ outcome }: { outcome: RequestOutcome }) {
  if (outcome === 'success') {
    return <span className="badge success subtle">Success</span>;
  }
  if (outcome === 'client_error') {
    return <span className="badge warning subtle">Client error</span>;
  }
  if (outcome === 'aborted') {
    return <span className="badge neutral subtle">Aborted</span>;
  }
  return <span className="badge danger subtle">Server error</span>;
}

export function StatusCode({ status }: { status: number }) {
  const tone =
    status >= 500 ? 'danger' : status >= 400 ? 'warning' : status >= 300 ? 'info' : 'success';
  return <span className={`status-code ${tone}`}>{status}</span>;
}
