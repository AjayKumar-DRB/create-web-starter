"""Workspace-pre-filtered vector retrieval hydrated from operational DB chunks."""

from __future__ import annotations

from typing import Any

from ..db.ports import OperationalDb, VectorDb


def retrieve_workspace_context(
    *,
    operational_db: OperationalDb,
    vector_db: VectorDb,
    workspace_id: str,
    index_id: str,
    query_embedding: list[float],
    top_k: int = 5,
    document_id: str | None = None,
) -> list[dict[str, Any]]:
    matches = vector_db.search(
        index_id=index_id,
        workspace_id=workspace_id,
        query_embedding=query_embedding,
        top_k=top_k,
        document_id=document_id,
    )
    if not matches:
        return []
    chunks = operational_db.list_document_chunks(workspace_id, document_id)
    by_id = {c.id: c for c in chunks}
    results: list[dict[str, Any]] = []
    for m in matches:
        chunk = by_id.get(m.chunk_id)
        results.append(
            {
                "documentId": m.document_id,
                "chunkId": m.chunk_id,
                "score": m.score,
                "content": chunk.content if chunk else None,
                "metadata": m.metadata,
            }
        )
    return results
