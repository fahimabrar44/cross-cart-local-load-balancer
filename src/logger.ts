import pino, { type Logger } from 'pino';
import type { Config } from './config.js';

export type { Logger };

export function createLogger(config: Config): Logger {
  return pino({
    level: config.logLevel,
    base: {
      service: 'lccg-lb',
      instanceId: config.instanceId,
      version: config.version
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'password',
        '*.password',
        'token',
        '*.token',
        'accessToken',
        '*.accessToken',
        'authorization',
        '*.authorization',
        'headers.authorization',
        'secret',
        '*.secret'
      ],
      censor: '[REDACTED]'
    },
    formatters: {
      level: (label) => ({ level: label })
    }
  });
}

export function createSilentLogger(): Logger {
  return pino({ level: 'silent' });
}
