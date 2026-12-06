import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  GitBranch,
  KeyRound,
  RefreshCw,
  Save,
  Scale,
  ShieldCheck,
  Shuffle,
  Wrench
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { usePolling } from '../lib/hooks';
import type { Strategy } from '../types';
import {
  formatBytes,
  formatDateTime,
  strategyLabel
} from '../lib/format';
import { ErrorBanner, PageLoader } from '../components/Feedback';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';

const STRATEGY_OPTIONS: Array<{
  value: Strategy;
  title: string;
  description: string;
  icon: typeof Shuffle;
  note: string;
}> = [
  {
    value: 'ROUND_ROBIN',
    title: 'Round Robin',
    description:
      'Equal rotation across every healthy backend. Requests are distributed one by one, regardless of region or current load.',
    icon: Shuffle,
    note: 'Default · not geo-aware'
  },
  {
    value: 'WEIGHTED_ROUND_ROBIN',
    title: 'Weighted Round Robin',
    description:
      'Smooth weighted rotation using each backend weight. Use higher weights for nodes with more capacity.',
    icon: Scale,
    note: 'Capacity-aware'
  },
  {
    value: 'LEAST_CONNECTIONS',
    title: 'Least Connections',
    description:
      'Selects the healthy backend with the fewest active gateway connections, balanced by weight.',
    icon: GitBranch,
    note: 'Load-aware'
  }
];

