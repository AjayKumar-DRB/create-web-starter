from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Protocol

ML_KEM_ALGORITHM = "ML-KEM-768"
ENVELOPE_ALGORITHM_ID = "ML-KEM-768+HKDF-SHA-384+AES-256-GCM"
KEYPAIR_FORMAT_V1 = "cws-mlkem-keypair-v1"
HKDF_INFO_PREFIX = b"cws-ai-byok-wrap-v1|"

ML_KEM_768_SEED_BYTES = 64
ML_KEM_768_PUBLIC_KEY_BYTES = 1184
ML_KEM_768_CIPHERTEXT_BYTES = 1088
ML_KEM_768_SHARED_SECRET_BYTES = 32
DEK_BYTES = 32
GCM_IV_BYTES = 12
GCM_TAG_BYTES = 16

ByokCredentialStatus = Literal["active", "revoked", "invalid", "deleted"]


class ByokCryptoError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


@dataclass(frozen=True)
class EncryptedCredentialEnvelope:
    installation_id: str
    workspace_id: str
    provider: str
    credential_id: str
    credential_format_version: int
    wrap_format_version: int
    algorithm: str
    kem_key_id: str
    kem_key_version: int
    ciphertext: bytes
    data_iv: bytes
    data_auth_tag: bytes
    wrapped_dek: bytes
    wrap_iv: bytes
    wrap_auth_tag: bytes
    kem_ciphertext: bytes


@dataclass(frozen=True)
class EncapsulationResult:
    kem_key_id: str
    kem_key_version: int
    kem_ciphertext: bytes
    shared_secret: bytes


class MlKemKeyProvider(Protocol):
    @property
    def kind(self) -> str: ...

    def get_active_key_ref(self) -> tuple[str, int]: ...

    def encapsulate(
        self, kem_key_id: str | None = None, kem_key_version: int | None = None
    ) -> EncapsulationResult: ...

    def decapsulate(
        self, kem_key_id: str, kem_key_version: int, kem_ciphertext: bytes
    ) -> bytes: ...

    def health_check(self) -> None: ...
