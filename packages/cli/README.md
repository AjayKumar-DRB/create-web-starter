# create-web-starter

[![npm version](https://img.shields.io/npm/v/create-web-starter)](https://www.npmjs.com/package/create-web-starter)
[![license](https://img.shields.io/npm/l/create-web-starter)](./LICENSE)

**Generate your SaaS foundation. Build your product on top of it.**

Interactive and non-interactive CLI (`v0.2.0`) that scaffolds a modular full-stack TypeScript web application foundation (**Next.js 16**, **Tailwind CSS v4**, **Express 5** or **NestJS 11**, **PostgreSQL** and/or **MongoDB**, optional **Redis**, optional **Google/GitHub OAuth**, optional **TypeScript or Python AI service foundation**, authentication, RBAC, live theme editor, Docker Compose, and **Vite+** testing/linting).

> `create-web-starter` provides your application foundation. Review security, accessibility, privacy, and infrastructure configuration before deploying to production.

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [What It Generates](#what-it-generates)
- [Technology Configuration Matrix](#technology-configuration-matrix)
- [Interactive vs Non-Interactive Usage](#interactive-vs-non-interactive-usage)
- [CLI Options](#cli-options)
- [Monorepo vs Separate](#monorepo-vs-separate)
- [Quick Setup After Generation](#quick-setup-after-generation)
- [Running and Testing the Generated App](#running-and-testing-the-generated-app)
- [AI-Agent Skill](#ai-agent-skill)
- [Troubleshooting](#troubleshooting)
- [Links and License](#links-and-license)

## Quick Start

```bash
npm create web-starter@latest my-app
```

Equivalent `npx` commands:

```bash
npx create-web-starter@latest my-app
# or
npx create-web-starter my-app
```

## Prerequisites

- **Node.js:** `^22.21.0 || ^24.10.0 || ^26.0.0` (e.g. Node `22.21+`, `24.10+`, or `26.0+`). When **TypeScript AI** (`--ai --ai-runtime typescript`) is enabled, Node `^24.15.0 || ^26.8.1` is required for ML-KEM-768 raw-key serialization (scoped to `ai-service/` in Separate mode).
- **Python (optional):** `>=3.12,<3.14` only when `--ai --ai-runtime python` is enabled.
- **pnpm:** `>=11.29.1 <12` (`pnpm@11.29.1`)
- **Docker:** Docker Desktop or Docker Engine (to run local database/Redis containers)

## What It Generates

Every generated project includes only the technologies you select:

- **Frontend (`Next.js 16`):** App Router, React 19, Tailwind CSS v4, SSR zero-flash CSS variables, per-request nonce CSP (`src/proxy.ts` with `force-dynamic` SSR rendering), `/api/v1/[...path]` reverse proxy, `/login`, `/register`, `/dashboard`, and `/settings/appearance` theme editor (`USER` accounts view in read-only preview mode; saving/resetting changes is server-enforced `ADMIN`-only).
- **Backend (`Express 5` or `NestJS 11`):** Mutually exclusive API adapter over shared Zod validation schemas and core services (`/api/v1/health`, `/api/v1/auth/*`, `/api/v1/theme/*`, `/api/v1/notes`), Argon2id password hashing, SHA-256 database-backed opaque session tokens (`ws_session` `HttpOnly` cookie, not JWTs), separate memory-held `X-CSRF-Token` verification on authenticated state changes (including active-session logout), and `Origin`/Fetch Metadata validation.
- **Databases & Cache:** PostgreSQL (`Prisma 7` + `@prisma/adapter-pg`), MongoDB (`Mongoose 9`), or both independently (`primaryDatabase` owns auth/users/sessions/theme; secondary DB handles independent modules like notes), plus optional Redis (`ioredis`).
- **Optional OAuth (`--oauth`):** Opt-in Google OIDC and/or GitHub OAuth 2.0 using `jose` + `tldts` (`S256` PKCE, `OAUTH_STATE_SECRET` 64-hex HKDF + AES-256-GCM sealing, cookie-bound `ws_oauth_tx` atomic single-use state, top-level navigation initiation, explicit linking under `/settings/security`, zero automatic email merging, zero OAuth footprint when disabled).
- **Optional AI Service Foundation (`--ai`):** Opt-in separate AI microservice in **TypeScript** (Fastify 5, LangChain.js/LangGraph.js, BullMQ) or **Python** (FastAPI 0.168.4, LangChain/LangGraph, Celery) sharing an OpenAPI 3.1 contract, dedicated `ai-redis` (`AOF` + `noeviction` on `:6380`), `cws-s2s-v1` HMAC-SHA-256 signing + durable DB replay protection (`ai_op.s2s_replay_nonces`), independent operational (`ai_op`) & vector (`ai_vec`) persistence (`pgvector` or MongoDB Vector Search), ML-KEM-768 BYOK envelope encryption (optional AWS KMS), and isolated migration credentials (`ai-migrate` profile).
- **Tooling & Tests:** **Vite+** (`vp check` for Oxfmt/Oxlint/TypeScript), `Vitest` unit + Supertest contract tests, React Testing Library, and `Playwright` E2E specs.

## Technology Configuration Matrix

| Option         | Choices                                             | Default                 | Notes                                                                                    |
| -------------- | --------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| **Structure**  | `monorepo`, `separate`                              | `monorepo`              | pnpm workspace vs independent `frontend/` + `backend/`                                   |
| **Frontend**   | `nextjs`                                            | `nextjs`                | Next.js 16 + React 19 + Tailwind CSS v4                                                  |
| **Backend**    | `express`, `nestjs`                                 | Prompted                | Unselected framework dependencies are omitted                                            |
| **Database**   | `postgres`, `mongodb`, `both`                       | Prompted                | `primaryDatabase` required when `database=both`                                          |
| **Primary DB** | `postgres`, `mongodb`                               | Matches single DB       | Owns Auth, Users, Sessions, and Theme settings                                           |
| **Redis**      | `--redis`, `--no-redis`                             | Prompted (`Yes` in UI)  | Optional active-theme cache and keyed-HMAC rate limits (per-IP requires a trusted proxy) |
| **OAuth**      | `none`, `google`, `github`, `both`                  | `none`                  | Opt-in Google OIDC / GitHub OAuth (`--oauth`; also accepts `google,github`)              |
| **Host Ports** | `--postgres-port`, `--mongodb-port`, `--redis-port` | `5432`, `27017`, `6379` | Distinct integers `1..65535`; mapped to `127.0.0.1` in Docker                            |

## Interactive vs Non-Interactive Usage

### Interactive Mode

Run without option flags to step through prompts for project name, structure, frontend, backend, database, primary database (when `both`), host ports, Redis, and dependency installation:

```bash
npx create-web-starter
```

### Non-Interactive Mode

When running in scripts or CI, supply all required choices (`--backend`, `--database`, and `--primary-db` when `--database both`). Unspecified optional ports default to `5432`, `27017`, and `6379`.

```bash
# Monorepo with Express + PostgreSQL + Redis
npx create-web-starter my-saas \
  --structure monorepo \
  --backend express \
  --database postgres \
  --redis \
  --install

# Separate frontend/ + backend/ with NestJS + Both DBs (MongoDB primary) + custom ports
npx create-web-starter my-saas \
  --structure separate \
  --backend nestjs \
  --database both \
  --primary-db mongodb \
  --postgres-port 5433 \
  --mongodb-port 27018 \
  --redis \
  --redis-port 6380 \
  --install

# Preview generated files without writing to disk
npx create-web-starter my-saas -b express -d postgres --no-redis --dry-run
```

## CLI Options

| Flag                         | Description                                                   | Values / Default                                           |
| ---------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- |
| `[PROJECTNAME]`              | Target directory & project name (`a-z`, `0-9`, `-`, `_`, `.`) | Prompted                                                   |
| `--structure <structure>`    | Project layout                                                | `monorepo` (default), `separate`                           |
| `--frontend <frontend>`      | Frontend framework                                            | `nextjs`                                                   |
| `-b, --backend <backend>`    | Backend framework                                             | `express`, `nestjs`                                        |
| `-d, --database <database>`  | Database setup                                                | `postgres`, `mongodb`, `both`                              |
| `--primary-db <primary_db>`  | Primary database when `--database both`                       | `postgres`, `mongodb`                                      |
| `--postgres-port <port>`     | PostgreSQL Docker host port                                   | `5432`                                                     |
| `--mongodb-port <port>`      | MongoDB Docker host port                                      | `27017`                                                    |
| `--redis` / `--no-redis`     | Enable or disable Redis integration                           | `false` when omitted non-interactively                     |
| `--redis-port <port>`        | Redis Docker host port                                        | `6379`                                                     |
| `--oauth <providers>`        | Optional Google/GitHub social sign-in                         | `none`, `google`, `github`, `both` (`none` default)        |
| `--ai`                       | Enable optional modular AI service foundation                 | `false` when omitted non-interactively                     |
| `--ai-runtime <runtime>`     | AI service runtime (requires `--ai`)                          | `typescript` (Fastify/BullMQ) or `python` (FastAPI/Celery) |
| `--ai-providers <list>`      | Enabled AI providers (requires `--ai`)                        | Comma-separated `openai`, `anthropic`, `google-gemini`     |
| `--ai-default-provider <p>`  | Default AI provider (must be in `--ai-providers`)             | First entry in `--ai-providers`                            |
| `--ai-vector-db <db>`        | Vector storage backend (required when `--database both`)      | `postgres` (`pgvector`) or `mongodb`                       |
| `--ai-port <port>`           | AI service host port                                          | `8000`                                                     |
| `--ai-redis-port <port>`     | Dedicated AI Redis host port (`AOF` + `noeviction`)           | `6380`                                                     |
| `--install` / `--no-install` | Run `pnpm install` after generation                           | `false` when omitted non-interactively                     |
| `--overwrite`                | Overwrite an existing non-empty directory                     | `false`                                                    |
| `--dry-run`                  | Preview file list without writing files                       | `false`                                                    |
| `-h, --help`                 | Print help message                                            | —                                                          |
| `-v, --version`              | Print installed CLI version                                   | —                                                          |

## Monorepo vs Separate

| Aspect                 | Monorepo (`--structure monorepo`)                                 | Separate (`--structure separate`)                                                        |
| ---------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Root Layout**        | `apps/{web,api}` + `packages/{config,core,database,validation}`   | Standalone `frontend/` + `backend/` (`src/shared/*`)                                     |
| **Package Management** | Single root `pnpm-workspace.yaml` with `catalog:` & `workspace:*` | Independent `package.json` & `pnpm-lock.yaml` per folder (no root `pnpm-workspace.yaml`) |
| **Environment Files**  | Single root `.env` auto-loaded across packages & Prisma           | Split `frontend/.env` (public/proxy) and `backend/.env` (DB/secrets)                     |
| **Docker Compose**     | Root `infrastructure/docker-compose.yml` + `compose.mjs`          | Root `infrastructure/docker-compose.yml` + `compose.mjs` (reads `backend/.env`)          |
| **When to Choose**     | Best for unified PRs, shared tooling, and single-repo CI          | Best when deploying or scaling frontend and backend repositories independently           |

### Generated Directory Structure

```text
# Monorepo (--structure monorepo)
my-app/
├── apps/
│   ├── web/                # Next.js 16 app & Playwright E2E
│   └── api/                # Express 5 or NestJS 11 API + seed-admin script
├── packages/
│   ├── config/             # Zod env validation + workspace .env loader
│   ├── core/               # AuthService, ThemeService, NotesService, security
│   ├── database/           # Prisma / Mongoose / Redis adapters
│   └── validation/         # Shared Zod DTOs & basis theme schema
├── infrastructure/
│   ├── compose.mjs         # Directory-independent Docker Compose wrapper
│   └── docker-compose.yml
├── .env.example
├── package.json
└── pnpm-workspace.yaml

# Separate (--structure separate)
my-app/
├── frontend/
│   ├── src/                # Next.js 16 app + src/shared/validation/
│   ├── .env.example
│   ├── package.json
│   └── pnpm-workspace.yaml # allowBuilds only (no packages: workspace)
├── backend/
│   ├── src/shared/         # validation, config, database, core
│   ├── prisma/             # Present when PostgreSQL is enabled
│   ├── .env.example
│   ├── package.json
│   └── pnpm-workspace.yaml # allowBuilds only (no packages: workspace)
└── infrastructure/
    ├── compose.mjs
    └── docker-compose.yml
```

> Project scope replaces characters outside `[a-z0-9-]` with `-` prefixed by `@` (e.g., project `my-app` produces `@my-app/api`, `@my-app/core`, `@my-app/database`, `@my-app/config`, `@my-app/validation`).

## Quick Setup After Generation

### Monorepo Setup

1. **Copy environment variables:**

   Bash / macOS / Linux:

   ```bash
   cd my-app
   cp .env.example .env
   ```

   Windows PowerShell:

   ```powershell
   cd my-app
   Copy-Item .env.example .env
   ```

2. **Install & build workspace packages** (skip `pnpm install` if you passed `--install`):
   ```bash
   pnpm install
   pnpm build
   ```
3. **Start Docker containers:**
   ```bash
   pnpm infra:up
   # Equivalent directory-independent command:
   node infrastructure/compose.mjs up -d
   ```
4. **Run PostgreSQL migrations** (when PostgreSQL is enabled):
   ```bash
   pnpm db:migrate
   # For production / non-interactive migration deployment:
   pnpm db:deploy
   ```
5. **Seed the initial `ADMIN` user:**
   ```bash
   # Interactive (recommended — password input is masked and never hits shell history)
   pnpm --filter @my-app/api seed:admin --email admin@example.com
   # Or via root script:
   pnpm seed:admin -- --email admin@example.com
   ```
   Non-interactive seeding uses environment variables (`--password` CLI flags are rejected):
   ```bash
   # Bash / macOS / Linux
   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="StrongPassword123!" pnpm --filter @my-app/api seed:admin
   ```
   ```powershell
   # Windows PowerShell
   $env:ADMIN_EMAIL="admin@example.com"; $env:ADMIN_PASSWORD="StrongPassword123!"; pnpm --filter @my-app/api seed:admin
   ```
6. **Start development servers:**
   ```bash
   pnpm dev
   ```
   Web runs at `http://localhost:3000` (proxying `/api/v1/*` to `API_INTERNAL_URL`) and the API health endpoint runs at `http://localhost:4000/api/v1/health`.

### Separate Structure Setup

1. **Copy both environment files:**

   Bash / macOS / Linux:

   ```bash
   cd my-app
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env
   ```

   Windows PowerShell:

   ```powershell
   cd my-app
   Copy-Item backend/.env.example backend/.env
   Copy-Item frontend/.env.example frontend/.env
   ```

2. **Install dependencies independently** (if `--install` was not used):
   ```bash
   pnpm --dir backend install
   pnpm --dir frontend install
   ```
3. **Start Docker containers** (reads `backend/.env`):
   ```bash
   node infrastructure/compose.mjs up -d
   # Or from backend/: pnpm --dir backend infra:up
   ```
4. **Run PostgreSQL migrations & seed admin:**
   ```bash
   pnpm --dir backend db:migrate
   pnpm --dir backend seed:admin --email admin@example.com
   ```
5. **Start backend and frontend in separate terminals:**
   ```bash
   # Terminal 1
   pnpm --dir backend dev

   # Terminal 2
   pnpm --dir frontend dev
   ```

## Running and Testing the Generated App

### Monorepo Commands (Root)

| Command                             | Description                                                         |
| ----------------------------------- | ------------------------------------------------------------------- |
| `pnpm dev`                          | Build workspace libraries (`predev`) and run web + API concurrently |
| `pnpm build`                        | Build all packages and apps in dependency order                     |
| `pnpm check`                        | Run Oxfmt format check, Oxlint, and TypeScript checks (`vp check`)  |
| `pnpm test`                         | Run Vitest unit and Supertest API contract tests                    |
| `pnpm test:e2e`                     | Run Playwright end-to-end tests in `apps/web`                       |
| `pnpm infra:up` / `pnpm infra:down` | Start or stop Docker Compose containers                             |

### Separate Structure Commands

| Task                     | Backend (`backend/`)         | Frontend (`frontend/`)         |
| ------------------------ | ---------------------------- | ------------------------------ |
| Install                  | `pnpm --dir backend install` | `pnpm --dir frontend install`  |
| Dev server               | `pnpm --dir backend dev`     | `pnpm --dir frontend dev`      |
| Build                    | `pnpm --dir backend build`   | `pnpm --dir frontend build`    |
| Format / Lint / Types    | `pnpm --dir backend check`   | `pnpm --dir frontend check`    |
| Unit / Integration tests | `pnpm --dir backend test`    | `pnpm --dir frontend test`     |
| Production server        | `pnpm --dir backend start`   | `pnpm --dir frontend start`    |
| End-to-end tests         | —                            | `pnpm --dir frontend test:e2e` |

## Troubleshooting

- **`Configuration file not found` when running `infra:up` / `compose.mjs`:** `compose.mjs` requires a real `.env` file (root `.env` in Monorepo, `backend/.env` in Separate) and refuses to fall back to `.env.example`. Copy the example file first.
- **Host port conflict (`5432`, `27017`, `6379` already in use):** Docker cannot bind the requested host port because another local database/Redis process is already listening on it. Re-scaffold with `--postgres-port`, `--mongodb-port`, or `--redis-port`, or change `POSTGRES_PORT` / `MONGODB_PORT` / `REDIS_PORT` and the matching port in your `.env` connection URL (`POSTGRES_URL`, `MONGODB_URI`, or `REDIS_URL`), then run `node infrastructure/compose.mjs up -d`.
- **Prisma `P1000` (authentication failed):** The database server rejected the credentials in `POSTGRES_URL`. Confirm that the username, password, and database name match your Postgres container (`POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` in `infrastructure/docker-compose.yml` default to `postgres` / `postgres` / `<project-name>`) or external Postgres instance, and URL-encode any special characters in the password (e.g., `@`, `:`, `/`, `?`, `#`, `%`).
- **Prisma `P1001` (cannot reach database server):** The API or Prisma cannot open a TCP connection to Postgres. Check that the container is running and healthy (`node infrastructure/compose.mjs ps` or `up -d`), and confirm hostname (`localhost` from host commands vs `postgres` inside the Docker network), host/container port, and `POSTGRES_URL`.
- **Prisma `P2021` (`Table ... does not exist`) during `seed:admin`:** Run `pnpm db:migrate` (Monorepo) or `pnpm --dir backend db:migrate` (Separate) before seeding, and verify `POSTGRES_URL` points to the migrated database (`/<project-name>`).
- **Startup fails when `NODE_ENV=production` or using `https://` origins:** Production validation requires `SESSION_SECRET` to be at least **32 characters** and rejects the `.env.example` placeholder, known defaults, and trivial repeated strings. Generate one with `openssl rand -hex 32`.
- **`HTTP 503` on `/api/v1/auth/login`, `/api/v1/auth/register`, or `/api/v1/health`:** In `development`/`test`, an unreachable Redis logs a warning and falls back to bounded in-memory rate limiting. In effective production (`NODE_ENV=production` or `https://` origins), auth login and registration fail closed with `503 SERVICE_UNAVAILABLE` rather than disabling brute-force protection, and `GET /api/v1/health` returns `503` (`status: "degraded"`). Authenticated endpoints backed by the primary database remain operational, and rate limiting resumes automatically when Redis recovers.
- **Cross-site cookies blocked (`SameSite=None`):** Local proxy mode defaults to `AUTH_DEPLOYMENT_MODE=same-origin` with `SameSite=Lax`. When `--oauth` is enabled, only `same-origin` and PSL-validated same-site `cross-origin` deployments (with `API_PUBLIC_URL` set and matching `SameSite=Lax` cookies) are supported—genuinely cross-site deployments are rejected at startup.
- **OAuth startup validation errors (`OAUTH_STATE_SECRET`, `GOOGLE_*`, `GITHUB_*`):** When generated with `--oauth`, set `OAUTH_STATE_SECRET` to 64 hex chars (`openssl rand -hex 32`; PowerShell: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) and replace placeholder provider client IDs/secrets in the backend `.env` (never in `frontend/.env`). Register callback URLs matching `<APP_ORIGIN|API_PUBLIC_URL>/api/v1/auth/oauth/<provider>/callback`.
- **AI service setup & migration isolation (`--ai`):** In Separate mode, copy `ai-service/.env.example -> ai-service/.env` and `ai-service/.env.migrate.example -> ai-service/.env.migrate` (never inject `AI_S2S_KEYS_JSON` into `ai-migrate` or frontend/backend migration vars). Run AI migrations with `node infrastructure/compose.mjs --profile migrate up ai-migrate`. For TypeScript AI, ensure Node `^24.15.0 || ^26.8.1`; for Python AI, use Python `>=3.12,<3.14`.

## AI-Agent Skill

Using **Codex**, **Claude Code**, or **GitHub Copilot** to start a fresh project? Install the reusable [`create-web-starter` Agent Skill](https://github.com/AjayKumar-DRB/create-web-starter/blob/main/skills/create-web-starter/SKILL.md) so the agent validates supported stacks, requests approval before running installs/Docker/migrations, and follows generated Monorepo vs. Separate workflows:

```bash
npx skills add AjayKumar-DRB/create-web-starter --skill create-web-starter
```

See the [Agent Skill documentation and prompt test suite](https://github.com/AjayKumar-DRB/create-web-starter/tree/main/skills/create-web-starter) on GitHub.

## Links and License

- **Repository:** [github.com/AjayKumar-DRB/create-web-starter](https://github.com/AjayKumar-DRB/create-web-starter)
- **Bug Reports:** [GitHub Issues](https://github.com/AjayKumar-DRB/create-web-starter/issues)
- **Questions & Ideas:** [GitHub Discussions](https://github.com/AjayKumar-DRB/create-web-starter/discussions)
- **Security Advisories:** [Report a vulnerability privately](https://github.com/AjayKumar-DRB/create-web-starter/security/advisories/new)
- **License:** [MIT](./LICENSE) — Copyright (c) 2026 Ajay Kumar
