"""Idempotent per-step checkpoint runner backed by ai_op.job_steps."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from ..db.ports import JobStepRecord, OperationalDb


class AmbiguousStepOutcomeError(Exception):
    def __init__(self, step_key: str, message: str) -> None:
        super().__init__(message)
        self.step_key = step_key


def run_idempotent_step(
    *,
    operational_db: OperationalDb,
    job_id: str,
    step_key: str,
    execute: Callable[[str], dict[str, Any]],
    external_idempotency_key: str | None = None,
    is_ambiguous_error: Callable[[Exception], bool] | None = None,
) -> tuple[bool, dict[str, Any] | None]:
    """Returns (skipped, output_ref). Halts on failed_ambiguous."""
    existing = operational_db.get_job_step(job_id, step_key)
    if existing and existing.status == "succeeded":
        return (True, existing.output_ref)
    if existing and existing.status == "failed_ambiguous":
        raise AmbiguousStepOutcomeError(
            step_key,
            f'Step "{step_key}" has an ambiguous prior outcome and requires reconciliation before retrying.',
        )

    idem_key = (
        (existing.external_idempotency_key if existing else None)
        or external_idempotency_key
        or f"{job_id}:{step_key}"
    )
    attempt_count = (existing.attempt_count if existing else 0) + 1

    operational_db.upsert_job_step(
        JobStepRecord(
            job_id=job_id,
            step_key=step_key,
            status="in_flight",
            external_idempotency_key=idem_key,
            attempt_count=attempt_count,
            output_ref=None,
            last_error_sanitized=None,
        )
    )

    try:
        output = execute(idem_key)
        operational_db.upsert_job_step(
            JobStepRecord(
                job_id=job_id,
                step_key=step_key,
                status="succeeded",
                external_idempotency_key=idem_key,
                attempt_count=attempt_count,
                output_ref=output,
                last_error_sanitized=None,
            )
        )
        return (False, output)
    except Exception as err:
        ambiguous = bool(is_ambiguous_error(err)) if is_ambiguous_error else False
        operational_db.upsert_job_step(
            JobStepRecord(
                job_id=job_id,
                step_key=step_key,
                status="failed_ambiguous" if ambiguous else "pending",
                external_idempotency_key=idem_key,
                attempt_count=attempt_count,
                output_ref=None,
                last_error_sanitized=(
                    "Uncertain external API outcome; reconciliation required."
                    if ambiguous
                    else "Step execution failed; eligible for retry."
                ),
            )
        )
        if ambiguous:
            raise AmbiguousStepOutcomeError(
                step_key, f'Step "{step_key}" encountered an ambiguous external outcome.'
            ) from err
        raise
