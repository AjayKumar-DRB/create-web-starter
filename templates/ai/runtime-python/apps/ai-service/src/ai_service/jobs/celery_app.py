"""Celery configuration on dedicated ai-redis with global_keyprefix on broker & backend."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

from celery import Celery

from .types import assert_no_secrets_in_job_payload


def create_celery_app(*, ai_redis_url: str, key_prefix: str = "cws-ai-celery:") -> Celery:
    parsed = urlparse(ai_redis_url)
    if parsed.scheme not in ("redis", "rediss"):
        raise ValueError(f"Unsupported AI_REDIS_URL protocol: {parsed.scheme}")
    if not key_prefix or not key_prefix.endswith(":"):
        normalized_prefix = f"{key_prefix}:" if key_prefix else "cws-ai-celery:"
    else:
        normalized_prefix = key_prefix

    app = Celery("cws_ai_service", broker=ai_redis_url, backend=ai_redis_url)
    # Apply global_keyprefix explicitly to BOTH broker and result backend transports.
    app.conf.update(
        broker_transport_options={"global_keyprefix": normalized_prefix},
        result_backend_transport_options={"global_keyprefix": normalized_prefix},
        task_serializer="json",
        result_serializer="json",
        accept_content=["json"],
        task_acks_late=True,
        worker_prefetch_multiplier=1,
        task_reject_on_worker_lost=True,
        result_expires=86_400,
    )
    return app


class CeleryPublisher:
    """Publishes outbox rows to Celery with stable task_id=job_id (at-least-once)."""

    def __init__(self, celery_app: Celery, task_name: str = "ai_service.execute_job") -> None:
        self._celery = celery_app
        self._task_name = task_name

    def publish(
        self,
        *,
        job_id: str,
        queue_name: str,
        job_type: str,
        workspace_id: str,
        payload_ref: dict[str, Any],
    ) -> None:
        assert_no_secrets_in_job_payload(payload_ref)
        self._celery.send_task(
            self._task_name,
            kwargs={
                "job_id": job_id,
                "job_type": job_type,
                "workspace_id": workspace_id,
                "payload_ref": payload_ref,
            },
            task_id=job_id,
            queue=queue_name,
        )
