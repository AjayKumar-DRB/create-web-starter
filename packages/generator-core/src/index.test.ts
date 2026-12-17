import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGeneratorConfig } from '@web-starter/schemas';
import {
  buildDockerCompose,
  buildEnvExample,
  buildGeneratedReadme,
  buildStandaloneAllowBuildsYaml,
  buildWorkspaceYaml,
  generateProject,
  mergePackageJson,
  normalizeOutputRelPath,
  resolveAllowedBuildPackages,
  resolveCatalogDependencies,
  rewriteModuleSpecifiers,
} from './index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('generator-core utilities', () => {
  it('normalizes _gitignore and .tmpl extensions', () => {
    expect(normalizeOutputRelPath('_gitignore')).toBe('.gitignore');
    expect(normalizeOutputRelPath('apps/web/package.json.tmpl')).toBe('apps/web/package.json');
  });

  it('merges package.json deltas deterministically', () => {
    const merged = mergePackageJson(
      {
        name: 'api',
        scripts: { dev: 'tsx watch src/main.ts' },
        dependencies: { zod: 'catalog:' },
      },
      {
        scripts: { build: 'vp pack' },
        dependencies: { express: 'catalog:', '@node-rs/argon2': 'catalog:' },
      }
    );

    expect(Object.keys(merged.dependencies!)).toEqual(['@node-rs/argon2', 'express', 'zod']);
    expect(merged.scripts).toEqual({
      dev: 'tsx watch src/main.ts',
      build: 'vp pack',
    });
  });

  it('builds .env.example and docker-compose.yml cleanly', () => {
    const env = buildEnvExample([
      { key: 'NODE_ENV', value: 'development' },
      { key: 'API_PORT', value: '4000', comment: 'API HTTP port' },
    ]);
    expect(env).toContain('NODE_ENV=development');
    expect(env).toContain('# API HTTP port\nAPI_PORT=4000');

    const compose = buildDockerCompose([]);
    expect(compose).toContain('services: {}');
  });

  it('supports dry-run mode without writing files to disk', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-test-'));
    tempDirs.push(tmp);

    const templatesRoot = path.join(tmp, 'templates');
    await fs.mkdir(path.join(templatesRoot, 'base/workspace'), { recursive: true });
    await fs.writeFile(path.join(templatesRoot, 'base/workspace/_gitignore'), 'node_modules/\n');
    await fs.writeFile(
      path.join(templatesRoot, 'base/workspace/README.md.tmpl'),
      '# {{PROJECT_NAME}}\n'
    );

    const targetDir = path.join(tmp, 'out-app');
    const config = resolveGeneratorConfig({
      projectName: 'out-app',
      backend: 'express',
      database: 'postgres',
      dryRun: true,
    });

    const result = await generateProject({
      config,
      templatesRoot,
      targetDir,
    });

    expect(result.dryRun).toBe(true);
    expect(result.filesWritten).toContain('.gitignore');
    expect(result.filesWritten).toContain('README.md');
    await expect(fs.stat(targetDir)).rejects.toThrow();
  });

  it('rewrites module specifiers without altering comments or runtime string literals', () => {
    const input = [
      "// import { untouched } from '@app/core';",
      "import { AuthService } from '@app/core';",
      "export type { UserDto } from '@app/validation';",
      "import '@app/config/load-env';",
      'const msg = "Do not touch \'@app/core\' in prose";',
      'const tmpl = `Also keep ${"@app/core"} inside template strings`;',
      "vi.mock('@app/database', () => ({}));",
    ].join('\n');

    const output = rewriteModuleSpecifiers(input, (spec) => {
      if (spec === '@app/core') return './shared/core/index.js';
      if (spec === '@app/validation') return './shared/validation/index.js';
      if (spec === '@app/config/load-env') return './shared/config/load-env.mjs';
      if (spec === '@app/database') return './shared/database/index.js';
      return null;
    });

    expect(output).toContain("// import { untouched } from '@app/core';");
    expect(output).toContain("import { AuthService } from './shared/core/index.js';");
    expect(output).toContain("export type { UserDto } from './shared/validation/index.js';");
    expect(output).toContain("import './shared/config/load-env.mjs';");
    expect(output).toContain('const msg = "Do not touch \'@app/core\' in prose";');
    expect(output).toContain('const tmpl = `Also keep ${"@app/core"} inside template strings`;');
    expect(output).toContain("vi.mock('./shared/database/index.js', () => ({}));");
  });

  it('resolves catalog specs and generates structure-specific README docs', () => {
    const resolved = resolveCatalogDependencies(
      { '@demo/core': 'workspace:*', zod: 'catalog:', picocolors: '^1.1.1' },
      { zod: '^4.6.7' },
      '@demo'
    );
    expect(resolved).toEqual({ picocolors: '^1.1.1', zod: '^4.6.7' });

    const separateCfg = resolveGeneratorConfig({
      projectName: 'sep-app',
      structure: 'separate',
      backend: 'nestjs',
      database: 'postgres',
      postgresPort: 5434,
      redis: true,
      redisPort: 6380,
    });
    const readme = buildGeneratedReadme(separateCfg);
    expect(readme).toContain('Separate standalone projects (`frontend/` + `backend/`)');
    expect(readme).toContain('POSTGRES_PORT=5434');
    expect(readme).toContain('REDIS_PORT=6380');
    expect(readme).toContain('pnpm --dir backend seed:admin');
  });

  it('generates minimal allowBuilds YAML for monorepo and standalone separate workspaces', async () => {
    const pgCfg = resolveGeneratorConfig({
      projectName: 'pg-ws-app',
      structure: 'monorepo',
      backend: 'express',
      database: 'postgres',
    });
    const mongoCfg = resolveGeneratorConfig({
      projectName: 'mongo-ws-app',
      structure: 'monorepo',
      backend: 'express',
      database: 'mongodb',
    });

    const monoPgYaml = buildWorkspaceYaml(
      { zod: '^4.6.7' },
      resolveAllowedBuildPackages(pgCfg, 'monorepo')
    );
    expect(monoPgYaml).toContain("packages:\n  - 'apps/*'\n  - 'packages/*'");
    expect(monoPgYaml).toContain(
      "allowBuilds:\n  '@prisma/engines': true\n  esbuild: true\n  prisma: true\n"
    );

    const monoMongoYaml = buildWorkspaceYaml(
      { zod: '^4.6.7' },
      resolveAllowedBuildPackages(mongoCfg, 'monorepo')
    );
    expect(monoMongoYaml).toContain('allowBuilds:\n  esbuild: true\n');
    expect(monoMongoYaml).not.toContain('prisma');

    const feStandaloneYaml = buildStandaloneAllowBuildsYaml(
      resolveAllowedBuildPackages(pgCfg, 'frontend')
    );
    expect(feStandaloneYaml).toBe('allowBuilds:\n  esbuild: true\n');
    expect(feStandaloneYaml).not.toContain('packages:');

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-allowbuilds-'));
    tempDirs.push(tmp);
    const templatesRoot = path.resolve(import.meta.dirname, '../../../templates');

    const sepPgOut = path.join(tmp, 'sep-pg-out');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'sep-pg-app',
        structure: 'separate',
        backend: 'nestjs',
        database: 'postgres',
      }),
      templatesRoot,
      targetDir: sepPgOut,
    });
    await expect(fs.stat(path.join(sepPgOut, 'pnpm-workspace.yaml'))).rejects.toThrow();

    const sepFeYaml = await fs.readFile(
      path.join(sepPgOut, 'frontend/pnpm-workspace.yaml'),
      'utf8'
    );
    const sepBeYaml = await fs.readFile(path.join(sepPgOut, 'backend/pnpm-workspace.yaml'), 'utf8');
    expect(sepFeYaml).toBe('allowBuilds:\n  esbuild: true\n');
    expect(sepBeYaml).toBe(
      "allowBuilds:\n  '@prisma/engines': true\n  esbuild: true\n  prisma: true\n"
    );
    expect(sepFeYaml).not.toContain('packages:');
    expect(sepBeYaml).not.toContain('packages:');

    const sepMongoOut = path.join(tmp, 'sep-mongo-out');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'sep-mongo-app',
        structure: 'separate',
        backend: 'express',
        database: 'mongodb',
      }),
      templatesRoot,
      targetDir: sepMongoOut,
    });
    await expect(fs.stat(path.join(sepMongoOut, 'pnpm-workspace.yaml'))).rejects.toThrow();
    const sepMongoBeYaml = await fs.readFile(
      path.join(sepMongoOut, 'backend/pnpm-workspace.yaml'),
      'utf8'
    );
    expect(sepMongoBeYaml).toBe('allowBuilds:\n  esbuild: true\n');
  });
});
