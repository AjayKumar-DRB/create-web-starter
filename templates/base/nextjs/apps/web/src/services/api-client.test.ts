import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiRequest, fetchHealthStatus } from './api-client';

describe('apiRequest gateway error handling', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('converts non-JSON 502 gateway HTML responses into ApiClientError cleanly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          statusText: 'Bad Gateway',
          headers: { 'content-type': 'text/html' },
        })
      )
    );

    await expect(apiRequest('/auth/me')).rejects.toMatchObject({
      name: 'Error',
      status: 502,
      code: 'HTTP_502',
    } satisfies Partial<ApiClientError>);
  });

  it('returns null instead of throwing in fetchHealthStatus on non-JSON outage pages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Upstream Error', { status: 504 }))
    );

    await expect(fetchHealthStatus()).resolves.toBeNull();
  });
});
