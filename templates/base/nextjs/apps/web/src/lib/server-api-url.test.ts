import { describe, expect, it } from 'vitest';
import {
  ProxyPathError,
  TRUSTED_PROXY_SECRET_HEADER,
  buildForwardProxyHeaders,
  buildSafeProxyTargetUrl,
} from './server-api-url';

describe('Next.js proxy path safety and trusted header sanitization', () => {
  it('constructs safe /api/v1/* target URLs and preserves query strings', () => {
    const url = buildSafeProxyTargetUrl('http://127.0.0.1:4000/', ['auth', 'me'], '?tab=profile');
    expect(url.toString()).toBe('http://127.0.0.1:4000/api/v1/auth/me?tab=profile');
  });

  it('rejects dot-segment traversal, encoded slashes/backslashes, and empty paths', () => {
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', [])).toThrow(ProxyPathError);
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', ['..', '..', 'secret'])).toThrow(
      ProxyPathError
    );
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', ['auth', '.', 'me'])).toThrow(
      ProxyPathError
    );
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', ['%2e%2e', 'internal'])).toThrow(
      ProxyPathError
    );
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', ['auth%2f..%2fadmin'])).toThrow(
      ProxyPathError
    );
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', ['auth\\login'])).toThrow(
      ProxyPathError
    );
    expect(() => buildSafeProxyTargetUrl('http://127.0.0.1:4000', ['auth%5c..'])).toThrow(
      ProxyPathError
    );
  });

  it('strips spoofable forwarded client IP headers by default and forwards them only when edge trust is enabled', () => {
    const incoming = new Headers({
      'x-forwarded-for': '203.0.113.99',
      'x-real-ip': '203.0.113.99',
      forwarded: 'for=203.0.113.99',
      'x-trusted-proxy-secret': 'forged-client-secret',
      'content-type': 'application/json',
    });

    const sanitized = buildForwardProxyHeaders(incoming, {});
    expect(sanitized.get('x-forwarded-for')).toBeNull();
    expect(sanitized.get('x-real-ip')).toBeNull();
    expect(sanitized.get('forwarded')).toBeNull();
    expect(sanitized.get(TRUSTED_PROXY_SECRET_HEADER)).toBeNull();
    expect(sanitized.get('content-type')).toBe('application/json');

    const trusted = buildForwardProxyHeaders(incoming, {
      TRUST_PROXY_EDGE_HEADERS: 'true',
      TRUSTED_PROXY_SECRET: '0123456789abcdef0123456789abcdef',
    });
    expect(trusted.get('x-forwarded-for')).toBe('203.0.113.99');
    expect(trusted.get('x-real-ip')).toBe('203.0.113.99');
    expect(trusted.get(TRUSTED_PROXY_SECRET_HEADER)).toBe('0123456789abcdef0123456789abcdef');
  });
});
