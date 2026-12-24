import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateProject } from '@web-starter/generator-core';
import {
  type AiProvider,
  type AiRuntime,
  type BackendFramework,
  type DatabaseOption,
  type OAuthProvider,
  type PrimaryDatabase,
  type ProjectStructure,
  resolveGeneratorConfig,
} from '@web-starter/schemas';

interface MatrixCase {
  id: string;
  structure: ProjectStructure;
  backend: BackendFramework;
  database: DatabaseOption;
  primaryDatabase?: PrimaryDatabase;
  redis: boolean;
  oauth?: OAuthProvider[];
  ai?: boolean;
  aiRuntime?: AiRuntime;
  aiProviders?: AiProvider[];
  aiDefaultProvider?: AiProvider;
  aiVectorDatabase?: PrimaryDatabase;
}

const DB_CASES: Array<{
  tag: string;
  database: DatabaseOption;
  primaryDatabase?: PrimaryDatabase;
}> = [
  { tag: 'pg', database: 'postgres' },
  { tag: 'mongo', database: 'mongodb' },
  { tag: 'both-pg', database: 'both', primaryDatabase: 'postgres' },
  { tag: 'both-mongo', database: 'both', primaryDatabase: 'mongodb' },
];

const MATRIX: MatrixCase[] = (() => {
  const cases: MatrixCase[] = [];
  for (const structure of ['monorepo', 'separate'] as const) {
    let idx = 1;
    const prefix = structure === 'monorepo' ? 'm' : 's';
    for (const backend of ['express', 'nestjs'] as const) {
      for (const db of DB_CASES) {
        for (const redis of [false, true]) {
          const num = String(idx++).padStart(2, '0');
          const bTag = backend === 'express' ? 'exp' : 'nest';
          const rTag = redis ? 'on' : 'off';
          cases.push({
            id: `${prefix}${num}-${bTag}-${db.tag}-${rTag}`,
            structure,
            backend,
            database: db.database,
            primaryDatabase: db.primaryDatabase,
            redis,
          });
        }
      }
    }
  }
  // Representative OAuth combinations (keeping base 32-config matrix untouched)
  cases.push(
    {
      id: 'oa01-m-exp-pg-both',
      structure: 'monorepo',
      backend: 'express',
      database: 'postgres',
      redis: false,
      oauth: ['google', 'github'],
    },
    {
      id: 'oa02-m-nest-mongo-google',
      structure: 'monorepo',
      backend: 'nestjs',
      database: 'mongodb',
      redis: true,
      oauth: ['google'],
    },
    {
      id: 'oa03-m-exp-both-pg-gh',
      structure: 'monorepo',
      backend: 'express',
      database: 'both',
      primaryDatabase: 'postgres',
      redis: false,
      oauth: ['github'],
    },
    {
      id: 'oa04-s-exp-pg-google',
      structure: 'separate',
      backend: 'express',
      database: 'postgres',
      redis: false,
      oauth: ['google'],
    },
    {
      id: 'oa05-s-nest-mongo-both',
      structure: 'separate',
      backend: 'nestjs',
      database: 'mongodb',
      redis: false,
      oauth: ['google', 'github'],
    },
    {
      id: 'oa06-s-nest-both-m-gh',
      structure: 'separate',
      backend: 'nestjs',
      database: 'both',
      primaryDatabase: 'mongodb',
      redis: true,
      oauth: ['github'],
    },
    // Pairwise AI Foundation matrix (preserving 32 base + 6 OAuth untouched)
    {
      id: 'ai01-m-exp-pg-ts',
      structure: 'monorepo',
      backend: 'express',
      database: 'postgres',
      redis: false,
      ai: true,
      aiRuntime: 'typescript',
      aiProviders: ['openai'],
    },
    {
      id: 'ai02-m-nest-mongo-py-r',
      structure: 'monorepo',
      backend: 'nestjs',
      database: 'mongodb',
      redis: true,
      ai: true,
      aiRuntime: 'python',
      aiProviders: ['openai', 'anthropic'],
      aiDefaultProvider: 'anthropic',
    },
    {
      id: 'ai03-m-exp-both-pg-ts-oa',
      structure: 'monorepo',
      backend: 'express',
      database: 'both',
      primaryDatabase: 'postgres',
      redis: true,
      oauth: ['google', 'github'],
      ai: true,
      aiRuntime: 'typescript',
      aiProviders: ['openai', 'google-gemini'],
      aiDefaultProvider: 'openai',
      aiVectorDatabase: 'mongodb',
    },
    {
      id: 'ai04-m-nest-both-m-py',
      structure: 'monorepo',
      backend: 'nestjs',
      database: 'both',
      primaryDatabase: 'mongodb',
      redis: false,
      ai: true,
      aiRuntime: 'python',
      aiProviders: ['google-gemini'],
      aiVectorDatabase: 'postgres',
    },
    {
      id: 'ai05-s-exp-pg-ts',
      structure: 'separate',
      backend: 'express',
      database: 'postgres',
      redis: false,
      ai: true,
      aiRuntime: 'typescript',
      aiProviders: ['openai', 'anthropic'],
      aiDefaultProvider: 'openai',
    },
    {
      id: 'ai06-s-nest-mongo-py-r',
      structure: 'separate',
      backend: 'nestjs',
      database: 'mongodb',
      redis: true,
      oauth: ['google', 'github'],
      ai: true,
      aiRuntime: 'python',
      aiProviders: ['anthropic'],
    },
    {
      id: 'ai07-s-exp-both-m-py',
      structure: 'separate',
      backend: 'express',
      database: 'both',
      primaryDatabase: 'mongodb',
      redis: false,
      ai: true,
      aiRuntime: 'python',
      aiProviders: ['openai', 'google-gemini'],
      aiDefaultProvider: 'google-gemini',
      aiVectorDatabase: 'postgres',
    },
    {
      id: 'ai08-s-nest-both-pg-ts-r',
      structure: 'separate',
      backend: 'nestjs',
      database: 'both',
      primaryDatabase: 'postgres',
      redis: true,
      ai: true,
      aiRuntime: 'typescript',
      aiProviders: ['openai'],
      aiVectorDatabase: 'postgres',
    }
  );
  return cases;
})();

