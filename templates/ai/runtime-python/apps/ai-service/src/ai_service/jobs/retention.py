"""Periodic retention cleanup for expired nonces, outbox rows, and completed jobs."""

from __future__ import annotations

from datetime import UTC, datetime

from ..db.ports import OperationalDb


def run_retention_cleanup(
    operational_db: OperationalDb, now: datetime | None = None
) -> dict[str, int]:
    return operational_db.cleanup_expired_records(now or datetime.now(UTC))
