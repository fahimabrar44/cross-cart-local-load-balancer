import { useCallback, useState } from 'react';
import {
  Check,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  SlidersHorizontal,
  Zap
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { usePolling } from '../lib/hooks';
import type { Backend, RoutingResponse } from '../types';
import {
  formatMs,
  formatNumber,
  formatPercent,
  formatRelative,
  strategyLabel
} from '../lib/format';
import { CircuitBadge, HealthBadge } from '../components/Badges';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorBanner, PageLoader } from '../components/Feedback';
import { useToast } from '../contexts/ToastContext';

interface FleetData {
  backends: Backend[];
  routing: RoutingResponse;
}

export function BackendsPage() {
  const { push } = useToast();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [pendingDisable, setPendingDisable] = useState<Backend | null>(null);
  const [weightEdits, setWeightEdits] = useState<Record<string, string>>({});

  const fleet = usePolling<FleetData>(
    async (signal) => {
      const [backendData, routing] = await Promise.all([
        api.backends(signal),
        api.routing(signal)
      ]);
      return { backends: backendData.backends, routing };
    },
    5_000
  );

  const refresh = fleet.refresh;

  const action = useCallback(
    async (
      backend: Backend,
      kind: 'toggle' | 'check' | 'reset' | 'weight',
      payload?: { enabled?: boolean; weight?: number }
    ): Promise<void> => {
      setBusyAction(`${backend.id}:${kind}`);
      try {
        if (kind === 'toggle') {
          await api.updateBackend(backend.id, { enabled: payload?.enabled });
          push(
            `${backend.name} ${payload?.enabled ? 'returned to rotation' : 'removed from rotation'}.`,
            payload?.enabled ? 'success' : 'warning'
          );
        } else if (kind === 'check') {
          await api.healthCheck(backend.id);
          push(`Health check completed for ${backend.name}.`, 'success');
        } else if (kind === 'reset') {
          await api.resetCircuit(backend.id);
          push(`Circuit breaker reset for ${backend.name}.`, 'success');
        } else if (kind === 'weight' && payload?.weight !== undefined) {
          await api.updateBackend(backend.id, { weight: payload.weight });
          setWeightEdits((current) => {
            const next = { ...current };
            delete next[backend.id];
            return next;
          });
          push(`Weight for ${backend.name} updated to ${payload.weight}.`, 'success');
        }
        refresh();
      } catch (error) {
        push(
          error instanceof ApiError ? error.message : 'The backend action failed.',
          'error'
        );
      } finally {
        setBusyAction(null);
      }
    },
    [push, refresh]
  );

  const requestToggle = (backend: Backend, enabled: boolean): void => {
    const active = (fleet.data?.backends ?? []).filter(
      (item) => item.enabled && item.health === 'healthy'
    ).length;
    if (!enabled && backend.enabled && active <= 1) {
      setPendingDisable(backend);
      return;
    }
    void action(backend, 'toggle', { enabled });
  };

  const saveWeight = (backend: Backend): void => {
    const raw = weightEdits[backend.id];
    if (raw === undefined) return;
    const weight = Number(raw);
    if (!Number.isInteger(weight) || weight < 1 || weight > 100) {
      push('Weight must be a whole number between 1 and 100.', 'warning');
      return;
    }
    void action(backend, 'weight', { weight });
  };

  const runAll = async (): Promise<void> => {
    setCheckingAll(true);
    try {
      await api.runAllHealthChecks();
      push('All backend health checks completed.', 'success');
      refresh();
    } catch (error) {
      push(
        error instanceof ApiError ? error.message : 'Health checks failed.',
        'error'
      );
    } finally {
      setCheckingAll(false);
    }
  };

  if (fleet.loading && !fleet.data) {
    return <PageLoader label="Loading backend fleet" />;
  }

  const backends = fleet.data?.backends ?? [];
  const routing = fleet.data?.routing;
  const weighted = routing?.strategy === 'WEIGHTED_ROUND_ROBIN';

  return (
    <div className="page-stack">
      {fleet.error ? <ErrorBanner message={fleet.error} onRetry={refresh} /> : null}

      <div className="toolbar">
        <div className="toolbar-copy">
          <div className="strategy-chip">
            <SlidersHorizontal size={14} />
            {strategyLabel(routing?.strategy ?? 'ROUND_ROBIN')}
          </div>
          <span className="updated-text">
            Updated {fleet.lastUpdated ? formatRelative(fleet.lastUpdated) : '—'}
          </span>
        </div>
        <div className="toolbar-actions">
          <Link to="/settings" className="button ghost">
            <SlidersHorizontal size={15} /> Routing settings
          </Link>
          <button
            type="button"
            className="button ghost"
            onClick={refresh}
            disabled={fleet.loading}
          >
            <RefreshCw size={15} className={fleet.loading ? 'spin' : ''} />
            Refresh
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => void runAll()}
            disabled={checkingAll}
          >
            <Zap size={15} />
            {checkingAll ? 'Checking…' : 'Check all'}
          </button>
        </div>
      </div>

      <div className="info-strip">
        <Server size={18} />
        <div>
          <strong>Controlled fleet</strong>
          <span>
            Disabling a backend removes it from new selections immediately.
            In-flight requests continue, and a manual health check can be used
            before returning it to rotation.
          </span>
        </div>
      </div>

      <section className="panel">
        <header className="panel-header">
          <div className="panel-title">
            <span className="panel-icon" aria-hidden="true">
              <Server size={18} />
            </span>
            <div>
              <h2>Registered backends</h2>
              <p>
                {backends.filter((item) => item.enabled).length} enabled ·{' '}
                {backends.filter((item) => item.enabled && item.health === 'healthy').length}{' '}
                healthy · {backends.length} total
              </p>
            </div>
          </div>
          {weighted ? (
            <span className="badge info subtle">Weights applied</span>
          ) : (
            <span className="badge neutral subtle">Equal round robin</span>
          )}
        </header>

        {backends.length === 0 ? (
          <EmptyState
            title="No backends configured"
            message="Configure backend URLs through environment variables and restart the gateway."
          />
        ) : (
          <div className="table-scroll">
            <table className="data-table fleet-table">
              <thead>
                <tr>
                  <th>Backend</th>
                  <th>Region</th>
                  <th>Health</th>
                  <th>Circuit</th>
                  <th>Latency</th>
                  <th>Requests</th>
                  <th>Success</th>
                  <th>Failures</th>
                  <th>Weight</th>
                  <th>Last check</th>
                  <th className="align-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {backends.map((backend) => {
                  const busy = busyAction?.startsWith(backend.id) ?? false;
                  const kind = busyAction?.split(':')[1];
                  const weightValue =
                    weightEdits[backend.id] ?? String(backend.weight);
                  return (
                    <tr key={backend.id} className={backend.enabled ? '' : 'row-muted'}>
                      <td data-label="Backend">
                        <div className="backend-name-cell">
                          <span className={`node-status-dot ${backend.health}`} />
                          <div>
                            <strong>{backend.name}</strong>
                            <span title={backend.host}>{backend.host}</span>
                          </div>
                        </div>
                      </td>
                      <td data-label="Region">{backend.region}</td>
                      <td data-label="Health">
                        <HealthBadge
                          health={backend.health}
                          enabled={backend.enabled}
                        />
                      </td>
                      <td data-label="Circuit">
                        <div className="stacked-badge">
                          <CircuitBadge state={backend.circuit} />
                          {backend.circuit !== 'closed' ? (
                            <small>
                              {backend.circuitDetails.consecutiveFailures} failures
                            </small>
                          ) : null}
                        </div>
                      </td>
                      <td data-label="Latency" className="mono">
                        {formatMs(backend.responseTimeMs)}
                      </td>
                      <td data-label="Requests" className="mono">
                        {formatNumber(backend.requestCount)}
                      </td>
                      <td data-label="Success" className="mono">
                        {formatPercent(backend.successRate)}
                      </td>
                      <td data-label="Failures" className="mono">
                        <span className={backend.failureCount ? 'danger-text' : ''}>
                          {formatNumber(backend.failureCount)}
                        </span>
                      </td>
                      <td data-label="Weight">
                        <div className="weight-editor">
                          <input
                            type="number"
                            min={1}
                            max={100}
                            step={1}
                            value={weightValue}
                            aria-label={`Routing weight for ${backend.name}`}
                            onChange={(event) =>
                              setWeightEdits((current) => ({
                                ...current,
                                [backend.id]: event.target.value
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="icon-button tiny"
                            onClick={() => saveWeight(backend)}
                            disabled={weightEdits[backend.id] === undefined || busy}
                            aria-label={`Save weight for ${backend.name}`}
                            title="Save weight"
                          >
                            {kind === 'weight' ? (
                              <span className="spinner small" />
                            ) : (
                              <Save size={14} />
                            )}
                          </button>
                        </div>
                      </td>
                      <td data-label="Last check">
                        <span
                          className="muted-text"
                          title={backend.lastHealthCheckAt ?? undefined}
                        >
                          {formatRelative(backend.lastHealthCheckAt)}
                        </span>
                        {backend.lastHealthCheckError ? (
                          <span
                            className="health-error-dot"
                            title={backend.lastHealthCheckError}
                          />
                        ) : null}
                      </td>
                      <td data-label="Actions">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="icon-button"
                            onClick={() => void action(backend, 'check')}
                            disabled={busy}
                            title="Run health check"
                            aria-label={`Run health check for ${backend.name}`}
                          >
                            {kind === 'check' ? (
                              <span className="spinner small" />
                            ) : (
                              <RefreshCw size={15} />
                            )}
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            onClick={() => void action(backend, 'reset')}
                            disabled={busy || backend.circuit === 'closed'}
                            title="Reset circuit breaker"
                            aria-label={`Reset circuit breaker for ${backend.name}`}
                          >
                            {kind === 'reset' ? (
                              <span className="spinner small" />
                            ) : (
                              <RotateCcw size={15} />
                            )}
                          </button>
                          <label
                            className="switch compact-switch"
                            title={backend.enabled ? 'Disable backend' : 'Enable backend'}
                          >
                            <input
                              type="checkbox"
                              checked={backend.enabled}
                              onChange={(event) =>
                                requestToggle(backend, event.target.checked)
                              }
                              disabled={busy}
                              aria-label={`${backend.enabled ? 'Disable' : 'Enable'} ${backend.name}`}
                            />
                            <span className="switch-thumb" />
                          </label>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="policy-grid">
        <section className="mini-panel">
          <div className="mini-panel-icon">
            <SlidersHorizontal size={18} />
          </div>
          <h3>Weighted routing</h3>
          <p>
            Weights are applied immediately when the strategy is{' '}
            <strong>Weighted Round Robin</strong>. In equal Round Robin they are
            stored for later use.
          </p>
        </section>
        <section className="mini-panel">
          <div className="mini-panel-icon">
            <Check size={18} />
          </div>
          <h3>Health is authoritative</h3>
          <p>
            Even when enabled, a backend is excluded until its health checks
            recover past the configured threshold. Circuit breakers add a second
            safety layer.
          </p>
        </section>
        <section className="mini-panel">
          <div className="mini-panel-icon">
            <Zap size={18} />
          </div>
          <h3>Health check budget</h3>
          <p>
            Checks run on the configured interval with jitter and bounded
            concurrency, so the upstream services are never flooded by probes.
          </p>
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDisable)}
        title="Disable the last healthy backend?"
        description={
          <>
            <strong>{pendingDisable?.name}</strong> is the only healthy backend.
            Disabling it will cause the gateway to return 503 for API traffic
            until another node recovers.
          </>
        }
        tone="danger"
        confirmLabel="Disable anyway"
        busy={busyAction !== null}
        onCancel={() => setPendingDisable(null)}
        onConfirm={() => {
          if (pendingDisable) {
            const backend = pendingDisable;
            setPendingDisable(null);
            void action(backend, 'toggle', { enabled: false });
          }
        }}
      />
    </div>
  );
}
