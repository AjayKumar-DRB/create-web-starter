import {
  KMSClient,
  DecapsulateCommand,
  DescribeKeyCommand,
  EncapsulateCommand,
} from '@aws-sdk/client-kms';
import { Redis } from 'ioredis';
import { AI_CONFIG } from './ai.config.js';
import { buildAiApp } from './app.js';
import {
  AwsKmsMlKemKeyProvider,
  ByokCredentialCache,
  LocalFileMlKemKeyProvider,
  type MlKemKeyProvider,
} from './crypto/index.js';
import { MongoOperationalDb, PostgresOperationalDb } from './db/index.js';
import { MongoVectorDb, PostgresVectorDb } from './db/index.js';
import { logJson } from './observability/logger.js';
import { S2sKeyRing } from './security/s2s-keyring.js';
import { type RuntimeSettings, loadRuntimeSettings } from './settings.js';
import { LocalDocumentStorage } from './storage/local-fs.js';

export function createKeyProvider(settings: RuntimeSettings): MlKemKeyProvider {
  if (settings.keyProviderKind === 'aws-kms') {
    const kms = new KMSClient({ region: settings.awsRegion });
    const legacy = JSON.parse(settings.awsKmsLegacyKeysJson) as Array<{
      keyArn: string;
      keyVersion: number;
    }>;
    return new AwsKmsMlKemKeyProvider({
      region: settings.awsRegion,
      activeKeyArn: settings.awsKmsActiveKeyArn,
      activeKeyVersion: settings.awsKmsActiveKeyVersion,
      legacyKeys: legacy,
      client: {
        describeKey: (input) => kms.send(new DescribeKeyCommand(input)),
        encapsulate: (input) => kms.send(new EncapsulateCommand(input)),
        decapsulate: (input) => kms.send(new DecapsulateCommand(input)),
      },
    });
  }
  return new LocalFileMlKemKeyProvider({
    keyFiles: settings.localKeyFiles,
    activeKeyId: settings.localActiveKeyId,
    activeKeyVersion: settings.localActiveKeyVersion,
    isProduction: settings.isProduction,
    allowLocalKeyfileInProd: settings.allowLocalKeyfileInProd,
  });
}

async function main(): Promise<void> {
  const settings = loadRuntimeSettings();
  const s2sKeyRing = new S2sKeyRing(settings.s2sKeysJson);
  const keyProvider = createKeyProvider(settings);
  const byokCache = new ByokCredentialCache({
    ttlSeconds: settings.byokCacheTtlSeconds,
    maxEntries: settings.byokCacheMaxEntries,
  });
  const operationalDb =
    settings.operationalDbKind === 'postgres'
      ? new PostgresOperationalDb(settings.operationalDbUrl)
      : new MongoOperationalDb(settings.operationalDbUrl);
  const vectorDb =
    settings.vectorDbKind === 'postgres'
      ? new PostgresVectorDb(settings.vectorDbUrl)
      : new MongoVectorDb(settings.vectorDbUrl);
  const storage = new LocalDocumentStorage(settings.storageLocalDir);
  const redis = new Redis(settings.aiRedisUrl, { enableReadyCheck: true });

  const app = await buildAiApp({
    installationId: settings.installationId,
    enabledProviders: AI_CONFIG.enabledProviders,
    defaultProvider: AI_CONFIG.defaultProvider,
    maxUploadBytes: AI_CONFIG.maxUploadBytes,
    allowAppKeyFallback: settings.allowAppKeyFallback,
    appProviderKeys: settings.appProviderKeys,
    requireHttps: settings.requireHttpsTransport,
    s2sKeyRing,
    s2sMaxSkewSeconds: settings.s2sMaxSkewSeconds,
    s2sReplayRetentionSeconds: settings.s2sReplayRetentionSeconds,
    operationalDb,
    vectorDb,
    storage,
    keyProvider,
    byokCache,
    modelCache: redis,
    checkRedisHealth: async () => {
      await redis.ping();
    },
    onCredentialChanged: async (evt) => {
      // Best-effort cross-replica eviction hint (NEVER authoritative — DB credential_version is!).
      try {
        await redis.publish('ai:cred:invalidated', JSON.stringify(evt));
      } catch {
        // Safe to ignore; replicas check DB credential_version on every provider call.
      }
    },
  });

  const shutdown = async () => {
    logJson('info', 'ai_service_shutting_down');
    byokCache.clear();
    s2sKeyRing.destroy();
    await app.close();
    await operationalDb.close();
    await vectorDb.close();
    await redis.quit();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  await app.listen({ host: settings.host, port: settings.port });
  logJson('info', 'ai_service_started', { host: settings.host, port: settings.port });
}

main().catch((err) => {
  logJson('error', 'ai_service_startup_failed', {
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
