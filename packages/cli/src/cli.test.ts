import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveGeneratorConfig } from '@web-starter/schemas';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const cliDistEntry = path.resolve(currentDir, '../dist/index.js');
const preparePackPath = path.resolve(currentDir, '../scripts/prepare-pack.mjs');
const tempDirs: string[] = [];

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cliDistEntry, ...args], {
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
  });
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('create-web-starter CLI config and flags', () => {
  it('supports non-interactive flag resolution and normalizes projectScope with periods/underscores', () => {
    const cfg = resolveGeneratorConfig({
      projectName: 'my.app_v1',
      frontend: 'nextjs',
      backend: 'express',
      database: 'postgres',
      redis: false,
      install: false,
      overwrite: false,
      dryRun: true,
    });

    expect(cfg.projectName).toBe('my.app_v1');
    expect(cfg.projectScope).toBe('@my-app-v1');
    expect(cfg.primaryDatabase).toBe('postgres');
  });

  it('rejects unknown flags, extra args, invalid options, and incomplete non-TTY args without Zod traces', () => {
    if (!fs.existsSync(cliDistEntry)) {
      return;
    }

    const help = runCli(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--primary-db');
    expect(help.stdout).toContain('--oauth');

    const badOAuth = runCli(['my-app', '-b', 'express', '-d', 'postgres', '--oauth', 'facebook']);
    expect(badOAuth.status).toBe(1);
    expect(badOAuth.stderr).toContain('Invalid OAuth provider "facebook"');
    expect(badOAuth.stderr).not.toContain('ZodError');

    const dryOAuth = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--oauth',
      'google,github',
      '--dry-run',
    ]);
    expect(dryOAuth.status).toBe(0);

    const version = runCli(['--version']);
    expect(version.status).toBe(0);

    const unknown = runCli(['my-app', '--not-a-real-flag']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('Unknown option');

    const extraPos = runCli(['my-app', 'extra-arg', '-b', 'express', '-d', 'postgres']);
    expect(extraPos.status).toBe(1);
    expect(extraPos.stderr).toContain('Unexpected extra argument');

    const badBackend = runCli(['my-app', '-b', 'rails', '-d', 'postgres']);
    expect(badBackend.status).toBe(1);
    expect(badBackend.stderr).toContain('Invalid value for --backend');
    expect(badBackend.stderr).not.toContain('ZodError');

    const badStructure = runCli([
      'my-app',
      '--structure',
      'poly',
      '-b',
      'express',
      '-d',
      'postgres',
    ]);
    expect(badStructure.status).toBe(1);
    expect(badStructure.stderr).toContain('Invalid value for --structure');

    const badPort = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--postgres-port',
      '70000',
    ]);
    expect(badPort.status).toBe(1);
    expect(badPort.stderr).toContain('Invalid value for --postgres-port');
    expect(badPort.stderr).not.toContain('ZodError');

    const dupPort = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'both',
      '--primary-db',
      'postgres',
      '--postgres-port',
      '5432',
      '--mongodb-port',
      '5432',
    ]);
    expect(dupPort.status).toBe(1);
    expect(dupPort.stderr).toContain('Duplicate host port 5432');

    const missingPrimary = runCli(['my-app', '-b', 'express', '-d', 'both']);
    expect(missingPrimary.status).toBe(1);
    expect(missingPrimary.stderr).toContain('--primary-db');

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cws-cli-test-'));
    tempDirs.push(tmpOut);
    const nonEmpty = path.join(tmpOut, 'existing-app');
    fs.mkdirSync(nonEmpty, { recursive: true });
    fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'hi');

    const conflict = spawnSync(
      process.execPath,
      [cliDistEntry, 'existing-app', '-b', 'express', '-d', 'postgres'],
      { cwd: tmpOut, encoding: 'utf8' }
    );
    expect(conflict.status).toBe(1);
    expect(conflict.stderr).toContain('exists and is not empty');
  }, 20_000);

  it('resolves pnpm catalog dependencies into ordinary semver ranges for npm publishing', () => {
    const cliRoot = path.resolve(currentDir, '..');
    const pkgJsonText = fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8');
    const workspaceYamlText = fs.readFileSync(
      path.resolve(cliRoot, '../../pnpm-workspace.yaml'),
      'utf8'
    );
    const scriptCheck = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { pathToFileURL } from 'node:url';
         const mod = await import(pathToFileURL(${JSON.stringify(preparePackPath)}).href);
         const catalog = mod.parsePnpmCatalog(${JSON.stringify(workspaceYamlText)});
         const rawPkg = JSON.parse(${JSON.stringify(pkgJsonText)});
         const clean = mod.resolvePublishManifest(rawPkg, catalog);
         console.log(JSON.stringify({ catalog, clean }));`,
      ],
      { encoding: 'utf8' }
    );
    expect(scriptCheck.status).toBe(0);
    expect(scriptCheck.stdout).not.toContain('catalog:');
    expect(scriptCheck.stdout).not.toContain('workspace:');
    expect(scriptCheck.stdout).toContain('"citty"');
    expect(scriptCheck.stdout).toContain('"zod"');

    const cleanObj = JSON.parse(scriptCheck.stdout).clean;
    expect(cleanObj.scripts?.prepack).toBeUndefined();
    expect(cleanObj.scripts?.postpack).toBeUndefined();
    expect(cleanObj.scripts?.prepublishOnly).toBeUndefined();
    expect(cleanObj.devDependencies).toBeUndefined();

    if (fs.existsSync(cliDistEntry)) {
      const stagedOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cws-stage-test-'));
      tempDirs.push(stagedOut);
      const stageCheck = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { pathToFileURL } from 'node:url';
           const mod = await import(pathToFileURL(${JSON.stringify(preparePackPath)}).href);
           mod.stagePublishDirectory(${JSON.stringify(stagedOut)});`,
        ],
        { encoding: 'utf8' }
      );
      expect(stageCheck.status).toBe(0);
      const stagedPkg = fs.readFileSync(path.join(stagedOut, 'package.json'), 'utf8');
      expect(stagedPkg).not.toContain('catalog:');
      expect(stagedPkg).not.toContain('workspace:');
      expect(fs.existsSync(path.join(stagedOut, 'dist/index.js'))).toBe(true);
      expect(
        fs.existsSync(path.join(stagedOut, 'templates/base/workspace/package.json.tmpl'))
      ).toBe(true);
    }

    const preAttempt = spawnSync(process.execPath, [preparePackPath, 'pre'], { encoding: 'utf8' });
    expect(preAttempt.status).toBe(1);
    const guardAttempt = spawnSync(process.execPath, [preparePackPath, 'guard'], {
      encoding: 'utf8',
    });
    expect(guardAttempt.status).toBe(1);
  }, 20_000);

  it('validates all AI CLI flags, defaults, and invalid combinations', () => {
    if (!fs.existsSync(cliDistEntry)) {
      return;
    }

    const help = runCli(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('--ai');
    expect(help.stdout).toContain('--ai-runtime');
    expect(help.stdout).toContain('--ai-providers');
    expect(help.stdout).toContain('--ai-default-provider');
    expect(help.stdout).toContain('--ai-vector-db');
    expect(help.stdout).toContain('--ai-port');
    expect(help.stdout).toContain('--ai-redis-port');

    // Valid dry-run with TS AI + single DB (defaults aiVectorDb to postgres)
    const dryTsAi = runCli([
      'my-ai-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--no-redis',
      '--ai',
      '--ai-runtime',
      'typescript',
      '--ai-providers',
      'openai,anthropic',
      '--ai-default-provider',
      'openai',
      '--dry-run',
    ]);
    expect(dryTsAi.status).toBe(0);
    expect(dryTsAi.stdout).toContain('ai/ai-redis');
    expect(dryTsAi.stdout).toContain('ai/runtime-typescript');
    expect(dryTsAi.stdout).toContain('ai/vector-postgres');
    expect(dryTsAi.stdout).toContain('integrations/ai-contracts');
    expect(dryTsAi.stdout).toContain('integrations/ai-backend-bridge');

    // Valid dry-run with Python AI + Separate structure + NestJS
    const dryPyAiSep = runCli([
      'my-py-ai',
      '--structure',
      'separate',
      '-b',
      'nestjs',
      '-d',
      'mongodb',
      '--no-redis',
      '--ai',
      '--ai-runtime',
      'python',
      '--ai-providers',
      'google-gemini',
      '--dry-run',
    ]);
    expect(dryPyAiSep.status).toBe(0);
    expect(dryPyAiSep.stdout).toContain('ai/runtime-python');
    expect(dryPyAiSep.stdout).toContain('ai/vector-mongodb');
    expect(dryPyAiSep.stdout).toContain('ai-service/.env.example');
    expect(dryPyAiSep.stdout).toContain('ai-service/.env.migrate.example');

    // AI option without --ai
    const aiOptWithoutAi = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--ai-runtime',
      'python',
    ]);
    expect(aiOptWithoutAi.status).toBe(1);
    expect(aiOptWithoutAi.stderr).toContain('cannot be specified when ai is disabled');

    // Invalid --ai-providers
    const badProvider = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--ai',
      '--ai-runtime',
      'typescript',
      '--ai-providers',
      'cohere',
    ]);
    expect(badProvider.status).toBe(1);
    expect(badProvider.stderr).toContain('cohere');
    expect(badProvider.stderr).not.toContain('ZodError');

    // --ai-default-provider not in --ai-providers
    const badDefaultProvider = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--ai',
      '--ai-runtime',
      'typescript',
      '--ai-providers',
      'openai',
      '--ai-default-provider',
      'anthropic',
    ]);
    expect(badDefaultProvider.status).toBe(1);
    expect(badDefaultProvider.stderr).toContain('anthropic');

    // --ai --database both without --ai-vector-db
    const missingVectorDb = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'both',
      '--primary-db',
      'postgres',
      '--ai',
      '--ai-runtime',
      'typescript',
      '--ai-providers',
      'openai',
    ]);
    expect(missingVectorDb.status).toBe(1);
    expect(missingVectorDb.stderr).toContain('--ai-vector-db');

    // Port collision: aiPort === aiRedisPort
    const aiPortCollision = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--ai',
      '--ai-runtime',
      'typescript',
      '--ai-providers',
      'openai',
      '--ai-port',
      '8000',
      '--ai-redis-port',
      '8000',
    ]);
    expect(aiPortCollision.status).toBe(1);
    expect(aiPortCollision.stderr).toContain('Duplicate host port 8000');

    // Port collision: aiRedisPort === redisPort
    const redisCollision = runCli([
      'my-app',
      '-b',
      'express',
      '-d',
      'postgres',
      '--redis',
      '--redis-port',
      '6379',
      '--ai',
      '--ai-runtime',
      'typescript',
      '--ai-providers',
      'openai',
      '--ai-redis-port',
      '6379',
    ]);
    expect(redisCollision.status).toBe(1);
    expect(redisCollision.stderr).toContain('Duplicate host port 6379');
  }, 20_000);
});
