import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  retries: 0,
  use: {
    baseURL: process.env.APP_ORIGIN ?? 'http://127.0.0.1:3000',
    trace: 'on-first-retry',
  },
});
