import { Pool } from 'pg';
import pgvector from 'pgvector/pg';
import type { AiProviderId, VectorIndexStatus } from '{{PROJECT_SCOPE}}/ai-contracts';
import type { VectorDb, VectorIndexRecord, VectorMatch } from '../ports.js';

const INDEX_TABLE_ID_RE = /^[a-z0-9_]{1,48}$/;

function indexTableName(indexId: string): string {
  if (!INDEX_TABLE_ID_RE.test(indexId)) {
    throw new Error(`Invalid vector index identifier: "${indexId}"`);
  }
  return `ai_vec.embeddings_${indexId}`;
}

export class PostgresVectorDb implements VectorDb {
  public readonly kind = 'postgres' as const;
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
  }

  async healthCheck(): Promise<void> {
    await this.pool.query('SELECT 1 FROM ai_vec.__ai_vec_migrations LIMIT 1');
    await this.pool
      .query(`SELECT extname FROM pg_extension WHERE extname = 'vector'`)
      .then((res) => {
        if ((res.rowCount ?? 0) === 0) {
          throw new Error('pgvector extension is not installed');
        }
      });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async listIndexes(): Promise<VectorIndexRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ai_vec.vector_indexes ORDER BY index_version DESC`
    );
    return res.rows.map((r) => {
      const rec = r as Record<string, unknown>;
      return {
        id: String(rec.id),
        indexVersion: Number(rec.index_version),
        embeddingProvider: String(rec.embedding_provider) as AiProviderId,
        embeddingModel: String(rec.embedding_model),
        dimensions: Number(rec.dimensions),
        status: String(rec.status) as VectorIndexStatus,
        createdAt: rec.created_at as Date,
        updatedAt: rec.updated_at as Date,
      };
    });
  }

  async getIndex(indexId: string): Promise<VectorIndexRecord | null> {
    const res = await this.pool.query(`SELECT * FROM ai_vec.vector_indexes WHERE id = $1`, [
      indexId,
    ]);
    const rec = res.rows[0] as Record<string, unknown> | undefined;
    if (!rec) return null;
    return {
      id: String(rec.id),
      indexVersion: Number(rec.index_version),
      embeddingProvider: String(rec.embedding_provider) as AiProviderId,
      embeddingModel: String(rec.embedding_model),
      dimensions: Number(rec.dimensions),
      status: String(rec.status) as VectorIndexStatus,
      createdAt: rec.created_at as Date,
      updatedAt: rec.updated_at as Date,
    };
  }

  async createIndex(input: {
    id: string;
    indexVersion: number;
    embeddingProvider: AiProviderId;
    embeddingModel: string;
    dimensions: number;
    status: VectorIndexStatus;
  }): Promise<VectorIndexRecord> {
    const table = indexTableName(input.id);
    if (!Number.isInteger(input.dimensions) || input.dimensions < 1 || input.dimensions > 8192) {
      throw new Error(`Invalid embedding dimensions: ${input.dimensions}`);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `INSERT INTO ai_vec.vector_indexes (id, index_version, embedding_provider, embedding_model, dimensions, status)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [
          input.id,
          input.indexVersion,
          input.embeddingProvider,
          input.embeddingModel,
          input.dimensions,
          input.status,
        ]
      );
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${table} (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL,
           document_id TEXT NOT NULL,
           chunk_id TEXT NOT NULL,
           embedding extensions.vector(${input.dimensions}) NOT NULL,
           retrieval_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
           UNIQUE (workspace_id, chunk_id)
         )`
      );
      await client.query(
        `CREATE INDEX IF NOT EXISTS idx_emb_${input.id}_ws_doc
         ON ${table} (workspace_id, document_id)`
      );
      await client.query(
        `CREATE INDEX IF NOT EXISTS idx_emb_${input.id}_hnsw
         ON ${table} USING hnsw (embedding extensions.vector_cosine_ops)
         WITH (m = 16, ef_construction = 64)`
      );
      await client.query('COMMIT');
      const rec = res.rows[0] as Record<string, unknown>;
      return {
        ...input,
        createdAt: rec.created_at as Date,
        updatedAt: rec.updated_at as Date,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async activateIndex(indexId: string): Promise<VectorIndexRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE ai_vec.vector_indexes SET status = 'deprecated', updated_at = NOW() WHERE status = 'active'`
      );
      const res = await client.query(
        `UPDATE ai_vec.vector_indexes SET status = 'active', updated_at = NOW() WHERE id = $1 RETURNING *`,
        [indexId]
      );
      const rec = res.rows[0] as Record<string, unknown> | undefined;
      if (!rec) {
        throw new Error(`Vector index not found: ${indexId}`);
      }
      await client.query('COMMIT');
      return {
        id: String(rec.id),
        indexVersion: Number(rec.index_version),
        embeddingProvider: String(rec.embedding_provider) as AiProviderId,
        embeddingModel: String(rec.embedding_model),
        dimensions: Number(rec.dimensions),
        status: String(rec.status) as VectorIndexStatus,
        createdAt: rec.created_at as Date,
        updatedAt: rec.updated_at as Date,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async upsertEmbeddings(params: {
    indexId: string;
    workspaceId: string;
    rows: Array<{
      id: string;
      documentId: string;
      chunkId: string;
      embedding: number[];
      metadata: Record<string, unknown>;
    }>;
  }): Promise<void> {
    const idx = await this.getIndex(params.indexId);
    if (!idx) throw new Error(`Vector index not found: ${params.indexId}`);
    const table = indexTableName(params.indexId);
    for (const row of params.rows) {
      if (row.embedding.length !== idx.dimensions) {
        throw new Error(
          `Embedding dimension mismatch for index "${idx.id}": expected ${idx.dimensions}, got ${row.embedding.length}`
        );
      }
      await this.pool.query(
        `INSERT INTO ${table} (id, workspace_id, document_id, chunk_id, embedding, retrieval_metadata)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (workspace_id, chunk_id) DO UPDATE SET
           embedding = EXCLUDED.embedding,
           retrieval_metadata = EXCLUDED.retrieval_metadata`,
        [
          row.id,
          params.workspaceId,
          row.documentId,
          row.chunkId,
          pgvector.toSql(row.embedding),
          JSON.stringify(row.metadata),
        ]
      );
    }
  }

  async search(params: {
    indexId: string;
    workspaceId: string;
    queryEmbedding: number[];
    topK: number;
    documentId?: string;
  }): Promise<VectorMatch[]> {
    const idx = await this.getIndex(params.indexId);
    if (!idx) throw new Error(`Vector index not found: ${params.indexId}`);
    if (params.queryEmbedding.length !== idx.dimensions) {
      throw new Error(
        `Embedding dimension mismatch for index "${idx.id}": expected ${idx.dimensions}, got ${params.queryEmbedding.length}`
      );
    }
    const table = indexTableName(params.indexId);
    const vecSql = pgvector.toSql(params.queryEmbedding);
    // Mandatory workspace_id pre-filter before cosine ranking
    const res = params.documentId
      ? await this.pool.query(
          `SELECT id, document_id, chunk_id, retrieval_metadata,
                  1 - (embedding <=> $1::extensions.vector) AS score
           FROM ${table}
           WHERE workspace_id = $2 AND document_id = $3
           ORDER BY embedding <=> $1::extensions.vector
           LIMIT $4`,
          [vecSql, params.workspaceId, params.documentId, params.topK]
        )
      : await this.pool.query(
          `SELECT id, document_id, chunk_id, retrieval_metadata,
                  1 - (embedding <=> $1::extensions.vector) AS score
           FROM ${table}
           WHERE workspace_id = $2
           ORDER BY embedding <=> $1::extensions.vector
           LIMIT $3`,
          [vecSql, params.workspaceId, params.topK]
        );
    return res.rows.map((r) => {
      const rec = r as Record<string, unknown>;
      return {
        id: String(rec.id),
        documentId: String(rec.document_id),
        chunkId: String(rec.chunk_id),
        score: Number(rec.score),
        metadata: (rec.retrieval_metadata as Record<string, unknown>) ?? {},
      };
    });
  }

  async deleteByDocument(workspaceId: string, documentId: string): Promise<void> {
    const indexes = await this.listIndexes();
    for (const idx of indexes) {
      await this.pool.query(
        `DELETE FROM ${indexTableName(idx.id)} WHERE workspace_id = $1 AND document_id = $2`,
        [workspaceId, documentId]
      );
    }
  }

  async deleteByWorkspace(workspaceId: string): Promise<void> {
    const indexes = await this.listIndexes();
    for (const idx of indexes) {
      await this.pool.query(`DELETE FROM ${indexTableName(idx.id)} WHERE workspace_id = $1`, [
        workspaceId,
      ]);
    }
  }
}
