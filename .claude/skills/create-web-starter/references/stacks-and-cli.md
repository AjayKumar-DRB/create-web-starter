# Supported Stacks, CLI Options & Project Structures

## Supported Configuration Matrix

| Dimension                       | Supported Values                       | Non-Interactive Default                | Notes                                                            |
| ------------------------------- | -------------------------------------- | -------------------------------------- | ---------------------------------------------------------------- |
| `--structure`                   | `monorepo`, `separate`                 | `monorepo`                             | pnpm workspace vs standalone `frontend/` + `backend/`            |
| `--frontend`                    | `nextjs`                               | `nextjs`                               | Next.js 16 (App Router, React 19, Tailwind CSS v4)               |
| `-b, --backend`                 | `express`, `nestjs`                    | Required if non-TTY                    | Express 5 or NestJS 11 over shared core services                 |
| `-d, --database`                | `postgres`, `mongodb`, `both`          | Required if non-TTY                    | PostgreSQL (Prisma 7), MongoDB (Mongoose 9), or both             |
| `--primary-db`                  | `postgres`, `mongodb`                  | Required when `database=both`          | Primary DB owns Auth, Users, Sessions, Theme                     |
| `--postgres-port`               | `1..65535`                             | `5432`                                 | Distinct from MongoDB/Redis ports when enabled                   |
| `--mongodb-port`                | `1..65535`                             | `27017`                                | Distinct from Postgres/Redis ports when enabled                  |
| `--redis` / `--no-redis`        | boolean                                | `false` (`true` in interactive prompt) | Non-blocking Redis cache + rate limiter                          |
| `--redis-port`                  | `1..65535`                             | `6379`                                 | Distinct when Redis enabled                                      |
| `--oauth`                       | `none`, `google`, `github`, `both`     | `none`                                 | Opt-in Google OIDC / GitHub OAuth (also accepts `google,github`) |
| `--ai`                          | boolean                                | `false`                                | Opt-in separate AI service + dedicated `ai-redis` (`:6380`)      |
| `--ai-runtime`                  | `typescript`, `python`                 | Required when `--ai`                   | Fastify/BullMQ (Node `^24.15.0 \|\| ^26.8.1`) or FastAPI/Celery  |
| `--ai-providers`                | `openai`, `anthropic`, `google-gemini` | Required when `--ai`                   | Comma-separated list; `--ai-default-provider` picks default      |
| `--ai-vector-db`                | `postgres`, `mongodb`                  | Required when `--ai` + `database=both` | `pgvector` or MongoDB Vector Search                              |
| `--ai-port` / `--ai-redis-port` | `1..65535`                             | `8000` / `6380`                        | Distinct host ports; `ai-redis` uses AOF + `noeviction`          |
| `--install` / `--no-install`    | boolean                                | `false` (`true` in interactive prompt) | Runs `pnpm install` after generation                             |
| `--overwrite`                   | boolean                                | `false`                                | Overwrite non-empty directory (require explicit approval!)       |
| `--dry-run`                     | boolean                                | `false`                                | Preview layers and file paths without writing                    |
| `-h, --help`, `-v, --version`   | flags                                  | —                                      | Inspect CLI usage or installed version                           |

> Do **not** assume or attempt unsupported frameworks (Vue, Angular, Fastify, Django, Rails, Go) or databases (MySQL, SQLite).

## Dual-Database Independence (`--database both`)

When both PostgreSQL and MongoDB are selected:

- `primaryDatabase` (`--primary-db`) exclusively owns core **Authentication**, **Users**, **Sessions**, and **Theme** records.
- The secondary database operates independently for secondary modules (demonstrated by `/api/v1/notes`).
- There are **zero** cross-database foreign keys, joins, synchronization jobs, or distributed transactions.
- A secondary DB outage returns `503 SERVICE_UNAVAILABLE` on secondary routes while primary authentication continues operating (`200`).

## CLI Invocation Syntax

`npm create` requires `--` before generator flags so npm does not consume them:

```bash
# Interactive prompts (asks missing choices, defaults Redis & install to Yes)
npm create web-starter@latest my-app

# Non-interactive via npm create (note the `--` separator)
npm create web-starter@latest my-app -- --structure monorepo -b nestjs -d postgres --redis --no-install

# Non-interactive via npx (passes flags directly)
npx create-web-starter@latest my-app --structure separate -b express -d both --primary-db postgres --redis --no-install

# Preview without writing files
npx create-web-starter@latest my-app -b express -d postgres --no-redis --dry-run
```

## Generated Directory Layouts

### Monorepo (`--structure monorepo`)

Workspace package scope replaces characters outside `[a-z0-9-]` with `-` prefixed by `@` (e.g. `my.app_v1` -> `@my-app-v1/*`):

```text
<project>/
├── apps/
│   ├── web/              # Next.js 16 App Router, src/proxy.ts (CSP nonces), /api/v1/[...path], Playwright
│   └── api/              # Express 5 OR NestJS 11 adapter + seed-admin script
├── packages/
│   ├── validation/       # Shared Zod DTOs & theme schemas
│   ├── config/           # Strict Zod env validation & root .env loader (load-env.mjs)
│   ├── database/         # Active DB/Redis adapters (unselected DB/Redis files omitted)
│   └── core/             # AuthService, ThemeService, NotesService, security helpers
├── infrastructure/
│   ├── compose.mjs       # Directory-independent Docker Compose wrapper (requires real .env)
│   └── docker-compose.yml
├── .env.example
├── package.json
├── pnpm-workspace.yaml   # Includes allowBuilds (esbuild, plus prisma/@prisma/engines when Postgres enabled)
└── vite.config.ts
```

### Separate (`--structure separate`)

`frontend/` and `backend/` are completely independent installable packages with concrete semver versions (zero `workspace:*`, zero `catalog:`, zero root `pnpm-workspace.yaml`):

```text
<project>/
├── frontend/
│   ├── src/
│   │   └── shared/validation/   # Copied Zod DTOs (no @scope/* package imports)
│   ├── .env.example             # Only WEB_PORT, API_INTERNAL_URL, NEXT_PUBLIC_API_BASE, proxy/HSTS flags
│   ├── package.json
│   └── pnpm-workspace.yaml      # Standalone allowBuilds: { esbuild: true } only (no packages: glob)
├── backend/
│   ├── src/
│   │   └── shared/{validation,config,database,core}/
│   ├── prisma/                  # Only when PostgreSQL is selected
│   ├── .env.example             # API_PORT, DB URLs, Redis URL, SESSION_SECRET, auth/CORS settings
│   ├── package.json
│   └── pnpm-workspace.yaml      # Standalone allowBuilds only (no packages: glob)
└── infrastructure/
    ├── compose.mjs              # Reads backend/.env strictly
    └── docker-compose.yml
```
