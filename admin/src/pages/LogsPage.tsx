import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  ListFilter,
  RefreshCw,
  ScrollText,
  SearchX
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { usePolling } from '../lib/hooks';
import type { ErrorLog, RequestLog, RequestOutcome } from '../types';
import { formatDateTime, formatMs, formatRelative } from '../lib/format';
import { OutcomeBadge, StatusCode } from '../components/Badges';
import { EmptyState, ErrorBanner, PageLoader } from '../components/Feedback';
import { useToast } from '../contexts/ToastContext';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
import {
  Tabs,
  TabsList,
  TabsTrigger
} from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

type Tab = 'requests' | 'errors';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const OUTCOMES: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All outcomes' },
  { value: 'success', label: 'Success' },
  { value: 'client_error', label: 'Client error' },
  { value: 'server_error', label: 'Server error' },
  { value: 'aborted', label: 'Aborted' }
];

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

export function LogsPage() {
  const { push } = useToast();
  const [tab, setTab] = useState<Tab>('requests');
  const [outcome, setOutcome] = useState('all');
  const [backendId, setBackendId] = useState('all');
  const [method, setMethod] = useState('all');
  const [statusClass, setStatusClass] = useState('all');
  const [limit, setLimit] = useState('100');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [requestRows, setRequestRows] = useState<RequestLog[]>([]);
  const [errorRows, setErrorRows] = useState<ErrorLog[]>([]);
  const [capacity, setCapacity] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);

  const backendsPoll = usePolling((signal) => api.backends(signal), 30_000);
  const backends = backendsPoll.data?.backends ?? [];
  const rowLimit = Number(limit);

  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let timer: number | null = null;

    const load = async (initial: boolean): Promise<void> => {
      if (initial) setLoading(true);
      try {
        if (tab === 'requests') {
          const data = await api.logs(
            {
              limit: rowLimit,
              outcome:
                outcome === 'all' ? undefined : (outcome as RequestOutcome),
              backendId: backendId === 'all' ? undefined : backendId,
              method: method === 'all' ? undefined : method,
              statusClass:
                statusClass === 'all'
                  ? undefined
                  : (statusClass as
                      | '2xx'
                      | '3xx'
                      | '4xx'
                      | '5xx'
                      | 'aborted')
            },
            controller.signal
          );
          if (disposed) return;
          setRequestRows(data.items);
          setCapacity(data.capacity);
        } else {
          const data = await api.errors(rowLimit, controller.signal);
          if (disposed) return;
          setErrorRows(data.items);
          setCapacity(data.capacity);
        }
        setError(null);
        setLastUpdated(new Date());
      } catch (err) {
        if (disposed) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(
          err instanceof ApiError ? err.message : 'Unable to load gateway logs.'
        );
      } finally {
        if (!disposed) setLoading(false);
      }
    };

    void load(true);
    if (autoRefresh) {
      timer = window.setInterval(() => {
        if (!document.hidden) void load(false);
      }, 5_000);
    }
    return () => {
      disposed = true;
      controller.abort();
      if (timer) window.clearInterval(timer);
    };
  }, [
    tab,
    outcome,
    backendId,
    method,
    statusClass,
    rowLimit,
    autoRefresh,
    refreshToken
  ]);

  const activeFilters = useMemo(
    () =>
      outcome !== 'all' ||
      backendId !== 'all' ||
      method !== 'all' ||
      statusClass !== 'all' ||
      limit !== '100',
    [outcome, backendId, method, statusClass, limit]
  );

  const clearFilters = (): void => {
    setOutcome('all');
    setBackendId('all');
    setMethod('all');
    setStatusClass('all');
    setLimit('100');
  };

  const handleCopy = async (text: string, label: string): Promise<void> => {
    try {
      await copyText(text);
      push(`${label} copied to clipboard.`, 'info');
    } catch {
      push('Clipboard access is unavailable in this browser.', 'warning');
    }
  };

  return (
    <div className="space-y-4">
      {error ? (
        <ErrorBanner
          message={error}
          onRetry={() => setRefreshToken((value) => value + 1)}
        />
      ) : null}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <TabsList>
            <TabsTrigger value="requests">
              <ScrollText /> Request log
            </TabsTrigger>
            <TabsTrigger value="errors">
              <AlertTriangle /> Errors
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs">
            Updated {lastUpdated ? formatRelative(lastUpdated) : '—'}
          </span>
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={autoRefresh}
              onCheckedChange={setAutoRefresh}
              aria-label="Auto-refresh logs"
            />
            Auto-refresh
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRefreshToken((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw className={loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
        </div>
      </div>

      <Card className="gap-0 py-0 shadow-none">
        <CardHeader className="gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <ListFilter className="size-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">
                  {tab === 'requests' ? 'Request telemetry' : 'Error timeline'}
                </h2>
                <p className="text-muted-foreground text-xs">
                  Bounded in-memory buffer · last {capacity} entries retained per
                  stream
                </p>
              </div>
            </div>
            {activeFilters ? (
              <Button type="button" variant="ghost" size="xs" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            {tab === 'requests' ? (
              <>
                <Select value={outcome} onValueChange={setOutcome}>
                  <SelectTrigger size="sm" className="w-[150px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {OUTCOMES.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={backendId} onValueChange={setBackendId}>
                  <SelectTrigger size="sm" className="w-[150px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All backends</SelectItem>
                    {backends.map((backend) => (
                      <SelectItem key={backend.id} value={backend.id}>
                        {backend.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger size="sm" className="w-[140px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All methods</SelectItem>
                    {METHODS.map((item) => (
                      <SelectItem key={item} value={item}>
                        {item}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={statusClass} onValueChange={setStatusClass}>
                  <SelectTrigger size="sm" className="w-[140px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="2xx">2xx</SelectItem>
                    <SelectItem value="3xx">3xx</SelectItem>
                    <SelectItem value="4xx">4xx</SelectItem>
                    <SelectItem value="5xx">5xx</SelectItem>
                    <SelectItem value="aborted">Aborted</SelectItem>
                  </SelectContent>
                </Select>
              </>
            ) : null}
            <Select value={limit} onValueChange={setLimit}>
              <SelectTrigger size="sm" className="w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="50">50 rows</SelectItem>
                <SelectItem value="100">100 rows</SelectItem>
                <SelectItem value="250">250 rows</SelectItem>
                <SelectItem value="500">500 rows</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {loading && !requestRows.length && !errorRows.length ? (
            <PageLoader label="Reading gateway telemetry" />
          ) : tab === 'requests' ? (
            requestRows.length === 0 ? (
              <EmptyState
                title="No matching requests"
                message="Requests appear after API traffic reaches the gateway. Adjust filters if you expect data."
                icon={<SearchX className="size-5" />}
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead aria-label="Expand" />
                    <TableHead>Time</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Route</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Latency</TableHead>
                    <TableHead>Backend</TableHead>
                    <TableHead>Region</TableHead>
                    <TableHead>Outcome</TableHead>
                    <TableHead>Error</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {requestRows.map((request) => {
                    const key = `${request.requestId}-${request.timestamp}`;
                    const open = expanded === key;
                    return (
                      <Fragment key={key}>
                        <TableRow>
                          <TableCell className="w-8">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-expanded={open}
                              aria-label={
                                open ? 'Hide request details' : 'Show request details'
                              }
                              onClick={() => setExpanded(open ? null : key)}
                            >
                              {open ? <ChevronDown /> : <ChevronRight />}
                            </Button>
                          </TableCell>
                          <TableCell
                            className="text-muted-foreground font-mono text-xs"
                            title={formatDateTime(request.timestamp)}
                          >
                            {new Date(request.timestamp).toLocaleTimeString()}
                          </TableCell>
                          <TableCell>
                            <Badge variant="neutral" className="font-mono">
                              {request.method}
                            </Badge>
                          </TableCell>
                          <TableCell
                            className="max-w-[300px] truncate font-mono text-xs"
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
                          <TableCell className="text-xs">
                            {request.backendName ?? '—'}
                          </TableCell>
                          <TableCell className="text-xs">
                            {request.region ?? '—'}
                          </TableCell>
                          <TableCell>
                            <OutcomeBadge outcome={request.outcome} />
                          </TableCell>
                          <TableCell className="text-muted-foreground font-mono text-xs">
                            {request.errorCode ?? '—'}
                          </TableCell>
                        </TableRow>
                        {open ? (
                          <TableRow className="bg-muted/30 hover:bg-muted/30">
                            <TableCell colSpan={10} className="py-3">
                              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                <div>
                                  <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                                    Request ID
                                  </p>
                                  <div className="flex items-center gap-1">
                                    <strong className="font-mono text-xs">
                                      {request.requestId}
                                    </strong>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-xs"
                                      onClick={() =>
                                        void handleCopy(request.requestId, 'Request ID')
                                      }
                                      aria-label="Copy request ID"
                                    >
                                      <Copy />
                                    </Button>
                                  </div>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                                    Timestamp
                                  </p>
                                  <strong className="text-xs">
                                    {formatDateTime(request.timestamp)}
                                  </strong>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                                    Backend
                                  </p>
                                  <strong className="text-xs">
                                    {request.backendName ?? 'Gateway'} (
                                    {request.backendId ?? 'none'})
                                  </strong>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                                    Route
                                  </p>
                                  <strong className="font-mono text-xs">
                                    {request.path}
                                  </strong>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                                    Error code
                                  </p>
                                  <strong className="font-mono text-xs">
                                    {request.errorCode ?? 'none'}
                                  </strong>
                                </div>
                                <div>
                                  <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                                    Duration
                                  </p>
                                  <strong className="text-xs">
                                    {formatMs(request.durationMs)}
                                  </strong>
                                </div>
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            )
          ) : errorRows.length === 0 ? (
            <EmptyState
              title="No errors recorded"
              message="Gateway, backend and health-check errors will appear here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Phase</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead>Backend</TableHead>
                  <TableHead>Route</TableHead>
                  <TableHead>Request ID</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {errorRows.map((entry) => (
                  <TableRow key={`${entry.requestId}-${entry.code}-${entry.timestamp}`}>
                    <TableCell
                      className="text-muted-foreground font-mono text-xs"
                      title={formatDateTime(entry.timestamp)}
                    >
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          entry.phase === 'gateway'
                            ? 'destructive'
                            : entry.phase === 'health'
                              ? 'warning'
                              : 'info'
                        }
                      >
                        {entry.phase}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {entry.code}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'max-w-[380px] truncate text-xs',
                        entry.phase === 'gateway'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-muted-foreground'
                      )}
                      title={entry.message}
                    >
                      {entry.message}
                    </TableCell>
                    <TableCell className="text-xs">
                      {entry.backendId ?? 'gateway'}
                    </TableCell>
                    <TableCell
                      className="max-w-[240px] truncate font-mono text-xs"
                      title={entry.path ?? undefined}
                    >
                      {entry.path ?? '—'}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      <button
                        type="button"
                        className="text-primary underline-offset-4 hover:underline"
                        onClick={() => void handleCopy(entry.requestId, 'Request ID')}
                        title={entry.requestId}
                      >
                        {entry.requestId.slice(0, 18)}
                        {entry.requestId.length > 18 ? '…' : ''}
                      </button>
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
