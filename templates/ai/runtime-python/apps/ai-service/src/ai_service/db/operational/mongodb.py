"""MongoDB <project>_ai_op adapter with replica-set tx and standalone orphan reconciler."""

from __future__ import annotations

import contextlib
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from pymongo import MongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError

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


def _to_cred_row(doc: dict[str, Any]) -> StoredCredentialRow:
    status: ByokCredentialStatus = doc["status"]
    envelope = (
        EncryptedCredentialEnvelope(
            installation_id=str(doc["installationId"]),
            workspace_id=str(doc["workspaceId"]),
            provider=str(doc["provider"]),
            credential_id=str(doc["_id"]),
            credential_format_version=int(doc["credentialFormatVersion"]),
            wrap_format_version=int(doc["wrapFormatVersion"]),
            algorithm=ENVELOPE_ALGORITHM_ID,
            kem_key_id=str(doc["kemKeyId"]),
            kem_key_version=int(doc["kemKeyVersion"]),
            ciphertext=bytes(doc["ciphertext"]),
            data_iv=bytes(doc["dataIv"]),
            data_auth_tag=bytes(doc["dataAuthTag"]),
            wrapped_dek=bytes(doc["wrappedDek"]),
            wrap_iv=bytes(doc["wrapIv"]),
            wrap_auth_tag=bytes(doc["wrapAuthTag"]),
            kem_ciphertext=bytes(doc["kemCiphertext"]),
        )
        if status == "active" and doc.get("ciphertext") is not None
        else None
    )
    return StoredCredentialRow(
        meta=AuthoritativeCredentialMeta(
            id=str(doc["_id"]),
            workspace_id=str(doc["workspaceId"]),
            provider=str(doc["provider"]),
            status=status,
            credential_version=int(doc["credentialVersion"]),
            kem_key_version=int(doc.get("kemKeyVersion") or 0),
        ),
        key_hint=doc.get("keyHint"),
        kem_key_id=doc.get("kemKeyId"),
        validated_at=doc.get("validatedAt"),
        revoked_at=doc.get("revokedAt"),
        deleted_at=doc.get("deletedAt"),
        envelope=envelope,
    )


def _to_job(doc: dict[str, Any]) -> JobRecord:
    return JobRecord(
        id=str(doc["id"]),
        workspace_id=str(doc["workspaceId"]),
        kind=str(doc["kind"]),
        idempotency_key=str(doc["idempotencyKey"]),
        status=doc["status"],
        outbox_confirmed=bool(doc["outboxConfirmed"]),
        progress=doc.get("progress"),
        result_ref=doc.get("resultRef"),
        last_error_sanitized=doc.get("lastErrorSanitized"),
        created_at=doc["createdAt"],
        updated_at=doc["updatedAt"],
        completed_at=doc.get("completedAt"),
    )


def _to_outbox(doc: dict[str, Any]) -> JobOutboxRecord:
    return JobOutboxRecord(
        id=str(doc["id"]),
        job_id=str(doc["jobId"]),
        workspace_id=str(doc["workspaceId"]),
        queue_name=str(doc["queueName"]),
        job_type=str(doc["jobType"]),
        idempotency_key=str(doc["idempotencyKey"]),
        payload_json=doc.get("payloadJson") or {},
        status=doc["status"],
        attempts=int(doc["attempts"]),
        max_attempts=int(doc["maxAttempts"]),
        next_attempt_at=doc["nextAttemptAt"],
        lease_token=doc.get("leaseToken"),
        lease_expires_at=doc.get("leaseExpiresAt"),
        last_error_code=doc.get("lastErrorCode"),
        last_error_sanitized=doc.get("lastErrorSanitized"),
        dispatched_at=doc.get("dispatchedAt"),
        created_at=doc["createdAt"],
        updated_at=doc["updatedAt"],
    )


