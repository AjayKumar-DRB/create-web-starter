"""Upload validation and deterministic text chunking matching TS runtime."""

from __future__ import annotations

import hashlib

from ..db.ports import DocumentChunkRecord
from ..security.errors import AiServiceError

ALLOWED_UPLOAD_MIMES = frozenset(
    {
        "text/plain",
        "text/markdown",
        "application/json",
        "application/pdf",
    }
)


def validate_upload_metadata(*, mime_type: str, size_bytes: int, max_upload_bytes: int) -> None:
    if mime_type.lower() not in ALLOWED_UPLOAD_MIMES:
        raise AiServiceError(
            400, "VALIDATION_ERROR", f"Unsupported document MIME type: {mime_type}"
        )
    if size_bytes < 1 or size_bytes > max_upload_bytes:
        raise AiServiceError(
            400,
            "VALIDATION_ERROR",
            f"Document size must be between 1 and {max_upload_bytes} bytes.",
        )


def chunk_document_text(
    *,
    workspace_id: str,
    document_id: str,
    text: str,
    chunk_size_chars: int = 1200,
    overlap_chars: int = 200,
) -> list[DocumentChunkRecord]:
    overlap = min(overlap_chars, chunk_size_chars // 2)
    clean = text.strip()
    if not clean:
        return []

    chunks: list[DocumentChunkRecord] = []
    start = 0
    idx = 0
    while start < len(clean):
        end = min(len(clean), start + chunk_size_chars)
        content = clean[start:end]
        digest = hashlib.sha256(f"{document_id}:{idx}:{content}".encode()).hexdigest()[:16]
        chunks.append(
            DocumentChunkRecord(
                id=f"chk_{digest}",
                workspace_id=workspace_id,
                document_id=document_id,
                chunk_index=idx,
                content=content,
                metadata={"startOffset": start, "endOffset": end},
            )
        )
        if end >= len(clean):
            break
        start = end - overlap
        idx += 1
    return chunks
