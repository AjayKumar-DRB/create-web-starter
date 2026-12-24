"""Workspace-scoped local document storage with strict traversal defense."""

from __future__ import annotations

import re
import shutil
from pathlib import Path
from typing import Protocol

from ..security.errors import AiServiceError

_SAFE_SEGMENT_RE = re.compile(r"^[a-zA-Z0-9._-]+$")


class DocumentStoragePort(Protocol):
    def put_object(self, workspace_id: str, storage_key: str, content: bytes) -> None: ...
    def get_object(self, workspace_id: str, storage_key: str) -> bytes: ...
    def delete_object(self, workspace_id: str, storage_key: str) -> None: ...
    def delete_workspace_prefix(self, workspace_id: str) -> None: ...


class LocalDocumentStorage:
    def __init__(self, root_dir: str | Path) -> None:
        self._root_dir = Path(root_dir).resolve()

    def _resolve_safe_path(self, workspace_id: str, storage_key: str) -> Path:
        if not _SAFE_SEGMENT_RE.match(workspace_id):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid workspace storage identifier.")
        normalized = storage_key.replace("\\", "/")
        segments = normalized.split("/")
        if (
            normalized.startswith("/")
            or not normalized.startswith(f"{workspace_id}/")
            or any(seg in ("..", ".", "") for seg in segments)
        ):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid document storage key.")
        resolved = (self._root_dir / normalized).resolve()
        ws_root = (self._root_dir / workspace_id).resolve()
        try:
            resolved.relative_to(ws_root)
        except ValueError as err:
            raise AiServiceError(
                400, "VALIDATION_ERROR", "Storage path escapes workspace root."
            ) from err
        return resolved

    def put_object(self, workspace_id: str, storage_key: str, content: bytes) -> None:
        dest = self._resolve_safe_path(workspace_id, storage_key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(content)

    def get_object(self, workspace_id: str, storage_key: str) -> bytes:
        dest = self._resolve_safe_path(workspace_id, storage_key)
        return dest.read_bytes()

    def delete_object(self, workspace_id: str, storage_key: str) -> None:
        dest = self._resolve_safe_path(workspace_id, storage_key)
        dest.unlink(missing_ok=True)

    def delete_workspace_prefix(self, workspace_id: str) -> None:
        if not _SAFE_SEGMENT_RE.match(workspace_id):
            raise AiServiceError(400, "VALIDATION_ERROR", "Invalid workspace storage identifier.")
        ws_root = (self._root_dir / workspace_id).resolve()
        if ws_root.exists():
            shutil.rmtree(ws_root, ignore_errors=True)
