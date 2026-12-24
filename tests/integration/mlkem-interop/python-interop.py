import base64
import hashlib
import json
import os
import sys
import cryptography
from cryptography.hazmat.primitives.asymmetric import mlkem
from cryptography.hazmat.primitives import serialization

FORMAT = "cws-mlkem-keypair-v1"
ALGORITHM = "ML-KEM-768"
SEED_LEN = 64
PUB_LEN = 1184
CT_LEN = 1088
SS_LEN = 32


def parse_keypair_json(raw_json: str):
    obj = json.loads(raw_json)
    if obj.get("format") != FORMAT:
        raise ValueError(f"Unsupported key format: {obj.get('format')}")
    if obj.get("algorithm") != ALGORITHM:
        raise ValueError(f"Unsupported algorithm: {obj.get('algorithm')}")
    if obj.get("privateSeedEncoding") != "raw-seed" or obj.get("publicKeyEncoding") != "raw-public":
        raise ValueError("Unsupported raw encoding")
    if obj.get("privateSeedLength") != SEED_LEN or obj.get("publicKeyLength") != PUB_LEN:
        raise ValueError("Unexpected declared key lengths")
    seed = base64.b64decode(obj["privateSeedBase64"], validate=True)
    pub = base64.b64decode(obj["publicKeyBase64"], validate=True)
    if len(seed) != SEED_LEN:
        raise ValueError(f"Invalid private seed byte length: {len(seed)}")
    if len(pub) != PUB_LEN:
        raise ValueError(f"Invalid public key byte length: {len(pub)}")
    return obj, seed, pub


def import_and_verify_keypair(raw_json: str):
    obj, seed, pub = parse_keypair_json(raw_json)
    priv_key = mlkem.MLKEM768PrivateKey.from_seed_bytes(seed)
    stored_pub_key = mlkem.MLKEM768PublicKey.from_public_bytes(pub)
    derived_pub_bytes = priv_key.public_key().public_bytes_raw()
    if len(derived_pub_bytes) != PUB_LEN:
        raise ValueError(f"Derived public key length mismatch: {len(derived_pub_bytes)}")
    if derived_pub_bytes != pub:
        raise ValueError("Derived public key does NOT match stored public key")
    return obj, seed, pub, priv_key, stored_pub_key


