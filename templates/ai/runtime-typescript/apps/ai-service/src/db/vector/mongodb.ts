import { MongoClient, type Db } from 'mongodb';
import type { AiProviderId, VectorIndexStatus } from '{{PROJECT_SCOPE}}/ai-contracts';
import type { VectorDb, VectorIndexRecord, VectorMatch } from '../ports.js';

function collectionName(indexId: string): string {
  if (!/^[a-z0-9_]{1,48}$/.test(indexId)) {
    throw new Error(`Invalid vector index identifier: "${indexId}"`);
  }
  return `embeddings_${indexId}`;
}

export class MongoVectorDb implements VectorDb {
  public readonly kind = 'mongodb' as const;
  private readonly client: MongoClient;
  private readonly db: Db;

  constructor(connectionString: string, dbName?: string) {
    this.client = new MongoClient(connectionString);
    this.db = this.client.db(dbName);
  }

  async healthCheck(): Promise<void> {
    await this.db.command({ ping: 1 });
    // Validate $vectorSearch / listSearchIndexes support (fails cleanly on plain standalone mongo:8)
    const indexes = await this.listIndexes();
    if (indexes.length > 0) {
      const col = this.db.collection(collectionName(indexes[0]!.id));
      await col.listSearchIndexes().toArray();
    } else {
      const probeCol = this.db.collection('ai_vec_migrations');
      await probeCol.listSearchIndexes().toArray();
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async listIndexes(): Promise<VectorIndexRecord[]> {
    const docs = await this.db
      .collection('vector_indexes')
      .find({})
      .sort({ indexVersion: -1 })
      .toArray();
    return docs.map((d) => ({
      id: String(d.id),
      indexVersion: Number(d.indexVersion),
      embeddingProvider: String(d.embeddingProvider) as AiProviderId,
      embeddingModel: String(d.embeddingModel),
      dimensions: Number(d.dimensions),
      status: String(d.status) as VectorIndexStatus,
      createdAt: d.createdAt as Date,
      updatedAt: d.updatedAt as Date,
    }));
  }

  async getIndex(indexId: string): Promise<VectorIndexRecord | null> {
    const d = await this.db.collection('vector_indexes').findOne({ id: indexId });
    if (!d) return null;
    return {
      id: String(d.id),
      indexVersion: Number(d.indexVersion),
      embeddingProvider: String(d.embeddingProvider) as AiProviderId,
      embeddingModel: String(d.embeddingModel),
      dimensions: Number(d.dimensions),
      status: String(d.status) as VectorIndexStatus,
      createdAt: d.createdAt as Date,
      updatedAt: d.updatedAt as Date,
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
    const colName = collectionName(input.id);
    const now = new Date();
    await this.db.collection('vector_indexes').insertOne({
      _id: input.id as never,
      ...input,
      createdAt: now,
      updatedAt: now,
    });
    const col = this.db.collection(colName);
    await col.createIndex({ workspaceId: 1, chunkId: 1 }, { unique: true });
    await col.createIndex({ workspaceId: 1, documentId: 1 });
    await col.createSearchIndex({
      name: `vs_${input.id}`,
      type: 'vectorSearch',
      definition: {
        fields: [
          {
            type: 'vector',
            path: 'embedding',
            numDimensions: input.dimensions,
            similarity: 'cosine',
          },
          { type: 'filter', path: 'workspaceId' },
          { type: 'filter', path: 'documentId' },
        ],
      },
    });
    return { ...input, createdAt: now, updatedAt: now };
  }

  async activateIndex(indexId: string): Promise<VectorIndexRecord> {
    await this.db
      .collection('vector_indexes')
      .updateMany({ status: 'active' }, { $set: { status: 'deprecated', updatedAt: new Date() } });
    const res = await this.db
      .collection('vector_indexes')
      .findOneAndUpdate(
        { id: indexId },
        { $set: { status: 'active', updatedAt: new Date() } },
        { returnDocument: 'after' }
      );
    if (!res) throw new Error(`Vector index not found: ${indexId}`);
    return {
      id: String(res.id),
      indexVersion: Number(res.indexVersion),
      embeddingProvider: String(res.embeddingProvider) as AiProviderId,
      embeddingModel: String(res.embeddingModel),
      dimensions: Number(res.dimensions),
      status: String(res.status) as VectorIndexStatus,
      createdAt: res.createdAt as Date,
      updatedAt: res.updatedAt as Date,
    };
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
    const col = this.db.collection(collectionName(params.indexId));
    for (const row of params.rows) {
      if (row.embedding.length !== idx.dimensions) {
        throw new Error(
          `Embedding dimension mismatch for index "${idx.id}": expected ${idx.dimensions}, got ${row.embedding.length}`
        );
      }
      await col.updateOne(
        { workspaceId: params.workspaceId, chunkId: row.chunkId },
        {
          $set: {
            id: row.id,
            workspaceId: params.workspaceId,
            documentId: row.documentId,
            chunkId: row.chunkId,
            embedding: row.embedding,
            metadata: row.metadata,
          },
        },
        { upsert: true }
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
    const filter: Record<string, unknown> = { workspaceId: params.workspaceId };
    if (params.documentId) filter.documentId = params.documentId;
    const docs = await this.db
      .collection(collectionName(params.indexId))
      .aggregate([
        {
          $vectorSearch: {
            index: `vs_${params.indexId}`,
            path: 'embedding',
            queryVector: params.queryEmbedding,
            numCandidates: Math.max(params.topK * 10, 100),
            limit: params.topK,
            filter,
          },
        },
        {
          $project: {
            id: 1,
            documentId: 1,
            chunkId: 1,
            metadata: 1,
            score: { $meta: 'vectorSearchScore' },
          },
        },
      ])
      .toArray();
    return docs.map((d) => ({
      id: String(d.id),
      documentId: String(d.documentId),
      chunkId: String(d.chunkId),
      score: Number(d.score),
      metadata: (d.metadata as Record<string, unknown>) ?? {},
    }));
  }

  async deleteByDocument(workspaceId: string, documentId: string): Promise<void> {
    const indexes = await this.listIndexes();
    for (const idx of indexes) {
      await this.db.collection(collectionName(idx.id)).deleteMany({ workspaceId, documentId });
    }
  }

  async deleteByWorkspace(workspaceId: string): Promise<void> {
    const indexes = await this.listIndexes();
    for (const idx of indexes) {
      await this.db.collection(collectionName(idx.id)).deleteMany({ workspaceId });
    }
  }
}
