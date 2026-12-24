"""Runtime vs migration credential isolation settings for Python AI service."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

DbKind = Literal["postgres", "mongodb"]
EnvMode = Literal["development", "test", "production"]
KeyProviderKind = Literal["aws-kms", "local-file"]


def _parse_positive_int(val: str | None, fallback: int, name: str) -> int:
    if val is None or val.strip() == "":
        return fallback
    raw = val.strip()
    if not raw.isdigit():
        raise ValueError(f"{name} must be a positive integer")
    num = int(raw)
    if num < 1:
        raise ValueError(f"{name} must be >= 1")
    return num


def _parse_non_negative_int(val: str | None, fallback: int, name: str) -> int:
    if val is None or val.strip() == "":
        return fallback
    raw = val.strip()
    if not raw.isdigit():
        raise ValueError(f"{name} must be a non-negative integer")
    return int(raw)


def _parse_bool(val: str | None, fallback: bool = False) -> bool:
    if val is None or val.strip() == "":
        return fallback
    lower = val.strip().lower()
    if lower in ("true", "1"):
        return True
    if lower in ("false", "0"):
        return False
    raise ValueError(f'Invalid boolean environment value: "{val}"')


def _parse_db_kind(val: str | None, fallback: DbKind = "postgres") -> DbKind:
    raw = (val or fallback).strip().lower()
    if raw == "postgres":
        return "postgres"
    if raw == "mongodb":
        return "mongodb"
    raise ValueError(f'Invalid database kind: "{val}" (expected "postgres" or "mongodb")')


def _assert_not_migration_env_leaked(env: Mapping[str, str]) -> None:
    leaked: list[str] = []
    if env.get("AI_OPERATIONAL_MIGRATION_URL", "").strip():
        leaked.append("AI_OPERATIONAL_MIGRATION_URL")
    if env.get("AI_VECTOR_MIGRATION_URL", "").strip():
        leaked.append("AI_VECTOR_MIGRATION_URL")
    env_mode = env.get("AI_ENV", env.get("NODE_ENV", "development")).strip().lower()
    if leaked and env_mode == "production":
        joined = ", ".join(leaked)
        raise ValueError(
            f"Migration-only credentials ({joined}) must never be injected into runtime AI API or worker processes."
        )


def _load_s2s_keys_source(env: Mapping[str, str]) -> str:
    inline = env.get("AI_S2S_KEYS_JSON", "").strip()
    file_path = env.get("AI_S2S_KEYS_FILE", "").strip()
    if inline and file_path:
        raise ValueError("Configure either AI_S2S_KEYS_JSON or AI_S2S_KEYS_FILE, not both.")
    if file_path:
        p = Path(file_path)
        if not p.exists():
            raise ValueError(f"AI_S2S_KEYS_FILE not found: {file_path}")
        return p.read_text(encoding="utf-8")
    if inline:
        return inline
    raise ValueError("AI_S2S_KEYS_JSON or AI_S2S_KEYS_FILE is required for cws-s2s-v1 verification.")


@dataclass(frozen=True)
class RuntimeSettings:
    env_mode: EnvMode
    is_production: bool
    host: str
    port: int
    installation_id: str
    operational_db_kind: DbKind
    operational_db_url: str
    vector_db_kind: DbKind
    vector_db_url: str
    ai_redis_url: str
    celery_key_prefix: str
    s2s_keys_json: str
    s2s_max_skew_seconds: int
    s2s_replay_retention_seconds: int
    require_https_transport: bool
    byok_cache_ttl_seconds: int
    byok_cache_max_entries: int
    allow_local_keyfile_in_prod: bool
    key_provider_kind: KeyProviderKind
    local_key_files: tuple[str, ...]
    local_active_key_id: str
    local_active_key_version: int
    aws_region: str
    aws_kms_active_key_arn: str
    aws_kms_active_key_version: int
    aws_kms_legacy_keys_json: str
    storage_local_dir: str
    app_provider_keys: dict[str, str]
    allow_app_key_fallback: bool
    outbox_poll_interval_ms: int
    outbox_batch_size: int
    outbox_max_attempts: int
    orphan_reconcile_grace_seconds: int
    worker_concurrency: int


@dataclass(frozen=True)
class MigrationSettings:
    operational_db_kind: DbKind
    operational_migration_url: str
    vector_db_kind: DbKind
    vector_migration_url: str


def load_runtime_settings(env: Mapping[str, str] | None = None) -> RuntimeSettings:
    """Loads runtime settings strictly for AI API and worker processes.

    Never reads or requires owner migration URLs.
    """
    src: Mapping[str, str] = os.environ if env is None else env
    _assert_not_migration_env_leaked(src)

    raw_mode = src.get("AI_ENV", src.get("NODE_ENV", "development")).strip().lower()
    if raw_mode not in ("development", "test", "production"):
        raise ValueError(f'Invalid AI_ENV/NODE_ENV: "{raw_mode}"')
    env_mode: EnvMode = raw_mode  # type: ignore[assignment]
    is_production = env_mode == "production"

    operational_db_url = src.get("AI_OPERATIONAL_DATABASE_URL", "").strip()
    if not operational_db_url:
        raise ValueError("AI_OPERATIONAL_DATABASE_URL is required for runtime AI processes.")
    vector_db_url = src.get("AI_VECTOR_DATABASE_URL", "").strip()
    if not vector_db_url:
        raise ValueError("AI_VECTOR_DATABASE_URL is required for runtime AI processes.")
    ai_redis_url = src.get("AI_REDIS_URL", "").strip()
    if not ai_redis_url:
        raise ValueError("AI_REDIS_URL is required (dedicated ai-redis instance).")
    installation_id = src.get("AI_INSTALLATION_ID", "").strip()
    if not installation_id:
        raise ValueError("AI_INSTALLATION_ID is required for immutable BYOK AAD binding.")

    operational_db_kind = _parse_db_kind(src.get("AI_OPERATIONAL_DB_KIND"), "postgres")
    vector_db_kind = _parse_db_kind(src.get("AI_VECTOR_DB_KIND"), operational_db_kind)

    raw_kp = src.get("AI_KEY_PROVIDER", "").strip()
    if raw_kp in ("aws-kms", "local-file"):
        key_provider_kind: KeyProviderKind = raw_kp  # type: ignore[assignment]
    else:
        key_provider_kind = "aws-kms" if is_production else "local-file"

    skew = _parse_positive_int(src.get("AI_S2S_MAX_SKEW_SECONDS"), 60, "AI_S2S_MAX_SKEW_SECONDS")
    retention = _parse_positive_int(
        src.get("AI_S2S_REPLAY_RETENTION_SECONDS"),
        240,
        "AI_S2S_REPLAY_RETENTION_SECONDS",
    )
    min_retention = 2 * skew + 120
    if retention < min_retention:
        raise ValueError(
            f"AI_S2S_REPLAY_RETENTION_SECONDS ({retention}) must be >= {min_retention} (2 * skew + 120s safety margin)."
        )

    app_keys: dict[str, str] = {}
    if src.get("OPENAI_API_KEY", "").strip():
        app_keys["openai"] = src["OPENAI_API_KEY"].strip()
    if src.get("ANTHROPIC_API_KEY", "").strip():
        app_keys["anthropic"] = src["ANTHROPIC_API_KEY"].strip()
    if src.get("GEMINI_API_KEY", "").strip():
        app_keys["google-gemini"] = src["GEMINI_API_KEY"].strip()

    local_files = tuple(s.strip() for s in src.get("AI_LOCAL_KEY_FILES", "").split(",") if s.strip())

    return RuntimeSettings(
        env_mode=env_mode,
        is_production=is_production,
        host=src.get("AI_HOST", "").strip() or "0.0.0.0",  # noqa: S104
        port=_parse_positive_int(src.get("AI_PORT"), 8000, "AI_PORT"),
        installation_id=installation_id,
        operational_db_kind=operational_db_kind,
        operational_db_url=operational_db_url,
        vector_db_kind=vector_db_kind,
        vector_db_url=vector_db_url,
        ai_redis_url=ai_redis_url,
        celery_key_prefix=src.get("AI_CELERY_KEY_PREFIX", "").strip() or "cws-ai-celery:",
        s2s_keys_json=_load_s2s_keys_source(src),
        s2s_max_skew_seconds=skew,
        s2s_replay_retention_seconds=retention,
        require_https_transport=_parse_bool(src.get("AI_REQUIRE_HTTPS"), is_production),
        byok_cache_ttl_seconds=_parse_non_negative_int(
            src.get("AI_BYOK_CACHE_TTL_SECONDS"), 60, "AI_BYOK_CACHE_TTL_SECONDS"
        ),
        byok_cache_max_entries=_parse_non_negative_int(
            src.get("AI_BYOK_CACHE_MAX_ENTRIES"), 500, "AI_BYOK_CACHE_MAX_ENTRIES"
        ),
        allow_local_keyfile_in_prod=_parse_bool(src.get("AI_ALLOW_LOCAL_KEYFILE_IN_PROD"), False),
        key_provider_kind=key_provider_kind,
        local_key_files=local_files,
        local_active_key_id=src.get("AI_LOCAL_ACTIVE_KEY_ID", "").strip(),
        local_active_key_version=_parse_positive_int(
            src.get("AI_LOCAL_ACTIVE_KEY_VERSION"), 1, "AI_LOCAL_ACTIVE_KEY_VERSION"
        ),
        aws_region=src.get("AWS_REGION", "").strip() or src.get("AWS_DEFAULT_REGION", "").strip(),
        aws_kms_active_key_arn=src.get("AI_AWS_KMS_ACTIVE_KEY_ARN", "").strip(),
        aws_kms_active_key_version=_parse_positive_int(
            src.get("AI_AWS_KMS_ACTIVE_KEY_VERSION"), 1, "AI_AWS_KMS_ACTIVE_KEY_VERSION"
        ),
        aws_kms_legacy_keys_json=src.get("AI_AWS_KMS_LEGACY_KEYS_JSON", "").strip() or "[]",
        storage_local_dir=src.get("AI_STORAGE_LOCAL_DIR", "").strip() or "./data/uploads",
        app_provider_keys=app_keys,
        allow_app_key_fallback=_parse_bool(src.get("AI_ALLOW_APP_KEY_FALLBACK"), True),
        outbox_poll_interval_ms=_parse_positive_int(
            src.get("AI_OUTBOX_POLL_INTERVAL_MS"), 1000, "AI_OUTBOX_POLL_INTERVAL_MS"
        ),
        outbox_batch_size=_parse_positive_int(
            src.get("AI_OUTBOX_BATCH_SIZE"), 25, "AI_OUTBOX_BATCH_SIZE"
        ),
        outbox_max_attempts=_parse_positive_int(
            src.get("AI_OUTBOX_MAX_ATTEMPTS"), 10, "AI_OUTBOX_MAX_ATTEMPTS"
        ),
        orphan_reconcile_grace_seconds=_parse_positive_int(
            src.get("AI_ORPHAN_RECONCILE_GRACE_SECONDS"), 10, "AI_ORPHAN_RECONCILE_GRACE_SECONDS"
        ),
        worker_concurrency=_parse_positive_int(
            src.get("AI_WORKER_CONCURRENCY"), 4, "AI_WORKER_CONCURRENCY"
        ),
    )


def load_migration_settings(env: Mapping[str, str] | None = None) -> MigrationSettings:
    """Loads migration-only owner credentials (for one-shot migrate CLI only)."""
    src: Mapping[str, str] = os.environ if env is None else env
    op_url = src.get("AI_OPERATIONAL_MIGRATION_URL", "").strip()
    if not op_url:
        raise ValueError(
            "AI_OPERATIONAL_MIGRATION_URL is required to run AI operational database migrations."
        )
    vec_url = src.get("AI_VECTOR_MIGRATION_URL", "").strip()
    if not vec_url:
        raise ValueError("AI_VECTOR_MIGRATION_URL is required to run AI vector database migrations.")
    op_kind = _parse_db_kind(src.get("AI_OPERATIONAL_DB_KIND"), "postgres")
    vec_kind = _parse_db_kind(src.get("AI_VECTOR_DB_KIND"), op_kind)
    return MigrationSettings(
        operational_db_kind=op_kind,
        operational_migration_url=op_url,
        vector_db_kind=vec_kind,
        vector_migration_url=vec_url,
    )
