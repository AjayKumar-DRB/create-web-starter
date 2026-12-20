export type OAuthProviderErrorCode =
  | 'provider_unavailable'
  | 'invalid_grant'
  | 'invalid_token'
  | 'unverified_email';

export class OAuthProviderError extends Error {
  constructor(
    public readonly code: OAuthProviderErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'OAuthProviderError';
  }
}

export interface OAuthHttpRequestInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface OAuthHttpResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export interface OAuthHttpClient {
  request(url: string, init?: OAuthHttpRequestInit): Promise<OAuthHttpResponse>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function assertAllowedOutboundUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new OAuthProviderError('provider_unavailable', 'Invalid OAuth provider endpoint URL');
  }
  const allowHttp = process.env.NODE_ENV === 'test';
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new OAuthProviderError('provider_unavailable', 'OAuth provider endpoint must use HTTPS');
  }
  return parsed;
}

export function createFetchOAuthHttpClient(
  fetchImpl: typeof fetch = globalThis.fetch
): OAuthHttpClient {
  return {
    async request(rawUrl: string, init: OAuthHttpRequestInit = {}): Promise<OAuthHttpResponse> {
      const target = assertAllowedOutboundUrl(rawUrl);
      const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        // Hardened: never follow outbound redirects during OAuth token/profile/JWKS requests.
        const response = await fetchImpl(target.toString(), {
          method: init.method ?? 'GET',
          headers: init.headers,
          body: init.body,
          redirect: 'error',
          signal: controller.signal,
        });
        return {
          status: response.status,
          ok: response.ok,
          headers: response.headers,
          text: () => response.text(),
          json: () => response.json(),
        };
      } catch {
        // Do not propagate raw fetch error details, URLs, query parameters, or response bodies.
        throw new OAuthProviderError(
          'provider_unavailable',
          'Unable to reach OAuth provider safely'
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Wraps `OAuthHttpClient` as a `jose` custom fetch function so remote JWKS refreshes
 * enforce HTTPS (outside tests), `redirect: 'error'`, and request timeouts.
 */
export function createSafeJwksFetcher(client: OAuthHttpClient) {
  return async (url: string, options?: RequestInit): Promise<Response> => {
    const res = await client.request(url, {
      method: 'GET',
      headers: options?.headers
        ? Object.fromEntries(new Headers(options.headers).entries())
        : undefined,
    });
    const bodyText = await res.text();
    const responseHeaders = new Headers();
    const contentType = res.headers.get('content-type');
    if (contentType) {
      responseHeaders.set('content-type', contentType);
    }
    const cacheControl = res.headers.get('cache-control');
    if (cacheControl) {
      responseHeaders.set('cache-control', cacheControl);
    }
    return new Response(bodyText, {
      status: res.status,
      headers: responseHeaders,
    });
  };
}
