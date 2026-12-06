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
import { useLive } from '../contexts/LiveContext';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface FleetData {
  backends: Backend[];
  routing: RoutingResponse;
}

export function BackendsPage() {
  const { push } = useToast();
  const live = useLive();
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
    15_000,
    [live.healthRevision, live.stateRevision]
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
    <div className="space-y-4">
      {fleet.error ? <ErrorBanner message={fleet.error} onRetry={refresh} /> : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="info" className="gap-1.5">
            <SlidersHorizontal className="size-3" />
            {strategyLabel(routing?.strategy ?? 'ROUND_ROBIN')}
          </Badge>
          <span className="text-muted-foreground text-xs">
            Updated {fleet.lastUpdated ? formatRelative(fleet.lastUpdated) : '—'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/settings">
              <SlidersHorizontal /> Routing settings
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={fleet.loading}
          >
            <RefreshCw className={fleet.loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void runAll()}
            disabled={checkingAll}
          >
            <Zap />
            {checkingAll ? 'Checking…' : 'Check all'}
          </Button>
        </div>
      </div>

      <div className="bg-muted/40 flex items-start gap-3 rounded-xl border px-4 py-3">
        <Server className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="text-xs">
          <p className="font-medium">Controlled fleet</p>
          <p className="text-muted-foreground">
            Disabling a backend removes it from new selections immediately.
            In-flight requests continue, and a manual health check can be used
            before returning it to rotation.
          </p>
        </div>
      </div>

      <Card className="gap-0 py-0 shadow-none">
        <CardHeader className="flex-row items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
              <Server className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Registered backends</h2>
              <p className="text-muted-foreground text-xs">
                {backends.filter((item) => item.enabled).length} enabled ·{' '}
                {
                  backends.filter(
                    (item) => item.enabled && item.health === 'healthy'
                  ).length
                }{' '}
                healthy · {backends.length} total
              </p>
            </div>
          </div>
          <Badge variant={weighted ? 'info' : 'neutral'}>
            {weighted ? 'Weights applied' : 'Equal round robin'}
          </Badge>
        </CardHeader>

        <CardContent className="p-0">
          {backends.length === 0 ? (
            <EmptyState
              title="No backends configured"
              message="Configure backend URLs through environment variables and restart the gateway."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Backend</TableHead>
                  <TableHead>Region</TableHead>
                  <TableHead>Health</TableHead>
                  <TableHead>Circuit</TableHead>
                  <TableHead>Latency</TableHead>
                  <TableHead>Requests</TableHead>
                  <TableHead>Success</TableHead>
                  <TableHead>Failures</TableHead>
                  <TableHead>Weight</TableHead>
                  <TableHead>Last check</TableHead>
                  <TableHead className="bg-card sticky right-0 z-10 text-right">
                    Actions
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {backends.map((backend) => {
                  const busy = busyAction?.startsWith(backend.id) ?? false;
                  const kind = busyAction?.split(':')[1];
                  const weightValue =
                    weightEdits[backend.id] ?? String(backend.weight);
                  return (
                    <TableRow
                      key={backend.id}
                      className={cn(!backend.enabled && 'opacity-60')}
                    >
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <span
                            className={cn(
                              'size-2 rounded-full',
                              backend.health === 'healthy'
                                ? 'bg-emerald-500'
                                : backend.health === 'unhealthy'
                                  ? 'bg-red-500'
                                  : 'bg-amber-500'
                            )}
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium">{backend.name}</p>
                            <p
                              className="text-muted-foreground max-w-[200px] truncate font-mono text-[10px]"
                              title={backend.host}
                            >
                              {backend.host}
                            </p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">{backend.region}</TableCell>
                      <TableCell>
                        <HealthBadge
                          health={backend.health}
                          enabled={backend.enabled}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="space-y-1">
                          <CircuitBadge state={backend.circuit} />
                          {backend.circuit !== 'closed' ? (
                            <p className="text-muted-foreground text-[10px]">
                              {backend.circuitDetails.consecutiveFailures} failures
                            </p>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {formatMs(backend.responseTimeMs)}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {formatNumber(backend.requestCount)}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {formatPercent(backend.successRate)}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        <span
                          className={cn(
                            backend.failureCount > 0 &&
                              'text-red-600 dark:text-red-400'
                          )}
                        >
                          {formatNumber(backend.failureCount)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Input
                            type="number"
                            min={1}
                            max={100}
                            step={1}
                            value={weightValue}
                            aria-label={`Routing weight for ${backend.name}`}
                            className="h-7 w-16 px-2 text-xs"
                            onChange={(event) =>
                              setWeightEdits((current) => ({
                                ...current,
                                [backend.id]: event.target.value
                              }))
                            }
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => saveWeight(backend)}
                            disabled={
                              weightEdits[backend.id] === undefined || busy
                            }
                            aria-label={`Save weight for ${backend.name}`}
                            title="Save weight"
                          >
                            {kind === 'weight' ? (
                              <RefreshCw className="animate-spin" />
                            ) : (
                              <Save />
                            )}
                          </Button>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <span
                            className="text-muted-foreground text-xs"
                            title={backend.lastHealthCheckAt ?? undefined}
                          >
                            {formatRelative(backend.lastHealthCheckAt)}
                          </span>
                          {backend.lastHealthCheckError ? (
                            <span
                              className="size-1.5 rounded-full bg-amber-500"
                              title={backend.lastHealthCheckError}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="bg-card sticky right-0 z-10">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => void action(backend, 'check')}
                            disabled={busy}
                            title="Run health check"
                            aria-label={`Run health check for ${backend.name}`}
                          >
                            <RefreshCw
                              className={cn(
                                kind === 'check' && 'animate-spin'
                              )}
                            />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => void action(backend, 'reset')}
                            disabled={busy || backend.circuit === 'closed'}
                            title="Reset circuit breaker"
                            aria-label={`Reset circuit breaker for ${backend.name}`}
                          >
                            <RotateCcw />
                          </Button>
                          <Switch
                            checked={backend.enabled}
                            onCheckedChange={(checked) =>
                              requestToggle(backend, checked)
                            }
                            disabled={busy}
                            aria-label={`${backend.enabled ? 'Disable' : 'Enable'} ${backend.name}`}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-3 md:grid-cols-3">
        {[
          {
            icon: SlidersHorizontal,
            title: 'Weighted routing',
            text: 'Weights are applied immediately when the strategy is Weighted Round Robin. In equal Round Robin they are stored for later use.'
          },
          {
            icon: Check,
            title: 'Health is authoritative',
            text: 'Even when enabled, a backend is excluded until health checks recover past the configured threshold. Circuit breakers add a second safety layer.'
          },
          {
            icon: Zap,
            title: 'Health check budget',
            text: 'Checks run on the configured interval with jitter and bounded concurrency, so upstream services are never flooded by probes.'
          }
        ].map((item) => (
          <Card key={item.title} className="gap-0 py-0 shadow-none">
            <CardContent className="space-y-2 px-4 py-4">
              <span className="bg-primary/10 text-primary flex size-8 items-center justify-center rounded-lg">
                <item.icon className="size-4" />
              </span>
              <p className="text-sm font-medium">{item.title}</p>
              <p className="text-muted-foreground text-xs leading-relaxed">
                {item.text}
              </p>
            </CardContent>
          </Card>
        ))}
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
