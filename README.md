# create-web-starter

[![npm version](https://img.shields.io/npm/v/create-web-starter)](https://www.npmjs.com/package/create-web-starter)
[![license](https://img.shields.io/npm/l/create-web-starter)](./LICENSE)
[![CI](https://github.com/AjayKumar-DRB/create-web-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/AjayKumar-DRB/create-web-starter/actions/workflows/ci.yml)

**Generate your SaaS foundation. Build your product on top of it.**

`create-web-starter` scaffolds a modular, full-stack TypeScript web application foundation via an interactive or flag-driven CLI. It eliminates days of repetitive setup—authentication, database connections, environment validation, API contracts, theme configuration, testing harnesses, and Docker development services—so human engineers and AI coding agents can move straight to product features.

> `create-web-starter` builds a clean architectural foundation. Product-specific business logic, billing, multi-tenancy, and deployment hardening remain yours to implement and review.

For the full day-to-day CLI operational manual and troubleshooting guide, see the [npm package README](./packages/cli/README.md).

## Quick Start

```bash
npm create web-starter@latest my-app
```

Equivalent `npx` usage:

```bash
npx create-web-starter@latest my-app
# or
npx create-web-starter my-app
```

## Terminal Demonstration

<!-- Add a recorded terminal screencast/GIF showing interactive prompt selection, pnpm install, and pnpm dev startup. -->

**1. Preview files without writing to disk (`--dry-run`):**

```bash
npx create-web-starter my-saas-app -b express -d postgres --no-redis --dry-run
```

```text
Dry run preview for my-saas-app:
Layers: base/workspace, base/nextjs, backend/core, backend/express, database/postgres, features/auth, features/theme-editor
Files (97):
  + .env.example
  + .gitignore
  + .node-version
  + .npmrc
  + README.md
  + apps/api/package.json
  + apps/api/src/app.ts
  + ...
```

_(Active layers and generated file counts vary with your chosen structure, backend, databases, and Redis options.)_

**2. Scaffold and install dependencies (`--install`):**

```bash
npx create-web-starter my-saas-app -b express -d postgres --no-redis --install
```

```text
Scaffolded my-saas-app (97 files)
```

Then configure `.env`, start Docker containers (`pnpm infra:up`), run PostgreSQL migrations (`pnpm db:migrate`), seed an admin user, and launch development (`pnpm dev`). Interactive mode (running `npx create-web-starter` without required flags) walks through each option and prints structure-specific next steps on completion.

## Features

- **Interactive & Scriptable CLI:** Built with `citty` + `@clack/prompts`, supporting `--dry-run`, `--overwrite`, `--install`/`--no-install`, and duplicate host port checks.
- **Next.js 16 Frontend:** App Router, React 19, Tailwind CSS v4, SSR zero-flash CSS tokens, and a built-in `/api/v1/[...path]` proxy.
- **Interchangeable Express 5 or NestJS 11 Backends:** Equivalent HTTP endpoints and Zod validation contracts backed by a single `@<project>/core` application layer (no unselected framework dependencies included).
- **PostgreSQL, MongoDB, or Both Independently:** Prisma 7 (`@prisma/adapter-pg`) and Mongoose 9 with clean repository adapters, zero cross-database foreign keys/joins, and secondary DB outage isolation (`503`).
- **Optional Redis (`ioredis`):** Non-blocking startup caching and auth rate limiting, with bounded development fallback and fail-closed production auth throttling.
- **Monorepo or Separate Folders:** Choose a unified pnpm workspace or completely independent `frontend/` and `backend/` projects with concrete dependency versions and per-app lockfiles.
- **Authentication, RBAC & Live Theme Editor:** Prebuilt `/login`, `/register`, `/dashboard`, and `/settings/appearance` (read-only preview for `USER`; server-enforced `ADMIN`-only persistence, with automatic `#000000`/`#ffffff` foreground contrast selection on themed accent/status fills).
- **Optional Google & GitHub OAuth / OIDC (`--oauth`):** Opt-in social sign-in using `jose`, `tldts`, `S256` PKCE, HKDF + AES-256-GCM sealed verifiers (`OAUTH_STATE_SECRET`), cookie-bound atomic state consumption (`ws_oauth_tx`), explicit account linking (`/settings/security`), and zero OAuth dependencies/files when omitted (`--oauth none`).
- **Optional Modular AI Foundation (`--ai`):** Opt-in separate AI microservice in **TypeScript** (Fastify 5, LangChain.js/LangGraph.js, BullMQ; Node `^24.15.0 || ^26.8.1`) or **Python** (FastAPI 0.168.4, LangChain/LangGraph, Celery; Python `>=3.12,<3.14`) sharing a versioned OpenAPI 3.1 contract, dedicated `ai-redis` (`AOF` + `noeviction` on `:6380`), durable `cws-s2s-v1` HMAC-SHA-256 signing + replay protection, independent operational (`ai_op`) & vector (`ai_vec`) persistence (`pgvector` or MongoDB Vector Search), and post-quantum ML-KEM-768 BYOK envelope encryption with optional AWS KMS adapter.
- **Local Docker Infrastructure:** Parameterized `127.0.0.1`-bound PostgreSQL, MongoDB, and Redis containers orchestrated from any working directory via `infrastructure/compose.mjs`.
- **Unified Tooling & Testing:** Node `22`/`24`/`26` compatible setup with `pnpm`, **Vite+** (`Oxfmt`, `Oxlint`, typecheck, `Vitest`), Supertest API contract tests, React Testing Library, and Playwright E2E tests.

## Supported Configuration Matrix

| Dimension      | Supported Options                                 | Notes                                                                                    |
| -------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Structure**  | `monorepo` (default), `separate`                  | `pnpm` workspace vs independent `frontend/` + `backend/`                                 |
| **Frontend**   | `nextjs`                                          | Next.js 16, React 19, Tailwind CSS v4                                                    |
| **Backend**    | `express`, `nestjs`                               | Mutually exclusive adapters over shared core logic                                       |
| **Database**   | `postgres`, `mongodb`, `both`                     | Prisma 7 for PostgreSQL; Mongoose 9 for MongoDB                                          |
| **Primary DB** | `postgres`, `mongodb`                             | Required when `database=both`; default matches single DB                                 |
| **Redis**      | `--redis`, `--no-redis`                           | Optional caching + sliding-window auth rate limiting                                     |
| **OAuth**      | `none`, `google`, `github`, `both`                | Opt-in Google OIDC / GitHub OAuth (`--oauth`, default `none`)                            |
| **AI Service** | `--ai`, `--ai-runtime` (`typescript` \| `python`) | Opt-in separate AI service with dedicated `ai-redis`, OpenAI/Anthropic/Gemini BYOK & RAG |

**Dual-Database Ownership (`--database both`):** `primaryDatabase` strictly owns core `Auth`, `Users`, `Sessions`, and `Theme` storage. The other database is exposed independently for secondary modules (demonstrated by `/api/v1/notes`) with no cross-database foreign keys, joins, synchronization, or distributed transactions—keeping primary auth operational (`200`) if the secondary database is down (`503`).

## Generated Application Architecture

Both structures generate only the selected integrations and wire API contracts cleanly through Next.js `/api/v1/*`:

### Monorepo Layout (`--structure monorepo`)

```text
my-app/
├── apps/
│   ├── web/              # Next.js 16 App Router, proxy.ts (CSP), /api/v1/[...path], Playwright E2E
│   └── api/              # Express 5 or NestJS 11 adapter, routes/controllers, seed:admin CLI
├── packages/
│   ├── validation/       # Shared Zod DTOs & schemas (@<scope>/validation)
│   ├── config/           # Strict Zod env & root .env loader (@<scope>/config)
│   ├── database/         # Prisma/Mongoose/Redis clients & repos (@<scope>/database)
│   └── core/             # Framework-agnostic services & security helpers (@<scope>/core)
├── infrastructure/
│   ├── docker-compose.yml
│   └── compose.mjs
├── .env.example
├── package.json
├── pnpm-workspace.yaml   # Catalog + minimal allowBuilds (pnpm v11 strictDepBuilds)
└── vite.config.ts
```

### Separate Layout (`--structure separate`)

```text
my-app/
├── frontend/
│   ├── src/              # Next.js 16 app + copied src/shared/validation/
│   ├── .env.example      # Public & proxy URLs only (no backend DB/session secrets)
│   ├── package.json      # Standalone concrete semver deps (zero workspace:/catalog:)
│   └── pnpm-workspace.yaml # Standalone allowBuilds only (no packages: glob)
├── backend/
│   ├── src/shared/       # Direct validation, config, database, and core modules
│   ├── prisma/           # Generated when PostgreSQL is selected
│   ├── .env.example      # DB, Redis & SESSION_SECRET config
│   ├── package.json      # Standalone concrete semver deps + hidden seed:admin prompt
│   └── pnpm-workspace.yaml # Standalone allowBuilds only (no packages: glob)
└── infrastructure/
    ├── docker-compose.yml
    └── compose.mjs
```

> Project package scope replaces characters outside `[a-z0-9-]` with `-` (e.g., `my.app_v1` resolves workspace packages to `@my-app-v1/*`).

## Authentication and Security

- **Opaque Database-Backed Sessions (Not JWTs):** Passwords hash with `@node-rs/argon2` (`Argon2id`), with lazy dummy verification for unknown emails (and passwordless OAuth accounts). Login and registration issue 256-bit base64url session tokens stored only as `SHA-256` hashes in PostgreSQL or MongoDB and delivered via `ws_session` (`HttpOnly` cookie; `SameSite=Lax` in `same-origin` mode and in same-site cross-origin OAuth deployments).
- **Optional Social Sign-In Security (`--oauth`):** Supports same-origin and PSL-validated same-site cross-origin deployments only (genuinely cross-site OAuth configs are rejected). PKCE `code_verifier` values are sealed with AES-256-GCM via HKDF-SHA-256 over a dedicated 64-hex `OAUTH_STATE_SECRET`; `state`, `nonce`, and `ws_oauth_tx` are stored only as `SHA-256` hashes and bound atomically before single-use consumption. Google ID tokens verify `RS256` JWKS (`redirect: 'error'`), `iss`, `exp`, `aud`/`GOOGLE_ALLOWED_AUDIENCES`, `azp`, `nonce`, `sub`, and `email_verified`; GitHub uses `S256` PKCE, immutable numeric `id`, and primary verified email. Automatic email linking is disabled—users link/unlink explicitly under `/settings/security` with anti-lockout protection.
- **Database-Authoritative RBAC:** Every authenticated request verifies session validity, expiration, user existence, and `ADMIN`/`USER` role directly against the primary database (Redis never caches session validity). Theme persistence (`PATCH /api/v1/theme`, `POST /api/v1/theme/reset`) is server-enforced `ADMIN`-only, while `USER` accounts can open `/settings/appearance` in read-only preview mode.
- **Origin, Fetch Metadata & CSRF Tokens:** Separate from session cookies, login/register/`/auth/me` return a 256-bit hex `csrfToken` held in React memory and sent via `X-CSRF-Token`. State-changing requests enforce `Origin` (or `Referer`) matching `CORS_ORIGIN`/`APP_ORIGIN` plus `Sec-Fetch-Site` checks (`same-origin` required in `same-origin` mode; `cross-site` blocked without a trusted `Origin` in `cross-origin` mode), and every authenticated state-changing request (including active-session logout) enforces constant-time `X-CSRF-Token` validation.
- **Rate Limiting & Proxy Boundaries:** Rate-limit keys use domain-separated `HMAC-SHA-256` (`RATE_LIMIT_HMAC_SECRET` or `SESSION_SECRET`). By default (`TRUST_PROXY=false`, `TRUST_PROXY_EDGE_HEADERS=false`), `/api/v1/[...path]` rejects traversal (`400`) and strips `X-Forwarded-*` headers, falling back to account-scoped HMAC throttles rather than unreliable `127.0.0.1` IP buckets; per-IP throttling requires a trusted edge proxy setting client IP headers with matching `TRUST_PROXY` hops and optional `TRUSTED_PROXY_SECRET`.
- **Redis Failure Behavior:** Redis never blocks API startup. In `development`/`test`, rate limiting falls back to a bounded in-memory limiter with structured warnings. In effective production (`NODE_ENV=production` or `https://` origins), `POST /api/v1/auth/login` and `POST /api/v1/auth/register` fail closed with **HTTP 503**, `GET /api/v1/health` returns **HTTP 503** (`status: "degraded"`), existing sessions stay valid, and normal Redis throttling resumes upon reconnect.
- **Headers, Nonce CSP & Env Validation:** Next.js `src/proxy.ts` generates per-request script nonces (`script-src 'self' 'nonce-...' 'strict-dynamic'`; `style-src 'self' 'unsafe-inline'` for runtime framework styles), which pairs with `force-dynamic` SSR rendering (trading static HTML CDN caching for per-request CSP isolation while excluding static assets and prefetches). Backends add `helmet` and `no-store` headers on auth/notes/health; HTTPS production emits HSTS (`HSTS_INCLUDE_SUBDOMAINS=true` opt-in) and rejects missing, placeholder, trivial, or `<32`-character `SESSION_SECRET` values; Docker binds DB/Redis ports to `127.0.0.1`.
- **Optional AI Foundation Security (`--ai`):** Browsers talk exclusively to Express/NestJS (`ws_session` + `X-CSRF-Token` + personal-workspace ownership `ws_user_<id>`, no global `ADMIN` bypass). Internal `/v1/*` AI endpoints authenticate via `cws-s2s-v1` HMAC-SHA-256 over exact raw HTTP/1.1 origin-form bytes with durable `ai_op.s2s_replay_nonces` replay rejection (DB outage fails closed `503`), split permissions (`ai.credentials.manage`, `ai.data.delete`), dedicated `ai-redis` (`AOF` + `noeviction`), ML-KEM-768 + AES-256-GCM BYOK envelopes (with authoritative DB `credential_version` checks and tombstones), and isolated runtime vs migration DB credentials (`ai-migrate` profile / `ai-service/.env.migrate.example`).

> Generated security controls establish a strong baseline, not an automatic certification for every workload. Perform application-specific threat modeling, accessibility audits, and infrastructure hardening before going live.

## Development Lifecycle

`create-web-starter` fits right after you choose your architecture and infrastructure stack, and right before writing product domain modules:

1. Lock in requirements and stack (`monorepo` vs `separate`, `express` vs `nestjs`, `postgres`/`mongodb`/`both`, `redis`).
2. Generate the verified baseline once instead of re-building auth, CSRF, env validation, and Docker plumbing.
3. Build domain schemas, API routes/modules, and UI features cleanly on top—whether engineered manually or with AI coding tools.

## Prerequisites and Setup

- **CLI Version:** `0.2.0`
- **Node.js:** `^22.21.0 || ^24.10.0 || ^26.0.0` (tested in CI on `22.24.0`, `24.24.0`, `26.15.0`). **TypeScript AI** (`--ai --ai-runtime typescript`) requires `^24.15.0 || ^26.8.1` for ML-KEM-768 raw-key serialization (scoped to `ai-service/` in Separate mode).
- **Python (optional):** `>=3.12,<3.14` when `--ai --ai-runtime python` is enabled.
- **pnpm:** `>=11.29.1 <12` (`pnpm@11.29.1`)
- **Docker:** Docker Desktop or Docker Engine for local database/Redis containers

### Generated Monorepo Quick Setup

```bash
cp .env.example .env                    # PowerShell: Copy-Item .env.example .env
pnpm install                            # Skip if generated with --install
pnpm build
pnpm infra:up                           # Or: node infrastructure/compose.mjs up -d
pnpm db:migrate                         # PostgreSQL only
pnpm --filter @<project>/api seed:admin --email admin@example.com
pnpm dev
```

For full Monorepo vs Separate setup walkthroughs (`pnpm --dir backend`), environment variables, and troubleshooting (`P1000`, `P1001`, `P2021`, port conflicts, Redis `503`), read the [npm package guide](./packages/cli/README.md).

## CLI Reference

```text
create-web-starter [OPTIONS] [PROJECTNAME]
```

| Flag                         | Description                                               | Default    |
| ---------------------------- | --------------------------------------------------------- | ---------- |
| `--structure <structure>`    | Project layout (`monorepo` \| `separate`)                 | `monorepo` |
| `--frontend <frontend>`      | Frontend framework (`nextjs`)                             | `nextjs`   |
| `-b, --backend <backend>`    | Backend framework (`express` \| `nestjs`)                 | Prompted   |
| `-d, --database <database>`  | Database selection (`postgres` \| `mongodb` \| `both`)    | Prompted   |
| `--primary-db <primary_db>`  | Primary DB when `database=both` (`postgres` \| `mongodb`) | Prompted   |
| `--postgres-port <port>`     | PostgreSQL host port (`1..65535`)                         | `5432`     |
| `--mongodb-port <port>`      | MongoDB host port (`1..65535`)                            | `27017`    |
| `--redis` / `--no-redis`     | Enable or disable Redis                                   | Prompted   |
| `--redis-port <port>`        | Redis host port (`1..65535`)                              | `6379`     |
| `--oauth <providers>`        | Social sign-in (`none` \| `google` \| `github` \| `both`) | `none`     |
| `--ai`                       | Enable optional modular AI service foundation             | `false`    |
| `--ai-runtime <runtime>`     | AI runtime (`typescript` \| `python`; requires `--ai`)    | Prompted   |
| `--ai-providers <list>`      | Comma-separated `openai`, `anthropic`, `google-gemini`    | Prompted   |
| `--ai-default-provider <p>`  | Default AI provider (must be in `--ai-providers`)         | First item |
| `--ai-vector-db <db>`        | Vector DB (`postgres` \| `mongodb`; required if `both`)   | Matches DB |
| `--ai-port <port>`           | AI service host port (`1..65535`)                         | `8000`     |
| `--ai-redis-port <port>`     | Dedicated AI Redis host port (`1..65535`)                 | `6380`     |
| `--install` / `--no-install` | Run `pnpm install` after generation                       | Prompted   |
| `--overwrite`                | Overwrite existing non-empty directory                    | `false`    |
| `--dry-run`                  | Preview files to generate without writing to disk         | `false`    |
| `--help`, `--version`        | Show CLI usage or version                                 | —          |

```bash
# Monorepo with NestJS + Both databases (MongoDB primary) + Redis
npx create-web-starter my-saas \
  --structure monorepo -b nestjs -d both --primary-db mongodb --redis --install

# Separate frontend/ + backend/ with Express + PostgreSQL on port 5433
npx create-web-starter my-saas \
  --structure separate -b express -d postgres --postgres-port 5433 --no-redis --install
```

## AI-Agent Integration

Generated applications keep explicit module boundaries—shared `@<project>/validation` Zod schemas, cleanly separated database ownership, framework-agnostic core services, and uniform `check`/`build`/`test` commands—so AI coding assistants can navigate and extend features with minimal context drift.

This repository also ships a reusable [Open Agent Skill](./skills/create-web-starter/SKILL.md) (`create-web-starter`) for **Codex**, **Claude Code**, and **GitHub Copilot**. It teaches agents when to scaffold a fresh foundation (and when _not_ to hijack edits in an existing app), enforces explicit user approval before writing files, installing dependencies, or starting Docker/database commands, and documents exact CLI flags and Monorepo vs. Separate workflows.

- **Canonical skill source:** [`skills/create-web-starter/`](./skills/create-web-starter/SKILL.md)
- **Synced project mirrors:** `.agents/skills/create-web-starter/` (Codex / universal), `.claude/skills/create-web-starter/` (Claude Code), and `.github/skills/create-web-starter/` (GitHub Copilot), kept deterministic via `node scripts/sync-skills.mjs --sync` and verified with `--check`.
- **Contributor rules vs. user Skill:** [AGENTS.md](./AGENTS.md) guides contributors developing _this generator repository_; `skills/create-web-starter/` teaches agents how to scaffold and bootstrap _new end-user projects_.
- **Prompt test suite:** [agent-test-prompts.md](./skills/create-web-starter/references/agent-test-prompts.md)
- **Public launch checklist:** [docs/PUBLIC_LAUNCH_CHECKLIST.md](./docs/PUBLIC_LAUNCH_CHECKLIST.md)

Install the skill in another project using the [Skills CLI](https://skills.sh/) (verified locally against `skills@1.11.0`):

```bash
# Install create-web-starter interactively
npx skills add AjayKumar-DRB/create-web-starter --skill create-web-starter

# Target Codex, Claude Code, and GitHub Copilot non-interactively at project scope
npx skills add AjayKumar-DRB/create-web-starter --skill create-web-starter --agent codex claude-code github-copilot -y
```

> Both `codex` and `github-copilot` resolve to `.agents/skills/create-web-starter` when installed with `skills@1.11.0`, while `claude-code` installs to `.claude/skills/create-web-starter` (or use `--copy` for physical copies; see the manual folder paths in [`SKILL.md`](./skills/create-web-starter/SKILL.md)).

## Project Status and Contribution

- **Generator Repository Checks:** See [CONTRIBUTING.md](./CONTRIBUTING.md) and run `pnpm install`, `pnpm build`, `vp check`, `pnpm test`, `node scripts/sync-skills.mjs --check`, and `pnpm test:matrix` when contributing to `packages/`, `templates/`, or `skills/`.
- **License:** [MIT](./LICENSE) — Copyright (c) 2026 Ajay Kumar.
- **Code of Conduct & Security:** Follow [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Never open public issues for suspected security vulnerabilities—report them privately via [SECURITY.md](./SECURITY.md) / [GitHub Security Advisories](https://github.com/AjayKumar-DRB/create-web-starter/security/advisories/new).
- **Feedback & Support:** Open [GitHub Issues](https://github.com/AjayKumar-DRB/create-web-starter/issues) for bugs or CLI questions and [GitHub Discussions](https://github.com/AjayKumar-DRB/create-web-starter/discussions) for architecture ideas.
