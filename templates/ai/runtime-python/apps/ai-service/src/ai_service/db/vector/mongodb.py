"""MongoDB <project>_ai_vec adapter (Atlas / mongot $vectorSearch)."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any, Literal

from pymongo import MongoClient

from ..ports import VectorIndexRecord, VectorMatch

_INDEX_ID_RE = re.compile(r"^[a-z0-9_]{1,48}$")


def _collection_name(index_id: str) -> str:
    if not _INDEX_ID_RE.match(index_id):
        raise ValueError(f'Invalid vector index identifier: "{index_id}"')
    return f"embeddings_{index_id}"


class MongoVectorDb:
    kind: Literal["postgres", "mongodb"] = "mongodb"

    def __init__(self, connection_string: str, db_name: str | None = None) -> None:
        self._client: MongoClient[dict[str, Any]] = MongoClient(connection_string)
        self._db = self._client[db_name] if db_name else self._client.get_default_database()

    def health_check(self) -> None:
        self._db.command("ping")

    def close(self) -> None:
        self._client.close()

    def list_indexes(self) -> list[VectorIndexRecord]:
        docs = self._db["vector_indexes"].find().sort("indexVersion", -1)
        return [
            VectorIndexRecord(
                id=str(d["_id"]),
                index_version=int(d["indexVersion"]),
                embedding_provider=d["embeddingProvider"],
                embedding_model=str(d["embeddingModel"]),
                dimensions=int(d["dimensions"]),
                status=d["status"],
                created_at=d.get("createdAt"),
                updated_at=d.get("updatedAt"),
            )
            for d in docs
        ]

    def get_index(self, index_id: str) -> VectorIndexRecord | None:
        d = self._db["vector_indexes"].find_one({"_id": index_id})
        if d is None:
            return None
        return VectorIndexRecord(
            id=str(d["_id"]),
            index_version=int(d["indexVersion"]),
            embedding_provider=d["embeddingProvider"],
            embedding_model=str(d["embeddingModel"]),
            dimensions=int(d["dimensions"]),
            status=d["status"],
            created_at=d.get("createdAt"),
            updated_at=d.get("updatedAt"),
        )

    def create_index(self, inp: VectorIndexRecord) -> VectorIndexRecord:
        coll = _collection_name(inp.id)
        now = datetime.now(UTC)
        self._db["vector_indexes"].insert_one(
            {
                "_id": inp.id,
                "indexVersion": inp.index_version,
                "embeddingProvider": inp.embedding_provider,
                "embeddingModel": inp.embedding_model,
                "dimensions": inp.dimensions,
                "status": inp.status,
                "createdAt": now,
                "updatedAt": now,
            }
        )
        self._db[coll].create_index([("workspaceId", 1), ("chunkId", 1)], unique=True)
        self._db[coll].create_index([("workspaceId", 1), ("documentId", 1)])
        return VectorIndexRecord(
            id=inp.id,
            index_version=inp.index_version,
            embedding_provider=inp.embedding_provider,
            embedding_model=inp.embedding_model,
            dimensions=inp.dimensions,
            status=inp.status,
            created_at=now,
            updated_at=now,
        )

    def activate_index(self, index_id: str) -> VectorIndexRecord:
        now = datetime.now(UTC)
        self._db["vector_indexes"].update_many(
            {"status": "active"}, {"$set": {"status": "deprecated", "updatedAt": now}}
        )
        self._db["vector_indexes"].update_one(
            {"_id": index_id}, {"$set": {"status": "active", "updatedAt": now}}
        )
        rec = self.get_index(index_id)
        if rec is None:
            raise ValueError(f"Vector index not found: {index_id}")
        return rec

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
        coll = _collection_name(index_id)
        for row in rows:
            emb: list[float] = row["embedding"]
            if len(emb) != idx.dimensions:
                raise ValueError(
                    f'Embedding dimension mismatch for index "{idx.id}": expected {idx.dimensions}, got {len(emb)}'
                )
            self._db[coll].update_one(
                {"workspaceId": workspace_id, "chunkId": row["chunkId"]},
                {
                    "$set": {
                        "_id": row["id"],
                        "workspaceId": workspace_id,
                        "documentId": row["documentId"],
                        "chunkId": row["chunkId"],
                        "embedding": emb,
                        "retrievalMetadata": row.get("metadata") or {},
                    }
                },
                upsert=True,
            )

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
        coll = _collection_name(index_id)
        pre_filter: dict[str, Any] = {"workspaceId": workspace_id}
        if document_id:
            pre_filter["documentId"] = document_id
        pipeline: list[dict[str, Any]] = [
            {
                "$vectorSearch": {
                    "index": f"vs_{index_id}",
                    "path": "embedding",
                    "queryVector": query_embedding,
                    "numCandidates": max(top_k * 10, 50),
                    "limit": top_k,
                    "filter": pre_filter,
                }
            },
            {
                "$project": {
                    "_id": 1,
                    "documentId": 1,
                    "chunkId": 1,
                    "retrievalMetadata": 1,
                    "score": {"$meta": "vectorSearchScore"},
                }
            },
        ]
        docs = list(self._db[coll].aggregate(pipeline))
        return [
            VectorMatch(
                id=str(d["_id"]),
                document_id=str(d["documentId"]),
                chunk_id=str(d["chunkId"]),
                score=float(d["score"]),
                metadata=d.get("retrievalMetadata") or {},
            )
            for d in docs
        ]

    def delete_by_document(self, workspace_id: str, document_id: str) -> None:
        for idx in self.list_indexes():
            self._db[_collection_name(idx.id)].delete_many(
                {"workspaceId": workspace_id, "documentId": document_id}
            )

    def delete_by_workspace(self, workspace_id: str) -> None:
        for idx in self.list_indexes():
            self._db[_collection_name(idx.id)].delete_many({"workspaceId": workspace_id})