function runCmd(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'pipe',
      shell: process.platform === 'win32',
      env: { ...process.env, ...extraEnv },
    });
    let output = '';
    child.stdout?.on('data', (d) => {
      output += String(d);
    });
    child.stderr?.on('data', (d) => {
      output += String(d);
    });
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        let detail: string;
        if (output.length > 16000) {
          const lines = output.split(/\r?\n/);
          const errLines: string[] = [];
          for (let i = 0; i < lines.length; i++) {
            if (/^\s*x\s/.test(lines[i])) {
              errLines.push(...lines.slice(i, Math.min(lines.length, i + 10)), '---');
            }
          }
          detail =
            errLines.length > 0
              ? `${errLines.join('\n')}\n...\n${output.slice(-2000)}`
              : `${output.slice(0, 8000)}\n...\n${output.slice(-8000)}`;
        } else {
          detail = output;
        }
        reject(new Error(`${command} ${args.join(' ')} exited with ${code} in ${cwd}\n${detail}`));
      }
    });
    child.on('error', reject);
  });
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function walkCodeFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'dist') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkCodeFiles(full)));
    } else if (/\.(ts|tsx|mts|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function assertExclusions(
  targetDir: string,
  item: MatrixCase,
  projectScope: string
): Promise<void> {
  const docker = await fs.readFile(
    path.join(targetDir, 'infrastructure/docker-compose.yml'),
    'utf8'
  );
  const composeRunner = await fs.readFile(
    path.join(targetDir, 'infrastructure/compose.mjs'),
    'utf8'
  );
  if (!composeRunner.includes('Configuration file not found')) {
    throw new Error(`${item.id}: compose.mjs missing strict .env check`);
  }

  if (!docker.includes('127.0.0.1:${')) {
    throw new Error(`${item.id}: docker-compose.yml must bind host ports to 127.0.0.1`);
  }
  const proxyFile =
    item.structure === 'monorepo'
      ? path.join(targetDir, 'apps/web/src/proxy.ts')
      : path.join(targetDir, 'frontend/src/proxy.ts');
  if (!(await exists(proxyFile))) {
    throw new Error(`${item.id}: Next.js CSP proxy.ts missing at ${proxyFile}`);
  }

  let apiPkgText = '';
  let dbDepsText = '';
  let backendEnvExample = '';

  if (item.structure === 'monorepo') {
    const rootPkg = await fs.readFile(path.join(targetDir, 'package.json'), 'utf8');
    const webPkg = await fs.readFile(path.join(targetDir, 'apps/web/package.json'), 'utf8');
    const corePkg = await fs.readFile(path.join(targetDir, 'packages/core/package.json'), 'utf8');
    const dbPkg = await fs.readFile(path.join(targetDir, 'packages/database/package.json'), 'utf8');
    const apiPkg = await fs.readFile(path.join(targetDir, 'apps/api/package.json'), 'utf8');
    const rootEnv = await fs.readFile(path.join(targetDir, '.env.example'), 'utf8');
    const rootWorkspace = await fs.readFile(path.join(targetDir, 'pnpm-workspace.yaml'), 'utf8');

    if (!rootWorkspace.includes('allowBuilds:') || !rootWorkspace.includes('  esbuild: true')) {
      throw new Error(`${item.id}: root pnpm-workspace.yaml missing allowBuilds esbuild: true`);
    }
    if (item.database !== 'mongodb') {
      if (
        !rootWorkspace.includes("  '@prisma/engines': true") ||
        !rootWorkspace.includes('  prisma: true')
      ) {
        throw new Error(`${item.id}: root pnpm-workspace.yaml missing Prisma allowBuilds entries`);
      }
    } else if (
      rootWorkspace.includes('@prisma/engines') ||
      rootWorkspace.includes('  prisma: true')
    ) {
      throw new Error(`${item.id}: MongoDB-only workspace leaked Prisma allowBuilds entries`);
    }

    if (!rootPkg.includes('"packageManager": "pnpm@11.29.1"')) {
      throw new Error(`${item.id}: root package.json missing pnpm@11.29.1 pin`);
    }
    const expectedNodeEngine =
      item.ai && item.aiRuntime === 'typescript'
        ? '^24.15.0 || ^26.8.1'
        : '^22.21.0 || ^24.10.0 || ^26.0.0';
    if (!rootPkg.includes(expectedNodeEngine)) {
      throw new Error(
        `${item.id}: root package.json missing expected Node engines (${expectedNodeEngine})`
      );
    }
    if (corePkg.includes('@clack/prompts') || webPkg.includes('@clack/prompts')) {
      throw new Error(`${item.id}: @clack/prompts leaked into core or web package`);
    }
    if (!apiPkg.includes('@clack/prompts')) {
      throw new Error(`${item.id}: apps/api missing @clack/prompts`);
    }

    apiPkgText = apiPkg;
    dbDepsText = dbPkg;
    backendEnvExample = rootEnv;
  } else {
    if (await exists(path.join(targetDir, 'pnpm-workspace.yaml'))) {
      throw new Error(`${item.id}: separate structure must not generate pnpm-workspace.yaml`);
    }
    if (await exists(path.join(targetDir, 'package.json'))) {
      throw new Error(`${item.id}: separate structure must not generate root package.json`);
    }

    const fePkg = await fs.readFile(path.join(targetDir, 'frontend/package.json'), 'utf8');
    const bePkg = await fs.readFile(path.join(targetDir, 'backend/package.json'), 'utf8');
    const feEnv = await fs.readFile(path.join(targetDir, 'frontend/.env.example'), 'utf8');
    const beEnv = await fs.readFile(path.join(targetDir, 'backend/.env.example'), 'utf8');
    const feWorkspace = await fs.readFile(
      path.join(targetDir, 'frontend/pnpm-workspace.yaml'),
      'utf8'
    );
    const beWorkspace = await fs.readFile(
      path.join(targetDir, 'backend/pnpm-workspace.yaml'),
      'utf8'
    );

    if (
      feWorkspace.includes('packages:') ||
      !feWorkspace.includes('allowBuilds:') ||
      !feWorkspace.includes('  esbuild: true') ||
      feWorkspace.includes('prisma')
    ) {
      throw new Error(`${item.id}: invalid standalone frontend/pnpm-workspace.yaml`);
    }
    if (
      beWorkspace.includes('packages:') ||
      !beWorkspace.includes('allowBuilds:') ||
      !beWorkspace.includes('  esbuild: true')
    ) {
      throw new Error(`${item.id}: invalid standalone backend/pnpm-workspace.yaml`);
    }
    if (item.database !== 'mongodb') {
      if (
        !beWorkspace.includes("  '@prisma/engines': true") ||
        !beWorkspace.includes('  prisma: true')
      ) {
        throw new Error(`${item.id}: backend/pnpm-workspace.yaml missing Prisma allowBuilds`);
      }
    } else if (beWorkspace.includes('@prisma/engines') || beWorkspace.includes('  prisma: true')) {
      throw new Error(`${item.id}: MongoDB-only backend/pnpm-workspace.yaml leaked Prisma`);
    }

    for (const [label, pkg] of [
      ['frontend/package.json', fePkg],
      ['backend/package.json', bePkg],
    ] as const) {
      if (pkg.includes('"catalog:"') || pkg.includes('"workspace:')) {
        throw new Error(`${item.id}: ${label} contains workspace: or catalog: reference`);
      }
      if (!pkg.includes('"packageManager": "pnpm@11.29.1"')) {
        throw new Error(`${item.id}: ${label} missing pnpm@11.29.1 pin`);
      }
      if (!pkg.includes('^22.21.0 || ^24.10.0 || ^26.0.0')) {
        throw new Error(`${item.id}: ${label} missing updated Node engines`);
      }
    }

    if (fePkg.includes('@clack/prompts')) {
      throw new Error(`${item.id}: @clack/prompts leaked into separate frontend/package.json`);
    }
    if (!bePkg.includes('@clack/prompts')) {
      throw new Error(`${item.id}: separate backend/package.json missing @clack/prompts`);
    }

    for (const secretKey of ['POSTGRES_URL', 'MONGODB_URI', 'REDIS_URL', 'SESSION_SECRET']) {
      if (feEnv.includes(secretKey)) {
        throw new Error(
          `${item.id}: backend env key ${secretKey} leaked into frontend/.env.example`
        );
      }
    }
    for (const webOnlyKey of ['WEB_PORT', 'API_INTERNAL_URL', 'NEXT_PUBLIC_API_BASE']) {
      if (beEnv.includes(webOnlyKey)) {
        throw new Error(
          `${item.id}: frontend env key ${webOnlyKey} leaked into backend/.env.example`
        );
      }
    }

    for (const codeFile of [
      ...(await walkCodeFiles(path.join(targetDir, 'frontend'))),
      ...(await walkCodeFiles(path.join(targetDir, 'backend'))),
    ]) {
      const text = await fs.readFile(codeFile, 'utf8');
      if (text.includes(`${projectScope}/`)) {
        throw new Error(`${item.id}: unresolved workspace import in ${codeFile}`);
      }
    }

    apiPkgText = bePkg;
    dbDepsText = bePkg;
    backendEnvExample = beEnv;
  }

  if (!backendEnvExample.includes('SESSION_SECRET=replace-with-at-least-32-char-random-secret')) {
    throw new Error(`${item.id}: .env.example must contain non-secret SESSION_SECRET placeholder`);
  }

  if (item.backend === 'express') {
    if (apiPkgText.includes('@nestjs/core')) {
      throw new Error(`${item.id}: NestJS dependency leaked into Express`);
    }
  } else if (apiPkgText.includes('"express"')) {
    throw new Error(`${item.id}: standalone Express dependency leaked into NestJS`);
  }

  if (item.database === 'postgres') {
    if (
      dbDepsText.includes('mongoose') ||
      backendEnvExample.includes('MONGODB_URI') ||
      docker.includes('mongodb:')
    ) {
      throw new Error(`${item.id}: MongoDB artifact leaked into Postgres-only`);
    }
  } else if (item.database === 'mongodb') {
    if (
      dbDepsText.includes('prisma') ||
      backendEnvExample.includes('POSTGRES_URL') ||
      docker.includes('postgres:')
    ) {
      throw new Error(`${item.id}: Postgres artifact leaked into MongoDB-only`);
    }
  } else {
    if (!dbDepsText.includes('prisma') || !dbDepsText.includes('mongoose')) {
      throw new Error(`${item.id}: Dual-DB package missing prisma or mongoose`);
    }
    if (!backendEnvExample.includes('POSTGRES_URL') || !backendEnvExample.includes('MONGODB_URI')) {
      throw new Error(`${item.id}: Dual-DB .env.example missing connection strings`);
    }
    const expectedPrimary = `DATABASE_PRIMARY=${item.primaryDatabase}`;
    if (!backendEnvExample.includes(expectedPrimary)) {
      throw new Error(`${item.id}: .env.example missing ${expectedPrimary}`);
    }
  }

  if (!item.redis) {
    if (
      dbDepsText.includes('ioredis') ||
      /^REDIS_URL=/m.test(backendEnvExample) ||
      /^\s+redis:/m.test(docker)
    ) {
      throw new Error(`${item.id}: Redis artifact leaked when Redis disabled`);
    }
  }

  if (item.ai) {
    if (!docker.includes('ai-redis:') || !docker.includes('ai-service:')) {
      throw new Error(`${item.id}: AI services missing from docker-compose.yml`);
    }
    if (item.structure === 'separate') {
      if (!(await exists(path.join(targetDir, 'ai-service')))) {
        throw new Error(`${item.id}: separate ai-service/ directory missing`);
      }
      if (!(await exists(path.join(targetDir, 'ai-service/.env.migrate.example')))) {
        throw new Error(`${item.id}: separate ai-service/.env.migrate.example missing`);
      }
      if (item.aiRuntime === 'typescript') {
        const aiPkg = await fs.readFile(path.join(targetDir, 'ai-service/package.json'), 'utf8');
        if (!aiPkg.includes('^24.15.0 || ^26.8.1')) {
          throw new Error(`${item.id}: ai-service missing Node ^24.15.0 || ^26.8.1`);
        }
        if (!aiPkg.includes('link:./contracts')) {
          throw new Error(`${item.id}: ai-service missing link:./contracts`);
        }
      }
    } else if (!(await exists(path.join(targetDir, 'apps/ai-service')))) {
      throw new Error(`${item.id}: monorepo apps/ai-service/ directory missing`);
    }
  } else if (docker.includes('ai-redis:') || docker.includes('ai-service:')) {
    throw new Error(`${item.id}: AI services leaked when AI disabled`);
  }

  const oauthList = item.oauth ?? [];
  const hasOAuth = oauthList.length > 0;
  const hasGoogle = oauthList.includes('google');
  const hasGithub = oauthList.includes('github');
  if (!hasOAuth) {
    if (
      backendEnvExample.includes('OAUTH_STATE_SECRET') ||
      backendEnvExample.includes('GOOGLE_CLIENT_ID') ||
      backendEnvExample.includes('GITHUB_CLIENT_ID')
    ) {
      throw new Error(`${item.id}: OAuth env key leaked when OAuth disabled`);
    }
  } else {
    if (!backendEnvExample.includes('OAUTH_STATE_SECRET=')) {
      throw new Error(`${item.id}: missing OAUTH_STATE_SECRET when OAuth enabled`);
    }
    if (hasGoogle !== backendEnvExample.includes('GOOGLE_CLIENT_ID=')) {
      throw new Error(`${item.id}: GOOGLE_CLIENT_ID presence mismatch`);
    }
    if (hasGithub !== backendEnvExample.includes('GITHUB_CLIENT_ID=')) {
      throw new Error(`${item.id}: GITHUB_CLIENT_ID presence mismatch`);
    }
    if (item.structure === 'separate') {
      const feEnv = await fs.readFile(path.join(targetDir, 'frontend/.env.example'), 'utf8');
      for (const secretKey of [
        'OAUTH_STATE_SECRET',
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
        'GITHUB_CLIENT_ID',
        'GITHUB_CLIENT_SECRET',
      ]) {
        if (feEnv.includes(secretKey)) {
          throw new Error(
            `${item.id}: OAuth backend key ${secretKey} leaked into frontend/.env.example`
          );
        }
      }
    }
  }
}

async function main() {
  const repoRoot = path.resolve(import.meta.dirname, '../..');
  const templatesRoot = path.join(repoRoot, 'templates');
  const matrixRoot = path.join(os.tmpdir(), 'web-starter-matrix');
  const runFullBuild = process.argv.includes('--full');
  const filterArg = process.argv.find((a) => a.startsWith('--filter='))?.slice('--filter='.length);
  const structureArg = process.argv
    .find((a) => a.startsWith('--structure='))
    ?.slice('--structure='.length);

  await fs.rm(matrixRoot, { recursive: true, force: true });
  await fs.mkdir(matrixRoot, { recursive: true });

  const cases = MATRIX.filter((c) => {
    if (structureArg && c.structure !== structureArg) return false;
    if (filterArg && !c.id.includes(filterArg)) return false;
    return true;
  });

  const results: Array<{ id: string; status: 'PASS' | 'FAIL'; ms: number; error?: string }> = [];

  for (const item of cases) {
    const start = Date.now();
    const targetDir = path.join(matrixRoot, item.id);
    console.log(`\n=== Matrix [${item.id}] (${item.structure}) ===`);
    try {
      const config = resolveGeneratorConfig({
        projectName: item.id,
        structure: item.structure,
        frontend: 'nextjs',
        backend: item.backend,
        database: item.database,
        primaryDatabase: item.primaryDatabase,
        redis: item.redis,
        oauth: item.oauth,
        ...(item.ai
          ? {
              ai: true,
              aiRuntime: item.aiRuntime,
              aiProviders: item.aiProviders,
              aiDefaultProvider: item.aiDefaultProvider ?? item.aiProviders?.[0],
              aiVectorDatabase: item.aiVectorDatabase,
            }
          : {}),
        overwrite: true,
      });

      await generateProject({ config, templatesRoot, targetDir });
      await assertExclusions(targetDir, item, config.projectScope);

      if (runFullBuild) {
        if (item.structure === 'monorepo') {
          await runCmd('pnpm', ['--config.ignore-scripts=false', 'install'], targetDir, {
            CI: 'true',
          });
          await runCmd('pnpm', ['build'], targetDir);
          await runCmd('vp', ['check'], targetDir);
          await runCmd('pnpm', ['test'], targetDir);
        } else {
          const beDir = path.join(targetDir, 'backend');
          const feDir = path.join(targetDir, 'frontend');

          await runCmd('pnpm', ['--config.ignore-scripts=false', 'install'], beDir, {
            CI: 'true',
          });
          if (!(await exists(path.join(beDir, 'pnpm-lock.yaml')))) {
            throw new Error(`${item.id}: backend/pnpm-lock.yaml not generated`);
          }
          await runCmd('pnpm', ['build'], beDir);
          await runCmd('vp', ['check'], beDir);
          await runCmd('pnpm', ['test'], beDir);

          await runCmd('pnpm', ['--config.ignore-scripts=false', 'install'], feDir, {
            CI: 'true',
          });
          if (!(await exists(path.join(feDir, 'pnpm-lock.yaml')))) {
            throw new Error(`${item.id}: frontend/pnpm-lock.yaml not generated`);
          }
          await runCmd('pnpm', ['build'], feDir);
          await runCmd('vp', ['check'], feDir);
          await runCmd('pnpm', ['test'], feDir);
        }
      }

      const ms = Date.now() - start;
      results.push({ id: item.id, status: 'PASS', ms });
      console.log(`PASS [${item.id}] in ${(ms / 1000).toFixed(1)}s`);
    } catch (err) {
      const ms = Date.now() - start;
      const message = err instanceof Error ? err.message : String(err);
      results.push({ id: item.id, status: 'FAIL', ms, error: message });
      console.error(`FAIL [${item.id}]: ${message}`);
    } finally {
      if (runFullBuild) {
        await fs.rm(targetDir, { recursive: true, force: true });
      }
    }
  }

  console.log(`\n=== MATRIX SUMMARY (${results.length} configurations) ===`);
  for (const r of results) {
    console.log(`${r.status.padEnd(4)} | ${r.id.padEnd(24)} | ${(r.ms / 1000).toFixed(1)}s`);
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  if (failed.length > 0) {
    process.exitCode = 1;
  }

  await fs.rm(matrixRoot, { recursive: true, force: true });
}

void main();
