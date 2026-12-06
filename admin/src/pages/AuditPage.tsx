import { useMemo, useState } from 'react';
import { RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { usePolling } from '../lib/hooks';
import type { AdminRole } from '../types';
import {
  formatDateTime,
  formatRelative,
  roleLabel
} from '../lib/format';
import { AccessDenied } from '../components/AccessDenied';
import { EmptyState, ErrorBanner, PageLoader } from '../components/Feedback';
import { useAuth } from '../contexts/AuthContext';

function outcomeClass(outcome: 'success' | 'denied' | 'failure'): string {
  if (outcome === 'success') return 'badge success subtle';
  if (outcome === 'denied') return 'badge warning subtle';
  return 'badge danger subtle';
}

export function AuditPage() {
  const { user } = useAuth();
  const [query, setQuery] = useState('');
  const audit = usePolling((signal) => api.audit(250, signal), 5_000);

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
    <div className="page-stack">
      {audit.error ? <ErrorBanner message={audit.error} onRetry={audit.refresh} /> : null}

      <div className="toolbar">
        <div className="toolbar-copy">
          <div className="strategy-chip">
            <ShieldCheck size={14} />
            Super Admin visibility
          </div>
          <span className="updated-text">
            {audit.data?.items.length ?? 0} of {audit.data?.capacity ?? 0} retained
            actions · updated {audit.lastUpdated ? formatRelative(audit.lastUpdated) : '—'}
          </span>
        </div>
        <div className="toolbar-actions">
          <label className="search-field">
            <Search size={15} />
            <span className="sr-only">Search audit trail</span>
            <input
              type="search"
              placeholder="Search actor, action, target…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="button ghost"
            onClick={audit.refresh}
            disabled={audit.loading}
          >
            <RefreshCw size={15} className={audit.loading ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      <div className="info-strip subtle">
        <ShieldCheck size={18} />
        <div>
          <strong>Administrative accountability</strong>
          <span>
            Login attempts, backend changes, routing updates, maintenance mode
            and session revocation are recorded here. The audit buffer is
            in-memory and resets when this instance restarts.
          </span>
        </div>
      </div>

      <section className="panel">
        <header className="panel-header">
          <div className="panel-title">
            <span className="panel-icon"><ShieldCheck size={18} /></span>
            <div>
              <h2>Audit trail</h2>
              <p>Newest administrative actions on this gateway instance</p>
            </div>
          </div>
        </header>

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
          <div className="table-scroll">
            <table className="data-table audit-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Role</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Outcome</th>
                  <th>Details</th>
                  <th>Request ID</th>
                </tr>
              </thead>
              <tbody>
                {items.map((entry) => (
                  <tr key={entry.id}>
                    <td
                      data-label="Time"
                      className="mono nowrap"
                      title={formatDateTime(entry.timestamp)}
                    >
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </td>
                    <td data-label="Actor">
                      <strong>{entry.actor}</strong>
                    </td>
                    <td data-label="Role">
                      {roleLabel(entry.role as AdminRole | 'unknown')}
                    </td>
                    <td data-label="Action">
                      <span className="audit-action">{entry.action}</span>
                    </td>
                    <td data-label="Target">{entry.target ?? '—'}</td>
                    <td data-label="Outcome">
                      <span className={outcomeClass(entry.outcome)}>
                        {entry.outcome}
                      </span>
                    </td>
                    <td data-label="Details">
                      {Object.keys(entry.details).length ? (
                        <span className="audit-details">
                          {Object.entries(entry.details)
                            .map(([key, value]) => `${key}=${String(value)}`)
                            .join(' · ')}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td data-label="Request ID" className="mono audit-request-id">
                      <span title={entry.requestId}>{entry.requestId.slice(0, 16)}…</span>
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
