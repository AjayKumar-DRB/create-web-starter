from __future__ import annotations

import hashlib
import os

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .aad import build_data_aad, build_wrap_aad
from .types import (
    DEK_BYTES,
    ENVELOPE_ALGORITHM_ID,
    GCM_IV_BYTES,
    GCM_TAG_BYTES,
    HKDF_INFO_PREFIX,
    ByokCryptoError,
    EncryptedCredentialEnvelope,
    MlKemKeyProvider,
)


def _derive_kek(shared_secret: bytes, kem_ciphertext: bytes, wrap_aad: bytes) -> bytes:
    salt = hashlib.sha256(kem_ciphertext).digest()
    info = HKDF_INFO_PREFIX + wrap_aad
    hkdf = HKDF(algorithm=hashes.SHA384(), length=DEK_BYTES, salt=salt, info=info)
    return hkdf.derive(shared_secret)


def _aes_gcm_encrypt(key: bytes, iv: bytes, plaintext: bytes, aad: bytes) -> tuple[bytes, bytes]:
    ct_and_tag = AESGCM(key).encrypt(iv, plaintext, aad)
    return ct_and_tag[:-GCM_TAG_BYTES], ct_and_tag[-GCM_TAG_BYTES:]


def _aes_gcm_decrypt(
    key: bytes, iv: bytes, ciphertext: bytes, auth_tag: bytes, aad: bytes
) -> bytes:
    return AESGCM(key).decrypt(iv, ciphertext + auth_tag, aad)


def encrypt_credential_envelope(
    *,
    plaintext_api_key: str,
    installation_id: str,
    workspace_id: str,
    provider: str,
    credential_id: str,
    key_provider: MlKemKeyProvider,
    credential_format_version: int = 1,
    wrap_format_version: int = 1,
) -> EncryptedCredentialEnvelope:
    data_aad = build_data_aad(
        credential_format_version=credential_format_version,
        installation_id=installation_id,
        workspace_id=workspace_id,
        provider=provider,
        credential_id=credential_id,
    )
    dek = os.urandom(DEK_BYTES)
    data_iv = os.urandom(GCM_IV_BYTES)
    wrap_iv = os.urandom(GCM_IV_BYTES)
    ciphertext, data_tag = _aes_gcm_encrypt(dek, data_iv, plaintext_api_key.encode("utf-8"), data_aad)

    encap = key_provider.encapsulate()
    wrap_aad = build_wrap_aad(
        wrap_format_version=wrap_format_version,
        credential_format_version=credential_format_version,
        installation_id=installation_id,
        workspace_id=workspace_id,
        provider=provider,
        credential_id=credential_id,
        kem_key_id=encap.kem_key_id,
        kem_key_version=encap.kem_key_version,
        algorithm=ENVELOPE_ALGORITHM_ID,
    )
    kek = _derive_kek(encap.shared_secret, encap.kem_ciphertext, wrap_aad)
    wrapped_dek, wrap_tag = _aes_gcm_encrypt(kek, wrap_iv, dek, wrap_aad)

    return EncryptedCredentialEnvelope(
        installation_id=installation_id,
        workspace_id=workspace_id,
        provider=provider,
        credential_id=credential_id,
        credential_format_version=credential_format_version,
        wrap_format_version=wrap_format_version,
        algorithm=ENVELOPE_ALGORITHM_ID,
        kem_key_id=encap.kem_key_id,
        kem_key_version=encap.kem_key_version,
        ciphertext=ciphertext,
        data_iv=data_iv,
        data_auth_tag=data_tag,
        wrapped_dek=wrapped_dek,
        wrap_iv=wrap_iv,
        wrap_auth_tag=wrap_tag,
        kem_ciphertext=encap.kem_ciphertext,
    )


