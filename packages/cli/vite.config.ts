import fs from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
  pack: {
    entry: ['src/index.ts'],
    format: ['esm'],
    dts: false,
    clean: true,
    fixedExtension: false,
    banner: {
      js: '#!/usr/bin/env node',
    },
    // Bundle internal workspace packages so published npm CLI is self-contained
    deps: {
      alwaysBundle: ['@web-starter/generator-core', '@web-starter/schemas'],
    },
    onSuccess: async () => {
      const repoTemplates = path.resolve(import.meta.dirname, '../../templates');
      const pkgTemplates = path.resolve(import.meta.dirname, 'templates');
      await fs.rm(pkgTemplates, { recursive: true, force: true });
      await fs.cp(repoTemplates, pkgTemplates, {
        recursive: true,
        filter: (src) => {
          const rel = path.relative(repoTemplates, src);
          if (!rel) return true;
          const segments = rel.split(path.sep);
          return (
            !segments.includes('node_modules') &&
            !segments.includes('.next') &&
            !segments.includes('dist') &&
            !segments.includes('.tmp-matrix') &&
            !segments.some((s) => s === '.env' || (s.startsWith('.env.') && s !== '.env.example'))
          );
        },
      });
    },
  },
});
