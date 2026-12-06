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
import type {
  ErrorLog,
  RequestLog,
  RequestOutcome
} from '../types';
import {
  formatDateTime,
  formatMs,
  formatRelative
} from '../lib/format';
import { OutcomeBadge, StatusCode } from '../components/Badges';
import { EmptyState, ErrorBanner, PageLoader } from '../components/Feedback';
import { useToast } from '../contexts/ToastContext';

type Tab = 'requests' | 'errors';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const OUTCOMES: Array<{ value: RequestOutcome | ''; label: string }> = [
  { value: '', label: 'All outcomes' },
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
  const [outcome, setOutcome] = useState<RequestOutcome | ''>('');
  const [backendId, setBackendId] = useState('');
  const [method, setMethod] = useState('');
  const [statusClass, setStatusClass] = useState<
    '2xx' | '3xx' | '4xx' | '5xx' | 'aborted' | ''
  >('');
  const [limit, setLimit] = useState(100);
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
              limit,
              outcome: outcome || undefined,
              backendId: backendId || undefined,
              method: method || undefined,
              statusClass: statusClass || undefined
            },
            controller.signal
          );
          if (disposed) return;
          setRequestRows(data.items);
          setCapacity(data.capacity);
        } else {
          const data = await api.errors(limit, controller.signal);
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
  }, [tab, outcome, backendId, method, statusClass, limit, autoRefresh, refreshToken]);

  const activeFilters = useMemo(
    () =>
      Boolean(
        outcome || backendId || method || statusClass || limit !== 100
      ),
    [outcome, backendId, method, statusClass, limit]
  );

  const clearFilters = (): void => {
    setOutcome('');
    setBackendId('');
    setMethod('');
    setStatusClass('');
    setLimit(100);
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
    <div className="page-stack">
      {error ? <ErrorBanner message={error} onRetry={() => setRefreshToken((v) => v + 1)} /> : null}

      <div className="toolbar logs-toolbar">
        <div className="tab-switcher" role="tablist" aria-label="Log type">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'requests'}
            className={tab === 'requests' ? 'active' : ''}
            onClick={() => {
              setTab('requests');
              setExpanded(null);
            }}
          >
            <ScrollText size={15} />
            Request log
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'errors'}
            className={tab === 'errors' ? 'active' : ''}
            onClick={() => {
              setTab('errors');
              setExpanded(null);
            }}
          >
            <AlertTriangle size={15} />
            Errors
          </button>
        </div>
        <div className="toolbar-actions">
          <span className="updated-text">
            Updated {lastUpdated ? formatRelative(lastUpdated) : '—'}
          </span>
          <label className="auto-refresh">
            <span className={`switch ${autoRefresh ? 'on' : ''}`}>
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(event) => setAutoRefresh(event.target.checked)}
                aria-label="Auto-refresh logs"
              />
              <span className="switch-thumb" />
            </span>
            Auto-refresh
          </label>
          <button
            type="button"
            className="button ghost"
            onClick={() => setRefreshToken((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      <section className="panel logs-panel">
        <header className="panel-header filter-header">
          <div className="panel-title">
            <span className="panel-icon" aria-hidden="true">
              <ListFilter size={18} />
            </span>
            <div>
              <h2>{tab === 'requests' ? 'Request telemetry' : 'Error timeline'}</h2>
              <p>
                Bounded in-memory buffer · last {capacity} entries retained per
                stream
              </p>
            </div>
          </div>
          {tab === 'requests' ? (
            <div className="filter-row">
              <label>
                <span className="sr-only">Outcome</span>
                <select
                  value={outcome}
                  onChange={(event) =>
                    setOutcome(event.target.value as RequestOutcome | '')
                  }
                >
                  {OUTCOMES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="sr-only">Backend</span>
                <select
                  value={backendId}
                  onChange={(event) => setBackendId(event.target.value)}
                >
                  <option value="">All backends</option>
                  {backends.map((backend) => (
                    <option key={backend.id} value={backend.id}>
                      {backend.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="sr-only">HTTP method</span>
                <select
                  value={method}
                  onChange={(event) => setMethod(event.target.value)}
                >
                  <option value="">All methods</option>
                  {METHODS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="sr-only">Status class</span>
                <select
                  value={statusClass}
                  onChange={(event) =>
                    setStatusClass(
                      event.target.value as
                        | '2xx'
                        | '3xx'
                        | '4xx'
                        | '5xx'
                        | 'aborted'
                        | ''
                    )
                  }
                >
                  <option value="">All statuses</option>
                  <option value="2xx">2xx</option>
                  <option value="3xx">3xx</option>
                  <option value="4xx">4xx</option>
                  <option value="5xx">5xx</option>
                  <option value="aborted">Aborted</option>
                </select>
              </label>
              <label>
                <span className="sr-only">Row limit</span>
                <select
                  value={limit}
                  onChange={(event) => setLimit(Number(event.target.value))}
                >
                  <option value={50}>50 rows</option>
                  <option value={100}>100 rows</option>
                  <option value={250}>250 rows</option>
                  <option value={500}>500 rows</option>
                </select>
              </label>
              {activeFilters ? (
                <button type="button" className="button tiny ghost" onClick={clearFilters}>
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <div className="filter-row">
              <label>
                <span className="sr-only">Row limit</span>
                <select
                  value={limit}
                  onChange={(event) => setLimit(Number(event.target.value))}
                >
                  <option value={50}>50 rows</option>
                  <option value={100}>100 rows</option>
                  <option value={250}>250 rows</option>
                  <option value={500}>500 rows</option>
                </select>
              </label>
            </div>
          )}
        </header>

        {loading && !requestRows.length && !errorRows.length ? (
          <PageLoader label="Reading gateway telemetry" />
        ) : tab === 'requests' ? (
          requestRows.length === 0 ? (
            <EmptyState
              title="No matching requests"
              message="Requests appear after API traffic reaches the gateway. Adjust filters if you expect data."
              icon={<SearchX size={22} />}
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table logs-table">
                <thead>
                  <tr>
                    <th aria-label="Expand" />
                    <th>Time</th>
                    <th>Method</th>
                    <th>Route</th>
                    <th>Status</th>
                    <th>Latency</th>
                    <th>Backend</th>
                    <th>Region</th>
                    <th>Outcome</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {requestRows.map((request) => {
                    const key = `${request.requestId}-${request.timestamp}`;
                    const open = expanded === key;
                    return (
                      <Fragment key={key}>
                        <tr className={open ? 'row-open' : ''}>
                          <td>
                            <button
                              type="button"
                              className="icon-button tiny"
                              aria-expanded={open}
                              aria-label={open ? 'Hide request details' : 'Show request details'}
                              onClick={() => setExpanded(open ? null : key)}
                            >
                              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          </td>
                          <td data-label="Time" className="mono nowrap" title={formatDateTime(request.timestamp)}>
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
                          <td data-label="Latency" className="mono nowrap">
                            {formatMs(request.durationMs)}
                          </td>
                          <td data-label="Backend">{request.backendName ?? '—'}</td>
                          <td data-label="Region">{request.region ?? '—'}</td>
                          <td data-label="Outcome">
                            <OutcomeBadge outcome={request.outcome} />
                          </td>
                          <td data-label="Error" className="mono error-code-cell">
                            {request.errorCode ?? '—'}
                          </td>
                        </tr>
                        {open ? (
                          <tr className="detail-row">
                            <td colSpan={10}>
                              <div className="request-detail">
                                <div>
                                  <span>Request ID</span>
                                  <strong className="mono">{request.requestId}</strong>
                                  <button
                                    type="button"
                                    className="icon-button tiny"
                                    onClick={() =>
                                      void handleCopy(request.requestId, 'Request ID')
                                    }
                                    aria-label="Copy request ID"
                                  >
                                    <Copy size={13} />
                                  </button>
                                </div>
                                <div>
                                  <span>Timestamp</span>
                                  <strong>{formatDateTime(request.timestamp)}</strong>
                                </div>
                                <div>
                                  <span>Backend</span>
                                  <strong>
                                    {request.backendName ?? 'Gateway'} ({request.backendId ?? 'none'})
                                  </strong>
                                </div>
                                <div>
                                  <span>Route</span>
                                  <strong className="mono">{request.path}</strong>
                                </div>
                                <div>
                                  <span>Error code</span>
                                  <strong className="mono">{request.errorCode ?? 'none'}</strong>
                                </div>
                                <div>
                                  <span>Duration</span>
                                  <strong>{formatMs(request.durationMs)}</strong>
                                </div>
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : errorRows.length === 0 ? (
          <EmptyState
            title="No errors recorded"
            message="Gateway, backend and health-check errors will appear here."
          />
        ) : (
          <div className="table-scroll">
            <table className="data-table logs-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Phase</th>
                  <th>Code</th>
                  <th>Message</th>
                  <th>Backend</th>
                  <th>Route</th>
                  <th>Request ID</th>
                </tr>
              </thead>
              <tbody>
                {errorRows.map((entry) => (
                  <tr key={`${entry.requestId}-${entry.code}-${entry.timestamp}`}>
                    <td data-label="Time" className="mono nowrap" title={formatDateTime(entry.timestamp)}>
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </td>
                    <td data-label="Phase">
                      <span className={`phase-chip ${entry.phase}`}>{entry.phase}</span>
                    </td>
                    <td data-label="Code" className="mono">
                      {entry.code}
                    </td>
                    <td data-label="Message" className="error-message-cell">
                      {entry.message}
                    </td>
                    <td data-label="Backend">{entry.backendId ?? 'gateway'}</td>
                    <td data-label="Route" className="route-cell">
                      {entry.path ?? '—'}
                    </td>
                    <td data-label="Request ID" className="mono nowrap">
                      <button
                        type="button"
                        className="link-like"
                        onClick={() => void handleCopy(entry.requestId, 'Request ID')}
                        title={entry.requestId}
                      >
                        {entry.requestId.slice(0, 18)}
                        {entry.requestId.length > 18 ? '…' : ''}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
