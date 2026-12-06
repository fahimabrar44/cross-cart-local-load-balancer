import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';

export function PageLoader({ label = 'Loading control plane' }: { label?: string }) {
  return (
    <div className="page-loader" role="status" aria-live="polite">
      <div className="loader-mark">
        <span />
        <span />
        <span />
      </div>
      <p>{label}</p>
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="error-banner" role="alert">
      <AlertTriangle size={19} aria-hidden="true" />
      <div>
        <strong>Unable to refresh data</strong>
        <span>{message}</span>
      </div>
      {onRetry ? (
        <button type="button" className="button small ghost" onClick={onRetry}>
          <RefreshCw size={14} /> Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  message,
  icon,
  action
}: {
  title: string;
  message: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon ?? <Inbox size={22} />}</div>
      <h3>{title}</h3>
      <p>{message}</p>
      {action}
    </div>
  );
}

export function InlineSpinner({ label }: { label?: string }) {
  return (
    <span className="inline-loading">
      <span className="spinner" aria-hidden="true" />
      {label ? <span>{label}</span> : null}
    </span>
  );
}
