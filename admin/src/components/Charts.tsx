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
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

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
    <Card className={cn('gap-0 py-0 shadow-none', className)}>
      <CardHeader className="flex-row items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-lg">
            {icon}
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">{title}</h2>
            {subtitle ? (
              <p className="text-muted-foreground truncate text-xs">{subtitle}</p>
            ) : null}
          </div>
        </div>
        {action}
      </CardHeader>
      <CardContent className="px-3 py-3">{children}</CardContent>
    </Card>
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
    <div className="bg-popover text-popover-foreground min-w-36 rounded-lg border px-3 py-2 text-xs shadow-md">
      {displayLabel !== undefined ? (
        <div className="text-muted-foreground mb-1 text-[10px] font-medium tracking-wide uppercase">
          {String(displayLabel)}
        </div>
      ) : null}
      <div className="space-y-1">
        {payload.map((entry, index) => (
          <div
            className="flex items-center gap-2"
            key={`${entry.dataKey ?? entry.name}-${index}`}
          >
            <span
              className="size-2 rounded-full"
              style={{
                backgroundColor: entry.color ?? PALETTE[index % PALETTE.length]
              }}
            />
            <span className="text-muted-foreground flex-1">{entry.name}</span>
            <strong className="font-mono">
              {formatTooltipValue(entry.value, kind)}
            </strong>
          </div>
        ))}
      </div>
    </div>
  );
}

function useChartColors() {
  const { theme } = useTheme();
  return {
    axis: theme === 'dark' ? '#8aa396' : '#64796c',
    grid:
      theme === 'dark' ? 'rgba(138,163,150,0.16)' : 'rgba(89,112,99,0.12)',
    cursor: 'rgba(22,163,106,0.07)'
  };
}

export function RequestsOverTimeChart({ data }: { data: SeriesPoint[] }) {
  const { axis, grid } = useChartColors();
  const nonEmpty = data.some((point) => point.total > 0);

  return (
    <ChartShell
      title="Requests over time"
      subtitle="Successful and failed requests by interval"
      icon={<Activity className="size-4" />}
      className="xl:col-span-2"
    >
      {nonEmpty ? (
        <div className="h-[260px] w-full">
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
          icon={<Activity className="size-5" />}
        />
      )}
    </ChartShell>
  );
}

export function TrafficDistributionChart({ data }: { data: BackendTraffic[] }) {
  const { axis, grid, cursor } = useChartColors();
  const nonEmpty = data.some((item) => item.count > 0);

  return (
    <ChartShell
      title="Traffic distribution"
      subtitle="Requests by backend in this window"
      icon={<Server className="size-4" />}
    >
      {nonEmpty ? (
        <div className="h-[260px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              layout="vertical"
              margin={{ top: 4, right: 14, left: 2, bottom: 0 }}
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
                width={68}
                tick={{ fill: axis, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: cursor }} />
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
          icon={<Server className="size-5" />}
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
  const { axis, grid, cursor } = useChartColors();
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
      icon={<Timer className="size-4" />}
    >
      {nonEmpty ? (
        <div className="h-[260px] w-full">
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
              <Tooltip
                content={<ChartTooltip kind="ms" />}
                cursor={{ fill: cursor }}
              />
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
          icon={<Timer className="size-5" />}
        />
      )}
    </ChartShell>
  );
}

export function ErrorRateChart({ data }: { data: SeriesPoint[] }) {
  const { axis, grid } = useChartColors();
  const chartData = data.map((point) => ({
    ...point,
    errorPercent: Math.round(point.errorRate * 10_000) / 100
  }));
  const nonEmpty = data.some((point) => point.total > 0);

  return (
    <ChartShell
      title="Error rate history"
      subtitle="Share of responses returning 5xx"
      icon={<AlertTriangle className="size-4" />}
    >
      {nonEmpty ? (
        <div className="h-[260px] w-full">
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
          icon={<AlertTriangle className="size-5" />}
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
      icon={<Globe2 className="size-4" />}
    >
      {total > 0 ? (
        <div className="flex flex-col items-center gap-3 sm:flex-row">
          <div className="relative h-[200px] w-full max-w-[220px]">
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
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <strong className="text-lg font-semibold">{formatCompact(total)}</strong>
              <span className="text-muted-foreground text-[10px] tracking-wide uppercase">
                requests
              </span>
            </div>
          </div>
          <ul className="w-full flex-1 space-y-1.5">
            {data.map((entry, index) => (
              <li
                key={entry.region}
                className="flex items-center gap-2 text-xs"
              >
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: PALETTE[index % PALETTE.length] }}
                />
                <span className="text-muted-foreground flex-1">{entry.region}</span>
                <strong className="font-mono">
                  {formatPercent(entry.count / total)}
                </strong>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <EmptyState
          title="No regional data"
          message="Regional distribution appears after live traffic."
          icon={<PieChartIcon className="size-5" />}
        />
      )}
    </ChartShell>
  );
}

export function RecentErrorsPanel({ errors }: { errors: ErrorLog[] }) {
  return (
    <ChartShell
      title="Error signals"
      subtitle="Most recent gateway and backend failures"
      icon={<AlertTriangle className="size-4" />}
      action={
        <Badge variant={errors.length ? 'warning' : 'neutral'}>
          {errors.length} recent
        </Badge>
      }
      className="xl:col-span-2"
    >
      {errors.length === 0 ? (
        <EmptyState
          title="All clear"
          message="No recent gateway, backend or health-check errors."
        />
      ) : (
        <ul className="divide-y">
          {errors.slice(0, 6).map((error, index) => (
            <li
              key={`${error.requestId}-${index}`}
              className="flex items-start gap-2.5 py-2 first:pt-0 last:pb-0"
            >
              <span
                className={cn(
                  'mt-1.5 size-1.5 shrink-0 rounded-full',
                  error.phase === 'gateway'
                    ? 'bg-red-500'
                    : error.phase === 'health'
                      ? 'bg-amber-500'
                      : 'bg-sky-500'
                )}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="font-mono text-xs">{error.code}</strong>
                  <Badge variant="neutral">{error.phase}</Badge>
                </div>
                <p className="text-muted-foreground line-clamp-1 text-xs">
                  {error.message}
                </p>
                <p className="text-muted-foreground/70 font-mono text-[10px]">
                  {error.backendId ?? 'gateway'} · {formatTime(error.timestamp)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </ChartShell>
  );
}
