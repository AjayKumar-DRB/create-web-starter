"""cws-s2s-v1 request verifier with durable operational-DB replay protection."""

from __future__ import annotations

import hashlib
import hmac
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol

from ..contracts import (
    WORKSPACE_ROLES,
    S2sHeaders,
    WorkspaceRole,
    build_s2s_canonical_bytes,
    validate_raw_request_target,
)
from .errors import AiServiceError
from .s2s_keyring import S2sKeyRing

_NONCE_FORMAT_RE = re.compile(r"^[a-zA-Z0-9._-]{16,128}$")


class ReplayNonceStore(Protocol):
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


@dataclass(frozen=True)
class AuthenticatedS2sContext:
    key_id: str
    key_version: int
    request_id: str
    user_id: str
    workspace_id: str
    workspace_role: WorkspaceRole
    permissions: frozenset[str]


def _get_header(headers: Mapping[str, str], name: str) -> str | None:
    val = headers.get(name.lower())
    if val:
        return val
    return None


def verify_s2s_request(
    *,
    method: str,
    raw_request_target: bytes | str,
    raw_body: bytes,
    headers: Mapping[str, str],
    protocol: str,
    require_https: bool,
    key_ring: S2sKeyRing,
    replay_store: ReplayNonceStore,
    max_skew_seconds: int,
    replay_retention_seconds: int,
    now_ms: float | None = None,
) -> AuthenticatedS2sContext:
    current_ms = time.time() * 1000.0 if now_ms is None else now_ms
    now_sec = int(current_ms // 1000)

    if require_https and protocol.lower() != "https":
        raise AiServiceError(401, "UNAUTHORIZED", "HTTPS is required for internal S2S requests.")

    target_check = validate_raw_request_target(raw_request_target)
    if not target_check.valid:
        raise AiServiceError(
            400,
            "INVALID_REQUEST_TARGET",
            target_check.reason or "Invalid raw request target",
        )

    lower_headers = {k.lower(): v for k, v in headers.items()}
    key_id = _get_header(lower_headers, S2sHeaders.KEY_ID)
    key_version_raw = _get_header(lower_headers, S2sHeaders.KEY_VERSION)
    timestamp = _get_header(lower_headers, S2sHeaders.TIMESTAMP)
    nonce = _get_header(lower_headers, S2sHeaders.NONCE)
    signature_hex = _get_header(lower_headers, S2sHeaders.SIGNATURE)
    request_id = _get_header(lower_headers, S2sHeaders.REQUEST_ID)
    user_id = _get_header(lower_headers, S2sHeaders.USER_ID)
    workspace_id = _get_header(lower_headers, S2sHeaders.WORKSPACE_ID)
    workspace_role_raw = _get_header(lower_headers, S2sHeaders.WORKSPACE_ROLE)
    permissions_header = lower_headers.get(S2sHeaders.WORKSPACE_PERMISSIONS.lower(), "")

    if (
        not key_id
        or not key_version_raw
        or not key_version_raw.isdigit()
        or not timestamp
        or not timestamp.isdigit()
        or not nonce
        or not signature_hex
        or not request_id
        or not user_id
        or not workspace_id
        or not workspace_role_raw
        or workspace_role_raw not in WORKSPACE_ROLES
    ):
        raise AiServiceError(401, "UNAUTHORIZED", "Missing or malformed cws-s2s-v1 headers.")

    if not _NONCE_FORMAT_RE.match(nonce):
        raise AiServiceError(401, "UNAUTHORIZED", "Invalid S2S nonce format.")

    key_version = int(key_version_raw)
    key_entry = key_ring.get_verification_key(key_id, key_version, current_ms)
    if key_entry is None:
        raise AiServiceError(401, "UNKNOWN_S2S_KEY", "Unknown, inactive, or retired S2S key.")

    ts_sec = int(timestamp)
    if abs(now_sec - ts_sec) > max_skew_seconds:
        raise AiServiceError(401, "UNAUTHORIZED", "S2S request timestamp outside allowed window.")

    permissions_list = [p.strip() for p in permissions_header.split(",") if p.strip()]
    body_sha256_hex = hashlib.sha256(raw_body).hexdigest()
    workspace_role: WorkspaceRole = workspace_role_raw

    canonical = build_s2s_canonical_bytes(
        key_id=key_id,
        key_version=key_version,
        method=method,
        raw_request_target=raw_request_target,
        body_sha256_hex=body_sha256_hex,
        timestamp=timestamp,
        nonce=nonce,
        request_id=request_id,
        user_id=user_id,
        workspace_id=workspace_id,
        workspace_role=workspace_role,
        permissions=permissions_list,
    )

    expected_hex = hmac.new(bytes(key_entry.secret), canonical, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature_hex.lower().encode("utf-8"), expected_hex.encode("utf-8")):
        raise AiServiceError(401, "INVALID_S2S_SIGNATURE", "Invalid S2S HMAC signature.")

    accepted_at = datetime.fromtimestamp(current_ms / 1000.0, tz=UTC)
    expires_at = accepted_at + timedelta(seconds=replay_retention_seconds)
    try:
        newly_registered = replay_store.register_nonce(
            key_id=key_id,
            key_version=key_version,
            nonce=nonce,
            request_id=request_id,
            accepted_at=accepted_at,
            expires_at=expires_at,
        )
    except Exception as err:
        raise AiServiceError(
            503,
            "SERVICE_UNAVAILABLE",
            "Replay-nonce store unavailable; failing closed.",
            retryable=True,
        ) from err

    if not newly_registered:
        raise AiServiceError(401, "REPLAY_DETECTED", "Duplicate S2S nonce rejected.")

    return AuthenticatedS2sContext(
        key_id=key_id,
        key_version=key_version,
        request_id=request_id,
        user_id=user_id,
        workspace_id=workspace_id,
        workspace_role=workspace_role,
        permissions=frozenset(permissions_list),
    )


def require_permission(ctx: AuthenticatedS2sContext, permission: str) -> None:
    if permission not in ctx.permissions:
        raise AiServiceError(403, "FORBIDDEN", f"Missing required permission: {permission}")


def require_workspace_role(ctx: AuthenticatedS2sContext, role: WorkspaceRole) -> None:
    if ctx.workspace_role != role:
        raise AiServiceError(403, "FORBIDDEN", f"Requires workspace role: {role}")
