import type { AiModelCapability, AiProviderId } from '{{PROJECT_SCOPE}}/ai-contracts';
import { AiServiceError } from '../security/errors.js';

export const PROVIDER_CAPABILITIES: Record<AiProviderId, readonly AiModelCapability[]> = {
  openai: ['chat', 'streaming', 'embeddings', 'vision', 'tool_use', 'reasoning'],
  anthropic: ['chat', 'streaming', 'vision', 'tool_use', 'reasoning'], // chat-only (no embeddings API)
  'google-gemini': ['chat', 'streaming', 'embeddings', 'vision', 'tool_use', 'reasoning'],
};

export function assertProviderEnabled(
  provider: AiProviderId,
  enabledProviders: readonly AiProviderId[]
): void {
  if (!enabledProviders.includes(provider)) {
    throw new AiServiceError(
      422,
      'PROVIDER_NOT_CONFIGURED',
      `Provider "${provider}" is not enabled in ai.config.ts.`
    );
  }
}

export function assertProviderCapability(
  provider: AiProviderId,
  capability: AiModelCapability
): void {
  const supported = PROVIDER_CAPABILITIES[provider] ?? [];
  if (!supported.includes(capability)) {
    throw new AiServiceError(
      422,
      'PROVIDER_CAPABILITY_UNSUPPORTED',
      `Provider "${provider}" does not support "${capability}".`
    );
  }
}
