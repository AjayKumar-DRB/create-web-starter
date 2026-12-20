import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEV_DEFAULT_SESSION_SECRET,
  getApiInternalUrl,
  loadEnv,
  loadWorkspaceEnv,
  parseTrustProxy,
  resetEnvCache,
} from '../src/index.js';

const tempDirs: string[] = [];{{#if HAS_OAUTH}}
const OAUTH_TEST_ENV: Record<string, string> = {
  OAUTH_STATE_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',{{#if HAS_GOOGLE_OAUTH}}
  GOOGLE_CLIENT_ID: 'google-client-id-test',
  GOOGLE_CLIENT_SECRET: 'google-client-secret-test',{{/if}}{{#if HAS_GITHUB_OAUTH}}
  GITHUB_CLIENT_ID: 'github-client-id-test',
  GITHUB_CLIENT_SECRET: 'github-client-secret-test',{{/if}}
};
const loadTestEnv = (overrides: Record<string, string | undefined> = {}) =>
  loadEnv({ ...OAUTH_TEST_ENV, ...overrides });{{else}}
const loadTestEnv = (overrides: Record<string, string | undefined> = {}) => loadEnv(overrides);{{/if}}

afterEach(() => {
  resetEnvCache();
  delete process.env.TEST_WORKSPACE_ENV_KEY;
  delete process.env.TEST_OUTSIDE_ENV_KEY;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('config environment parsing', () => {
  it('defaults TRUST_PROXY to false and never coerces "false" to true', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('FALSE')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy(false)).toBe(false);

    const env = loadTestEnv({ TRUST_PROXY: 'false' });
    expect(env.TRUST_PROXY).toBe(false);
  });

  it('accepts positive integer hop counts and explicit true for TRUST_PROXY', () => {
    expect(loadTestEnv({ TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadTestEnv({ TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(loadTestEnv({ TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
  });

  it('rejects invalid TRUST_PROXY values', () => {
    expect(() => loadTestEnv({ TRUST_PROXY: '-1' })).toThrow();
    expect(() => loadTestEnv({ TRUST_PROXY: '1.5' })).toThrow();
    expect(() => loadTestEnv({ TRUST_PROXY: 'invalid' })).toThrow();
  });

  it('resolves API_INTERNAL_URL cleanly with localhost port fallback', () => {
    expect(getApiInternalUrl({ API_PORT: '4100' })).toBe('http://127.0.0.1:4100');
    expect(getApiInternalUrl({ API_INTERNAL_URL: 'http://api:4000/' })).toBe('http://api:4000');
  });

  it('enforces strong non-placeholder 32+ char SESSION_SECRET in production and HTTPS modes', () => {
    expect(() => loadTestEnv({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET is required/);
    expect(() => loadTestEnv({ NODE_ENV: 'production', SESSION_SECRET: '   ' })).toThrow(
      /SESSION_SECRET is required/
    );
    expect(() =>
      loadTestEnv({
        NODE_ENV: 'production',
        SESSION_SECRET: 'replace-with-at-least-32-char-random-secret',
      })
    ).toThrow(/placeholder/);
    expect(() =>
      loadTestEnv({ NODE_ENV: 'production', SESSION_SECRET: DEV_DEFAULT_SESSION_SECRET })
    ).toThrow(/placeholder|default/);
    expect(() => loadTestEnv({ NODE_ENV: 'production', SESSION_SECRET: 'a'.repeat(32) })).toThrow(
      /placeholder|trivial|repeated/
    );

    // HTTPS origins enforce production secret policy even if NODE_ENV is omitted
    expect(() =>
      loadTestEnv({
        APP_ORIGIN: 'https://saas.example.com',
        CORS_ORIGIN: 'https://saas.example.com',
      })
    ).toThrow(/SESSION_SECRET is required/);
    expect(() =>
      loadTestEnv({
        APP_ORIGIN: 'http://localhost:3000',
        CORS_ORIGIN: 'https://app.example.com',
      })
    ).toThrow(/SESSION_SECRET is required/);

    let shortErr = '';
    try {
      loadTestEnv({ NODE_ENV: 'production', SESSION_SECRET: 'short-24-char-secret-abc' });
    } catch (err) {
      shortErr = err instanceof Error ? err.message : String(err);
    }
    expect(shortErr).toContain('at least 32 characters');
    expect(shortErr).not.toContain('short-24-char-secret-abc');

    const validProd = loadTestEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod-strong-random-session-secret-0123456789',
    });
    expect(validProd.NODE_ENV).toBe('production');
    expect(validProd.HSTS_INCLUDE_SUBDOMAINS).toBe(false);

    const devEnv = loadTestEnv({ NODE_ENV: 'development' });
    expect(devEnv.SESSION_SECRET).toBe(DEV_DEFAULT_SESSION_SECRET);

    const testEnv = loadTestEnv({ NODE_ENV: 'test' });
    expect(testEnv.SESSION_SECRET).toBe(DEV_DEFAULT_SESSION_SECRET);
  });

  it('validates CORS_ORIGIN entries, HSTS opt-in, and optional HMAC/proxy secret lengths', () => {
    expect(() => loadTestEnv({ CORS_ORIGIN: 'localhost:3000' })).toThrow(/http:\/\/ or https/);
    expect(() => loadTestEnv({ CORS_ORIGIN: '*' })).toThrow(/not a valid URL/);
    expect(() => loadTestEnv({ CORS_ORIGIN: 'ftp://files.example.com' })).toThrow(
      /http:\/\/ or https/
    );
    expect(() => loadTestEnv({ CORS_ORIGIN: '   ' })).toThrow(/at least one valid/);

    expect(() => loadTestEnv({ TRUSTED_PROXY_SECRET: 'too-short' })).toThrow(
      /at least 32 characters/
    );
    expect(() => loadTestEnv({ RATE_LIMIT_HMAC_SECRET: 'too-short' })).toThrow(
      /at least 32 characters/
    );
    expect(() => loadTestEnv({ HSTS_INCLUDE_SUBDOMAINS: 'maybe' })).toThrow(
      /HSTS_INCLUDE_SUBDOMAINS must be true or false/
    );

    const parsed = loadTestEnv({
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://app.example.com',
      CORS_ORIGIN: 'https://app.example.com, https://admin.example.com/',
      HSTS_INCLUDE_SUBDOMAINS: 'true',
      TRUSTED_PROXY_SECRET: '0123456789abcdef0123456789abcdef',
      RATE_LIMIT_HMAC_SECRET: 'fedcba9876543210fedcba9876543210',
      SESSION_SECRET: 'prod-strong-random-session-secret-0123456789',
    });
    expect(parsed.HSTS_INCLUDE_SUBDOMAINS).toBe(true);
    expect(parsed.TRUSTED_PROXY_SECRET).toBe('0123456789abcdef0123456789abcdef');
  });

  it('loads workspace root .env from nested directories without escaping or overwriting shell env', () => {
    const outerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-env-boundary-'));
    tempDirs.push(outerDir);

    fs.writeFileSync(path.join(outerDir, '.env'), 'TEST_OUTSIDE_ENV_KEY=outside\n', 'utf8');

    const projectRoot = path.join(outerDir, 'repo');
    const nestedDir = path.join(projectRoot, 'apps', 'api');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(projectRoot, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");

    // Stops at pnpm-workspace.yaml when no .env exists in projectRoot
    expect(loadWorkspaceEnv(nestedDir)).toBeNull();
    expect(process.env.TEST_OUTSIDE_ENV_KEY).toBeUndefined();

    // Loads projectRoot/.env without overwriting pre-existing process.env vars
    fs.writeFileSync(
      path.join(projectRoot, '.env'),
      'TEST_WORKSPACE_ENV_KEY=from-dotenv\nTEST_OUTSIDE_ENV_KEY=inside-dotenv\n',
      'utf8'
    );
    process.env.TEST_WORKSPACE_ENV_KEY = 'from-shell';

    const loadedPath = loadWorkspaceEnv(nestedDir, { force: true });
    expect(loadedPath).toBe(path.join(projectRoot, '.env'));
    expect(process.env.TEST_WORKSPACE_ENV_KEY).toBe('from-shell');
    expect(process.env.TEST_OUTSIDE_ENV_KEY).toBe('inside-dotenv');
  });
});
