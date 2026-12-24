import fs from 'node:fs';
import { z } from 'zod';

const DbKindSchema = z.enum(['postgres', 'mongodb']);
const NodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');

function parsePositiveInt(val: string | undefined, fallback: number, name: string): number {
  if (val === undefined || val.trim() === '') return fallback;
  if (!/^\d+$/.test(val.trim())) {
    throw new Error(`${name} must be a positive integer`);
  }
  const num = Number.parseInt(val.trim(), 10);
  if (num < 1) throw new Error(`${name} must be >= 1`);
  return num;
}

function parseNonNegativeInt(val: string | undefined, fallback: number, name: string): number {
  if (val === undefined || val.trim() === '') return fallback;
  if (!/^\d+$/.test(val.trim())) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return Number.parseInt(val.trim(), 10);
}

function parseBool(val: string | undefined, fallback = false): boolean {
  if (val === undefined || val.trim() === '') return fallback;
  const lower = val.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  throw new Error(`Invalid boolean environment value: "${val}"`);
}

function assertNotMigrationEnvLeaked(env: NodeJS.ProcessEnv): void {
  const leaked: string[] = [];
  if (env.AI_OPERATIONAL_MIGRATION_URL?.trim()) leaked.push('AI_OPERATIONAL_MIGRATION_URL');
  if (env.AI_VECTOR_MIGRATION_URL?.trim()) leaked.push('AI_VECTOR_MIGRATION_URL');
  if (leaked.length > 0 && env.NODE_ENV === 'production') {
    throw new Error(
      `Migration-only credentials (${leaked.join(', ')}) must never be injected into runtime AI API or worker processes.`
    );
  }
}

export interface RuntimeSettings {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  host: string;
  port: number;
  installationId: string;
  operationalDbKind: 'postgres' | 'mongodb';
  operationalDbUrl: string;
  vectorDbKind: 'postgres' | 'mongodb';
  vectorDbUrl: string;
  aiRedisUrl: string;
  bullmqPrefix: string;
  s2sKeysJson: string;
  s2sMaxSkewSeconds: number;
  s2sReplayRetentionSeconds: number;
  requireHttpsTransport: boolean;
  byokCacheTtlSeconds: number;
  byokCacheMaxEntries: number;
  allowLocalKeyfileInProd: boolean;
  keyProviderKind: 'aws-kms' | 'local-file';
  localKeyFiles: string[];
  localActiveKeyId: string;
  localActiveKeyVersion: number;
  awsRegion: string;
  awsKmsActiveKeyArn: string;
  awsKmsActiveKeyVersion: number;
  awsKmsLegacyKeysJson: string;
  storageLocalDir: string;
  appProviderKeys: {
    openai?: string;
    anthropic?: string;
    'google-gemini'?: string;
  };
  allowAppKeyFallback: boolean;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
  outboxMaxAttempts: number;
  orphanReconcileGraceSeconds: number;
  workerConcurrency: number;
}

export interface MigrationSettings {
  operationalDbKind: 'postgres' | 'mongodb';
  operationalMigrationUrl: string;
  vectorDbKind: 'postgres' | 'mongodb';
  vectorMigrationUrl: string;
}

function loadS2sKeysSource(env: NodeJS.ProcessEnv): string {
  const inline = env.AI_S2S_KEYS_JSON?.trim();
  const filePath = env.AI_S2S_KEYS_FILE?.trim();
  if (inline && filePath) {
    throw new Error('Configure either AI_S2S_KEYS_JSON or AI_S2S_KEYS_FILE, not both.');
  }
  if (filePath) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`AI_S2S_KEYS_FILE not found: ${filePath}`);
    }
    return fs.readFileSync(filePath, 'utf8');
  }
  if (inline) return inline;
  throw new Error('AI_S2S_KEYS_JSON or AI_S2S_KEYS_FILE is required for cws-s2s-v1 verification.');
}

/**
 * Loads runtime settings strictly for AI API and worker processes.
 * Never reads or requires owner migration URLs.
 */
