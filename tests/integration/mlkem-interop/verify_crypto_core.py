import base64
import json
import os
import sys

sys.path.insert(0, "/py-src")
from ai_service.crypto import (
    AuthoritativeCredentialMeta,
    AwsKmsMlKemKeyProvider,
    ByokCredentialCache,
    ByokCryptoError,
    EncryptedCredentialEnvelope,
    LocalFileMlKemKeyProvider,
    decrypt_credential_envelope,
    encrypt_credential_envelope,
    resolve_byok_or_app_key,
    rewrap_credential_envelope,
)
from cryptography.hazmat.primitives.asymmetric import mlkem


def env_to_json(e: EncryptedCredentialEnvelope) -> str:
    return json.dumps(
        {
            "installationId": e.installation_id,
            "workspaceId": e.workspace_id,
            "provider": e.provider,
            "credentialId": e.credential_id,
            "credentialFormatVersion": e.credential_format_version,
            "wrapFormatVersion": e.wrap_format_version,
            "algorithm": e.algorithm,
            "kemKeyId": e.kem_key_id,
            "kemKeyVersion": e.kem_key_version,
            "ciphertext": base64.b64encode(e.ciphertext).decode("ascii"),
            "dataIv": base64.b64encode(e.data_iv).decode("ascii"),
            "dataAuthTag": base64.b64encode(e.data_auth_tag).decode("ascii"),
            "wrappedDek": base64.b64encode(e.wrapped_dek).decode("ascii"),
            "wrapIv": base64.b64encode(e.wrap_iv).decode("ascii"),
            "wrapAuthTag": base64.b64encode(e.wrap_auth_tag).decode("ascii"),
            "kemCiphertext": base64.b64encode(e.kem_ciphertext).decode("ascii"),
        }
    )


def json_to_env(raw: str) -> EncryptedCredentialEnvelope:
    o = json.loads(raw)
    return EncryptedCredentialEnvelope(
        installation_id=o["installationId"],
        workspace_id=o["workspaceId"],
        provider=o["provider"],
        credential_id=o["credentialId"],
        credential_format_version=o["credentialFormatVersion"],
        wrap_format_version=o["wrapFormatVersion"],
        algorithm=o["algorithm"],
        kem_key_id=o["kemKeyId"],
        kem_key_version=o["kemKeyVersion"],
        ciphertext=base64.b64decode(o["ciphertext"]),
        data_iv=base64.b64decode(o["dataIv"]),
        data_auth_tag=base64.b64decode(o["dataAuthTag"]),
        wrapped_dek=base64.b64decode(o["wrappedDek"]),
        wrap_iv=base64.b64decode(o["wrapIv"]),
        wrap_auth_tag=base64.b64decode(o["wrapAuthTag"]),
        kem_ciphertext=base64.b64decode(o["kemCiphertext"]),
    )


