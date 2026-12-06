import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const tempDirs: string[] = [];

function baseEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    ADMIN_USERNAME: 'test-admin',
    ADMIN_PASSWORD_HASH: 'scrypt$16384$8$1$abc$def',
    SUPER_ADMIN_USERNAME: 'test-superadmin',
    SUPER_ADMIN_PASSWORD_HASH: 'scrypt$16384$8$1$ghi$jkl',
    ADMIN_JWT_SECRET: 'REPLACE_WITH_AT_LEAST_32_RANDOM_CHARACTERS',
    CORS_ORIGINS: 'http://allowed.example',
    ...overrides
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('JWT secret bootstrap', () => {
  it('generates and reuses a persistent secret when the env value is a placeholder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lccg-lb-jwt-'));
    tempDirs.push(dir);
    const secretFile = join(dir, 'admin-jwt-secret');
    const env = baseEnv({ ADMIN_JWT_SECRET_FILE: secretFile });

    const first = loadConfig(env);
    expect(first.jwtSecretSource).toBe('generated');
    expect(first.jwtSecretFile).toBe(secretFile);
    expect(first.jwtSecret).toHaveLength(96);
    expect(first.configWarnings.join(' ')).toContain('ADMIN_JWT_SECRET');
    expect(readFileSync(secretFile, 'utf8').trim()).toBe(first.jwtSecret);

    const second = loadConfig(env);
    expect(second.jwtSecretSource).toBe('file');
    expect(second.jwtSecret).toBe(first.jwtSecret);
  });

  it('rejects an explicitly configured short secret instead of silently replacing it', () => {
    expect(() => loadConfig(baseEnv({ ADMIN_JWT_SECRET: 'too-short' }))).toThrow(
      /at least 32 characters/
    );
  });

  it('uses an explicit strong secret without creating a file', () => {
    const config = loadConfig(
      baseEnv({ ADMIN_JWT_SECRET: 'a'.repeat(64) })
    );
    expect(config.jwtSecretSource).toBe('env');
    expect(config.jwtSecretFile).toBeNull();
  });
});