export function loadRuntimeSettings(env: NodeJS.ProcessEnv = process.env): RuntimeSettings {
  assertNotMigrationEnvLeaked(env);
  const nodeEnv = NodeEnvSchema.parse(env.NODE_ENV);
  const isProduction = nodeEnv === 'production';

  const operationalDbUrl = env.AI_OPERATIONAL_DATABASE_URL?.trim();
  if (!operationalDbUrl) {
    throw new Error('AI_OPERATIONAL_DATABASE_URL is required for runtime AI processes.');
  }
  const vectorDbUrl = env.AI_VECTOR_DATABASE_URL?.trim();
  if (!vectorDbUrl) {
    throw new Error('AI_VECTOR_DATABASE_URL is required for runtime AI processes.');
  }
  const aiRedisUrl = env.AI_REDIS_URL?.trim();
  if (!aiRedisUrl) {
    throw new Error('AI_REDIS_URL is required (dedicated ai-redis instance).');
  }

  const installationId = env.AI_INSTALLATION_ID?.trim() || '';
  if (!installationId) {
    throw new Error('AI_INSTALLATION_ID is required for immutable BYOK AAD binding.');
  }

  const operationalDbKind = DbKindSchema.parse(env.AI_OPERATIONAL_DB_KIND ?? 'postgres');
  const vectorDbKind = DbKindSchema.parse(env.AI_VECTOR_DB_KIND ?? operationalDbKind);

  const keyProviderKind =
    env.AI_KEY_PROVIDER === 'aws-kms' || env.AI_KEY_PROVIDER === 'local-file'
      ? env.AI_KEY_PROVIDER
      : isProduction
        ? 'aws-kms'
        : 'local-file';

  const s2sMaxSkewSeconds = parsePositiveInt(
    env.AI_S2S_MAX_SKEW_SECONDS,
    60,
    'AI_S2S_MAX_SKEW_SECONDS'
  );
  const s2sReplayRetentionSeconds = parsePositiveInt(
    env.AI_S2S_REPLAY_RETENTION_SECONDS,
    240,
    'AI_S2S_REPLAY_RETENTION_SECONDS'
  );
  const minRetention = 2 * s2sMaxSkewSeconds + 120;
  if (s2sReplayRetentionSeconds < minRetention) {
    throw new Error(
      `AI_S2S_REPLAY_RETENTION_SECONDS (${s2sReplayRetentionSeconds}) must be >= ${minRetention} (2 * skew + 120s safety margin).`
    );
  }

  return {
    nodeEnv,
    isProduction,
    host: env.AI_HOST?.trim() || '0.0.0.0',
    port: parsePositiveInt(env.AI_PORT, 8000, 'AI_PORT'),
    installationId,
    operationalDbKind,
    operationalDbUrl,
    vectorDbKind,
    vectorDbUrl,
    aiRedisUrl,
    bullmqPrefix: env.AI_BULLMQ_PREFIX?.trim() || 'cws-ai-bull',
    s2sKeysJson: loadS2sKeysSource(env),
    s2sMaxSkewSeconds,
    s2sReplayRetentionSeconds,
    requireHttpsTransport: parseBool(env.AI_REQUIRE_HTTPS, isProduction),
    byokCacheTtlSeconds: parseNonNegativeInt(
      env.AI_BYOK_CACHE_TTL_SECONDS,
      60,
      'AI_BYOK_CACHE_TTL_SECONDS'
    ),
    byokCacheMaxEntries: parseNonNegativeInt(
      env.AI_BYOK_CACHE_MAX_ENTRIES,
      500,
      'AI_BYOK_CACHE_MAX_ENTRIES'
    ),
    allowLocalKeyfileInProd: parseBool(env.AI_ALLOW_LOCAL_KEYFILE_IN_PROD, false),
    keyProviderKind,
    localKeyFiles: (env.AI_LOCAL_KEY_FILES ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    localActiveKeyId: env.AI_LOCAL_ACTIVE_KEY_ID?.trim() || '',
    localActiveKeyVersion: parsePositiveInt(
      env.AI_LOCAL_ACTIVE_KEY_VERSION,
      1,
      'AI_LOCAL_ACTIVE_KEY_VERSION'
    ),
    awsRegion: env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim() || '',
    awsKmsActiveKeyArn: env.AI_AWS_KMS_ACTIVE_KEY_ARN?.trim() || '',
    awsKmsActiveKeyVersion: parsePositiveInt(
      env.AI_AWS_KMS_ACTIVE_KEY_VERSION,
      1,
      'AI_AWS_KMS_ACTIVE_KEY_VERSION'
    ),
    awsKmsLegacyKeysJson: env.AI_AWS_KMS_LEGACY_KEYS_JSON?.trim() || '[]',
    storageLocalDir: env.AI_STORAGE_LOCAL_DIR?.trim() || './data/uploads',
    appProviderKeys: {
      openai: env.OPENAI_API_KEY?.trim() || undefined,
      anthropic: env.ANTHROPIC_API_KEY?.trim() || undefined,
      'google-gemini': env.GEMINI_API_KEY?.trim() || undefined,
    },
    allowAppKeyFallback: parseBool(env.AI_ALLOW_APP_KEY_FALLBACK, true),
    outboxPollIntervalMs: parsePositiveInt(
      env.AI_OUTBOX_POLL_INTERVAL_MS,
      1000,
      'AI_OUTBOX_POLL_INTERVAL_MS'
    ),
    outboxBatchSize: parsePositiveInt(env.AI_OUTBOX_BATCH_SIZE, 25, 'AI_OUTBOX_BATCH_SIZE'),
    outboxMaxAttempts: parsePositiveInt(env.AI_OUTBOX_MAX_ATTEMPTS, 10, 'AI_OUTBOX_MAX_ATTEMPTS'),
    orphanReconcileGraceSeconds: parsePositiveInt(
      env.AI_ORPHAN_RECONCILE_GRACE_SECONDS,
      10,
      'AI_ORPHAN_RECONCILE_GRACE_SECONDS'
    ),
    workerConcurrency: parsePositiveInt(env.AI_WORKER_CONCURRENCY, 4, 'AI_WORKER_CONCURRENCY'),
  };
}

/**
 * Loads migration-only owner credentials. Fails clearly when missing.
 * Must be invoked only by the explicit one-shot migration CLI (`src/migrate.ts`).
 */
export function loadMigrationSettings(env: NodeJS.ProcessEnv = process.env): MigrationSettings {
  const operationalMigrationUrl = env.AI_OPERATIONAL_MIGRATION_URL?.trim();
  if (!operationalMigrationUrl) {
    throw new Error(
      'AI_OPERATIONAL_MIGRATION_URL is required to run AI operational database migrations.'
    );
  }
  const vectorMigrationUrl = env.AI_VECTOR_MIGRATION_URL?.trim();
  if (!vectorMigrationUrl) {
    throw new Error('AI_VECTOR_MIGRATION_URL is required to run AI vector database migrations.');
  }
  const operationalDbKind = DbKindSchema.parse(env.AI_OPERATIONAL_DB_KIND ?? 'postgres');
  const vectorDbKind = DbKindSchema.parse(env.AI_VECTOR_DB_KIND ?? operationalDbKind);
  return {
    operationalDbKind,
    operationalMigrationUrl,
    vectorDbKind,
    vectorMigrationUrl,
  };
}
