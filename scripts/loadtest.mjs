#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

const baseUrl = arg('url', process.env.LOADTEST_URL ?? '');
if (!baseUrl) {
  console.error(
    'Usage: node scripts/loadtest.mjs --url http://127.0.0.1:10000 --path /healthz --concurrency 50 --duration 10'
  );
  process.exit(1);
}

const target = new URL(arg('path', '/healthz'), new URL(baseUrl).origin);
const method = arg('method', 'GET').toUpperCase();
const concurrency = Math.max(1, Number(arg('concurrency', '10')));
const durationSec = Math.max(1, Number(arg('duration', '10')));
const timeoutMs = Math.max(100, Number(arg('timeout-ms', '15000')));
const body = arg('body', '');
const headerArgs = [];
for (let index = 2; index < process.argv.length; index += 1) {
  if (process.argv[index] === '--header' && process.argv[index + 1]) {
    headerArgs.push(process.argv[index + 1]);
  }
}
const headers = {
  accept: 'application/json',
  'user-agent': 'LCCG-LB-LoadTest/1.0',
  ...(body ? { 'content-type': arg('content-type', 'application/json') } : {})
};
for (const header of headerArgs) {
  const separator = header.indexOf(':');
  if (separator > 0) {
    headers[header.slice(0, separator).trim().toLowerCase()] = header
      .slice(separator + 1)
      .trim();
  }
}

if (!Number.isFinite(concurrency) || concurrency > 5000) {
  console.error('--concurrency must be a number between 1 and 5000');
  process.exit(1);
}
if (!Number.isFinite(durationSec) || durationSec > 3600) {
  console.error('--duration must be a number between 1 and 3600');
  process.exit(1);
}

const transport = target.protocol === 'https:' ? https : http;
const Agent = target.protocol === 'https:' ? https.Agent : http.Agent;
const agent = new Agent({
  keepAlive: true,
  maxSockets: concurrency,
  maxFreeSockets: Math.min(concurrency, 128)
});

const statusCounts = new Map();
const errorCounts = new Map();
const latencies = [];
const MAX_SAMPLES = 1_000_000;
let success = 0;
let failures = 0;
let issued = 0;

function once() {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let request;
    try {
      request = transport.request(
        target,
        { method, headers, agent },
        (response) => {
          response.on('data', () => undefined);
          response.on('end', () => {
            done({
              status: response.statusCode ?? 0,
              latency: performance.now() - started,
              error: null
            });
          });
          response.on('error', (error) => {
            done({
              status: response.statusCode ?? 0,
              latency: performance.now() - started,
              error: error.code ?? error.message
            });
          });
        }
      );
    } catch (error) {
      done({ status: 0, latency: 0, error: error.code ?? error.message });
      return;
    }
    request.setTimeout(timeoutMs, () => {
      request.destroy(Object.assign(new Error('request timeout'), { code: 'TIMEOUT' }));
    });
    request.on('error', (error) => {
      done({
        status: 0,
        latency: performance.now() - started,
        error: error.code ?? error.message
      });
    });
    if (body) request.write(body);
    request.end();
  });
}

async function worker(deadline) {
  while (Date.now() < deadline) {
    issued += 1;
    const result = await once();
    if (result.status >= 200 && result.status < 400) success += 1;
    else failures += 1;
    const statusKey = result.status ? String(result.status) : 'ERR';
    statusCounts.set(statusKey, (statusCounts.get(statusKey) ?? 0) + 1);
    if (result.error) {
      errorCounts.set(result.error, (errorCounts.get(result.error) ?? 0) + 1);
    }
    if (latencies.length < MAX_SAMPLES && Number.isFinite(result.latency)) {
      latencies.push(result.latency);
    }
  }
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1)
  );
  return sorted[index] ?? 0;
}

function round(value) {
  return Math.round(value * 100) / 100;
}

const startedAt = new Date();
const start = performance.now();
const deadline = Date.now() + durationSec * 1000;
await Promise.all(
  Array.from({ length: concurrency }, () => worker(deadline))
);
const elapsedMs = performance.now() - start;
agent.destroy();

const sorted = latencies.slice().sort((a, b) => a - b);
const result = {
  target: target.toString(),
  method,
  concurrency,
  requestedDurationSec: durationSec,
  startedAt: startedAt.toISOString(),
  elapsedSec: round(elapsedMs / 1000),
  requests: issued,
  success,
  failures,
  requestsPerSecond: round(issued / (elapsedMs / 1000)),
  latencyMs: {
    min: round(sorted[0] ?? 0),
    p50: round(percentile(sorted, 0.5)),
    p90: round(percentile(sorted, 0.9)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1] ?? 0),
    average: round(
      sorted.length ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length : 0
    )
  },
  statusCodes: Object.fromEntries(
    [...statusCounts.entries()].sort(([a], [b]) => a.localeCompare(b))
  ),
  errors: Object.fromEntries(errorCounts)
};

if (hasFlag('json')) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
} else {
  const lines = [
    '',
    'LCCG-LB load test',
    '=================',
    `Target         ${result.target}`,
    `Method         ${result.method}`,
    `Concurrency    ${result.concurrency}`,
    `Elapsed        ${result.elapsedSec}s`,
    `Requests       ${result.requests}`,
    `Throughput     ${result.requestsPerSecond} req/s`,
    `Success        ${result.success}`,
    `Failures       ${result.failures}`,
    `Latency        avg ${result.latencyMs.average} ms | p50 ${result.latencyMs.p50} ms | p90 ${result.latencyMs.p90} ms | p95 ${result.latencyMs.p95} ms | p99 ${result.latencyMs.p99} ms | max ${result.latencyMs.max} ms`,
    `Status codes   ${JSON.stringify(result.statusCodes)}`,
    `Errors         ${JSON.stringify(result.errors)}`,
    ''
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}
