import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readString(rec: Record<string, unknown>, key: string): string {
  const value = rec[key];
  if (typeof value !== 'string') {
    throw new Error(`Expected string field "${key}" in s2s-vectors.json`);
  }
  return value;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isValidationResult(val: unknown): val is { valid: boolean; reason?: string } {
  return (
    isRecord(val) &&
    typeof val.valid === 'boolean' &&
    (val.reason === undefined || typeof val.reason === 'string')
  );
}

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

  it('replaces duplicate docker services only when override is true', () => {
    const overridden = buildDockerCompose([
      {
        serviceName: 'postgres',
        yaml: '  postgres:\n    image: postgres:17-alpine',
        volumeName: 'postgres_data',
      },
      {
        serviceName: 'postgres',
        yaml: '  postgres:\n    image: pgvector/pgvector:0.8.7-pg17',
        volumeName: 'postgres_data',
        override: true,
      },
    ]);
    expect(overridden).toContain('image: pgvector/pgvector:0.8.7-pg17');
    expect(overridden).not.toContain('image: postgres:17-alpine');
    expect(overridden.match(/^\s+postgres:/gm)).toHaveLength(1);

    expect(() =>
      buildDockerCompose([
        { serviceName: 'postgres', yaml: '  postgres:\n    image: postgres:17-alpine' },
        { serviceName: 'postgres', yaml: '  postgres:\n    image: pgvector/pgvector:0.8.7-pg17' },
      ])
    ).toThrow(/without override: true/);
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
  }, 30_000);

  it('keeps zero OAuth footprint when disabled and isolates provider secrets when enabled', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-oauth-gen-'));
    tempDirs.push(tmp);
    const templatesRoot = path.resolve(import.meta.dirname, '../../../templates');

    const disabledDir = path.join(tmp, 'no-oauth');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'no-oauth',
        structure: 'monorepo',
        backend: 'express',
        database: 'postgres',
      }),
      templatesRoot,
      targetDir: disabledDir,
    });
    const disabledEnv = await fs.readFile(path.join(disabledDir, '.env.example'), 'utf8');
    const disabledCorePkg = await fs.readFile(
      path.join(disabledDir, 'packages/core/package.json'),
      'utf8'
    );
    const disabledConfigPkg = await fs.readFile(
      path.join(disabledDir, 'packages/config/package.json'),
      'utf8'
    );
    expect(disabledEnv).not.toContain('OAUTH_STATE_SECRET');
    expect(disabledEnv).not.toContain('GOOGLE_CLIENT_ID');
    expect(disabledEnv).not.toContain('GITHUB_CLIENT_ID');
    expect(disabledCorePkg).not.toContain('jose');
    expect(disabledConfigPkg).not.toContain('tldts');
    await expect(
      fs.stat(path.join(disabledDir, 'apps/web/src/components/auth/oauth-buttons.tsx'))
    ).rejects.toThrow();

    const googleOnlyDir = path.join(tmp, 'google-only-sep');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'google-only-sep',
        structure: 'separate',
        backend: 'nestjs',
        database: 'mongodb',
        oauth: ['google'],
      }),
      templatesRoot,
      targetDir: googleOnlyDir,
    });
    const feEnv = await fs.readFile(path.join(googleOnlyDir, 'frontend/.env.example'), 'utf8');
    const beEnv = await fs.readFile(path.join(googleOnlyDir, 'backend/.env.example'), 'utf8');
    const bePkg = await fs.readFile(path.join(googleOnlyDir, 'backend/package.json'), 'utf8');
    expect(feEnv).toContain('APP_ORIGIN=');
    expect(feEnv).not.toContain('OAUTH_STATE_SECRET');
    expect(feEnv).not.toContain('GOOGLE_CLIENT_SECRET');
    expect(feEnv).not.toContain('GOOGLE_CLIENT_ID');
    expect(beEnv).toContain('OAUTH_STATE_SECRET=');
    expect(beEnv).toContain('GOOGLE_CLIENT_ID=');
    expect(beEnv).toContain('GOOGLE_CLIENT_SECRET=');
    expect(beEnv).not.toContain('GITHUB_CLIENT_ID');
    expect(bePkg).toContain('"jose"');
    expect(bePkg).toContain('"tldts"');
    await expect(
      fs.stat(path.join(googleOnlyDir, 'backend/src/shared/core/providers/google.ts'))
    ).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(googleOnlyDir, 'backend/src/shared/core/providers/github.ts'))
    ).rejects.toThrow();
  }, 30_000);

  it('emits ai-contracts cleanly for monorepo and separate modes and omits it when AI is disabled', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-ai-contracts-'));
    tempDirs.push(tmp);
    const templatesRoot = path.resolve(import.meta.dirname, '../../../templates');

    const noAiDir = path.join(tmp, 'no-ai');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'no-ai',
        structure: 'monorepo',
        backend: 'express',
        database: 'postgres',
      }),
      templatesRoot,
      targetDir: noAiDir,
    });
    await expect(fs.stat(path.join(noAiDir, 'packages/ai-contracts'))).rejects.toThrow();

    const monoAiDir = path.join(tmp, 'mono-ai');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'mono-ai',
        structure: 'monorepo',
        backend: 'express',
        database: 'both',
        primaryDatabase: 'postgres',
        ai: true,
        aiRuntime: 'typescript',
        aiProviders: ['openai', 'anthropic'],
        aiVectorDatabase: 'mongodb',
      }),
      templatesRoot,
      targetDir: monoAiDir,
    });
    const monoContractsPkg = await fs.readFile(
      path.join(monoAiDir, 'packages/ai-contracts/package.json'),
      'utf8'
    );
    expect(monoContractsPkg).toContain('"@mono-ai/ai-contracts"');
    const openapi = await fs.readFile(
      path.join(monoAiDir, 'packages/ai-contracts/openapi.yaml'),
      'utf8'
    );
    expect(openapi).toContain('openapi: 3.1.0');
    expect(openapi).toContain('x-cws-backend-auth: session + owner + ai.credentials.manage');
    expect(openapi).toContain('x-cws-internal-auth: cws-s2s-v1 + ai.credentials.manage');
    expect(openapi).toContain('x-cws-internal-auth: cws-s2s-v1 + ai.data.delete');

    const sepAiDir = path.join(tmp, 'sep-ai');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'sep-ai',
        structure: 'separate',
        backend: 'nestjs',
        database: 'postgres',
        ai: true,
        aiRuntime: 'python',
      }),
      templatesRoot,
      targetDir: sepAiDir,
    });
    const sepContractsPkg = await fs.readFile(
      path.join(sepAiDir, 'contracts/package.json'),
      'utf8'
    );
    expect(sepContractsPkg).toContain('"sep-ai-ai-contracts"');
    expect(sepContractsPkg).not.toContain('workspace:');
    expect(sepContractsPkg).not.toContain('catalog:');
    await expect(fs.stat(path.join(sepAiDir, 'contracts/s2s-vectors.json'))).resolves.toBeDefined();
  }, 30_000);

  it('verifies cws-s2s-v1 golden vectors and exact ASCII raw request-target validation', async () => {
    const contractsDir = path.resolve(
      import.meta.dirname,
      '../../../templates/integrations/ai-contracts/packages/ai-contracts'
    );
    const modUnknown: unknown = await import(
      pathToFileURL(path.join(contractsDir, 'src/index.ts')).href
    );
    if (!isRecord(modUnknown)) {
      throw new Error('Unexpected module export from ai-contracts/src/index.ts');
    }
    const buildFn = modUnknown.buildS2sCanonicalBytes;
    const validateFn = modUnknown.validateRawRequestTarget;
    if (typeof buildFn !== 'function' || typeof validateFn !== 'function') {
      throw new Error('Unexpected exports from ai-contracts/src/index.ts');
    }

    const callBuildS2sCanonicalBytes = (input: Record<string, unknown>): Uint8Array => {
      const out: unknown = Reflect.apply(buildFn, undefined, [input]);
      if (!(out instanceof Uint8Array)) {
        throw new Error('buildS2sCanonicalBytes did not return a Uint8Array');
      }
      return out;
    };
    const callValidateRawRequestTarget = (target: string): { valid: boolean; reason?: string } => {
      const out: unknown = Reflect.apply(validateFn, undefined, [target]);
      if (!isValidationResult(out)) {
        throw new Error('validateRawRequestTarget returned an unexpected shape');
      }
      return out;
    };

    const vectorsRaw = await fs.readFile(path.join(contractsDir, 's2s-vectors.json'), 'utf8');
    const vectorsUnknown: unknown = JSON.parse(vectorsRaw);
    if (!isRecord(vectorsUnknown)) {
      throw new Error('Invalid s2s-vectors.json root object');
    }
    const testSecretBase64 = readString(vectorsUnknown, 'testSecretBase64');
    const validVectors = vectorsUnknown.validVectors;
    const rejectedRequestTargets = vectorsUnknown.rejectedRequestTargets;
    if (!Array.isArray(validVectors) || !Array.isArray(rejectedRequestTargets)) {
      throw new Error('Invalid s2s-vectors.json array fields');
    }
    const secret = Buffer.from(testSecretBase64, 'base64');

    for (const vecUnknown of validVectors) {
      if (!isRecord(vecUnknown)) {
        throw new Error('Invalid validVector entry in s2s-vectors.json');
      }
      const vecId = readString(vecUnknown, 'id');
      const inputRec = vecUnknown.input;
      const expectedRec = vecUnknown.expected;
      if (!isRecord(inputRec) || !isRecord(expectedRec)) {
        throw new Error(`Invalid input/expected object in vector "${vecId}"`);
      }
      const rawBody = readString(inputRec, 'rawBody');
      const bodyHash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
      expect(bodyHash, `${vecId} bodySha256Hex`).toBe(readString(expectedRec, 'bodySha256Hex'));
      const canonical = callBuildS2sCanonicalBytes(inputRec);
      expect(Buffer.from(canonical).toString('hex'), `${vecId} canonicalHex`).toBe(
        readString(expectedRec, 'canonicalHex')
      );
      const sig = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
      expect(sig, `${vecId} signatureHex`).toBe(readString(expectedRec, 'signatureHex'));
    }

    for (const badUnknown of rejectedRequestTargets) {
      if (!isRecord(badUnknown)) {
        throw new Error('Invalid rejectedRequestTargets entry in s2s-vectors.json');
      }
      const target = readString(badUnknown, 'target');
      const reason = readString(badUnknown, 'reason');
      expect(callValidateRawRequestTarget(target).valid, reason).toBe(false);
    }
    expect(callValidateRawRequestTarget('/v1/documents/file%2ejson').valid).toBe(true);
  });

  it('generates monorepo and separate AI layouts with env isolation, engines scoping, and dedicated ai-redis', async () => {
    const templatesRoot = path.resolve(import.meta.dirname, '../../../templates');

    const cases = [
      {
        label: 'mono-express-ts-pg',
        structure: 'monorepo' as const,
        backend: 'express' as const,
        database: 'postgres' as const,
        redis: false,
        aiRuntime: 'typescript' as const,
        aiProviders: ['openai', 'anthropic'] as ('openai' | 'anthropic' | 'google-gemini')[],
      },
      {
        label: 'mono-nestjs-py-both',
        structure: 'monorepo' as const,
        backend: 'nestjs' as const,
        database: 'both' as const,
        primaryDatabase: 'postgres' as const,
        aiVectorDatabase: 'mongodb' as const,
        redis: true,
        aiRuntime: 'python' as const,
        aiProviders: ['google-gemini'] as ('openai' | 'anthropic' | 'google-gemini')[],
      },
      {
        label: 'sep-express-ts-pg',
        structure: 'separate' as const,
        backend: 'express' as const,
        database: 'postgres' as const,
        redis: false,
        aiRuntime: 'typescript' as const,
        aiProviders: ['openai'] as ('openai' | 'anthropic' | 'google-gemini')[],
      },
      {
        label: 'sep-nestjs-py-mongo',
        structure: 'separate' as const,
        backend: 'nestjs' as const,
        database: 'mongodb' as const,
        redis: true,
        aiRuntime: 'python' as const,
        aiProviders: ['anthropic', 'google-gemini'] as ('openai' | 'anthropic' | 'google-gemini')[],
      },
    ];

    for (const c of cases) {
      const targetDir = await fs.mkdtemp(path.join(os.tmpdir(), `cws-ai-${c.label}-`));
      tempDirs.push(targetDir);
      const config = resolveGeneratorConfig({
        projectName: `ai-${c.label}`,
        structure: c.structure,
        frontend: 'nextjs',
        backend: c.backend,
        database: c.database,
        primaryDatabase: c.primaryDatabase,
        redis: c.redis,
        ai: true,
        aiRuntime: c.aiRuntime,
        aiProviders: c.aiProviders,
        aiDefaultProvider: c.aiProviders[0],
        aiVectorDatabase: c.aiVectorDatabase,
        install: false,
        overwrite: true,
        dryRun: false,
      });

      const result = await generateProject({ config, templatesRoot, targetDir });
      expect(result.filesWritten.length).toBeGreaterThan(20);

      // Dedicated ai-redis is ALWAYS present; optional app redis stays independent
      const compose = await fs.readFile(
        path.join(targetDir, 'infrastructure/docker-compose.yml'),
        'utf8'
      );
      expect(compose).toContain('ai-redis:');
      expect(compose).toContain('ai-service:');
      expect(compose).toContain('ai-worker:');
      expect(compose).toContain('ai-migrate:');
      if (c.redis) {
        expect(compose).toMatch(/^\s+redis:/m);
      } else {
        expect(compose).not.toMatch(/^\s+redis:/m);
      }

      if (c.structure === 'monorepo') {
        expect(await exists(path.join(targetDir, 'packages/ai-contracts/package.json'))).toBe(true);
        expect(await exists(path.join(targetDir, 'apps/ai-service'))).toBe(true);
        const rootPkgRaw = await fs.readFile(path.join(targetDir, 'package.json'), 'utf8');
        const rootPkg: unknown = JSON.parse(rootPkgRaw);
        const rootEngines = isRecord(rootPkg) && isRecord(rootPkg.engines) ? rootPkg.engines : {};
        const wsYaml = await fs.readFile(path.join(targetDir, 'pnpm-workspace.yaml'), 'utf8');
        if (c.aiRuntime === 'typescript') {
          expect(rootEngines.node).toBe('^24.15.0 || ^26.8.1');
          expect(wsYaml).toContain('esbuild: true');
          expect(wsYaml).toContain('msgpackr-extract: false');
          expect(wsYaml).toContain('protobufjs: false');
          expect(compose).toContain('context: ..');
          expect(compose).toContain('dockerfile: apps/ai-service/Dockerfile');
          const dockerfile = await fs.readFile(
            path.join(targetDir, 'apps/ai-service/Dockerfile'),
            'utf8'
          );
          expect(dockerfile).toContain('packages/ai-contracts');
          expect(dockerfile).toContain('COPY --from=build /workspace/packages/ai-contracts/dist');
        } else {
          expect(rootEngines.node).toBe('^22.21.0 || ^24.10.0 || ^26.0.0');
          expect(wsYaml).not.toContain('msgpackr-extract');
          const viteCfg = await fs.readFile(path.join(targetDir, 'vite.config.ts'), 'utf8');
          expect(viteCfg).toContain('apps/ai-service/**');
        }
        const appFile = await fs.readFile(
          path.join(
            targetDir,
            c.backend === 'express' ? 'apps/api/src/app.ts' : 'apps/api/src/app.module.ts'
          ),
          'utf8'
        );
        expect(appFile).toContain(
          c.backend === 'express' ? 'createAiBridgeRouter' : 'AiBridgeController'
        );
      } else {
        // Separate invariants
        expect(await exists(path.join(targetDir, 'pnpm-workspace.yaml'))).toBe(false);
        expect(await exists(path.join(targetDir, 'ai-service'))).toBe(true);
        expect(await exists(path.join(targetDir, 'backend/src/shared/ai-contracts/index.ts'))).toBe(
          true
        );
        expect(compose).toContain('context: ../ai-service');
        expect(compose).not.toContain('context: ../apps/ai-service');

        const composeScript = await fs.readFile(
          path.join(targetDir, 'infrastructure/compose.mjs'),
          'utf8'
        );
        expect(composeScript).toContain('ai-service');

        // Env isolation
        const feEnv = await fs.readFile(path.join(targetDir, 'frontend/.env.example'), 'utf8');
        const beEnv = await fs.readFile(path.join(targetDir, 'backend/.env.example'), 'utf8');
        const aiEnv = await fs.readFile(path.join(targetDir, 'ai-service/.env.example'), 'utf8');
        const aiMigEnv = await fs.readFile(
          path.join(targetDir, 'ai-service/.env.migrate.example'),
          'utf8'
        );
        expect(feEnv).not.toContain('AI_S2S_KEYS_JSON');
        expect(feEnv).not.toContain('OPENAI_API_KEY');
        expect(beEnv).not.toContain('OPENAI_API_KEY');
        expect(beEnv).not.toContain('ANTHROPIC_API_KEY');
        expect(beEnv).not.toContain('GEMINI_API_KEY');
        expect(beEnv).not.toContain('AI_MIGRATE_');
        expect(aiEnv).toContain('AI_S2S_KEYS_JSON');
        expect(aiMigEnv).not.toContain('AI_S2S_KEYS_JSON');
        expect(aiMigEnv).not.toContain('AI_S2S_KEYS_FILE');

        const bePkgRaw = await fs.readFile(path.join(targetDir, 'backend/package.json'), 'utf8');
        const bePkg: unknown = JSON.parse(bePkgRaw);
        const beEngines = isRecord(bePkg) && isRecord(bePkg.engines) ? bePkg.engines : {};
        expect(beEngines.node).toBe('^22.21.0 || ^24.10.0 || ^26.0.0');

        if (c.aiRuntime === 'typescript') {
          const aiPkgText = await fs.readFile(
            path.join(targetDir, 'ai-service/package.json'),
            'utf8'
          );
          const aiPkg: unknown = JSON.parse(aiPkgText);
          const aiEngines = isRecord(aiPkg) && isRecord(aiPkg.engines) ? aiPkg.engines : {};
          expect(aiEngines.node).toBe('^24.15.0 || ^26.8.1');
          expect(aiPkgText).toContain('link:./contracts');
          expect(aiPkgText).not.toContain('workspace:');
          expect(await exists(path.join(targetDir, 'ai-service/contracts/package.json'))).toBe(
            true
          );
          const aiWsYaml = await fs.readFile(
            path.join(targetDir, 'ai-service/pnpm-workspace.yaml'),
            'utf8'
          );
          expect(aiWsYaml).not.toContain('packages:');
          expect(aiWsYaml).toContain('esbuild: true');
          expect(aiWsYaml).toContain('msgpackr-extract: false');
          expect(aiWsYaml).toContain('protobufjs: false');
        }
      }
    }
  }, 30_000);
});
