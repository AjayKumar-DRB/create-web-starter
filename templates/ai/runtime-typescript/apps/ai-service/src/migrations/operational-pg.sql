-- AI Operational Schema (ai_op) — owned exclusively by ai_op_migrator.
-- Runtime role (ai_op_runtime) receives DML ONLY and has zero access to public schema.

-- Create schema only when absent so least-privilege schema-owner migrators succeed without DB CREATE.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'ai_op') THEN
    CREATE SCHEMA ai_op;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS ai_op.__ai_op_migrations (
  version TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_op.provider_credentials (
  id TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'invalid', 'deleted')),
  credential_version BIGINT NOT NULL DEFAULT 1,
  key_hint TEXT,
  credential_format_version INTEGER,
  ciphertext BYTEA,
  data_iv BYTEA,
  data_auth_tag BYTEA,
  wrapped_dek BYTEA,
  wrap_iv BYTEA,
  wrap_auth_tag BYTEA,
  kem_ciphertext BYTEA,
  kem_key_id TEXT,
  kem_key_version INTEGER,
  wrap_format_version INTEGER,
  algorithm TEXT,
  created_by_user_id TEXT NOT NULL,
  validated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, provider)
);

CREATE TABLE IF NOT EXISTS ai_op.model_settings (
  workspace_id TEXT PRIMARY KEY,
  default_provider TEXT NOT NULL,
  default_chat_model TEXT,
  embedding_provider TEXT,
  embedding_model TEXT,
  embedding_dimensions INTEGER,
  active_vector_index_id TEXT,
  feature_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by_user_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_op.s2s_replay_nonces (
  key_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  nonce TEXT NOT NULL,
  request_id TEXT NOT NULL,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (key_id, key_version, nonce)
);
CREATE INDEX IF NOT EXISTS idx_s2s_replay_nonces_expires_at
  ON ai_op.s2s_replay_nonces (expires_at);

CREATE TABLE IF NOT EXISTS ai_op.jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  outbox_confirmed BOOLEAN NOT NULL DEFAULT TRUE,
  progress DOUBLE PRECISION,
  result_ref JSONB,
  last_error_sanitized TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (workspace_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_workspace_status
  ON ai_op.jobs (workspace_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_op.job_outbox (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES ai_op.jobs (id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  queue_name TEXT NOT NULL,
  job_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'leased', 'dispatched', 'failed_terminal')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 10,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_token TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_sanitized TEXT,
  dispatched_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_job_outbox_pending
  ON ai_op.job_outbox (status, next_attempt_at)
  WHERE status IN ('pending', 'leased');

CREATE TABLE IF NOT EXISTS ai_op.job_steps (
  job_id TEXT NOT NULL REFERENCES ai_op.jobs (id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'succeeded', 'failed_ambiguous', 'failed_terminal')),
  external_idempotency_key TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  output_ref JSONB,
  last_error_sanitized TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (job_id, step_key)
);

CREATE TABLE IF NOT EXISTS ai_op.documents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  content_hash TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, content_hash)
);

CREATE TABLE IF NOT EXISTS ai_op.document_chunks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES ai_op.documents (id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (workspace_id, document_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS ai_op.conversations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_ws_user
  ON ai_op.conversations (workspace_id, user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_op.messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES ai_op.conversations (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_ws_conv
  ON ai_op.messages (workspace_id, conversation_id, created_at ASC);

CREATE TABLE IF NOT EXISTS ai_op.usage_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL,
  credential_source TEXT NOT NULL CHECK (credential_source IN ('byok', 'app')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_ws_time
  ON ai_op.usage_events (workspace_id, created_at DESC);
