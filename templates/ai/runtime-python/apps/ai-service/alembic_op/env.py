from __future__ import annotations

import os

from alembic import context
from sqlalchemy import create_engine

config = context.config


def _get_url() -> str:
    url = config.get_main_option("sqlalchemy.url") or os.environ.get(
        "AI_OPERATIONAL_MIGRATION_URL", ""
    )
    if not url:
        raise RuntimeError("AI_OPERATIONAL_MIGRATION_URL is required for alembic_op.")
    if url.startswith("postgresql://"):
        return url.replace("postgresql://", "postgresql+psycopg://", 1)
    return url


def run_migrations_online() -> None:
    engine = create_engine(_get_url(), future=True)
    with engine.connect() as connection:
        context.configure(
            connection=connection,
            version_table="__ai_op_migrations",
            version_table_schema="ai_op",
            include_schemas=True,
        )
        with context.begin_transaction():
            context.run_migrations()


run_migrations_online()
