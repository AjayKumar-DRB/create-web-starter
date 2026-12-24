"""Celery worker + authoritative outbox dispatcher loop for Python AI service."""

from __future__ import annotations

import threading
import time
from typing import Any

from .db import (
    MongoOperationalDb,
    MongoVectorDb,
    OperationalDb,
    PostgresOperationalDb,
    PostgresVectorDb,
    VectorDb,
)
from .jobs import (
    CeleryPublisher,
    create_celery_app,
    run_outbox_dispatch_tick,
    run_retention_cleanup,
)
from .lifecycle import execute_document_deletion_saga, execute_workspace_purge_saga
from .observability import log_json
from .settings import load_runtime_settings
from .storage import DocumentStoragePort, LocalDocumentStorage


def execute_claimed_job(
    *,
    operational_db: OperationalDb,
    vector_db: VectorDb,
    storage: DocumentStoragePort,
    job_id: str,
    job_type: str,
    workspace_id: str,
    payload_ref: dict[str, Any],
) -> str:
    claim = operational_db.claim_job_for_worker(job_id)
    if claim != "claimed":
        log_json("info", "ai_worker_skip_duplicate", jobId=job_id, claim=claim)
        return claim
    try:
        if job_type == "document.delete":
            result = execute_document_deletion_saga(
                operational_db=operational_db,
                vector_db=vector_db,
                storage=storage,
                workspace_id=workspace_id,
                document_id=str(payload_ref.get("documentId", "")),
            )
            operational_db.update_job_status(
                job_id=job_id, status="completed", progress=100.0, result_ref=result
            )
        elif job_type == "workspace.purge":
            result_p = execute_workspace_purge_saga(
                operational_db=operational_db,
                vector_db=vector_db,
                storage=storage,
                workspace_id=workspace_id,
            )
            operational_db.update_job_status(
                job_id=job_id, status="completed", progress=100.0, result_ref=result_p
            )
        else:
            operational_db.update_job_status(
                job_id=job_id,
                status="completed",
                progress=100.0,
                result_ref={"jobType": job_type, "note": "foundation_handler_noop"},
            )
        return "completed"
    except Exception as err:
        operational_db.update_job_status(
            job_id=job_id,
            status="failed",
            last_error_sanitized=str(err) or "Job failed",
        )
        raise


def build_worker_runtime() -> tuple[Any, threading.Event]:
    settings = load_runtime_settings()
    op_db: OperationalDb = (
        PostgresOperationalDb(settings.operational_db_url)
        if settings.operational_db_kind == "postgres"
        else MongoOperationalDb(settings.operational_db_url)
    )
    vec_db: VectorDb = (
        PostgresVectorDb(settings.vector_db_url)
        if settings.vector_db_kind == "postgres"
        else MongoVectorDb(settings.vector_db_url)
    )
    storage = LocalDocumentStorage(settings.storage_local_dir)
    celery_app = create_celery_app(
        ai_redis_url=settings.ai_redis_url, key_prefix=settings.celery_key_prefix
    )
    publisher = CeleryPublisher(celery_app)

    @celery_app.task(name="ai_service.execute_job")  # type: ignore[untyped-decorator]
    def _execute_job_task(
        job_id: str,
        job_type: str,
        workspace_id: str,
        payload_ref: dict[str, Any],
    ) -> str:
        return execute_claimed_job(
            operational_db=op_db,
            vector_db=vec_db,
            storage=storage,
            job_id=job_id,
            job_type=job_type,
            workspace_id=workspace_id,
            payload_ref=payload_ref,
        )

    stop_event = threading.Event()

    def _dispatcher_loop() -> None:
        last_retention = 0.0
        while not stop_event.is_set():
            try:
                run_outbox_dispatch_tick(
                    operational_db=op_db,
                    publisher=publisher,
                    batch_size=settings.outbox_batch_size,
                    orphan_reconcile_grace_seconds=settings.orphan_reconcile_grace_seconds,
                )
            except Exception as err:
                log_json("warn", "outbox_tick_error", message=str(err))
            now = time.monotonic()
            if now - last_retention >= 3600.0:
                last_retention = now
                try:
                    run_retention_cleanup(op_db)
                except Exception as err:
                    log_json("warn", "retention_cleanup_error", message=str(err))
            stop_event.wait(settings.outbox_poll_interval_ms / 1000.0)

    thread = threading.Thread(target=_dispatcher_loop, daemon=True)
    thread.start()
    log_json("info", "ai_worker_started", prefix=settings.celery_key_prefix)
    return celery_app, stop_event


if __name__ == "__main__":
    app, _stop = build_worker_runtime()
    app.worker_main(["worker", "--loglevel=info"])