def main():
    cmd = sys.argv[1]
    if cmd == "keygen":
        out_path = sys.argv[2]
        key_id = sys.argv[3] if len(sys.argv) > 3 else "interop-python"
        priv_key = mlkem.MLKEM768PrivateKey.generate()
        seed = priv_key.private_bytes_raw()
        pub = priv_key.public_key().public_bytes_raw()
        if len(seed) != SEED_LEN:
            raise ValueError(f"Expected 64-byte raw seed, got {len(seed)}")
        if len(pub) != PUB_LEN:
            raise ValueError(f"Expected 1184-byte raw public key, got {len(pub)}")

        reimported = mlkem.MLKEM768PrivateKey.from_seed_bytes(seed)
        if reimported.public_key().public_bytes_raw() != pub:
            raise ValueError("Python raw-seed round-trip derived public key mismatch!")

        record = {
            "format": FORMAT,
            "algorithm": ALGORITHM,
            "kemKeyId": key_id,
            "kemKeyVersion": 1,
            "privateSeedEncoding": "raw-seed",
            "publicKeyEncoding": "raw-public",
            "privateSeedLength": SEED_LEN,
            "publicKeyLength": PUB_LEN,
            "publicKeyBase64": base64.b64encode(pub).decode("ascii"),
            "privateSeedBase64": base64.b64encode(seed).decode("ascii"),
        }
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(record, f, indent=2)
            f.write("\n")
        os.chmod(out_path, 0o600)
        print(json.dumps({
            "ok": True,
            "runtime": f"python-{sys.version.split()[0]}-cryptography-{cryptography.__version__}",
            "cmd": "keygen",
            "seedLen": len(seed),
            "pubLen": len(pub),
            "derivedMatches": True,
        }))

    elif cmd == "verify-key":
        raw = open(sys.argv[2], "r", encoding="utf-8").read()
        _, _, _, priv_key, stored_pub_key = import_and_verify_keypair(raw)
        ss, ct = stored_pub_key.encapsulate()
        rec = priv_key.decapsulate(ct)
        if len(ct) != CT_LEN or len(ss) != SS_LEN or ss != rec:
            raise ValueError("Python self encap/decap failed")
        print(json.dumps({
            "ok": True,
            "runtime": f"python-{sys.version.split()[0]}-cryptography-{cryptography.__version__}",
            "cmd": "verify-key",
            "ctLen": len(ct),
            "ssLen": len(ss),
        }))

    elif cmd == "encap":
        raw = open(sys.argv[2], "r", encoding="utf-8").read()
        _, _, _, _, stored_pub_key = import_and_verify_keypair(raw)
        ss, ct = stored_pub_key.encapsulate()
        if len(ct) != CT_LEN or len(ss) != SS_LEN:
            raise ValueError("Unexpected encap sizes")
        with open(sys.argv[3], "w", encoding="utf-8") as f:
            json.dump({
                "runtime": f"python-{sys.version.split()[0]}-cryptography-{cryptography.__version__}",
                "ciphertextBase64": base64.b64encode(ct).decode("ascii"),
                "sharedSecretSha256Hex": hashlib.sha256(ss).hexdigest(),
            }, f, indent=2)
            f.write("\n")
        print(json.dumps({
            "ok": True,
            "runtime": f"python-{sys.version.split()[0]}-cryptography-{cryptography.__version__}",
            "cmd": "encap",
            "ctLen": len(ct),
            "ssLen": len(ss),
        }))

    elif cmd == "decap":
        raw = open(sys.argv[2], "r", encoding="utf-8").read()
        _, _, _, priv_key, _ = import_and_verify_keypair(raw)
        encap_obj = json.loads(open(sys.argv[3], "r", encoding="utf-8").read())
        ct = base64.b64decode(encap_obj["ciphertextBase64"], validate=True)
        rec = priv_key.decapsulate(ct)
        rec_hash = hashlib.sha256(rec).hexdigest()
        if rec_hash != encap_obj["sharedSecretSha256Hex"]:
            raise ValueError(f"Cross-runtime decap mismatch! sender={encap_obj['runtime']}")
        print(json.dumps({
            "ok": True,
            "runtime": f"python-{sys.version.split()[0]}-cryptography-{cryptography.__version__}",
            "cmd": "decap",
            "sender": encap_obj["runtime"],
            "match": True,
        }))

    elif cmd == "negative-tests":
        valid_obj = json.loads(open(sys.argv[2], "r", encoding="utf-8").read())
        def flip_pub(o):
            b = bytearray(base64.b64decode(o["publicKeyBase64"]))
            b[0] ^= 0xFF
            return {**o, "publicKeyBase64": base64.b64encode(bytes(b)).decode("ascii")}
        cases = [
            ("bad-format", {**valid_obj, "format": "cws-mlkem-keypair-v99"}),
            ("bad-alg", {**valid_obj, "algorithm": "ML-KEM-512"}),
            ("truncated-seed", {**valid_obj, "privateSeedBase64": base64.b64encode(b"\x00" * 63).decode("ascii")}),
            ("truncated-pub", {**valid_obj, "publicKeyBase64": base64.b64encode(b"\x00" * 1183).decode("ascii")}),
            ("mismatched-pub", flip_pub(valid_obj)),
            ("bad-encoding", {**valid_obj, "privateSeedEncoding": "pkcs8"}),
        ]
        for name, bad in cases:
            try:
                import_and_verify_keypair(json.dumps(bad))
                raise AssertionError(f"Negative test {name} did not reject!")
            except ValueError:
                pass
        try:
            import_and_verify_keypair("{not-json")
            raise AssertionError("Malformed JSON not rejected!")
        except ValueError:
            pass
        if len(sys.argv) > 3:
            _, _, _, priv_key, stored_pub_key = import_and_verify_keypair(json.dumps(valid_obj))
            pkcs8 = priv_key.private_bytes(
                serialization.Encoding.DER,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
            spki = stored_pub_key.public_bytes(
                serialization.Encoding.DER,
                serialization.PublicFormat.SubjectPublicKeyInfo,
            )
            with open(sys.argv[3], "w", encoding="utf-8") as f:
                json.dump({"pkcs8DerLen": len(pkcs8), "spkiDerLen": len(spki)}, f)
        print(json.dumps({
            "ok": True,
            "runtime": f"python-{sys.version.split()[0]}-cryptography-{cryptography.__version__}",
            "cmd": "negative-tests",
            "passed": len(cases) + 1,
        }))
    else:
        raise ValueError(f"Unknown command: {cmd}")


if __name__ == "__main__":
    main()
