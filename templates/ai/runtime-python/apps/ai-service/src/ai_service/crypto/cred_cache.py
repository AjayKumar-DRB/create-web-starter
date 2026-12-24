from __future__ import annotations

import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass

from .types import ByokCredentialStatus, ByokCryptoError


@dataclass(frozen=True)
class AuthoritativeCredentialMeta:
    id: str
    workspace_id: str
    provider: str
    status: ByokCredentialStatus
    credential_version: int
    kem_key_version: int


class ByokCredentialCache:
    """Bounded process-local plaintext credential cache (default TTL 60s, max 500).

    NEVER bypasses authoritative DB status + credential_version checks.
    Setting ttl_seconds=0 disables caching (strict per-request decryption).
    """

    def __init__(
        self,
        *,
        ttl_seconds: float = 60.0,
        max_entries: int = 500,
        now_fn: Callable[[], float] | None = None,
    ) -> None:
        if ttl_seconds < 0:
            raise ValueError("ttl_seconds must be >= 0")
        if max_entries < 0:
            raise ValueError("max_entries must be >= 0")
        self._ttl = ttl_seconds
        self._max_entries = max_entries
        self._now = now_fn or time.monotonic
        self._entries: OrderedDict[str, tuple[str, float]] = OrderedDict()

    @staticmethod
    def _make_key(meta: AuthoritativeCredentialMeta) -> str:
        return f"{meta.workspace_id}:{meta.provider}:{meta.id}:{meta.credential_version}:{meta.kem_key_version}"

    def get(self, meta: AuthoritativeCredentialMeta) -> str | None:
        if self._ttl == 0 or self._max_entries == 0:
            return None
        key = self._make_key(meta)
        entry = self._entries.get(key)
        if entry is None:
            return None
        plaintext, expires_at = entry
        if self._now() >= expires_at:
            self._entries.pop(key, None)
            return None
        self._entries.move_to_end(key)
        return plaintext

    def set(self, meta: AuthoritativeCredentialMeta, plaintext_key: str) -> None:
        if self._ttl == 0 or self._max_entries == 0:
            return
        self.invalidate_provider(meta.workspace_id, meta.provider)
        while len(self._entries) >= self._max_entries:
            self._entries.popitem(last=False)
        self._entries[self._make_key(meta)] = (plaintext_key, self._now() + self._ttl)

    def invalidate_provider(self, workspace_id: str, provider: str) -> None:
        prefix = f"{workspace_id}:{provider}:"
        for k in [k for k in self._entries if k.startswith(prefix)]:
            self._entries.pop(k, None)

    def clear(self) -> None:
        self._entries.clear()

    @property
    def size(self) -> int:
        return len(self._entries)


def resolve_byok_or_app_key(
    *,
    workspace_id: str,
    provider: str,
    allow_app_key_fallback: bool,
    app_env_key: str | None,
    cache: ByokCredentialCache,
    fetch_authoritative_meta: Callable[[], AuthoritativeCredentialMeta | None],
    decrypt_current: Callable[[AuthoritativeCredentialMeta], str],
) -> tuple[str, str, int | None]:
    """Resolves (api_key, source, credential_version) per Rev. 5.3 Section E.8."""
    try:
        meta = fetch_authoritative_meta()
    except Exception as err:
        raise ByokCryptoError(
            "SERVICE_UNAVAILABLE",
            "Operational database unavailable; failing closed without using cached or fallback credentials.",
            retryable=True,
        ) from err

    if meta is None:
        if allow_app_key_fallback and app_env_key:
            return (app_env_key, "app", None)
        raise ByokCryptoError(
            "PROVIDER_NOT_CONFIGURED", f'No provider credential configured for "{provider}".'
        )

    if meta.status == "revoked":
        cache.invalidate_provider(workspace_id, provider)
        raise ByokCryptoError("BYOK_KEY_INACTIVE", f'BYOK credential for "{provider}" is revoked.')
    if meta.status == "invalid":
        cache.invalidate_provider(workspace_id, provider)
        raise ByokCryptoError(
            "BYOK_INVALID_KEY", f'BYOK credential for "{provider}" is marked invalid.'
        )
    if meta.status == "deleted":
        cache.invalidate_provider(workspace_id, provider)
        raise ByokCryptoError(
            "BYOK_KEY_DELETED", f'BYOK credential for "{provider}" was deleted (tombstoned).'
        )

    cached = cache.get(meta)
    if cached is not None:
        return (cached, "byok", meta.credential_version)

    cache.invalidate_provider(workspace_id, provider)
    plaintext = decrypt_current(meta)
    cache.set(meta, plaintext)
    return (plaintext, "byok", meta.credential_version)
