from __future__ import annotations

import struct

from .types import ENVELOPE_ALGORITHM_ID


def _encode_field(value: str) -> bytes:
    payload = value.encode("utf-8")
    return struct.pack(">I", len(payload)) + payload


def _assert_non_empty(label: str, value: str) -> None:
    if not value or not value.strip():
        raise ValueError(f'AAD field "{label}" must be a non-empty string')


def build_data_aad(
    *,
    credential_format_version: int,
    installation_id: str,
    workspace_id: str,
    provider: str,
    credential_id: str,
) -> bytes:
    """Immutable credential-ciphertext AAD (excludes kem_key_id / kem_key_version)."""
    _assert_non_empty("installation_id", installation_id)
    _assert_non_empty("workspace_id", workspace_id)
    _assert_non_empty("provider", provider)
    _assert_non_empty("credential_id", credential_id)

    return b"".join(
        [
            _encode_field("cws-ai-cred"),
            _encode_field(str(credential_format_version)),
            _encode_field(installation_id),
            _encode_field(workspace_id),
            _encode_field(provider),
            _encode_field(credential_id),
        ]
    )


def build_wrap_aad(
    *,
    wrap_format_version: int,
    credential_format_version: int,
    installation_id: str,
    workspace_id: str,
    provider: str,
    credential_id: str,
    kem_key_id: str,
    kem_key_version: int,
    algorithm: str = ENVELOPE_ALGORITHM_ID,
) -> bytes:
    """Versioned wrapped-DEK AAD binding identity + KEM key ID/version + algorithm."""
    _assert_non_empty("installation_id", installation_id)
    _assert_non_empty("workspace_id", workspace_id)
    _assert_non_empty("provider", provider)
    _assert_non_empty("credential_id", credential_id)
    _assert_non_empty("kem_key_id", kem_key_id)

    return b"".join(
        [
            _encode_field("cws-ai-wrap"),
            _encode_field(str(wrap_format_version)),
            _encode_field(str(credential_format_version)),
            _encode_field(installation_id),
            _encode_field(workspace_id),
            _encode_field(provider),
            _encode_field(credential_id),
            _encode_field(kem_key_id),
            _encode_field(str(kem_key_version)),
            _encode_field(algorithm),
        ]
    )
