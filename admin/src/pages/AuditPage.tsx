import { useMemo, useState } from 'react';
import { RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { usePolling } from '../lib/hooks';
import { useLive } from '../contexts/LiveContext';
import type { AdminRole } from '../types';
import { formatDateTime, formatRelative, roleLabel } from '../lib/format';
import { AccessDenied } from '../components/AccessDenied';
import { EmptyState, ErrorBanner, PageLoader } from '../components/Feedback';
import { useAuth } from '../contexts/AuthContext';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';

function outcomeVariant(
  outcome: 'success' | 'denied' | 'failure'
): 'success' | 'warning' | 'destructive' {
  if (outcome === 'success') return 'success';
  if (outcome === 'denied') return 'warning';
  return 'destructive';
}

export function AuditPage() {
  const { user } = useAuth();
  const live = useLive();
  const [query, setQuery] = useState('');
  const audit = usePolling((signal) => api.audit(250, signal), 20_000, [
    live.auditRevision
  ]);

  const items = useMemo(() => {
    const all = audit.data?.items ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((entry) =>
      [entry.actor, entry.action, entry.target, entry.requestId, entry.role]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle))
    );
  }, [audit.data?.items, query]);

  if (user?.role !== 'superadmin') return <AccessDenied />;

  if (audit.loading && !audit.data) {
    return <PageLoader label="Reading administrator audit trail" />;
  }

  return (
    <div className="space-y-4">
      {audit.error ? (
        <ErrorBanner message={audit.error} onRetry={audit.refresh} />
      ) : null}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="info" className="gap-1.5">
            <ShieldCheck className="size-3" />
            Super Admin visibility
          </Badge>
          <Badge variant={audit.data?.durable ? 'success' : 'neutral'}>
            {audit.data?.durable ? 'MongoDB durable trail' : 'In-memory buffer'}
          </Badge>
          <span className="text-muted-foreground text-xs">
            {audit.data?.items.length ?? 0} of {audit.data?.capacity ?? 0} retained
            actions · updated{' '}
            {audit.lastUpdated ? formatRelative(audit.lastUpdated) : '—'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              type="search"
              placeholder="Search actor, action, target…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-9 w-full pl-8 sm:w-64"
              aria-label="Search audit trail"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={audit.refresh}
            disabled={audit.loading}
          >
            <RefreshCw className={audit.loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
        </div>
      </div>

      <div className="bg-muted/40 flex items-start gap-3 rounded-xl border px-4 py-3">
        <ShieldCheck className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="text-xs">
          <p className="font-medium">Administrative accountability</p>
          <p className="text-muted-foreground">
            Login attempts, backend changes, routing updates, maintenance mode and
            session revocation are recorded here.
            {audit.data?.durable
              ? ' Events are written to MongoDB and retained according to the configured TTL.'
              : ' The audit buffer is in-memory and resets when this instance restarts; configure MongoDB for durable retention.'}
          </p>
        </div>
      </div>

      <Card className="gap-0 py-0 shadow-none">
        <CardHeader className="px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
              <ShieldCheck className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Audit trail</h2>
              <p className="text-muted-foreground text-xs">
                Newest administrative actions on this gateway
              </p>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {items.length === 0 ? (
            <EmptyState
              title="No audit events"
              message={
                query
                  ? 'No actions match this search. Try a different term.'
                  : 'Administrative actions will be recorded here as they occur.'
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead>Request ID</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell
                      className="text-muted-foreground font-mono text-xs"
                      title={formatDateTime(entry.timestamp)}
                    >
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </TableCell>
                    <TableCell className="text-xs font-medium">
                      {entry.actor}
                    </TableCell>
                    <TableCell className="text-xs">
                      {roleLabel(entry.role as AdminRole | 'unknown')}
                    </TableCell>
                    <TableCell>
                      <Badge variant="neutral" className="font-mono">
                        {entry.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate text-xs">
                      {entry.target ?? '—'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={outcomeVariant(entry.outcome)}>
                        {entry.outcome}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className="text-muted-foreground max-w-[320px] truncate text-xs"
                      title={Object.entries(entry.details)
                        .map(([key, value]) => `${key}=${String(value)}`)
                        .join(' · ')}
                    >
                      {Object.keys(entry.details).length
                        ? Object.entries(entry.details)
                            .map(([key, value]) => `${key}=${String(value)}`)
                            .join(' · ')
                        : '—'}
                    </TableCell>
                    <TableCell className="text-muted-foreground max-w-[140px] truncate font-mono text-[10px]">
                      <span title={entry.requestId}>
                        {entry.requestId.slice(0, 16)}…
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
