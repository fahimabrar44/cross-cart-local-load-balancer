import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Database,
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
import { useLive } from '../contexts/LiveContext';
import type { Strategy } from '../types';
import { formatBytes, formatDateTime, strategyLabel } from '../lib/format';
import { ErrorBanner, PageLoader } from '../components/Feedback';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';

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

function ConfigRow({
  label,
  value
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,150px)_1fr] gap-3 border-b py-2 last:border-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-xs">{value}</dd>
    </div>
  );
}

export function SettingsPage() {
  const { user, capabilities, session, logout } = useAuth();
  const { push } = useToast();
  const live = useLive();
  const navigate = useNavigate();
  const config = usePolling((signal) => api.config(signal), 20_000, [
    live.stateRevision
  ]);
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
    () =>
      STRATEGY_OPTIONS.find(
        (option) => option.value === (selectedStrategy ?? activeStrategy)
      ),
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
    return (
      <ErrorBanner
        message={config.error ?? 'Configuration is unavailable.'}
        onRetry={config.refresh}
      />
    );
  }

  return (
    <div className="space-y-4">
      {config.error ? (
        <ErrorBanner message={config.error} onRetry={config.refresh} />
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="success" className="gap-1.5">
            <ShieldCheck className="size-3" />
            Changes apply immediately
          </Badge>
          <span className="text-muted-foreground text-xs">
            Instance {data.instance.id} · v{data.instance.version}
          </span>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={config.refresh}>
          <RefreshCw className={config.loading ? 'animate-spin' : ''} />
          Refresh
        </Button>
      </div>

      <Card className="gap-0 py-0 shadow-none">
        <CardHeader className="flex-row items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="bg-primary/10 text-primary flex size-8 items-center justify-center rounded-lg">
              <GitBranch className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Routing strategy</h2>
              <p className="text-muted-foreground text-xs">
                Choose how the gateway selects healthy backends for new requests
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => void saveRouting()}
            disabled={!dirty || savingStrategy}
          >
            <Save />
            {savingStrategy ? 'Saving…' : 'Save strategy'}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 px-4 py-4">
          <div className="grid gap-3 md:grid-cols-3">
            {STRATEGY_OPTIONS.map((option) => {
              const Icon = option.icon;
              const isSelected = selectedStrategy === option.value;
              const isActive = activeStrategy === option.value;
              return (
                <button
                  type="button"
                  key={option.value}
                  className={cn(
                    'rounded-xl border p-4 text-left transition-all',
                    isSelected
                      ? 'border-primary bg-primary/8 ring-primary/20 ring-2'
                      : 'hover:border-ring/60 hover:bg-muted/40'
                  )}
                  onClick={() => setSelectedStrategy(option.value)}
                  aria-pressed={isSelected}
                >
                  <div className="mb-2 flex items-center justify-between">
                    <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                      <Icon className="size-4" />
                    </span>
                    {isActive ? <Badge variant="success">Active</Badge> : null}
                  </div>
                  <p className="text-sm font-medium">{option.title}</p>
                  <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                    {option.description}
                  </p>
                  <p className="text-muted-foreground/80 mt-2 text-[10px] tracking-wide uppercase">
                    {option.note}
                  </p>
                </button>
              );
            })}
          </div>
          <div className="text-muted-foreground flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
            <span>
              Round Robin distributes equally across all healthy nodes; it is not
              latency- or geography-aware. With three Oregon nodes and one each in
              Ohio, Singapore, and Frankfurt, Oregon receives one-half of equal
              traffic.{' '}
              {currentOption ? `Current selection: ${currentOption.title}.` : ''}
            </span>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="gap-0 py-0 shadow-none">
          <CardHeader className="px-4 py-3">
            <div className="flex items-center gap-2.5">
              <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <ShieldCheck className="size-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">Safety policies</h2>
                <p className="text-muted-foreground text-xs">
                  Effective configuration loaded from the environment
                </p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <dl>
              <ConfigRow
                label="Health checks"
                value={`Every ${Math.round(data.health.intervalMs / 1000)}s · timeout ${Math.round(
                  data.health.timeoutMs / 1000
                )}s`}
              />
              <ConfigRow
                label="Health thresholds"
                value={`${data.health.failureThreshold} failures → unhealthy · ${data.health.recoveryThreshold} successes → recover`}
              />
              <ConfigRow
                label="Accepted health states"
                value={data.health.acceptedStatuses.join(', ')}
              />
              <ConfigRow
                label="Automatic retries"
                value={`${data.retry.maxAttempts} retries · ${data.retry.methods.join(', ')} only`}
              />
              <ConfigRow label="Retry statuses" value={data.retry.onStatuses.join(', ')} />
              <ConfigRow
                label="Request body ceiling"
                value={formatBytes(data.limits.maxRequestBodyBytes)}
              />
              <ConfigRow
                label="Proxy timeouts"
                value={`${Math.round(
                  data.limits.proxyHeaderTimeoutMs / 1000
                )}s to headers · ${Math.round(
                  data.limits.proxyIdleTimeoutMs / 1000
                )}s idle`}
              />
              <ConfigRow
                label="Gateway rate limit"
                value={`${data.limits.rateLimitMax} requests / ${Math.round(
                  data.limits.rateLimitWindowMs / 1000
                )}s per client IP`}
              />
            </dl>
          </CardContent>
        </Card>

        <Card className="gap-0 py-0 shadow-none">
          <CardHeader className="px-4 py-3">
            <div className="flex items-center gap-2.5">
              <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <KeyRound className="size-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">Security posture</h2>
                <p className="text-muted-foreground text-xs">
                  Browser and control-plane protections
                </p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <dl>
              <ConfigRow
                label="Admin authentication"
                value={
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="success">Backend fleet</Badge>
                    {data.security.emergencyAdminLoginEnabled ? (
                      <Badge variant="warning">Emergency enabled</Badge>
                    ) : null}
                  </span>
                }
              />
              <ConfigRow
                label="CORS allowlist"
                value={`${data.security.corsOriginCount} origin${
                  data.security.corsOriginCount === 1 ? '' : 's'
                }${data.security.corsStrict ? ' · strict enforcement' : ' · compatibility mode'}`}
              />
              <ConfigRow
                label="Admin cookies"
                value={
                  data.security.cookieSecure
                    ? 'Secure · HTTP-only'
                    : 'HTTP-only · Secure disabled'
                }
              />
              <ConfigRow
                label="Session lifetime"
                value={`${Math.round(data.security.authTtlSeconds / 3600)} hours`}
              />
              <ConfigRow
                label="Status token"
                value={data.security.statusTokenEnabled ? 'Enabled' : 'Not configured'}
              />
              <ConfigRow
                label="Backend shared secret"
                value={
                  data.security.backendSharedSecretEnabled
                    ? 'Attached to upstream requests'
                    : 'Not configured'
                }
              />
              <ConfigRow
                label="Trusted proxy hops"
                value={String(data.security.trustProxy)}
              />
              <ConfigRow
                label="Runtime"
                value={`Node ${data.instance.nodeVersion.replace(/^v/, '')}`}
              />
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card className="gap-0 py-0 shadow-none">
        <CardHeader className="px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
              <Database className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Persistence & audit retention</h2>
              <p className="text-muted-foreground text-xs">
                Gateway state, administrative audit events and realtime change feed
              </p>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-4 pb-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                MongoDB
              </p>
              <div className="mt-1 flex items-center gap-2">
                <Badge
                  variant={
                    data.persistence.mongo.connected
                      ? 'success'
                      : data.persistence.mongo.configured
                        ? 'warning'
                        : 'neutral'
                  }
                >
                  {data.persistence.mongo.connected
                    ? 'Connected'
                    : data.persistence.mongo.configured
                      ? 'Configured · offline'
                      : 'Not configured'}
                </Badge>
              </div>
              <p className="text-muted-foreground mt-1.5 text-xs">
                {data.persistence.mongo.database ?? 'File / memory fallback'}
              </p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                Audit retention
              </p>
              <p className="mt-1 text-sm font-medium">
                {data.persistence.auditRetentionDays} days
              </p>
              <p className="text-muted-foreground mt-1.5 text-xs">
                TTL enforced by MongoDB when connected
              </p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground text-[10px] tracking-wide uppercase">
                Local state file
              </p>
              <p className="mt-1 truncate font-mono text-xs" title={data.persistence.file ?? undefined}>
                {data.persistence.file ?? 'In-memory only'}
              </p>
              <p className="text-muted-foreground mt-1.5 text-xs">
                {data.persistence.enabled ? 'Persistence active' : 'Not persisted'}
              </p>
            </div>
          </div>
          {data.persistence.mongo.configured && !data.persistence.mongo.connected ? (
            <div className="text-destructive flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                MongoDB is configured but unreachable. Control state is using the
                file/in-memory fallback and audit history beyond the ring buffer is
                unavailable.
                {data.persistence.mongo.error
                  ? ` ${data.persistence.mongo.error}`
                  : ''}
              </span>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="gap-0 py-0 shadow-none">
          <CardHeader className="flex-row items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <Wrench className="size-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">Maintenance mode</h2>
                <p className="text-muted-foreground text-xs">
                  Reject API traffic while keeping the control plane available
                </p>
              </div>
            </div>
            <Badge variant={data.maintenance.enabled ? 'destructive' : 'neutral'}>
              {data.maintenance.enabled ? 'Active' : 'Off'}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-3 px-4 pb-4">
            {capabilities?.canManageMaintenance ? (
              <>
                <div className="space-y-1.5">
                  <label
                    htmlFor="maintenance-message"
                    className="text-xs font-medium"
                  >
                    Client-facing message
                  </label>
                  <Textarea
                    id="maintenance-message"
                    value={maintenanceMessage}
                    maxLength={300}
                    rows={3}
                    onChange={(event) => setMaintenanceMessage(event.target.value)}
                    placeholder="The API is temporarily unavailable for maintenance."
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant={data.maintenance.enabled ? 'default' : 'destructive'}
                    onClick={() => void toggleMaintenance()}
                    disabled={savingMaintenance}
                  >
                    {savingMaintenance ? (
                      <RefreshCw className="animate-spin" />
                    ) : (
                      <Wrench />
                    )}
                    {data.maintenance.enabled
                      ? 'Disable maintenance'
                      : 'Enable maintenance'}
                  </Button>
                  <span className="text-muted-foreground text-xs">
                    Super Admin action · recorded in the audit trail
                  </span>
                </div>
              </>
            ) : (
              <div className="text-muted-foreground flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-3 text-xs">
                <ShieldCheck className="mt-0.5 size-4 shrink-0" />
                <div>
                  <p className="text-foreground font-medium">Super Admin required</p>
                  <p>Only a Super Admin can enable or disable maintenance mode.</p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="gap-0 py-0 shadow-none">
          <CardHeader className="px-4 py-3">
            <div className="flex items-center gap-2.5">
              <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                <KeyRound className="size-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">Administrator session</h2>
                <p className="text-muted-foreground text-xs">
                  Stateless signed session, revoked through a global token version
                </p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 px-4 pb-4">
            <div className="flex items-center gap-3">
              <div className="bg-primary/10 text-primary flex size-10 items-center justify-center rounded-full text-xs font-semibold">
                {user?.username.slice(0, 2).toUpperCase()}
              </div>
              <div>
                <p className="text-sm font-medium">{user?.name || user?.username}</p>
                <p className="text-muted-foreground text-xs">
                  {user?.role === 'superadmin' ? 'Super Admin' : 'Administrator'}
                </p>
              </div>
            </div>
            <Separator />
            <dl>
              <ConfigRow
                label="Session expiry"
                value={formatDateTime(user?.expiresAt ?? null)}
              />
              <ConfigRow
                label="Authentication"
                value={
                  session?.authMode === 'cookie'
                    ? 'HTTP-only cookie + CSRF'
                    : 'Bearer token'
                }
              />
              <ConfigRow
                label="Verified backend"
                value={
                  user?.backendName
                    ? `${user.backendName} · ${user.region ?? 'backend'}`
                    : 'Emergency gateway account'
                }
              />
              <ConfigRow
                label="Backend role"
                value={user?.backendRole ?? 'Gateway role'}
              />
            </dl>
            {capabilities?.canRevokeSessions ? (
              <Button
                type="button"
                variant="destructive"
                onClick={() => setRevokeOpen(true)}
              >
                <KeyRound />
                Revoke all admin sessions
              </Button>
            ) : (
              <p className="text-muted-foreground text-xs">
                Session revocation is reserved for Super Admin accounts.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="text-muted-foreground flex items-start gap-2 rounded-xl border bg-muted/30 px-4 py-3 text-xs">
        <ArrowRight className="mt-0.5 size-4 shrink-0" />
        <span>
          Values marked read-only are set through Render environment variables and
          require a service restart to change. MongoDB state is shared when multiple
          gateway instances point at the same database; metrics and request logs
          remain process-local by design.
        </span>
      </div>

      <ConfirmDialog
        open={revokeOpen}
        title="Revoke every administrator session?"
        description={
          <>
            This increments the gateway token version and invalidates all Admin and
            Super Admin sessions immediately, including yours. Everyone must sign in
            again. API traffic and backend health checks are unaffected.
          </>
        }
        tone="danger"
        confirmLabel="Revoke all sessions"
        busy={revoking}
        onCancel={() => setRevokeOpen(false)}
        onConfirm={() => void revokeSessions()}
      />
    </div>
  );
}
