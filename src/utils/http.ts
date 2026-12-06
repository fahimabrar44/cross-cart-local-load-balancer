import type { Response } from 'express';

export interface GatewayErrorBody {
  error: string;
  message: string;
  statusCode: number;
  requestId: string;
  code?: string;
}

export function sendGatewayError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  requestId: string,
  headers: Record<string, string> = {}
): void {
  if (res.headersSent) return;
  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
  res.status(statusCode).json({
    error: statusText(statusCode),
    message,
    statusCode,
    requestId,
    code
  } satisfies GatewayErrorBody);
}

export function statusText(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'Bad Request';
    case 401:
      return 'Unauthorized';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not Found';
    case 408:
      return 'Request Timeout';
    case 413:
      return 'Payload Too Large';
    case 429:
      return 'Too Many Requests';
    case 502:
      return 'Bad Gateway';
    case 503:
      return 'Service Unavailable';
    case 504:
      return 'Gateway Timeout';
    default:
      return statusCode >= 500 ? 'Internal Server Error' : 'Request Error';
  }
}

export function sanitizeLogText(value: string, maxLength = 300): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, maxLength);
}

export function stripQuery(path: string, maxLength = 300): string {
  return sanitizeLogText(path.split('?')[0] || '/', maxLength);
}

/**
 * Converts path parameters to bounded labels for logs/metrics so identifiers
 * (tracking numbers, ObjectIds, UUIDs, opaque tokens) are not persisted in
 * telemetry. Proxy traffic itself still uses the original raw path.
 */
export function normalizeRoute(path: string, maxLength = 300): string {
  const pathname = stripQuery(path, 4_096);
  const normalized = pathname
    .split('/')
    .map((segment) => {
      if (!segment) return segment;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) {
        return ':id';
      }
      if (/^[0-9a-f]{24}$/i.test(segment)) return ':id';
      if (/^\d{4,}$/.test(segment)) return ':id';
      if (/^[A-Za-z]{1,4}\d{6,}[A-Za-z0-9]*$/.test(segment)) return ':id';
      if (
        segment.length >= 8 &&
        /[A-Za-z]/.test(segment) &&
        /\d/.test(segment) &&
        /^[A-Za-z0-9_-]+$/.test(segment)
      ) {
        return ':id';
      }
      if (/^[A-Za-z0-9_-]{40,}$/.test(segment)) return ':token';
      return segment;
    })
    .join('/');
  return sanitizeLogText(normalized, maxLength);
}

export function safeRequestId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(value)) return null;
  return value;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}
