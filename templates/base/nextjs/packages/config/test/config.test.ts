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

const tempDirs: string[] = [];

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

  it('enforces strong non-placeholder SESSION_SECRET in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET is required/);
    expect(() => loadEnv({ NODE_ENV: 'production', SESSION_SECRET: '   ' })).toThrow(
      /SESSION_SECRET is required/
    );
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        SESSION_SECRET: 'replace-with-at-least-32-char-random-secret',
      })
    ).toThrow(/placeholder/);
    expect(() =>
      loadEnv({ NODE_ENV: 'production', SESSION_SECRET: DEV_DEFAULT_SESSION_SECRET })
    ).toThrow(/placeholder|default/);

    let shortErr = '';
    try {
      loadEnv({ NODE_ENV: 'production', SESSION_SECRET: 'short-secret' });
    } catch (err) {
      shortErr = err instanceof Error ? err.message : String(err);
    }
    expect(shortErr).toContain('at least 16 characters');
    expect(shortErr).not.toContain('short-secret');

    const validProd = loadEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod-strong-random-session-secret-0123456789',
    });
    expect(validProd.NODE_ENV).toBe('production');

    const devEnv = loadEnv({ NODE_ENV: 'development' });
    expect(devEnv.SESSION_SECRET).toBe(DEV_DEFAULT_SESSION_SECRET);

    const testEnv = loadEnv({ NODE_ENV: 'test' });
    expect(testEnv.SESSION_SECRET).toBe(DEV_DEFAULT_SESSION_SECRET);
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
