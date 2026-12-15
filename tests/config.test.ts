import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_BACKENDS, loadConfig } from '../src/config.js';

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

describe('domestic backend fleet', () => {
  it('ships the five domestic Render backends in round-robin order', () => {
    const config = loadConfig(baseEnv());
    expect(DEFAULT_BACKENDS).toHaveLength(5);
    expect(config.backends.map((backend) => backend.id)).toEqual([
      'domestic-1',
      'domestic-2',
      'domestic-3',
      'domestic-4',
      'domestic-5'
    ]);
    expect(config.backends.map((backend) => backend.url)).toEqual([
      'https://cross-cart-global-domistic-courier-j9zn.onrender.com',
      'https://cross-cart-global-domistic-courier-1-5phx.onrender.com',
      'https://cross-cart-global-domistic-courier-buq9.onrender.com',
      'https://cross-cart-global-domistic-courier-1.onrender.com',
      'https://cross-cart-global-domistic-courier-wz0j.onrender.com'
    ]);
    // Domestic backends report degraded while optional Redis is absent.
    expect(config.healthCheckAcceptedStatuses).toEqual(['healthy', 'degraded']);
  });

  it('maps stale legacy lccg environment variables onto the domestic fleet', () => {
    const config = loadConfig(
      baseEnv({
        BACKEND_1_URL: 'https://lccg.onrender.com',
        BACKEND_1_ID: 'lccg',
        BACKEND_1_NAME: 'LCCG',
        BACKEND_1_REGION: 'Oregon',
        BACKEND_2_URL: 'https://lccg-1.onrender.com',
        BACKEND_2_ID: 'lccg-1',
        BACKEND_2_NAME: 'LCCG-1',
        BACKEND_2_REGION: 'Oregon',
        BACKEND_5_URL: 'https://lccg-4.onrender.com',
        BACKEND_5_ID: 'lccg-4',
        BACKEND_5_NAME: 'LCCG-4',
        BACKEND_5_REGION: 'Frankfurt',
        BACKEND_6_URL: 'https://lccg-5.onrender.com',
        BACKEND_6_ID: 'lccg-5',
        BACKEND_6_NAME: 'LCCG-5',
        BACKEND_6_REGION: 'Ohio'
      })
    );
    expect(config.backends).toHaveLength(5);
    expect(config.backends.map((backend) => backend.url)).toEqual(
      DEFAULT_BACKENDS.map((backend) => backend.url)
    );
    expect(config.backends[0]).toMatchObject({
      id: 'domestic-1',
      name: 'Domestic-1',
      region: 'Render'
    });
  });

  it('maps a legacy BACKENDS_JSON fleet by position and drops retired extras', () => {
    const legacyJson = [
      { id: 'lccg', name: 'LCCG', url: 'https://lccg.onrender.com', region: 'Oregon' },
      { id: 'lccg-1', name: 'LCCG-1', url: 'https://lccg-1.onrender.com', region: 'Oregon' },
      { id: 'lccg-2', name: 'LCCG-2', url: 'https://lccg-2.onrender.com', region: 'Oregon' },
      { id: 'lccg-3', name: 'LCCG-3', url: 'https://lccg-3.onrender.com', region: 'Singapore' },
      { id: 'lccg-4', name: 'LCCG-4', url: 'https://lccg-4.onrender.com', region: 'Frankfurt' },
      { id: 'lccg-5', name: 'LCCG-5', url: 'https://lccg-5.onrender.com', region: 'Ohio' }
    ];
    const config = loadConfig(
      baseEnv({
        BACKENDS_JSON: JSON.stringify(legacyJson),
        BACKEND_1_URL: 'https://lccg.onrender.com'
      })
    );
    expect(config.backends).toHaveLength(5);
    expect(config.backends.map((backend) => backend.id)).toEqual([
      'domestic-1',
      'domestic-2',
      'domestic-3',
      'domestic-4',
      'domestic-5'
    ]);
    expect(config.backends.every((backend) => backend.url.includes('cross-cart-global-domistic-courier'))).toBe(true);
  });

  it('keeps explicit strict health checking for non-domestic custom fleets', () => {
    const config = loadConfig(
      baseEnv({
        BACKENDS_JSON: JSON.stringify([
          { id: 'custom-1', name: 'Custom', url: 'http://127.0.0.1:9001', region: 'Local' }
        ]),
        HEALTH_ACCEPTED_STATUSES: 'healthy'
      })
    );
    expect(config.healthCheckAcceptedStatuses).toEqual(['healthy']);
  });
});

describe('emergency admin credential validation', () => {
  it('allows placeholder admin hashes when emergency login is disabled', () => {
    const config = loadConfig(
      baseEnv({
        ADMIN_PASSWORD_HASH: 'REPLACE_WITH_SCRYPT_HASH',
        SUPER_ADMIN_PASSWORD_HASH: 'CHANGE_ME',
        ADMIN_EMERGENCY_LOGIN: 'false'
      })
    );
    expect(config.emergencyAdminLoginEnabled).toBe(false);
    expect(
      config.configWarnings.some((warning) => warning.includes('ADMIN_PASSWORD_HASH'))
    ).toBe(true);
  });

  it('rejects placeholder admin hashes when emergency login is enabled', () => {
    expect(() =>
      loadConfig(
        baseEnv({
          ADMIN_PASSWORD_HASH: 'REPLACE_WITH_SCRYPT_HASH',
          ADMIN_EMERGENCY_LOGIN: 'true'
        })
      )
    ).toThrow(/ADMIN_PASSWORD_HASH still contains a placeholder/);
  });

  it('rejects malformed admin hashes when emergency login is enabled', () => {
    expect(() =>
      loadConfig(
        baseEnv({
          ADMIN_PASSWORD_HASH: 'not-a-scrypt-hash',
          ADMIN_EMERGENCY_LOGIN: 'true'
        })
      )
    ).toThrow(/ADMIN_PASSWORD_HASH must be a supported scrypt hash/);
  });
});
