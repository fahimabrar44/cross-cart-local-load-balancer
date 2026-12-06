import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import type { Config } from '../config.js';
import type { StateStore } from '../core/state-store.js';
import type { AdminAuthSource, AdminRole } from '../types.js';
import { hashPassword, verifyPassword } from './password.js';
import type {
  BackendAdminSession,
  BackendAuthService
} from './backend-auth.js';

export const ADMIN_COOKIE = 'lccg_admin';
export const CSRF_COOKIE = 'lccg_csrf';
const JWT_ISSUER = 'lccg-lb';
const JWT_AUDIENCE = 'lccg-lb-admin';

interface Account {
  username: string;
  name: string;
  role: AdminRole;
  passwordHash: string;
}

export interface IssuedToken {
  token: string;
  expiresAt: string;
  csrfToken: string;
}

export interface AuthenticatedAdmin {
  username: string;
  name: string;
  role: AdminRole;
  authSource: AdminAuthSource;
  backendId: string | null;
  backendName: string | null;
  region: string | null;
  backendRole: string | null;
  expiresAt: string;
  tokenVersion: number;
  csrfToken: string;
}

export interface AdminCapabilities {
  canManageBackends: boolean;
  canManageRouting: boolean;
  canViewLogs: boolean;
  canViewAudit: boolean;
  canManageMaintenance: boolean;
  canRevokeSessions: boolean;
}

export interface AdminTokenAccount {
  username: string;
  name: string;
  role: AdminRole;
  authSource: AdminAuthSource;
  backendId?: string | null;
  backendName?: string | null;
  region?: string | null;
  backendRole?: string | null;
}

export class AdminAuth {
  private readonly secret: Uint8Array;
  private readonly accounts: Account[];
  private readonly dummyHashPromise: Promise<string>;

  constructor(
    private readonly config: Config,
    private readonly stateStore: StateStore,
    private readonly backendAuth: BackendAuthService
  ) {
    this.secret = new TextEncoder().encode(config.jwtSecret);
    this.accounts = [
      {
        username: config.adminUsername,
        name: config.adminUsername,
        role: 'admin',
        passwordHash: config.adminPasswordHash
      },
      {
        username: config.superAdminUsername,
        name: config.superAdminUsername,
        role: 'superadmin',
        passwordHash: config.superAdminPasswordHash
      }
    ];
    this.dummyHashPromise = hashPassword(randomBytes(24).toString('base64url'));
  }

  async authenticateBackend(input: {
    identifier: string;
    password: string;
    totpCode?: string;
    recoveryCode?: string;
    requestId: string;
  }): Promise<BackendAdminSession> {
    return this.backendAuth.authenticate(input.identifier, input.password, {
      totpCode: input.totpCode,
      recoveryCode: input.recoveryCode,
      requestId: input.requestId
    });
  }

  async authenticateEmergency(
    username: string,
    password: string
  ): Promise<Account | null> {
    const normalized = username.trim().toLowerCase();
    const account = this.accounts.find(
      (candidate) => candidate.username.toLowerCase() === normalized
    );
    if (!account) {
      const dummy = await this.dummyHashPromise;
      await verifyPassword(password, dummy);
      return null;
    }
    const valid = await verifyPassword(password, account.passwordHash);
    return valid ? account : null;
  }

  issueToken(
    account: AdminTokenAccount,
    csrfToken = randomBytes(32).toString('base64url')
  ): Promise<IssuedToken> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + this.config.authTtlSeconds;
    return new SignJWT({
      role: account.role,
      ver: this.stateStore.tokenVersion,
      typ: 'admin',
      csr: csrfToken,
      name: account.name,
      src: account.authSource,
      backendId: account.backendId ?? null,
      backendName: account.backendName ?? null,
      region: account.region ?? null,
      backendRole: account.backendRole ?? null
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(account.username)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setJti(randomBytes(16).toString('base64url'))
      .setExpirationTime(expiresAtSeconds)
      .sign(this.secret)
      .then((token) => ({
        token,
        csrfToken,
        expiresAt: new Date(expiresAtSeconds * 1000).toISOString()
      }));
  }

  async verifyToken(token: string): Promise<AuthenticatedAdmin | null> {
    try {
      const { payload } = await jwtVerify(token, this.secret, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        clockTolerance: 5
      });
      if (
        payload.typ !== 'admin' ||
        typeof payload.sub !== 'string' ||
        (payload.role !== 'admin' && payload.role !== 'superadmin') ||
        typeof payload.ver !== 'number' ||
        typeof payload.csr !== 'string' ||
        payload.csr.length < 16 ||
        typeof payload.exp !== 'number' ||
        (payload.src !== 'backend' && payload.src !== 'emergency')
      ) {
        return null;
      }
      if (payload.ver !== this.stateStore.tokenVersion) return null;
      return {
        username: payload.sub,
        name: typeof payload.name === 'string' ? payload.name : payload.sub,
        role: payload.role,
        authSource: payload.src,
        backendId:
          typeof payload.backendId === 'string' ? payload.backendId : null,
        backendName:
          typeof payload.backendName === 'string' ? payload.backendName : null,
        region: typeof payload.region === 'string' ? payload.region : null,
        backendRole:
          typeof payload.backendRole === 'string' ? payload.backendRole : null,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        tokenVersion: payload.ver,
        csrfToken: payload.csr
      };
    } catch {
      return null;
    }
  }

  verifyStatusToken(provided: string | undefined): boolean {
    if (!this.config.statusToken || !provided) return false;
    const expected = Buffer.from(this.config.statusToken, 'utf8');
    const actual = Buffer.from(provided, 'utf8');
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  }

  setAuthCookies(res: Response, issued: IssuedToken): void {
    const maxAge = Math.max(
      1_000,
      new Date(issued.expiresAt).getTime() - Date.now()
    );
    res.cookie(ADMIN_COOKIE, issued.token, {
      httpOnly: true,
      secure: this.config.adminCookieSecure,
      sameSite: 'strict',
      path: '/',
      maxAge
    });
    res.cookie(CSRF_COOKIE, issued.csrfToken, {
      httpOnly: false,
      secure: this.config.adminCookieSecure,
      sameSite: 'strict',
      path: '/',
      maxAge
    });
  }

  clearAuthCookies(res: Response): void {
    const base = {
      secure: this.config.adminCookieSecure,
      sameSite: 'strict' as const,
      path: '/'
    };
    res.clearCookie(ADMIN_COOKIE, { ...base, httpOnly: true });
    res.clearCookie(CSRF_COOKIE, { ...base, httpOnly: false });
  }

  static capabilities(role: AdminRole): AdminCapabilities {
    const superadmin = role === 'superadmin';
    return {
      canManageBackends: true,
      canManageRouting: true,
      canViewLogs: true,
      canViewAudit: superadmin,
      canManageMaintenance: superadmin,
      canRevokeSessions: superadmin
    };
  }
}
