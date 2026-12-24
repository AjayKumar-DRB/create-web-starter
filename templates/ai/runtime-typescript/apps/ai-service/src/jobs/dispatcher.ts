import crypto from 'node:crypto';
import type { OperationalDb } from '../db/ports.js';
import { logJson } from '../observability/logger.js';
import { assertNoSecretsInJobPayload, type JobQueuePublisher } from './types.js';

export interface OutboxDispatcherOptions {
  operationalDb: OperationalDb;
  publisher: JobQueuePublisher;
  batchSize?: number;
  leaseMs?: number;
  orphanReconcileGraceSeconds?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export function computeBackoffMs(attempts: number, baseMs = 1000, maxMs = 60_000): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempts - 1));
  return exp;
}

/**
 * Polls authoritative ai_op.job_outbox rows and publishes them to BullMQ with stable jobId.
 * Also runs idempotent orphan reconciliation for standalone MongoDB deployments.
 */
export async function runOutboxDispatchTick(
  opts: OutboxDispatcherOptions
): Promise<{ reconciled: number; claimed: number; dispatched: number; failed: number }> {
  const reconciled = await opts.operationalDb.reconcileOrphanJobs(
    opts.orphanReconcileGraceSeconds ?? 10
  );
  const leaseToken = crypto.randomUUID();
  const batch = await opts.operationalDb.claimPendingOutboxBatch(
    opts.batchSize ?? 25,
    leaseToken,
    opts.leaseMs ?? 30_000
  );

  let dispatched = 0;
  let failed = 0;

  for (const row of batch) {
    try {
      assertNoSecretsInJobPayload(row.payloadJson);
      await opts.publisher.publish({
        jobId: row.jobId,
        queueName: row.queueName,
        jobType: row.jobType,
        workspaceId: row.workspaceId,
        payloadRef: row.payloadJson,
      });
      await opts.operationalDb.markOutboxDispatched(row.id, leaseToken);
      dispatched += 1;
    } catch (err) {
      failed += 1;
      const nextAttempts = row.attempts + 1;
      const terminal = nextAttempts >= row.maxAttempts;
      const backoffMs = computeBackoffMs(
        nextAttempts,
        opts.baseBackoffMs ?? 1000,
        opts.maxBackoffMs ?? 60_000
      );
      const errMsg = err instanceof Error ? err.message : String(err);
      const isOom = /OOM/i.test(errMsg);
      await opts.operationalDb.markOutboxFailed({
        outboxId: row.id,
        leaseToken,
        attempts: nextAttempts,
        terminal,
        nextAttemptAt: new Date(Date.now() + backoffMs),
        errorCode: isOom ? 'REDIS_OOM' : 'DISPATCH_ERROR',
        errorSanitized: isOom
          ? 'AI Redis memory limit reached (noeviction)'
          : 'Queue publish failed',
      });
      logJson(terminal ? 'error' : 'warn', 'outbox_dispatch_failed', {
        outboxId: row.id,
        jobId: row.jobId,
        attempts: nextAttempts,
        terminal,
        isOom,
      });
    }
  }

  return { reconciled, claimed: batch.length, dispatched, failed };
}
