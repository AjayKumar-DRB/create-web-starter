"""FastAPI internal S2S application matching TS Fastify runtime contract 1-to-1.

Browser CSRF is enforced exclusively by the Express/NestJS backend.
Internal /v1/* routes authenticate via cws-s2s-v1 + durable ai_op.s2s_replay_nonces.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse

from .contracts import (
    AI_MODEL_CAPABILITIES,
    AI_PROVIDERS,
    AiModelCapability,
    AiPermissions,
    AiProviderId,
    validate_raw_request_target,
)
from .crypto import (
    ByokCredentialCache,
    ByokCryptoError,
    MlKemKeyProvider,
    decrypt_credential_envelope,
    encrypt_credential_envelope,
    resolve_byok_or_app_key,
)
from .db.ports import (
    CreateJobWithOutboxInput,
    DocumentRecord,
    ModelSettingsRecord,
    OperationalDb,
    StoredCredentialRow,
    UsageEventRecord,
    VectorDb,
    VectorIndexRecord,
)
from .ingestion import validate_upload_metadata
from .jobs.types import assert_no_secrets_in_job_payload
from .lifecycle import build_credential_probe_config, key_hint_from_api_key
from .observability import log_json
from .providers import (
    RedisCacheLike,
    assert_provider_capability,
    assert_provider_enabled,
    discover_provider_models,
)
from .rag import retrieve_workspace_context
from .security import (
    AiServiceError,
    AuthenticatedS2sContext,
    S2sKeyRing,
    map_error_to_envelope,
    require_permission,
    require_workspace_role,
    verify_s2s_request,
)
from .storage import DocumentStoragePort

_INDEX_ID_RE = re.compile(r"^[a-z0-9_]{1,48}$")


@dataclass
class AiAppDeps:
    installation_id: str
    enabled_providers: tuple[AiProviderId, ...]
    default_provider: AiProviderId
    max_upload_bytes: int
    allow_app_key_fallback: bool
    app_provider_keys: dict[str, str]
    require_https: bool
    s2s_key_ring: S2sKeyRing
    s2s_max_skew_seconds: int
    s2s_replay_retention_seconds: int
    operational_db: OperationalDb
    vector_db: VectorDb
    storage: DocumentStoragePort
    key_provider: MlKemKeyProvider
    byok_cache: ByokCredentialCache
    model_cache: RedisCacheLike | None = None
    check_redis_health: Callable[[], None] | None = None
    on_credential_changed: Callable[[dict[str, Any]], None] | None = None
    on_chat_completion: Callable[[dict[str, Any]], dict[str, Any]] | None = None
    on_embed: Callable[[dict[str, Any]], list[list[float]]] | None = None
    http_client: httpx.Client | None = None
    extra_headers: dict[str, str] = field(default_factory=dict)


def _fmt_iso_ms(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    # Match JS Date.prototype.toISOString() millisecond Z precision exactly.
    utc = dt.astimezone(UTC) if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    return utc.strftime("%Y-%m-%dT%H:%M:%S.") + f"{utc.microsecond // 1000:03d}Z"


def _to_credential_summary(row: StoredCredentialRow) -> dict[str, Any]:
    return {
        "provider": row.meta.provider,
        "source": "byok" if row.meta.status == "active" else "none",
        "status": row.meta.status,
        "credentialVersion": row.meta.credential_version,
        "keyHint": row.key_hint,
        "kemKeyId": row.kem_key_id,
        "kemKeyVersion": row.meta.kem_key_version if row.meta.kem_key_version > 0 else None,
        "validatedAt": _fmt_iso_ms(row.validated_at),
        "revokedAt": _fmt_iso_ms(row.revoked_at),
        "deletedAt": _fmt_iso_ms(row.deleted_at),
    }


def _model_settings_to_wire(s: ModelSettingsRecord) -> dict[str, Any]:
    return {
        "workspaceId": s.workspace_id,
        "defaultProvider": s.default_provider,
        "defaultChatModel": s.default_chat_model,
        "embeddingProvider": s.embedding_provider,
        "embeddingModel": s.embedding_model,
        "embeddingDimensions": s.embedding_dimensions,
        "activeVectorIndexId": s.active_vector_index_id,
        "featureOverrides": s.feature_overrides,
        "updatedByUserId": s.updated_by_user_id,
    }


def _extract_raw_request_target(scope: dict[str, Any]) -> bytes:
    raw_path = scope.get("raw_path")
    if isinstance(raw_path, bytes) and raw_path:
        target = raw_path
    else:
        target = str(scope.get("path", "")).encode("latin-1")
    qs = scope.get("query_string", b"")
    if isinstance(qs, bytes) and qs:
        target = target + b"?" + qs
    return target


async def _send_json(
    send: Callable[[dict[str, Any]], Awaitable[None]],
    status_code: int,
    payload: dict[str, Any],
) -> None:
    body = json.dumps(payload).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": status_code,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
                (b"x-content-type-options", b"nosniff"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


class _S2sRawWireMiddleware:
    """Pure ASGI middleware preserving exact wire request-target and raw body bytes.

    Avoids Starlette BaseHTTPMiddleware buffering so SSE streams pass straight through.
    Also enforces cws-s2s-v1 BEFORE FastAPI routing/normalization (no browser CSRF).
    """

    def __init__(self, app: Any, deps: AiAppDeps) -> None:
        self._app = app
        self._deps = deps
        self._body_limit = deps.max_upload_bytes + 1024 * 1024

    async def __call__(
        self,
        scope: dict[str, Any],
        receive: Callable[[], Awaitable[dict[str, Any]]],
        send: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> None:
        if scope.get("type") != "http":
            await self._app(scope, receive, send)
            return

        raw_target = _extract_raw_request_target(scope)
        target_check = validate_raw_request_target(raw_target)
        if not target_check.valid:
            status, env = map_error_to_envelope(
                AiServiceError(
                    400,
                    "INVALID_REQUEST_TARGET",
                    f"Invalid request target: {target_check.reason}",
                ),
                "unknown",
            )
            log_json(
                "warn",
                "request_error",
                requestId="unknown",
                code=env["error"]["code"],
                statusCode=status,
            )
            await _send_json(send, status, env)
            return

        method = str(scope.get("method", "GET")).upper()
        if raw_target == b"/v1/health/live" and method == "GET":
            await self._app(scope, receive, send)
            return

        if not raw_target.startswith(b"/v1/"):
            await self._app(scope, receive, send)
            return

        # Read raw body bytes cleanly before JSON parsing / route dispatch
        chunks: list[bytes] = []
        total = 0
        while True:
            msg = await receive()
            if msg.get("type") == "http.disconnect":
                return
            chunk = msg.get("body", b"")
            if chunk:
                total += len(chunk)
                if total > self._body_limit:
                    status, env = map_error_to_envelope(
                        AiServiceError(413, "VALIDATION_ERROR", "Request payload too large."),
                        "unknown",
                    )
                    await _send_json(send, status, env)
                    return
                chunks.append(chunk)
            if not msg.get("more_body", False):
                break
        raw_body = b"".join(chunks)

        headers: dict[str, str] = {}
        for k_bytes, v_bytes in scope.get("headers", []):
            headers[k_bytes.decode("latin-1").lower()] = v_bytes.decode("latin-1")

        # Do NOT blindly trust X-Forwarded-Proto header for require_https!
        protocol = str(scope.get("scheme", "http"))

        try:
            ctx = verify_s2s_request(
                method=method,
                raw_request_target=raw_target,
                raw_body=raw_body,
                headers=headers,
                protocol=protocol,
                require_https=self._deps.require_https,
                key_ring=self._deps.s2s_key_ring,
                replay_store=self._deps.operational_db,
                max_skew_seconds=self._deps.s2s_max_skew_seconds,
                replay_retention_seconds=self._deps.s2s_replay_retention_seconds,
            )
        except Exception as err:
            req_id = headers.get("x-request-id", "unknown")
            status, env = map_error_to_envelope(err, req_id)
            log_json(
                "error" if status >= 500 else "warn",
                "request_error",
                requestId=req_id,
                code=env["error"]["code"],
                statusCode=status,
            )
            await _send_json(send, status, env)
            return

        state = scope.setdefault("state", {})
        state["s2s_auth"] = ctx
        state["raw_body_bytes"] = raw_body

        replayed = False

        async def replay_receive() -> dict[str, Any]:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return await receive()

        async def wrap_send(message: dict[str, Any]) -> None:
            if message.get("type") == "http.response.start":
                hdrs = list(message.get("headers", []))
                hdrs.append((b"x-content-type-options", b"nosniff"))
                message["headers"] = hdrs
            await send(message)

        await self._app(scope, replay_receive, wrap_send)


def _parse_json_body(request: Request) -> dict[str, Any]:
    raw: bytes = getattr(request.state, "raw_body_bytes", b"")
    if not raw:
        return {}
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception as err:
        raise AiServiceError(400, "VALIDATION_ERROR", "Invalid JSON payload.") from err
    if not isinstance(data, dict):
        raise AiServiceError(400, "VALIDATION_ERROR", "Invalid JSON payload.")
    return data


def _require_provider(val: Any) -> AiProviderId:
    if not isinstance(val, str) or val not in AI_PROVIDERS:
        raise AiServiceError(400, "VALIDATION_ERROR", f"Invalid provider: {val!r}")
    return val


def _get_ctx(request: Request) -> AuthenticatedS2sContext:
    ctx: AuthenticatedS2sContext | None = getattr(request.state, "s2s_auth", None)
    if ctx is None:
        raise AiServiceError(401, "UNAUTHORIZED", "Missing S2S authentication context.")
    return ctx


def build_ai_app(deps: AiAppDeps) -> FastAPI:
    app = FastAPI(title="create-web-starter AI Service", version="1.0.0", docs_url=None, redoc_url=None)

    def _error_response(err: BaseException, request: Request) -> JSONResponse:
        ctx: AuthenticatedS2sContext | None = getattr(request.state, "s2s_auth", None)
        req_id = ctx.request_id if ctx else request.headers.get("x-request-id", "unknown")
        status, body = map_error_to_envelope(err, req_id)
        log_json(
            "error" if status >= 500 else "warn",
            "request_error",
            requestId=req_id,
            code=body["error"]["code"],
            statusCode=status,
        )
        return JSONResponse(status_code=status, content=body)

    @app.exception_handler(AiServiceError)
    async def handle_ai_error(request: Request, exc: AiServiceError) -> JSONResponse:
        return _error_response(exc, request)

    @app.exception_handler(ByokCryptoError)
    async def handle_byok_error(request: Request, exc: ByokCryptoError) -> JSONResponse:
        return _error_response(exc, request)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, _exc: RequestValidationError) -> JSONResponse:
        return _error_response(
            AiServiceError(400, "VALIDATION_ERROR", "Invalid request payload."), request
        )

    @app.exception_handler(404)
    async def handle_not_found(request: Request, _exc: Exception) -> JSONResponse:
        return _error_response(AiServiceError(404, "NOT_FOUND", "Resource not found."), request)

    @app.exception_handler(Exception)
    async def handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
        return _error_response(exc, request)

    def resolve_key_for_call(workspace_id: str, provider: AiProviderId) -> tuple[str, str, int | None]:
        assert_provider_enabled(provider, deps.enabled_providers)

        def _decrypt(meta: Any) -> str:
            row = deps.operational_db.get_credential_row(workspace_id, provider)
            if row is None or row.envelope is None:
                raise AiServiceError(500, "BYOK_DECRYPTION_FAILED", "Missing encrypted envelope.")
            return decrypt_credential_envelope(row.envelope, deps.key_provider)

        return resolve_byok_or_app_key(
            workspace_id=workspace_id,
            provider=provider,
            allow_app_key_fallback=deps.allow_app_key_fallback,
            app_env_key=deps.app_provider_keys.get(provider),
            cache=deps.byok_cache,
            fetch_authoritative_meta=lambda: deps.operational_db.get_authoritative_credential_meta(
                workspace_id, provider
            ),
            decrypt_current=_decrypt,
        )

    # --- Health ---
    @app.get("/v1/health/live")
    async def health_live() -> dict[str, str]:
        return {"status": "alive"}

    @app.get("/v1/health/ready")
    async def health_ready() -> JSONResponse:
        checks: dict[str, str] = {}
        try:
            deps.operational_db.health_check()
            checks["operationalDb"] = "up"
        except Exception:
            checks["operationalDb"] = "down"
        try:
            deps.vector_db.health_check()
            checks["vectorDb"] = "up"
        except Exception:
            checks["vectorDb"] = "down"
        try:
            deps.key_provider.health_check()
            checks["keyProvider"] = "up"
        except Exception:
            checks["keyProvider"] = "down"
        if deps.check_redis_health is not None:
            try:
                deps.check_redis_health()
                checks["aiRedis"] = "up"
            except Exception:
                checks["aiRedis"] = "down"
        healthy = all(v == "up" for v in checks.values())
        outbox_lag = (
            deps.operational_db.get_outbox_lag_count()
            if checks["operationalDb"] == "up"
            else None
        )
        return JSONResponse(
            status_code=200 if healthy else 503,
            content={
                "status": "ready" if healthy else "degraded",
                "checks": checks,
                "outboxLag": outbox_lag,
            },
        )

    # --- Settings ---
    @app.get("/v1/settings/models")
    async def get_model_settings(request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        existing = deps.operational_db.get_model_settings(ctx.workspace_id)
        if existing is not None:
            return _model_settings_to_wire(existing)
        return {
            "workspaceId": ctx.workspace_id,
            "defaultProvider": deps.default_provider,
            "defaultChatModel": None,
            "embeddingProvider": None,
            "embeddingModel": None,
            "embeddingDimensions": None,
            "activeVectorIndexId": None,
            "featureOverrides": {},
            "updatedByUserId": None,
        }

    @app.put("/v1/settings/models")
    async def put_model_settings(request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        require_workspace_role(ctx, "WORKSPACE_ADMIN")
        body = _parse_json_body(request)
        default_provider = _require_provider(body.get("defaultProvider"))
        assert_provider_enabled(default_provider, deps.enabled_providers)

        emb_provider_raw = body.get("embeddingProvider")
        emb_provider: AiProviderId | None = None
        if emb_provider_raw is not None:
            emb_provider = _require_provider(emb_provider_raw)
            assert_provider_enabled(emb_provider, deps.enabled_providers)
            assert_provider_capability(emb_provider, "embeddings")

        dims = body.get("embeddingDimensions")
        if dims is not None and (not isinstance(dims, int) or isinstance(dims, bool) or not (1 <= dims <= 8192)):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid embeddingDimensions.")

        overrides_raw = body.get("featureOverrides") or {}
        if not isinstance(overrides_raw, dict):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid featureOverrides.")
        overrides: dict[str, dict[str, str]] = {}
        for k, v in overrides_raw.items():
            if not isinstance(v, dict) or not isinstance(v.get("model"), str) or not v["model"]:
                raise AiServiceError(400, "VALIDATION_ERROR", "Invalid feature override entry.")
            p = _require_provider(v.get("provider"))
            overrides[str(k)] = {"provider": p, "model": v["model"]}

        saved = deps.operational_db.upsert_model_settings(
            ModelSettingsRecord(
                workspace_id=ctx.workspace_id,
                default_provider=default_provider,
                default_chat_model=body.get("defaultChatModel"),
                embedding_provider=emb_provider,
                embedding_model=body.get("embeddingModel"),
                embedding_dimensions=dims,
                active_vector_index_id=body.get("activeVectorIndexId"),
                feature_overrides=overrides,
                updated_by_user_id=ctx.user_id,
            )
        )
        return _model_settings_to_wire(saved)

    # --- Models ---
    @app.get("/v1/models")
    async def list_models(request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        qp = request.query_params
        p_raw = qp.get("provider", "")
        c_raw = qp.get("capability", "")
        refresh = qp.get("refresh", "").lower() == "true"

        provider: AiProviderId | None = _require_provider(p_raw) if p_raw else None
        capability: AiModelCapability | None = None
        if c_raw:
            if c_raw not in AI_MODEL_CAPABILITIES:
                raise AiServiceError(400, "VALIDATION_ERROR", f"Invalid capability: {c_raw!r}")
            capability = c_raw

        targets = [provider] if provider else list(deps.enabled_providers)
        results: list[dict[str, Any]] = []
        for p in targets:
            assert_provider_enabled(p, deps.enabled_providers)
            api_key, source, cred_ver = resolve_key_for_call(ctx.workspace_id, p)
            results.extend(
                discover_provider_models(
                    workspace_id=ctx.workspace_id,
                    provider=p,
                    api_key=api_key,
                    credential_source=source,
                    credential_version=cred_ver,
                    capability=capability,
                    refresh=refresh,
                    cache=deps.model_cache,
                    http_client=deps.http_client,
                )
            )
        return {"models": results}

    # --- Chat & SSE ---
    @app.post("/v1/chat/completions")
    async def chat_completions(request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        body = _parse_json_body(request)
        model = body.get("model")
        messages = body.get("messages")
        if not isinstance(model, str) or not model or not isinstance(messages, list) or not messages:
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid chat completion payload.")
        provider = _require_provider(body["provider"]) if "provider" in body and body["provider"] is not None else deps.default_provider
        assert_provider_capability(provider, "chat")
        api_key, source, _cred_ver = resolve_key_for_call(ctx.workspace_id, provider)
        if deps.on_chat_completion is None:
            raise AiServiceError(503, "SERVICE_UNAVAILABLE", "Chat adapter not configured.")
        t0 = time.monotonic()
        out = deps.on_chat_completion(
            {
                "ctx": ctx,
                "provider": provider,
                "model": model,
                "apiKey": api_key,
                "credentialSource": source,
                "messages": messages,
            }
        )
        in_tok = int(out.get("inputTokens") or 0)
        out_tok = int(out.get("outputTokens") or 0)
        deps.operational_db.record_usage(
            UsageEventRecord(
                id=f"usg_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                user_id=ctx.user_id,
                request_id=ctx.request_id,
                provider=provider,
                model=model,
                operation="chat.completion",
                credential_source=source,  # type: ignore[arg-type]
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=in_tok + out_tok,
                latency_ms=int((time.monotonic() - t0) * 1000),
            )
        )
        return out

    @app.post("/v1/chat/stream")
    async def chat_stream(request: Request) -> StreamingResponse:
        ctx = _get_ctx(request)
        body = _parse_json_body(request)
        model = body.get("model")
        messages = body.get("messages")
        if not isinstance(model, str) or not model or not isinstance(messages, list) or not messages:
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid chat stream payload.")
        provider = _require_provider(body["provider"]) if "provider" in body and body["provider"] is not None else deps.default_provider
        assert_provider_capability(provider, "streaming")
        api_key, source, _cred_ver = resolve_key_for_call(ctx.workspace_id, provider)

        async def event_gen() -> AsyncIterator[bytes]:
            if deps.on_chat_completion is not None:
                out = deps.on_chat_completion(
                    {
                        "ctx": ctx,
                        "provider": provider,
                        "model": model,
                        "apiKey": api_key,
                        "credentialSource": source,
                        "messages": messages,
                    }
                )
                delta = json.dumps({"content": out.get("content", "")})
                yield f"event: delta\ndata: {delta}\n\n".encode()
                yield b'event: done\ndata: {"finished":true}\n\n'
            else:
                yield b'event: error\ndata: {"code":"SERVICE_UNAVAILABLE"}\n\n'

        return StreamingResponse(
            event_gen(),
            media_type="text/event-stream; charset=utf-8",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    # --- Vector Indexes ---
    @app.get("/v1/vector-indexes")
    async def list_vector_indexes() -> dict[str, Any]:
        idxs = deps.vector_db.list_indexes()
        return {
            "indexes": [
                {
                    "id": i.id,
                    "indexVersion": i.index_version,
                    "embeddingProvider": i.embedding_provider,
                    "embeddingModel": i.embedding_model,
                    "dimensions": i.dimensions,
                    "status": i.status,
                }
                for i in idxs
            ]
        }

    @app.post("/v1/vector-indexes")
    async def create_vector_index(request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        require_workspace_role(ctx, "WORKSPACE_ADMIN")
        body = _parse_json_body(request)
        idx_id = body.get("id")
        idx_ver = body.get("indexVersion")
        emb_model = body.get("embeddingModel")
        dims = body.get("dimensions")
        if (
            not isinstance(idx_id, str)
            or not _INDEX_ID_RE.match(idx_id)
            or not isinstance(idx_ver, int)
            or isinstance(idx_ver, bool)
            or idx_ver < 1
            or not isinstance(emb_model, str)
            or not emb_model
            or not isinstance(dims, int)
            or isinstance(dims, bool)
            or not (1 <= dims <= 8192)
        ):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid vector index payload.")
        emb_provider = _require_provider(body.get("embeddingProvider"))
        assert_provider_enabled(emb_provider, deps.enabled_providers)
        assert_provider_capability(emb_provider, "embeddings")
        created_idx = deps.vector_db.create_index(
            VectorIndexRecord(
                id=idx_id,
                index_version=idx_ver,
                embedding_provider=emb_provider,
                embedding_model=emb_model,
                dimensions=dims,
                status="building",
            )
        )
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="vector.reindex",
                queue_name="ai-jobs",
                idempotency_key=f"reindex:{ctx.workspace_id}:{created_idx.id}",
                payload_ref={"workspaceId": ctx.workspace_id, "indexId": created_idx.id},
                max_attempts=10,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    @app.post("/v1/vector-indexes/{index_id}/activate")
    async def activate_vector_index(index_id: str, request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        require_workspace_role(ctx, "WORKSPACE_ADMIN")
        rec = deps.vector_db.activate_index(index_id)
        return {
            "id": rec.id,
            "indexVersion": rec.index_version,
            "embeddingProvider": rec.embedding_provider,
            "embeddingModel": rec.embedding_model,
            "dimensions": rec.dimensions,
            "status": rec.status,
        }

    # --- Embeddings & RAG ---
    @app.post("/v1/embeddings")
    async def create_embeddings(request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        body = _parse_json_body(request)
        model = body.get("model")
        texts = body.get("texts")
        if (
            not isinstance(model, str)
            or not model
            or not isinstance(texts, list)
            or not (1 <= len(texts) <= 128)
            or not all(isinstance(t, str) for t in texts)
        ):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid embeddings payload.")
        provider = _require_provider(body.get("provider"))
        assert_provider_capability(provider, "embeddings")
        api_key, _source, _ver = resolve_key_for_call(ctx.workspace_id, provider)
        if deps.on_embed is None:
            raise AiServiceError(503, "SERVICE_UNAVAILABLE", "Embeddings adapter not configured.")
        vectors = deps.on_embed(
            {"ctx": ctx, "provider": provider, "model": model, "apiKey": api_key, "texts": texts}
        )
        return {"embeddings": vectors}

    @app.post("/v1/rag/retrieve")
    async def rag_retrieve(request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        body = _parse_json_body(request)
        index_id = body.get("indexId")
        query_emb = body.get("queryEmbedding")
        top_k = body.get("topK", 5)
        doc_id = body.get("documentId")
        if (
            not isinstance(index_id, str)
            or not index_id
            or not isinstance(query_emb, list)
            or not query_emb
            or not isinstance(top_k, int)
            or isinstance(top_k, bool)
            or not (1 <= top_k <= 100)
        ):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid RAG retrieve payload.")
        matches = retrieve_workspace_context(
            operational_db=deps.operational_db,
            vector_db=deps.vector_db,
            workspace_id=ctx.workspace_id,
            index_id=index_id,
            query_embedding=[float(x) for x in query_emb],
            top_k=top_k,
            document_id=str(doc_id) if doc_id else None,
        )
        return {"matches": matches}

    # --- Documents & Lifecycle ---
    @app.post("/v1/documents")
    async def upload_document(request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        body = _parse_json_body(request)
        title = body.get("title")
        mime_type = body.get("mimeType")
        content_b64 = body.get("contentBase64")
        if (
            not isinstance(title, str)
            or not (1 <= len(title) <= 256)
            or not isinstance(mime_type, str)
            or not mime_type
            or not isinstance(content_b64, str)
            or not content_b64
        ):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid document upload payload.")
        raw_content = base64.b64decode(content_b64)
        validate_upload_metadata(
            mime_type=mime_type,
            size_bytes=len(raw_content),
            max_upload_bytes=deps.max_upload_bytes,
        )
        content_hash = hashlib.sha256(raw_content).hexdigest()
        doc_id = f"doc_{content_hash[:24]}"
        storage_key = f"{ctx.workspace_id}/{doc_id}/original"
        deps.storage.put_object(ctx.workspace_id, storage_key, raw_content)
        deps.operational_db.create_document(
            DocumentRecord(
                id=doc_id,
                workspace_id=ctx.workspace_id,
                title=title,
                mime_type=mime_type,
                size_bytes=len(raw_content),
                content_hash=content_hash,
                storage_key=storage_key,
                status="pending_ingestion",
            )
        )
        payload_ref = {"workspaceId": ctx.workspace_id, "documentId": doc_id}
        assert_no_secrets_in_job_payload(payload_ref)
        idem = body.get("idempotencyKey")
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="document.ingest",
                queue_name="ai-jobs",
                idempotency_key=str(idem) if isinstance(idem, str) and idem else f"doc-ingest:{content_hash}",
                payload_ref=payload_ref,
                max_attempts=10,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    @app.get("/v1/documents/{doc_id}")
    async def get_document(doc_id: str, request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        doc = deps.operational_db.get_document(ctx.workspace_id, doc_id)
        if doc is None:
            raise AiServiceError(404, "NOT_FOUND", "Document not found.")
        return {
            "id": doc.id,
            "workspaceId": doc.workspace_id,
            "title": doc.title,
            "mimeType": doc.mime_type,
            "sizeBytes": doc.size_bytes,
            "contentHash": doc.content_hash,
            "storageKey": doc.storage_key,
            "status": doc.status,
        }

    @app.delete("/v1/documents/{doc_id}")
    async def delete_document(doc_id: str, request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="document.delete",
                queue_name="ai-jobs",
                idempotency_key=f"doc-delete:{ctx.workspace_id}:{doc_id}",
                payload_ref={"workspaceId": ctx.workspace_id, "documentId": doc_id},
                max_attempts=10,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    @app.delete("/v1/workspaces/{workspace_id}/data")
    async def purge_workspace_data(workspace_id: str, request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        require_permission(ctx, AiPermissions.DATA_DELETE)
        if workspace_id != ctx.workspace_id:
            raise AiServiceError(403, "FORBIDDEN", "Workspace ID mismatch.")
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="workspace.purge",
                queue_name="ai-jobs",
                idempotency_key=f"ws-purge:{ctx.workspace_id}:{ctx.request_id}",
                payload_ref={"workspaceId": ctx.workspace_id},
                max_attempts=10,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    # --- Agents & Workflows ---
    @app.post("/v1/agents/runs")
    async def start_agent_run(request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="agent.run",
                queue_name="ai-jobs",
                idempotency_key=f"agent:{ctx.workspace_id}:{ctx.request_id}",
                payload_ref={"workspaceId": ctx.workspace_id, "requestId": ctx.request_id},
                max_attempts=5,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    @app.post("/v1/workflows/runs")
    async def start_workflow_run(request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="workflow.run",
                queue_name="ai-jobs",
                idempotency_key=f"wf:{ctx.workspace_id}:{ctx.request_id}",
                payload_ref={"workspaceId": ctx.workspace_id, "requestId": ctx.request_id},
                max_attempts=5,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    @app.post("/v1/workflows/runs/{run_id}/resume")
    async def resume_workflow_run(run_id: str, request: Request) -> JSONResponse:
        ctx = _get_ctx(request)
        created = deps.operational_db.create_job_with_outbox(
            CreateJobWithOutboxInput(
                job_id=f"job_{uuid.uuid4()}",
                outbox_id=f"obx_{uuid.uuid4()}",
                workspace_id=ctx.workspace_id,
                kind="workflow.resume",
                queue_name="ai-jobs",
                idempotency_key=f"wf-resume:{ctx.workspace_id}:{run_id}:{ctx.request_id}",
                payload_ref={"workspaceId": ctx.workspace_id, "runId": run_id},
                max_attempts=5,
            )
        )
        return JSONResponse(status_code=202, content={"jobId": created.job.id, "status": "queued"})

    # --- Authoritative Job Status ---
    @app.get("/v1/jobs/{job_id}")
    async def get_job(job_id: str, request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        details = deps.operational_db.get_job_with_details(ctx.workspace_id, job_id)
        if details is None:
            raise AiServiceError(404, "NOT_FOUND", "Job not found.")
        return {
            "jobId": details.job.id,
            "status": details.job.status,
            "outboxStatus": details.outbox.status if details.outbox else "pending",
            "attempts": details.outbox.attempts if details.outbox else 0,
            "progress": details.job.progress,
            "resultRef": details.job.result_ref,
            "lastErrorSanitized": details.job.last_error_sanitized,
            "steps": [
                {
                    "stepKey": s.step_key,
                    "status": s.status,
                    "attemptCount": s.attempt_count,
                    "externalIdempotencyKey": s.external_idempotency_key,
                    "outputRef": s.output_ref,
                    "lastErrorSanitized": s.last_error_sanitized,
                }
                for s in details.steps
            ],
        }

    # --- BYOK Credentials (ALL require ai.credentials.manage; never return key material) ---
    @app.get("/v1/credentials")
    async def list_credentials(request: Request) -> list[dict[str, Any]]:
        ctx = _get_ctx(request)
        require_permission(ctx, AiPermissions.CREDENTIALS_MANAGE)
        rows = deps.operational_db.list_credential_rows(ctx.workspace_id)
        return [_to_credential_summary(r) for r in rows]

    @app.put("/v1/credentials/{provider_raw}")
    async def upsert_credential(provider_raw: str, request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        require_permission(ctx, AiPermissions.CREDENTIALS_MANAGE)
        provider = _require_provider(provider_raw)
        assert_provider_enabled(provider, deps.enabled_providers)
        body = _parse_json_body(request)
        api_key = body.get("apiKey")
        if not isinstance(api_key, str) or not api_key:
            raise AiServiceError(400, "VALIDATION_ERROR", "apiKey is required.")

        existing = deps.operational_db.get_credential_row(ctx.workspace_id, provider)
        credential_id = existing.meta.id if existing else f"cred_{uuid.uuid4()}"
        envelope = encrypt_credential_envelope(
            plaintext_api_key=api_key,
            installation_id=deps.installation_id,
            workspace_id=ctx.workspace_id,
            provider=provider,
            credential_id=credential_id,
            key_provider=deps.key_provider,
        )
        saved = deps.operational_db.upsert_credential_envelope(
            envelope=envelope,
            key_hint=key_hint_from_api_key(api_key),
            created_by_user_id=ctx.user_id,
            status="active",
        )
        deps.byok_cache.invalidate_provider(ctx.workspace_id, provider)
        if deps.on_credential_changed is not None:
            deps.on_credential_changed(
                {
                    "workspaceId": ctx.workspace_id,
                    "provider": provider,
                    "credentialVersion": saved.meta.credential_version,
                }
            )
        return _to_credential_summary(saved)

    @app.post("/v1/credentials/{provider_raw}/test")
    async def test_credential(provider_raw: str, request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        require_permission(ctx, AiPermissions.CREDENTIALS_MANAGE)
        provider = _require_provider(provider_raw)
        assert_provider_enabled(provider, deps.enabled_providers)
        api_key, source, cred_ver = resolve_key_for_call(ctx.workspace_id, provider)
        probe = build_credential_probe_config(provider)
        discover_provider_models(
            workspace_id=ctx.workspace_id,
            provider=provider,
            api_key=api_key,
            credential_source=source,
            credential_version=cred_ver,
            refresh=True,
            http_client=deps.http_client,
        )
        return {
            "ok": True,
            "provider": probe["provider"],
            "source": source,
            "credentialVersion": cred_ver,
        }

    @app.delete("/v1/credentials/{provider_raw}")
    async def delete_credential(provider_raw: str, request: Request) -> dict[str, Any]:
        ctx = _get_ctx(request)
        require_permission(ctx, AiPermissions.CREDENTIALS_MANAGE)
        provider = _require_provider(provider_raw)
        updated = deps.operational_db.tombstone_credential(ctx.workspace_id, provider, "deleted")
        if updated is None:
            raise AiServiceError(404, "NOT_FOUND", f'No BYOK credential found for "{provider}".')
        deps.byok_cache.invalidate_provider(ctx.workspace_id, provider)
        if deps.on_credential_changed is not None:
            deps.on_credential_changed(
                {
                    "workspaceId": ctx.workspace_id,
                    "provider": provider,
                    "credentialVersion": updated.meta.credential_version,
                }
            )
        return _to_credential_summary(updated)

    app.add_middleware(_S2sRawWireMiddleware, deps=deps)
    return app
