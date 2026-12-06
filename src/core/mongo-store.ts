import {
  MongoClient,
  type Collection,
  type Db
} from 'mongodb';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import type {
  AuditEntry,
  GatewayState,
  MongoPersistenceStatus
} from '../types.js';

const STATE_COLLECTION = 'gateway_state';
const AUDIT_COLLECTION = 'audit_events';
const STATE_ID = 'gateway_state';

interface StateDocument extends Omit<GatewayState, 'updatedAt'> {
  _id: string;
  updatedAt: Date;
}

interface AuditDocument extends Omit<AuditEntry, 'timestamp'> {
  _id: string;
  timestamp: Date;
  expiresAt: Date;
}

/**
 * Optional MongoDB persistence for control-plane state and the durable audit
 * trail. The gateway intentionally keeps running when Mongo is not configured
 * or (unless MONGODB_REQUIRED=true) cannot be reached: a load balancer must
 * not become unavailable because its reporting database is offline.
 */
export class MongoStore {
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private stateCollection: Collection<StateDocument> | null = null;
  private auditCollection: Collection<AuditDocument> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private lastAuditErrorAt = 0;
  private connected = false;
  private lastError: string | null = null;

  constructor(
    private readonly config: Config,
    private readonly logger: Logger
  ) {}

  get configured(): boolean {
    return Boolean(this.config.mongoUri);
  }

  get status(): MongoPersistenceStatus {
    return {
      configured: this.configured,
      connected: this.connected,
      database: this.configured ? this.config.mongoDatabase : null,
      required: this.config.mongoRequired,
      error: this.lastError
    };
  }

  async connect(): Promise<void> {
    if (!this.config.mongoUri) return;

    try {
      const client = new MongoClient(this.config.mongoUri, {
        appName: 'lccg-lb',
        serverSelectionTimeoutMS: this.config.mongoTimeoutMs,
        connectTimeoutMS: this.config.mongoTimeoutMs,
        maxPoolSize: 5,
        minPoolSize: 0
      });
      await client.connect();
      const db = client.db(this.config.mongoDatabase);
      await db.command({ ping: 1 });
      this.client = client;
      this.db = db;
      this.stateCollection = db.collection<StateDocument>(STATE_COLLECTION);
      this.auditCollection = db.collection<AuditDocument>(AUDIT_COLLECTION);

      await this.stateCollection.createIndex({ updatedAt: -1 });
      await this.auditCollection.createIndex({ timestamp: -1 });
      await this.auditCollection.createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0 }
      );

      this.connected = true;
      this.lastError = null;
      this.logger.info(
        {
          database: this.config.mongoDatabase,
          auditRetentionDays: this.config.mongoAuditRetentionDays
        },
        'mongo_connected'
      );
    } catch (error) {
      this.lastError = sanitizeMongoError(error);
      this.logger.warn(
        {
          database: this.config.mongoDatabase,
          required: this.config.mongoRequired,
          error: this.lastError
        },
        'mongo_connection_failed'
      );
      await this.client?.close().catch(() => undefined);
      this.client = null;
      this.db = null;
      this.stateCollection = null;
      this.auditCollection = null;
      this.connected = false;
      if (this.config.mongoRequired) {
        throw new Error(
          `MongoDB is required but could not be reached: ${this.lastError}`
        );
      }
    }
  }

  async loadState(): Promise<GatewayState | null> {
    if (!this.connected || !this.stateCollection) return null;
    try {
      const document = await this.stateCollection.findOne({ _id: STATE_ID });
      if (!document) return null;
      const { _id: _ignored, ...rest } = document;
      return {
        ...rest,
        updatedAt:
          document.updatedAt instanceof Date
            ? document.updatedAt.toISOString()
            : new Date().toISOString()
      } as GatewayState;
    } catch (error) {
      this.logPersistenceFailure('mongo_state_load_failed', error);
      return null;
    }
  }

  saveState(state: GatewayState): Promise<void> {
    if (!this.connected || !this.stateCollection) {
      return Promise.resolve();
    }
    const document: StateDocument = {
      _id: STATE_ID,
      version: 1,
      routingStrategy: state.routingStrategy,
      backendOverrides: state.backendOverrides,
      tokenVersion: state.tokenVersion,
      maintenance: state.maintenance,
      updatedAt: new Date(state.updatedAt)
    };
    const collection = this.stateCollection;
    this.writeChain = this.writeChain
      .then(async () => {
        await collection.replaceOne({ _id: STATE_ID }, document, {
          upsert: true
        });
      })
      .catch((error: unknown) => {
        this.logPersistenceFailure('mongo_state_save_failed', error);
      });
    return this.writeChain;
  }

  recordAudit(entry: AuditEntry): void {
    if (!this.connected || !this.auditCollection) return;
    const timestamp = new Date(entry.timestamp);
    const expiresAt = new Date(
      timestamp.getTime() +
        this.config.mongoAuditRetentionDays * 24 * 60 * 60 * 1_000
    );
    void this.auditCollection
      .insertOne({
        ...entry,
        _id: entry.id,
        timestamp,
        expiresAt
      })
      .catch((error: unknown) => {
        this.logPersistenceFailure('mongo_audit_write_failed', error);
      });
  }

  async listAudit(limit = 100): Promise<AuditEntry[]> {
    if (!this.connected || !this.auditCollection) return [];
    try {
      const documents = await this.auditCollection
        .find({})
        .sort({ timestamp: -1 })
        .limit(Math.max(1, Math.min(limit, 500)))
        .toArray();
      return documents.map((document) => ({
        id: document._id,
        timestamp:
          document.timestamp instanceof Date
            ? document.timestamp.toISOString()
            : new Date(document.timestamp).toISOString(),
        actor: document.actor,
        role: document.role,
        action: document.action,
        target: document.target,
        outcome: document.outcome,
        requestId: document.requestId,
        details: document.details
      }));
    } catch (error) {
      this.logPersistenceFailure('mongo_audit_read_failed', error);
      return [];
    }
  }

  async close(): Promise<void> {
    await this.writeChain.catch(() => undefined);
    const client = this.client;
    this.client = null;
    this.db = null;
    this.stateCollection = null;
    this.auditCollection = null;
    this.connected = false;
    if (client) {
      await client.close().catch((error: unknown) => {
        this.logPersistenceFailure('mongo_close_failed', error);
      });
    }
  }

  private logPersistenceFailure(event: string, error: unknown): void {
    this.lastError = sanitizeMongoError(error);
    // Avoid flooding logs when Mongo accepts the connection but writes fail
    // repeatedly (for example after a network partition).
    const now = Date.now();
    if (now - this.lastAuditErrorAt < 60_000) return;
    this.lastAuditErrorAt = now;
    this.logger.warn({ error: this.lastError }, event);
  }
}

function sanitizeMongoError(error: unknown): string {
  const message =
    error instanceof Error ? error.message : 'Unknown MongoDB error';
  return message
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, 'mongodb://[redacted]')
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, '[redacted]')
    .slice(0, 300);
}
