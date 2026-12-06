#!/usr/bin/env node
import { randomBytes, scryptSync } from 'node:crypto';

const password = process.argv[2];
if (!password) {
  process.stderr.write(
    'Usage: npm run hash-password -- "your-strong-password"\n' +
      'The password is never written to disk; the scrypt hash is safe for ADMIN_PASSWORD_HASH.\n'
  );
  process.exit(1);
}
if (password.length < 12) {
  process.stderr.write(
    'Refusing to hash a password shorter than 12 characters. Use a unique, strong password.\n'
  );
  process.exit(1);
}

const N = 16_384;
const r = 8;
const p = 1;
const salt = randomBytes(16);
const derived = scryptSync(password, salt, 64, {
  N,
  r,
  p,
  maxmem: 64 * 1024 * 1024
});
process.stdout.write(
  `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${derived.toString('base64url')}\n`
);
