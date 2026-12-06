import type { AdminIdentity } from './types.js';
import type { BackendRuntime } from './core/registry.js';

declare global {
  namespace Express {
    interface Request {
      id: string;
      startTime: number;
      admin?: AdminIdentity;
      backend?: BackendRuntime;
      backendAttempt?: number;
    }
  }
}

export {};
