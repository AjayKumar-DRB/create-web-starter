import { describe, expect, it } from 'vitest';
import { getApiInternalUrl, loadEnv, parseTrustProxy } from '../src/index.js';

describe('config environment parsing', () => {
  it('defaults TRUST_PROXY to false and never coerces "false" to true', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('FALSE')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy(false)).toBe(false);

    const env = loadEnv({ TRUST_PROXY: 'false' });
    expect(env.TRUST_PROXY).toBe(false);
  });

  it('accepts positive integer hop counts and explicit true for TRUST_PROXY', () => {
    expect(loadEnv({ TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadEnv({ TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(loadEnv({ TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
  });

  it('rejects invalid TRUST_PROXY values', () => {
    expect(() => loadEnv({ TRUST_PROXY: '-1' })).toThrow();
    expect(() => loadEnv({ TRUST_PROXY: '1.5' })).toThrow();
    expect(() => loadEnv({ TRUST_PROXY: 'invalid' })).toThrow();
  });

  it('resolves API_INTERNAL_URL cleanly with localhost port fallback', () => {
    expect(getApiInternalUrl({ API_PORT: '4100' })).toBe('http://127.0.0.1:4100');
    expect(getApiInternalUrl({ API_INTERNAL_URL: 'http://api:4000/' })).toBe('http://api:4000');
  });
});
