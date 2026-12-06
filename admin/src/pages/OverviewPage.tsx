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
import { useLive } from '../contexts/LiveContext';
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
import { EmptyState, ErrorBanner, PageLoader } from '../components/Feedback';
import { OutcomeBadge, StatusCode } from '../components/Badges';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../contexts/ToastContext';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

const WINDOWS = [
  { label: '15 min', windowSec: 900, bucketSec: 30 },
  { label: '1 hour', windowSec: 3_600, bucketSec: 60 }
] as const;

export function OverviewPage() {
  const { push } = useToast();
  const live = useLive();
  const [windowIndex, setWindowIndex] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [pendingDisable, setPendingDisable] = useState<Backend | null>(null);
  const selectedWindow = WINDOWS[windowIndex] ?? WINDOWS[0];

  const overview = usePolling(
    (signal) =>
      api.overview(selectedWindow.windowSec, selectedWindow.bucketSec, signal),
    15_000,
    [
      selectedWindow.windowSec,
      selectedWindow.bucketSec,
      live.healthRevision,
      live.stateRevision
    ]
  );
  const errors = usePolling((signal) => api.errors(8, signal), 20_000, [
    live.healthRevision
  ]);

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
    <div className="space-y-4">
      {overview.error ? (
        <ErrorBanner message={overview.error} onRetry={overview.refresh} />
      ) : null}

      {data?.instance.maintenance.enabled ? (
        <Alert className="border-amber-500/35 bg-amber-500/8">
          <AlertTriangle />
          <div className="flex-1">
            <AlertTitle>Maintenance mode is active</AlertTitle>
            <AlertDescription>
              API traffic is being rejected at the gateway. Administrative
              controls remain available.
            </AlertDescription>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0">
            <Link to="/settings">Manage</Link>
          </Button>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="success" className="gap-1.5">
            <Zap className="size-3" />
            {strategyLabel(data?.instance.strategy ?? 'ROUND_ROBIN')}
          </Badge>
          <span className="text-muted-foreground text-xs">
            Updated {overview.lastUpdated ? formatRelative(overview.lastUpdated) : '—'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={String(windowIndex)}
            onValueChange={(value) => setWindowIndex(Number(value))}
          >
            <TabsList>
              {WINDOWS.map((option, index) => (
                <TabsTrigger key={option.label} value={String(index)}>
                  {option.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refreshAll}
            disabled={overview.loading}
          >
            <RefreshCw className={overview.loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void runAllHealthChecks()}
            disabled={checkingAll}
          >
            <Zap />
            {checkingAll ? 'Checking…' : 'Run health checks'}
          </Button>
        </div>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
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

      <section className="grid gap-3 xl:grid-cols-3">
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

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Backend fleet</h2>
            <p className="text-muted-foreground text-xs">
              Health, circuit and traffic state for each upstream node. Region
              labels are descriptive; Round Robin weights all healthy nodes equally.
            </p>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link to="/backends">Manage fleet</Link>
          </Button>
        </div>
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {(data?.backends ?? []).map((backend) => (
            <BackendCard
              key={backend.id}
              backend={backend}
              strategy={data?.instance.strategy ?? 'ROUND_ROBIN'}
              busyAction={busyAction}
              onToggle={requestToggle}
              onHealthCheck={(item) => void executeBackendAction(item, 'check')}
              onResetCircuit={(item) => void executeBackendAction(item, 'reset')}
            />
          ))}
        </div>
      </section>

      <Card className="gap-0 py-0 shadow-none">
        <CardHeader className="flex-row items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
              <Clock3 className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Recent requests</h2>
              <p className="text-muted-foreground text-xs">
                Newest completed requests through the gateway
              </p>
            </div>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link to="/logs">Open request log</Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {(data?.recentRequests ?? []).length === 0 ? (
            <EmptyState
              title="Waiting for the first request"
              message="Client API traffic will appear here once it passes through LCCG-LB."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Route</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Latency</TableHead>
                  <TableHead>Backend</TableHead>
                  <TableHead>Region</TableHead>
                  <TableHead>Outcome</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.recentRequests ?? []).map((request) => (
                  <TableRow key={`${request.requestId}-${request.timestamp}`}>
                    <TableCell className="text-muted-foreground font-mono text-xs">
                      {new Date(request.timestamp).toLocaleTimeString()}
                    </TableCell>
                    <TableCell>
                      <Badge variant="neutral" className="font-mono">
                        {request.method}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className="max-w-[280px] truncate font-mono text-xs"
                      title={request.path}
                    >
                      {request.path}
                    </TableCell>
                    <TableCell>
                      <StatusCode status={request.status} />
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {formatMs(request.durationMs)}
                    </TableCell>
                    <TableCell>{request.backendName ?? '—'}</TableCell>
                    <TableCell>{request.region ?? '—'}</TableCell>
                    <TableCell>
                      <OutcomeBadge outcome={request.outcome} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(pendingDisable)}
        title="Disable the last healthy backend?"
        description={
          <>
            <strong>{pendingDisable?.name}</strong> is the only backend currently
            eligible to serve traffic. Disabling it will make the gateway return{' '}
            <strong>503 Service Unavailable</strong> for API requests until another
            node becomes healthy.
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
