#!/usr/bin/env node
import { spawn, execFile } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { cpus, totalmem, platform, release } from 'node:os';
import process from 'node:process';

const execFileAsync = promisify(execFile);
const root = process.cwd();
const gatewayEntry = `${root}/dist/server.js`;

if (!existsSync(gatewayEntry)) {
  console.error('Build the server first: npm run build:server');
  process.exit(1);
}

const CONCURRENCY_LEVELS = [5, 50, 100, 500];
const DURATION_SEC = 6;
const gates = [];
const servers = [];

function randomHash(password) {
  const salt = randomBytes(16);
  const N = 4_096;
  const r = 8;
  const p = 1;
  const derived = scryptSync(password, salt, 64, { N, r, p, maxmem: 32 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function startMockBackend(id, port) {
  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'healthy',
          checks: { database: { status: 'up' } }
        })
      );
      return;
    }
    req.resume();
    res.writeHead(200, {
      'content-type': 'application/json',
      'x-mock-backend': id
    });
    res.end(
      JSON.stringify({
        ok: true,
        backend: id,
        path: req.url,
        timestamp: Date.now()
      })
    );
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function waitForGateway(baseUrl, child, output) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Gateway exited early.\n${output.join('').slice(-4_000)}`);
    }
    try {
      const response = await fetch(`${baseUrl}/healthz`, {
        signal: AbortSignal.timeout(2_000)
      });
      if (response.ok) {
        const ready = await fetch(`${baseUrl}/readyz`, {
          signal: AbortSignal.timeout(2_000)
        });
        if (ready.ok) return;
      }
    } catch {
      // Gateway is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Gateway did not become ready.\n${output.join('').slice(-4_000)}`);
}

async function main() {
  const backendPorts = [];
  for (let index = 0; index < 5; index += 1) {
    const server = await startMockBackend(`bench-${index + 1}`, 0);
    servers.push(server);
    backendPorts.push(server.address().port);
  }
  const gatewayPort = await freePort();

  const backendDefinitions = backendPorts.map((port, index) => ({
    id: `bench-${index + 1}`,
    name: `bench-${index + 1}`,
    region: index < 3 ? 'Oregon' : index === 3 ? 'Singapore' : 'Frankfurt',
    url: `http://127.0.0.1:${port}`,
    healthPath: '/health',
    weight: 1,
    enabled: true
  }));

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(gatewayPort),
    INSTANCE_ID: 'lccg-lb-benchmark',
    PUBLIC_BASE_URL: `http://127.0.0.1:${gatewayPort}`,
    TRUST_PROXY: '0',
    BACKENDS_JSON: JSON.stringify(backendDefinitions),
    ADMIN_USERNAME: 'benchmark-admin',
    ADMIN_PASSWORD_HASH: randomHash('Benchmark-Admin-Password-123!'),
    SUPER_ADMIN_USERNAME: 'benchmark-superadmin',
    SUPER_ADMIN_PASSWORD_HASH: randomHash('Benchmark-Super-Admin-Password-123!'),
    ADMIN_JWT_SECRET: randomBytes(48).toString('hex'),
    ADMIN_COOKIE_SECURE: 'false',
    CORS_ORIGINS: `http://127.0.0.1:${gatewayPort}`,
    RATE_LIMIT_ENABLED: 'false',
    LOG_LEVEL: 'warn',
    ADMIN_UI_DIR: `${root}/admin/dist`,
    KEEP_ALIVE_TIMEOUT_MS: '65000',
    HEADERS_TIMEOUT_MS: '66000',
    HEALTH_CHECK_INTERVAL_MS: '10000',
    AGENT_MAX_SOCKETS: '1024',
    PROXY_TIMEOUT_MS: '15000',
    PROXY_IDLE_TIMEOUT_MS: '15000',
    MAX_REQUEST_BODY_BYTES: '52428800'
  };

  const output = [];
  const gateway = spawn(process.execPath, [gatewayEntry], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  gateway.stdout.on('data', (chunk) => output.push(String(chunk)));
  gateway.stderr.on('data', (chunk) => output.push(String(chunk)));

  const baseUrl = `http://127.0.0.1:${gatewayPort}`;
  try {
    await waitForGateway(baseUrl, gateway, output);
    process.stdout.write(
      `Local benchmark gateway ready on ${baseUrl}; 5 loopback mock backends active.\n`
    );

    // Warm-up so the first reported scenario is not dominated by JIT and
    // TLS/agent initialization noise.
    await execFileAsync(
      process.execPath,
      [
        'scripts/loadtest.mjs',
        '--url',
        baseUrl,
        '--path',
        '/api/v1/benchmark',
        '--concurrency',
        '10',
        '--duration',
        '2',
        '--json'
      ],
      { cwd: root, timeout: 30_000 }
    );

    const results = [];
    for (const concurrency of CONCURRENCY_LEVELS) {
      process.stdout.write(`Running ${concurrency} concurrent clients...\n`);
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          'scripts/loadtest.mjs',
          '--url',
          baseUrl,
          '--path',
          '/api/v1/benchmark',
          '--concurrency',
          String(concurrency),
          '--duration',
          String(DURATION_SEC),
          '--json'
        ],
        { cwd: root, timeout: (DURATION_SEC + 30) * 1000, maxBuffer: 4 * 1024 * 1024 }
      );
      const line = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .at(-1);
      results.push(JSON.parse(line));
      const last = results.at(-1);
      process.stdout.write(
        `  ${last.requests} requests · ${last.requestsPerSecond} req/s · p95 ${last.latencyMs.p95} ms · failures ${last.failures}\n`
      );
    }

    process.stdout.write(
      '\n| Concurrency | Requests | Throughput | p50 | p95 | p99 | Failures |\n' +
        '|---:|---:|---:|---:|---:|---:|---:|\n'
    );
    for (const result of results) {
      process.stdout.write(
        `| ${result.concurrency} | ${result.requests} | ${result.requestsPerSecond} req/s | ${result.latencyMs.p50} ms | ${result.latencyMs.p95} ms | ${result.latencyMs.p99} ms | ${result.failures} |\n`
      );
    }
    process.stdout.write(
      `\nEnvironment: Node ${process.version}, ${platform()} ${release()}, ${cpus().length} logical CPUs, ${Math.round(totalmem() / 1024 / 1024 / 1024)} GiB RAM, loopback gateway + 5 loopback mock backends, rate limiting disabled.\n`
    );
    process.stdout.write(
      'These are local loopback measurements only, not Render network or production capacity claims.\n'
    );
  } finally {
    gateway.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        gateway.kill('SIGKILL');
        resolve(undefined);
      }, 5_000);
      gateway.once('exit', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
    await Promise.all(
      servers.map(
        (server) =>
          new Promise((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve(undefined));
          })
      )
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
