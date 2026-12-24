from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from .types import (
    ML_KEM_768_CIPHERTEXT_BYTES,
    ML_KEM_768_SHARED_SECRET_BYTES,
    ByokCryptoError,
    EncapsulationResult,
)

UNSUPPORTED_AWS_ML_KEM_REGIONS = frozenset(
    {
        "me-central-1",  # Middle East (UAE)
        "me-south-1",  # Middle East (Bahrain)
        "cn-north-1",  # China (Beijing)
        "cn-northwest-1",  # China (Ningxia)
    }
)

_TRANSIENT_CODES = frozenset(
    {
        "ThrottlingException",
        "KMSInternalException",
        "ServiceUnavailableException",
        "RequestTimeout",
        "TimeoutError",
    }
)


class BotoKmsClient(Protocol):
    """Matches verified boto3 1.45.7 KMS ML-KEM API shapes."""

    def describe_key(self, *, KeyId: str) -> dict[str, Any]: ...

    def encapsulate(self, *, KeyId: str, EncapsulationAlgorithm: str) -> dict[str, Any]: ...

    def decapsulate(
        self,
        *,
        KeyId: str,
        EncapsulationAlgorithm: str,
        SharedSecretCiphertextBlob: bytes,
    ) -> dict[str, Any]: ...


@dataclass(frozen=True)
class AwsKmsKeyEntry:
    key_arn: str
    key_version: int


def _is_transient(err: Exception) -> bool:
    code = getattr(err, "response", {}).get("Error", {}).get("Code", "")
    return code in _TRANSIENT_CODES or type(err).__name__ in _TRANSIENT_CODES


class AwsKmsMlKemKeyProvider:
    """Production AWS KMS adapter using native Encapsulate / Decapsulate (ML_KEM_768)."""

    kind = "aws-kms"

    def __init__(
        self,
        *,
        client: BotoKmsClient,
        region: str,
        active_key_arn: str,
        active_key_version: int,
        legacy_keys: list[AwsKmsKeyEntry] | None = None,
    ) -> None:
        if region in UNSUPPORTED_AWS_ML_KEM_REGIONS:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f'AWS KMS ML-KEM-768 is not supported in region "{region}".',
            )
        self._client = client
        self._active_key_arn = active_key_arn
        self._active_key_version = active_key_version
        self._allowed: set[tuple[str, int]] = {(active_key_arn, active_key_version)}
        for entry in legacy_keys or []:
            self._allowed.add((entry.key_arn, entry.key_version))

    def get_active_key_ref(self) -> tuple[str, int]:
        return (self._active_key_arn, self._active_key_version)

    def health_check(self) -> None:
        try:
            resp = self._client.describe_key(KeyId=self._active_key_arn)
        except Exception as err:
            transient = _is_transient(err)
            raise ByokCryptoError(
                "SERVICE_UNAVAILABLE" if transient else "BYOK_DECRYPTION_FAILED",
                "AWS KMS DescribeKey check failed for active ML-KEM-768 key",
                retryable=transient,
            ) from err
        meta = resp.get("KeyMetadata") or {}
        if (
            meta.get("KeyState") != "Enabled"
            or meta.get("KeySpec") != "ML_KEM_768"
            or meta.get("KeyUsage") != "ENCAPSULATE_DECAPSULATE"
        ):
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f"Invalid active KMS key state/spec/usage (state={meta.get('KeyState')}, spec={meta.get('KeySpec')}, usage={meta.get('KeyUsage')})",
            )

    def encapsulate(
        self, kem_key_id: str | None = None, kem_key_version: int | None = None
    ) -> EncapsulationResult:
        key_arn = kem_key_id if kem_key_id is not None else self._active_key_arn
        key_version = kem_key_version if kem_key_version is not None else self._active_key_version
        if (key_arn, key_version) not in self._allowed:
            raise ByokCryptoError("BYOK_DECRYPTION_FAILED", f"KMS key not configured: {key_arn}")

        try:
            resp = self._client.encapsulate(KeyId=key_arn, EncapsulationAlgorithm="ML_KEM")
        except Exception as err:
            transient = _is_transient(err)
            raise ByokCryptoError(
                "SERVICE_UNAVAILABLE" if transient else "BYOK_DECRYPTION_FAILED",
                "AWS KMS Encapsulate failed",
                retryable=transient,
            ) from err

        ss = resp.get("SharedSecret")
        ct = resp.get("SharedSecretCiphertextBlob")
        if (
            not isinstance(ss, (bytes, bytearray))
            or not isinstance(ct, (bytes, bytearray))
            or len(ss) != ML_KEM_768_SHARED_SECRET_BYTES
            or len(ct) != ML_KEM_768_CIPHERTEXT_BYTES
        ):
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED", "Unexpected AWS KMS Encapsulate output byte lengths"
            )
        return EncapsulationResult(
            kem_key_id=key_arn,
            kem_key_version=key_version,
            kem_ciphertext=bytes(ct),
            shared_secret=bytes(ss),
        )

    def decapsulate(self, kem_key_id: str, kem_key_version: int, kem_ciphertext: bytes) -> bytes:
        if (kem_key_id, kem_key_version) not in self._allowed:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f"KMS decryption key not configured: {kem_key_id}#{kem_key_version}",
            )
        if len(kem_ciphertext) != ML_KEM_768_CIPHERTEXT_BYTES:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED",
                f"Invalid ML-KEM-768 ciphertext length: {len(kem_ciphertext)}",
            )

        try:
            resp = self._client.decapsulate(
                KeyId=kem_key_id,
                EncapsulationAlgorithm="ML_KEM",
                SharedSecretCiphertextBlob=kem_ciphertext,
            )
        except Exception as err:
            transient = _is_transient(err)
            raise ByokCryptoError(
                "SERVICE_UNAVAILABLE" if transient else "BYOK_DECRYPTION_FAILED",
                "AWS KMS Decapsulate failed",
                retryable=transient,
            ) from err

        ss = resp.get("SharedSecret")
        if not isinstance(ss, (bytes, bytearray)) or len(ss) != ML_KEM_768_SHARED_SECRET_BYTES:
            raise ByokCryptoError(
                "BYOK_DECRYPTION_FAILED", "Unexpected AWS KMS Decapsulate shared secret length"
            )
        # Note: KMS implicit rejection returns a pseudo-random 32B secret for altered matching-length
        # ciphertexts; the wrapped-DEK AES-256-GCM tag catches it deterministically.
        return bytes(ss)
