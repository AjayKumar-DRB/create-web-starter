import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateProject } from '@web-starter/generator-core';
import {
  type BackendFramework,
  type DatabaseOption,
  type PrimaryDatabase,
  resolveGeneratorConfig,
} from '@web-starter/schemas';

interface MatrixCase {
  id: string;
  backend: BackendFramework;
  database: DatabaseOption;
  primaryDatabase?: PrimaryDatabase;
  redis: boolean;
}

const MATRIX: MatrixCase[] = [
  { id: 'c01-exp-pg-off', backend: 'express', database: 'postgres', redis: false },
  { id: 'c02-exp-pg-on', backend: 'express', database: 'postgres', redis: true },
  { id: 'c03-exp-mongo-off', backend: 'express', database: 'mongodb', redis: false },
  { id: 'c04-exp-mongo-on', backend: 'express', database: 'mongodb', redis: true },
  {
    id: 'c05-exp-both-pg-off',
    backend: 'express',
    database: 'both',
    primaryDatabase: 'postgres',
    redis: false,
  },
  {
    id: 'c06-exp-both-pg-on',
    backend: 'express',
    database: 'both',
    primaryDatabase: 'postgres',
    redis: true,
  },
  {
    id: 'c07-exp-both-mongo-off',
    backend: 'express',
    database: 'both',
    primaryDatabase: 'mongodb',
    redis: false,
  },
  {
    id: 'c08-exp-both-mongo-on',
    backend: 'express',
    database: 'both',
    primaryDatabase: 'mongodb',
    redis: true,
  },
  { id: 'c09-nest-pg-off', backend: 'nestjs', database: 'postgres', redis: false },
  { id: 'c10-nest-pg-on', backend: 'nestjs', database: 'postgres', redis: true },
  { id: 'c11-nest-mongo-off', backend: 'nestjs', database: 'mongodb', redis: false },
  { id: 'c12-nest-mongo-on', backend: 'nestjs', database: 'mongodb', redis: true },
  {
    id: 'c13-nest-both-pg-off',
    backend: 'nestjs',
    database: 'both',
    primaryDatabase: 'postgres',
    redis: false,
  },
  {
    id: 'c14-nest-both-pg-on',
    backend: 'nestjs',
    database: 'both',
    primaryDatabase: 'postgres',
    redis: true,
  },
  {
    id: 'c15-nest-both-mongo-off',
    backend: 'nestjs',
    database: 'both',
    primaryDatabase: 'mongodb',
    redis: false,
  },
  {
    id: 'c16-nest-both-mongo-on',
    backend: 'nestjs',
    database: 'both',
    primaryDatabase: 'mongodb',
    redis: true,
  },
];

function runCmd(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'pipe',
      shell: process.platform === 'win32',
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
        const tail = output.slice(-2500);
        reject(new Error(`${command} ${args.join(' ')} exited with ${code} in ${cwd}\n${tail}`));
      }
    });
    child.on('error', reject);
  });
}

async function assertExclusions(targetDir: string, item: MatrixCase): Promise<void> {
  const dbPkg = await fs.readFile(path.join(targetDir, 'packages/database/package.json'), 'utf8');
  const apiPkg = await fs.readFile(path.join(targetDir, 'apps/api/package.json'), 'utf8');
  const envExample = await fs.readFile(path.join(targetDir, '.env.example'), 'utf8');
  const docker = await fs.readFile(
    path.join(targetDir, 'infrastructure/docker-compose.yml'),
    'utf8'
  );

  if (item.backend === 'express') {
    if (apiPkg.includes('@nestjs/core')) {
      throw new Error(`${item.id}: NestJS dependency leaked into Express`);
    }
  } else if (apiPkg.includes('"express"')) {
    throw new Error(`${item.id}: standalone Express dependency leaked into NestJS`);
  }

  if (item.database === 'postgres') {
    if (
      dbPkg.includes('mongoose') ||
      envExample.includes('MONGODB_URI') ||
      docker.includes('mongodb:')
    ) {
      throw new Error(`${item.id}: MongoDB artifact leaked into Postgres-only`);
    }
  } else if (item.database === 'mongodb') {
    if (
      dbPkg.includes('prisma') ||
      envExample.includes('POSTGRES_URL') ||
      docker.includes('postgres:')
    ) {
      throw new Error(`${item.id}: Postgres artifact leaked into MongoDB-only`);
    }
  } else {
    if (!dbPkg.includes('prisma') || !dbPkg.includes('mongoose')) {
      throw new Error(`${item.id}: Dual-DB package missing prisma or mongoose`);
    }
    if (!envExample.includes('POSTGRES_URL') || !envExample.includes('MONGODB_URI')) {
      throw new Error(`${item.id}: Dual-DB .env.example missing connection strings`);
    }
    const expectedPrimary = `DATABASE_PRIMARY=${item.primaryDatabase}`;
    if (!envExample.includes(expectedPrimary)) {
      throw new Error(`${item.id}: .env.example missing ${expectedPrimary}`);
    }
  }

  if (!item.redis) {
    if (
      dbPkg.includes('ioredis') ||
      envExample.includes('REDIS_URL') ||
      docker.includes('redis:')
    ) {
      throw new Error(`${item.id}: Redis artifact leaked when Redis disabled`);
    }
  }
}

async function main() {
  const repoRoot = path.resolve(import.meta.dirname, '../..');
  const templatesRoot = path.join(repoRoot, 'templates');
  const matrixRoot = path.join(os.tmpdir(), 'web-starter-matrix');
  const runFullBuild = process.argv.includes('--full');
  const filterArg = process.argv.find((a) => a.startsWith('--filter='))?.slice('--filter='.length);

  await fs.rm(matrixRoot, { recursive: true, force: true });
  await fs.mkdir(matrixRoot, { recursive: true });

  const cases = filterArg ? MATRIX.filter((c) => c.id.includes(filterArg)) : MATRIX;
  const results: Array<{ id: string; status: 'PASS' | 'FAIL'; ms: number; error?: string }> = [];

  for (const item of cases) {
    const start = Date.now();
    const targetDir = path.join(matrixRoot, item.id);
    console.log(`\n=== Matrix [${item.id}] ===`);
    try {
      const config = resolveGeneratorConfig({
        projectName: item.id,
        frontend: 'nextjs',
        backend: item.backend,
        database: item.database,
        primaryDatabase: item.primaryDatabase,
        redis: item.redis,
        overwrite: true,
      });

      await generateProject({ config, templatesRoot, targetDir });
      await assertExclusions(targetDir, item);

      if (runFullBuild) {
        await runCmd('pnpm', ['install'], targetDir);
        await runCmd('pnpm', ['build'], targetDir);
        // Strictly raw vp check with zero --fix auto-repair
        await runCmd('vp', ['check'], targetDir);
        await runCmd('pnpm', ['test'], targetDir);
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

  console.log('\n=== MATRIX SUMMARY ===');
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
