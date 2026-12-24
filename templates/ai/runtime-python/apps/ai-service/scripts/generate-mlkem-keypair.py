from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from ai_service.crypto.keyfile_format import generate_local_keypair_record


def main() -> None:
    if len(sys.argv) < 2:
        print(
            "Usage: python generate-mlkem-keypair.py <output-path> [kemKeyId] [kemKeyVersion]",
            file=sys.stderr,
        )
        sys.exit(1)

    out_path = os.path.abspath(sys.argv[1])
    kem_key_id = sys.argv[2] if len(sys.argv) > 2 else "local-dev-01"
    kem_key_version = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    if kem_key_version < 1:
        print("kemKeyVersion must be a positive integer", file=sys.stderr)
        sys.exit(1)

    record = generate_local_keypair_record(kem_key_id, kem_key_version)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(record, fh, indent=2)
        fh.write("\n")
    if os.name != "nt":
        os.chmod(out_path, 0o600)

    # Never log privateSeedBase64!
    print(
        json.dumps(
            {
                "ok": True,
                "format": record["format"],
                "algorithm": record["algorithm"],
                "kemKeyId": record["kemKeyId"],
                "kemKeyVersion": record["kemKeyVersion"],
                "outputPath": out_path,
                "note": (
                    'On Windows, restrict ACLs with icacls <file> /inheritance:r /grant:r "%USERNAME%:(R,W)"'
                    if os.name == "nt"
                    else "File created with mode 0600 (owner read/write only)."
                ),
            }
        )
    )


if __name__ == "__main__":
    main()
