"""FastAPI / Uvicorn entry point for the Python AI service."""

from __future__ import annotations

import json
import signal
import sys
from typing import Any

import boto3
import redis
import uvicorn

from .ai_config import AI_CONFIG
from .app import AiAppDeps, build_ai_app
from .crypto import (
    AwsKmsKeyEntry,
    AwsKmsMlKemKeyProvider,
    ByokCredentialCache,
    LocalFileMlKemKeyProvider,
    MlKemKeyProvider,
)
from .db import MongoOperationalDb, MongoVectorDb, PostgresOperationalDb, PostgresVectorDb
from .observability import log_json
from .security import S2sKeyRing
from .settings import RuntimeSettings, load_runtime_settings
from .storage import LocalDocumentStorage


def create_key_provider(settings: RuntimeSettings) -> MlKemKeyProvider:
    if settings.key_provider_kind == "aws-kms":
        kms = boto3.client("kms", region_name=settings.aws_region)
        legacy_raw: list[dict[str, Any]] = json.loads(settings.aws_kms_legacy_keys_json)
        legacy = [
            AwsKmsKeyEntry(key_arn=str(e["keyArn"]), key_version=int(e["keyVersion"]))
            for e in legacy_raw
        ]
        return AwsKmsMlKemKeyProvider(
            client=kms,
            region=settings.aws_region,
            active_key_arn=settings.aws_kms_active_key_arn,
            active_key_version=settings.aws_kms_active_key_version,
            legacy_keys=legacy,
        )
    return LocalFileMlKemKeyProvider(
        key_files=list(settings.local_key_files),
        active_key_id=settings.local_active_key_id,
        active_key_version=settings.local_active_key_version,
        is_production=settings.is_production,
        allow_local_keyfile_in_prod=settings.allow_local_keyfile_in_prod,
    )


def main() -> None:
    settings = load_runtime_settings()
    s2s_key_ring = S2sKeyRing(settings.s2s_keys_json)
    key_provider = create_key_provider(settings)
    byok_cache = ByokCredentialCache(
        ttl_seconds=settings.byok_cache_ttl_seconds,
        max_entries=settings.byok_cache_max_entries,
    )
    op_db = (
        PostgresOperationalDb(settings.operational_db_url)
        if settings.operational_db_kind == "postgres"
        else MongoOperationalDb(settings.operational_db_url)
    )
    vec_db = (
        PostgresVectorDb(settings.vector_db_url)
        if settings.vector_db_kind == "postgres"
        else MongoVectorDb(settings.vector_db_url)
    )
    storage = LocalDocumentStorage(settings.storage_local_dir)
    rds = redis.Redis.from_url(settings.ai_redis_url, decode_responses=True)

    def _on_cred_changed(evt: dict[str, Any]) -> None:
        try:
            rds.publish("ai:cred:invalidated", json.dumps(evt))
        except Exception as err:
            # Best-effort hint only; DB credential_version is authoritative
            log_json("warn", "cred_invalidation_publish_failed", message=str(err))

    app = build_ai_app(
        AiAppDeps(
            installation_id=settings.installation_id,
            enabled_providers=AI_CONFIG.enabled_providers,
            default_provider=AI_CONFIG.default_provider,
            max_upload_bytes=AI_CONFIG.max_upload_bytes,
            allow_app_key_fallback=settings.allow_app_key_fallback,
            app_provider_keys=settings.app_provider_keys,
            require_https=settings.require_https_transport,
            s2s_key_ring=s2s_key_ring,
            s2s_max_skew_seconds=settings.s2s_max_skew_seconds,
            s2s_replay_retention_seconds=settings.s2s_replay_retention_seconds,
            operational_db=op_db,
            vector_db=vec_db,
            storage=storage,
            key_provider=key_provider,
            byok_cache=byok_cache,
            model_cache=rds,
            check_redis_health=lambda: rds.ping(),  # type: ignore[arg-type]
            on_credential_changed=_on_cred_changed,
        )
    )

    def _handle_sig(_signum: int, _frame: Any) -> None:
        log_json("info", "ai_service_shutting_down")
        byok_cache.clear()
        s2s_key_ring.destroy()
        op_db.close()
        vec_db.close()
        rds.close()
        sys.exit(0)

    signal.signal(signal.SIGTERM, _handle_sig)
    signal.signal(signal.SIGINT, _handle_sig)

    log_json("info", "ai_service_started", host=settings.host, port=settings.port)
    uvicorn.run(app, host=settings.host, port=settings.port, log_level="warning")


if __name__ == "__main__":
    main()
