"""Secret rejection guard and publisher protocol for outbox / Celery jobs."""

from __future__ import annotations

from typing import Any, Protocol

FORBIDDEN_PAYLOAD_KEYS = frozenset(
    {
        "apikey",
        "api_key",
        "secret",
        "password",
        "authorization",
        "privateseed",
        "privateseedbase64",
        "sharedsecret",
        "dek",
        "kek",
        "s2ssignature",
        "x-s2s-signature",
    }
)


def assert_no_secrets_in_job_payload(payload: dict[str, Any], path: str = "$") -> None:
    for key, value in payload.items():
        if key.lower() in FORBIDDEN_PAYLOAD_KEYS:
            raise ValueError(
                f'Forbidden secret-bearing field "{path}.{key}" rejected in job/outbox payload.'
            )
        if isinstance(value, dict):
            assert_no_secrets_in_job_payload(value, f"{path}.{key}")
        elif isinstance(value, list):
            for idx, item in enumerate(value):
                if isinstance(item, dict):
                    assert_no_secrets_in_job_payload(item, f"{path}.{key}[{idx}]")


class JobQueuePublisher(Protocol):
    def publish(
        self,
        *,
        job_id: str,
        queue_name: str,
        job_type: str,
        workspace_id: str,
        payload_ref: dict[str, Any],
    ) -> None: ...
