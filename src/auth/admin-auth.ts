import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import type { Config } from '../config.js';
import type { StateStore } from '../core/state-store.js';
import type { AdminRole } from '../types.js';
import { hashPassword, verifyPassword } from './password.js';

export const ADMIN_COOKIE = 'lccg_admin';
export const CSRF_COOKIE = 'lccg_csrf';
const JWT_ISSUER = 'lccg-lb';
const JWT_AUDIENCE = 'lccg-lb-admin';

interface Account {
  username: string;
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
  role: AdminRole;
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

export class AdminAuth {
  private readonly secret: Uint8Array;
  private readonly accounts: Account[];
  private readonly dummyHashPromise: Promise<string>;

  constructor(
    private readonly config: Config,
    private readonly stateStore: StateStore
  ) {
    this.secret = new TextEncoder().encode(config.jwtSecret);
    this.accounts = [
      {
        username: config.adminUsername,
        role: 'admin',
        passwordHash: config.adminPasswordHash
      },
      {
        username: config.superAdminUsername,
        role: 'superadmin',
        passwordHash: config.superAdminPasswordHash
      }
    ];
    this.dummyHashPromise = hashPassword(randomBytes(24).toString('base64url'));
  }

  async authenticate(username: string, password: string): Promise<Account | null> {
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
    account: { username: string; role: AdminRole },
    csrfToken = randomBytes(32).toString('base64url')
  ): Promise<IssuedToken> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + this.config.authTtlSeconds;
    return new SignJWT({
      role: account.role,
      ver: this.stateStore.tokenVersion,
      typ: 'admin',
      csr: csrfToken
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
        typeof payload.exp !== 'number'
      ) {
        return null;
      }
      if (payload.ver !== this.stateStore.tokenVersion) return null;
      return {
        username: payload.sub,
        role: payload.role,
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
