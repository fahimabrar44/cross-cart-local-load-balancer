import {
  Activity,
  CircleAlert,
  MapPin,
  RefreshCw,
  RotateCcw,
  Server
} from 'lucide-react';
import type { Backend, Strategy } from '../types';
import {
  formatMs,
  formatNumber,
  formatPercent,
  formatRelative
} from '../lib/format';
import { CircuitBadge, HealthBadge } from './Badges';

interface BackendCardProps {
  backend: Backend;
  strategy: Strategy;
  busyAction: string | null;
  onToggle: (backend: Backend, enabled: boolean) => void;
  onHealthCheck: (backend: Backend) => void;
  onResetCircuit: (backend: Backend) => void;
}

export function BackendCard({
  backend,
  strategy,
  busyAction,
  onToggle,
  onHealthCheck,
  onResetCircuit
}: BackendCardProps) {
  const isBusy = busyAction?.startsWith(backend.id) ?? false;
  const action = busyAction?.split(':')[1] ?? '';
  const showWeight = strategy === 'WEIGHTED_ROUND_ROBIN';

  return (
    <article
      className={`backend-card health-${backend.health} ${
        backend.enabled ? '' : 'is-disabled'
      }`}
    >
      <header className="backend-card-header">
        <div className="backend-identity">
          <div className="node-icon">
            <Server size={19} strokeWidth={2} />
          </div>
          <div>
            <div className="backend-title-row">
              <h3>{backend.name}</h3>
              {showWeight ? (
                <span className="weight-chip" title="Routing weight">
                  w{backend.weight}
                </span>
              ) : null}
            </div>
            <span className="backend-host" title={backend.host}>
              {backend.host}
            </span>
          </div>
        </div>
        <div className="backend-badges">
          <HealthBadge health={backend.health} enabled={backend.enabled} />
          <CircuitBadge state={backend.circuit} />
        </div>
      </header>

      <div className="backend-location">
        <span>
          <MapPin size={13} aria-hidden="true" />
          {backend.region}
        </span>
        <span>
          <Activity size={13} aria-hidden="true" />
          {backend.activeConnections} active
        </span>
        <span title={backend.lastHealthCheckAt ?? undefined}>
          Checked {formatRelative(backend.lastHealthCheckAt)}
        </span>
      </div>

      <div className="backend-metrics">
        <div>
          <span>Latency</span>
          <strong>{formatMs(backend.responseTimeMs)}</strong>
        </div>
        <div>
          <span>Requests</span>
          <strong>{formatNumber(backend.requestCount)}</strong>
        </div>
        <div>
          <span>Success</span>
          <strong>{formatPercent(backend.successRate, 1)}</strong>
        </div>
        <div>
          <span>Failures</span>
          <strong className={backend.failureCount > 0 ? 'danger-text' : ''}>
            {formatNumber(backend.failureCount)}
          </strong>
        </div>
      </div>

      {backend.lastHealthCheckError ? (
        <div className="backend-health-error" title={backend.lastHealthCheckError}>
          <CircleAlert size={14} aria-hidden="true" />
          <span>{backend.lastHealthCheckError}</span>
        </div>
      ) : null}

      <footer className="backend-card-footer">
        <div className="backend-quick-actions">
          <button
            type="button"
            className="button tiny ghost"
            onClick={() => onHealthCheck(backend)}
            disabled={isBusy}
            title="Run a health check now"
          >
            {isBusy && action === 'check' ? (
              <span className="spinner small" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} />
            )}
            Check
          </button>
          <button
            type="button"
            className="button tiny ghost"
            onClick={() => onResetCircuit(backend)}
            disabled={isBusy || backend.circuit === 'closed'}
            title="Reset the circuit breaker"
          >
            {isBusy && action === 'reset' ? (
              <span className="spinner small" aria-hidden="true" />
            ) : (
              <RotateCcw size={14} />
            )}
            Reset
          </button>
        </div>
        <label className="switch-row" title={backend.enabled ? 'Remove from rotation' : 'Add to rotation'}>
          <span>{backend.enabled ? 'Enabled' : 'Disabled'}</span>
          <span className={`switch ${backend.enabled ? 'on' : ''}`}>
            <input
              type="checkbox"
              checked={backend.enabled}
              onChange={(event) => onToggle(backend, event.target.checked)}
              disabled={isBusy}
              aria-label={`${backend.enabled ? 'Disable' : 'Enable'} ${backend.name}`}
            />
            <span className="switch-thumb" />
          </span>
        </label>
      </footer>
    </article>
  );
}
