import type {
  BackendTraffic,
  MetricsWindow,
  RegionTraffic,
  RequestOutcome,
  SeriesPoint
} from '../types.js';

const RAW_BUCKET_MS = 10_000;

interface TrafficAccumulator {
  name: string;
  region: string;
  count: number;
  success: number;
  errors: number;
  latencySum: number;
}

interface Bucket {
  start: number;
  total: number;
  success: number;
  clientErrors: number;
  serverErrors: number;
  aborted: number;
  latencySum: number;
  backends: Map<string, TrafficAccumulator>;
}

export interface MetricsEvent {
  timestamp: number;
  outcome: RequestOutcome;
  status: number;
  durationMs: number;
  backend: { id: string; name: string; region: string } | null;
}

export interface LifetimeTotals {
  totalRequests: number;
  success: number;
  clientErrors: number;
  serverErrors: number;
  aborted: number;
  latencySum: number;
}

export class Metrics {
  private readonly buckets = new Map<number, Bucket>();
  private readonly backendMeta = new Map<string, { name: string; region: string }>();
  private readonly totals: LifetimeTotals = {
    totalRequests: 0,
    success: 0,
    clientErrors: 0,
    serverErrors: 0,
    aborted: 0,
    latencySum: 0
  };

  constructor(private readonly retentionMs: number) {}

