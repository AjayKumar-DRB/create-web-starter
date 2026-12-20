import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateProject } from '@web-starter/generator-core';
import { resolveGeneratorConfig } from '@web-starter/schemas';

const PG_PORT = 55432;
const MONGO_PORT = 27019;
const REDIS_PORT = 6389;

const PG_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cws_test?schema=public`;
const MONGO_URL = `mongodb://127.0.0.1:${MONGO_PORT}/cws_test`;
const REDIS_URL = `redis://127.0.0.1:${REDIS_PORT}`;

const CONTAINERS = ['cws-it-pg', 'cws-it-mongo', 'cws-it-redis'] as const;

function execSyncChecked(cmd: string, args: string[], cwd?: string): string {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32' && !['docker', 'node', 'git'].includes(cmd),
  });
  if (res.status !== 0) {
    throw new Error(
      `Command failed (${res.status}): ${cmd} ${args.join(' ')}\n${res.stdout}\n${res.stderr}`
    );
  }
  return res.stdout.trim();
}

function runPnpmCiInstall(cwd: string): Promise<string> {
  return runCmdAsync('pnpm', ['--config.ignore-scripts=false', 'install'], cwd, { CI: 'true' });
}

function runCmdAsync(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'pipe',
      shell: process.platform === 'win32',
      env: { ...process.env, ...extraEnv },
    });
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      output += String(chunk);
    });
    child.on('exit', (code) => {
      if (code === 0) resolve(output);
      else {
        reject(
          new Error(
            `${command} ${args.join(' ')} failed (${code}) in ${cwd}\n${output.slice(-3000)}`
          )
        );
      }
    });
    child.on('error', reject);
  });
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  fn: () => Promise<boolean>,
  label: string,
  timeoutMs = 45_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch {
      // Retry until deadline
    }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function stopProcessTree(child: ChildProcess | null): void {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

function startBackgroundServer(
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string>
): { child: ChildProcess; getLogs: () => string } {
  let logs = '';
  const child = spawn(command, args, {
    cwd,
    stdio: 'pipe',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });
  child.stdout?.on('data', (c) => {
    logs += String(c);
  });
  child.stderr?.on('data', (c) => {
    logs += String(c);
  });
  return { child, getLogs: () => logs };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function extractSetCookies(res: Response): string {
  const cookies = res.headers.getSetCookie();
  if (cookies.length > 0) {
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }
  const single = res.headers.get('set-cookie');
  return single ? single.split(';')[0] : '';
}

async function readJsonRecord(res: Response): Promise<Record<string, unknown>> {
  const val: unknown = await res.json();
  if (typeof val !== 'object' || val === null) {
    throw new Error('Expected JSON object body');
  }
  return Object.fromEntries(Object.entries(val));
}

function getDataObj(body: Record<string, unknown>): Record<string, unknown> {
  const data = body.data;
  if (typeof data !== 'object' || data === null) {
    throw new Error('Expected data object');
  }
  return Object.fromEntries(Object.entries(data));
}

async function cleanupContainers(): Promise<void> {
  for (const name of CONTAINERS) {
    spawnSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' });
  }
}

async function startDockerInfrastructure(): Promise<void> {
  await cleanupContainers();
  console.log('[Docker] Starting isolated postgres, mongo, and redis containers...');
  execSyncChecked('docker', [
    'run',
    '-d',
    '--name',
    'cws-it-pg',
    '-e',
    'POSTGRES_USER=postgres',
    '-e',
    'POSTGRES_PASSWORD=postgres',
    '-e',
    'POSTGRES_DB=cws_test',
    '-p',
    `${PG_PORT}:5432`,
    'postgres:17-alpine',
  ]);
  execSyncChecked('docker', [
    'run',
    '-d',
    '--name',
    'cws-it-mongo',
    '-p',
    `${MONGO_PORT}:27017`,
    'mongo:8',
  ]);
  execSyncChecked('docker', [
    'run',
    '-d',
    '--name',
    'cws-it-redis',
    '-p',
    `${REDIS_PORT}:6379`,
    'redis:7-alpine',
  ]);

  await waitFor(async () => {
    const r = spawnSync(
      'docker',
      ['exec', 'cws-it-pg', 'pg_isready', '-U', 'postgres', '-d', 'cws_test'],
      { stdio: 'ignore' }
    );
    return r.status === 0;
  }, 'PostgreSQL ready');

  await waitFor(async () => {
    const r = spawnSync('docker', ['exec', 'cws-it-redis', 'redis-cli', 'ping'], {
      encoding: 'utf8',
    });
    return r.status === 0 && r.stdout.includes('PONG');
  }, 'Redis ready');

  await waitFor(async () => {
    const r = spawnSync(
      'docker',
      ['exec', 'cws-it-mongo', 'mongosh', '--quiet', '--eval', 'db.adminCommand({ ping: 1 }).ok'],
      { encoding: 'utf8' }
    );
    return r.status === 0 && r.stdout.includes('1');
  }, 'MongoDB ready');

  console.log('[Docker] All three containers healthy.');
}

async function main() {
  const repoRoot = path.resolve(import.meta.dirname, '../..');
  const cliDir = path.join(repoRoot, 'packages/cli');
  const templatesRoot = path.join(repoRoot, 'templates');
  const workRoot = path.join(os.tmpdir(), 'cws-docker-it');
  await fs.rm(workRoot, { recursive: true, force: true });
  await fs.mkdir(workRoot, { recursive: true });

  try {
    await startDockerInfrastructure();

    // -----------------------------------------------------------------------
    // 1. npm pack + isolated npm install + verify zero catalog:/workspace:
    // -----------------------------------------------------------------------
    console.log('\n[Phase 3.6] Staging & packing CLI tarball & installing in isolated npm dir...');
    await runCmdAsync('pnpm', ['--filter', 'create-web-starter', 'run', 'stage:npm'], repoRoot);
    const tgzName = execSyncChecked(
      'npm',
      ['pack', path.join(cliDir, '.npm-publish'), '--pack-destination', workRoot],
      workRoot
    )
      .split(/\r?\n/)
      .pop()!
      .trim();
    const tgzPath = path.join(workRoot, tgzName);
    const npmRunnerDir = path.join(workRoot, 'npm-runner');
    await fs.mkdir(npmRunnerDir, { recursive: true });
    execSyncChecked('npm', ['init', '-y'], npmRunnerDir);
    execSyncChecked('npm', ['install', tgzPath], npmRunnerDir);

    const installedPkgText = await fs.readFile(
      path.join(npmRunnerDir, 'node_modules/create-web-starter/package.json'),
      'utf8'
    );
    assert(!installedPkgText.includes('catalog:'), 'Packed CLI manifest must not contain catalog:');
    assert(
      !installedPkgText.includes('workspace:'),
      'Packed CLI manifest must not contain workspace:'
    );

    assert(
      execSyncChecked('npx', ['create-web-starter', '--help'], npmRunnerDir).includes(
        'create-web-starter'
      ),
      '--help valid'
    );
    const parsedInstalledPkg: unknown = JSON.parse(installedPkgText);
    const installedVersion =
      typeof parsedInstalledPkg === 'object' &&
      parsedInstalledPkg !== null &&
      'version' in parsedInstalledPkg &&
      typeof parsedInstalledPkg.version === 'string'
        ? parsedInstalledPkg.version
        : '';
    assert(installedVersion.length > 0, 'Installed package.json contains valid version');
    assert(
      execSyncChecked('npx', ['create-web-starter', '--version'], npmRunnerDir).includes(
        installedVersion
      ),
      '--version valid'
    );

    console.log('[Phase 3.6] Generating Express+PG+Redis & NestJS+Mongo+Redis from npm tarball...');
    await runCmdAsync(
      'npx',
      [
        'create-web-starter',
        'exp-pg-it',
        '-b',
        'express',
        '-d',
        'postgres',
        '--redis',
        '--no-install',
      ],
      npmRunnerDir
    );
    await runCmdAsync(
      'npx',
      [
        'create-web-starter',
        'nest-mongo-it',
        '-b',
        'nestjs',
        '-d',
        'mongodb',
        '--redis',
        '--no-install',
      ],
      npmRunnerDir
    );
    await runCmdAsync(
      'npx',
      [
        'create-web-starter',
        'sep-dual-it',
        '--structure',
        'separate',
        '-b',
        'nestjs',
        '-d',
        'both',
        '--primary-db',
        'mongodb',
        '--postgres-port',
        String(PG_PORT),
        '--mongodb-port',
        String(MONGO_PORT),
        '--redis',
        '--redis-port',
        String(REDIS_PORT),
        '--no-install',
      ],
      npmRunnerDir
    );

    const expDir = path.join(npmRunnerDir, 'exp-pg-it');
    const nestDir = path.join(npmRunnerDir, 'nest-mongo-it');
    const sepDir = path.join(npmRunnerDir, 'sep-dual-it');

    // Verify compose.mjs refuses to run when .env is missing (no .env.example fallback)
    for (const dir of [expDir, sepDir]) {
      const missingRes = spawnSync('node', ['infrastructure/compose.mjs', 'ps'], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert(missingRes.status !== 0, 'compose.mjs must exit non-zero when .env is missing');
      assert(
        missingRes.stderr.includes('Configuration file not found'),
        'compose.mjs must print actionable missing-.env error'
      );
    }

    for (const [label, appDir] of [
      ['exp-pg-it', expDir],
      ['nest-mongo-it', nestDir],
    ] as const) {
      console.log(`[Build] Installing, building, raw vp check, and test for ${label}...`);
      await runPnpmCiInstall(appDir);
      await runCmdAsync('pnpm', ['build'], appDir);
      await runCmdAsync('vp', ['check'], appDir);
      await runCmdAsync('pnpm', ['test'], appDir);
    }

    console.log(
      '[Build] Independent install/build/check/test for Separate structure (sep-dual-it)...'
    );
    for (const sub of ['backend', 'frontend'] as const) {
      const subDir = path.join(sepDir, sub);
      await runPnpmCiInstall(subDir);
      await fs.stat(path.join(subDir, 'pnpm-lock.yaml'));
      await runCmdAsync('pnpm', ['build'], subDir);
      await runCmdAsync('vp', ['check'], subDir);
      await runCmdAsync('pnpm', ['test'], subDir);
    }

    console.log('[Playwright] Ensuring Chromium binary...');
    await runCmdAsync(
      'pnpm',
      ['--filter', '@exp-pg-it/web', 'exec', 'playwright', 'install', 'chromium'],
      expDir
    );

    // -----------------------------------------------------------------------
    // 2. Real PostgreSQL (migrate deploy + constraints + persistence) + Redis outage/recovery + Playwright E2E
    // -----------------------------------------------------------------------
    console.log('\n[Phase 3.2-3.5] Express + PostgreSQL + Redis production & E2E checks...');
    const expEnv: Record<string, string> = {
      NODE_ENV: 'production',
      API_PORT: '4101',
      WEB_PORT: '3101',
      API_INTERNAL_URL: 'http://127.0.0.1:4101',
      APP_ORIGIN: 'http://127.0.0.1:3101',
      CORS_ORIGIN: 'http://127.0.0.1:3101',
      AUTH_DEPLOYMENT_MODE: 'same-origin',
      TRUST_PROXY: 'false',
      DATABASE_PRIMARY: 'postgres',
      POSTGRES_URL: PG_URL,
      REDIS_URL,
      SESSION_SECRET: 'integration-test-session-secret-0123456789',
    };

    // Create baseline Prisma migration & execute `prisma migrate deploy`!
    const migDir = path.join(expDir, 'packages/database/prisma/migrations/0001_init');
    await fs.mkdir(migDir, { recursive: true });
    await runCmdAsync(
      'pnpm',
      [
        '--filter',
        '@exp-pg-it/database',
        'exec',
        'prisma',
        'migrate',
        'diff',
        '--from-empty',
        '--to-schema',
        'prisma/schema.prisma',
        '--script',
        '--output',
        'prisma/migrations/0001_init/migration.sql',
      ],
      expDir,
      expEnv
    );
    await runCmdAsync('pnpm', ['--filter', '@exp-pg-it/database', 'db:deploy'], expDir, expEnv);

    await runCmdAsync('pnpm', ['--filter', '@exp-pg-it/api', 'seed:admin'], expDir, {
      ...expEnv,
      ADMIN_EMAIL: 'admin-pg@example.com',
      ADMIN_PASSWORD: 'AdminPassword123!',
    });

    // Verify P2021 actionable error when POSTGRES_URL points to an unmigrated database
    const unmigSeed = spawnSync('pnpm', ['--filter', '@exp-pg-it/api', 'seed:admin'], {
      cwd: expDir,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        ...expEnv,
        POSTGRES_URL: `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?schema=public`,
        ADMIN_EMAIL: 'unmig@example.com',
        ADMIN_PASSWORD: 'AdminPassword123!',
      },
    });
    assert(unmigSeed.status !== 0, 'Unmigrated Postgres seed:admin must exit non-zero');
    assert(
      unmigSeed.stderr.includes('pnpm db:migrate'),
      'Unmigrated Postgres seed:admin must print actionable pnpm db:migrate hint'
    );

    // 2a. Redis STOPPED at startup -> API starts in degraded mode, auth login returns 503, then auto-recovers
    execSyncChecked('docker', ['stop', 'cws-it-redis']);
    let apiProc = startBackgroundServer('node', ['apps/api/dist/main.js'], expDir, expEnv);
    try {
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4101/api/v1/health')).status === 503,
        'Express degraded start while Redis stopped'
      );

      const degHealth = getDataObj(
        await readJsonRecord(await fetch('http://127.0.0.1:4101/api/v1/health'))
      );
      assert(degHealth.status === 'degraded', 'Health status must be degraded when Redis down');
      assert(degHealth.checks === undefined, 'Public health must not expose checks');

      const failClosed = await fetch('http://127.0.0.1:4101/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ email: 'admin-pg@example.com', password: 'AdminPassword123!' }),
      });
      assert(failClosed.status === 503, `Expected 503 fail-closed login, got ${failClosed.status}`);

      // Restart Redis -> verify automatic recovery without API restart
      execSyncChecked('docker', ['start', 'cws-it-redis']);
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4101/api/v1/health')).status === 200,
        'Express recovery after Redis restarts'
      );

      // Unique email constraint check (409) & login + Redis cache keys
      const adminLogin = await fetch('http://127.0.0.1:4101/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ email: 'admin-pg@example.com', password: 'AdminPassword123!' }),
      });
      assert(adminLogin.status === 200, 'Admin login failed');
      const adminCookie = extractSetCookies(adminLogin);
      const adminLoginJson = await readJsonRecord(adminLogin);
      const rawAdminCsrf = getDataObj(adminLoginJson).csrfToken;
      const adminCsrf = typeof rawAdminCsrf === 'string' ? rawAdminCsrf : '';
      assert(adminCsrf.length > 0, 'Missing admin csrfToken from login response');

      const dupReg = await fetch('http://127.0.0.1:4101/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          email: 'admin-pg@example.com',
          password: 'Password123!',
          name: 'Dup',
        }),
      });
      assert(
        dupReg.status === 409,
        `Expected 409 duplicate email in Postgres, got ${dupReg.status}`
      );

      // Populate theme cache; confirm DB-authoritative sessions never write session:* into Redis
      await fetch('http://127.0.0.1:4101/api/v1/theme');
      const meCheck = await fetch('http://127.0.0.1:4101/api/v1/auth/me', {
        headers: { Cookie: adminCookie },
      });
      assert(meCheck.status === 200, 'Admin /auth/me failed');
      assert(
        meCheck.headers.get('cache-control')?.includes('no-store'),
        'Expected no-store Cache-Control on /auth/me'
      );
      assert(meCheck.headers.get('x-powered-by') === null, 'Expected x-powered-by disabled on API');
      const redisKeys = execSyncChecked('docker', [
        'exec',
        'cws-it-redis',
        'redis-cli',
        'KEYS',
        '*',
      ]);
      assert(redisKeys.includes('theme:active'), 'Redis theme cache missing');
      assert(
        !redisKeys.includes('session:'),
        'Redis must NOT cache authoritative session validity'
      );
      assert(
        !redisKeys.includes('admin-pg@example.com'),
        'Redis rate-limit keys must NOT contain plaintext email addresses'
      );

      // Missing X-CSRF-Token in same-origin mode must fail 403
      const missingCsrfThemeRes = await fetch('http://127.0.0.1:4101/api/v1/theme', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: adminCookie,
        },
        body: JSON.stringify({ activePreset: 'slate' }),
      });
      assert(
        missingCsrfThemeRes.status === 403,
        `Expected 403 for missing same-origin CSRF token, got ${missingCsrfThemeRes.status}`
      );

      const patchThemeRes = await fetch('http://127.0.0.1:4101/api/v1/theme', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': adminCsrf,
          Cookie: adminCookie,
        },
        body: JSON.stringify({ activePreset: 'slate' }),
      });
      assert(patchThemeRes.status === 200, 'Theme PATCH failed');
      const themeAfterPatch = getDataObj(
        await readJsonRecord(await fetch('http://127.0.0.1:4101/api/v1/theme'))
      );
      assert(
        themeAfterPatch.activePreset === 'slate',
        'Theme cache invalidation failed after PATCH'
      );
      const resetThemeRes = await fetch('http://127.0.0.1:4101/api/v1/theme/reset', {
        method: 'POST',
        headers: {
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': adminCsrf,
          Cookie: adminCookie,
        },
      });
      assert(resetThemeRes.status === 200, 'Theme reset failed');

      const logoutReg = await fetch('http://127.0.0.1:4101/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          email: 'cache-inv@example.com',
          password: 'Password123!',
          name: 'Inv',
        }),
      });
      assert(logoutReg.status === 201, 'Register for logout check failed');
      const invCookie = extractSetCookies(logoutReg);
      const invJson = await readJsonRecord(logoutReg);
      const rawInvCsrf = getDataObj(invJson).csrfToken;
      const invCsrf = typeof rawInvCsrf === 'string' ? rawInvCsrf : '';

      const logoutNoCsrf = await fetch('http://127.0.0.1:4101/api/v1/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: invCookie,
        },
      });
      assert(logoutNoCsrf.status === 403, 'Expected 403 on same-origin logout without CSRF token');

      const validLogout = await fetch('http://127.0.0.1:4101/api/v1/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': invCsrf,
          Cookie: invCookie,
        },
      });
      assert(validLogout.status === 200, 'Logout with valid CSRF token failed');
      assert(
        (await fetch('http://127.0.0.1:4101/api/v1/auth/me', { headers: { Cookie: invCookie } }))
          .status === 401,
        'Logout must revoke session immediately'
      );

      // Stop Redis mid-run -> verify 503 fail-closed in production -> start Redis -> verify recovery & 429 rate limit
      execSyncChecked('docker', ['stop', 'cws-it-redis']);
      const midOutage = await fetch('http://127.0.0.1:4101/api/v1/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3101',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ email: 'nobody@example.com', password: 'WrongPassword123!' }),
      });
      assert(midOutage.status === 503, `Expected 503 mid-outage login, got ${midOutage.status}`);
      execSyncChecked('docker', ['start', 'cws-it-redis']);
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4101/api/v1/health')).status === 200,
        'Express recovery after mid-run Redis restart'
      );

      // Trigger rate limit (15 attempts limit) -> expect 429
      let hit429 = false;
      for (let i = 0; i < 18; i++) {
        const res = await fetch('http://127.0.0.1:4101/api/v1/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://127.0.0.1:3101',
            'Sec-Fetch-Site': 'same-origin',
          },
          body: JSON.stringify({
            email: 'ratelimit-pg@example.com',
            password: 'WrongPassword123!',
          }),
        });
        if (res.status === 429) {
          hit429 = true;
          break;
        }
      }
      assert(hit429, 'Expected 429 rate limiting from recovered Redis');

      // Restart Express API -> verify existing session persists in PostgreSQL
      stopProcessTree(apiProc.child);
      await sleep(400);
      apiProc = startBackgroundServer('node', ['apps/api/dist/main.js'], expDir, expEnv);
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4101/api/v1/health')).status === 200,
        'Express restarted'
      );
      assert(
        (await fetch('http://127.0.0.1:4101/api/v1/auth/me', { headers: { Cookie: adminCookie } }))
          .status === 200,
        'Session must survive Express restart'
      );

      // Start Next.js production web & execute Playwright E2E
      const webProc = startBackgroundServer(
        'pnpm',
        ['--filter', '@exp-pg-it/web', 'exec', 'next', 'start', '-p', '3101'],
        expDir,
        expEnv
      );
      try {
        await waitFor(
          async () => (await fetch('http://127.0.0.1:3101/login')).status === 200,
          'Next.js Express web ready'
        );
        await fs.writeFile(
          path.join(expDir, 'apps/web/e2e/live-audit.spec.ts'),
          `import { expect, test } from '@playwright/test';

test('Express+PG full auth, dashboard, live theme, WCAG, CSP prod, SSR zero-flash, logout E2E', async ({ page, request }) => {
  const cspViolations: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
      cspViolations.push(msg.text());
    }
  });

  const loginRes = await request.get('http://127.0.0.1:3101/login');
  const cspHeader = loginRes.headers()['content-security-policy'] ?? '';
  expect(cspHeader).toContain("script-src 'self' 'nonce-");
  const scriptSrcMatch = cspHeader.match(/script-src[^;]+/)?.[0] ?? '';
  expect(scriptSrcMatch).not.toContain('unsafe-inline');
  expect(loginRes.headers()['x-frame-options']).toBe('DENY');

  const travRes = await request.get('http://127.0.0.1:3101/api/v1/%2e%2e/health');
  expect([400, 404]).toContain(travRes.status());

  const segTravRes = await request.get('http://127.0.0.1:3101/api/v1/auth%2f..%2fhealth');
  expect(segTravRes.status()).toBe(400);

  await page.goto('http://127.0.0.1:3101/');
  await expect(page).toHaveURL(/\\/login/);

  await page.getByRole('link', { name: 'Register' }).click();
  await page.getByLabel('Name').fill('Live User');
  await page.getByLabel('Email').fill('live-pg-' + Date.now() + '@example.com');
  await page.getByLabel('Password').fill('Password123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\\/dashboard/);
  await expect(page.getByText('Healthy')).toBeVisible();

  await page.reload();
  await expect(page.getByText('Welcome back, Live User')).toBeVisible();

  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(page).toHaveURL(/\\/login/);
  await page.goto('http://127.0.0.1:3101/dashboard');
  await expect(page).toHaveURL(/\\/login/);

  await page.getByLabel('Email').fill('admin-pg@example.com');
  await page.getByLabel('Password').fill('AdminPassword123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\\/dashboard/);

  await page.getByRole('link', { name: 'Customize theme' }).click();
  await page.getByLabel('Primary hex value').fill('#fef08a');
  const fgVar = await page.evaluate(() =>
    document.documentElement.style.getPropertyValue('--ds-color-primary-foreground')
  );
  expect(fgVar).toBe('#000000');

  await page.getByRole('button', { name: 'Save theme' }).click();
  await expect(page.getByText('Theme saved and published')).toBeVisible();

  const ssrHtml = await (await request.get('http://127.0.0.1:3101/login')).text();
  expect(ssrHtml).toContain('--ds-color-primary: #fef08a;');
  expect(ssrHtml).toContain('--ds-color-primary-foreground: #000000;');

  await page.reload();
  await expect(page.getByLabel('Primary hex value')).toHaveValue('#fef08a');

  await page.getByRole('button', { name: 'Reset defaults' }).click();
  await expect(page.getByText('Reset to Basis v1.0 defaults')).toBeVisible();

  expect(cspViolations).toEqual([]);
});
`
        );
        await runCmdAsync(
          'pnpm',
          ['--filter', '@exp-pg-it/web', 'exec', 'playwright', 'test', 'e2e/live-audit.spec.ts'],
          expDir,
          { APP_ORIGIN: 'http://127.0.0.1:3101' }
        );
        console.log('PASS [Express + PG + Redis Production Runtime & Playwright E2E]');
      } finally {
        stopProcessTree(webProc.child);
      }
    } finally {
      stopProcessTree(apiProc.child);
    }

    // -----------------------------------------------------------------------
    // 3. Real MongoDB (expiration + indexes + restart persistence) + NestJS + Playwright E2E
    // -----------------------------------------------------------------------
    console.log('\n[Phase 3.2/3.5] NestJS + MongoDB + Redis production & E2E checks...');
    const nestEnv: Record<string, string> = {
      NODE_ENV: 'production',
      API_PORT: '4102',
      WEB_PORT: '3102',
      API_INTERNAL_URL: 'http://127.0.0.1:4102',
      APP_ORIGIN: 'http://127.0.0.1:3102',
      CORS_ORIGIN: 'http://127.0.0.1:3102',
      AUTH_DEPLOYMENT_MODE: 'same-origin',
      TRUST_PROXY: 'false',
      DATABASE_PRIMARY: 'mongodb',
      MONGODB_URI: MONGO_URL,
      REDIS_URL,
      SESSION_SECRET: 'integration-test-session-secret-0123456789',
    };

    await runCmdAsync('pnpm', ['--filter', '@nest-mongo-it/api', 'seed:admin'], nestDir, {
      ...nestEnv,
      ADMIN_EMAIL: 'admin-mongo@example.com',
      ADMIN_PASSWORD: 'AdminPassword123!',
    });

    // Verify application-level session expiration in MongoDB (even if doc hasn't been TTL-swept)
    let nestApiProc = startBackgroundServer('node', ['apps/api/dist/main.js'], nestDir, nestEnv);
    const nestWebProc = startBackgroundServer(
      'pnpm',
      ['--filter', '@nest-mongo-it/web', 'exec', 'next', 'start', '-p', '3102'],
      nestDir,
      nestEnv
    );
    try {
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4102/api/v1/health')).status === 200,
        'NestJS API ready'
      );
      await waitFor(
        async () => (await fetch('http://127.0.0.1:3102/login')).status === 200,
        'Next.js Nest web ready'
      );

      // Register a user and backdate expiresAt in MongoDB + clear Redis session cache -> verify 401
      const mReg = await fetch('http://127.0.0.1:4102/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3102',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          email: 'exp-check@example.com',
          password: 'Password123!',
          name: 'Exp',
        }),
      });
      assert(mReg.status === 201, 'Mongo register failed');
      const mCookie = extractSetCookies(mReg);
      execSyncChecked('docker', [
        'exec',
        'cws-it-mongo',
        'mongosh',
        'cws_test',
        '--quiet',
        '--eval',
        'db.sessions.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 60000) } })',
      ]);
      execSyncChecked('docker', ['exec', 'cws-it-redis', 'redis-cli', 'FLUSHDB']);
      const expiredRes = await fetch('http://127.0.0.1:4102/api/v1/auth/me', {
        headers: { Cookie: mCookie },
      });
      assert(
        expiredRes.status === 401,
        'Backdated MongoDB session must fail even before TTL sweep'
      );

      await fs.writeFile(
        path.join(nestDir, 'apps/web/e2e/live-audit.spec.ts'),
        `import { expect, test } from '@playwright/test';

test('NestJS+Mongo full auth, dashboard, theme SSR zero-flash, logout E2E', async ({ page, request }) => {
  await page.goto('http://127.0.0.1:3102/login');
  await page.getByLabel('Email').fill('admin-mongo@example.com');
  await page.getByLabel('Password').fill('AdminPassword123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\\/dashboard/);
  await expect(page.getByText('Healthy')).toBeVisible();

  await page.getByRole('link', { name: 'Customize theme' }).click();
  await page.getByLabel('Primary hex value').fill('#0f766e');
  await page.getByRole('button', { name: 'Save theme' }).click();
  await expect(page.getByText('Theme saved and published')).toBeVisible();

  const ssrHtml = await (await request.get('http://127.0.0.1:3102/login')).text();
  expect(ssrHtml).toContain('--ds-color-primary: #0f766e;');

  await page.reload();
  await expect(page.getByLabel('Primary hex value')).toHaveValue('#0f766e');

  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(page).toHaveURL(/\\/login/);
  await page.goto('http://127.0.0.1:3102/dashboard');
  await expect(page).toHaveURL(/\\/login/);
});
`
      );
      await runCmdAsync(
        'pnpm',
        ['--filter', '@nest-mongo-it/web', 'exec', 'playwright', 'test', 'e2e/live-audit.spec.ts'],
        nestDir,
        { APP_ORIGIN: 'http://127.0.0.1:3102' }
      );
      console.log('PASS [NestJS + MongoDB + Redis Production Runtime & Playwright E2E]');
    } finally {
      stopProcessTree(nestApiProc.child);
      stopProcessTree(nestWebProc.child);
    }

    // -----------------------------------------------------------------------
    // 4. Dual-DB Independence & Failure Isolation (BOTH primary choices!)
    // -----------------------------------------------------------------------
    console.log(
      '\n[Phase 3.2] Dual-DB independence & outage isolation (PG primary & Mongo primary)...'
    );

    // 4A. Express + Dual (Postgres primary, MongoDB secondary)
    const bothPgDir = path.join(workRoot, 'exp-both-pg-iso');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'exp-both-pg-iso',
        frontend: 'nextjs',
        backend: 'express',
        database: 'both',
        primaryDatabase: 'postgres',
        redis: false,
        overwrite: true,
      }),
      templatesRoot,
      targetDir: bothPgDir,
    });
    await runPnpmCiInstall(bothPgDir);
    await runCmdAsync('pnpm', ['--filter', '@exp-both-pg-iso/validation', 'build'], bothPgDir);
    await runCmdAsync('pnpm', ['--filter', '@exp-both-pg-iso/config', 'build'], bothPgDir);
    await runCmdAsync('pnpm', ['--filter', '@exp-both-pg-iso/database', 'build'], bothPgDir);
    await runCmdAsync('pnpm', ['--filter', '@exp-both-pg-iso/core', 'build'], bothPgDir);
    await runCmdAsync('pnpm', ['--filter', '@exp-both-pg-iso/api', 'build'], bothPgDir);

    const bothPgEnv = {
      NODE_ENV: 'production',
      API_PORT: '4103',
      APP_ORIGIN: 'http://127.0.0.1:3103',
      CORS_ORIGIN: 'http://127.0.0.1:3103',
      DATABASE_PRIMARY: 'postgres',
      POSTGRES_URL: PG_URL,
      MONGODB_URI: MONGO_URL,
      SESSION_SECRET: 'integration-test-session-secret-0123456789',
    };
    const bothPgApi = startBackgroundServer(
      'node',
      ['apps/api/dist/main.js'],
      bothPgDir,
      bothPgEnv
    );
    try {
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4103/api/v1/health')).status === 200,
        'Dual-DB PG-primary API ready'
      );
      const reg = await fetch('http://127.0.0.1:4103/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3103',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          email: 'dual-pg@example.com',
          password: 'Password123!',
          name: 'Dual',
        }),
      });
      assert(reg.status === 201, 'Dual-DB PG register failed');
      const dualCookie = extractSetCookies(reg);
      const regJson = await readJsonRecord(reg);
      const rawDualCsrf = getDataObj(regJson).csrfToken;
      const dualCsrf = typeof rawDualCsrf === 'string' ? rawDualCsrf : '';

      const noteCreate = await fetch('http://127.0.0.1:4103/api/v1/notes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3103',
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': dualCsrf,
          Cookie: dualCookie,
        },
        body: JSON.stringify({ title: 'Mongo Note', content: 'Independent DB' }),
      });
      assert(noteCreate.status === 201, 'Secondary Mongo note create failed');

      // Stop secondary MongoDB -> Primary PG Auth keeps working, Notes returns 503, Health returns 503 degraded
      execSyncChecked('docker', ['stop', 'cws-it-mongo']);
      const healthDeg = await fetch('http://127.0.0.1:4103/api/v1/health', {
        headers: { Cookie: dualCookie },
      });
      assert(healthDeg.status === 503, 'Expected 503 degraded on Mongo secondary outage');
      const degData = getDataObj(await readJsonRecord(healthDeg));
      assert(degData.status === 'degraded', 'Expected degraded status');
      assert(
        (await fetch('http://127.0.0.1:4103/api/v1/auth/me', { headers: { Cookie: dualCookie } }))
          .status === 200,
        'Primary PG auth must survive secondary MongoDB outage'
      );
      assert(
        (await fetch('http://127.0.0.1:4103/api/v1/notes', { headers: { Cookie: dualCookie } }))
          .status === 503,
        'Secondary Notes must return 503'
      );

      execSyncChecked('docker', ['start', 'cws-it-mongo']);
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4103/api/v1/health')).status === 200,
        'Dual-DB PG recovered after Mongo restart'
      );
      assert(
        (await fetch('http://127.0.0.1:4103/api/v1/notes', { headers: { Cookie: dualCookie } }))
          .status === 200,
        'Secondary MongoDB Notes recovered'
      );
    } finally {
      stopProcessTree(bothPgApi.child);
    }

    // 4B. NestJS + Dual (MongoDB primary, PostgreSQL secondary)
    const bothMongoDir = path.join(workRoot, 'nest-both-mongo-iso');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'nest-both-mongo-iso',
        frontend: 'nextjs',
        backend: 'nestjs',
        database: 'both',
        primaryDatabase: 'mongodb',
        redis: false,
        overwrite: true,
      }),
      templatesRoot,
      targetDir: bothMongoDir,
    });
    await runPnpmCiInstall(bothMongoDir);
    await runCmdAsync(
      'pnpm',
      ['--filter', '@nest-both-mongo-iso/validation', 'build'],
      bothMongoDir
    );
    await runCmdAsync('pnpm', ['--filter', '@nest-both-mongo-iso/config', 'build'], bothMongoDir);
    await runCmdAsync('pnpm', ['--filter', '@nest-both-mongo-iso/database', 'build'], bothMongoDir);
    await runCmdAsync('pnpm', ['--filter', '@nest-both-mongo-iso/core', 'build'], bothMongoDir);
    await runCmdAsync('pnpm', ['--filter', '@nest-both-mongo-iso/api', 'build'], bothMongoDir);

    const bothMongoEnv = {
      NODE_ENV: 'production',
      API_PORT: '4104',
      APP_ORIGIN: 'http://127.0.0.1:3104',
      CORS_ORIGIN: 'http://127.0.0.1:3104',
      DATABASE_PRIMARY: 'mongodb',
      POSTGRES_URL: PG_URL,
      MONGODB_URI: MONGO_URL,
      SESSION_SECRET: 'integration-test-session-secret-0123456789',
    };
    const bothMongoApi = startBackgroundServer(
      'node',
      ['apps/api/dist/main.js'],
      bothMongoDir,
      bothMongoEnv
    );
    try {
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4104/api/v1/health')).status === 200,
        'Dual-DB Mongo-primary Nest API ready'
      );
      const regM = await fetch('http://127.0.0.1:4104/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3104',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          email: 'dual-mongo@example.com',
          password: 'Password123!',
          name: 'DualM',
        }),
      });
      assert(regM.status === 201, 'Dual-DB Mongo register failed');
      const dualMCookie = extractSetCookies(regM);
      const regMJson = await readJsonRecord(regM);
      const rawDualMCsrf = getDataObj(regMJson).csrfToken;
      const dualMCsrf = typeof rawDualMCsrf === 'string' ? rawDualMCsrf : '';

      const pgNote = await fetch('http://127.0.0.1:4104/api/v1/notes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:3104',
          'Sec-Fetch-Site': 'same-origin',
          'X-CSRF-Token': dualMCsrf,
          Cookie: dualMCookie,
        },
        body: JSON.stringify({ title: 'PG Secondary Note', content: 'No FK to PG User' }),
      });
      assert(
        pgNote.status === 201,
        'PG secondary note without User row in PG must succeed (no FK!)'
      );

      const fkCountOut = execSyncChecked('docker', [
        'exec',
        'cws-it-pg',
        'psql',
        '-U',
        'postgres',
        '-d',
        'cws_test',
        '-t',
        '-A',
        '-c',
        "SELECT count(*) FROM information_schema.table_constraints WHERE table_name = 'Note' AND constraint_type = 'FOREIGN KEY';",
      ]);
      assert(
        fkCountOut.trim() === '0',
        `Expected 0 FK constraints on Note table, got ${fkCountOut}`
      );

      // Verify NestJS + Mongo-primary startup still succeeds degraded when secondary PG is down
      execSyncChecked('docker', ['stop', 'cws-it-pg']);
      const degradedBootApi = startBackgroundServer(
        'node',
        ['apps/api/dist/main.js'],
        bothMongoDir,
        {
          ...bothMongoEnv,
          API_PORT: '4105',
        }
      );
      try {
        await waitFor(
          async () => (await fetch('http://127.0.0.1:4105/api/v1/health')).status === 503,
          'NestJS Mongo-primary must still start degraded when secondary Postgres is down'
        );
      } finally {
        stopProcessTree(degradedBootApi.child);
      }
      execSyncChecked('docker', ['start', 'cws-it-pg']);
      await waitFor(async () => {
        const r = spawnSync(
          'docker',
          ['exec', 'cws-it-pg', 'pg_isready', '-U', 'postgres', '-d', 'cws_test'],
          {
            stdio: 'ignore',
          }
        );
        return r.status === 0;
      }, 'PG ready after dual boot check');

      // Stop secondary PostgreSQL -> Primary Mongo Auth still 200, Notes returns 503, Health returns 503 degraded!
      execSyncChecked('docker', ['stop', 'cws-it-pg']);
      const healthDegPg = await fetch('http://127.0.0.1:4104/api/v1/health', {
        headers: { Cookie: dualMCookie },
      });
      assert(healthDegPg.status === 503, 'Expected 503 degraded when secondary Postgres stopped');
      assert(
        (await fetch('http://127.0.0.1:4104/api/v1/auth/me', { headers: { Cookie: dualMCookie } }))
          .status === 200,
        'Primary Mongo auth must survive secondary Postgres outage'
      );
      assert(
        (await fetch('http://127.0.0.1:4104/api/v1/notes', { headers: { Cookie: dualMCookie } }))
          .status === 503,
        'Secondary PG Notes must return 503'
      );

      execSyncChecked('docker', ['start', 'cws-it-pg']);
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4104/api/v1/health')).status === 200,
        'Dual-DB Mongo recovered after PG restart'
      );

      // Stop PRIMARY MongoDB -> Health returns 503 unavailable, Auth returns 503!
      execSyncChecked('docker', ['stop', 'cws-it-mongo']);
      const primaryOutageHealth = await fetch('http://127.0.0.1:4104/api/v1/health');
      assert(primaryOutageHealth.status === 503, 'Expected 503 when primary MongoDB is down');
      const pBody = getDataObj(await readJsonRecord(primaryOutageHealth));
      assert(pBody.status === 'unavailable', 'Expected status unavailable when primary DB is down');
      const authOutage = await fetch('http://127.0.0.1:4104/api/v1/auth/me', {
        headers: { Cookie: dualMCookie },
      });
      assert(
        authOutage.status === 503,
        `Expected 503 when primary DB is down, got ${authOutage.status}`
      );
      console.log('PASS [Dual-DB Both Primaries & Failure Isolation]');
    } finally {
      stopProcessTree(bothMongoApi.child);
    }

    // -----------------------------------------------------------------------
    // 5. Separate Structure Live End-to-End (sep-dual-it: compiled NestJS backend/ + Next.js frontend/)
    // -----------------------------------------------------------------------
    console.log('\n[Phase 3.7] Separate Structure Live Integration (backend/ + frontend/)...');
    execSyncChecked('docker', ['start', 'cws-it-mongo']);
    await waitFor(async () => {
      const r = spawnSync(
        'docker',
        ['exec', 'cws-it-mongo', 'mongosh', '--quiet', '--eval', 'db.adminCommand({ ping: 1 }).ok'],
        { encoding: 'utf8' }
      );
      return r.status === 0 && r.stdout.includes('1');
    }, 'MongoDB restarted for Separate integration');

    const sepBackendDir = path.join(sepDir, 'backend');
    const sepFrontendDir = path.join(sepDir, 'frontend');
    const sepBackendEnv: Record<string, string> = {
      NODE_ENV: 'production',
      API_PORT: '4106',
      APP_ORIGIN: 'http://127.0.0.1:3106',
      CORS_ORIGIN: 'http://127.0.0.1:3106',
      AUTH_DEPLOYMENT_MODE: 'same-origin',
      TRUST_PROXY: 'false',
      DATABASE_PRIMARY: 'mongodb',
      POSTGRES_PORT: String(PG_PORT),
      POSTGRES_URL: PG_URL,
      MONGODB_PORT: String(MONGO_PORT),
      MONGODB_URI: MONGO_URL,
      REDIS_PORT: String(REDIS_PORT),
      REDIS_URL,
      SESSION_SECRET: 'integration-test-session-secret-0123456789',
    };
    const sepFrontendEnv: Record<string, string> = {
      NODE_ENV: 'production',
      WEB_PORT: '3106',
      API_INTERNAL_URL: 'http://127.0.0.1:4106',
      NEXT_PUBLIC_API_BASE: '/api',
    };

    await runCmdAsync('pnpm', ['seed:admin'], sepBackendDir, {
      ...sepBackendEnv,
      ADMIN_EMAIL: 'sep-admin@example.com',
      ADMIN_PASSWORD: 'AdminPassword123!',
    });

    const sepApiProc = startBackgroundServer(
      'node',
      ['dist/main.js'],
      sepBackendDir,
      sepBackendEnv
    );
    try {
      await waitFor(
        async () => (await fetch('http://127.0.0.1:4106/api/v1/health')).status === 200,
        'Separate backend compiled dist/main.js healthy'
      );

      const sepWebProc = startBackgroundServer(
        'pnpm',
        ['exec', 'next', 'start', '-p', '3106'],
        sepFrontendDir,
        sepFrontendEnv
      );
      try {
        await waitFor(
          async () => (await fetch('http://127.0.0.1:3106/login')).status === 200,
          'Separate frontend Next.js SSR ready'
        );

        const proxyTrav = await fetch('http://127.0.0.1:3106/api/v1/auth%2f..%2fauth/me');
        assert(
          proxyTrav.status === 400,
          `Expected 400 on Separate proxy traversal, got ${proxyTrav.status}`
        );

        const proxyLoginPage = await fetch('http://127.0.0.1:3106/login');
        assert(
          Boolean(proxyLoginPage.headers.get('content-security-policy')?.includes('nonce-')),
          'Separate frontend must emit nonce-based CSP header'
        );

        const proxyReg = await fetch('http://127.0.0.1:3106/api/v1/auth/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://127.0.0.1:3106',
            'Sec-Fetch-Site': 'same-origin',
          },
          body: JSON.stringify({
            email: 'sep-user@example.com',
            password: 'Password123!',
            name: 'Separate User',
          }),
        });
        assert(proxyReg.status === 201, `Separate proxy register failed: ${proxyReg.status}`);
        const sepCookie = extractSetCookies(proxyReg);
        const proxyMe = await fetch('http://127.0.0.1:3106/api/v1/auth/me', {
          headers: { Cookie: sepCookie },
        });
        assert(
          proxyMe.status === 200,
          'Separate frontend /api/v1 proxy to standalone backend failed'
        );
        console.log('PASS [Separate Structure Live Backend + Next.js Frontend Proxy]');
      } finally {
        stopProcessTree(sepWebProc.child);
      }
    } finally {
      stopProcessTree(sepApiProc.child);
    }

    console.log('\n[Phase 3.8] Live OAuth Verification (PostgreSQL 17 + Standalone MongoDB 8)...');

    // 6A. Express + PostgreSQL + Google/GitHub OAuth (migrations, concurrent atomic consume, link/unlink)
    const oauthPgDir = path.join(workRoot, 'oauth-pg-it');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'oauth-pg-it',
        frontend: 'nextjs',
        backend: 'express',
        database: 'postgres',
        redis: false,
        oauth: ['google', 'github'],
        overwrite: true,
      }),
      templatesRoot,
      targetDir: oauthPgDir,
    });
    await runPnpmCiInstall(oauthPgDir);
    await runCmdAsync('pnpm', ['build'], oauthPgDir);
    await runCmdAsync('vp', ['check'], oauthPgDir);
    await runCmdAsync('pnpm', ['test'], oauthPgDir);

    execSyncChecked('docker', [
      'exec',
      'cws-it-pg',
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-c',
      'CREATE DATABASE cws_oauth_test;',
    ]);
    const oauthPgUrl = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cws_oauth_test?schema=public`;
    const oauthPgMigDir = path.join(oauthPgDir, 'packages/database/prisma/migrations/0001_init');
    await fs.mkdir(oauthPgMigDir, { recursive: true });
    await runCmdAsync(
      'pnpm',
      [
        '--filter',
        '@oauth-pg-it/database',
        'exec',
        'prisma',
        'migrate',
        'diff',
        '--from-empty',
        '--to-schema',
        'prisma/schema.prisma',
        '--script',
        '--output',
        'prisma/migrations/0001_init/migration.sql',
      ],
      oauthPgDir,
      { POSTGRES_URL: oauthPgUrl }
    );
    await runCmdAsync('pnpm', ['--filter', '@oauth-pg-it/database', 'db:deploy'], oauthPgDir, {
      POSTGRES_URL: oauthPgUrl,
    });

    await fs.writeFile(
      path.join(oauthPgDir, 'apps/api/oauth-live-check.ts'),
      `import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { loadEnv } from '@oauth-pg-it/config';
