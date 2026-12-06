import http, { type Agent as HttpAgent } from 'node:http';
import https, { type Agent as HttpsAgent } from 'node:https';
import type { BackendConfig } from '../types.js';

export interface HealthProbeOptions {
  timeoutMs: number;
  acceptedStatuses: string[];
  requireStatusField: boolean;
  sharedSecret: string | null;
  instanceId: string;
  httpAgent: HttpAgent;
  httpsAgent: HttpsAgent;
}

export interface HealthProbeResult {
  ok: boolean;
  latencyMs: number;
  errorCode: string | null;
  detail: string | null;
  reportedStatus: string | null;
}

const MAX_BODY_BYTES = 64 * 1024;
let probeCounter = 0;

export function probeBackendHealth(
  backend: BackendConfig,
  options: HealthProbeOptions
): Promise<HealthProbeResult> {
  const started = performance.now();
  const base = new URL(backend.url);
  const target = new URL(base.origin);
  target.pathname = backend.healthPath;
  target.search = '';
  target.hash = '';

  const isHttps = target.protocol === 'https:';
  const transport = isHttps ? https : http;
  const agent = isHttps ? options.httpsAgent : options.httpAgent;
  const headers: Record<string, string> = {
    accept: 'application/json',
    'user-agent': 'LCCG-LB-HealthCheck/1.0',
    'x-gateway-id': options.instanceId,
    'x-lb-health-check': `${options.instanceId}-${++probeCounter}`
  };
  if (options.sharedSecret) {
    headers['x-gateway-secret'] = options.sharedSecret;
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (result: Omit<HealthProbeResult, 'latencyMs'>): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        ...result,
        latencyMs: Math.round((performance.now() - started) * 100) / 100
      });
    };

    let request: http.ClientRequest;
    try {
      request = transport.request(
        target,
        {
          method: 'GET',
          headers,
          agent,
          timeout: options.timeoutMs
        },
        (response) => {
          const statusCode = response.statusCode ?? 0;
          const chunks: Buffer[] = [];
          let bytes = 0;

          if (statusCode < 200 || statusCode >= 300) {
            response.resume();
            finish({
              ok: false,
              errorCode: `http_${statusCode}`,
              detail: `Health endpoint returned HTTP ${statusCode}`,
              reportedStatus: null
            });
            return;
          }

          response.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > MAX_BODY_BYTES) {
              request.destroy();
              finish({
                ok: false,
                errorCode: 'health_body_too_large',
                detail: 'Health response exceeded 64 KiB',
                reportedStatus: null
              });
              return;
            }
            chunks.push(chunk);
          });

          response.on('end', () => {
            let body: unknown = null;
            let reportedStatus: string | null = null;
            if (chunks.length > 0) {
              try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              } catch {
                if (options.requireStatusField) {
                  finish({
                    ok: false,
                    errorCode: 'invalid_health_json',
                    detail: 'Health endpoint did not return valid JSON',
                    reportedStatus: null
                  });
                  return;
                }
              }
            }

            if (options.requireStatusField) {
              if (!body || typeof body !== 'object') {
                finish({
                  ok: false,
                  errorCode: 'health_status_missing',
                  detail: 'Health response did not contain a status field',
                  reportedStatus: null
                });
                return;
              }
              const status = (body as { status?: unknown }).status;
              if (typeof status !== 'string') {
                finish({
                  ok: false,
                  errorCode: 'health_status_missing',
                  detail: 'Health response did not contain a string status field',
                  reportedStatus: null
                });
                return;
              }
              reportedStatus = status.toLowerCase();
              if (!options.acceptedStatuses.includes(reportedStatus)) {
                finish({
                  ok: false,
                  errorCode: `health_status_${reportedStatus || 'unknown'}`,
                  detail: `Backend reported health status "${status}"`,
                  reportedStatus
                });
                return;
              }
            }

            finish({
              ok: true,
              errorCode: null,
              detail: null,
              reportedStatus
            });
          });

          response.on('error', (error: Error) => {
            finish({
              ok: false,
              errorCode: 'health_response_error',
              detail: error.message,
              reportedStatus: null
            });
          });
        }
      );

      request.on('timeout', () => {
        request.destroy();
        finish({
          ok: false,
          errorCode: 'health_timeout',
          detail: `Health check timed out after ${options.timeoutMs} ms`,
          reportedStatus: null
        });
      });

      request.on('error', (error: Error) => {
        finish({
          ok: false,
          errorCode: 'health_connection_error',
          detail: error.message,
          reportedStatus: null
        });
      });

      timer = setTimeout(() => {
        request.destroy();
        finish({
          ok: false,
          errorCode: 'health_timeout',
          detail: `Health check timed out after ${options.timeoutMs} ms`,
          reportedStatus: null
        });
      }, options.timeoutMs + 50);
      timer.unref();

      request.end();
    } catch (error) {
      finish({
        ok: false,
        errorCode: 'health_request_error',
        detail: error instanceof Error ? error.message : 'Unknown health check error',
        reportedStatus: null
      });
    }
  });
}
