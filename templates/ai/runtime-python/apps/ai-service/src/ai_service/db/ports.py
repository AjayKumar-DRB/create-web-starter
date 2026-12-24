"""Persistence port interfaces and dataclasses mirroring TS db/ports.ts."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from ..contracts import (
    AiProviderId,
    ByokCredentialStatus,
    JobStatus,
    JobStepStatus,
    OutboxStatus,
    VectorIndexStatus,
)
from ..crypto import AuthoritativeCredentialMeta, EncryptedCredentialEnvelope


@dataclass(frozen=True)
class StoredCredentialRow:
    meta: AuthoritativeCredentialMeta
    key_hint: str | None
    kem_key_id: str | None
    validated_at: datetime | None
    revoked_at: datetime | None
    deleted_at: datetime | None
    envelope: EncryptedCredentialEnvelope | None


@dataclass(frozen=True)
class ModelSettingsRecord:
    workspace_id: str
    default_provider: AiProviderId
    default_chat_model: str | None
    embedding_provider: AiProviderId | None
    embedding_model: str | None
    embedding_dimensions: int | None
    active_vector_index_id: str | None
    feature_overrides: dict[str, dict[str, str]]
    updated_by_user_id: str | None
    updated_at: datetime | None = None


@dataclass(frozen=True)
class JobRecord:
    id: str
    workspace_id: str
    kind: str
    idempotency_key: str
    status: JobStatus
    outbox_confirmed: bool
    progress: float | None
    result_ref: dict[str, Any] | None
    last_error_sanitized: str | None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None


@dataclass(frozen=True)
class JobOutboxRecord:
    id: str
    job_id: str
    workspace_id: str
    queue_name: str
    job_type: str
    idempotency_key: str
    payload_json: dict[str, Any]
    status: OutboxStatus
    attempts: int
    max_attempts: int
    next_attempt_at: datetime
    lease_token: str | None
    lease_expires_at: datetime | None
    last_error_code: str | None
    last_error_sanitized: str | None
    dispatched_at: datetime | None
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True)
class JobStepRecord:
    job_id: str
    step_key: str
    status: JobStepStatus
    external_idempotency_key: str | None
    attempt_count: int
    output_ref: dict[str, Any] | None
    last_error_sanitized: str | None
    updated_at: datetime | None = None


@dataclass(frozen=True)
class DocumentRecord:
    id: str
    workspace_id: str
    title: str
    mime_type: str
    size_bytes: int
    content_hash: str
    storage_key: str
    status: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True)
class DocumentChunkRecord:
    id: str
    workspace_id: str
    document_id: str
    chunk_index: int
    content: str
    metadata: dict[str, Any]


@dataclass(frozen=True)
class ConversationRecord:
    id: str
    workspace_id: str
    user_id: str
    title: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True)
class MessageRecord:
    id: str
    workspace_id: str
    conversation_id: str
    role: Literal["system", "user", "assistant", "tool"]
    content: str
    provider: str | None = None
    model: str | None = None
    created_at: datetime | None = None


@dataclass(frozen=True)
class UsageEventRecord:
    id: str
    workspace_id: str
    user_id: str
    request_id: str
    provider: AiProviderId
    model: str
    operation: str
    credential_source: Literal["byok", "app"]
    input_tokens: int
    output_tokens: int
    total_tokens: int
    latency_ms: int
    created_at: datetime | None = None


@dataclass(frozen=True)
class VectorIndexRecord:
    id: str
    index_version: int
    embedding_provider: AiProviderId
    embedding_model: str
    dimensions: int
    status: VectorIndexStatus
    created_at: datetime | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True)
class VectorMatch:
    id: str
    document_id: str
    chunk_id: str
    score: float
    metadata: dict[str, Any]


@dataclass(frozen=True)
class CreateJobWithOutboxInput:
    job_id: str
    outbox_id: str
    workspace_id: str
    kind: str
    queue_name: str
    idempotency_key: str
    payload_ref: dict[str, Any]
    max_attempts: int


@dataclass(frozen=True)
class CreateJobWithOutboxResult:
    job: JobRecord
    outbox: JobOutboxRecord
    deduplicated: bool


@dataclass(frozen=True)
class JobDetailsResult:
    job: JobRecord
    outbox: JobOutboxRecord | None
    steps: list[JobStepRecord]


class OperationalDb(Protocol):
    @property
    def kind(self) -> Literal["postgres", "mongodb"]: ...

    def health_check(self) -> None: ...
    def close(self) -> None: ...

    def register_nonce(
        self,
        *,
        key_id: str,
        key_version: int,
        nonce: str,
        request_id: str,
        accepted_at: datetime,
        expires_at: datetime,
    ) -> bool: ...

    def get_authoritative_credential_meta(
        self, workspace_id: str, provider: AiProviderId
    ) -> AuthoritativeCredentialMeta | None: ...

    def get_credential_row(
        self, workspace_id: str, provider: AiProviderId
    ) -> StoredCredentialRow | None: ...

    def list_credential_rows(self, workspace_id: str) -> list[StoredCredentialRow]: ...

    def upsert_credential_envelope(
        self,
        *,
        envelope: EncryptedCredentialEnvelope,
        key_hint: str,
        created_by_user_id: str,
        status: ByokCredentialStatus = "active",
    ) -> StoredCredentialRow: ...

    def tombstone_credential(
        self,
        workspace_id: str,
        provider: AiProviderId,
        next_status: Literal["revoked", "invalid", "deleted"],
    ) -> StoredCredentialRow | None: ...

    def get_model_settings(self, workspace_id: str) -> ModelSettingsRecord | None: ...
    def upsert_model_settings(self, settings: ModelSettingsRecord) -> ModelSettingsRecord: ...

    def create_job_with_outbox(
        self, inp: CreateJobWithOutboxInput
    ) -> CreateJobWithOutboxResult: ...

    def get_job_with_details(self, workspace_id: str, job_id: str) -> JobDetailsResult | None: ...
    def claim_job_for_worker(
        self, job_id: str
    ) -> Literal["claimed", "already_completed", "busy_or_missing"]: ...

    def update_job_status(
        self,
        *,
        job_id: str,
        status: JobStatus,
        progress: float | None = None,
        result_ref: dict[str, Any] | None = None,
        last_error_sanitized: str | None = None,
    ) -> None: ...

    def claim_pending_outbox_batch(
        self, batch_size: int, lease_token: str, lease_ms: int
    ) -> list[JobOutboxRecord]: ...

    def mark_outbox_dispatched(self, outbox_id: str, lease_token: str) -> None: ...

    def mark_outbox_failed(
        self,
        *,
        outbox_id: str,
        lease_token: str,
        attempts: int,
        terminal: bool,
        next_attempt_at: datetime,
        error_code: str,
        error_sanitized: str,
    ) -> None: ...

    def reconcile_orphan_jobs(self, grace_seconds: int) -> int: ...
    def get_outbox_lag_count(self) -> int: ...

    def get_job_step(self, job_id: str, step_key: str) -> JobStepRecord | None: ...
    def upsert_job_step(self, step: JobStepRecord) -> None: ...

    def create_document(self, doc: DocumentRecord) -> DocumentRecord: ...
    def get_document(self, workspace_id: str, document_id: str) -> DocumentRecord | None: ...
    def delete_document_cascade(self, workspace_id: str, document_id: str) -> str | None: ...
    def save_document_chunks(self, chunks: list[DocumentChunkRecord]) -> None: ...
    def list_document_chunks(
        self, workspace_id: str, document_id: str | None = None
    ) -> list[DocumentChunkRecord]: ...

    def ensure_conversation(self, conv: ConversationRecord) -> None: ...
    def append_message(self, msg: MessageRecord) -> MessageRecord: ...
    def list_messages(self, workspace_id: str, conversation_id: str) -> list[MessageRecord]: ...
    def record_usage(self, event: UsageEventRecord) -> None: ...
    def purge_workspace_operational_data(self, workspace_id: str) -> list[str]: ...
    def cleanup_expired_records(self, now: datetime) -> dict[str, int]: ...


class VectorDb(Protocol):
    @property
    def kind(self) -> Literal["postgres", "mongodb"]: ...

    def health_check(self) -> None: ...
    def close(self) -> None: ...
    def list_indexes(self) -> list[VectorIndexRecord]: ...
    def get_index(self, index_id: str) -> VectorIndexRecord | None: ...
    def create_index(self, inp: VectorIndexRecord) -> VectorIndexRecord: ...
    def activate_index(self, index_id: str) -> VectorIndexRecord: ...

    def upsert_embeddings(
        self,
        *,
        index_id: str,
        workspace_id: str,
        rows: list[dict[str, Any]],
    ) -> None: ...

    def search(
        self,
        *,
        index_id: str,
        workspace_id: str,
        query_embedding: list[float],
        top_k: int,
        document_id: str | None = None,
    ) -> list[VectorMatch]: ...

    def delete_by_document(self, workspace_id: str, document_id: str) -> None: ...
    def delete_by_workspace(self, workspace_id: str) -> None: ...
