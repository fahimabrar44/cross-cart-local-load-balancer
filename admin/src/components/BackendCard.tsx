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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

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
    <Card
      className={cn(
        'gap-0 py-0 shadow-none transition-colors',
        backend.health === 'unhealthy' && 'border-red-500/35',
        backend.health === 'unknown' && 'border-amber-500/30',
        !backend.enabled && 'opacity-70'
      )}
    >
      <CardHeader className="gap-2 px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="bg-muted text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-lg">
              <Server className="size-[18px]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold">{backend.name}</h3>
                {showWeight ? (
                  <Badge variant="info">w{backend.weight}</Badge>
                ) : null}
              </div>
              <p
                className="text-muted-foreground truncate font-mono text-[11px]"
                title={backend.host}
              >
                {backend.host}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <HealthBadge health={backend.health} enabled={backend.enabled} />
            <CircuitBadge state={backend.circuit} />
          </div>
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          <span className="inline-flex items-center gap-1">
            <MapPin className="size-3" />
            {backend.region}
          </span>
          <span className="inline-flex items-center gap-1">
            <Activity className="size-3" />
            {backend.activeConnections} active
          </span>
          <span title={backend.lastHealthCheckAt ?? undefined}>
            Checked {formatRelative(backend.lastHealthCheckAt)}
          </span>
        </div>
      </CardHeader>

      <CardContent className="grid grid-cols-4 gap-2 px-4 py-3">
        {[
          ['Latency', formatMs(backend.responseTimeMs)],
          ['Requests', formatNumber(backend.requestCount)],
          ['Success', formatPercent(backend.successRate, 1)],
          ['Failures', formatNumber(backend.failureCount)]
        ].map(([label, value]) => (
          <div key={label} className="space-y-0.5">
            <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
              {label}
            </p>
            <p
              className={cn(
                'font-mono text-sm font-medium',
                label === 'Failures' &&
                  backend.failureCount > 0 &&
                  'text-red-600 dark:text-red-400'
              )}
            >
              {value}
            </p>
          </div>
        ))}
        {backend.lastHealthCheckError ? (
          <div
            className="text-destructive col-span-4 flex items-start gap-1.5 rounded-md bg-red-500/5 px-2 py-1.5 text-[11px]"
            title={backend.lastHealthCheckError}
          >
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span className="line-clamp-2">{backend.lastHealthCheckError}</span>
          </div>
        ) : null}
      </CardContent>

      <CardFooter className="justify-between gap-2 px-4 py-2.5">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onHealthCheck(backend)}
            disabled={isBusy}
            title="Run a health check now"
          >
            <RefreshCw
              className={cn(
                'size-3.5',
                isBusy && action === 'check' && 'animate-spin'
              )}
            />
            Check
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onResetCircuit(backend)}
            disabled={isBusy || backend.circuit === 'closed'}
            title="Reset the circuit breaker"
          >
            <RotateCcw className="size-3.5" />
            Reset
          </Button>
        </div>
        <label
          className="flex items-center gap-2 text-xs"
          title={
            backend.enabled ? 'Remove from rotation' : 'Add to rotation'
          }
        >
          <span className="text-muted-foreground">
            {backend.enabled ? 'Enabled' : 'Disabled'}
          </span>
          <Switch
            checked={backend.enabled}
            onCheckedChange={(checked) => onToggle(backend, checked)}
            disabled={isBusy}
            aria-label={`${backend.enabled ? 'Disable' : 'Enable'} ${backend.name}`}
          />
        </label>
      </CardFooter>
    </Card>
  );
}