export function SettingsPage() {
  const { user, capabilities, session, logout } = useAuth();
  const { push } = useToast();
  const navigate = useNavigate();
  const config = usePolling((signal) => api.config(signal), 10_000);
  const [selectedStrategy, setSelectedStrategy] = useState<Strategy | null>(null);
  const [savingStrategy, setSavingStrategy] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState('');
  const [savingMaintenance, setSavingMaintenance] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    if (config.data && selectedStrategy === null) {
      setSelectedStrategy(config.data.routingStrategy);
    }
  }, [config.data, selectedStrategy]);

  useEffect(() => {
    if (config.data && maintenanceMessage === '') {
      setMaintenanceMessage(config.data.maintenance.message);
    }
  }, [config.data, maintenanceMessage]);

  const activeStrategy = config.data?.routingStrategy;
  const dirty = selectedStrategy !== null && selectedStrategy !== activeStrategy;
  const currentOption = useMemo(
    () => STRATEGY_OPTIONS.find((option) => option.value === (selectedStrategy ?? activeStrategy)),
    [selectedStrategy, activeStrategy]
  );

  const saveRouting = async (): Promise<void> => {
    if (!selectedStrategy || !dirty) return;
    setSavingStrategy(true);
    try {
      const result = await api.setRouting(selectedStrategy);
      push(`Routing strategy updated to ${strategyLabel(result.strategy)}.`, 'success');
      config.refresh();
    } catch (error) {
      push(error instanceof ApiError ? error.message : 'Routing update failed.', 'error');
    } finally {
      setSavingStrategy(false);
    }
  };

  const toggleMaintenance = async (): Promise<void> => {
    if (!config.data) return;
    setSavingMaintenance(true);
    try {
      const next = !config.data.maintenance.enabled;
      await api.setMaintenance(next, maintenanceMessage);
      push(
        next
          ? 'Maintenance mode enabled. API traffic will receive 503 responses.'
          : 'Maintenance mode disabled. API traffic is flowing again.',
        next ? 'warning' : 'success'
      );
      config.refresh();
    } catch (error) {
      push(error instanceof ApiError ? error.message : 'Maintenance update failed.', 'error');
    } finally {
      setSavingMaintenance(false);
    }
  };

  const revokeSessions = async (): Promise<void> => {
    setRevoking(true);
    try {
      await api.revokeSessions();
      setRevokeOpen(false);
      push('All administrator sessions revoked. Sign in again.', 'success');
      await logout().catch(() => undefined);
      navigate('/login', { replace: true });
    } catch (error) {
      push(error instanceof ApiError ? error.message : 'Session revocation failed.', 'error');
    } finally {
      setRevoking(false);
    }
  };

  if (config.loading && !config.data) {
    return <PageLoader label="Loading gateway configuration" />;
  }

  const data = config.data;
  if (!data) {
    return <ErrorBanner message={config.error ?? 'Configuration is unavailable.'} onRetry={config.refresh} />;
  }

  return (
    <div className="page-stack">
      {config.error ? <ErrorBanner message={config.error} onRetry={config.refresh} /> : null}

      <div className="toolbar">
        <div className="toolbar-copy">
          <div className="strategy-chip">
            <ShieldCheck size={14} />
            Changes apply immediately
          </div>
          <span className="updated-text">
            Instance {data.instance.id} · v{data.instance.version}
          </span>
        </div>
        <div className="toolbar-actions">
          <button type="button" className="button ghost" onClick={config.refresh}>
            <RefreshCw size={15} className={config.loading ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      <section className="panel">
        <header className="panel-header">
          <div className="panel-title">
            <span className="panel-icon" aria-hidden="true">
              <GitBranch size={18} />
            </span>
            <div>
              <h2>Routing strategy</h2>
              <p>Choose how the gateway selects healthy backends for new requests</p>
            </div>
          </div>
          <button
            type="button"
            className="button primary"
            onClick={() => void saveRouting()}
            disabled={!dirty || savingStrategy}
          >
            <Save size={15} />
            {savingStrategy ? 'Saving…' : 'Save strategy'}
          </button>
        </header>

        <div className="strategy-grid">
          {STRATEGY_OPTIONS.map((option) => {
            const Icon = option.icon;
            const isSelected = selectedStrategy === option.value;
            const isActive = activeStrategy === option.value;
            return (
              <button
                type="button"
                key={option.value}
                className={`strategy-card ${isSelected ? 'selected' : ''}`}
                onClick={() => setSelectedStrategy(option.value)}
                aria-pressed={isSelected}
              >
                <div className="strategy-card-top">
                  <span className="strategy-icon">
                    <Icon size={19} />
                  </span>
                  {isActive ? <span className="badge success subtle">Active</span> : null}
                </div>
                <strong>{option.title}</strong>
                <p>{option.description}</p>
                <span className="strategy-note">{option.note}</span>
              </button>
            );
          })}
        </div>

        <div className="routing-note">
          <AlertTriangle size={16} />
          <span>
            Round Robin distributes equally across all healthy nodes; it is not
            latency- or geography-aware. With three Oregon nodes and one each in
            Ohio, Singapore, and Frankfurt, Oregon receives one-half of equal
            traffic. {currentOption ? `Current selection: ${currentOption.title}.` : ''}
          </span>
        </div>
      </section>

      <div className="settings-grid">
        <section className="panel">
          <header className="panel-header">
            <div className="panel-title">
              <span className="panel-icon"><ShieldCheck size={18} /></span>
              <div>
                <h2>Safety policies</h2>
                <p>Effective configuration loaded from the environment</p>
              </div>
            </div>
          </header>
          <dl className="config-list">
            <div>
              <dt>Health checks</dt>
              <dd>
                Every {Math.round(data.health.intervalMs / 1000)}s · timeout{' '}
                {Math.round(data.health.timeoutMs / 1000)}s
              </dd>
            </div>
            <div>
              <dt>Health thresholds</dt>
              <dd>
                {data.health.failureThreshold} failures → unhealthy ·{' '}
                {data.health.recoveryThreshold} successes → recover
              </dd>
            </div>
            <div>
              <dt>Accepted health states</dt>
              <dd>{data.health.acceptedStatuses.join(', ')}</dd>
            </div>
            <div>
              <dt>Automatic retries</dt>
              <dd>
                {data.retry.maxAttempts} retries · {data.retry.methods.join(', ')} only
              </dd>
            </div>
            <div>
              <dt>Retry statuses</dt>
              <dd>{data.retry.onStatuses.join(', ')}</dd>
            </div>
            <div>
              <dt>Request body ceiling</dt>
              <dd>{formatBytes(data.limits.maxRequestBodyBytes)}</dd>
            </div>
            <div>
              <dt>Proxy timeouts</dt>
              <dd>
                {Math.round(data.limits.proxyHeaderTimeoutMs / 1000)}s to headers ·{' '}
                {Math.round(data.limits.proxyIdleTimeoutMs / 1000)}s idle
              </dd>
            </div>
            <div>
              <dt>Gateway rate limit</dt>
              <dd>
                {data.limits.rateLimitMax} requests /{' '}
                {Math.round(data.limits.rateLimitWindowMs / 1000)}s per client IP
              </dd>
            </div>
          </dl>
        </section>

        <section className="panel">
          <header className="panel-header">
            <div className="panel-title">
              <span className="panel-icon"><KeyRound size={18} /></span>
              <div>
                <h2>Security posture</h2>
                <p>Browser and control-plane protections</p>
              </div>
            </div>
          </header>
          <dl className="config-list">
            <div>
              <dt>CORS allowlist</dt>
              <dd>
                {data.security.corsOriginCount} origin
                {data.security.corsOriginCount === 1 ? '' : 's'}
                {data.security.corsStrict ? ' · strict enforcement' : ' · compatibility mode'}
              </dd>
            </div>
            <div>
              <dt>Admin cookies</dt>
              <dd>{data.security.cookieSecure ? 'Secure · HTTP-only' : 'HTTP-only · Secure disabled'}</dd>
            </div>
            <div>
              <dt>Session lifetime</dt>
              <dd>{Math.round(data.security.authTtlSeconds / 3600)} hours</dd>
            </div>
            <div>
              <dt>Status token</dt>
              <dd>{data.security.statusTokenEnabled ? 'Enabled' : 'Not configured'}</dd>
            </div>
            <div>
              <dt>Backend shared secret</dt>
              <dd>{data.security.backendSharedSecretEnabled ? 'Attached to upstream requests' : 'Not configured'}</dd>
            </div>
            <div>
              <dt>Trusted proxy hops</dt>
              <dd>{data.security.trustProxy}</dd>
            </div>
            <div>
              <dt>State persistence</dt>
              <dd>
                {data.persistence.enabled
                  ? data.persistence.file ?? 'Enabled'
                  : 'In-memory only'}
              </dd>
            </div>
            <div>
              <dt>Runtime</dt>
              <dd>Node {data.instance.nodeVersion.replace(/^v/, '')}</dd>
            </div>
          </dl>
        </section>
      </div>

      <div className="settings-grid">
        <section className="panel">
          <header className="panel-header">
            <div className="panel-title">
              <span className="panel-icon"><Wrench size={18} /></span>
              <div>
                <h2>Maintenance mode</h2>
                <p>Reject API traffic while keeping the control plane available</p>
              </div>
            </div>
            <span className={`badge ${data.maintenance.enabled ? 'danger' : 'neutral'} subtle`}>
              {data.maintenance.enabled ? 'Active' : 'Off'}
            </span>
          </header>
          {capabilities?.canManageMaintenance ? (
            <div className="maintenance-form">
              <label htmlFor="maintenance-message">
                Client-facing message
                <textarea
                  id="maintenance-message"
                  value={maintenanceMessage}
                  maxLength={300}
                  rows={3}
                  onChange={(event) => setMaintenanceMessage(event.target.value)}
                  placeholder="The API is temporarily unavailable for maintenance."
                />
              </label>
              <div className="maintenance-actions">
                <button
                  type="button"
                  className={`button ${data.maintenance.enabled ? 'primary' : 'danger'}`}
                  onClick={() => void toggleMaintenance()}
                  disabled={savingMaintenance}
                >
                  {savingMaintenance ? <span className="spinner" /> : <Wrench size={15} />}
                  {data.maintenance.enabled ? 'Disable maintenance' : 'Enable maintenance'}
                </button>
                <span className="muted-text">
                  Super Admin action · recorded in the audit trail
                </span>
              </div>
            </div>
          ) : (
            <div className="superadmin-lock">
              <ShieldCheck size={18} />
              <div>
                <strong>Super Admin required</strong>
                <span>Only a Super Admin can enable or disable maintenance mode.</span>
              </div>
            </div>
          )}
        </section>

        <section className="panel">
          <header className="panel-header">
            <div className="panel-title">
              <span className="panel-icon"><KeyRound size={18} /></span>
              <div>
                <h2>Administrator session</h2>
                <p>Stateless signed session, revoked through a global token version</p>
              </div>
            </div>
          </header>
          <div className="account-detail">
            <div className="account-avatar-row">
              <div className="avatar large">{user?.username.slice(0, 2).toUpperCase()}</div>
              <div>
                <strong>{user?.username}</strong>
                <span>{user?.role === 'superadmin' ? 'Super Admin' : 'Administrator'}</span>
              </div>
            </div>
            <dl className="config-list compact-list">
              <div>
                <dt>Session expiry</dt>
                <dd>{formatDateTime(user?.expiresAt ?? null)}</dd>
              </div>
              <div>
                <dt>Authentication</dt>
                <dd>{session?.authMode === 'cookie' ? 'HTTP-only cookie + CSRF' : 'Bearer token'}</dd>
              </div>
              <div>
                <dt>Participants</dt>
                <dd>Admin and Super Admin only</dd>
              </div>
            </dl>
            {capabilities?.canRevokeSessions ? (
              <button
                type="button"
                className="button danger outline-button"
                onClick={() => setRevokeOpen(true)}
              >
                <KeyRound size={15} />
                Revoke all admin sessions
              </button>
            ) : (
              <span className="muted-text">
                Session revocation is reserved for Super Admin accounts.
              </span>
            )}
          </div>
        </section>
      </div>

      <div className="info-strip subtle">
        <AlertTriangle size={18} />
        <div>
          <strong>Single-instance control plane</strong>
          <span>
            Routing changes and device state are scoped to this gateway
            instance. If you deploy multiple LCCG-LB instances, use a shared
            configuration source or make admin changes on each instance. Metrics
            and logs are process-local by design.
          </span>
        </div>
      </div>

      <ConfirmDialog
        open={revokeOpen}
        title="Revoke every administrator session?"
        description={
          <>
            This increments the gateway token version and invalidates all Admin
            and Super Admin sessions immediately, including yours. Everyone must
            sign in again. API traffic and backend health checks are unaffected.
          </>
        }
        tone="danger"
        confirmLabel="Revoke all sessions"
        busy={revoking}
        onCancel={() => setRevokeOpen(false)}
        onConfirm={() => void revokeSessions()}
      />

      <div className="settings-footnote">
        <ArrowRight size={14} />
        Values marked read-only are set through Render environment variables and
        require a service restart to change.
      </div>
    </div>
  );
}
