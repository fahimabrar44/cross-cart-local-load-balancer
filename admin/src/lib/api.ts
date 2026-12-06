import type {
  AdminConfig,
  AuditResponse,
  AuthConfig,
  AuthMe,
  BackendsResponse,
  ErrorsResponse,
  LoginResponse,
  LogsResponse,
  Overview,
  RequestOutcome,
  RoutingResponse,
  Strategy,
  User
} from '../types';

const API_ROOT = (
  import.meta.env.VITE_ADMIN_API_ROOT || '/lb/admin'
).replace(/\/+$/, '');
const API_PROXY_MODE = import.meta.env.VITE_ADMIN_API_PROXY === '1';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly requestId?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const cookie = part.trim();
    if (cookie.startsWith(prefix)) {
      try {
        return decodeURIComponent(cookie.slice(prefix.length));
      } catch {
        return cookie.slice(prefix.length);
      }
    }
  }
  return null;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json'
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (method !== 'GET') {
    const csrf = readCookie('lccg_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  // In Vercel proxy mode, the single serverless function at /api/gateway
  // receives the target admin path in a validated request header. This keeps
  // browser cookies same-origin to the Vercel deployment.
  if (API_PROXY_MODE) {
    headers['X-Admin-Api-Path'] = `/lb/admin${path}`;
  }
  const requestUrl = API_PROXY_MODE ? API_ROOT : `${API_ROOT}${path}`;

  let response: Response;
  try {
    response = await fetch(requestUrl, {
      method,
      headers,
      credentials: 'include',
      cache: 'no-store',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(
      'Unable to reach the gateway. Check your connection and try again.',
      0,
      'NETWORK_ERROR'
    );
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const body = (payload ?? {}) as {
      message?: string;
      code?: string;
      requestId?: string;
    };
    if (
      response.status === 401 &&
      !path.startsWith('/auth/login') &&
      !path.startsWith('/auth/token') &&
      !path.startsWith('/auth/emergency')
    ) {
      window.dispatchEvent(new Event('lccg:unauthorized'));
    }
    throw new ApiError(
      body.message || `Request failed with HTTP ${response.status}`,
      response.status,
      body.code,
      body.requestId || response.headers.get('x-request-id') || undefined
    );
  }

  return payload as T;
}

function queryString(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export interface LogFilters {
  limit?: number;
  outcome?: RequestOutcome | '';
  backendId?: string;
  method?: string;
  statusClass?: '2xx' | '3xx' | '4xx' | '5xx' | 'aborted' | '';
}

export interface LoginCodes {
  totpCode?: string;
  recoveryCode?: string;
}

export const api = {
  login(
    identifier: string,
    password: string,
    codes: LoginCodes = {}
  ): Promise<LoginResponse> {
    return request<LoginResponse>('/auth/login', {
      method: 'POST',
      body: { identifier, password, ...codes }
    });
  },
  emergencyLogin(username: string, password: string): Promise<LoginResponse> {
    return request<LoginResponse>('/auth/emergency', {
      method: 'POST',
      body: { username, password }
    });
  },
  authConfig(signal?: AbortSignal): Promise<AuthConfig> {
    return request<AuthConfig>('/auth/config', { signal });
  },
  logout(): Promise<void> {
    return request<void>('/auth/logout', { method: 'POST' });
  },
  me(signal?: AbortSignal): Promise<AuthMe> {
    return request<AuthMe>('/auth/me', { signal });
  },
  overview(
    windowSec: number,
    bucketSec: number,
    signal?: AbortSignal
  ): Promise<Overview> {
    return request<Overview>(
      `/overview${queryString({ windowSec, bucketSec })}`,
      { signal }
    );
  },
  backends(signal?: AbortSignal): Promise<BackendsResponse> {
    return request<BackendsResponse>('/backends', { signal });
  },
  updateBackend(
    id: string,
    patch: { enabled?: boolean; weight?: number }
  ): Promise<{ backend: unknown }> {
    return request(`/backends/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: patch
    });
  },
  healthCheck(id: string): Promise<unknown> {
    return request(`/backends/${encodeURIComponent(id)}/health-check`, {
      method: 'POST',
      body: {}
    });
  },
  resetCircuit(id: string): Promise<unknown> {
    return request(`/backends/${encodeURIComponent(id)}/circuit/reset`, {
      method: 'POST',
      body: {}
    });
  },
  runAllHealthChecks(): Promise<unknown> {
    return request('/health-checks', { method: 'POST', body: {} });
  },
  routing(signal?: AbortSignal): Promise<RoutingResponse> {
    return request<RoutingResponse>('/routing', { signal });
  },
  setRouting(strategy: Strategy): Promise<{ strategy: Strategy }> {
    return request('/routing', {
      method: 'PATCH',
      body: { strategy }
    });
  },
  logs(filters: LogFilters, signal?: AbortSignal): Promise<LogsResponse> {
    return request<LogsResponse>(
      `/logs${queryString({
        limit: filters.limit,
        outcome: filters.outcome,
        backendId: filters.backendId,
        method: filters.method,
        statusClass: filters.statusClass
      })}`,
      { signal }
    );
  },
  errors(limit: number, signal?: AbortSignal): Promise<ErrorsResponse> {
    return request<ErrorsResponse>(`/errors${queryString({ limit })}`, {
      signal
    });
  },
  config(signal?: AbortSignal): Promise<AdminConfig> {
    return request<AdminConfig>('/config', { signal });
  },
  audit(limit: number, signal?: AbortSignal): Promise<AuditResponse> {
    return request<AuditResponse>(`/audit${queryString({ limit })}`, {
      signal
    });
  },
  setMaintenance(enabled: boolean, message?: string): Promise<unknown> {
    return request('/maintenance', {
      method: 'POST',
      body: { enabled, message }
    });
  },
  revokeSessions(): Promise<unknown> {
    return request('/sessions/revoke', { method: 'POST', body: {} });
  }
};

export interface SessionUser extends User {
  capabilities: AuthMe['capabilities'];
}
