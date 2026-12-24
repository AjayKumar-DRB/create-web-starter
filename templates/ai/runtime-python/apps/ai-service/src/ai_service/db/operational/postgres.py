"""PostgreSQL ai_op operational DB adapter using psycopg 3 (matches TS schema 1-to-1)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import psycopg
from psycopg.rows import dict_row

from ...contracts import AiProviderId, ByokCredentialStatus
from ...crypto import (
    ENVELOPE_ALGORITHM_ID,
    AuthoritativeCredentialMeta,
    EncryptedCredentialEnvelope,
)
from ..ports import (
    ConversationRecord,
    CreateJobWithOutboxInput,
    CreateJobWithOutboxResult,
    DocumentChunkRecord,
    DocumentRecord,
    JobDetailsResult,
    JobOutboxRecord,
    JobRecord,
    JobStepRecord,
    MessageRecord,
    ModelSettingsRecord,
    StoredCredentialRow,
    UsageEventRecord,
)


def _to_bytes(val: Any) -> bytes:
    if isinstance(val, memoryview):
        return val.tobytes()
    if isinstance(val, (bytes, bytearray)):
        return bytes(val)
    return b""


def _to_cred_row(r: dict[str, Any]) -> StoredCredentialRow:
    status: ByokCredentialStatus = r["status"]
    has_env = status == "active" and r.get("ciphertext") is not None
    envelope = (
        EncryptedCredentialEnvelope(
            installation_id=str(r["installation_id"]),
            workspace_id=str(r["workspace_id"]),
            provider=str(r["provider"]),
            credential_id=str(r["id"]),
            credential_format_version=int(r["credential_format_version"]),
            wrap_format_version=int(r["wrap_format_version"]),
            algorithm=ENVELOPE_ALGORITHM_ID,
            kem_key_id=str(r["kem_key_id"]),
            kem_key_version=int(r["kem_key_version"]),
            ciphertext=_to_bytes(r["ciphertext"]),
            data_iv=_to_bytes(r["data_iv"]),
            data_auth_tag=_to_bytes(r["data_auth_tag"]),
            wrapped_dek=_to_bytes(r["wrapped_dek"]),
            wrap_iv=_to_bytes(r["wrap_iv"]),
            wrap_auth_tag=_to_bytes(r["wrap_auth_tag"]),
            kem_ciphertext=_to_bytes(r["kem_ciphertext"]),
        )
        if has_env
        else None
    )
    return StoredCredentialRow(
        meta=AuthoritativeCredentialMeta(
            id=str(r["id"]),
            workspace_id=str(r["workspace_id"]),
            provider=str(r["provider"]),
            status=status,
            credential_version=int(r["credential_version"]),
            kem_key_version=int(r.get("kem_key_version") or 0),
        ),
        key_hint=r.get("key_hint"),
        kem_key_id=r.get("kem_key_id"),
        validated_at=r.get("validated_at"),
        revoked_at=r.get("revoked_at"),
        deleted_at=r.get("deleted_at"),
        envelope=envelope,
    )


def _to_job(r: dict[str, Any]) -> JobRecord:
    return JobRecord(
        id=str(r["id"]),
        workspace_id=str(r["workspace_id"]),
        kind=str(r["kind"]),
        idempotency_key=str(r["idempotency_key"]),
        status=r["status"],
        outbox_confirmed=bool(r["outbox_confirmed"]),
        progress=float(r["progress"]) if r.get("progress") is not None else None,
        result_ref=r.get("result_ref"),
        last_error_sanitized=r.get("last_error_sanitized"),
        created_at=r["created_at"],
        updated_at=r["updated_at"],
        completed_at=r.get("completed_at"),
    )


def _to_outbox(r: dict[str, Any]) -> JobOutboxRecord:
    return JobOutboxRecord(
        id=str(r["id"]),
        job_id=str(r["job_id"]),
        workspace_id=str(r["workspace_id"]),
        queue_name=str(r["queue_name"]),
        job_type=str(r["job_type"]),
        idempotency_key=str(r["idempotency_key"]),
        payload_json=r.get("payload_json") or {},
        status=r["status"],
        attempts=int(r["attempts"]),
        max_attempts=int(r["max_attempts"]),
        next_attempt_at=r["next_attempt_at"],
        lease_token=r.get("lease_token"),
        lease_expires_at=r.get("lease_expires_at"),
        last_error_code=r.get("last_error_code"),
        last_error_sanitized=r.get("last_error_sanitized"),
        dispatched_at=r.get("dispatched_at"),
        created_at=r["created_at"],
        updated_at=r["updated_at"],
    )


class PostgresOperationalDb:
    kind: Literal["postgres", "mongodb"] = "postgres"

    def __init__(self, connection_string: str) -> None:
        self._conninfo = connection_string

    def _connect(self) -> psycopg.Connection[dict[str, Any]]:
        return psycopg.connect(self._conninfo, row_factory=dict_row, connect_timeout=3)

    def health_check(self) -> None:
        with self._connect() as conn:
            conn.execute("SELECT 1 FROM ai_op.__ai_op_migrations LIMIT 1").fetchone()

    def close(self) -> None:
        pass

    def register_nonce(
        self,
        *,
        key_id: str,
        key_version: int,
        nonce: str,
        request_id: str,
        accepted_at: datetime,
        expires_at: datetime,
    ) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                """INSERT INTO ai_op.s2s_replay_nonces
                   (key_id, key_version, nonce, request_id, accepted_at, expires_at)
                   VALUES (%s, %s, %s, %s, %s, %s)
                   ON CONFLICT (key_id, key_version, nonce) DO NOTHING""",
                (key_id, key_version, nonce, request_id, accepted_at, expires_at),
            )
            conn.commit()
            return cur.rowcount == 1

    def get_authoritative_credential_meta(
        self, workspace_id: str, provider: AiProviderId
    ) -> AuthoritativeCredentialMeta | None:
        with self._connect() as conn:
            r = conn.execute(
                """SELECT id, workspace_id, provider, status, credential_version, kem_key_version
                   FROM ai_op.provider_credentials
                   WHERE workspace_id = %s AND provider = %s""",
                (workspace_id, provider),
            ).fetchone()
            if r is None:
                return None
            return AuthoritativeCredentialMeta(
                id=str(r["id"]),
                workspace_id=str(r["workspace_id"]),
                provider=str(r["provider"]),
                status=r["status"],
                credential_version=int(r["credential_version"]),
                kem_key_version=int(r.get("kem_key_version") or 0),
            )

    def get_credential_row(
        self, workspace_id: str, provider: AiProviderId
    ) -> StoredCredentialRow | None:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT * FROM ai_op.provider_credentials WHERE workspace_id = %s AND provider = %s",
                (workspace_id, provider),
            ).fetchone()
            return _to_cred_row(r) if r else None

    def list_credential_rows(self, workspace_id: str) -> list[StoredCredentialRow]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM ai_op.provider_credentials WHERE workspace_id = %s ORDER BY provider ASC",
                (workspace_id,),
            ).fetchall()
            return [_to_cred_row(r) for r in rows]

    def upsert_credential_envelope(
        self,
        *,
        envelope: EncryptedCredentialEnvelope,
        key_hint: str,
        created_by_user_id: str,
        status: ByokCredentialStatus = "active",
    ) -> StoredCredentialRow:
        now = datetime.now(UTC)
        with self._connect() as conn:
            r = conn.execute(
                """INSERT INTO ai_op.provider_credentials (
                     id, installation_id, workspace_id, provider, status, credential_version,
                     key_hint, credential_format_version, ciphertext, data_iv, data_auth_tag,
                     wrapped_dek, wrap_iv, wrap_auth_tag, kem_ciphertext, kem_key_id,
                     kem_key_version, wrap_format_version, algorithm, created_by_user_id,
                     validated_at, revoked_at, deleted_at, created_at, updated_at
                   ) VALUES (
                     %s,%s,%s,%s,%s,1,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,NULL,NULL,%s,%s
                   )
                   ON CONFLICT (workspace_id, provider) DO UPDATE SET
                     installation_id = EXCLUDED.installation_id,
                     status = EXCLUDED.status,
                     credential_version = ai_op.provider_credentials.credential_version + 1,
                     key_hint = EXCLUDED.key_hint,
                     credential_format_version = EXCLUDED.credential_format_version,
                     ciphertext = EXCLUDED.ciphertext,
                     data_iv = EXCLUDED.data_iv,
                     data_auth_tag = EXCLUDED.data_auth_tag,
                     wrapped_dek = EXCLUDED.wrapped_dek,
                     wrap_iv = EXCLUDED.wrap_iv,
                     wrap_auth_tag = EXCLUDED.wrap_auth_tag,
                     kem_ciphertext = EXCLUDED.kem_ciphertext,
                     kem_key_id = EXCLUDED.kem_key_id,
                     kem_key_version = EXCLUDED.kem_key_version,
                     wrap_format_version = EXCLUDED.wrap_format_version,
                     algorithm = EXCLUDED.algorithm,
                     validated_at = EXCLUDED.validated_at,
                     revoked_at = NULL,
                     deleted_at = NULL,
                     updated_at = EXCLUDED.updated_at
                   RETURNING *""",
                (
                    envelope.credential_id,
                    envelope.installation_id,
                    envelope.workspace_id,
                    envelope.provider,
                    status,
                    key_hint,
                    envelope.credential_format_version,
                    envelope.ciphertext,
                    envelope.data_iv,
                    envelope.data_auth_tag,
                    envelope.wrapped_dek,
                    envelope.wrap_iv,
                    envelope.wrap_auth_tag,
                    envelope.kem_ciphertext,
                    envelope.kem_key_id,
                    envelope.kem_key_version,
                    envelope.wrap_format_version,
                    envelope.algorithm,
                    created_by_user_id,
                    now,
                    now,
                    now,
                ),
            ).fetchone()
            conn.commit()
            if r is None:
                raise RuntimeError("Failed to upsert BYOK credential envelope.")
            return _to_cred_row(r)

    def tombstone_credential(
        self,
        workspace_id: str,
        provider: AiProviderId,
        next_status: Literal["revoked", "invalid", "deleted"],
    ) -> StoredCredentialRow | None:
        now = datetime.now(UTC)
        with self._connect() as conn:
            if next_status == "deleted":
                r = conn.execute(
                    """UPDATE ai_op.provider_credentials
                       SET status = 'deleted',
                           credential_version = credential_version + 1,
                           key_hint = NULL,
                           ciphertext = NULL,
                           data_iv = NULL,
                           data_auth_tag = NULL,
                           wrapped_dek = NULL,
                           wrap_iv = NULL,
                           wrap_auth_tag = NULL,
                           kem_ciphertext = NULL,
                           deleted_at = %s,
                           updated_at = %s
                       WHERE workspace_id = %s AND provider = %s
                       RETURNING *""",
                    (now, now, workspace_id, provider),
                ).fetchone()
            elif next_status == "revoked":
                r = conn.execute(
                    """UPDATE ai_op.provider_credentials
                       SET status = 'revoked',
                           credential_version = credential_version + 1,
                           revoked_at = %s,
                           updated_at = %s
                       WHERE workspace_id = %s AND provider = %s
                       RETURNING *""",
                    (now, now, workspace_id, provider),
                ).fetchone()
            else:
                r = conn.execute(
                    """UPDATE ai_op.provider_credentials
                       SET status = 'invalid',
                           credential_version = credential_version + 1,
                           updated_at = %s
                       WHERE workspace_id = %s AND provider = %s
                       RETURNING *""",
                    (now, workspace_id, provider),
                ).fetchone()
            conn.commit()
            return _to_cred_row(r) if r else None

    def get_model_settings(self, workspace_id: str) -> ModelSettingsRecord | None:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT * FROM ai_op.model_settings WHERE workspace_id = %s",
                (workspace_id,),
            ).fetchone()
            if r is None:
                return None
            return ModelSettingsRecord(
                workspace_id=str(r["workspace_id"]),
                default_provider=r["default_provider"],
                default_chat_model=r.get("default_chat_model"),
                embedding_provider=r.get("embedding_provider"),
                embedding_model=r.get("embedding_model"),
                embedding_dimensions=r.get("embedding_dimensions"),
                active_vector_index_id=r.get("active_vector_index_id"),
                feature_overrides=r.get("feature_overrides") or {},
                updated_by_user_id=r.get("updated_by_user_id"),
                updated_at=r.get("updated_at"),
            )

    def upsert_model_settings(self, settings: ModelSettingsRecord) -> ModelSettingsRecord:
        now = datetime.now(UTC)
        with self._connect() as conn:
            conn.execute(
                """INSERT INTO ai_op.model_settings (
                     workspace_id, default_provider, default_chat_model, embedding_provider,
                     embedding_model, embedding_dimensions, active_vector_index_id,
                     feature_overrides, updated_by_user_id, updated_at
                   ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s)
                   ON CONFLICT (workspace_id) DO UPDATE SET
                     default_provider = EXCLUDED.default_provider,
                     default_chat_model = EXCLUDED.default_chat_model,
                     embedding_provider = EXCLUDED.embedding_provider,
                     embedding_model = EXCLUDED.embedding_model,
                     embedding_dimensions = EXCLUDED.embedding_dimensions,
                     active_vector_index_id = EXCLUDED.active_vector_index_id,
                     feature_overrides = EXCLUDED.feature_overrides,
                     updated_by_user_id = EXCLUDED.updated_by_user_id,
                     updated_at = EXCLUDED.updated_at""",
                (
                    settings.workspace_id,
                    settings.default_provider,
                    settings.default_chat_model,
                    settings.embedding_provider,
                    settings.embedding_model,
                    settings.embedding_dimensions,
                    settings.active_vector_index_id,
                    json.dumps(settings.feature_overrides),
                    settings.updated_by_user_id,
                    now,
                ),
            )
            conn.commit()
        return ModelSettingsRecord(
            workspace_id=settings.workspace_id,
            default_provider=settings.default_provider,
            default_chat_model=settings.default_chat_model,
            embedding_provider=settings.embedding_provider,
            embedding_model=settings.embedding_model,
            embedding_dimensions=settings.embedding_dimensions,
            active_vector_index_id=settings.active_vector_index_id,
            feature_overrides=settings.feature_overrides,
            updated_by_user_id=settings.updated_by_user_id,
            updated_at=now,
        )

    def create_job_with_outbox(self, inp: CreateJobWithOutboxInput) -> CreateJobWithOutboxResult:
        with self._connect() as conn, conn.transaction():
            inserted = conn.execute(
                """INSERT INTO ai_op.jobs
                   (id, workspace_id, kind, idempotency_key, status, outbox_confirmed)
                   VALUES (%s,%s,%s,%s,'queued',TRUE)
                   ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
                   RETURNING *""",
                (inp.job_id, inp.workspace_id, inp.kind, inp.idempotency_key),
            ).fetchone()
            if inserted is not None:
                outbox_row = conn.execute(
                    """INSERT INTO ai_op.job_outbox (
                         id, job_id, workspace_id, queue_name, job_type, idempotency_key,
                         payload_json, status, attempts, max_attempts
                       ) VALUES (%s,%s,%s,%s,%s,%s,%s::jsonb,'pending',0,%s)
                       RETURNING *""",
                    (
                        inp.outbox_id,
                        inp.job_id,
                        inp.workspace_id,
                        inp.queue_name,
                        inp.kind,
                        inp.idempotency_key,
                        json.dumps(inp.payload_ref),
                        inp.max_attempts,
                    ),
                ).fetchone()
                if outbox_row is None:
                    raise RuntimeError("Failed to insert job_outbox row.")
                return CreateJobWithOutboxResult(
                    job=_to_job(inserted), outbox=_to_outbox(outbox_row), deduplicated=False
                )
            existing_job = conn.execute(
                "SELECT * FROM ai_op.jobs WHERE workspace_id = %s AND idempotency_key = %s",
                (inp.workspace_id, inp.idempotency_key),
            ).fetchone()
            if existing_job is None:
                raise RuntimeError("Deduplicated job not found.")
            existing_obx = conn.execute(
                "SELECT * FROM ai_op.job_outbox WHERE job_id = %s",
                (existing_job["id"],),
            ).fetchone()
            if existing_obx is None:
                raise RuntimeError("Deduplicated job_outbox row not found.")
            return CreateJobWithOutboxResult(
                job=_to_job(existing_job), outbox=_to_outbox(existing_obx), deduplicated=True
            )

    def get_job_with_details(self, workspace_id: str, job_id: str) -> JobDetailsResult | None:
        with self._connect() as conn:
            jr = conn.execute(
                "SELECT * FROM ai_op.jobs WHERE workspace_id = %s AND id = %s",
                (workspace_id, job_id),
            ).fetchone()
            if jr is None:
                return None
            obx = conn.execute(
                "SELECT * FROM ai_op.job_outbox WHERE job_id = %s", (job_id,)
            ).fetchone()
            step_rows = conn.execute(
                "SELECT * FROM ai_op.job_steps WHERE job_id = %s ORDER BY step_key ASC", (job_id,)
            ).fetchall()
            steps = [
                JobStepRecord(
                    job_id=str(s["job_id"]),
                    step_key=str(s["step_key"]),
                    status=s["status"],
                    external_idempotency_key=s.get("external_idempotency_key"),
                    attempt_count=int(s["attempt_count"]),
                    output_ref=s.get("output_ref"),
                    last_error_sanitized=s.get("last_error_sanitized"),
                    updated_at=s.get("updated_at"),
                )
                for s in step_rows
            ]
            return JobDetailsResult(
                job=_to_job(jr),
                outbox=_to_outbox(obx) if obx else None,
                steps=steps,
            )

    def claim_job_for_worker(
        self, job_id: str
    ) -> Literal["claimed", "already_completed", "busy_or_missing"]:
        with self._connect() as conn:
            r = conn.execute(
                """UPDATE ai_op.jobs
                   SET status = 'running', updated_at = NOW()
                   WHERE id = %s AND status IN ('queued', 'failed')
                   RETURNING id""",
                (job_id,),
            ).fetchone()
            if r is not None:
                conn.commit()
                return "claimed"
            existing = conn.execute(
                "SELECT status FROM ai_op.jobs WHERE id = %s", (job_id,)
            ).fetchone()
            conn.commit()
            if existing and existing["status"] == "completed":
                return "already_completed"
            return "busy_or_missing"

    def update_job_status(
        self,
        *,
        job_id: str,
        status: str,
        progress: float | None = None,
        result_ref: dict[str, Any] | None = None,
        last_error_sanitized: str | None = None,
    ) -> None:
        completed = status in ("completed", "failed", "cancelled")
        with self._connect() as conn:
            conn.execute(
                """UPDATE ai_op.jobs
                   SET status = %s,
                       progress = COALESCE(%s, progress),
                       result_ref = COALESCE(%s::jsonb, result_ref),
                       last_error_sanitized = COALESCE(%s, last_error_sanitized),
                       completed_at = CASE WHEN %s THEN NOW() ELSE completed_at END,
                       updated_at = NOW()
                   WHERE id = %s""",
                (
                    status,
                    progress,
                    json.dumps(result_ref) if result_ref is not None else None,
                    last_error_sanitized,
                    completed,
                    job_id,
                ),
            )
            conn.commit()

    def claim_pending_outbox_batch(
        self, batch_size: int, lease_token: str, lease_ms: int
    ) -> list[JobOutboxRecord]:
        lease_until = datetime.now(UTC) + timedelta(milliseconds=lease_ms)
        with self._connect() as conn, conn.transaction():
            rows = conn.execute(
                """WITH candidates AS (
                     SELECT id FROM ai_op.job_outbox
                     WHERE (status = 'pending' AND next_attempt_at <= NOW())
                        OR (status = 'leased' AND lease_expires_at <= NOW())
                     ORDER BY next_attempt_at ASC
                     LIMIT %s
                     FOR UPDATE SKIP LOCKED
                   )
                   UPDATE ai_op.job_outbox o
                   SET status = 'leased',
                       lease_token = %s,
                       lease_expires_at = %s,
                       updated_at = NOW()
                   FROM candidates c
                   WHERE o.id = c.id
                   RETURNING o.*""",
                (batch_size, lease_token, lease_until),
            ).fetchall()
            return [_to_outbox(r) for r in rows]

    def mark_outbox_dispatched(self, outbox_id: str, lease_token: str) -> None:
        with self._connect() as conn:
            conn.execute(
                """UPDATE ai_op.job_outbox
                   SET status = 'dispatched',
                       dispatched_at = NOW(),
                       lease_token = NULL,
                       lease_expires_at = NULL,
                       updated_at = NOW()
                   WHERE id = %s AND lease_token = %s""",
                (outbox_id, lease_token),
            )
            conn.commit()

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
    ) -> None:
        next_status = "failed_terminal" if terminal else "pending"
        with self._connect() as conn:
            conn.execute(
                """UPDATE ai_op.job_outbox
                   SET status = %s,
                       attempts = %s,
                       next_attempt_at = %s,
                       lease_token = NULL,
                       lease_expires_at = NULL,
                       last_error_code = %s,
                       last_error_sanitized = %s,
                       updated_at = NOW()
                   WHERE id = %s AND lease_token = %s""",
                (
                    next_status,
                    attempts,
                    next_attempt_at,
                    error_code,
                    error_sanitized,
                    outbox_id,
                    lease_token,
                ),
            )
            conn.commit()

    def reconcile_orphan_jobs(self, grace_seconds: int) -> int:
        # PostgreSQL commits jobs + job_outbox atomically in one transaction.
        del grace_seconds
        return 0

    def get_outbox_lag_count(self) -> int:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT COUNT(*) AS cnt FROM ai_op.job_outbox WHERE status IN ('pending', 'leased')"
            ).fetchone()
            return int(r["cnt"]) if r else 0

    def get_job_step(self, job_id: str, step_key: str) -> JobStepRecord | None:
        with self._connect() as conn:
            s = conn.execute(
                "SELECT * FROM ai_op.job_steps WHERE job_id = %s AND step_key = %s",
                (job_id, step_key),
            ).fetchone()
            if s is None:
                return None
            return JobStepRecord(
                job_id=str(s["job_id"]),
                step_key=str(s["step_key"]),
                status=s["status"],
                external_idempotency_key=s.get("external_idempotency_key"),
                attempt_count=int(s["attempt_count"]),
                output_ref=s.get("output_ref"),
                last_error_sanitized=s.get("last_error_sanitized"),
                updated_at=s.get("updated_at"),
            )

    def upsert_job_step(self, step: JobStepRecord) -> None:
        with self._connect() as conn:
            conn.execute(
                """INSERT INTO ai_op.job_steps (
                     job_id, step_key, status, external_idempotency_key,
                     attempt_count, output_ref, last_error_sanitized, updated_at
                   ) VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s,NOW())
                   ON CONFLICT (job_id, step_key) DO UPDATE SET
                     status = EXCLUDED.status,
                     external_idempotency_key = EXCLUDED.external_idempotency_key,
                     attempt_count = EXCLUDED.attempt_count,
                     output_ref = EXCLUDED.output_ref,
                     last_error_sanitized = EXCLUDED.last_error_sanitized,
                     updated_at = NOW()""",
                (
                    step.job_id,
                    step.step_key,
                    step.status,
                    step.external_idempotency_key,
                    step.attempt_count,
                    json.dumps(step.output_ref) if step.output_ref is not None else None,
                    step.last_error_sanitized,
                ),
            )
            conn.commit()

    def create_document(self, doc: DocumentRecord) -> DocumentRecord:
        with self._connect() as conn:
            r = conn.execute(
                """INSERT INTO ai_op.documents
                   (id, workspace_id, title, mime_type, size_bytes, content_hash, storage_key, status)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT (workspace_id, content_hash) DO UPDATE SET updated_at = NOW()
                   RETURNING *""",
                (
                    doc.id,
                    doc.workspace_id,
                    doc.title,
                    doc.mime_type,
                    doc.size_bytes,
                    doc.content_hash,
                    doc.storage_key,
                    doc.status,
                ),
            ).fetchone()
            conn.commit()
            if r is None:
                raise RuntimeError("Failed to create document record.")
            return DocumentRecord(
                id=str(r["id"]),
                workspace_id=str(r["workspace_id"]),
                title=str(r["title"]),
                mime_type=str(r["mime_type"]),
                size_bytes=int(r["size_bytes"]),
                content_hash=str(r["content_hash"]),
                storage_key=str(r["storage_key"]),
                status=str(r["status"]),
                created_at=r.get("created_at"),
                updated_at=r.get("updated_at"),
            )

    def get_document(self, workspace_id: str, document_id: str) -> DocumentRecord | None:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT * FROM ai_op.documents WHERE workspace_id = %s AND id = %s",
                (workspace_id, document_id),
            ).fetchone()
            if r is None:
                return None
            return DocumentRecord(
                id=str(r["id"]),
                workspace_id=str(r["workspace_id"]),
                title=str(r["title"]),
                mime_type=str(r["mime_type"]),
                size_bytes=int(r["size_bytes"]),
                content_hash=str(r["content_hash"]),
                storage_key=str(r["storage_key"]),
                status=str(r["status"]),
                created_at=r.get("created_at"),
                updated_at=r.get("updated_at"),
            )

    def delete_document_cascade(self, workspace_id: str, document_id: str) -> str | None:
        with self._connect() as conn:
            r = conn.execute(
                "DELETE FROM ai_op.documents WHERE workspace_id = %s AND id = %s RETURNING storage_key",
                (workspace_id, document_id),
            ).fetchone()
            conn.commit()
            return str(r["storage_key"]) if r else None

    def save_document_chunks(self, chunks: list[DocumentChunkRecord]) -> None:
        with self._connect() as conn:
            for c in chunks:
                conn.execute(
                    """INSERT INTO ai_op.document_chunks
                       (id, workspace_id, document_id, chunk_index, content, metadata)
                       VALUES (%s,%s,%s,%s,%s,%s::jsonb)
                       ON CONFLICT (workspace_id, document_id, chunk_index) DO UPDATE SET
                         content = EXCLUDED.content,
                         metadata = EXCLUDED.metadata""",
                    (
                        c.id,
                        c.workspace_id,
                        c.document_id,
                        c.chunk_index,
                        c.content,
                        json.dumps(c.metadata),
                    ),
                )
            conn.commit()

    def list_document_chunks(
        self, workspace_id: str, document_id: str | None = None
    ) -> list[DocumentChunkRecord]:
        with self._connect() as conn:
            if document_id:
                rows = conn.execute(
                    "SELECT * FROM ai_op.document_chunks WHERE workspace_id = %s AND document_id = %s ORDER BY chunk_index ASC",
                    (workspace_id, document_id),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM ai_op.document_chunks WHERE workspace_id = %s ORDER BY document_id ASC, chunk_index ASC",
                    (workspace_id,),
                ).fetchall()
            return [
                DocumentChunkRecord(
                    id=str(r["id"]),
                    workspace_id=str(r["workspace_id"]),
                    document_id=str(r["document_id"]),
                    chunk_index=int(r["chunk_index"]),
                    content=str(r["content"]),
                    metadata=r.get("metadata") or {},
                )
                for r in rows
            ]

    def ensure_conversation(self, conv: ConversationRecord) -> None:
        with self._connect() as conn:
            conn.execute(
                """INSERT INTO ai_op.conversations (id, workspace_id, user_id, title)
                   VALUES (%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING""",
                (conv.id, conv.workspace_id, conv.user_id, conv.title),
            )
            conn.commit()

    def append_message(self, msg: MessageRecord) -> MessageRecord:
        now = datetime.now(UTC)
        with self._connect() as conn:
            conn.execute(
                """INSERT INTO ai_op.messages
                   (id, workspace_id, conversation_id, role, content, provider, model, created_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                (
                    msg.id,
                    msg.workspace_id,
                    msg.conversation_id,
                    msg.role,
                    msg.content,
                    msg.provider,
                    msg.model,
                    now,
                ),
            )
            conn.commit()
        return MessageRecord(
            id=msg.id,
            workspace_id=msg.workspace_id,
            conversation_id=msg.conversation_id,
            role=msg.role,
            content=msg.content,
            provider=msg.provider,
            model=msg.model,
            created_at=now,
        )

    def list_messages(self, workspace_id: str, conversation_id: str) -> list[MessageRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                """SELECT * FROM ai_op.messages
                   WHERE workspace_id = %s AND conversation_id = %s
                   ORDER BY created_at ASC""",
                (workspace_id, conversation_id),
            ).fetchall()
            return [
                MessageRecord(
                    id=str(r["id"]),
                    workspace_id=str(r["workspace_id"]),
                    conversation_id=str(r["conversation_id"]),
                    role=r["role"],
                    content=str(r["content"]),
                    provider=r.get("provider"),
                    model=r.get("model"),
                    created_at=r.get("created_at"),
                )
                for r in rows
            ]

    def record_usage(self, event: UsageEventRecord) -> None:
        with self._connect() as conn:
            conn.execute(
                """INSERT INTO ai_op.usage_events (
                     id, workspace_id, user_id, request_id, provider, model, operation,
                     credential_source, input_tokens, output_tokens, total_tokens, latency_ms
                   ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (
                    event.id,
                    event.workspace_id,
                    event.user_id,
                    event.request_id,
                    event.provider,
                    event.model,
                    event.operation,
                    event.credential_source,
                    event.input_tokens,
                    event.output_tokens,
                    event.total_tokens,
                    event.latency_ms,
                ),
            )
            conn.commit()

    def purge_workspace_operational_data(self, workspace_id: str) -> list[str]:
        with self._connect() as conn, conn.transaction():
            docs = conn.execute(
                "SELECT storage_key FROM ai_op.documents WHERE workspace_id = %s",
                (workspace_id,),
            ).fetchall()
            keys = [str(d["storage_key"]) for d in docs]
            conn.execute("DELETE FROM ai_op.documents WHERE workspace_id = %s", (workspace_id,))
            conn.execute(
                "DELETE FROM ai_op.conversations WHERE workspace_id = %s", (workspace_id,)
            )
            conn.execute("DELETE FROM ai_op.jobs WHERE workspace_id = %s", (workspace_id,))
            conn.execute(
                "DELETE FROM ai_op.model_settings WHERE workspace_id = %s", (workspace_id,)
            )
            conn.execute(
                "DELETE FROM ai_op.usage_events WHERE workspace_id = %s", (workspace_id,)
            )
            conn.execute(
                """UPDATE ai_op.provider_credentials
                   SET status = 'deleted',
                       credential_version = credential_version + 1,
                       key_hint = NULL,
                       ciphertext = NULL,
                       data_iv = NULL,
                       data_auth_tag = NULL,
                       wrapped_dek = NULL,
                       wrap_iv = NULL,
                       wrap_auth_tag = NULL,
                       kem_ciphertext = NULL,
                       deleted_at = NOW(),
                       updated_at = NOW()
                   WHERE workspace_id = %s""",
                (workspace_id,),
            )
            return keys

    def cleanup_expired_records(self, now: datetime) -> dict[str, int]:
        with self._connect() as conn:
            c1 = conn.execute(
                "DELETE FROM ai_op.s2s_replay_nonces WHERE expires_at < %s", (now,)
            ).rowcount
            c2 = conn.execute(
                """DELETE FROM ai_op.job_outbox
                   WHERE (status = 'dispatched' AND dispatched_at < %s)
                      OR (status = 'failed_terminal' AND updated_at < %s)""",
                (now - timedelta(days=7), now - timedelta(days=30)),
            ).rowcount
            c3 = conn.execute(
                """DELETE FROM ai_op.jobs
                   WHERE status IN ('completed', 'failed', 'cancelled')
                     AND completed_at < %s""",
                (now - timedelta(days=30),),
            ).rowcount
            conn.commit()
            return {"noncesDeleted": c1, "outboxDeleted": c2, "jobsDeleted": c3}
