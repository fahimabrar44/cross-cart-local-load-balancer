import type { ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  Globe2,
  PieChart as PieChartIcon,
  Server,
  Timer
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type {
  Backend,
  BackendTraffic,
  ErrorLog,
  RegionTraffic,
  SeriesPoint
} from '../types';
import { useTheme } from '../contexts/ThemeContext';
import {
  formatCompact,
  formatMs,
  formatNumber,
  formatPercent,
  formatTime
} from '../lib/format';
import { EmptyState } from './Feedback';

export const PALETTE = [
  '#16a36a',
  '#0ea5a5',
  '#3b82f6',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#64748b',
  '#22c55e'
];

function ChartShell({
  title,
  subtitle,
  icon,
  action,
  children,
  className = ''
}: {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel chart-panel ${className}`}>
      <header className="panel-header">
        <div className="panel-title">
          <span className="panel-icon" aria-hidden="true">{icon}</span>
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
        </div>
        {action}
      </header>
      <div className="chart-content">{children}</div>
    </section>
  );
}

interface TooltipPayloadItem {
  name?: string;
  value?: number | string;
  color?: string;
  dataKey?: string;
  payload?: Record<string, unknown>;
}

interface ChartTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: TooltipPayloadItem[];
  kind?: 'number' | 'ms' | 'percent' | 'time';
  labelFormatter?: (value: string | number) => string;
}

function formatTooltipValue(
  value: number | string | undefined,
  kind: ChartTooltipProps['kind']
): string {
  const numeric = typeof value === 'number' ? value : Number(value ?? 0);
  if (kind === 'ms') return formatMs(numeric);
  if (kind === 'percent') return `${numeric.toFixed(2)}%`;
  return formatNumber(numeric);
}

function ChartTooltip({
  active,
  label,
  payload,
  kind = 'number',
  labelFormatter
}: ChartTooltipProps) {
  if (!active || !payload?.length) return null;
  const displayLabel =
    labelFormatter && label !== undefined ? labelFormatter(label) : label;
  return (
    <div className="chart-tooltip">
      {displayLabel !== undefined ? (
        <div className="chart-tooltip-label">{String(displayLabel)}</div>
      ) : null}
      {payload.map((entry, index) => (
        <div className="chart-tooltip-row" key={`${entry.dataKey ?? entry.name}-${index}`}>
          <span
            className="chart-tooltip-dot"
            style={{ backgroundColor: entry.color ?? PALETTE[index % PALETTE.length] }}
          />
          <span>{entry.name}</span>
          <strong>{formatTooltipValue(entry.value, kind)}</strong>
        </div>
      ))}
    </div>
  );
}

export function RequestsOverTimeChart({ data }: { data: SeriesPoint[] }) {
  const { theme } = useTheme();
  const axis = theme === 'dark' ? '#7d9a8a' : '#64796c';
  const grid = theme === 'dark' ? 'rgba(126,154,138,0.14)' : 'rgba(89,112,99,0.12)';
  const nonEmpty = data.some((point) => point.total > 0);

  return (
    <ChartShell
      title="Requests over time"
      subtitle="Successful and failed requests by interval"
      icon={<Activity size={19} />}
      className="span-8"
    >
      {nonEmpty ? (
        <div className="chart-body">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="successFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#16a36a" stopOpacity={0.32} />
                  <stop offset="100%" stopColor="#16a36a" stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="clientFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="#f59e0b" stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="serverFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#ef4444" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#ef4444" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={grid} vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                minTickGap={36}
                tickFormatter={(value: number) => formatTime(value)}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => formatCompact(value)}
              />
              <Tooltip
                content={
                  <ChartTooltip
                    kind="number"
                    labelFormatter={(value) => formatTime(value)}
                  />
                }
              />
              <Area
                type="monotone"
                dataKey="success"
                name="Success"
                stackId="1"
                stroke="#16a36a"
                strokeWidth={2}
                fill="url(#successFill)"
              />
              <Area
                type="monotone"
                dataKey="clientErrors"
                name="4xx"
                stackId="1"
                stroke="#f59e0b"
                strokeWidth={1.5}
                fill="url(#clientFill)"
              />
              <Area
                type="monotone"
                dataKey="serverErrors"
                name="5xx"
                stackId="1"
                stroke="#ef4444"
                strokeWidth={1.5}
                fill="url(#serverFill)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <EmptyState
          title="No traffic in this window"
          message="Requests will appear here as soon as the gateway starts proxying traffic."
          icon={<Activity size={22} />}
        />
      )}
    </ChartShell>
  );
}

export function TrafficDistributionChart({ data }: { data: BackendTraffic[] }) {
  const { theme } = useTheme();
  const axis = theme === 'dark' ? '#7d9a8a' : '#64796c';
  const grid = theme === 'dark' ? 'rgba(126,154,138,0.14)' : 'rgba(89,112,99,0.12)';
  const nonEmpty = data.some((item) => item.count > 0);

  return (
    <ChartShell
      title="Traffic distribution"
      subtitle="Requests by backend in this window"
      icon={<Server size={19} />}
      className="span-4"
    >
      {nonEmpty ? (
        <div className="chart-body">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              layout="vertical"
              margin={{ top: 4, right: 18, left: 2, bottom: 0 }}
            >
              <CartesianGrid stroke={grid} horizontal={false} />
              <XAxis
                type="number"
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => formatCompact(value)}
              />
              <YAxis
                type="category"
                dataKey="name"
                width={72}
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: 'rgba(22,163,106,0.06)' }} />
              <Bar dataKey="count" name="Requests" radius={[0, 6, 6, 0]} barSize={16}>
                {data.map((entry, index) => (
                  <Cell key={entry.id} fill={PALETTE[index % PALETTE.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <EmptyState
          title="No backend traffic yet"
          message="Traffic distribution appears after the first proxied request."
          icon={<Server size={22} />}
        />
      )}
    </ChartShell>
  );
}

export function LatencyChart({
  backends,
  traffic
}: {
  backends: Backend[];
  traffic: BackendTraffic[];
}) {
  const { theme } = useTheme();
  const axis = theme === 'dark' ? '#7d9a8a' : '#64796c';
  const grid = theme === 'dark' ? 'rgba(126,154,138,0.14)' : 'rgba(89,112,99,0.12)';
  const trafficMap = new Map(traffic.map((item) => [item.id, item]));
  const data = backends.map((backend) => ({
    name: backend.name,
    latency:
      trafficMap.get(backend.id)?.avgLatencyMs ?? backend.responseTimeMs ?? 0,
    health: backend.health
  }));
  const nonEmpty = data.some((item) => item.latency > 0);

  return (
    <ChartShell
      title="Backend latency"
      subtitle="Average response time per node"
      icon={<Timer size={19} />}
      className="span-6"
    >
      {nonEmpty ? (
        <div className="chart-body">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <CartesianGrid stroke={grid} vertical={false} />
              <XAxis
                dataKey="name"
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => `${Math.round(value)}`}
              />
              <Tooltip content={<ChartTooltip kind="ms" />} cursor={{ fill: 'rgba(22,163,106,0.06)' }} />
              <Bar dataKey="latency" name="Latency" radius={[6, 6, 0, 0]} barSize={30}>
                {data.map((entry, index) => (
                  <Cell
                    key={`${entry.name}-${index}`}
                    fill={
                      entry.health === 'unhealthy'
                        ? '#ef4444'
                        : entry.latency > 1000
                          ? '#f59e0b'
                          : PALETTE[0]
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <EmptyState
          title="No latency samples"
          message="Latency comparison appears after backends serve requests."
          icon={<Timer size={22} />}
        />
      )}
    </ChartShell>
  );
}

export function ErrorRateChart({ data }: { data: SeriesPoint[] }) {
  const { theme } = useTheme();
  const axis = theme === 'dark' ? '#7d9a8a' : '#64796c';
  const grid = theme === 'dark' ? 'rgba(126,154,138,0.14)' : 'rgba(89,112,99,0.12)';
  const chartData = data.map((point) => ({
    ...point,
    errorPercent: Math.round(point.errorRate * 10_000) / 100
  }));
  const nonEmpty = data.some((point) => point.total > 0);

  return (
    <ChartShell
      title="Error rate history"
      subtitle="Share of responses returning 5xx"
      icon={<AlertTriangle size={19} />}
      className="span-6"
    >
      {nonEmpty ? (
        <div className="chart-body">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <CartesianGrid stroke={grid} vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                minTickGap={36}
                tickFormatter={(value: number) => formatTime(value)}
              />
              <YAxis
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => `${value}%`}
              />
              <Tooltip
                content={
                  <ChartTooltip
                    kind="percent"
                    labelFormatter={(value) => formatTime(value)}
                  />
                }
              />
              <Line
                type="monotone"
                dataKey="errorPercent"
                name="Error rate"
                stroke="#ef4444"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 0 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <EmptyState
          title="No errors recorded"
          message="The error timeline will populate as requests are served."
          icon={<AlertTriangle size={22} />}
        />
      )}
    </ChartShell>
  );
}

export function RegionChart({ data }: { data: RegionTraffic[] }) {
  const total = data.reduce((sum, item) => sum + item.count, 0);

  return (
    <ChartShell
      title="Regional traffic"
      subtitle="Distribution across gateway regions"
      icon={<Globe2 size={19} />}
      className="span-4"
    >
      {total > 0 ? (
        <div className="region-chart">
          <div className="chart-body region-chart-canvas">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data}
                  dataKey="count"
                  nameKey="region"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={82}
                  paddingAngle={3}
                  stroke="none"
                >
                  {data.map((entry, index) => (
                    <Cell key={entry.region} fill={PALETTE[index % PALETTE.length]} />
                  ))}
                </Pie>
                <Tooltip content={<ChartTooltip />} />
              </PieChart>
            </ResponsiveContainer>
            <div className="donut-center">
              <strong>{formatCompact(total)}</strong>
              <span>requests</span>
            </div>
          </div>
          <ul className="region-legend">
            {data.map((entry, index) => (
              <li key={entry.region}>
                <span
                  className="legend-dot"
                  style={{ backgroundColor: PALETTE[index % PALETTE.length] }}
                />
                <span>{entry.region}</span>
                <strong>{formatPercent(entry.count / total)}</strong>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <EmptyState
          title="No regional data"
          message="Regional distribution appears after live traffic."
          icon={<PieChartIcon size={22} />}
        />
      )}
    </ChartShell>
  );
}

export function RecentErrorsPanel({ errors }: { errors: ErrorLog[] }) {
  return (
    <section className="panel chart-panel span-8">
      <header className="panel-header">
        <div className="panel-title">
          <span className="panel-icon" aria-hidden="true">
            <AlertTriangle size={18} />
          </span>
          <div>
            <h2>Error signals</h2>
            <p>Most recent gateway and backend failures</p>
          </div>
        </div>
      </header>
      {errors.length === 0 ? (
        <EmptyState
          title="All clear"
          message="No recent gateway, backend or health-check errors."
        />
      ) : (
        <ul className="error-list">
          {errors.slice(0, 6).map((error, index) => (
            <li key={`${error.requestId}-${index}`}>
              <span className={`error-dot ${error.phase}`} />
              <div>
                <strong>{error.code}</strong>
                <span>{error.message}</span>
                <small>
                  {error.backendId ?? 'gateway'} · {formatTime(error.timestamp)}
                </small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
