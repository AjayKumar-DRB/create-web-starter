import { describe, expect, it } from 'vitest';
import { getTrustedOrigins, loadEnv } from './index.js';

describe('config package', () => {
  it('parses defaults and extracts unique trusted origins', () => {
    const env = loadEnv({
      APP_ORIGIN: 'http://localhost:3000',
      CORS_ORIGIN: 'http://localhost:3000,https://app.example.com',
    });
    expect(env.API_PORT).toBe(4000);
    expect(getTrustedOrigins(env)).toEqual(['http://localhost:3000', 'https://app.example.com']);
  });
});
