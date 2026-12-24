import type { GeneratorConfig } from '@web-starter/schemas';

export function buildGeneratedReadme(config: GeneratorConfig): string {
  const {
    projectName,
    projectScope,
    structure,
    backend,
    primaryDatabase,
    secondaryDatabase,
    hasPostgres,
    hasMongodb,
    postgresPort,
    mongodbPort,
    redis,
    redisPort,
    aiEnabled,
    aiRuntime,
    aiProviders,
    aiDefaultProvider,
    aiOperationalDatabase,
    aiVectorDatabase,
    aiPort,
    aiRedisPort,
    oauthProviders,
    hasOAuth,
    hasGoogleOAuth,
    hasGithubOAuth,
  } = config;

  const isSeparate = structure === 'separate';
  const backendLabel = backend === 'nestjs' ? 'NestJS 11' : 'Express 5';
  const dbSummary =
    secondaryDatabase !== null
      ? `${primaryDatabase} (primary: Auth & Theme) + ${secondaryDatabase} (secondary: isolated module)`
      : primaryDatabase;

  const lines: string[] = [
    `# ${projectName}`,
    '',
    'Full-stack application scaffolded by **create-web-starter**.',
    '',
    '## Architecture & Stack',
    '',
    `- **Structure:** ${isSeparate ? 'Separate standalone projects (`frontend/` + `backend/`)' : 'pnpm workspace monorepo (`apps/web`, `apps/api`, `packages/*`)'}`,
    '- **Frontend:** Next.js 16 (App Router, React 19, Turbopack) + Tailwind CSS v4 (Basis v1.0 theme editor)',
    `- **Backend:** ${backendLabel} (TypeScript)`,
    `- **Databases:** ${dbSummary}`,
    `- **Redis:** ${redis ? `enabled (port \`${redisPort}\`)` : 'disabled (in-memory rate limit fallback)'}`,
    ...(aiEnabled
      ? [
          `- **AI Service:** ${aiRuntime === 'python' ? 'Python (FastAPI + LangChain/LangGraph + Celery)' : 'TypeScript (Fastify 5 + LangChain.js/LangGraph.js + BullMQ)'} on port \`${aiPort}\``,
          `- **AI Providers:** ${aiProviders.join(', ')} (default: \`${aiDefaultProvider}\`)`,
          `- **AI Persistence:** operational \`${aiOperationalDatabase}\` (\`ai_op\`), vector \`${aiVectorDatabase}\` (\`ai_vec\`)`,
          `- **Dedicated AI Redis:** enabled unconditionally (host \`redis://127.0.0.1:${aiRedisPort}\` / Compose \`redis://ai-redis:6379\`, AOF + \`noeviction\`)`,
        ]
      : []),
    ...(hasOAuth
      ? [
          `- **Social Sign-In:** ${oauthProviders
            .map((p) => (p === 'google' ? 'Google (OIDC + PKCE)' : 'GitHub (OAuth 2.0 + PKCE)'))
            .join(', ')}`,
        ]
      : []),
    '- **Tooling:** Vite+ (`vp check`, `vp test`, `vp run`)',
    aiEnabled && aiRuntime === 'typescript' && !isSeparate
      ? '- **Runtime Policy:** Node.js `^24.15.0 || ^26.8.1` (`.node-version`: `24.24.0`, required for ML-KEM-768 raw-key serialization), `pnpm@11.29.1`'
      : '- **Runtime Policy:** Node.js `^22.21.0 || ^24.10.0 || ^26.0.0` (`.node-version`: `24.24.0`), `pnpm@11.29.1`',
    '',
    '### Monorepo vs Separate Structure',
    '',
    isSeparate
      ? 'This project uses the **Separate (`separate`)** layout: `frontend/` and `backend/` each own an independent `package.json`, `pnpm-lock.yaml`, toolchain config, and `.env` file with zero shared workspace dependencies. Ideal when deploying or scaling frontend and backend repositories/services independently.'
      : 'This project uses the **Monorepo (`monorepo`)** layout: shared contracts, config, database clients, and core services live in `packages/*` with unified root scripts and a single root `.env`. Ideal for rapid synchronized full-stack development.',
    '',
    '## Quick Start',
    '',
  ];

  if (isSeparate) {
    lines.push(
      '### 1. Configure Environment Files',
      '',
      'Copy the example files (never commit real `.env` files to Git):',
      '',
      '```bash',
      '# Bash / macOS / Linux',
      'cp backend/.env.example backend/.env',
      'cp frontend/.env.example frontend/.env',
      '```',
      '',
      '```powershell',
      '# Windows PowerShell',
      'Copy-Item backend/.env.example backend/.env',
      'Copy-Item frontend/.env.example frontend/.env',
      '```',
      '',
      '> **Security:** Before running with `NODE_ENV=production`, replace `SESSION_SECRET` in `backend/.env` with at least 32 cryptographically random bytes. Placeholder values are rejected in production.',
      '',
      '### 2. Install Dependencies (Independent Projects)',
      '',
      '```bash',
      'pnpm --dir backend install',
      'pnpm --dir frontend install',
      '```',
      '',
      '### 3. Start Infrastructure Containers',
      '',
      '```bash',
      '# Works from project root, backend/, or any directory (reads backend/.env):',
      'node infrastructure/compose.mjs up -d',
      '# Or from backend/: pnpm infra:up',
      '```',
      ''
    );

    if (hasPostgres) {
      lines.push(
        '### 4. Run PostgreSQL Migrations',
        '',
        '```bash',
        'pnpm --dir backend db:migrate',
        '```',
        ''
      );
    }

    lines.push(
      `### ${hasPostgres ? '5' : '4'}. Seed Initial Administrator Account`,
      '',
      'Interactive (recommended — password prompt is hidden and never saved in shell history):',
      '',
      '```bash',
      'pnpm --dir backend seed:admin --email admin@example.com',
      '```',
      '',
      'Non-interactive automation (via environment variables):',
      '',
      '```bash',
      '# Bash / macOS / Linux',
      'ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="StrongPassword123!" pnpm --dir backend seed:admin',
      '```',
      '',
      '```powershell',
      '# Windows PowerShell',
      '$env:ADMIN_EMAIL="admin@example.com"; $env:ADMIN_PASSWORD="StrongPassword123!"; pnpm --dir backend seed:admin',
      '```',
      '',
      `### ${hasPostgres ? '6' : '5'}. Run Backend and Frontend`,
      '',
      'Start the backend API (`http://localhost:4000`) and frontend (`http://localhost:3000`) in separate terminals:',
      '',
      '```bash',
      '# Terminal 1 (Backend API)',
      'pnpm --dir backend dev',
      '',
      '# Terminal 2 (Frontend Next.js)',
      'pnpm --dir frontend dev',
      '```',
      '',
      'Frontend `/api/v1/*` requests proxy automatically to `API_INTERNAL_URL` configured in `frontend/.env` (default `http://127.0.0.1:4000`).',
      ''
    );
  } else {
    lines.push(
      '### 1. Configure Environment',
      '',
      '```bash',
      '# Bash / macOS / Linux',
      'cp .env.example .env',
      '```',
      '',
      '```powershell',
      '# Windows PowerShell',
      'Copy-Item .env.example .env',
      '```',
      '',
      '> **Security:** Before deploying with `NODE_ENV=production`, replace `SESSION_SECRET` in `.env` with at least 32 cryptographically random bytes. Placeholder and default secrets are rejected in production.',
      '',
      '### 2. Install & Build Shared Packages',
      '',
      '```bash',
      'pnpm install',
      'pnpm build',
      '```',
      '',
      `> Workspace commands (\`pnpm dev\`, \`seed:admin\`, \`pnpm db:migrate\`) automatically load root \`.env\` via \`${projectScope}/config\` and pre-build internal workspace packages when needed.`,
      '',
      '### 3. Start Infrastructure Containers',
      '',
      '```bash',
      'pnpm infra:up',
      '# Equivalent directory-independent runner:',
      'node infrastructure/compose.mjs up -d',
      '```',
      ''
    );

    if (hasPostgres) {
      lines.push('### 4. Run PostgreSQL Migrations', '', '```bash', 'pnpm db:migrate', '```', '');
    }

    lines.push(
      `### ${hasPostgres ? '5' : '4'}. Seed Initial Administrator Account`,
      '',
      'Interactive (recommended — hidden password prompt, never stored in shell history):',
      '',
      '```bash',
      `pnpm --filter ${projectScope}/api seed:admin --email admin@example.com`,
      '```',
      '',
      'Non-interactive automation:',
      '',
      '```bash',
      '# Bash / macOS / Linux',
      `ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="StrongPassword123!" pnpm --filter ${projectScope}/api seed:admin`,
      '```',
      '',
      '```powershell',
      '# Windows PowerShell',
      `$env:ADMIN_EMAIL="admin@example.com"; $env:ADMIN_PASSWORD="StrongPassword123!"; pnpm --filter ${projectScope}/api seed:admin`,
      '```',
      '',
      `### ${hasPostgres ? '6' : '5'}. Start Development Servers`,
      '',
      '```bash',
      'pnpm dev',
      '```',
      '',
      '- **Web:** http://localhost:3000 (proxying `/api/v1/*` to `API_INTERNAL_URL`)',
      '- **API Health:** http://localhost:4000/api/v1/health',
      ''
    );
  }

  lines.push('## Database & Redis Host Ports vs Container Ports', '');
  lines.push(
    '- Host-side connection URLs use the configured host ports (`localhost:<HOST_PORT>`).'
  );
  if (hasPostgres) {
    lines.push(
      `- **PostgreSQL:** Host port \`POSTGRES_PORT=${postgresPort}\` maps to container port \`5432\` (database: \`${projectName}\`). Container-to-container URL inside Docker network: \`postgresql://postgres:postgres@postgres:5432/${projectName}?schema=public\`.`
    );
  }
  if (hasMongodb) {
    lines.push(
      `- **MongoDB:** Host port \`MONGODB_PORT=${mongodbPort}\` maps to container port \`27017\`. Container-to-container URI inside Docker network: \`mongodb://mongodb:27017/${projectName}\`.`
    );
  }
  if (redis) {
    lines.push(
      `- **Redis:** Host port \`REDIS_PORT=${redisPort}\` maps to container port \`6379\`. Container-to-container URL inside Docker network: \`redis://redis:6379\`.`
    );
  }
  lines.push(
    '- If a local service already binds a default port on your machine, update both `<SERVICE>_PORT` and the corresponding connection URL port in `.env` (or `backend/.env` in Separate mode) and restart infrastructure via `compose.mjs`.',
    '',
    '## Development, Checks, Tests & Production',
    ''
  );

  if (isSeparate) {
    lines.push(
      '| Task | Backend (`backend/`) | Frontend (`frontend/`) |',
      '| --- | --- | --- |',
      '| Install | `pnpm --dir backend install` | `pnpm --dir frontend install` |',
      '| Dev server | `pnpm --dir backend dev` | `pnpm --dir frontend dev` |',
      '| Build | `pnpm --dir backend build` | `pnpm --dir frontend build` |',
      '| Format/Lint/Types | `pnpm --dir backend check` | `pnpm --dir frontend check` |',
      '| Unit/Integration tests | `pnpm --dir backend test` | `pnpm --dir frontend test` |',
      '| Start production | `pnpm --dir backend start` | `pnpm --dir frontend start` |',
      '| E2E tests | — | `pnpm --dir frontend test:e2e` |',
      ''
    );
  } else {
    lines.push(
      '- `pnpm build` — Build all packages and apps in dependency order (`vp run -r build`).',
      '- `pnpm dev` — Ensure workspace packages are built and start Web + API concurrently.',
      '- `pnpm check` — Run Oxfmt formatting checks, Oxlint, and TypeScript checks (`vp check`).',
      '- `pnpm test` — Run Vitest unit & Supertest contract suites (`vp run -r test`).',
      `- \`pnpm test:e2e\` — Run Playwright E2E tests in \`apps/web\`.`,
      '- `pnpm infra:up` / `pnpm infra:down` — Manage local Docker containers using root `.env`.',
      ''
    );
  }

  lines.push('## Security & Architecture Notes', '');

  if (hasOAuth) {
    const envTarget = isSeparate ? 'backend/.env' : '.env';
    lines.push(
      '### Social Sign-In (Google & GitHub OAuth)',
      '',
      '> This generator configures **Google and GitHub social sign-in** (not enterprise SAML/SCIM) for newly generated applications. Complete or cancel an active OAuth sign-in or linking flow before starting another in the same browser (`ws_oauth_tx` tracks one active transaction per browser).',
      '',
      `1. **Generate \`OAUTH_STATE_SECRET\`** (64 hex chars / 32 random bytes, independent of \`SESSION_SECRET\`) in \`${envTarget}\`:`,
      '   ```bash',
      '   openssl rand -hex 32',
      '   # Cross-platform / Windows alternative:',
      `   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`,
      '   ```',
      '   All backend instances behind a load balancer must share the exact same `OAUTH_STATE_SECRET`. Rotating it invalidates only in-flight OAuth transactions (max 10-minute window) without affecting existing `ws_session` cookies.'
    );
    if (hasGoogleOAuth) {
      lines.push(
        '2. **Google OAuth 2.0 Client ID (Google Cloud Console):**',
        '   - Create an **OAuth 2.0 Client ID** of type **Web application**.',
        '   - Configure the OAuth consent screen with scopes `openid`, `email`, and `profile`.',
        '   - Add Authorized JavaScript origin: `http://localhost:3000` (or your `APP_ORIGIN`).',
        '   - Add Authorized redirect URI: `http://localhost:3000/api/v1/auth/oauth/google/callback` (or `${API_PUBLIC_URL}/api/v1/auth/oauth/google/callback` in same-site cross-origin mode).',
        `   - Set \`GOOGLE_CLIENT_ID\` and \`GOOGLE_CLIENT_SECRET\` in \`${envTarget}\`. Optional \`GOOGLE_ALLOWED_AUDIENCES\` defaults to empty (only \`GOOGLE_CLIENT_ID\` is accepted in \`aud\`).`
      );
    }
    if (hasGithubOAuth) {
      lines.push(
        `${hasGoogleOAuth ? '3' : '2'}. **GitHub OAuth App (GitHub Developer Settings):**`,
        '   - Register a new **OAuth App**.',
        '   - Set Homepage URL: `http://localhost:3000` (or your `APP_ORIGIN`).',
        '   - Set Authorization callback URL: `http://localhost:3000/api/v1/auth/oauth/github/callback` (or `${API_PUBLIC_URL}/api/v1/auth/oauth/github/callback` in same-site cross-origin mode).',
        `   - Generate a client secret and set \`GITHUB_CLIENT_ID\` and \`GITHUB_CLIENT_SECRET\` in \`${envTarget}\`.`
      );
    }
    lines.push(
      '',
      '- **Deployment & Cookie Rules:** Supports **same-origin** (`/api` proxy) and **same-site cross-origin** (matching scheme and PSL registrable domain, e.g., `https://app.example.com` + `https://api.example.com`, with `NEXT_PUBLIC_API_BASE=https://api.example.com/api`). Cross-site OAuth deployments are rejected at startup. Leave `COOKIE_DOMAIN` blank for host-only cookies; if set, it must be a valid parent domain shared by frontend and API hosts.',
      '- **Explicit Linking Only:** Existing password-based or `ADMIN` accounts are never automatically merged by matching email. Sign in with your existing method and link providers explicitly from `/settings/security`.',
      '- **Secrets Isolation:** Never place `OAUTH_STATE_SECRET`, `GOOGLE_CLIENT_SECRET`, or `GITHUB_CLIENT_SECRET` in `frontend/.env` or client bundles.',
      ''
    );
  }

  lines.push(
    '- Passwords hashed with Argon2id (`@node-rs/argon2`); opaque 256-bit sessions stored as SHA-256 hashes directly verified against `' +
      `${primaryDatabase}\` (no stale session cache).`,
    '- Rate-limit identifiers use keyed HMAC-SHA-256 (`RATE_LIMIT_HMAC_SECRET` or derived from `SESSION_SECRET`) so raw emails/IPs are never exposed in Redis keys.',
    "- Production or HTTPS startup fails fast if `SESSION_SECRET` is missing, placeholder-valued, trivial, or under 32 characters (`openssl rand -hex 32` or `node -e \"console.log(require('node:crypto').randomBytes(32).toString('hex'))\"`).",
    hasOAuth
      ? '- Cookies use `HttpOnly`, `SameSite=Lax` (both `same-origin` proxy and PSL-validated same-site `cross-origin` modes, with `Secure` in HTTPS/production), strict `Origin` + Fetch Metadata checks, and constant-time session-bound `X-CSRF-Token` verification on all authenticated mutations (including logout).'
      : '- Cookies use `HttpOnly`, `SameSite=Lax` (`same-origin` proxy) or `SameSite=None; Secure` (`cross-origin`), with strict `Origin` + Fetch Metadata checks and constant-time session-bound `X-CSRF-Token` verification on all authenticated mutations (including logout) in both modes.',
    '- **Trusted Ingress & Proxy Boundaries:** Local dev (`TRUST_PROXY=false`, `TRUST_PROXY_EDGE_HEADERS=false`) strips forwarded headers and uses account-scoped throttling rather than per-IP buckets because `127.0.0.1` cannot distinguish remote clients. For production per-IP rate limiting, place an ingress (Nginx/Caddy/ALB) that overwrites client IP headers, restrict direct access to the API port (or set a 32+ char `TRUSTED_PROXY_SECRET`), and configure matching `TRUST_PROXY` hops + `TRUST_PROXY_EDGE_HEADERS=true` (`same-origin`).',
    '- **HTTP Security Headers & CSP:** Frontend uses per-request nonce CSP (`src/proxy.ts`), requiring dynamic SSR rendering (`force-dynamic`) rather than static CDN caching; backend uses Helmet (`no-store` on `/api/v1/auth/*`, `/notes`, `/health`). Production HTTPS emits `Strict-Transport-Security: max-age=31536000` (`HSTS_INCLUDE_SUBDOMAINS=true` opt-in).',
    '- **Docker Loopback Binding:** Compose binds DB/Redis ports to `127.0.0.1` by default so unauthenticated dev MongoDB/Redis containers are not exposed on LAN/public interfaces. Enable database/Redis authentication and TLS before exposing services beyond loopback.',
    '- Public `/register` always assigns role `USER`; protected `(app)` cookie redirect is UX-only (DB validation remains authoritative); promote/seed `ADMIN` exclusively via `seed:admin`.',
    '- Visit `/settings/appearance` signed in as `ADMIN` to customize the Basis v1.0 design system live without flash on SSR.',
    ''
  );

  return lines.join('\n');
}
