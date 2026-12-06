import type {
  CircuitState,
  HealthStatus,
  RequestOutcome
} from '../types';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export function HealthBadge({
  health,
  enabled = true
}: {
  health: HealthStatus;
  enabled?: boolean;
}) {
  if (!enabled) {
    return (
      <Badge variant="neutral">
        <span className="bg-muted-foreground size-1.5 rounded-full" />
        Disabled
      </Badge>
    );
  }
  if (health === 'healthy') {
    return (
      <Badge variant="success">
        <span className="size-1.5 rounded-full bg-current" />
        Healthy
      </Badge>
    );
  }
  if (health === 'unhealthy') {
    return (
      <Badge variant="destructive">
        <span className="size-1.5 rounded-full bg-current" />
        Unhealthy
      </Badge>
    );
  }
  return (
    <Badge variant="warning">
      <span className="size-1.5 rounded-full bg-current" />
      Checking
    </Badge>
  );
}

export function CircuitBadge({ state }: { state: CircuitState }) {
  if (state === 'open') {
    return <Badge variant="destructive">Breaker open</Badge>;
  }
  if (state === 'half_open') {
    return <Badge variant="warning">Half-open</Badge>;
  }
  return <Badge variant="neutral">Breaker closed</Badge>;
}

export function OutcomeBadge({ outcome }: { outcome: RequestOutcome }) {
  if (outcome === 'success') return <Badge variant="success">Success</Badge>;
  if (outcome === 'client_error')
    return <Badge variant="warning">Client error</Badge>;
  if (outcome === 'aborted') return <Badge variant="neutral">Aborted</Badge>;
  return <Badge variant="destructive">Server error</Badge>;
}

export function StatusCode({ status }: { status: number }) {
  const tone =
    status >= 500
      ? 'text-red-600 dark:text-red-400'
      : status >= 400
        ? 'text-amber-600 dark:text-amber-400'
        : status >= 300
          ? 'text-sky-600 dark:text-sky-400'
          : 'text-emerald-600 dark:text-emerald-400';
  return (
    <span className={cn('font-mono text-xs font-semibold', tone)}>{status}</span>
  );
}
