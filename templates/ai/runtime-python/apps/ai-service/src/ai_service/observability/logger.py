"""Structured JSON logger with recursive secret redaction."""

from __future__ import annotations

import json
import sys
from datetime import UTC, datetime
from typing import Any

_SENSITIVE_KEY_SUBSTRINGS = (
    "secret",
    "apikey",
    "api_key",
    "password",
    "authorization",
    "signature",
    "token",
    "privateseed",
    "private_seed",
    "sharedsecret",
    "shared_secret",
    "ciphertext",
    "dek",
)


def _is_sensitive_key(key: str) -> bool:
    lower = key.lower()
    return any(sub in lower for sub in _SENSITIVE_KEY_SUBSTRINGS)


def redact_value(val: Any) -> Any:
    if isinstance(val, dict):
        return {
            str(k): "[REDACTED]" if _is_sensitive_key(str(k)) else redact_value(v)
            for k, v in val.items()
        }
    if isinstance(val, list):
        return [redact_value(item) for item in val]
    return val


def log_json(level: str, event: str, **fields: Any) -> None:
    payload = {
        "timestamp": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "level": level,
        "component": "ai-service",
        "event": event,
        **redact_value(fields),
    }
    stream = sys.stderr if level in ("warn", "error") else sys.stdout
    stream.write(json.dumps(payload, default=str) + "\n")
    stream.flush()
