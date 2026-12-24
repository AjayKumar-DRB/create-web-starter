"""Provider capability catalog matching TS runtime (Anthropic is chat-only)."""

from __future__ import annotations

from collections.abc import Sequence

from ..contracts import AiModelCapability, AiProviderId
from ..security.errors import AiServiceError

PROVIDER_CAPABILITIES: dict[AiProviderId, tuple[AiModelCapability, ...]] = {
    "openai": ("chat", "streaming", "embeddings", "vision", "tool_use", "reasoning"),
    "anthropic": ("chat", "streaming", "vision", "tool_use", "reasoning"),
    "google-gemini": ("chat", "streaming", "embeddings", "vision", "tool_use", "reasoning"),
}


def assert_provider_enabled(
    provider: AiProviderId,
    enabled_providers: Sequence[AiProviderId],
) -> None:
    if provider not in enabled_providers:
        raise AiServiceError(
            422,
            "PROVIDER_NOT_CONFIGURED",
            f'Provider "{provider}" is not enabled in ai_config.py.',
        )


def assert_provider_capability(
    provider: AiProviderId,
    capability: AiModelCapability,
) -> None:
    supported = PROVIDER_CAPABILITIES.get(provider, ())
    if capability not in supported:
        raise AiServiceError(
            422,
            "PROVIDER_CAPABILITY_UNSUPPORTED",
            f'Provider "{provider}" does not support "{capability}".',
        )