class MongoOperationalDb:
    kind: Literal["postgres", "mongodb"] = "mongodb"

    def __init__(self, connection_string: str, db_name: str | None = None) -> None:
        self._client: MongoClient[dict[str, Any]] = MongoClient(connection_string)
        self._db = self._client[db_name] if db_name else self._client.get_default_database()
        self._supports_tx: bool | None = None

    def _has_replica_set_tx(self) -> bool:
        if self._supports_tx is None:
            hello = self._client.admin.command("hello")
            self._supports_tx = bool(hello.get("setName") or hello.get("msg") == "isdbgrid")
        return self._supports_tx

    def health_check(self) -> None:
        self._db.command("ping")

    def close(self) -> None:
        self._client.close()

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
        try:
            self._db["s2s_replay_nonces"].insert_one(
                {
                    "keyId": key_id,
                    "keyVersion": key_version,
                    "nonce": nonce,
                    "requestId": request_id,
                    "acceptedAt": accepted_at,
                    "expiresAt": expires_at,
                }
            )
            return True
        except DuplicateKeyError:
            return False

    def get_authoritative_credential_meta(
        self, workspace_id: str, provider: AiProviderId
    ) -> AuthoritativeCredentialMeta | None:
        doc = self._db["provider_credentials"].find_one(
            {"workspaceId": workspace_id, "provider": provider},
            {
                "_id": 1,
                "workspaceId": 1,
                "provider": 1,
                "status": 1,
                "credentialVersion": 1,
                "kemKeyVersion": 1,
            },
        )
        if doc is None:
            return None
        return AuthoritativeCredentialMeta(
            id=str(doc["_id"]),
            workspace_id=str(doc["workspaceId"]),
            provider=str(doc["provider"]),
            status=doc["status"],
            credential_version=int(doc["credentialVersion"]),
            kem_key_version=int(doc.get("kemKeyVersion") or 0),
        )

    def get_credential_row(
        self, workspace_id: str, provider: AiProviderId
    ) -> StoredCredentialRow | None:
        doc = self._db["provider_credentials"].find_one(
            {"workspaceId": workspace_id, "provider": provider}
        )
        return _to_cred_row(doc) if doc else None

    def list_credential_rows(self, workspace_id: str) -> list[StoredCredentialRow]:
        docs = self._db["provider_credentials"].find({"workspaceId": workspace_id}).sort("provider", 1)
        return [_to_cred_row(d) for d in docs]

    def upsert_credential_envelope(
        self,
        *,
        envelope: EncryptedCredentialEnvelope,
        key_hint: str,
        created_by_user_id: str,
        status: ByokCredentialStatus = "active",
    ) -> StoredCredentialRow:
        now = datetime.now(UTC)
        res = self._db["provider_credentials"].find_one_and_update(
            {"workspaceId": envelope.workspace_id, "provider": envelope.provider},
            {
                "$set": {
                    "installationId": envelope.installation_id,
                    "status": status,
                    "keyHint": key_hint,
                    "credentialFormatVersion": envelope.credential_format_version,
                    "ciphertext": envelope.ciphertext,
                    "dataIv": envelope.data_iv,
                    "dataAuthTag": envelope.data_auth_tag,
                    "wrappedDek": envelope.wrapped_dek,
                    "wrapIv": envelope.wrap_iv,
                    "wrapAuthTag": envelope.wrap_auth_tag,
                    "kemCiphertext": envelope.kem_ciphertext,
                    "kemKeyId": envelope.kem_key_id,
                    "kemKeyVersion": envelope.kem_key_version,
                    "wrapFormatVersion": envelope.wrap_format_version,
                    "algorithm": envelope.algorithm,
                    "validatedAt": now,
                    "revokedAt": None,
                    "deletedAt": None,
                    "updatedAt": now,
                },
                "$inc": {"credentialVersion": 1},
                "$setOnInsert": {
                    "_id": envelope.credential_id,
                    "createdByUserId": created_by_user_id,
                    "createdAt": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        if res is None:
            raise RuntimeError("Failed to upsert BYOK credential envelope.")
        return _to_cred_row(res)

    def tombstone_credential(
        self,
        workspace_id: str,
        provider: AiProviderId,
        next_status: Literal["revoked", "invalid", "deleted"],
    ) -> StoredCredentialRow | None:
        now = datetime.now(UTC)
        set_doc: dict[str, Any] = {"status": next_status, "updatedAt": now}
        if next_status == "revoked":
            set_doc["revokedAt"] = now
        if next_status == "deleted":
            set_doc["deletedAt"] = now
        update: dict[str, Any] = {"$set": set_doc, "$inc": {"credentialVersion": 1}}
        if next_status == "deleted":
            update["$unset"] = {
                "keyHint": "",
                "ciphertext": "",
                "dataIv": "",
                "dataAuthTag": "",
                "wrappedDek": "",
                "wrapIv": "",
                "wrapAuthTag": "",
                "kemCiphertext": "",
            }
        res = self._db["provider_credentials"].find_one_and_update(
            {"workspaceId": workspace_id, "provider": provider},
            update,
            return_document=ReturnDocument.AFTER,
        )
        return _to_cred_row(res) if res else None

    def get_model_settings(self, workspace_id: str) -> ModelSettingsRecord | None:
        doc = self._db["model_settings"].find_one({"_id": workspace_id})
        if doc is None:
            return None
        return ModelSettingsRecord(
            workspace_id=str(doc["workspaceId"]),
            default_provider=doc["defaultProvider"],
            default_chat_model=doc.get("defaultChatModel"),
            embedding_provider=doc.get("embeddingProvider"),
            embedding_model=doc.get("embeddingModel"),
            embedding_dimensions=doc.get("embeddingDimensions"),
            active_vector_index_id=doc.get("activeVectorIndexId"),
            feature_overrides=doc.get("featureOverrides") or {},
            updated_by_user_id=doc.get("updatedByUserId"),
            updated_at=doc.get("updatedAt"),
        )

    def upsert_model_settings(self, settings: ModelSettingsRecord) -> ModelSettingsRecord:
        now = datetime.now(UTC)
        self._db["model_settings"].update_one(
            {"_id": settings.workspace_id},
            {
                "$set": {
                    "workspaceId": settings.workspace_id,
                    "defaultProvider": settings.default_provider,
                    "defaultChatModel": settings.default_chat_model,
                    "embeddingProvider": settings.embedding_provider,
                    "embeddingModel": settings.embedding_model,
                    "embeddingDimensions": settings.embedding_dimensions,
                    "activeVectorIndexId": settings.active_vector_index_id,
                    "featureOverrides": settings.feature_overrides,
                    "updatedByUserId": settings.updated_by_user_id,
                    "updatedAt": now,
                }
            },
            upsert=True,
        )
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
        now = datetime.now(UTC)
        use_tx = self._has_replica_set_tx()
        job_doc: dict[str, Any] = {
            "_id": inp.job_id,
            "id": inp.job_id,
            "workspaceId": inp.workspace_id,
            "kind": inp.kind,
            "idempotencyKey": inp.idempotency_key,
            "status": "queued",
            "outboxConfirmed": use_tx,
            "progress": None,
            "resultRef": None,
            "lastErrorSanitized": None,
            "createdAt": now,
            "updatedAt": now,
            "completedAt": None,
        }
        if not use_tx:
            job_doc["pendingPayloadRef"] = inp.payload_ref
            job_doc["pendingQueueName"] = inp.queue_name
            job_doc["pendingMaxAttempts"] = inp.max_attempts

        outbox_doc: dict[str, Any] = {
            "_id": inp.outbox_id,
            "id": inp.outbox_id,
            "jobId": inp.job_id,
            "workspaceId": inp.workspace_id,
            "queueName": inp.queue_name,
            "jobType": inp.kind,
            "idempotencyKey": inp.idempotency_key,
            "payloadJson": inp.payload_ref,
            "status": "pending",
            "attempts": 0,
            "maxAttempts": inp.max_attempts,
            "nextAttemptAt": now,
            "leaseToken": None,
            "leaseExpiresAt": None,
            "lastErrorCode": None,
            "lastErrorSanitized": None,
            "dispatchedAt": None,
            "createdAt": now,
            "updatedAt": now,
        }

        if use_tx:
            with self._client.start_session() as session, session.start_transaction():
                try:
                    self._db["jobs"].insert_one(job_doc, session=session)
                    self._db["job_outbox"].insert_one(outbox_doc, session=session)
                    return CreateJobWithOutboxResult(
                        job=_to_job(job_doc), outbox=_to_outbox(outbox_doc), deduplicated=False
                    )
                except DuplicateKeyError:
                    existing_job = self._db["jobs"].find_one(
                        {"workspaceId": inp.workspace_id, "idempotencyKey": inp.idempotency_key},
                        session=session,
                    )
                    if existing_job is None:
                        raise RuntimeError("Deduplicated job not found.") from None
                    existing_obx = self._db["job_outbox"].find_one(
                        {"jobId": existing_job["id"]}, session=session
                    )
                    if existing_obx is None:
                        raise RuntimeError("Deduplicated job outbox record not found.") from None
                    return CreateJobWithOutboxResult(
                        job=_to_job(existing_job),
                        outbox=_to_outbox(existing_obx),
                        deduplicated=True,
                    )

        # Standalone MongoDB 3-step protocol (Rev. 5.3 Section E.2)
        try:
            self._db["jobs"].insert_one(job_doc)
        except DuplicateKeyError:
            existing_job = self._db["jobs"].find_one(
                {"workspaceId": inp.workspace_id, "idempotencyKey": inp.idempotency_key}
            )
            if existing_job is None:
                raise RuntimeError("Deduplicated job not found.") from None
            existing_obx = self._db["job_outbox"].find_one({"jobId": existing_job["id"]})
            if existing_obx is None:
                raise RuntimeError("Deduplicated job outbox record not found.") from None
            return CreateJobWithOutboxResult(
                job=_to_job(existing_job), outbox=_to_outbox(existing_obx), deduplicated=True
            )

        with contextlib.suppress(DuplicateKeyError):
            self._db["job_outbox"].insert_one(outbox_doc)
        self._db["jobs"].update_one(
            {"_id": inp.job_id},
            {
                "$set": {"outboxConfirmed": True, "updatedAt": datetime.now(UTC)},
                "$unset": {
                    "pendingPayloadRef": "",
                    "pendingQueueName": "",
                    "pendingMaxAttempts": "",
                },
            },
        )
        job_doc["outboxConfirmed"] = True
        return CreateJobWithOutboxResult(
            job=_to_job(job_doc), outbox=_to_outbox(outbox_doc), deduplicated=False
        )

    def reconcile_orphan_jobs(self, grace_seconds: int) -> int:
        cutoff = datetime.now(UTC) - timedelta(seconds=grace_seconds)
        orphans = list(
            self._db["jobs"]
            .find({"status": "queued", "outboxConfirmed": False, "createdAt": {"$lte": cutoff}})
            .limit(50)
        )
        repaired = 0
        for j in orphans:
            now = datetime.now(UTC)
            jid = str(j["id"])
            with contextlib.suppress(DuplicateKeyError):
                self._db["job_outbox"].insert_one(
                    {
                        "_id": f"reconciled_{jid}",
                        "id": f"reconciled_{jid}",
                        "jobId": jid,
                        "workspaceId": str(j["workspaceId"]),
                        "queueName": str(j.get("pendingQueueName") or "ai-jobs"),
                        "jobType": str(j["kind"]),
                        "idempotencyKey": str(j["idempotencyKey"]),
                        "payloadJson": j.get("pendingPayloadRef") or {},
                        "status": "pending",
                        "attempts": 0,
                        "maxAttempts": int(j.get("pendingMaxAttempts") or 10),
                        "nextAttemptAt": now,
                        "leaseToken": None,
                        "leaseExpiresAt": None,
                        "lastErrorCode": None,
                        "lastErrorSanitized": None,
                        "dispatchedAt": None,
                        "createdAt": now,
                        "updatedAt": now,
                    }
                )
            self._db["jobs"].update_one(
                {"_id": j["_id"]},
                {
                    "$set": {"outboxConfirmed": True, "updatedAt": now},
                    "$unset": {
                        "pendingPayloadRef": "",
                        "pendingQueueName": "",
                        "pendingMaxAttempts": "",
                    },
                },
            )
            repaired += 1
        return repaired

    def get_job_with_details(self, workspace_id: str, job_id: str) -> JobDetailsResult | None:
        job = self._db["jobs"].find_one({"workspaceId": workspace_id, "id": job_id})
        if job is None:
            return None
        obx = self._db["job_outbox"].find_one({"jobId": job_id})
        step_docs = list(self._db["job_steps"].find({"jobId": job_id}).sort("stepKey", 1))
        steps = [
            JobStepRecord(
                job_id=str(s["jobId"]),
                step_key=str(s["stepKey"]),
                status=s["status"],
                external_idempotency_key=s.get("externalIdempotencyKey"),
                attempt_count=int(s["attemptCount"]),
                output_ref=s.get("outputRef"),
                last_error_sanitized=s.get("lastErrorSanitized"),
                updated_at=s.get("updatedAt"),
            )
            for s in step_docs
        ]
        return JobDetailsResult(
            job=_to_job(job), outbox=_to_outbox(obx) if obx else None, steps=steps
        )

    def claim_job_for_worker(
        self, job_id: str
    ) -> Literal["claimed", "already_completed", "busy_or_missing"]:
        res = self._db["jobs"].find_one_and_update(
            {"id": job_id, "status": {"$in": ["queued", "failed"]}},
            {"$set": {"status": "running", "updatedAt": datetime.now(UTC)}},
            return_document=ReturnDocument.AFTER,
        )
        if res is not None:
            return "claimed"
        existing = self._db["jobs"].find_one({"id": job_id}, {"status": 1})
        if existing and existing.get("status") == "completed":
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
        now = datetime.now(UTC)
        set_doc: dict[str, Any] = {"status": status, "updatedAt": now}
        if progress is not None:
            set_doc["progress"] = progress
        if result_ref is not None:
            set_doc["resultRef"] = result_ref
        if last_error_sanitized is not None:
            set_doc["lastErrorSanitized"] = last_error_sanitized
        if status in ("completed", "failed", "cancelled"):
            set_doc["completedAt"] = now
        self._db["jobs"].update_one({"id": job_id}, {"$set": set_doc})

    def claim_pending_outbox_batch(
        self, batch_size: int, lease_token: str, lease_ms: int
    ) -> list[JobOutboxRecord]:
        claimed: list[JobOutboxRecord] = []
        for _ in range(batch_size):
            now = datetime.now(UTC)
            doc = self._db["job_outbox"].find_one_and_update(
                {
                    "$or": [
                        {"status": "pending", "nextAttemptAt": {"$lte": now}},
                        {"status": "leased", "leaseExpiresAt": {"$lte": now}},
                    ]
                },
                {
                    "$set": {
                        "status": "leased",
                        "leaseToken": lease_token,
                        "leaseExpiresAt": now + timedelta(milliseconds=lease_ms),
                        "updatedAt": now,
                    }
                },
                sort=[("nextAttemptAt", 1)],
                return_document=ReturnDocument.AFTER,
            )
            if doc is None:
                break
            claimed.append(_to_outbox(doc))
        return claimed

    def mark_outbox_dispatched(self, outbox_id: str, lease_token: str) -> None:
        now = datetime.now(UTC)
        self._db["job_outbox"].update_one(
            {"id": outbox_id, "leaseToken": lease_token},
            {
                "$set": {
                    "status": "dispatched",
                    "dispatchedAt": now,
                    "leaseToken": None,
                    "leaseExpiresAt": None,
                    "updatedAt": now,
                }
            },
        )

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
        self._db["job_outbox"].update_one(
            {"id": outbox_id, "leaseToken": lease_token},
            {
                "$set": {
                    "status": "failed_terminal" if terminal else "pending",
                    "attempts": attempts,
                    "nextAttemptAt": next_attempt_at,
                    "leaseToken": None,
                    "leaseExpiresAt": None,
                    "lastErrorCode": error_code,
                    "lastErrorSanitized": error_sanitized,
                    "updatedAt": datetime.now(UTC),
                }
            },
        )

    def get_outbox_lag_count(self) -> int:
        return int(
            self._db["job_outbox"].count_documents({"status": {"$in": ["pending", "leased"]}})
        )

    def get_job_step(self, job_id: str, step_key: str) -> JobStepRecord | None:
        doc = self._db["job_steps"].find_one({"jobId": job_id, "stepKey": step_key})
        if doc is None:
            return None
        return JobStepRecord(
            job_id=str(doc["jobId"]),
            step_key=str(doc["stepKey"]),
            status=doc["status"],
            external_idempotency_key=doc.get("externalIdempotencyKey"),
            attempt_count=int(doc["attemptCount"]),
            output_ref=doc.get("outputRef"),
            last_error_sanitized=doc.get("lastErrorSanitized"),
            updated_at=doc.get("updatedAt"),
        )

    def upsert_job_step(self, step: JobStepRecord) -> None:
        self._db["job_steps"].update_one(
            {"jobId": step.job_id, "stepKey": step.step_key},
            {
                "$set": {
                    "jobId": step.job_id,
                    "stepKey": step.step_key,
                    "status": step.status,
                    "externalIdempotencyKey": step.external_idempotency_key,
                    "attemptCount": step.attempt_count,
                    "outputRef": step.output_ref,
                    "lastErrorSanitized": step.last_error_sanitized,
                    "updatedAt": datetime.now(UTC),
                }
            },
            upsert=True,
        )

    def create_document(self, doc: DocumentRecord) -> DocumentRecord:
        now = datetime.now(UTC)
        res = self._db["documents"].find_one_and_update(
            {"workspaceId": doc.workspace_id, "contentHash": doc.content_hash},
            {
                "$set": {"updatedAt": now},
                "$setOnInsert": {
                    "_id": doc.id,
                    "id": doc.id,
                    "workspaceId": doc.workspace_id,
                    "title": doc.title,
                    "mimeType": doc.mime_type,
                    "sizeBytes": doc.size_bytes,
                    "contentHash": doc.content_hash,
                    "storageKey": doc.storage_key,
                    "status": doc.status,
                    "createdAt": now,
                },
            },
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        if res is None:
            raise RuntimeError("Failed to create document record.")
        return DocumentRecord(
            id=str(res["id"]),
            workspace_id=str(res["workspaceId"]),
            title=str(res["title"]),
            mime_type=str(res["mimeType"]),
            size_bytes=int(res["sizeBytes"]),
            content_hash=str(res["contentHash"]),
            storage_key=str(res["storageKey"]),
            status=str(res["status"]),
            created_at=res.get("createdAt"),
            updated_at=res.get("updatedAt"),
        )

    def get_document(self, workspace_id: str, document_id: str) -> DocumentRecord | None:
        r = self._db["documents"].find_one({"workspaceId": workspace_id, "id": document_id})
        if r is None:
            return None
        return DocumentRecord(
            id=str(r["id"]),
            workspace_id=str(r["workspaceId"]),
            title=str(r["title"]),
            mime_type=str(r["mimeType"]),
            size_bytes=int(r["sizeBytes"]),
            content_hash=str(r["contentHash"]),
            storage_key=str(r["storageKey"]),
            status=str(r["status"]),
            created_at=r.get("createdAt"),
            updated_at=r.get("updatedAt"),
        )

    def delete_document_cascade(self, workspace_id: str, document_id: str) -> str | None:
        doc = self._db["documents"].find_one_and_delete(
            {"workspaceId": workspace_id, "id": document_id}
        )
        self._db["document_chunks"].delete_many(
            {"workspaceId": workspace_id, "documentId": document_id}
        )
        return str(doc["storageKey"]) if doc and isinstance(doc.get("storageKey"), str) else None

    def save_document_chunks(self, chunks: list[DocumentChunkRecord]) -> None:
        for c in chunks:
            self._db["document_chunks"].update_one(
                {
                    "workspaceId": c.workspace_id,
                    "documentId": c.document_id,
                    "chunkIndex": c.chunk_index,
                },
                {
                    "$set": {
                        "_id": c.id,
                        "id": c.id,
                        "workspaceId": c.workspace_id,
                        "documentId": c.document_id,
                        "chunkIndex": c.chunk_index,
                        "content": c.content,
                        "metadata": c.metadata,
                    }
                },
                upsert=True,
            )

    def list_document_chunks(
        self, workspace_id: str, document_id: str | None = None
    ) -> list[DocumentChunkRecord]:
        filt: dict[str, Any] = {"workspaceId": workspace_id}
        if document_id:
            filt["documentId"] = document_id
        docs = self._db["document_chunks"].find(filt).sort([("documentId", 1), ("chunkIndex", 1)])
        return [
            DocumentChunkRecord(
                id=str(d["id"]),
                workspace_id=str(d["workspaceId"]),
                document_id=str(d["documentId"]),
                chunk_index=int(d["chunkIndex"]),
                content=str(d["content"]),
                metadata=d.get("metadata") or {},
            )
            for d in docs
        ]

    def ensure_conversation(self, conv: ConversationRecord) -> None:
        now = datetime.now(UTC)
        self._db["conversations"].update_one(
            {"_id": conv.id},
            {
                "$setOnInsert": {
                    "id": conv.id,
                    "workspaceId": conv.workspace_id,
                    "userId": conv.user_id,
                    "title": conv.title,
                    "createdAt": now,
                    "updatedAt": now,
                }
            },
            upsert=True,
        )

    def append_message(self, msg: MessageRecord) -> MessageRecord:
        now = datetime.now(UTC)
        self._db["messages"].insert_one(
            {
                "_id": msg.id,
                "id": msg.id,
                "workspaceId": msg.workspace_id,
                "conversationId": msg.conversation_id,
                "role": msg.role,
                "content": msg.content,
                "provider": msg.provider,
                "model": msg.model,
                "createdAt": now,
            }
        )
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
        docs = (
            self._db["messages"]
            .find({"workspaceId": workspace_id, "conversationId": conversation_id})
            .sort("createdAt", 1)
        )
        return [
            MessageRecord(
                id=str(d["id"]),
                workspace_id=str(d["workspaceId"]),
                conversation_id=str(d["conversationId"]),
                role=d["role"],
                content=str(d["content"]),
                provider=d.get("provider"),
                model=d.get("model"),
                created_at=d.get("createdAt"),
            )
            for d in docs
        ]

    def record_usage(self, event: UsageEventRecord) -> None:
        self._db["usage_events"].insert_one(
            {
                "_id": event.id,
                "id": event.id,
                "workspaceId": event.workspace_id,
                "userId": event.user_id,
                "requestId": event.request_id,
                "provider": event.provider,
                "model": event.model,
                "operation": event.operation,
                "credentialSource": event.credential_source,
                "inputTokens": event.input_tokens,
                "outputTokens": event.output_tokens,
                "totalTokens": event.total_tokens,
                "latencyMs": event.latency_ms,
                "createdAt": datetime.now(UTC),
            }
        )

    def purge_workspace_operational_data(self, workspace_id: str) -> list[str]:
        docs = list(self._db["documents"].find({"workspaceId": workspace_id}, {"storageKey": 1}))
        keys = [str(d["storageKey"]) for d in docs]
        for coll in (
            "documents",
            "document_chunks",
            "conversations",
            "messages",
            "jobs",
            "job_outbox",
            "model_settings",
            "usage_events",
        ):
            self._db[coll].delete_many({"workspaceId": workspace_id})
        self._db["provider_credentials"].update_many(
            {"workspaceId": workspace_id},
            {
                "$set": {
                    "status": "deleted",
                    "deletedAt": datetime.now(UTC),
                    "updatedAt": datetime.now(UTC),
                },
                "$inc": {"credentialVersion": 1},
                "$unset": {
                    "keyHint": "",
                    "ciphertext": "",
                    "dataIv": "",
                    "dataAuthTag": "",
                    "wrappedDek": "",
                    "wrapIv": "",
                    "wrapAuthTag": "",
                    "kemCiphertext": "",
                },
            },
        )
        return keys

    def cleanup_expired_records(self, now: datetime) -> dict[str, int]:
        n = self._db["s2s_replay_nonces"].delete_many({"expiresAt": {"$lt": now}}).deleted_count
        o = (
            self._db["job_outbox"]
            .delete_many(
                {
                    "$or": [
                        {
                            "status": "dispatched",
                            "dispatchedAt": {"$lt": now - timedelta(days=7)},
                        },
                        {
                            "status": "failed_terminal",
                            "updatedAt": {"$lt": now - timedelta(days=30)},
                        },
                    ]
                }
            )
            .deleted_count
        )
        j = (
            self._db["jobs"]
            .delete_many(
                {
                    "status": {"$in": ["completed", "failed", "cancelled"]},
                    "completedAt": {"$lt": now - timedelta(days=30)},
                }
            )
            .deleted_count
        )
        return {"noncesDeleted": n, "outboxDeleted": o, "jobsDeleted": j}
