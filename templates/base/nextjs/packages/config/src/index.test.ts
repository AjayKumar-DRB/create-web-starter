import { describe, expect, it } from 'vitest';
import { getTrustedOrigins, loadEnv } from './index.js';

describe('config package', () => {
  it('parses defaults and extracts unique trusted origins', () => {
    const env = loadEnv({
      APP_ORIGIN: 'http://localhost:3000',
      CORS_ORIGIN: 'http://localhost:3000,http://127.0.0.1:3000',{{#if HAS_OAUTH}}
      OAUTH_STATE_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',{{/if}}{{#if HAS_GOOGLE_OAUTH}}
      GOOGLE_CLIENT_ID: 'google-client-id-test',
      GOOGLE_CLIENT_SECRET: 'google-client-secret-test',{{/if}}{{#if HAS_GITHUB_OAUTH}}
      GITHUB_CLIENT_ID: 'github-client-id-test',
      GITHUB_CLIENT_SECRET: 'github-client-secret-test',{{/if}}
    });
    expect(env.API_PORT).toBe(4000);
    expect(getTrustedOrigins(env)).toEqual(['http://localhost:3000', 'http://127.0.0.1:3000']);
  });
});
