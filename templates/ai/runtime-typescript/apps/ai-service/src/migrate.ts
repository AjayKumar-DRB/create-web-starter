import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { MongoClient } from 'mongodb';
import { Pool } from 'pg';
import { logJson } from './observability/logger.js';
import { loadMigrationSettings } from './settings.js';

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

async function migratePostgresOperational(migrationUrl: string): Promise<void> {
  const pool = new Pool({ connectionString: migrationUrl, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(73421901)');
    const sqlPath = path.resolve(import.meta.dirname, 'migrations/operational-pg.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    const checksum = sha256Hex(sql);
    await client.query(sql);
    await client.query(
      `INSERT INTO ai_op.__ai_op_migrations (version, checksum)
       VALUES ('0001_initial_ai_op', $1)
       ON CONFLICT (version) DO NOTHING`,
      [checksum]
    );
    // Run LangGraph PostgresSaver DDL strictly under the migration owner role inside schema 'ai_op'.
    // PostgresSaver@1.1.4 unconditionally runs `CREATE SCHEMA IF NOT EXISTS "ai_op"`, which fails
    // with 42501 for least-privilege schema-owner migrators lacking DB-level CREATE privilege.
    const schemaExistsRes = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'ai_op') AS exists`
    );
    const aiOpExists = Boolean(schemaExistsRes.rows[0]?.exists);
    const setupPool = new Proxy(pool, {
      get(target, prop, receiver) {
        if (prop === 'connect' && aiOpExists) {
          return async () => {
            const inner = await target.connect();
            return new Proxy(inner, {
              get(cTarget, cProp, cReceiver) {
                if (cProp === 'query') {
                  return (...args: unknown[]) => {
                    const first = args[0];
                    if (
                      typeof first === 'string' &&
                      first.trim().toUpperCase() === 'CREATE SCHEMA IF NOT EXISTS "AI_OP"'
                    ) {
                      return Promise.resolve({
                        command: 'CREATE',
                        rowCount: 0,
                        oid: 0,
                        rows: [],
                        fields: [],
                      });
                    }
                    const origQuery: unknown = Reflect.get(cTarget, cProp, cReceiver);
                    if (typeof origQuery !== 'function') {
                      return origQuery;
                    }
                    return Reflect.apply(origQuery, cTarget, args);
                  };
                }
                const val: unknown = Reflect.get(cTarget, cProp, cReceiver);
                return typeof val === 'function' ? val.bind(cTarget) : val;
              },
            });
          };
        }
        const val: unknown = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    const checkpointer = new PostgresSaver(setupPool, undefined, { schema: 'ai_op' });
    await checkpointer.setup();
    logJson('info', 'ai_op_postgres_migrated', { version: '0001_initial_ai_op' });
  } finally {
    await client.query('SELECT pg_advisory_unlock(73421901)').catch(() => {});
    client.release();
    await pool.end();
  }
}

async function migratePostgresVector(migrationUrl: string): Promise<void> {
  const pool = new Pool({ connectionString: migrationUrl, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(73421902)');
    const sqlPath = path.resolve(import.meta.dirname, 'migrations/vector-pg.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    const checksum = sha256Hex(sql);
    await client.query(sql);
    await client.query(
      `INSERT INTO ai_vec.__ai_vec_migrations (version, checksum)
       VALUES ('0001_initial_ai_vec', $1)
       ON CONFLICT (version) DO NOTHING`,
      [checksum]
    );
    logJson('info', 'ai_vec_postgres_migrated', { version: '0001_initial_ai_vec' });
  } finally {
    await client.query('SELECT pg_advisory_unlock(73421902)').catch(() => {});
    client.release();
    await pool.end();
  }
}

async function migrateMongoOperational(migrationUrl: string): Promise<void> {
  const client = new MongoClient(migrationUrl);
  try {
    await client.connect();
    const db = client.db();
    await db
      .collection('provider_credentials')
      .createIndex({ workspaceId: 1, provider: 1 }, { unique: true });
    await db
      .collection('s2s_replay_nonces')
      .createIndex({ keyId: 1, keyVersion: 1, nonce: 1 }, { unique: true });
    await db
      .collection('s2s_replay_nonces')
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await db
      .collection('jobs')
      .createIndex({ workspaceId: 1, idempotencyKey: 1 }, { unique: true });
    await db.collection('jobs').createIndex({ status: 1, outboxConfirmed: 1, createdAt: 1 });
    await db.collection('job_outbox').createIndex({ jobId: 1 }, { unique: true });
    await db.collection('job_outbox').createIndex({ status: 1, nextAttemptAt: 1 });
    await db.collection('job_steps').createIndex({ jobId: 1, stepKey: 1 }, { unique: true });
    await db
      .collection('documents')
      .createIndex({ workspaceId: 1, contentHash: 1 }, { unique: true });
    await db
      .collection('document_chunks')
      .createIndex({ workspaceId: 1, documentId: 1, chunkIndex: 1 }, { unique: true });
    await db.collection('conversations').createIndex({ workspaceId: 1, userId: 1, updatedAt: -1 });
    await db
      .collection('messages')
      .createIndex({ workspaceId: 1, conversationId: 1, createdAt: 1 });
    await db.collection('usage_events').createIndex({ workspaceId: 1, createdAt: -1 });
    await db
      .collection('ai_op_migrations')
      .updateOne(
        { _id: '0001_initial_ai_op' as never },
        { $setOnInsert: { version: '0001_initial_ai_op', appliedAt: new Date() } },
        { upsert: true }
      );
    logJson('info', 'ai_op_mongodb_migrated', { version: '0001_initial_ai_op' });
  } finally {
    await client.close();
  }
}

async function migrateMongoVector(migrationUrl: string): Promise<void> {
  const client = new MongoClient(migrationUrl);
  try {
    await client.connect();
    const db = client.db();
    await db.collection('vector_indexes').createIndex({ indexVersion: -1 });
    await db
      .collection('ai_vec_migrations')
      .updateOne(
        { _id: '0001_initial_ai_vec' as never },
        { $setOnInsert: { version: '0001_initial_ai_vec', appliedAt: new Date() } },
        { upsert: true }
      );
    logJson('info', 'ai_vec_mongodb_migrated', { version: '0001_initial_ai_vec' });
  } finally {
    await client.close();
  }
}

export async function runAllMigrations(): Promise<void> {
  const settings = loadMigrationSettings();
  if (settings.operationalDbKind === 'postgres') {
    await migratePostgresOperational(settings.operationalMigrationUrl);
  } else {
    await migrateMongoOperational(settings.operationalMigrationUrl);
  }
  if (settings.vectorDbKind === 'postgres') {
    await migratePostgresVector(settings.vectorMigrationUrl);
  } else {
    await migrateMongoVector(settings.vectorMigrationUrl);
  }
}

const isDirectExec = process.argv[1] && process.argv[1].endsWith('migrate.js');
if (isDirectExec) {
  runAllMigrations().catch((err) => {
    logJson('error', 'ai_migration_failed', {
      message: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