import { connectAllServices, disconnectAllServices, getPrismaClient } from '@oauth-pg-it/database';
import { createRuntimeContainer } from '@oauth-pg-it/core';
import { createApp } from './src/app.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'it-key-1', alg: 'RS256', use: 'sig' };

function signRs256Jwt(payload: Record<string, unknown>): string {
  const b64 = (obj: Record<string, unknown>) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const header = { alg: 'RS256', typ: 'JWT', kid: 'it-key-1' };
  const nowSec = Math.floor(Date.now() / 1000);
  const signingInput = \`\${b64(header)}.\${b64({ iat: nowSec, exp: nowSec + 600, iss: 'http://127.0.0.1/google', ...payload })}\`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey).toString('base64url');
  return \`\${signingInput}.\${sig}\`;
}

let lastNonce = '';
const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/jwks') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: [jwk] }));
    return;
  }
  if (url.pathname === '/google/token') {
    const idToken = signRs256Jwt({
      aud: 'g-client-id',
      sub: 'g-sub-live-1',
      email: 'oauth-live@example.com',
      email_verified: true,
      nonce: lastNonce,
      name: 'Live OAuth User',
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id_token: idToken }));
    return;
  }
  if (url.pathname === '/github/token') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'gho_live_tok' }));
    return;
  }
  if (url.pathname === '/github/user') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 424242, login: 'live-octo', name: 'Live Octo' }));
    return;
  }
  if (url.pathname === '/github/emails') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([{ email: 'oauth-live@example.com', primary: true, verified: true }]));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise<void>((r) => mockServer.listen(0, '127.0.0.1', () => r()));
const addr = mockServer.address();
assert.ok(addr && typeof addr === 'object');
const mockBase = 'http://127.0.0.1:' + addr.port;

const env = loadEnv({
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://127.0.0.1:3107',
  CORS_ORIGIN: 'http://127.0.0.1:3107',
  POSTGRES_URL: process.env.POSTGRES_URL,
  OAUTH_STATE_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',
  GOOGLE_CLIENT_ID: 'g-client-id',
  GOOGLE_CLIENT_SECRET: 'g-client-secret',
  GITHUB_CLIENT_ID: 'gh-client-id',
  GITHUB_CLIENT_SECRET: 'gh-client-secret',
});

await connectAllServices();
const container = createRuntimeContainer();
const { app } = createApp(container, env, {
  googleConfigOverrides: {
    authorizationEndpoint: mockBase + '/google/auth',
    tokenEndpoint: mockBase + '/google/token',
    jwksUri: mockBase + '/jwks',
    issuers: ['http://127.0.0.1/google'],
  },
  githubConfigOverrides: {
    authorizationEndpoint: mockBase + '/github/auth',
    tokenEndpoint: mockBase + '/github/token',
    userEndpoint: mockBase + '/github/user',
    emailsEndpoint: mockBase + '/github/emails',
  },
});
const apiServer = await new Promise<http.Server>((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const apiAddr = apiServer.address();
assert.ok(apiAddr && typeof apiAddr === 'object');
const apiBase = 'http://127.0.0.1:' + apiAddr.port;

try {
  // 1. Start Google login
  const initRes = await fetch(apiBase + '/api/v1/auth/oauth/google?returnTo=/dashboard', { redirect: 'manual' });
  assert.equal(initRes.status, 302);
  const authUrl = new URL(initRes.headers.get('location')!);
  const state = authUrl.searchParams.get('state')!;
  lastNonce = authUrl.searchParams.get('nonce')!;
  const txCookie = initRes.headers.getSetCookie().find((c) => c.startsWith('ws_oauth_tx='))!.split(';')[0]!;

  // 2. Bad cookie does NOT consume DB OAuthState row
  const badCb = await fetch(apiBase + '/api/v1/auth/oauth/google/callback?code=c1&state=' + encodeURIComponent(state), {
    redirect: 'manual',
    headers: { Cookie: 'ws_oauth_tx=wrong' },
  });
  assert.equal(badCb.status, 302);
  assert.ok(badCb.headers.get('location')!.includes('oauth_error=invalid_state'));
  assert.equal(await getPrismaClient().oAuthState.count(), 1);

  // 3. Concurrent valid callbacks -> exactly ONE consumes state and succeeds
  const [cb1, cb2] = await Promise.all([
    fetch(apiBase + '/api/v1/auth/oauth/google/callback?code=c1&state=' + encodeURIComponent(state), {
      redirect: 'manual',
      headers: { Cookie: txCookie },
    }),
    fetch(apiBase + '/api/v1/auth/oauth/google/callback?code=c1&state=' + encodeURIComponent(state), {
      redirect: 'manual',
      headers: { Cookie: txCookie },
    }),
  ]);
  const winner = cb1.headers.get('location')!.endsWith('/dashboard') ? cb1 : cb2;
  const loser = winner === cb1 ? cb2 : cb1;
  assert.ok(winner.headers.get('location')!.endsWith('/dashboard'));
  assert.ok(loser.headers.get('location')!.includes('oauth_error=invalid_state'));
  const sessionCookie = winner.headers.getSetCookie().find((c) => c.startsWith('ws_session='))!.split(';')[0]!;

  // 4. CSRF-enforced link GitHub -> unlink Google (2 -> 1 allowed) -> unlink GitHub (1 -> 0 blocked 409)
  const me = await (await fetch(apiBase + '/api/v1/auth/me', { headers: { Cookie: sessionCookie } })).json() as { data: { csrfToken: string } };
  const csrf = me.data.csrfToken;
  const linkInit = await fetch(apiBase + '/api/v1/auth/oauth/github/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie, 'X-CSRF-Token': csrf },
    body: JSON.stringify({ returnTo: '/settings/security' }),
  });
  assert.equal(linkInit.status, 200);
  const linkData = await linkInit.json() as { data: { authorizationUrl: string } };
  const ghState = new URL(linkData.data.authorizationUrl).searchParams.get('state')!;
  const ghTx = linkInit.headers.getSetCookie().find((c) => c.startsWith('ws_oauth_tx='))!.split(';')[0]!;
  const ghCb = await fetch(apiBase + '/api/v1/auth/oauth/github/callback?code=g1&state=' + encodeURIComponent(ghState), {
    redirect: 'manual',
    headers: { Cookie: sessionCookie + '; ' + ghTx },
  });
  assert.ok(ghCb.headers.get('location')!.includes('oauth_linked=github'));

  const delGoogle = await fetch(apiBase + '/api/v1/auth/oauth/google', {
    method: 'DELETE',
    headers: { Cookie: sessionCookie, 'X-CSRF-Token': csrf },
  });
  assert.equal(delGoogle.status, 200);
  const delLast = await fetch(apiBase + '/api/v1/auth/oauth/github', {
    method: 'DELETE',
    headers: { Cookie: sessionCookie, 'X-CSRF-Token': csrf },
  });
  assert.equal(delLast.status, 409);
  console.log('PASS [Live PostgreSQL 17 OAuth atomic consume, JWKS, link/unlink]');
} finally {
  apiServer.close();
  mockServer.close();
  await disconnectAllServices();
}
`
    );
    await runCmdAsync(
      'pnpm',
      ['--filter', '@oauth-pg-it/api', 'exec', 'tsx', 'oauth-live-check.ts'],
      oauthPgDir,
      {
        POSTGRES_URL: oauthPgUrl,
        NODE_ENV: 'test',
        OAUTH_STATE_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',
        GOOGLE_CLIENT_ID: 'g-client-id',
        GOOGLE_CLIENT_SECRET: 'g-client-secret',
        GITHUB_CLIENT_ID: 'gh-client-id',
        GITHUB_CLIENT_SECRET: 'gh-client-secret',
      }
    );

    // 6B. NestJS + MongoDB standalone + Google/GitHub OAuth
    const oauthMongoDir = path.join(workRoot, 'oauth-mongo-it');
    await generateProject({
      config: resolveGeneratorConfig({
        projectName: 'oauth-mongo-it',
        frontend: 'nextjs',
        backend: 'nestjs',
        database: 'mongodb',
        redis: false,
        oauth: ['google', 'github'],
        overwrite: true,
      }),
      templatesRoot,
      targetDir: oauthMongoDir,
    });
    await runPnpmCiInstall(oauthMongoDir);
    await runCmdAsync('pnpm', ['build'], oauthMongoDir);
    await runCmdAsync('vp', ['check'], oauthMongoDir);
    await runCmdAsync('pnpm', ['test'], oauthMongoDir);

    const oauthMongoUrl = `mongodb://127.0.0.1:${MONGO_PORT}/cws_oauth_mongo`;
    await fs.writeFile(
      path.join(oauthMongoDir, 'apps/api/oauth-live-check.ts'),
      `import assert from 'node:assert/strict';
import http from 'node:http';
import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { loadEnv } from '@oauth-mongo-it/config';
import { connectAllServices, disconnectAllServices } from '@oauth-mongo-it/database';
import { OAuthStateModel, UserModel } from '../../packages/database/src/mongodb/models.js';
import { createRuntimeContainer } from '@oauth-mongo-it/core';
import { AppModule } from './src/app.module.js';
import { configureNestApp } from './src/configure-app.js';

const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/github/token') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'gho_mongo_tok' }));
    return;
  }
  if (url.pathname === '/github/user') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 919191, login: 'mongo-octo', name: 'Mongo Octo' }));
    return;
  }
  if (url.pathname === '/github/emails') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([{ email: 'mongo-oauth@example.com', primary: true, verified: true }]));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((r) => mockServer.listen(0, '127.0.0.1', () => r()));
const addr = mockServer.address();
assert.ok(addr && typeof addr === 'object');
const mockBase = 'http://127.0.0.1:' + addr.port;

const env = loadEnv({
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://127.0.0.1:3108',
  CORS_ORIGIN: 'http://127.0.0.1:3108',
  MONGODB_URI: process.env.MONGODB_URI,
  OAUTH_STATE_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',
  GOOGLE_CLIENT_ID: 'g-client-id',
  GOOGLE_CLIENT_SECRET: 'g-client-secret',
  GITHUB_CLIENT_ID: 'gh-client-id',
  GITHUB_CLIENT_SECRET: 'gh-client-secret',
});

await connectAllServices();
const container = createRuntimeContainer();
const moduleRef = await Test.createTestingModule({
  imports: [AppModule.register(container, env, {
    githubConfigOverrides: {
      authorizationEndpoint: mockBase + '/github/auth',
      tokenEndpoint: mockBase + '/github/token',
      userEndpoint: mockBase + '/github/user',
      emailsEndpoint: mockBase + '/github/emails',
    },
  })],
}).compile();
const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
configureNestApp(nestApp, env);
await nestApp.init();
await nestApp.listen(0);
const apiBase = await nestApp.getUrl();

try {
  const initRes = await fetch(apiBase + '/api/v1/auth/oauth/github?returnTo=/dashboard', { redirect: 'manual' });
  assert.equal(initRes.status, 302);
  const state = new URL(initRes.headers.get('location')!).searchParams.get('state')!;
  const txCookie = initRes.headers.getSetCookie().find((c) => c.startsWith('ws_oauth_tx='))!.split(';')[0]!;

  const badCb = await fetch(apiBase + '/api/v1/auth/oauth/github/callback?code=c1&state=' + encodeURIComponent(state), {
    redirect: 'manual',
    headers: { Cookie: 'ws_oauth_tx=wrong' },
  });
  assert.ok(badCb.headers.get('location')!.includes('oauth_error=invalid_state'));
  assert.equal(await OAuthStateModel.countDocuments({}), 1);

  const [cb1, cb2] = await Promise.all([
    fetch(apiBase + '/api/v1/auth/oauth/github/callback?code=c1&state=' + encodeURIComponent(state), {
      redirect: 'manual',
      headers: { Cookie: txCookie },
    }),
    fetch(apiBase + '/api/v1/auth/oauth/github/callback?code=c1&state=' + encodeURIComponent(state), {
      redirect: 'manual',
      headers: { Cookie: txCookie },
    }),
  ]);
  const winner = cb1.headers.get('location')!.endsWith('/dashboard') ? cb1 : cb2;
  const loser = winner === cb1 ? cb2 : cb1;
  assert.ok(winner.headers.get('location')!.endsWith('/dashboard'));
  assert.ok(loser.headers.get('location')!.includes('oauth_error=invalid_state'));

  const createdUser = await UserModel.findOne({ email: 'mongo-oauth@example.com' }).exec();
  assert.ok(createdUser);
  assert.equal(createdUser.pendingOAuth, undefined);
  console.log('PASS [Live Standalone MongoDB 8 NestJS OAuth atomic consume & owner-safe pendingOAuth cleanup]');
} finally {
  await nestApp.close();
  mockServer.close();
  await disconnectAllServices();
}
`
    );
    await runCmdAsync(
      'pnpm',
      ['--filter', '@oauth-mongo-it/api', 'exec', 'tsx', 'oauth-live-check.ts'],
      oauthMongoDir,
      {
        MONGODB_URI: oauthMongoUrl,
        NODE_ENV: 'test',
        OAUTH_STATE_SECRET: '0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210',
        GOOGLE_CLIENT_ID: 'g-client-id',
        GOOGLE_CLIENT_SECRET: 'g-client-secret',
        GITHUB_CLIENT_ID: 'gh-client-id',
        GITHUB_CLIENT_SECRET: 'gh-client-secret',
      }
    );

    console.log('\nALL LIVE DOCKER, PLAYWRIGHT, PRODUCTION, & TARBALL VERIFICATION SUITES PASSED!');
  } finally {
    await cleanupContainers();
    await fs.rm(workRoot, { recursive: true, force: true });
  }
}

void main();
