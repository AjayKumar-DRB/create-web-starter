"""Dynamic model discovery via provider REST APIs (OpenAI, Anthropic paginated, Gemini)."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from typing import Any, Protocol
from urllib.parse import quote

import httpx

from ..contracts import AiModelCapability, AiProviderId
from ..observability import log_json
from ..security.errors import AiServiceError

_EMBED_RE = re.compile(r"embedding", re.IGNORECASE)


@dataclass(frozen=True)
class NormalizedModelInfo:
    provider: AiProviderId
    id: str
    displayName: str
    capabilities: list[AiModelCapability]
    inputTokenLimit: int | None = None
    outputTokenLimit: int | None = None
    createdAt: str | None = None


class RedisCacheLike(Protocol):
    def get(self, key: str) -> str | bytes | None: ...
    def set(self, key: str, value: str, *, ex: int) -> Any: ...
    def delete(self, *keys: str) -> int: ...


def build_model_cache_key(
    workspace_id: str,
    provider: AiProviderId,
    source: str,
    credential_version: int | None,
) -> str:
    version_part = f"v{credential_version or 0}" if source == "byok" else "app"
    return f"ai:models:{workspace_id}:{provider}:{source}:{version_part}"


def _fetch_json(
    client: httpx.Client,
    url: str,
    headers: dict[str, str],
    timeout_s: float,
) -> dict[str, Any]:
    try:
        resp = client.get(url, headers=headers, timeout=timeout_s)
    except httpx.TimeoutException as err:
        raise AiServiceError(
            504, "UPSTREAM_TIMEOUT", "Provider model discovery timed out.", retryable=True
        ) from err
    except Exception as err:
        raise AiServiceError(
            503, "SERVICE_UNAVAILABLE", "Provider request failed.", retryable=True
        ) from err

    if resp.status_code in (401, 403):
        raise AiServiceError(422, "BYOK_INVALID_KEY", "Provider rejected credentials.")
    if resp.status_code == 429:
        raise AiServiceError(
            429, "RATE_LIMITED", "Provider rate limit exceeded.", retryable=True
        )
    if resp.status_code >= 400:
        raise AiServiceError(
            503,
            "SERVICE_UNAVAILABLE",
            f"Provider model discovery failed with HTTP {resp.status_code}.",
            retryable=True,
        )
    body = resp.json()
    return body if isinstance(body, dict) else {}


def _to_wire_dict(m: NormalizedModelInfo) -> dict[str, Any]:
    d = asdict(m)
    return {k: v for k, v in d.items() if v is not None}


def discover_provider_models(
    *,
    workspace_id: str,
    provider: AiProviderId,
    api_key: str,
    credential_source: str,
    credential_version: int | None,
    capability: AiModelCapability | None = None,
    refresh: bool = False,
    cache: RedisCacheLike | None = None,
    cache_ttl_seconds: int = 900,
    timeout_s: float = 10.0,
    http_client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    cache_key = build_model_cache_key(workspace_id, provider, credential_source, credential_version)

    if not refresh and cache is not None:
        try:
            raw_cached = cache.get(cache_key)
            if raw_cached:
                cached_text = raw_cached.decode("utf-8") if isinstance(raw_cached, bytes) else raw_cached
                cached_list: list[dict[str, Any]] = json.loads(cached_text)
                if capability:
                    return [m for m in cached_list if capability in m.get("capabilities", [])]
                return cached_list
        except Exception as err:
            log_json("warn", "model_cache_read_failed", message=str(err))

    owns_client = http_client is None
    client = http_client or httpx.Client()
    try:
        normalized: list[NormalizedModelInfo] = []
        if provider == "openai":
            body = _fetch_json(
                client,
                "https://api.openai.com/v1/models",
                {"Authorization": f"Bearer {api_key}"},
                timeout_s,
            )
            raw_data_o = body.get("data")
            data: list[Any] = raw_data_o if isinstance(raw_data_o, list) else []
            for raw in data:
                if not isinstance(raw, dict):
                    continue
                mid = str(raw.get("id", ""))
                is_embed = bool(_EMBED_RE.search(mid))
                created_val = raw.get("created")
                created_at = (
                    datetime.fromtimestamp(created_val, tz=UTC).isoformat().replace("+00:00", "Z")
                    if isinstance(created_val, (int, float))
                    else None
                )
                caps: list[AiModelCapability] = (
                    ["embeddings"] if is_embed else ["chat", "streaming", "tool_use"]
                )
                normalized.append(
                    NormalizedModelInfo(
                        provider="openai",
                        id=mid,
                        displayName=mid,
                        capabilities=caps,
                        createdAt=created_at,
                    )
                )
        elif provider == "anthropic":
            after_id: str | None = None
            for _ in range(10):
                url = (
                    f"https://api.anthropic.com/v1/models?after_id={quote(after_id, safe='')}"
                    if after_id
                    else "https://api.anthropic.com/v1/models"
                )
                body = _fetch_json(
                    client,
                    url,
                    {"x-api-key": api_key, "anthropic-version": "2023-06-01"},
                    timeout_s,
                )
                raw_data_a = body.get("data")
                data_a: list[Any] = raw_data_a if isinstance(raw_data_a, list) else []
                for raw in data_a:
                    if not isinstance(raw, dict):
                        continue
                    mid = str(raw.get("id", ""))
                    normalized.append(
                        NormalizedModelInfo(
                            provider="anthropic",
                            id=mid,
                            displayName=str(raw.get("display_name") or mid),
                            capabilities=["chat", "streaming", "vision", "tool_use"],
                            createdAt=str(raw["created_at"])
                            if isinstance(raw.get("created_at"), str)
                            else None,
                        )
                    )
                if not body.get("has_more") or not isinstance(body.get("last_id"), str):
                    break
                after_id = body["last_id"]
        else:
            url = f"https://generativelanguage.googleapis.com/v1beta/models?key={quote(api_key, safe='')}"
            body = _fetch_json(client, url, {}, timeout_s)
            raw_models = body.get("models")
            models: list[Any] = raw_models if isinstance(raw_models, list) else []
            for raw in models:
                if not isinstance(raw, dict):
                    continue
                methods = raw.get("supportedGenerationMethods") or []
                caps_g: list[AiModelCapability] = []
                if "generateContent" in methods:
                    caps_g.append("chat")
                if "streamGenerateContent" in methods:
                    caps_g.append("streaming")
                if "embedContent" in methods:
                    caps_g.append("embeddings")
                name = str(raw.get("name", ""))
                base_id = str(raw.get("baseModelId") or name.removeprefix("models/"))
                normalized.append(
                    NormalizedModelInfo(
                        provider="google-gemini",
                        id=base_id,
                        displayName=str(raw.get("displayName") or base_id),
                        capabilities=caps_g,
                        inputTokenLimit=raw.get("inputTokenLimit")
                        if isinstance(raw.get("inputTokenLimit"), int)
                        else None,
                        outputTokenLimit=raw.get("outputTokenLimit")
                        if isinstance(raw.get("outputTokenLimit"), int)
                        else None,
                    )
                )
    finally:
        if owns_client:
            client.close()

    wire_list = [_to_wire_dict(m) for m in normalized]
    if cache is not None:
        try:
            cache.set(cache_key, json.dumps(wire_list), ex=cache_ttl_seconds)
        except Exception as err:
            log_json("warn", "model_cache_write_failed", message=str(err))

    if capability:
        return [m for m in wire_list if capability in m.get("capabilities", [])]
    return wire_list
