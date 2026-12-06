import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Socket } from 'node:net';

export type HealthMode = 'healthy' | 'degraded' | 'error' | 'invalid' | 'hang';

export interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export interface MockBackendState {
  healthMode: HealthMode;
  defaultStatus: number;
  failPath: string | null;
  failStatus: number;
  delayMs: number;
}

export interface MockBackendContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  captured: CapturedRequest;
  state: MockBackendState;
  mock: MockBackend;
}

export interface MockBackendOptions {
  name: string;
  region?: string;
  healthMode?: HealthMode;
  defaultStatus?: number;
  delayMs?: number;
  apiHandler?: (context: MockBackendContext) => void | Promise<void>;
}

export class MockBackend {
  readonly name: string;
  readonly region: string;
  readonly requests: CapturedRequest[] = [];
  readonly state: MockBackendState;
  healthChecks = 0;
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly apiHandler?: (context: MockBackendContext) => void | Promise<void>;
  private requestCounter = 0;
  url = '';

  constructor(options: MockBackendOptions) {
    this.name = options.name;
    this.region = options.region ?? 'Oregon';
    this.apiHandler = options.apiHandler;
    this.state = {
      healthMode: options.healthMode ?? 'healthy',
      defaultStatus: options.defaultStatus ?? 200,
      failPath: null,
      failStatus: 503,
      delayMs: options.delayMs ?? 0
    };
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    this.server.keepAliveTimeout = 1_000;
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${address.port}`;
    return this;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  resetStats(): void {
    this.requests.length = 0;
    this.healthChecks = 0;
  }

  setHealthMode(mode: HealthMode): void {
    this.state.healthMode = mode;
  }

  get apiRequestCount(): number {
    return this.requests.length;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/health') {
      this.healthChecks += 1;
      this.respondToHealth(res);
      return;
    }

    if (url.pathname === '/api/v1/auth/logout' && req.method === 'POST') {
      this.respondJson(res, 200, {
        success: true,
        message: 'Logged out successfully',
        data: null,
        timestamp: new Date().toISOString(),
        requestId: `backend-auth-${this.healthChecks + this.requests.length}`
      });
      return;
    }

    if (url.pathname === '/api/v1/auth/login' && req.method === 'POST') {
      const bodyChunks: Buffer[] = [];
      for await (const chunk of req) {
        bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(bodyChunks).toString('utf8');
      const captured: CapturedRequest = {
        method: req.method ?? 'POST',
        url: req.url ?? '/',
        headers: req.headers,
        body: Buffer.concat(bodyChunks)
      };
      this.requests.push(captured);
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      this.respondToLogin(res, payload);
      return;
    }

    const captured: CapturedRequest = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: req.headers,
      body: Buffer.alloc(0)
    };
    this.requests.push(captured);

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (chunks.reduce((sum, item) => sum + item.length, 0) > 25 * 1024 * 1024) {
        res.statusCode = 413;
        res.end('body too large');
        return;
      }
    }
    captured.body = Buffer.concat(chunks);

    if (this.state.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.state.delayMs));
    }

    if (this.apiHandler) {
      await this.apiHandler({
        req,
        res,
        url,
        captured,
        state: this.state,
        mock: this
      });
      return;
    }

    const status =
      this.state.failPath && url.pathname === this.state.failPath
        ? this.state.failStatus
        : this.state.defaultStatus;
    this.requestCounter += 1;
    const payload = {
      backend: this.name,
      region: this.region,
      method: captured.method,
      url: captured.url,
      headers: captured.headers,
      body: captured.body.toString('utf8'),
      bodyLength: captured.body.length,
      requestNumber: this.requestCounter
    };
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('x-backend', this.name);
    res.setHeader('x-request-id', `backend-${this.name}-${this.requestCounter}`);
    res.setHeader('x-custom-response', 'preserved');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('set-cookie', [
      'app_session=backend-session; Path=/; HttpOnly',
      'lccg_admin=malicious; Path=/',
      'lccg_csrf=malicious; Path=/'
    ]);
    if (captured.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(JSON.stringify(payload));
  }

  private respondToLogin(
    res: ServerResponse,
    payload: Record<string, unknown>
  ): void {
    const identifier = String(payload.phone ?? '');
    const password = String(payload.password ?? '');
    const totpCode = String(payload.totpCode ?? '');

    const accounts: Record<
      string,
      { password: string; role: string; id: string; fullName: string; twoFactor?: boolean }
    > = {
      'admin@test.local': {
        password: 'Admin-Test-Password-123!',
        role: 'ADMIN',
        id: 'backend-admin-1',
        fullName: 'Admin Test'
      },
      'superadmin@test.local': {
        password: 'Super-Test-Password-123!',
        role: 'SUPER_ADMIN',
        id: 'backend-superadmin-1',
        fullName: 'Super Admin Test'
      },
      '2fa@test.local': {
        password: 'Two-Factor-Password-123!',
        role: 'ADMIN',
        id: 'backend-2fa-admin',
        fullName: 'Two Factor Admin',
        twoFactor: true
      },
      'merchant@test.local': {
        password: 'Merchant-Test-Password-123!',
        role: 'MERCHANT',
        id: 'backend-merchant-1',
        fullName: 'Merchant Test'
      }
    };
    const account = accounts[identifier];
    if (!account || account.password !== password) {
      this.respondJson(res, 401, {
        success: false,
        message: 'Invalid credentials',
        code: 'UNAUTHORIZED',
        timestamp: new Date().toISOString()
      });
      return;
    }
    if (account.twoFactor && totpCode !== '123456') {
      this.respondJson(res, 428, {
        success: false,
        message: 'TWO_FACTOR_REQUIRED',
        code: 'TWO_FACTOR_REQUIRED',
        timestamp: new Date().toISOString()
      });
      return;
    }
    const requestId = `backend-auth-${this.requests.length}`;
    res.setHeader('x-request-id', requestId);
    this.respondJson(res, 200, {
      success: true,
      message: 'Login successful',
      data: {
        user: {
          id: account.id,
          fullName: account.fullName,
          phone: '01700000000',
          email: identifier,
          role: account.role
        },
        accessToken: `backend-access-${account.id}`,
        refreshToken: `backend-refresh-${account.id}`,
        permissions: []
      },
      timestamp: new Date().toISOString(),
      requestId
    });
  }

  private respondJson(
    res: ServerResponse,
    status: number,
    payload: Record<string, unknown>
  ): void {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
  }

  private respondToHealth(res: ServerResponse): void {
    switch (this.state.healthMode) {
      case 'healthy':
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            status: 'healthy',
            checks: { database: { status: 'up' } }
          })
        );
        return;
      case 'degraded':
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            status: 'degraded',
            checks: { database: { status: 'up' }, redis: { status: 'down' } }
          })
        );
        return;
      case 'invalid':
        res.statusCode = 200;
        res.setHeader('content-type', 'text/plain');
        res.end('ok');
        return;
      case 'hang':
        return;
      case 'error':
      default:
        res.statusCode = 503;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ status: 'error' }));
    }
  }
}

export async function startMockBackend(
  options: MockBackendOptions
): Promise<MockBackend> {
  return new MockBackend(options).start();
}
