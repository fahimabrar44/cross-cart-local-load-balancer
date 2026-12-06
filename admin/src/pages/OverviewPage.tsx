import { useCallback, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Gauge,
  Network,
  RefreshCw,
  Server,
  Timer,
  XCircle,
  Zap
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { usePolling } from '../lib/hooks';
import {
  formatMs,
  formatNumber,
  formatPercent,
  formatRelative,
  formatUptime,
  strategyLabel
} from '../lib/format';
import type { Backend } from '../types';
import { StatCard } from '../components/StatCard';
import { BackendCard } from '../components/BackendCard';
import {
  ErrorRateChart,
  LatencyChart,
  RecentErrorsPanel,
  RegionChart,
  RequestsOverTimeChart,
  TrafficDistributionChart
} from '../components/Charts';
import {
  EmptyState,
  ErrorBanner,
  PageLoader
} from '../components/Feedback';
import { OutcomeBadge, StatusCode } from '../components/Badges';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../contexts/ToastContext';

const WINDOWS = [
  { label: '15 min', windowSec: 900, bucketSec: 30 },
  { label: '1 hour', windowSec: 3_600, bucketSec: 60 }
] as const;

export function OverviewPage() {
  const { push } = useToast();
  const [windowIndex, setWindowIndex] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [pendingDisable, setPendingDisable] = useState<Backend | null>(null);
  const selectedWindow = WINDOWS[windowIndex] ?? WINDOWS[0];

  const overview = usePolling(
    (signal) =>
      api.overview(selectedWindow.windowSec, selectedWindow.bucketSec, signal),
    5_000,
    [selectedWindow.windowSec, selectedWindow.bucketSec]
  );
  const errors = usePolling((signal) => api.errors(8, signal), 15_000);

  const refreshAll = useCallback(() => {
    overview.refresh();
    errors.refresh();
  }, [overview, errors]);

  const executeBackendAction = useCallback(
    async (
      backend: Backend,
      action: 'toggle' | 'check' | 'reset',
      enabled?: boolean
    ): Promise<void> => {
      setBusyAction(`${backend.id}:${action}`);
      try {
        if (action === 'toggle' && enabled !== undefined) {
          await api.updateBackend(backend.id, { enabled });
          push(
            `${backend.name} ${enabled ? 'returned to rotation' : 'removed from rotation'}.`,
            enabled ? 'success' : 'warning'
          );
        } else if (action === 'check') {
          await api.healthCheck(backend.id);
          push(`Health check completed for ${backend.name}.`, 'success');
        } else {
          await api.resetCircuit(backend.id);
          push(`Circuit breaker reset for ${backend.name}.`, 'success');
        }
        refreshAll();
      } catch (error) {
        push(
          error instanceof ApiError ? error.message : 'The operation failed.',
          'error'
        );
      } finally {
        setBusyAction(null);
      }
    },
    [push, refreshAll]
  );

  const requestToggle = useCallback(
    (backend: Backend, enabled: boolean): void => {
      const active = overview.data?.summary.activeBackends ?? 0;
      if (!enabled && backend.enabled && active <= 1) {
        setPendingDisable(backend);
        return;
      }
      void executeBackendAction(backend, 'toggle', enabled);
    },
    [executeBackendAction, overview.data?.summary.activeBackends]
  );

  const runAllHealthChecks = async (): Promise<void> => {
    setCheckingAll(true);
    try {
      await api.runAllHealthChecks();
      push('All backend health checks completed.', 'success');
      refreshAll();
    } catch (error) {
      push(
        error instanceof ApiError ? error.message : 'Health checks failed.',
        'error'
      );
    } finally {
      setCheckingAll(false);
    }
  };

  if (overview.loading && !overview.data) {
    return <PageLoader label="Loading traffic control plane" />;
  }

  const data = overview.data;
  const summary = data?.summary;

  return (
    <div className="page-stack">
      {overview.error ? (
        <ErrorBanner message={overview.error} onRetry={overview.refresh} />
      ) : null}

      {data?.instance.maintenance.enabled ? (
        <div className="maintenance-banner" role="status">
          <AlertTriangle size={19} />
          <div>
            <strong>Maintenance mode is active</strong>
            <span>
              API traffic is being rejected at the gateway. Administrative
              controls remain available.
            </span>
          </div>
          <Link to="/settings" className="button small ghost">
            Manage
          </Link>
        </div>
      ) : null}

      <div className="toolbar">
        <div className="toolbar-copy">
          <div className="strategy-chip">
            <Zap size={14} />
            {strategyLabel(data?.instance.strategy ?? 'ROUND_ROBIN')}
          </div>
          <span className="updated-text">
            Updated {overview.lastUpdated ? formatRelative(overview.lastUpdated) : '—'}
          </span>
        </div>
        <div className="toolbar-actions">
          <div className="segmented" role="group" aria-label="Chart time window">
            {WINDOWS.map((option, index) => (
              <button
                key={option.label}
                type="button"
                className={index === windowIndex ? 'active' : ''}
                onClick={() => setWindowIndex(index)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="button ghost"
            onClick={refreshAll}
            disabled={overview.loading}
          >
            <RefreshCw size={15} className={overview.loading ? 'spin' : ''} />
            Refresh
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => void runAllHealthChecks()}
            disabled={checkingAll}
          >
            <Zap size={15} />
            {checkingAll ? 'Checking…' : 'Run health checks'}
          </button>
        </div>
      </div>

      <section className="stat-grid" aria-label="Gateway summary">
        <StatCard
          label="Total requests"
          value={formatNumber(summary?.totalRequests ?? 0)}
          hint="Since gateway start"
          icon={Network}
          tone="green"
        />
        <StatCard
          label="Requests / minute"
          value={formatNumber(summary?.requestsPerMinute ?? 0)}
          hint="Rolling 60-second rate"
          icon={Gauge}
          tone="blue"
        />
        <StatCard
          label="Active backends"
          value={`${summary?.activeBackends ?? 0} / ${summary?.enabledBackends ?? 0}`}
          hint={`${summary?.unhealthyBackends ?? 0} unhealthy · ${summary?.unknownBackends ?? 0} checking`}
          icon={Server}
          tone={summary?.unhealthyBackends ? 'amber' : 'green'}
          alert={(summary?.unhealthyBackends ?? 0) > 0}
        />
        <StatCard
          label="Avg response"
          value={formatMs(summary?.averageResponseTimeMs ?? 0)}
          hint="Gateway to backend · selected window"
          icon={Timer}
          tone="blue"
        />
        <StatCard
          label="Error rate"
          value={formatPercent(summary?.errorRate ?? 0, 2)}
          hint="Share of 5xx responses"
          icon={AlertTriangle}
          tone={(summary?.errorRate ?? 0) > 0.02 ? 'red' : 'green'}
          alert={(summary?.errorRate ?? 0) > 0.05}
        />
        <StatCard
          label="Successful"
          value={formatNumber(summary?.successfulRequests ?? 0)}
          hint="2xx and 3xx responses"
          icon={CheckCircle2}
          tone="green"
        />
        <StatCard
          label="Failed requests"
          value={formatNumber(summary?.failedRequests ?? 0)}
          hint={`${formatNumber(summary?.clientErrors ?? 0)} client · ${formatNumber(
            summary?.serverErrors ?? 0
          )} server`}
          icon={XCircle}
          tone="red"
        />
        <StatCard
          label="Uptime"
          value={formatUptime(summary?.uptimeSeconds ?? 0)}
          hint={data ? `Instance ${data.instance.id}` : 'Gateway process'}
          icon={Clock3}
          tone="neutral"
        />
      </section>

      <section className="chart-grid" aria-label="Traffic charts">
        <RequestsOverTimeChart data={data?.series ?? []} />
        <TrafficDistributionChart data={data?.trafficByBackend ?? []} />
        <LatencyChart
          backends={data?.backends ?? []}
          traffic={data?.trafficByBackend ?? []}
        />
        <ErrorRateChart data={data?.series ?? []} />
        <RegionChart data={data?.trafficByRegion ?? []} />
        <RecentErrorsPanel errors={errors.data?.items ?? []} />
      </section>

      <section className="section-block">
        <div className="section-heading">
          <div>
            <h2>Backend fleet</h2>
            <p>
              Health, circuit and traffic state for each upstream node. Region
              labels are descriptive; Round Robin weights all healthy nodes
              equally.
            </p>
          </div>
          <Link to="/backends" className="button ghost small">
            Manage fleet
          </Link>
        </div>
        <div className="backend-grid">
          {(data?.backends ?? []).map((backend) => (
            <BackendCard
              key={backend.id}
              backend={backend}
              strategy={data?.instance.strategy ?? 'ROUND_ROBIN'}
              busyAction={busyAction}
              onToggle={requestToggle}
              onHealthCheck={(item) =>
                void executeBackendAction(item, 'check')
              }
              onResetCircuit={(item) =>
                void executeBackendAction(item, 'reset')
              }
            />
          ))}
        </div>
      </section>

      <section className="panel">
        <header className="panel-header">
          <div className="panel-title">
            <span className="panel-icon" aria-hidden="true">
              <Clock3 size={18} />
            </span>
            <div>
              <h2>Recent requests</h2>
              <p>Newest completed requests through the gateway</p>
            </div>
          </div>
          <Link to="/logs" className="button ghost small">
            Open request log
          </Link>
        </header>
        {(data?.recentRequests ?? []).length === 0 ? (
          <EmptyState
            title="Waiting for the first request"
            message="Client API traffic will appear here once it passes through LCCG-LB."
          />
        ) : (
          <div className="table-scroll">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Method</th>
                  <th>Route</th>
                  <th>Status</th>
                  <th>Latency</th>
                  <th>Backend</th>
                  <th>Region</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {(data?.recentRequests ?? []).map((request) => (
                  <tr key={`${request.requestId}-${request.timestamp}`}>
                    <td data-label="Time" className="mono">
                      {new Date(request.timestamp).toLocaleTimeString()}
                    </td>
                    <td data-label="Method">
                      <span className="method-tag">{request.method}</span>
                    </td>
                    <td data-label="Route" className="route-cell" title={request.path}>
                      {request.path}
                    </td>
                    <td data-label="Status">
                      <StatusCode status={request.status} />
                    </td>
                    <td data-label="Latency" className="mono">
                      {formatMs(request.durationMs)}
                    </td>
                    <td data-label="Backend">{request.backendName ?? '—'}</td>
                    <td data-label="Region">{request.region ?? '—'}</td>
                    <td data-label="Outcome">
                      <OutcomeBadge outcome={request.outcome} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(pendingDisable)}
        title="Disable the last healthy backend?"
        description={
          <>
            <strong>{pendingDisable?.name}</strong> is the only backend currently
            eligible to serve traffic. Disabling it will make the gateway return
            <strong> 503 Service Unavailable</strong> for API requests until
            another node becomes healthy.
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
            void executeBackendAction(backend, 'toggle', false);
          }
        }}
      />
    </div>
  );
}