def decrypt_credential_envelope(
    envelope: EncryptedCredentialEnvelope, key_provider: MlKemKeyProvider
) -> str:
    if envelope.algorithm != ENVELOPE_ALGORITHM_ID:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED",
            f"Unsupported BYOK envelope algorithm: {envelope.algorithm}",
        )

    wrap_aad = build_wrap_aad(
        wrap_format_version=envelope.wrap_format_version,
        credential_format_version=envelope.credential_format_version,
        installation_id=envelope.installation_id,
        workspace_id=envelope.workspace_id,
        provider=envelope.provider,
        credential_id=envelope.credential_id,
        kem_key_id=envelope.kem_key_id,
        kem_key_version=envelope.kem_key_version,
        algorithm=envelope.algorithm,
    )
    data_aad = build_data_aad(
        credential_format_version=envelope.credential_format_version,
        installation_id=envelope.installation_id,
        workspace_id=envelope.workspace_id,
        provider=envelope.provider,
        credential_id=envelope.credential_id,
    )

    shared_secret = key_provider.decapsulate(
        envelope.kem_key_id, envelope.kem_key_version, envelope.kem_ciphertext
    )
    try:
        kek = _derive_kek(shared_secret, envelope.kem_ciphertext, wrap_aad)
        dek = _aes_gcm_decrypt(
            kek, envelope.wrap_iv, envelope.wrapped_dek, envelope.wrap_auth_tag, wrap_aad
        )
        plaintext = _aes_gcm_decrypt(
            dek, envelope.data_iv, envelope.ciphertext, envelope.data_auth_tag, data_aad
        )
        return plaintext.decode("utf-8")
    except ByokCryptoError:
        raise
    except Exception as err:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED",
            "Stored provider credential could not be decrypted. Verify active ML-KEM key configuration.",
        ) from err


def rewrap_credential_envelope(
    *,
    envelope: EncryptedCredentialEnvelope,
    key_provider: MlKemKeyProvider,
    target_kem_key_id: str | None = None,
    target_kem_key_version: int | None = None,
) -> EncryptedCredentialEnvelope:
    """Non-destructive wrap-only DEK rotation preserving ciphertext, data_iv, data_auth_tag & data_aad."""
    if envelope.algorithm != ENVELOPE_ALGORITHM_ID:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED",
            f"Unsupported BYOK envelope algorithm: {envelope.algorithm}",
        )

    old_wrap_aad = build_wrap_aad(
        wrap_format_version=envelope.wrap_format_version,
        credential_format_version=envelope.credential_format_version,
        installation_id=envelope.installation_id,
        workspace_id=envelope.workspace_id,
        provider=envelope.provider,
        credential_id=envelope.credential_id,
        kem_key_id=envelope.kem_key_id,
        kem_key_version=envelope.kem_key_version,
        algorithm=envelope.algorithm,
    )
    old_ss = key_provider.decapsulate(
        envelope.kem_key_id, envelope.kem_key_version, envelope.kem_ciphertext
    )
    try:
        old_kek = _derive_kek(old_ss, envelope.kem_ciphertext, old_wrap_aad)
        dek = _aes_gcm_decrypt(
            old_kek, envelope.wrap_iv, envelope.wrapped_dek, envelope.wrap_auth_tag, old_wrap_aad
        )
        encap = key_provider.encapsulate(target_kem_key_id, target_kem_key_version)
        new_wrap_aad = build_wrap_aad(
            wrap_format_version=envelope.wrap_format_version,
            credential_format_version=envelope.credential_format_version,
            installation_id=envelope.installation_id,
            workspace_id=envelope.workspace_id,
            provider=envelope.provider,
            credential_id=envelope.credential_id,
            kem_key_id=encap.kem_key_id,
            kem_key_version=encap.kem_key_version,
            algorithm=ENVELOPE_ALGORITHM_ID,
        )
        new_kek = _derive_kek(encap.shared_secret, encap.kem_ciphertext, new_wrap_aad)
        new_wrap_iv = os.urandom(GCM_IV_BYTES)
        new_wrapped_dek, new_wrap_tag = _aes_gcm_encrypt(new_kek, new_wrap_iv, dek, new_wrap_aad)
        return EncryptedCredentialEnvelope(
            installation_id=envelope.installation_id,
            workspace_id=envelope.workspace_id,
            provider=envelope.provider,
            credential_id=envelope.credential_id,
            credential_format_version=envelope.credential_format_version,
            wrap_format_version=envelope.wrap_format_version,
            algorithm=envelope.algorithm,
            kem_key_id=encap.kem_key_id,
            kem_key_version=encap.kem_key_version,
            ciphertext=envelope.ciphertext,
            data_iv=envelope.data_iv,
            data_auth_tag=envelope.data_auth_tag,
            wrapped_dek=new_wrapped_dek,
            wrap_iv=new_wrap_iv,
            wrap_auth_tag=new_wrap_tag,
            kem_ciphertext=encap.kem_ciphertext,
        )
    except ByokCryptoError:
        raise
    except Exception as err:
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Failed to rewrap credential DEK") from err
