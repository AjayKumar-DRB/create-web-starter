"""Authoritative transactional outbox dispatcher matching TS jobs/dispatcher.ts."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta

from ..db.ports import OperationalDb
from ..observability import log_json
from .types import JobQueuePublisher, assert_no_secrets_in_job_payload

_OOM_RE = re.compile(r"OOM", re.IGNORECASE)


def compute_backoff_ms(attempts: int, base_ms: int = 1000, max_ms: int = 60_000) -> int:
    return int(min(max_ms, base_ms * (2 ** max(0, attempts - 1))))


def run_outbox_dispatch_tick(
    *,
    operational_db: OperationalDb,
    publisher: JobQueuePublisher,
    batch_size: int = 25,
    lease_ms: int = 30_000,
    orphan_reconcile_grace_seconds: int = 10,
    base_backoff_ms: int = 1000,
    max_backoff_ms: int = 60_000,
) -> dict[str, int]:
    reconciled = operational_db.reconcile_orphan_jobs(orphan_reconcile_grace_seconds)
    lease_token = str(uuid.uuid4())
    batch = operational_db.claim_pending_outbox_batch(batch_size, lease_token, lease_ms)

    dispatched = 0
    failed = 0

    for row in batch:
        try:
            assert_no_secrets_in_job_payload(row.payload_json)
            publisher.publish(
                job_id=row.job_id,
                queue_name=row.queue_name,
                job_type=row.job_type,
                workspace_id=row.workspace_id,
                payload_ref=row.payload_json,
            )
            operational_db.mark_outbox_dispatched(row.id, lease_token)
            dispatched += 1
        except Exception as err:
            failed += 1
            next_attempts = row.attempts + 1
            terminal = next_attempts >= row.max_attempts
            backoff_ms = compute_backoff_ms(next_attempts, base_backoff_ms, max_backoff_ms)
            is_oom = bool(_OOM_RE.search(str(err)))
            operational_db.mark_outbox_failed(
                outbox_id=row.id,
                lease_token=lease_token,
                attempts=next_attempts,
                terminal=terminal,
                next_attempt_at=datetime.now(UTC) + timedelta(milliseconds=backoff_ms),
                error_code="REDIS_OOM" if is_oom else "DISPATCH_ERROR",
                error_sanitized=(
                    "AI Redis memory limit reached (noeviction)"
                    if is_oom
                    else "Queue publish failed"
                ),
            )
            log_json(
                "error" if terminal else "warn",
                "outbox_dispatch_failed",
                outboxId=row.id,
                jobId=row.job_id,
                attempts=next_attempts,
                terminal=terminal,
                isOom=is_oom,
            )

    return {
        "reconciled": reconciled,
        "claimed": len(batch),
        "dispatched": dispatched,
        "failed": failed,
    }
