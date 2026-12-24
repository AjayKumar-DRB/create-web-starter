from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from typing import Any

from cryptography.hazmat.primitives.asymmetric import mlkem

from .types import (
    KEYPAIR_FORMAT_V1,
    ML_KEM_768_PUBLIC_KEY_BYTES,
    ML_KEM_768_SEED_BYTES,
    ML_KEM_ALGORITHM,
    ByokCryptoError,
)


@dataclass(frozen=True)
class ParsedLocalKeypair:
    kem_key_id: str
    kem_key_version: int
    seed: bytes
    public_key_bytes: bytes
    private_key: mlkem.MLKEM768PrivateKey
    public_key: mlkem.MLKEM768PublicKey


def parse_and_validate_keypair_file(raw_json: str) -> ParsedLocalKeypair:
    try:
        obj = json.loads(raw_json)
    except ValueError as err:
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Invalid ML-KEM keypair JSON") from err

    if not isinstance(obj, dict):
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "ML-KEM keypair file must be a JSON object")
    if obj.get("format") != KEYPAIR_FORMAT_V1:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED", f"Unsupported ML-KEM keypair format: {obj.get('format')}"
        )
    if obj.get("algorithm") != ML_KEM_ALGORITHM:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED", f"Unsupported ML-KEM algorithm: {obj.get('algorithm')}"
        )
    if obj.get("privateSeedEncoding") != "raw-seed" or obj.get("publicKeyEncoding") != "raw-public":
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Unsupported ML-KEM raw key encoding")
    if (
        obj.get("privateSeedLength") != ML_KEM_768_SEED_BYTES
        or obj.get("publicKeyLength") != ML_KEM_768_PUBLIC_KEY_BYTES
    ):
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Unexpected ML-KEM declared key lengths")

    kem_key_id = obj.get("kemKeyId")
    kem_key_version = obj.get("kemKeyVersion")
    if (
        not isinstance(kem_key_id, str)
        or not kem_key_id.strip()
        or not isinstance(kem_key_version, int)
        or isinstance(kem_key_version, bool)
        or kem_key_version < 1
    ):
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Invalid kemKeyId or kemKeyVersion")

    seed_b64 = obj.get("privateSeedBase64")
    pub_b64 = obj.get("publicKeyBase64")
    if not isinstance(seed_b64, str) or not isinstance(pub_b64, str):
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Missing base64 key fields")

    try:
        seed = base64.b64decode(seed_b64, validate=True)
        pub = base64.b64decode(pub_b64, validate=True)
    except ValueError as err:
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Invalid base64 key encoding") from err

    if len(seed) != ML_KEM_768_SEED_BYTES:
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", f"Invalid ML-KEM-768 seed length: {len(seed)}")
    if len(pub) != ML_KEM_768_PUBLIC_KEY_BYTES:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED", f"Invalid ML-KEM-768 public key length: {len(pub)}"
        )

    try:
        private_key = mlkem.MLKEM768PrivateKey.from_seed_bytes(seed)
        public_key = mlkem.MLKEM768PublicKey.from_public_bytes(pub)
        derived_pub = private_key.public_key().public_bytes_raw()
    except Exception as err:
        raise ByokCryptoError("BYOK_DECRYPTION_FAILED", "Failed to import ML-KEM-768 raw key") from err

    if len(derived_pub) != ML_KEM_768_PUBLIC_KEY_BYTES or derived_pub != pub:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED", "Derived ML-KEM-768 public key does not match stored public key"
        )

    return ParsedLocalKeypair(
        kem_key_id=kem_key_id,
        kem_key_version=kem_key_version,
        seed=seed,
        public_key_bytes=pub,
        private_key=private_key,
        public_key=public_key,
    )


def generate_local_keypair_record(kem_key_id: str, kem_key_version: int = 1) -> dict[str, Any]:
    private_key = mlkem.MLKEM768PrivateKey.generate()
    seed = private_key.private_bytes_raw()
    pub = private_key.public_key().public_bytes_raw()
    reimported = mlkem.MLKEM768PrivateKey.from_seed_bytes(seed)
    if reimported.public_key().public_bytes_raw() != pub:
        raise ByokCryptoError(
            "BYOK_DECRYPTION_FAILED",
            "Generated ML-KEM-768 keypair failed derived public-key verification",
        )
    return {
        "format": KEYPAIR_FORMAT_V1,
        "algorithm": ML_KEM_ALGORITHM,
        "kemKeyId": kem_key_id,
        "kemKeyVersion": kem_key_version,
        "privateSeedEncoding": "raw-seed",
        "publicKeyEncoding": "raw-public",
        "privateSeedLength": ML_KEM_768_SEED_BYTES,
        "publicKeyLength": ML_KEM_768_PUBLIC_KEY_BYTES,
        "publicKeyBase64": base64.b64encode(pub).decode("ascii"),
        "privateSeedBase64": base64.b64encode(seed).decode("ascii"),
    }
