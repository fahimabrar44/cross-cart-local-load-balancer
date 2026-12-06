# Local Load Test Results

## Test metadata

- **Executed:** 2026-12-06
- **Harness:** `npm run benchmark:local`
- **Gateways:** 1 LCCG-LB process
- **Backends:** 5 loopback mock services (HTTP, healthy JSON `/health`)
- **Load generator:** `scripts/loadtest.mjs` (native Node HTTP agent, keep-alive)
- **Scenarios:** 5, 50, 100, 500 concurrent clients
- **Duration:** 6 seconds per scenario after a 2-second warm-up
- **Rate limiting:** disabled in the harness
- **Target path:** `/api/v1/benchmark`
- **Machine:** Node v26.13.1, Windows 10.0.26300, 8 logical CPUs, 8 GiB RAM
- **Network:** loopback only; no Render/TLS/WAN latency

## Results

| Concurrency | Requests in ~6s | Throughput | p50 | p95 | p99 | Failures |
|---:|---:|---:|---:|---:|---:|---:|
| 5 | 31,471 | 5,243 req/s | 0.71 ms | 1.76 ms | 5.95 ms | 0 |
| 50 | 28,027 | 4,665 req/s | 9.74 ms | 17.13 ms | 22.40 ms | 0 |
| 100 | 13,091 | 2,172 req/s | 44.54 ms | 69.12 ms | 88.34 ms | 0 |
| 500 | 29,598 | 4,864 req/s | 95.42 ms | 129.35 ms | 332.43 ms | 0 |

The single Node process showed multi-thousand-requests/second throughput with zero failures. Loopback results on this shared Windows workstation varied materially between runs (an earlier run measured roughly 2.6–2.9k req/s; the 100-client stage was the noisiest in this run). The figures demonstrate concurrency behavior, not a guaranteed capacity.

## Reproduce

```bash
npm ci
npm --prefix admin ci
npm run build:server
npm run benchmark:local
```

Single scenario:

```bash
npm run loadtest -- --url http://127.0.0.1:10000 --path /healthz \
  --concurrency 100 --duration 10
```

Machine-readable output:

```bash
npm run loadtest -- --url http://127.0.0.1:10000 --concurrency 50 \
  --duration 10 --json
```

## Interpretation and limits

- These results validate the harness and demonstrate the relative concurrency behavior of the proxy on loopback.
- They do **not** predict Render throughput, cross-region latency, backend business processing, database load, TLS overhead, platform bandwidth, or behavior under the configured per-IP rate limit.
- Rate limiting was disabled. Production defaults to 300 requests/minute per client IP; high-concurrency tests from one IP will quickly receive HTTP 429 by design.
- Mock backends return a tiny JSON body. Real responses, uploads, downloads, compression, and backend processing will change results substantially.
- The proxy uses a single Node process; horizontal scaling would require a shared control-plane design (not included).
- Health probes were active during the benchmark, adding a negligible but real load.

## Recommended production validation

1. Deploy a staging LCCG-LB and run the load generator against a read-only endpoint approved by the backend owners.
2. Use multiple source IPs or a load-testing service to avoid the per-IP rate limiter masking capacity.
3. Measure with realistic payloads and backend latency.
4. Monitor gateway CPU, memory, event-loop lag, Render bandwidth, and backend 429/5xx.
5. Run 5/50/100/500-client stages with soak and spike profiles.
6. Do not publish production performance claims without recording the exact environment, rate-limit settings, payloads, backend state, and date.
