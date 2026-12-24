"""Initial AI vector schema (ai_vec) — identical to TypeScript vector-pg.sql."""

from __future__ import annotations

from alembic import op

revision = "0001_initial_ai_vec"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    CREATE SCHEMA extensions;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    CREATE EXTENSION vector SCHEMA extensions;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'ai_vec') THEN
    CREATE SCHEMA ai_vec;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS ai_vec.vector_indexes (
  id TEXT PRIMARY KEY,
  index_version INTEGER NOT NULL,
  embedding_provider TEXT NOT NULL,
  embedding_model TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK (dimensions > 0),
  status TEXT NOT NULL CHECK (status IN ('building', 'active', 'deprecated')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
"""
    )


def downgrade() -> None:
    pass
