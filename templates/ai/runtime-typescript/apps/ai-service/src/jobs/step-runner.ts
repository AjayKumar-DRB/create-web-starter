import type { OperationalDb } from '../db/ports.js';

export class AmbiguousStepOutcomeError extends Error {
  constructor(
    public readonly stepKey: string,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'AmbiguousStepOutcomeError';
  }
}

/**
 * Idempotent per-step checkpoint runner backed by ai_op.job_steps.
 * - Skips steps already marked 'succeeded'.
 * - Halts on 'failed_ambiguous' so uncertain external calls are reconciled before retrying.
 */
export async function runIdempotentStep<T extends Record<string, unknown>>(params: {
  operationalDb: OperationalDb;
  jobId: string;
  stepKey: string;
  externalIdempotencyKey?: string;
  isAmbiguousError?: (err: unknown) => boolean;
  execute: (externalIdempotencyKey: string) => Promise<T>;
}): Promise<{ skipped: boolean; output: Record<string, unknown> | null }> {
  const existing = await params.operationalDb.getJobStep(params.jobId, params.stepKey);
  if (existing?.status === 'succeeded') {
    return { skipped: true, output: existing.outputRef };
  }
  if (existing?.status === 'failed_ambiguous') {
    throw new AmbiguousStepOutcomeError(
      params.stepKey,
      `Step "${params.stepKey}" has an ambiguous prior outcome and requires reconciliation before retrying.`
    );
  }

  const idemKey =
    existing?.externalIdempotencyKey ??
    params.externalIdempotencyKey ??
    `${params.jobId}:${params.stepKey}`;
  const attemptCount = (existing?.attemptCount ?? 0) + 1;

  await params.operationalDb.upsertJobStep({
    jobId: params.jobId,
    stepKey: params.stepKey,
    status: 'in_flight',
    externalIdempotencyKey: idemKey,
    attemptCount,
    outputRef: null,
    lastErrorSanitized: null,
  });

  try {
    const output = await params.execute(idemKey);
    await params.operationalDb.upsertJobStep({
      jobId: params.jobId,
      stepKey: params.stepKey,
      status: 'succeeded',
      externalIdempotencyKey: idemKey,
      attemptCount,
      outputRef: output,
      lastErrorSanitized: null,
    });
    return { skipped: false, output };
  } catch (err) {
    const ambiguous = params.isAmbiguousError ? params.isAmbiguousError(err) : false;
    await params.operationalDb.upsertJobStep({
      jobId: params.jobId,
      stepKey: params.stepKey,
      status: ambiguous ? 'failed_ambiguous' : 'pending',
      externalIdempotencyKey: idemKey,
      attemptCount,
      outputRef: null,
      lastErrorSanitized: ambiguous
        ? 'Uncertain external API outcome; reconciliation required.'
        : 'Step execution failed; eligible for retry.',
    });
    if (ambiguous) {
      throw new AmbiguousStepOutcomeError(
        params.stepKey,
        `Step "${params.stepKey}" encountered an ambiguous external outcome.`,
        { cause: err }
      );
    }
    throw err;
  }
}
