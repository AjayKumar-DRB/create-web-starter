"""Workspace-scoped lifecycle sagas and credential metadata helpers."""

from __future__ import annotations

from ..contracts import AiProviderId
from ..db.ports import OperationalDb, VectorDb
from ..storage.local_fs import DocumentStoragePort


def scoped_thread_id(workspace_id: str, thread_id: str) -> str:
    return f"{workspace_id}:{thread_id}"


def execute_document_deletion_saga(
    *,
    operational_db: OperationalDb,
    vector_db: VectorDb,
    storage: DocumentStoragePort,
    workspace_id: str,
    document_id: str,
) -> dict[str, bool]:
    vector_db.delete_by_document(workspace_id, document_id)
    storage_key = operational_db.delete_document_cascade(workspace_id, document_id)
    if storage_key:
        storage.delete_object(workspace_id, storage_key)
        return {"storageDeleted": True}
    return {"storageDeleted": False}


def execute_workspace_purge_saga(
    *,
    operational_db: OperationalDb,
    vector_db: VectorDb,
    storage: DocumentStoragePort,
    workspace_id: str,
) -> dict[str, int]:
    vector_db.delete_by_workspace(workspace_id)
    storage_keys = operational_db.purge_workspace_operational_data(workspace_id)
    storage.delete_workspace_prefix(workspace_id)
    return {"objectsCleared": len(storage_keys)}


def key_hint_from_api_key(api_key: str) -> str:
    trimmed = api_key.strip()
    return "****" if len(trimmed) <= 4 else f"...{trimmed[-4:]}"


def build_credential_probe_config(provider: AiProviderId) -> dict[str, str]:
    if provider == "openai":
        return {"provider": provider, "endpoint": "https://api.openai.com/v1/models"}
    if provider == "anthropic":
        return {"provider": provider, "endpoint": "https://api.anthropic.com/v1/models"}
    return {
        "provider": provider,
        "endpoint": "https://generativelanguage.googleapis.com/v1beta/models",
    }
