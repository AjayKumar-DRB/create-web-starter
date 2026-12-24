"""Canonical zero-dependency AI contracts matching packages/ai-contracts/src/index.ts."""

from __future__ import annotations

import re
import struct
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

S2S_PROTOCOL_DOMAIN = "cws-s2s-v1"
S2S_MAX_CLOCK_SKEW_SECONDS = 60
S2S_MIN_REPLAY_RETENTION_SECONDS = 240
S2S_MIN_KEY_BYTES = 32


class S2sHeaders:
    KEY_ID = "x-s2s-key-id"
    KEY_VERSION = "x-s2s-key-version"
    TIMESTAMP = "x-s2s-timestamp"
    NONCE = "x-s2s-nonce"
    SIGNATURE = "x-s2s-signature"
    REQUEST_ID = "x-request-id"
    USER_ID = "x-user-id"
    WORKSPACE_ID = "x-workspace-id"
    WORKSPACE_ROLE = "x-workspace-role"
    WORKSPACE_PERMISSIONS = "x-workspace-permissions"


class AiPermissions:
    CREDENTIALS_MANAGE = "ai.credentials.manage"
    DATA_DELETE = "ai.data.delete"


WorkspaceRole = Literal["WORKSPACE_ADMIN", "WORKSPACE_MEMBER"]
WORKSPACE_ROLES: tuple[WorkspaceRole, ...] = ("WORKSPACE_ADMIN", "WORKSPACE_MEMBER")

AiProviderId = Literal["openai", "anthropic", "google-gemini"]
AI_PROVIDERS: tuple[AiProviderId, ...] = ("openai", "anthropic", "google-gemini")

AiModelCapability = Literal[
    "chat",
    "streaming",
    "embeddings",
    "vision",
    "tool_use",
    "reasoning",
]
AI_MODEL_CAPABILITIES: tuple[AiModelCapability, ...] = (
    "chat",
    "streaming",
    "embeddings",
    "vision",
    "tool_use",
    "reasoning",
)

ByokCredentialStatus = Literal["active", "revoked", "invalid", "deleted"]
JobStatus = Literal["queued", "running", "completed", "failed", "cancelled"]
OutboxStatus = Literal["pending", "leased", "dispatched", "failed_terminal"]
JobStepStatus = Literal["pending", "in_flight", "succeeded", "failed_ambiguous", "failed_terminal"]
VectorIndexStatus = Literal["building", "active", "deprecated"]
S2sKeyStatus = Literal["active", "verify_only", "retired"]

AiErrorCode = Literal[
    "VALIDATION_ERROR",
    "INVALID_REQUEST_TARGET",
    "UNAUTHORIZED",
    "UNKNOWN_S2S_KEY",
    "INVALID_S2S_SIGNATURE",
    "REPLAY_DETECTED",
    "FORBIDDEN",
    "NOT_FOUND",
    "CONFLICT",
    "RATE_LIMITED",
    "PROVIDER_NOT_CONFIGURED",
    "PROVIDER_CAPABILITY_UNSUPPORTED",
    "BYOK_KEY_INACTIVE",
    "BYOK_INVALID_KEY",
    "BYOK_KEY_DELETED",
    "BYOK_DECRYPTION_FAILED",
    "EMBEDDING_DIMENSION_MISMATCH",
    "SERVICE_UNAVAILABLE",
    "UPSTREAM_TIMEOUT",
]

_DOT_SEGMENT_RE = re.compile(rb"^(?:\.|%2e){1,2}$", re.IGNORECASE)
_ENCODED_BACKSLASH_RE = re.compile(rb"%5c", re.IGNORECASE)
_INVALID_PERCENT_RE = re.compile(rb"%(?![0-9a-fA-F]{2})")


@dataclass(frozen=True)
class RequestTargetValidationResult:
    valid: bool
    reason: str | None = None


def validate_raw_request_target(target: bytes | str) -> RequestTargetValidationResult:
    """Validates exact ASCII origin-form raw request-target bytes per cws-s2s-v1 (Rev. 5.3).

    Mirrors packages/ai-contracts/src/index.ts validateRawRequestTarget() byte-for-byte.
    """
    if isinstance(target, str):
        try:
            raw = target.encode("ascii")
        except UnicodeEncodeError:
            return RequestTargetValidationResult(
                valid=False,
                reason="Request target must contain only visible ASCII bytes (0x21-0x7E).",
            )
    else:
        raw = target

    if not raw.startswith(b"/"):
        return RequestTargetValidationResult(
            valid=False,
            reason='Request target must be origin-form starting with "/".',
        )

    for b in raw:
        if b < 0x21 or b > 0x7E:
            return RequestTargetValidationResult(
                valid=False,
                reason="Request target must contain only visible ASCII bytes (0x21-0x7E).",
            )
        if b == 0x23:
            return RequestTargetValidationResult(
                valid=False,
                reason='Request target must not contain a fragment ("#").',
            )
        if b == 0x5C:
            return RequestTargetValidationResult(
                valid=False,
                reason='Request target must not contain a backslash ("\\").',
            )

    if _INVALID_PERCENT_RE.search(raw):
        return RequestTargetValidationResult(
            valid=False,
            reason="Request target contains malformed percent-encoding.",
        )
    if _ENCODED_BACKSLASH_RE.search(raw):
        return RequestTargetValidationResult(
            valid=False,
            reason='Request target must not contain encoded backslash ("%5c").',
        )

    q_idx = raw.find(b"?")
    raw_path = raw if q_idx == -1 else raw[:q_idx]
    for segment in raw_path.split(b"/"):
        if segment and _DOT_SEGMENT_RE.match(segment):
            seg_text = segment.decode("ascii")
            return RequestTargetValidationResult(
                valid=False,
                reason=f'Request target contains disallowed dot segment "{seg_text}".',
            )

    return RequestTargetValidationResult(valid=True)


def sort_canonical_permissions(permissions: Sequence[str]) -> str:
    unique = sorted({p.strip() for p in permissions if p.strip()})
    return ",".join(unique)


def encode_length_prefixed_field(value: str | bytes) -> bytes:
    payload = value if isinstance(value, bytes) else value.encode("utf-8")
    return struct.pack(">I", len(payload)) + payload


def build_s2s_canonical_bytes(
    *,
    key_id: str,
    key_version: int,
    method: str,
    raw_request_target: bytes | str,
    body_sha256_hex: str,
    timestamp: str,
    nonce: str,
    request_id: str,
    user_id: str,
    workspace_id: str,
    workspace_role: WorkspaceRole,
    permissions: Sequence[str],
) -> bytes:
    """Builds exact length-prefixed canonical bytes for cws-s2s-v1 HMAC-SHA-256 signing."""
    check = validate_raw_request_target(raw_request_target)
    if not check.valid:
        raise ValueError(check.reason or "Invalid raw request target")

    target_bytes = (
        raw_request_target
        if isinstance(raw_request_target, bytes)
        else raw_request_target.encode("ascii")
    )

    fields: list[str | bytes] = [
        S2S_PROTOCOL_DOMAIN,
        key_id,
        str(key_version),
        method.upper(),
        target_bytes,
        body_sha256_hex.lower(),
        timestamp,
        nonce,
        request_id,
        user_id,
        workspace_id,
        workspace_role,
        sort_canonical_permissions(permissions),
    ]
    return b"".join(encode_length_prefixed_field(f) for f in fields)