  recordRequest(event: MetricsEvent): void {
    const timestamp = Number.isFinite(event.timestamp) ? event.timestamp : Date.now();
    const durationMs = Number.isFinite(event.durationMs)
      ? Math.max(0, event.durationMs)
      : 0;

    this.totals.totalRequests += 1;
    this.totals.latencySum += durationMs;
    switch (event.outcome) {
      case 'success':
        this.totals.success += 1;
        break;
      case 'client_error':
        this.totals.clientErrors += 1;
        break;
      case 'server_error':
        this.totals.serverErrors += 1;
        break;
      case 'aborted':
        this.totals.aborted += 1;
        break;
    }

    const key = Math.floor(timestamp / RAW_BUCKET_MS) * RAW_BUCKET_MS;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        start: key,
        total: 0,
        success: 0,
        clientErrors: 0,
        serverErrors: 0,
        aborted: 0,
        latencySum: 0,
        backends: new Map()
      };
      this.buckets.set(key, bucket);
    }
    bucket.total += 1;
    bucket.latencySum += durationMs;
    if (event.outcome === 'success') bucket.success += 1;
    if (event.outcome === 'client_error') bucket.clientErrors += 1;
    if (event.outcome === 'server_error') bucket.serverErrors += 1;
    if (event.outcome === 'aborted') bucket.aborted += 1;

    if (event.backend) {
      this.backendMeta.set(event.backend.id, {
        name: event.backend.name,
        region: event.backend.region
      });
      let traffic = bucket.backends.get(event.backend.id);
      if (!traffic) {
        traffic = {
          name: event.backend.name,
          region: event.backend.region,
          count: 0,
          success: 0,
          errors: 0,
          latencySum: 0
        };
        bucket.backends.set(event.backend.id, traffic);
      }
      traffic.count += 1;
      traffic.latencySum += durationMs;
      if (event.outcome === 'success') traffic.success += 1;
      if (event.outcome === 'server_error') traffic.errors += 1;
    }

    this.prune(timestamp);
  }

  getLifetime(): LifetimeTotals {
    return { ...this.totals };
  }

  requestsPerMinute(now = Date.now()): number {
    const cutoff = now - 60_000;
    let total = 0;
    for (const bucket of this.buckets.values()) {
      if (bucket.start >= cutoff) total += bucket.total;
    }
    return total;
  }

  getWindow(windowSec: number, bucketSec: number): MetricsWindow {
    const now = Date.now();
    const bucketMs = Math.max(10, Math.floor(bucketSec)) * 1_000;
    const windowMs = Math.max(bucketMs, Math.floor(windowSec) * 1_000);
    const bucketCount = Math.max(1, Math.ceil(windowMs / bucketMs));
    const endBucket = Math.floor(now / bucketMs) * bucketMs;
    const startBucket = endBucket - (bucketCount - 1) * bucketMs;
    const output = new Map<
      number,
      Omit<Bucket, 'start' | 'backends'> & {
        backends: Map<string, TrafficAccumulator>;
      }
    >();

    for (const bucket of this.buckets.values()) {
      if (bucket.start < startBucket) continue;
      const outputKey = Math.floor(bucket.start / bucketMs) * bucketMs;
      let target = output.get(outputKey);
      if (!target) {
        target = {
          total: 0,
          success: 0,
          clientErrors: 0,
          serverErrors: 0,
          aborted: 0,
          latencySum: 0,
          backends: new Map()
        };
        output.set(outputKey, target);
      }
      target.total += bucket.total;
      target.success += bucket.success;
      target.clientErrors += bucket.clientErrors;
      target.serverErrors += bucket.serverErrors;
      target.aborted += bucket.aborted;
      target.latencySum += bucket.latencySum;
      for (const [id, traffic] of bucket.backends) {
        let merged = target.backends.get(id);
        if (!merged) {
          merged = { ...traffic, count: 0, success: 0, errors: 0, latencySum: 0 };
          target.backends.set(id, merged);
        }
        merged.count += traffic.count;
        merged.success += traffic.success;
        merged.errors += traffic.errors;
        merged.latencySum += traffic.latencySum;
      }
    }

    const series: SeriesPoint[] = [];
    const backendTotals = new Map<string, TrafficAccumulator>();
    const regionTotals = new Map<string, number>();
    let requests = 0;
    let success = 0;
    let clientErrors = 0;
    let serverErrors = 0;
    let aborted = 0;
    let latencySum = 0;

    for (let key = startBucket; key <= endBucket; key += bucketMs) {
      const bucket = output.get(key);
      const total = bucket?.total ?? 0;
      const bucketServerErrors = bucket?.serverErrors ?? 0;
      series.push({
        t: key,
        total,
        success: bucket?.success ?? 0,
        clientErrors: bucket?.clientErrors ?? 0,
        serverErrors: bucketServerErrors,
        aborted: bucket?.aborted ?? 0,
        avgLatencyMs: total > 0 ? round2((bucket?.latencySum ?? 0) / total) : 0,
        errorRate: total > 0 ? round4(bucketServerErrors / total) : 0
      });

      requests += total;
      success += bucket?.success ?? 0;
      clientErrors += bucket?.clientErrors ?? 0;
      serverErrors += bucketServerErrors;
      aborted += bucket?.aborted ?? 0;
      latencySum += bucket?.latencySum ?? 0;

      if (bucket) {
        for (const [id, traffic] of bucket.backends) {
          let merged = backendTotals.get(id);
          if (!merged) {
            merged = { ...traffic, count: 0, success: 0, errors: 0, latencySum: 0 };
            backendTotals.set(id, merged);
          }
          merged.count += traffic.count;
          merged.success += traffic.success;
          merged.errors += traffic.errors;
          merged.latencySum += traffic.latencySum;
          regionTotals.set(
            traffic.region,
            (regionTotals.get(traffic.region) ?? 0) + traffic.count
          );
        }
      }
    }

    const trafficByBackend: BackendTraffic[] = [...backendTotals.entries()].map(
      ([id, traffic]) => ({
        id,
        name: traffic.name,
        region: traffic.region,
        count: traffic.count,
        success: traffic.success,
        errors: traffic.errors,
        avgLatencyMs:
          traffic.count > 0 ? round2(traffic.latencySum / traffic.count) : 0,
        successRate:
          traffic.count > 0 ? round4(traffic.success / traffic.count) : 0
      })
    );
    const trafficByRegion: RegionTraffic[] = [...regionTotals.entries()]
      .map(([region, count]) => ({ region, count }))
      .sort((a, b) => b.count - a.count);

    return {
      from: startBucket,
      to: now,
      bucketSec: Math.round(bucketMs / 1_000),
      series,
      trafficByBackend,
      trafficByRegion,
      totals: {
        requests,
        success,
        clientErrors,
        serverErrors,
        aborted,
        errorRate: requests > 0 ? round4(serverErrors / requests) : 0,
        avgLatencyMs: requests > 0 ? round2(latencySum / requests) : 0
      }
    };
  }

  private prune(now: number): void {
    const cutoff = now - this.retentionMs;
    for (const [key] of this.buckets) {
      if (key < cutoff) this.buckets.delete(key);
    }
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
