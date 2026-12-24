import {
  MongoOperationalDb,
  MongoVectorDb,
  PostgresOperationalDb,
  PostgresVectorDb,
} from './db/index.js';
import {
  BullMqPublisher,
  createBullMqRedisConnection,
  createBullMqWorker,
  runOutboxDispatchTick,
  runRetentionCleanup,
} from './jobs/index.js';
import { executeDocumentDeletionSaga, executeWorkspacePurgeSaga } from './lifecycle/service.js';
import { logJson } from './observability/logger.js';
import { loadRuntimeSettings } from './settings.js';
import { LocalDocumentStorage } from './storage/local-fs.js';

async function main(): Promise<void> {
  const settings = loadRuntimeSettings();
  const operationalDb =
    settings.operationalDbKind === 'postgres'
      ? new PostgresOperationalDb(settings.operationalDbUrl)
      : new MongoOperationalDb(settings.operationalDbUrl);
  const vectorDb =
    settings.vectorDbKind === 'postgres'
      ? new PostgresVectorDb(settings.vectorDbUrl)
      : new MongoVectorDb(settings.vectorDbUrl);
  const storage = new LocalDocumentStorage(settings.storageLocalDir);

  // Never configure ioredis keyPrefix on BullMQ connections!
  const redis = createBullMqRedisConnection({
    aiRedisUrl: settings.aiRedisUrl,
    bullmqPrefix: settings.bullmqPrefix,
  });
  const publisher = new BullMqPublisher(redis, settings.bullmqPrefix);

  const worker = createBullMqWorker({
    queueName: 'ai-jobs',
    connection: redis,
    prefix: settings.bullmqPrefix,
    concurrency: settings.workerConcurrency,
    handler: async (job) => {
      const claim = await operationalDb.claimJobForWorker(job.data.jobId);
      if (claim !== 'claimed') {
        logJson('info', 'ai_worker_skip_duplicate', { jobId: job.data.jobId, claim });
        return;
      }
      try {
        if (job.data.jobType === 'document.delete') {
          const rawDocId = job.data.payloadRef.documentId;
          const docId = typeof rawDocId === 'string' ? rawDocId : '';
          const result = await executeDocumentDeletionSaga({
            operationalDb,
            vectorDb,
            storage,
            workspaceId: job.data.workspaceId,
            documentId: docId,
          });
          await operationalDb.updateJobStatus({
            jobId: job.data.jobId,
            status: 'completed',
            progress: 100,
            resultRef: result,
          });
        } else if (job.data.jobType === 'workspace.purge') {
          const result = await executeWorkspacePurgeSaga({
            operationalDb,
            vectorDb,
            storage,
            workspaceId: job.data.workspaceId,
          });
          await operationalDb.updateJobStatus({
            jobId: job.data.jobId,
            status: 'completed',
            progress: 100,
            resultRef: result,
          });
        } else {
          await operationalDb.updateJobStatus({
            jobId: job.data.jobId,
            status: 'completed',
            progress: 100,
            resultRef: { jobType: job.data.jobType, note: 'foundation_handler_noop' },
          });
        }
      } catch (err) {
        await operationalDb.updateJobStatus({
          jobId: job.data.jobId,
          status: 'failed',
          lastErrorSanitized: err instanceof Error ? err.message : 'Job failed',
        });
        throw err;
      }
    },
  });

  const dispatchTimer = setInterval(() => {
    void runOutboxDispatchTick({
      operationalDb,
      publisher,
      batchSize: settings.outboxBatchSize,
      orphanReconcileGraceSeconds: settings.orphanReconcileGraceSeconds,
    }).catch((err) => {
      logJson('warn', 'outbox_tick_error', {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }, settings.outboxPollIntervalMs);

  const retentionTimer = setInterval(
    () => {
      void runRetentionCleanup(operationalDb).catch(() => {});
    },
    60 * 60 * 1000
  );

  const shutdown = async () => {
    logJson('info', 'ai_worker_shutting_down');
    clearInterval(dispatchTimer);
    clearInterval(retentionTimer);
    await worker.close();
    await publisher.close();
    await operationalDb.close();
    await vectorDb.close();
    await redis.quit();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  logJson('info', 'ai_worker_started', { prefix: settings.bullmqPrefix });
}

main().catch((err) => {
  logJson('error', 'ai_worker_startup_failed', {
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