def main() -> None:
    work_dir = sys.argv[1]
    k1_path = os.path.join(work_dir, "k1.json")
    k2_path = os.path.join(work_dir, "k2.json")

    kp = LocalFileMlKemKeyProvider(
        key_files=[k1_path, k2_path],
        active_key_id="local-k1",
        active_key_version=1,
        is_production=False,
    )

    # 1. Decrypt TS v1 and TS rotated v2 envelopes
    ts_v1 = json_to_env(open(os.path.join(work_dir, "env-ts-v1.json"), "r", encoding="utf-8").read())
    ts_v2 = json_to_env(open(os.path.join(work_dir, "env-ts-v2-rotated.json"), "r", encoding="utf-8").read())
    assert decrypt_credential_envelope(ts_v1, kp) == "sk-ts-origin-secret-999"
    assert decrypt_credential_envelope(ts_v2, kp) == "sk-ts-origin-secret-999"

    # 2. Encrypt Python envelope and rotate in Python too
    py_env = encrypt_credential_envelope(
        plaintext_api_key="sk-py-origin-secret-777",
        installation_id="inst_01",
        workspace_id="ws_user_bob",
        provider="anthropic",
        credential_id="cred_py_01",
        key_provider=kp,
    )
    open(os.path.join(work_dir, "env-py-v1.json"), "w", encoding="utf-8").write(env_to_json(py_env))
    py_rot = rewrap_credential_envelope(
        envelope=py_env,
        key_provider=kp,
        target_kem_key_id="local-k2",
        target_kem_key_version=2,
    )
    assert py_rot.ciphertext == py_env.ciphertext
    assert decrypt_credential_envelope(py_rot, kp) == "sk-py-origin-secret-777"

    # 3. Tamper test
    tampered = EncryptedCredentialEnvelope(
        **{**ts_v1.__dict__, "workspace_id": "ws_user_evil"}
    )
    try:
        decrypt_credential_envelope(tampered, kp)
        raise AssertionError("Tampered AAD must fail")
    except ByokCryptoError as err:
        assert err.code == "BYOK_DECRYPTION_FAILED"

    # 4. AWS KMS contract test (incl. implicit rejection caught by GCM)
    arn = "arn:aws:kms:us-east-1:111122223333:key/test-mlkem-768"
    kms_priv = mlkem.MLKEM768PrivateKey.generate()
    kms_pub = kms_priv.public_key()

    class MockKms:
        def describe_key(self, *, KeyId):
            return {
                "KeyMetadata": {
                    "Arn": arn,
                    "KeyState": "Enabled",
                    "KeySpec": "ML_KEM_768",
                    "KeyUsage": "ENCAPSULATE_DECAPSULATE",
                }
            }

        def encapsulate(self, *, KeyId, EncapsulationAlgorithm):
            assert EncapsulationAlgorithm == "ML_KEM"
            ss, ct = kms_pub.encapsulate()
            return {
                "KeyId": arn,
                "EncapsulationAlgorithm": "ML_KEM",
                "SharedSecret": ss,
                "SharedSecretCiphertextBlob": ct,
            }

        def decapsulate(self, *, KeyId, EncapsulationAlgorithm, SharedSecretCiphertextBlob):
            assert EncapsulationAlgorithm == "ML_KEM"
            return {
                "KeyId": arn,
                "EncapsulationAlgorithm": "ML_KEM",
                "SharedSecret": kms_priv.decapsulate(SharedSecretCiphertextBlob),
            }

    aws_kp = AwsKmsMlKemKeyProvider(
        client=MockKms(), region="us-east-1", active_key_arn=arn, active_key_version=1
    )
    aws_kp.health_check()
    aws_env = encrypt_credential_envelope(
        plaintext_api_key="sk-py-aws-secret",
        installation_id="inst_01",
        workspace_id="ws_user_bob",
        provider="openai",
        credential_id="cred_py_aws",
        key_provider=aws_kp,
    )
    assert decrypt_credential_envelope(aws_env, aws_kp) == "sk-py-aws-secret"
    bad_ct = bytearray(aws_env.kem_ciphertext)
    bad_ct[0] ^= 0xFF
    try:
        decrypt_credential_envelope(
            EncryptedCredentialEnvelope(**{**aws_env.__dict__, "kem_ciphertext": bytes(bad_ct)}),
            aws_kp,
        )
        raise AssertionError("Implicit rejection must fail GCM tag")
    except ByokCryptoError as err:
        assert err.code == "BYOK_DECRYPTION_FAILED"

    # 5. Authoritative BYOK cache semantics
    lookups = 0
    decrypts = 0
    meta = AuthoritativeCredentialMeta("c1", "ws_bob", "openai", "active", 1, 1)
    cache = ByokCredentialCache(ttl_seconds=60, max_entries=500)

    def fetch():
        nonlocal lookups
        lookups += 1
        return meta

    def dec(m):
        nonlocal decrypts
        decrypts += 1
        return f"sk-v{m.credential_version}"

    assert resolve_byok_or_app_key(
        workspace_id="ws_bob",
        provider="openai",
        allow_app_key_fallback=True,
        app_env_key="sk-app",
        cache=cache,
        fetch_authoritative_meta=fetch,
        decrypt_current=dec,
    ) == ("sk-v1", "byok", 1)
    assert resolve_byok_or_app_key(
        workspace_id="ws_bob",
        provider="openai",
        allow_app_key_fallback=True,
        app_env_key="sk-app",
        cache=cache,
        fetch_authoritative_meta=fetch,
        decrypt_current=dec,
    ) == ("sk-v1", "byok", 1)
    assert lookups == 2 and decrypts == 1

    meta = AuthoritativeCredentialMeta("c1", "ws_bob", "openai", "deleted", 2, 1)
    try:
        resolve_byok_or_app_key(
            workspace_id="ws_bob",
            provider="openai",
            allow_app_key_fallback=True,
            app_env_key="sk-app",
            cache=cache,
            fetch_authoritative_meta=fetch,
            decrypt_current=dec,
        )
        raise AssertionError("Deleted tombstone must fail closed")
    except ByokCryptoError as err:
        assert err.code == "BYOK_KEY_DELETED"

    print(json.dumps({"ok": True, "runtime": sys.version.split()[0], "cmd": "python-crypto-core"}))


if __name__ == "__main__":
    main()
