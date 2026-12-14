import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME_CONFIG, RegisterSchema, ThemeConfigSchema } from './index.js';

describe('validation package', () => {
  it('rejects unknown fields such as role on public registration', () => {
    const res = RegisterSchema.safeParse({
      email: 'user@example.com',
      password: 'Password123!',
      name: 'User',
      role: 'ADMIN',
    });
    expect(res.success).toBe(false);
  });

  it('validates Basis v1.0 default theme config', () => {
    expect(ThemeConfigSchema.parse(DEFAULT_THEME_CONFIG).activePreset).toBe('basis');
  });
});
