"""Comprehensive Phase 4 tests for Python AI service (unit, security, wire-level, parity)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import socket
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn

from ai_service.app import AiAppDeps, build_ai_app
from ai_service.contracts import (
    AiPermissions,
    S2sHeaders,
    WorkspaceRole,
    build_s2s_canonical_bytes,
    validate_raw_request_target,
)
from ai_service.crypto import (
    AwsKmsMlKemKeyProvider,
    ByokCredentialCache,
    ByokCryptoError,
    LocalFileMlKemKeyProvider,
    decrypt_credential_envelope,
    encrypt_credential_envelope,
    generate_local_keypair_record,
    resolve_byok_or_app_key,
)
from ai_service.db.ports import (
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
    VectorIndexRecord,
    VectorMatch,
)
from ai_service.ingestion import chunk_document_text, validate_upload_metadata
from ai_service.jobs import (
    AmbiguousStepOutcomeError,
    assert_no_secrets_in_job_payload,
    create_celery_app,
    run_idempotent_step,
    run_outbox_dispatch_tick,
)
from ai_service.providers import assert_provider_capability, discover_provider_models
from ai_service.security import AiServiceError, S2sKeyRing, verify_s2s_request
from ai_service.settings import load_migration_settings, load_runtime_settings
from ai_service.storage import LocalDocumentStorage


def _make_keyring_json(
    entries: list[tuple[str, int, bytes, str]],
) -> str:
    return json.dumps(
        {
            "format": "cws-s2s-keys-v1",
            "keys": [
                {
                    "keyId": kid,
                    "keyVersion": ver,
                    "secretBase64": base64.b64encode(sec).decode("ascii"),
                    "status": st,
                }
                for kid, ver, sec, st in entries
            ],
        }
    )


def _sign_headers(
    *,
    key_id: str,
    key_version: int,
    secret: bytes,
    method: str,
    raw_target: str,
    raw_body: bytes = b"",
    timestamp: str | None = None,
    nonce: str | None = None,
    request_id: str | None = None,
    user_id: str = "usr_alice",
    workspace_id: str = "ws_user_usr_alice",
    workspace_role: WorkspaceRole = "WORKSPACE_ADMIN",
    permissions: list[str] | None = None,
) -> dict[str, str]:
    ts = timestamp or str(int(time.time()))
    nc = nonce or f"nonce_{os.urandom(16).hex()}"
    rid = request_id or str(uuid.uuid4())
    perms = (
        permissions
        if permissions is not None
        else [AiPermissions.CREDENTIALS_MANAGE, AiPermissions.DATA_DELETE]
    )
    body_hash = hashlib.sha256(raw_body).hexdigest()
    canonical = build_s2s_canonical_bytes(
        key_id=key_id,
        key_version=key_version,
        method=method,
        raw_request_target=raw_target,
        body_sha256_hex=body_hash,
        timestamp=ts,
        nonce=nc,
        request_id=rid,
        user_id=user_id,
        workspace_id=workspace_id,
        workspace_role=workspace_role,
        permissions=perms,
    )
    sig = hmac.new(secret, canonical, hashlib.sha256).hexdigest()
    return {
        S2sHeaders.KEY_ID: key_id,
        S2sHeaders.KEY_VERSION: str(key_version),
        S2sHeaders.TIMESTAMP: ts,
        S2sHeaders.NONCE: nc,
        S2sHeaders.REQUEST_ID: rid,
        S2sHeaders.USER_ID: user_id,
        S2sHeaders.WORKSPACE_ID: workspace_id,
        S2sHeaders.WORKSPACE_ROLE: workspace_role,
        S2sHeaders.WORKSPACE_PERMISSIONS: ",".join(perms),
        S2sHeaders.SIGNATURE: sig,
    }


class InMemoryOperationalDb:
    kind = "postgres"

    def __init__(self) -> None:
        self.nonces: set[str] = set()
        self.creds: dict[str, StoredCredentialRow] = {}
        self.settings: dict[str, ModelSettingsRecord] = {}
        self.jobs: dict[str, JobRecord] = {}
        self.outbox: dict[str, JobOutboxRecord] = {}
        self.steps: dict[str, JobStepRecord] = {}
        self.docs: dict[str, DocumentRecord] = {}
        self.fail_next_nonce = False
        self.fail_next_cred_meta = False

    def health_check(self) -> None:
        pass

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
        del request_id, accepted_at, expires_at
        if self.fail_next_nonce:
            raise RuntimeError("db down")
        slot = f"{key_id}:{key_version}:{nonce}"
        if slot in self.nonces:
            return False
        self.nonces.add(slot)
        return True

    def get_authoritative_credential_meta(self, workspace_id: str, provider: Any) -> Any:
        if self.fail_next_cred_meta:
            raise RuntimeError("db down")
        row = self.creds.get(f"{workspace_id}:{provider}")
        return row.meta if row else None

    def get_credential_row(self, workspace_id: str, provider: Any) -> StoredCredentialRow | None:
        return self.creds.get(f"{workspace_id}:{provider}")

    def list_credential_rows(self, workspace_id: str) -> list[StoredCredentialRow]:
        return [r for r in self.creds.values() if r.meta.workspace_id == workspace_id]

    def upsert_credential_envelope(
        self,
        *,
        envelope: Any,
        key_hint: str,
        created_by_user_id: str,
        status: Any = "active",
    ) -> StoredCredentialRow:
        from ai_service.crypto import AuthoritativeCredentialMeta

        del created_by_user_id
        k = f"{envelope.workspace_id}:{envelope.provider}"
        existing = self.creds.get(k)
        ver = (existing.meta.credential_version if existing else 0) + 1
        row = StoredCredentialRow(
            meta=AuthoritativeCredentialMeta(
                id=envelope.credential_id,
                workspace_id=envelope.workspace_id,
                provider=envelope.provider,
                status=status,
                credential_version=ver,
                kem_key_version=envelope.kem_key_version,
            ),
            key_hint=key_hint,
            kem_key_id=envelope.kem_key_id,
            validated_at=datetime.now(UTC),
            revoked_at=None,
            deleted_at=None,
            envelope=envelope,
        )
        self.creds[k] = row
        return row

    def tombstone_credential(
        self, workspace_id: str, provider: Any, next_status: Any
    ) -> StoredCredentialRow | None:
        from ai_service.crypto import AuthoritativeCredentialMeta

        k = f"{workspace_id}:{provider}"
        existing = self.creds.get(k)
        if not existing:
            return None
        now = datetime.now(UTC)
        updated = StoredCredentialRow(
            meta=AuthoritativeCredentialMeta(
                id=existing.meta.id,
                workspace_id=existing.meta.workspace_id,
                provider=existing.meta.provider,
                status=next_status,
                credential_version=existing.meta.credential_version + 1,
                kem_key_version=existing.meta.kem_key_version,
            ),
            key_hint=None if next_status == "deleted" else existing.key_hint,
            kem_key_id=existing.kem_key_id,
            validated_at=existing.validated_at,
            revoked_at=now if next_status == "revoked" else existing.revoked_at,
            deleted_at=now if next_status == "deleted" else existing.deleted_at,
            envelope=None if next_status == "deleted" else existing.envelope,
        )
        self.creds[k] = updated
        return updated

    def get_model_settings(self, workspace_id: str) -> ModelSettingsRecord | None:
        return self.settings.get(workspace_id)

    def upsert_model_settings(self, settings: ModelSettingsRecord) -> ModelSettingsRecord:
        self.settings[settings.workspace_id] = settings
        return settings

    def create_job_with_outbox(self, inp: CreateJobWithOutboxInput) -> CreateJobWithOutboxResult:
        now = datetime.now(UTC)
        for j in self.jobs.values():
            if j.workspace_id == inp.workspace_id and j.idempotency_key == inp.idempotency_key:
                obx = next(o for o in self.outbox.values() if o.job_id == j.id)
                return CreateJobWithOutboxResult(job=j, outbox=obx, deduplicated=True)
        job = JobRecord(
            id=inp.job_id,
            workspace_id=inp.workspace_id,
            kind=inp.kind,
            idempotency_key=inp.idempotency_key,
            status="queued",
            outbox_confirmed=True,
            progress=None,
            result_ref=None,
            last_error_sanitized=None,
            created_at=now,
            updated_at=now,
            completed_at=None,
        )
        obx = JobOutboxRecord(
            id=inp.outbox_id,
            job_id=inp.job_id,
            workspace_id=inp.workspace_id,
            queue_name=inp.queue_name,
            job_type=inp.kind,
            idempotency_key=inp.idempotency_key,
            payload_json=inp.payload_ref,
            status="pending",
            attempts=0,
            max_attempts=inp.max_attempts,
            next_attempt_at=now,
            lease_token=None,
            lease_expires_at=None,
            last_error_code=None,
            last_error_sanitized=None,
            dispatched_at=None,
            created_at=now,
            updated_at=now,
        )
        self.jobs[job.id] = job
        self.outbox[obx.id] = obx
        return CreateJobWithOutboxResult(job=job, outbox=obx, deduplicated=False)

    def get_job_with_details(self, workspace_id: str, job_id: str) -> JobDetailsResult | None:
        job = self.jobs.get(job_id)
        if not job or job.workspace_id != workspace_id:
            return None
        obx = next((o for o in self.outbox.values() if o.job_id == job_id), None)
        steps = [s for s in self.steps.values() if s.job_id == job_id]
        return JobDetailsResult(job=job, outbox=obx, steps=steps)

    def claim_job_for_worker(self, job_id: str) -> Any:
        job = self.jobs.get(job_id)
        if not job:
            return "busy_or_missing"
        if job.status == "completed":
            return "already_completed"
        if job.status in ("queued", "failed"):
            self.jobs[job_id] = JobRecord(**{**job.__dict__, "status": "running"})
            return "claimed"
        return "busy_or_missing"

    def update_job_status(self, **kwargs: Any) -> None:
        job = self.jobs.get(kwargs["job_id"])
        if job:
            self.jobs[job.id] = JobRecord(**{**job.__dict__, "status": kwargs["status"]})

    def claim_pending_outbox_batch(
        self, batch_size: int, lease_token: str, lease_ms: int
    ) -> list[JobOutboxRecord]:
        now = datetime.now(UTC)
        claimed: list[JobOutboxRecord] = []
        for oid, row in list(self.outbox.items()):
            if len(claimed) >= batch_size:
                break
            if (row.status == "pending" and row.next_attempt_at <= now) or (
                row.status == "leased" and (row.lease_expires_at is None or row.lease_expires_at <= now)
            ):
                updated = JobOutboxRecord(
                    **{
                        **row.__dict__,
                        "status": "leased",
                        "lease_token": lease_token,
                        "lease_expires_at": now + timedelta(milliseconds=lease_ms),
                    }
                )
                self.outbox[oid] = updated
                claimed.append(updated)
        return claimed

    def mark_outbox_dispatched(self, outbox_id: str, lease_token: str) -> None:
        row = self.outbox.get(outbox_id)
        if row and row.lease_token == lease_token:
            self.outbox[outbox_id] = JobOutboxRecord(
                **{
                    **row.__dict__,
                    "status": "dispatched",
                    "dispatched_at": datetime.now(UTC),
                    "lease_token": None,
                }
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
        row = self.outbox.get(outbox_id)
        if row and row.lease_token == lease_token:
            self.outbox[outbox_id] = JobOutboxRecord(
                **{
                    **row.__dict__,
                    "status": "failed_terminal" if terminal else "pending",
                    "attempts": attempts,
                    "next_attempt_at": next_attempt_at,
                    "lease_token": None,
                    "last_error_code": error_code,
                    "last_error_sanitized": error_sanitized,
                }
            )

    def reconcile_orphan_jobs(self, grace_seconds: int) -> int:
        del grace_seconds
        return 0

    def get_outbox_lag_count(self) -> int:
        return sum(1 for o in self.outbox.values() if o.status in ("pending", "leased"))

    def get_job_step(self, job_id: str, step_key: str) -> JobStepRecord | None:
        return self.steps.get(f"{job_id}:{step_key}")

    def upsert_job_step(self, step: JobStepRecord) -> None:
        self.steps[f"{step.job_id}:{step.step_key}"] = step

    def create_document(self, doc: DocumentRecord) -> DocumentRecord:
        self.docs[doc.id] = doc
        return doc

    def get_document(self, workspace_id: str, document_id: str) -> DocumentRecord | None:
        d = self.docs.get(document_id)
        return d if d and d.workspace_id == workspace_id else None

    def delete_document_cascade(self, workspace_id: str, document_id: str) -> str | None:
        d = self.docs.pop(document_id, None)
        return d.storage_key if d and d.workspace_id == workspace_id else None

    def save_document_chunks(self, chunks: list[DocumentChunkRecord]) -> None:
        del chunks

    def list_document_chunks(
        self, workspace_id: str, document_id: str | None = None
    ) -> list[DocumentChunkRecord]:
        del workspace_id, document_id
        return []

    def ensure_conversation(self, conv: Any) -> None:
        del conv

    def append_message(self, msg: MessageRecord) -> MessageRecord:
        return msg

    def list_messages(self, workspace_id: str, conversation_id: str) -> list[MessageRecord]:
        del workspace_id, conversation_id
        return []

    def record_usage(self, event: UsageEventRecord) -> None:
        del event

    def purge_workspace_operational_data(self, workspace_id: str) -> list[str]:
        del workspace_id
        return []

    def cleanup_expired_records(self, now: datetime) -> dict[str, int]:
        del now
        return {"noncesDeleted": 0, "outboxDeleted": 0, "jobsDeleted": 0}


class InMemoryVectorDb:
    kind = "postgres"

    def __init__(self) -> None:
        self.indexes: dict[str, VectorIndexRecord] = {}

    def health_check(self) -> None:
        pass

    def close(self) -> None:
        pass

    def list_indexes(self) -> list[VectorIndexRecord]:
        return list(self.indexes.values())

    def get_index(self, index_id: str) -> VectorIndexRecord | None:
        return self.indexes.get(index_id)

    def create_index(self, inp: VectorIndexRecord) -> VectorIndexRecord:
        self.indexes[inp.id] = inp
        return inp

    def activate_index(self, index_id: str) -> VectorIndexRecord:
        rec = self.indexes[index_id]
        updated = VectorIndexRecord(**{**rec.__dict__, "status": "active"})
        self.indexes[index_id] = updated
        return updated

    def upsert_embeddings(self, **kwargs: Any) -> None:
        del kwargs

    def search(self, **kwargs: Any) -> list[VectorMatch]:
        del kwargs
        return []

    def delete_by_document(self, workspace_id: str, document_id: str) -> None:
        del workspace_id, document_id

    def delete_by_workspace(self, workspace_id: str) -> None:
        del workspace_id


def _raw_http_call(
    port: int, method: str, raw_target: str, headers: dict[str, str], body: bytes = b""
) -> tuple[int, dict[str, str], bytes]:
    with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
        hdr_lines = [f"{method} {raw_target} HTTP/1.1", f"Host: 127.0.0.1:{port}", "Connection: close"]
        for k, v in headers.items():
            hdr_lines.append(f"{k}: {v}")
        if body:
            hdr_lines.append("Content-Type: application/json")
            hdr_lines.append(f"Content-Length: {len(body)}")
        req_bytes = ("\r\n".join(hdr_lines) + "\r\n\r\n").encode("latin-1") + body
        sock.sendall(req_bytes)
        chunks: list[bytes] = []
        while True:
            data = sock.recv(65536)
            if not data:
                break
            chunks.append(data)
    raw = b"".join(chunks)
    head, _, resp_body = raw.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    status_code = int(lines[0].split(" ")[1])
    resp_headers: dict[str, str] = {}
    for line in lines[1:]:
        k, _, v = line.partition(":")
        resp_headers[k.strip().lower()] = v.strip()
    return status_code, resp_headers, resp_body


def test_canonical_s2s_golden_vectors() -> None:
    vec_env = os.environ.get("S2S_VECTORS_PATH")
    here = Path(__file__).resolve()
    candidates = [
        Path(vec_env) if vec_env else Path("/nonexistent"),
        here.parents[1] / "contracts" / "s2s-vectors.json",
    ]
    if len(here.parents) > 4:
        candidates.append(
            here.parents[4]
            / "integrations"
            / "ai-contracts"
            / "packages"
            / "ai-contracts"
            / "s2s-vectors.json"
        )
    vec_path = next((p for p in candidates if p.exists()), None)
    assert vec_path is not None, f"s2s-vectors.json not found in {candidates}"
    data = json.loads(vec_path.read_text(encoding="utf-8"))
    secret = base64.b64decode(data["testSecretBase64"])

    for v in data["validVectors"]:
        inp = v["input"]
        exp = v["expected"]
        raw_body = inp["rawBody"].encode("utf-8")
        body_hash = hashlib.sha256(raw_body).hexdigest()
        assert body_hash == exp["bodySha256Hex"], v["id"]
        canonical = build_s2s_canonical_bytes(
            key_id=inp["keyId"],
            key_version=inp["keyVersion"],
            method=inp["method"],
            raw_request_target=inp["rawRequestTarget"],
            body_sha256_hex=body_hash,
            timestamp=inp["timestamp"],
            nonce=inp["nonce"],
            request_id=inp["requestId"],
            user_id=inp["userId"],
            workspace_id=inp["workspaceId"],
            workspace_role=inp["workspaceRole"],
            permissions=inp["permissions"],
        )
        assert canonical.hex() == exp["canonicalHex"], v["id"]
        sig = hmac.new(secret, canonical, hashlib.sha256).hexdigest()
        assert sig == exp["signatureHex"], v["id"]

    for bad in data["rejectedRequestTargets"]:
        res = validate_raw_request_target(bad["target"])
        assert not res.valid, f"Expected rejection for {bad['target']} ({bad['reason']})"


def test_settings_runtime_vs_migration_isolation() -> None:
    kr = _make_keyring_json([("k1", 1, os.urandom(32), "active")])
    rt = load_runtime_settings(
        {
            "AI_ENV": "development",
            "AI_OPERATIONAL_DATABASE_URL": "postgresql://ai_op_runtime:pw@localhost:5432/app",
            "AI_VECTOR_DATABASE_URL": "postgresql://ai_vec_runtime:pw@localhost:5432/app",
            "AI_REDIS_URL": "redis://127.0.0.1:6380",
            "AI_INSTALLATION_ID": "inst_test",
            "AI_S2S_KEYS_JSON": kr,
        }
    )
    assert "ai_op_runtime" in rt.operational_db_url
    with pytest.raises(ValueError, match="Migration-only credentials"):
        load_runtime_settings(
            {
                "AI_ENV": "production",
                "AI_OPERATIONAL_DATABASE_URL": "postgresql://ai_op_runtime:pw@db/app",
                "AI_VECTOR_DATABASE_URL": "postgresql://ai_vec_runtime:pw@db/app",
                "AI_OPERATIONAL_MIGRATION_URL": "postgresql://ai_op_migrator:pw@db/app",
                "AI_REDIS_URL": "redis://ai-redis:6379",
                "AI_INSTALLATION_ID": "inst_test",
                "AI_S2S_KEYS_JSON": kr,
            }
        )
    with pytest.raises(ValueError, match="AI_OPERATIONAL_MIGRATION_URL"):
        load_migration_settings({})


def test_s2s_keyring_lifecycle_and_fail_closed() -> None:
    with pytest.raises(ValueError, match="at least 32 bytes"):
        S2sKeyRing(_make_keyring_json([("short", 1, os.urandom(16), "active")]))
    with pytest.raises(ValueError, match="placeholder"):
        S2sKeyRing(
            json.dumps(
                {
                    "format": "cws-s2s-keys-v1",
                    "keys": [
                        {
                            "keyId": "bad",
                            "keyVersion": 1,
                            "secretBase64": "replace-with-32-byte-secret-please-1234567890",
                            "status": "active",
                        }
                    ],
                }
            )
        )

    retired_sec = os.urandom(32)
    old_sec = os.urandom(32)
    new_sec = os.urandom(32)
    ring = S2sKeyRing(
        _make_keyring_json(
            [
                ("s2s", 1, retired_sec, "retired"),
                ("s2s", 2, old_sec, "verify_only"),
                ("s2s", 3, new_sec, "active"),
            ]
        )
    )
    db = InMemoryOperationalDb()

    h_old = _sign_headers(
        key_id="s2s", key_version=2, secret=old_sec, method="GET", raw_target="/v1/models?a=&a=1"
    )
    ctx = verify_s2s_request(
        method="GET",
        raw_request_target=b"/v1/models?a=&a=1",
        raw_body=b"",
        headers=h_old,
        protocol="https",
        require_https=True,
        key_ring=ring,
        replay_store=db,
        max_skew_seconds=60,
        replay_retention_seconds=240,
    )
    assert ctx.key_version == 2

    with pytest.raises(AiServiceError) as exc_replay:
        verify_s2s_request(
            method="GET",
            raw_request_target=b"/v1/models?a=&a=1",
            raw_body=b"",
            headers=h_old,
            protocol="https",
            require_https=True,
            key_ring=ring,
            replay_store=db,
            max_skew_seconds=60,
            replay_retention_seconds=240,
        )
    assert exc_replay.value.status_code == 401 and exc_replay.value.code == "REPLAY_DETECTED"

    h_ret = _sign_headers(
        key_id="s2s", key_version=1, secret=retired_sec, method="GET", raw_target="/v1/models"
    )
    with pytest.raises(AiServiceError) as exc_ret:
        verify_s2s_request(
            method="GET",
            raw_request_target=b"/v1/models",
            raw_body=b"",
            headers=h_ret,
            protocol="https",
            require_https=True,
            key_ring=ring,
            replay_store=db,
            max_skew_seconds=60,
            replay_retention_seconds=240,
        )
    assert exc_ret.value.status_code == 401 and exc_ret.value.code == "UNKNOWN_S2S_KEY"

    db.fail_next_nonce = True
    h_new = _sign_headers(
        key_id="s2s", key_version=3, secret=new_sec, method="GET", raw_target="/v1/models"
    )
    with pytest.raises(AiServiceError) as exc_db:
        verify_s2s_request(
            method="GET",
            raw_request_target=b"/v1/models",
            raw_body=b"",
            headers=h_new,
            protocol="https",
            require_https=True,
            key_ring=ring,
            replay_store=db,
            max_skew_seconds=60,
            replay_retention_seconds=240,
        )
    assert exc_db.value.status_code == 503 and exc_db.value.code == "SERVICE_UNAVAILABLE"

    db.fail_next_nonce = False
    with pytest.raises(AiServiceError) as exc_http:
        verify_s2s_request(
            method="GET",
            raw_request_target=b"/v1/models",
            raw_body=b"",
            headers=h_new,
            protocol="http",
            require_https=True,
            key_ring=ring,
            replay_store=db,
            max_skew_seconds=60,
            replay_retention_seconds=240,
        )
    assert exc_http.value.status_code == 401


def test_uvicorn_raw_wire_bytes_permissions_byok_and_sse(tmp_path: Path) -> None:
    kp_path = tmp_path / "k1.json"
    kp_path.write_text(json.dumps(generate_local_keypair_record("local-k1", 1)), encoding="utf-8")
    os.chmod(kp_path, 0o600)

    secret = os.urandom(32)
    db = InMemoryOperationalDb()
    vec_db = InMemoryVectorDb()
    app = build_ai_app(
        AiAppDeps(
            installation_id="inst_01",
            enabled_providers=("openai", "anthropic"),
            default_provider="openai",
            max_upload_bytes=1024 * 1024,
            allow_app_key_fallback=False,
            app_provider_keys={},
            require_https=False,
            s2s_key_ring=S2sKeyRing(_make_keyring_json([("k1", 1, secret, "active")])),
            s2s_max_skew_seconds=60,
            s2s_replay_retention_seconds=240,
            operational_db=db,
            vector_db=vec_db,
            storage=LocalDocumentStorage(tmp_path / "storage"),
            key_provider=LocalFileMlKemKeyProvider(
                key_files=[kp_path],
                active_key_id="local-k1",
                active_key_version=1,
                is_production=False,
            ),
            byok_cache=ByokCredentialCache(ttl_seconds=60.0, max_entries=500),
            on_chat_completion=lambda _p: {"content": "hello from python"},
        )
    )

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    try:
        for _ in range(50):
            try:
                st, _, _ = _raw_http_call(port, "GET", "/v1/health/live", {})
                if st == 200:
                    break
            except OSError:
                time.sleep(0.05)

        # 1. Ordinary encoded dot (/file%2ejson) preserved verbatim over wire
        dot_target = "/v1/documents/file%2ejson"
        st, _, _ = _raw_http_call(
            port,
            "GET",
            dot_target,
            _sign_headers(
                key_id="k1", key_version=1, secret=secret, method="GET", raw_target=dot_target, permissions=[]
            ),
        )
        assert st == 404

        # 2. Mixed-case encoded dot segment rejected BEFORE routing
        st, _, body = _raw_http_call(port, "GET", "/v1/%2e%2E/secrets", {})
        assert st == 400
        assert json.loads(body)["error"]["code"] == "INVALID_REQUEST_TARGET"

        # 3. GET /v1/credentials requires ai.credentials.manage (NO browser CSRF needed)
        st, _, body = _raw_http_call(
            port,
            "GET",
            "/v1/credentials",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="GET",
                raw_target="/v1/credentials",
                permissions=[AiPermissions.DATA_DELETE],
            ),
        )
        assert st == 403 and json.loads(body)["error"]["code"] == "FORBIDDEN"

        # 4. PUT -> DELETE tombstone never leaks plaintext
        put_body = json.dumps({"apiKey": "sk-super-secret-value-1234"}).encode("utf-8")
        st, _, body = _raw_http_call(
            port,
            "PUT",
            "/v1/credentials/openai",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="PUT",
                raw_target="/v1/credentials/openai",
                raw_body=put_body,
                permissions=[AiPermissions.CREDENTIALS_MANAGE],
            ),
            put_body,
        )
        assert st == 200
        assert b"sk-super-secret" not in body
        assert json.loads(body)["credentialVersion"] == 1

        st, _, body = _raw_http_call(
            port,
            "DELETE",
            "/v1/credentials/openai",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="DELETE",
                raw_target="/v1/credentials/openai",
                permissions=[AiPermissions.CREDENTIALS_MANAGE],
            ),
        )
        assert st == 200
        parsed_del = json.loads(body)
        assert parsed_del["status"] == "deleted" and parsed_del["credentialVersion"] == 2

        # 5. Split permission: ai.credentials.manage cannot purge workspace data
        st, _, _ = _raw_http_call(
            port,
            "DELETE",
            "/v1/workspaces/ws_user_usr_alice/data",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="DELETE",
                raw_target="/v1/workspaces/ws_user_usr_alice/data",
                permissions=[AiPermissions.CREDENTIALS_MANAGE],
            ),
        )
        assert st == 403

        st, _, body = _raw_http_call(
            port,
            "DELETE",
            "/v1/workspaces/ws_user_usr_alice/data",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="DELETE",
                raw_target="/v1/workspaces/ws_user_usr_alice/data",
                permissions=[AiPermissions.DATA_DELETE],
            ),
        )
        assert st == 202 and json.loads(body)["status"] == "queued"

        # 6. SSE /v1/chat/stream works after credential re-activation (zero buffering error)
        put_body2 = json.dumps({"apiKey": "sk-reactivated-key-9999"}).encode("utf-8")
        st, _, _ = _raw_http_call(
            port,
            "PUT",
            "/v1/credentials/openai",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="PUT",
                raw_target="/v1/credentials/openai",
                raw_body=put_body2,
                permissions=[AiPermissions.CREDENTIALS_MANAGE],
            ),
            put_body2,
        )
        assert st == 200
        stream_body = json.dumps(
            {"provider": "openai", "model": "gpt-test", "messages": [{"role": "user", "content": "hi"}]}
        ).encode("utf-8")
        st, hdrs, s_body = _raw_http_call(
            port,
            "POST",
            "/v1/chat/stream",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="POST",
                raw_target="/v1/chat/stream",
                raw_body=stream_body,
                permissions=[],
            ),
            stream_body,
        )
        assert st == 200
        assert "text/event-stream" in hdrs.get("content-type", "")
        assert b"hello from python" in s_body
        assert b"event: done" in s_body

        # 7. Canonical 400 VALIDATION_ERROR envelope on bad JSON (never FastAPI default {detail: ...})
        bad_json = b"{not-json"
        st, _, body = _raw_http_call(
            port,
            "PUT",
            "/v1/credentials/openai",
            _sign_headers(
                key_id="k1",
                key_version=1,
                secret=secret,
                method="PUT",
                raw_target="/v1/credentials/openai",
                raw_body=bad_json,
                permissions=[AiPermissions.CREDENTIALS_MANAGE],
            ),
            bad_json,
        )
        assert st == 400
        err_env = json.loads(body)
        assert set(err_env.keys()) == {"error"}
        assert err_env["error"]["code"] == "VALIDATION_ERROR"
    finally:
        server.should_exit = True
        t.join(timeout=5)


def test_byok_four_state_and_authoritative_db_check(tmp_path: Path) -> None:
    kp_path = tmp_path / "k1.json"
    kp_path.write_text(json.dumps(generate_local_keypair_record("k1", 1)), encoding="utf-8")
    os.chmod(kp_path, 0o600)
    kp = LocalFileMlKemKeyProvider(
        key_files=[kp_path], active_key_id="k1", active_key_version=1, is_production=False
    )
    cache = ByokCredentialCache(ttl_seconds=60.0, max_entries=500)
    db = InMemoryOperationalDb()

    # Absent + fallback allowed -> app key
    key, src, ver = resolve_byok_or_app_key(
        workspace_id="ws_1",
        provider="openai",
        allow_app_key_fallback=True,
        app_env_key="sk-app",
        cache=cache,
        fetch_authoritative_meta=lambda: db.get_authoritative_credential_meta("ws_1", "openai"),
        decrypt_current=lambda _m: "unused",
    )
    assert (key, src, ver) == ("sk-app", "app", None)

    # Active -> populates cache
    env = encrypt_credential_envelope(
        plaintext_api_key="sk-byok-v1",
        installation_id="inst_1",
        workspace_id="ws_1",
        provider="openai",
        credential_id="cred_1",
        key_provider=kp,
    )
    db.upsert_credential_envelope(envelope=env, key_hint="...k-v1", created_by_user_id="u1")
    decrypt_calls = 0

    def _dec(_m: Any) -> str:
        nonlocal decrypt_calls
        decrypt_calls += 1
        row = db.get_credential_row("ws_1", "openai")
        assert row and row.envelope
        return decrypt_credential_envelope(row.envelope, kp)

    assert resolve_byok_or_app_key(
        workspace_id="ws_1", provider="openai", allow_app_key_fallback=True, app_env_key="sk-app",
        cache=cache, fetch_authoritative_meta=lambda: db.get_authoritative_credential_meta("ws_1", "openai"),
        decrypt_current=_dec,
    ) == ("sk-byok-v1", "byok", 1)
    assert resolve_byok_or_app_key(
        workspace_id="ws_1", provider="openai", allow_app_key_fallback=True, app_env_key="sk-app",
        cache=cache, fetch_authoritative_meta=lambda: db.get_authoritative_credential_meta("ws_1", "openai"),
        decrypt_current=_dec,
    ) == ("sk-byok-v1", "byok", 1)
    assert decrypt_calls == 1

    # DB outage MUST fail closed with SERVICE_UNAVAILABLE even when cached!
    db.fail_next_cred_meta = True
    with pytest.raises(ByokCryptoError) as exc_outage:
        resolve_byok_or_app_key(
            workspace_id="ws_1", provider="openai", allow_app_key_fallback=True, app_env_key="sk-app",
            cache=cache, fetch_authoritative_meta=lambda: db.get_authoritative_credential_meta("ws_1", "openai"),
            decrypt_current=_dec,
        )
    assert exc_outage.value.code == "SERVICE_UNAVAILABLE"

    # Deleted tombstone MUST NOT fall back to cached or app key!
    db.fail_next_cred_meta = False
    db.tombstone_credential("ws_1", "openai", "deleted")
    with pytest.raises(ByokCryptoError) as exc_del:
        resolve_byok_or_app_key(
            workspace_id="ws_1", provider="openai", allow_app_key_fallback=True, app_env_key="sk-app",
            cache=cache, fetch_authoritative_meta=lambda: db.get_authoritative_credential_meta("ws_1", "openai"),
            decrypt_current=_dec,
        )
    assert exc_del.value.code == "BYOK_KEY_DELETED"


def test_aws_kms_adapter_region_guard_and_celery_prefix() -> None:
    class DummyKms:
        def describe_key(self, *, KeyId: str) -> dict[str, Any]:
            del KeyId
            return {"KeyMetadata": {"KeyState": "Enabled", "KeySpec": "ML_KEM_768", "KeyUsage": "ENCAPSULATE_DECAPSULATE"}}

        def encapsulate(self, *, KeyId: str, EncapsulationAlgorithm: str) -> dict[str, Any]:
            del KeyId, EncapsulationAlgorithm
            return {"SharedSecret": b"\x01" * 32, "SharedSecretCiphertextBlob": b"\x02" * 1088}

        def decapsulate(self, *, KeyId: str, EncapsulationAlgorithm: str, SharedSecretCiphertextBlob: bytes) -> dict[str, Any]:
            del KeyId, EncapsulationAlgorithm, SharedSecretCiphertextBlob
            return {"SharedSecret": b"\x01" * 32}

    with pytest.raises(ByokCryptoError, match="not supported in region"):
        AwsKmsMlKemKeyProvider(
            client=DummyKms(), region="me-central-1", active_key_arn="arn:aws:kms:me-central-1:1:key/k", active_key_version=1
        )

    celery_app = create_celery_app(ai_redis_url="redis://127.0.0.1:6380/0", key_prefix="cws-ai-celery:")
    assert celery_app.conf.broker_transport_options["global_keyprefix"] == "cws-ai-celery:"
    assert celery_app.conf.result_backend_transport_options["global_keyprefix"] == "cws-ai-celery:"


def test_outbox_step_runner_capabilities_pagination_and_storage(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="Forbidden secret"):
        assert_no_secrets_in_job_payload({"apiKey": "sk-leak"})

    db = InMemoryOperationalDb()
    db.create_job_with_outbox(
        CreateJobWithOutboxInput(
            job_id="job_1",
            outbox_id="obx_1",
            workspace_id="ws_1",
            kind="document.ingest",
            queue_name="ai-jobs",
            idempotency_key="idem_1",
            payload_ref={"workspaceId": "ws_1", "documentId": "doc_1"},
            max_attempts=5,
        )
    )

    class FailPublisher:
        def publish(self, **kwargs: Any) -> None:
            del kwargs
            raise RuntimeError("OOM command not allowed when used memory > maxmemory")

    tick_down = run_outbox_dispatch_tick(operational_db=db, publisher=FailPublisher(), base_backoff_ms=1)
    assert tick_down["failed"] == 1
    assert db.outbox["obx_1"].last_error_code == "REDIS_OOM"

    time.sleep(0.01)
    published: list[str] = []

    class OkPublisher:
        def publish(self, **kwargs: Any) -> None:
            published.append(kwargs["job_id"])

    tick_up = run_outbox_dispatch_tick(operational_db=db, publisher=OkPublisher())
    assert tick_up["dispatched"] == 1 and published == ["job_1"]

    side_effects = 0

    def _run_chunk(_idem: str) -> dict[str, Any]:
        nonlocal side_effects
        side_effects += 1
        return {"count": 3}

    run_idempotent_step(operational_db=db, job_id="job_1", step_key="chunk", execute=_run_chunk)
    skipped, _ = run_idempotent_step(operational_db=db, job_id="job_1", step_key="chunk", execute=_run_chunk)
    assert skipped and side_effects == 1

    with pytest.raises(AmbiguousStepOutcomeError):
        run_idempotent_step(
            operational_db=db,
            job_id="job_1",
            step_key="embed_call",
            is_ambiguous_error=lambda _e: True,
            execute=lambda _i: (_ for _ in ()).throw(RuntimeError("socket reset")),
        )
    with pytest.raises(AmbiguousStepOutcomeError):
        run_idempotent_step(
            operational_db=db, job_id="job_1", step_key="embed_call", execute=lambda _i: {"ok": True}
        )

    # Capabilities & upload & chunking & storage traversal
    with pytest.raises(AiServiceError) as exc_cap:
        assert_provider_capability("anthropic", "embeddings")
    assert exc_cap.value.code == "PROVIDER_CAPABILITY_UNSUPPORTED"

    with pytest.raises(AiServiceError):
        validate_upload_metadata(mime_type="application/x-msdownload", size_bytes=10, max_upload_bytes=100)

    chunks = chunk_document_text(
        workspace_id="ws_1", document_id="doc_1", text="A" * 2500, chunk_size_chars=1000, overlap_chars=200
    )
    assert len(chunks) >= 3

    storage = LocalDocumentStorage(tmp_path / "stor")
    with pytest.raises(AiServiceError):
        storage.put_object("ws_1", "ws_1/../escape", b"bad")
    with pytest.raises(AiServiceError):
        storage.put_object("ws_1", "ws_2/file", b"bad")

    # Anthropic cursor pagination via httpx.MockTransport
    pages = iter(
        [
            httpx.Response(
                200,
                json={"data": [{"id": "claude-a", "display_name": "Claude A"}], "has_more": True, "last_id": "claude-a"},
            ),
            httpx.Response(
                200,
                json={"data": [{"id": "claude-b", "display_name": "Claude B"}], "has_more": False, "last_id": "claude-b"},
            ),
        ]
    )
    with httpx.Client(transport=httpx.MockTransport(lambda _r: next(pages))) as mock_client:
        models = discover_provider_models(
            workspace_id="ws_1",
            provider="anthropic",
            api_key="sk-test",
            credential_source="byok",
            credential_version=3,
            http_client=mock_client,
        )
    assert [m["id"] for m in models] == ["claude-a", "claude-b"]
