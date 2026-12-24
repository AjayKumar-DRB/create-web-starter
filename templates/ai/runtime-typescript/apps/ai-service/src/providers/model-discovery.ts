import type { AiModelCapability, AiProviderId } from '{{PROJECT_SCOPE}}/ai-contracts';
import { AiServiceError } from '../security/errors.js';

export interface NormalizedModelInfo {
  provider: AiProviderId;
  id: string;
  displayName: string;
  capabilities: AiModelCapability[];
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  createdAt?: string;
}

export interface RedisCacheLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
}

export interface DiscoverModelsParams {
  workspaceId: string;
  provider: AiProviderId;
  apiKey: string;
  credentialSource: 'byok' | 'app';
  credentialVersion: number | null;
  capability?: AiModelCapability;
  refresh?: boolean;
  cache?: RedisCacheLike;
  cacheTtlSeconds?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function buildModelCacheKey(
  workspaceId: string,
  provider: AiProviderId,
  source: 'byok' | 'app',
  credentialVersion: number | null
): string {
  const versionPart = source === 'byok' ? `v${credentialVersion ?? 0}` : 'app';
  return `ai:models:${workspaceId}:${provider}:${source}:${versionPart}`;
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new AiServiceError(422, 'BYOK_INVALID_KEY', 'Provider rejected credentials.');
      }
      if (res.status === 429) {
        throw new AiServiceError(429, 'RATE_LIMITED', 'Provider rate limit exceeded.', true);
      }
      throw new AiServiceError(
        503,
        'SERVICE_UNAVAILABLE',
        `Provider model discovery failed with HTTP ${res.status}.`,
        true
      );
    }
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    if (err instanceof AiServiceError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AiServiceError(
        504,
        'UPSTREAM_TIMEOUT',
        'Provider model discovery timed out.',
        true
      );
    }
    throw new AiServiceError(503, 'SERVICE_UNAVAILABLE', 'Provider request failed.', true, {
      cause: err,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverProviderModels(
  params: DiscoverModelsParams
): Promise<NormalizedModelInfo[]> {
  const cacheKey = buildModelCacheKey(
    params.workspaceId,
    params.provider,
    params.credentialSource,
    params.credentialVersion
  );

  if (!params.refresh && params.cache) {
    try {
      const cached = await params.cache.get(cacheKey);
      if (cached) {
        const list = JSON.parse(cached) as NormalizedModelInfo[];
        return params.capability
          ? list.filter((m) => m.capabilities.includes(params.capability!))
          : list;
      }
    } catch {
      // Cache read failure degrades gracefully to direct discovery.
    }
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? 10_000;
  let normalized: NormalizedModelInfo[];

  if (params.provider === 'openai') {
    const body = await fetchJsonWithTimeout(
      'https://api.openai.com/v1/models',
      { headers: { Authorization: `Bearer ${params.apiKey}` } },
      timeoutMs,
      fetchImpl
    );
    const data = Array.isArray(body.data) ? body.data : [];
    normalized = data.map((raw) => {
      const item = raw as { id?: string; created?: number };
      const id = String(item.id ?? '');
      const isEmbed = /embedding/i.test(id);
      return {
        provider: 'openai',
        id,
        displayName: id,
        capabilities: isEmbed ? ['embeddings'] : ['chat', 'streaming', 'tool_use'],
        createdAt:
          typeof item.created === 'number'
            ? new Date(item.created * 1000).toISOString()
            : undefined,
      };
    });
  } else if (params.provider === 'anthropic') {
    normalized = [];
    let afterId: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const url = afterId
        ? `https://api.anthropic.com/v1/models?after_id=${encodeURIComponent(afterId)}`
        : 'https://api.anthropic.com/v1/models';
      const body = await fetchJsonWithTimeout(
        url,
        { headers: { 'x-api-key': params.apiKey, 'anthropic-version': '2023-06-01' } },
        timeoutMs,
        fetchImpl
      );
      const data = Array.isArray(body.data) ? body.data : [];
      for (const raw of data) {
        const item = raw as { id?: string; display_name?: string; created_at?: string };
        normalized.push({
          provider: 'anthropic',
          id: String(item.id ?? ''),
          displayName: String(item.display_name ?? item.id ?? ''),
          capabilities: ['chat', 'streaming', 'vision', 'tool_use'],
          createdAt: typeof item.created_at === 'string' ? item.created_at : undefined,
        });
      }
      if (!body.has_more || typeof body.last_id !== 'string') break;
      afterId = body.last_id;
    }
  } else {
    const body = await fetchJsonWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(params.apiKey)}`,
      {},
      timeoutMs,
      fetchImpl
    );
    const models = Array.isArray(body.models) ? body.models : [];
    normalized = models.map((raw) => {
      const item = raw as {
        name?: string;
        baseModelId?: string;
        displayName?: string;
        inputTokenLimit?: number;
        outputTokenLimit?: number;
        supportedGenerationMethods?: string[];
      };
      const methods = item.supportedGenerationMethods ?? [];
      const caps: AiModelCapability[] = [];
      if (methods.includes('generateContent')) caps.push('chat');
      if (methods.includes('streamGenerateContent')) caps.push('streaming');
      if (methods.includes('embedContent')) caps.push('embeddings');
      const id = String(item.baseModelId ?? item.name?.replace(/^models\//, '') ?? '');
      return {
        provider: 'google-gemini',
        id,
        displayName: String(item.displayName ?? id),
        capabilities: caps,
        inputTokenLimit: item.inputTokenLimit,
        outputTokenLimit: item.outputTokenLimit,
      };
    });
  }

  if (params.cache) {
    try {
      await params.cache.set(
        cacheKey,
        JSON.stringify(normalized),
        'EX',
        params.cacheTtlSeconds ?? 900
      );
    } catch {
      // Cache write failure degrades gracefully.
    }
  }

  return params.capability
    ? normalized.filter((m) => m.capabilities.includes(params.capability!))
    : normalized;
}
