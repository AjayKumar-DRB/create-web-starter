"""cws-s2s-v1 HMAC-SHA-256 key ring with strict validation and rotation lifecycle."""

from __future__ import annotations

import base64
import json
import re
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from ..contracts import S2S_MIN_KEY_BYTES, S2sKeyStatus

_KNOWN_PLACEHOLDER_PATTERNS = (
    re.compile(r"replace-with", re.IGNORECASE),
    re.compile(r"changeme", re.IGNORECASE),
    re.compile(r"example", re.IGNORECASE),
    re.compile(r"placeholder", re.IGNORECASE),
    re.compile(r"^dev-secret$", re.IGNORECASE),
)
_KEY_ID_RE = re.compile(r"^[a-zA-Z0-9._:-]{1,128}$")
_VALID_STATUSES = frozenset({"active", "verify_only", "retired"})


@dataclass
class LoadedS2sKey:
    key_id: str
    key_version: int
    secret: bytearray
    status: S2sKeyStatus
    not_before_ms: float | None = None
    expires_at_ms: float | None = None


def _parse_iso_ms(raw: Any, field_name: str, slot: str) -> float | None:
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ValueError(f"S2S key {slot} field '{field_name}' must be an ISO datetime string.")
    normalized = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        raise ValueError(f"S2S key {slot} field '{field_name}' must include timezone offset.")
    return dt.timestamp() * 1000.0


class S2sKeyRing:
    def __init__(self, raw_json: str) -> None:
        try:
            parsed = json.loads(raw_json)
        except Exception as err:
            raise ValueError("AI_S2S_KEYS JSON could not be parsed") from err

        if not isinstance(parsed, dict) or parsed.get("format") != "cws-s2s-keys-v1":
            raise ValueError("AI_S2S_KEYS must have format 'cws-s2s-keys-v1'.")
        raw_keys = parsed.get("keys")
        if not isinstance(raw_keys, list) or len(raw_keys) == 0:
            raise ValueError("AI_S2S_KEYS must contain a non-empty 'keys' array.")

        self._keys: dict[str, LoadedS2sKey] = {}
        for entry in raw_keys:
            if not isinstance(entry, dict):
                raise ValueError("Each S2S key entry must be an object.")
            key_id = entry.get("keyId")
            key_version = entry.get("keyVersion")
            secret_b64 = entry.get("secretBase64")
            status = entry.get("status")

            if not isinstance(key_id, str) or not _KEY_ID_RE.match(key_id):
                raise ValueError(f"Invalid S2S keyId: {key_id!r}")
            if not isinstance(key_version, int) or isinstance(key_version, bool) or key_version < 1:
                raise ValueError(f"Invalid S2S keyVersion for {key_id}: {key_version!r}")
            if not isinstance(status, str) or status not in _VALID_STATUSES:
                raise ValueError(f"Invalid S2S key status for {key_id}#{key_version}: {status!r}")
            if not isinstance(secret_b64, str) or not secret_b64:
                raise ValueError(f"Missing secretBase64 for {key_id}#{key_version}.")

            slot = f"{key_id}#{key_version}"
            if slot in self._keys:
                raise ValueError(f"Duplicate S2S signing key entry: {slot}")
            if any(pat.search(secret_b64) for pat in _KNOWN_PLACEHOLDER_PATTERNS):
                raise ValueError(f"S2S signing key {slot} contains a disallowed placeholder value.")

            try:
                secret_bytes = base64.b64decode(secret_b64, validate=False)
            except Exception as err:
                raise ValueError(f"S2S signing key {slot} secretBase64 is invalid base64.") from err
            if len(secret_bytes) < S2S_MIN_KEY_BYTES:
                raise ValueError(
                    f"S2S signing key {slot} must decode to at least {S2S_MIN_KEY_BYTES} bytes (got {len(secret_bytes)})."
                )

            self._keys[slot] = LoadedS2sKey(
                key_id=key_id,
                key_version=key_version,
                secret=bytearray(secret_bytes),
                status=status,  # type: ignore[arg-type]
                not_before_ms=_parse_iso_ms(entry.get("notBefore"), "notBefore", slot),
                expires_at_ms=_parse_iso_ms(entry.get("expiresAt"), "expiresAt", slot),
            )

    def get_verification_key(
        self, key_id: str, key_version: int, now_ms: float | None = None
    ) -> LoadedS2sKey | None:
        entry = self._keys.get(f"{key_id}#{key_version}")
        if entry is None or entry.status == "retired":
            return None
        current_ms = time.time() * 1000.0 if now_ms is None else now_ms
        if entry.not_before_ms is not None and current_ms < entry.not_before_ms:
            return None
        if entry.expires_at_ms is not None and current_ms >= entry.expires_at_ms:
            return None
        return entry

    def destroy(self) -> None:
        for entry in self._keys.values():
            for i in range(len(entry.secret)):
                entry.secret[i] = 0
        self._keys.clear()
