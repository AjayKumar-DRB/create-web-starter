"""PostgreSQL ai_vec + pgvector adapter (extensions.vector, HNSW cosine, workspace pre-filter)."""

from __future__ import annotations

import json
import re
from typing import Any, Literal

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from ..ports import VectorIndexRecord, VectorMatch

_INDEX_TABLE_ID_RE = re.compile(r"^[a-z0-9_]{1,48}$")


def _index_table_ident(index_id: str) -> sql.Composed:
    if not _INDEX_TABLE_ID_RE.match(index_id):
        raise ValueError(f'Invalid vector index identifier: "{index_id}"')
    return sql.SQL("{}.{}").format(sql.Identifier("ai_vec"), sql.Identifier(f"embeddings_{index_id}"))


def _vec_literal(values: list[float]) -> str:
    return "[" + ",".join(f"{float(v):.8g}" for v in values) + "]"


class PostgresVectorDb:
    kind: Literal["postgres", "mongodb"] = "postgres"

    def __init__(self, connection_string: str) -> None:
        self._conninfo = connection_string

    def _connect(self) -> psycopg.Connection[dict[str, Any]]:
        return psycopg.connect(self._conninfo, row_factory=dict_row, connect_timeout=3)

    def health_check(self) -> None:
        with self._connect() as conn:
            conn.execute("SELECT 1 FROM ai_vec.__ai_vec_migrations LIMIT 1").fetchone()
            ext = conn.execute(
                "SELECT extname FROM pg_extension WHERE extname = 'vector'"
            ).fetchone()
            if ext is None:
                raise RuntimeError("pgvector extension is not installed")

    def close(self) -> None:
        pass

    def list_indexes(self) -> list[VectorIndexRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM ai_vec.vector_indexes ORDER BY index_version DESC"
            ).fetchall()
            return [
                VectorIndexRecord(
                    id=str(r["id"]),
                    index_version=int(r["index_version"]),
                    embedding_provider=r["embedding_provider"],
                    embedding_model=str(r["embedding_model"]),
                    dimensions=int(r["dimensions"]),
                    status=r["status"],
                    created_at=r.get("created_at"),
                    updated_at=r.get("updated_at"),
                )
                for r in rows
            ]

    def get_index(self, index_id: str) -> VectorIndexRecord | None:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT * FROM ai_vec.vector_indexes WHERE id = %s", (index_id,)
            ).fetchone()
            if r is None:
                return None
            return VectorIndexRecord(
                id=str(r["id"]),
                index_version=int(r["index_version"]),
                embedding_provider=r["embedding_provider"],
                embedding_model=str(r["embedding_model"]),
                dimensions=int(r["dimensions"]),
                status=r["status"],
                created_at=r.get("created_at"),
                updated_at=r.get("updated_at"),
            )

    def create_index(self, inp: VectorIndexRecord) -> VectorIndexRecord:
        table = _index_table_ident(inp.id)
        if not isinstance(inp.dimensions, int) or inp.dimensions < 1 or inp.dimensions > 8192:
            raise ValueError(f"Invalid embedding dimensions: {inp.dimensions}")
        idx_ws_doc = sql.Identifier(f"idx_emb_{inp.id}_ws_doc")
        idx_hnsw = sql.Identifier(f"idx_emb_{inp.id}_hnsw")
        dims_sql = sql.Literal(inp.dimensions)
        with self._connect() as conn, conn.transaction():
            r = conn.execute(
                """INSERT INTO ai_vec.vector_indexes
                   (id, index_version, embedding_provider, embedding_model, dimensions, status)
                   VALUES (%s,%s,%s,%s,%s,%s)
                   RETURNING *""",
                (
                    inp.id,
                    inp.index_version,
                    inp.embedding_provider,
                    inp.embedding_model,
                    inp.dimensions,
                    inp.status,
                ),
            ).fetchone()
            conn.execute(
                sql.SQL(
                    """CREATE TABLE IF NOT EXISTS {table} (
                         id TEXT PRIMARY KEY,
                         workspace_id TEXT NOT NULL,
                         document_id TEXT NOT NULL,
                         chunk_id TEXT NOT NULL,
                         embedding extensions.vector({dims}) NOT NULL,
                         retrieval_metadata JSONB NOT NULL DEFAULT '{{}}'::jsonb,
                         UNIQUE (workspace_id, chunk_id)
                       )"""
                ).format(table=table, dims=dims_sql)
            )
            conn.execute(
                sql.SQL(
                    "CREATE INDEX IF NOT EXISTS {idx} ON {table} (workspace_id, document_id)"
                ).format(idx=idx_ws_doc, table=table)
            )
            conn.execute(
                sql.SQL(
                    """CREATE INDEX IF NOT EXISTS {idx}
                       ON {table} USING hnsw (embedding extensions.vector_cosine_ops)
                       WITH (m = 16, ef_construction = 64)"""
                ).format(idx=idx_hnsw, table=table)
            )
            if r is None:
                raise RuntimeError("Failed to insert vector_indexes metadata.")
            return VectorIndexRecord(
                id=inp.id,
                index_version=inp.index_version,
                embedding_provider=inp.embedding_provider,
                embedding_model=inp.embedding_model,
                dimensions=inp.dimensions,
                status=inp.status,
                created_at=r.get("created_at"),
                updated_at=r.get("updated_at"),
            )

    def activate_index(self, index_id: str) -> VectorIndexRecord:
        with self._connect() as conn, conn.transaction():
            conn.execute(
                "UPDATE ai_vec.vector_indexes SET status = 'deprecated', updated_at = NOW() WHERE status = 'active'"
            )
            r = conn.execute(
                "UPDATE ai_vec.vector_indexes SET status = 'active', updated_at = NOW() WHERE id = %s RETURNING *",
                (index_id,),
            ).fetchone()
            if r is None:
                raise ValueError(f"Vector index not found: {index_id}")
            return VectorIndexRecord(
                id=str(r["id"]),
                index_version=int(r["index_version"]),
                embedding_provider=r["embedding_provider"],
                embedding_model=str(r["embedding_model"]),
                dimensions=int(r["dimensions"]),
                status=r["status"],
                created_at=r.get("created_at"),
                updated_at=r.get("updated_at"),
            )

    def upsert_embeddings(
        self,
        *,
        index_id: str,
        workspace_id: str,
        rows: list[dict[str, Any]],
    ) -> None:
        idx = self.get_index(index_id)
        if idx is None:
            raise ValueError(f"Vector index not found: {index_id}")
        table = _index_table_ident(index_id)
        stmt = sql.SQL(
            """INSERT INTO {table}
               (id, workspace_id, document_id, chunk_id, embedding, retrieval_metadata)
               VALUES (%s,%s,%s,%s,%s::extensions.vector,%s::jsonb)
               ON CONFLICT (workspace_id, chunk_id) DO UPDATE SET
                 embedding = EXCLUDED.embedding,
                 retrieval_metadata = EXCLUDED.retrieval_metadata"""
        ).format(table=table)
        with self._connect() as conn:
            for row in rows:
                emb: list[float] = row["embedding"]
                if len(emb) != idx.dimensions:
                    raise ValueError(
                        f'Embedding dimension mismatch for index "{idx.id}": expected {idx.dimensions}, got {len(emb)}'
                    )
                conn.execute(
                    stmt,
                    (
                        row["id"],
                        workspace_id,
                        row["documentId"],
                        row["chunkId"],
                        _vec_literal(emb),
                        json.dumps(row.get("metadata") or {}),
                    ),
                )
            conn.commit()

    def search(
        self,
        *,
        index_id: str,
        workspace_id: str,
        query_embedding: list[float],
        top_k: int,
        document_id: str | None = None,
    ) -> list[VectorMatch]:
        idx = self.get_index(index_id)
        if idx is None:
            raise ValueError(f"Vector index not found: {index_id}")
        if len(query_embedding) != idx.dimensions:
            raise ValueError(
                f'Embedding dimension mismatch for index "{idx.id}": expected {idx.dimensions}, got {len(query_embedding)}'
            )
        table = _index_table_ident(index_id)
        vec_sql = _vec_literal(query_embedding)
        with self._connect() as conn:
            if document_id:
                query = sql.SQL(
                    """SELECT id, document_id, chunk_id, retrieval_metadata,
                              1 - (embedding <=> %s::extensions.vector) AS score
                       FROM {table}
                       WHERE workspace_id = %s AND document_id = %s
                       ORDER BY embedding <=> %s::extensions.vector
                       LIMIT %s"""
                ).format(table=table)
                rows = conn.execute(
                    query, (vec_sql, workspace_id, document_id, vec_sql, top_k)
                ).fetchall()
            else:
                query = sql.SQL(
                    """SELECT id, document_id, chunk_id, retrieval_metadata,
                              1 - (embedding <=> %s::extensions.vector) AS score
                       FROM {table}
                       WHERE workspace_id = %s
                       ORDER BY embedding <=> %s::extensions.vector
                       LIMIT %s"""
                ).format(table=table)
                rows = conn.execute(query, (vec_sql, workspace_id, vec_sql, top_k)).fetchall()
            return [
                VectorMatch(
                    id=str(r["id"]),
                    document_id=str(r["document_id"]),
                    chunk_id=str(r["chunk_id"]),
                    score=float(r["score"]),
                    metadata=r.get("retrieval_metadata") or {},
                )
                for r in rows
            ]

    def delete_by_document(self, workspace_id: str, document_id: str) -> None:
        indexes = self.list_indexes()
        with self._connect() as conn:
            for idx in indexes:
                conn.execute(
                    sql.SQL(
                        "DELETE FROM {table} WHERE workspace_id = %s AND document_id = %s"
                    ).format(table=_index_table_ident(idx.id)),
                    (workspace_id, document_id),
                )
            conn.commit()

    def delete_by_workspace(self, workspace_id: str) -> None:
        indexes = self.list_indexes()
        with self._connect() as conn:
            for idx in indexes:
                conn.execute(
                    sql.SQL("DELETE FROM {table} WHERE workspace_id = %s").format(
                        table=_index_table_ident(idx.id)
                    ),
                    (workspace_id,),
                )
            conn.commit()
