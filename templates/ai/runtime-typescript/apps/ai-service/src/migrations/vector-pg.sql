-- AI Vector Schema (ai_vec) — owned exclusively by ai_vec_migrator.
-- pgvector lives in dedicated 'extensions' schema; zero access to 'public'.

-- Create schemas/extension only when absent so least-privilege schema-owner migrators succeed without DB CREATE.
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

CREATE TABLE IF NOT EXISTS ai_vec.__ai_vec_migrations (
  version TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
