"""One-shot AI database migration runner (owner credentials ONLY).

Runs Alembic for ai_op/ai_vec (or creates MongoDB indexes) plus LangGraph
PostgresSaver.setup() strictly inside schema 'ai_op'.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import psycopg
from alembic import command
from alembic.config import Config
from langgraph.checkpoint.postgres import PostgresSaver
from psycopg.rows import dict_row
from pymongo import MongoClient

from .observability import log_json
from .settings import load_migration_settings


def _project_root() -> Path:
    cwd = Path.cwd()
    if (cwd / "alembic_op").is_dir() and (cwd / "alembic_op.ini").is_file():
        return cwd
    return Path(__file__).resolve().parents[2]


def _migrate_postgres_operational(migration_url: str) -> None:
    root = _project_root()
    with psycopg.connect(migration_url, autocommit=True, connect_timeout=5) as lock_conn:
        lock_conn.execute("SELECT pg_advisory_lock(73421901)")
        try:
            cfg = Config(str(root / "alembic_op.ini"))
            cfg.set_main_option("script_location", str(root / "alembic_op"))
            cfg.set_main_option("sqlalchemy.url", migration_url)
            command.upgrade(cfg, "head")

            # Run LangGraph PostgresSaver DDL strictly inside schema 'ai_op' (search_path=ai_op).
            # Note: search_path must be pinned to 'ai_op' on the migrator role/connection.
            with psycopg.connect(
                migration_url, autocommit=True, connect_timeout=5, row_factory=dict_row
            ) as cp_conn:
                cp_conn.execute("SET search_path = ai_op")
                saver = PostgresSaver(cp_conn)
                saver.setup()
            log_json("info", "ai_op_postgres_migrated", version="0001_initial_ai_op")
        finally:
            lock_conn.execute("SELECT pg_advisory_unlock(73421901)")


def _migrate_postgres_vector(migration_url: str) -> None:
    root = _project_root()
    with psycopg.connect(migration_url, autocommit=True, connect_timeout=5) as lock_conn:
        lock_conn.execute("SELECT pg_advisory_lock(73421902)")
        try:
            cfg = Config(str(root / "alembic_vec.ini"))
            cfg.set_main_option("script_location", str(root / "alembic_vec"))
            cfg.set_main_option("sqlalchemy.url", migration_url)
            command.upgrade(cfg, "head")
            log_json("info", "ai_vec_postgres_migrated", version="0001_initial_ai_vec")
        finally:
            lock_conn.execute("SELECT pg_advisory_unlock(73421902)")


def _migrate_mongo_operational(migration_url: str) -> None:
    client: MongoClient[dict[str, Any]] = MongoClient(migration_url)
    try:
        db = client.get_default_database()
        db["provider_credentials"].create_index([("workspaceId", 1), ("provider", 1)], unique=True)
        db["s2s_replay_nonces"].create_index(
            [("keyId", 1), ("keyVersion", 1), ("nonce", 1)], unique=True
        )
        db["s2s_replay_nonces"].create_index([("expiresAt", 1)], expireAfterSeconds=0)
        db["jobs"].create_index([("workspaceId", 1), ("idempotencyKey", 1)], unique=True)
        db["jobs"].create_index([("status", 1), ("outboxConfirmed", 1), ("createdAt", 1)])
        db["job_outbox"].create_index([("jobId", 1)], unique=True)
        db["job_outbox"].create_index([("status", 1), ("nextAttemptAt", 1)])
        db["job_steps"].create_index([("jobId", 1), ("stepKey", 1)], unique=True)
        db["documents"].create_index([("workspaceId", 1), ("contentHash", 1)], unique=True)
        db["document_chunks"].create_index(
            [("workspaceId", 1), ("documentId", 1), ("chunkIndex", 1)], unique=True
        )
        db["conversations"].create_index([("workspaceId", 1), ("userId", 1), ("updatedAt", -1)])
        db["messages"].create_index([("workspaceId", 1), ("conversationId", 1), ("createdAt", 1)])
        db["usage_events"].create_index([("workspaceId", 1), ("createdAt", -1)])
        db["ai_op_migrations"].update_one(
            {"_id": "0001_initial_ai_op"},
            {"$setOnInsert": {"version": "0001_initial_ai_op"}},
            upsert=True,
        )
        log_json("info", "ai_op_mongodb_migrated", version="0001_initial_ai_op")
    finally:
        client.close()


def _migrate_mongo_vector(migration_url: str) -> None:
    client: MongoClient[dict[str, Any]] = MongoClient(migration_url)
    try:
        db = client.get_default_database()
        db["vector_indexes"].create_index([("indexVersion", -1)])
        db["ai_vec_migrations"].update_one(
            {"_id": "0001_initial_ai_vec"},
            {"$setOnInsert": {"version": "0001_initial_ai_vec"}},
            upsert=True,
        )
        log_json("info", "ai_vec_mongodb_migrated", version="0001_initial_ai_vec")
    finally:
        client.close()


def run_all_migrations() -> None:
    settings = load_migration_settings()
    if settings.operational_db_kind == "postgres":
        _migrate_postgres_operational(settings.operational_migration_url)
    else:
        _migrate_mongo_operational(settings.operational_migration_url)

    if settings.vector_db_kind == "postgres":
        _migrate_postgres_vector(settings.vector_migration_url)
    else:
        _migrate_mongo_vector(settings.vector_migration_url)


if __name__ == "__main__":
    run_all_migrations()
