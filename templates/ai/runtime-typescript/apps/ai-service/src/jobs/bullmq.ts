import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import {
  assertNoSecretsInJobPayload,
  type JobQueuePublisher,
  type QueueJobMessage,
} from './types.js';

export interface BullMqConnectionConfig {
  aiRedisUrl: string;
  bullmqPrefix: string;
  keyPrefix?: string; // Explicitly rejected if supplied!
}

/**
 * Creates a dedicated ioredis client safe for BullMQ.
 * Strictly forbids ioredis `keyPrefix` because BullMQ requires its own native `prefix` option.
 */
export function createBullMqRedisConnection(config: BullMqConnectionConfig): Redis {
  if (config.keyPrefix) {
    throw new Error(
      'ioredis keyPrefix is incompatible with BullMQ. Use BullMQ native `prefix` option instead.'
    );
  }
  const parsed = new URL(config.aiRedisUrl);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(`Unsupported AI_REDIS_URL protocol: ${parsed.protocol}`);
  }
  return new Redis(config.aiRedisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy(times: number) {
      return Math.min(times * 250, 5000);
    },
  });
}

export class BullMqPublisher implements JobQueuePublisher {
  private readonly queues = new Map<string, Queue<QueueJobMessage>>();

  constructor(
    private readonly connection: Redis,
    private readonly prefix: string
  ) {}

  private getQueue(queueName: string): Queue<QueueJobMessage> {
    const existing = this.queues.get(queueName);
    if (existing) return existing;
    const q = new Queue<QueueJobMessage>(queueName, {
      connection: this.connection,
      prefix: this.prefix,
      defaultJobOptions: {
        removeOnComplete: { count: 1000, age: 86_400 },
        removeOnFail: { count: 5000, age: 7 * 86_400 },
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    });
    this.queues.set(queueName, q);
    return q;
  }

  async publish(input: {
    jobId: string;
    queueName: string;
    jobType: string;
    workspaceId: string;
    payloadRef: Record<string, unknown>;
  }): Promise<void> {
    assertNoSecretsInJobPayload(input.payloadRef);
    const queue = this.getQueue(input.queueName);
    // Stable jobId makes BullMQ deduplicate pending/active dispatches cleanly.
    await queue.add(
      input.jobType,
      {
        jobId: input.jobId,
        jobType: input.jobType,
        workspaceId: input.workspaceId,
        payloadRef: input.payloadRef,
      },
      { jobId: input.jobId }
    );
  }

  async close(): Promise<void> {
    for (const q of this.queues.values()) {
      await q.close();
    }
    this.queues.clear();
  }
}

export function createBullMqWorker(params: {
  queueName: string;
  connection: Redis;
  prefix: string;
  concurrency: number;
  handler: (job: Job<QueueJobMessage>) => Promise<void>;
}): Worker<QueueJobMessage> {
  return new Worker<QueueJobMessage>(params.queueName, params.handler, {
    connection: params.connection,
    prefix: params.prefix,
    concurrency: params.concurrency,
  });
}
