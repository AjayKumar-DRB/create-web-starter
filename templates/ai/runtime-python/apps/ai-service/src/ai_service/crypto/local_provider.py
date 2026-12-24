from __future__ import annotations

import json
import logging

from .keyfile_format import ParsedLocalKeypair, parse_and_validate_keypair_file
from .types import (
    ML_KEM_768_CIPHERTEXT_BYTES,
    ML_KEM_768_SHARED_SECRET_BYTES,
    ByokCryptoError,
    EncapsulationResult,
)

logger = logging.getLogger(__name__)


class LocalFileMlKemKeyProvider:
    kind = "local-file"

    def __init__(
        self,
        *,
        key_files: list[str],
        active_key_id: str,
        active_key_version: int,
        is_production: bool,
        allow_local_keyfile_in_prod: bool = False,
    ) -> None:
        if is_production and not allow_local_keyfile_in_prod:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                "LocalFileMlKemKeyProvider is disallowed in production unless AI_ALLOW_LOCAL_KEYFILE_IN_PROD=true is explicitly set.",
            )
        if is_production and allow_local_keyfile_in_prod:
            logger.warning(
                json.dumps(
                    {
                        "component": "ai-crypto",
                        "event": "local_keyfile_in_production_opt_in",
                        "warning": "Using software local ML-KEM keyfile instead of HSM-backed AWS KMS.",
                    }
                )
            )
        if not key_files:
            raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "At least one ML-KEM keyfile is required")

        self._keys: dict[tuple[str, int], ParsedLocalKeypair] = {}
        for path in key_files:
            with open(path, encoding="utf-8") as fh:
                parsed = parse_and_validate_keypair_file(fh.read())
            slot = (parsed.kem_key_id, parsed.kem_key_version)
            if slot in self._keys:
                raise ByokCryptoError(
                    "BYOK_DECRYPTION_FAILED", f"Duplicate ML-KEM key entry loaded for {slot}"
                )
            self._keys[slot] = parsed

        self._active_key_id = active_key_id
        self._active_key_version = active_key_version
        if (active_key_id, active_key_version) not in self._keys:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f"Active ML-KEM key {(active_key_id, active_key_version)} not found in loaded keyfiles",
            )

    def get_active_key_ref(self) -> tuple[str, int]:
        return (self._active_key_id, self._active_key_version)

    def encapsulate(
        self, kem_key_id: str | None = None, kem_key_version: int | None = None
    ) -> EncapsulationResult:
        key_id = kem_key_id if kem_key_id is not None else self._active_key_id
        version = kem_key_version if kem_key_version is not None else self._active_key_version
        entry = self._keys.get((key_id, version))
        if entry is None:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED", f"ML-KEM encapsulation key not found: {(key_id, version)}"
            )
        # Verified live on cryptography 51.0.1: returns (shared_secret[32], ciphertext[1088]).
        shared_secret, ciphertext = entry.public_key.encapsulate()
        if (
            len(shared_secret) != ML_KEM_768_SHARED_SECRET_BYTES
            or len(ciphertext) != ML_KEM_768_CIPHERTEXT_BYTES
        ):
            raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Unexpected ML-KEM encapsulate output size")
        return EncapsulationResult(
            kem_key_id=key_id,
            kem_key_version=version,
            kem_ciphertext=ciphertext,
            shared_secret=shared_secret,
        )

    def decapsulate(self, kem_key_id: str, kem_key_version: int, kem_ciphertext: bytes) -> bytes:
        entry = self._keys.get((kem_key_id, kem_key_version))
        if entry is None:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f"ML-KEM decapsulation key not found: {(kem_key_id, kem_key_version)}",
            )
        if len(kem_ciphertext) != ML_KEM_768_CIPHERTEXT_BYTES:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f"Invalid ML-KEM-768 ciphertext length: {len(kem_ciphertext)}",
            )
        try:
            return entry.private_key.decapsulate(kem_ciphertext)
        except Exception as err:
            raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "ML-KEM decapsulation failed") from err

    def health_check(self) -> None:
        if (self._active_key_id, self._active_key_version) not in self._keys:
            raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Active ML-KEM key unavailable")
