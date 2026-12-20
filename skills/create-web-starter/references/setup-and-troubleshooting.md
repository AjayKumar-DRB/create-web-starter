# Setup, Verification & Troubleshooting Reference

## Prerequisites

- **Node.js:** `^22.21.0 || ^24.10.0 || ^26.0.0`
- **pnpm:** `>=11.29.1 <12` (`pnpm@11.29.1` pinned via `packageManager`)
- **Docker:** Docker Desktop or Docker Engine for database/Redis containers

---

## Verified Setup Commands (By Project Structure)

### Monorepo (`--structure monorepo`, run from `<project>/`)

| Step              | Verified Command                                                                                                    | Notes                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Configure env     | `cp .env.example .env` / `Copy-Item .env.example .env`                                                              | Never invent production `SESSION_SECRET`; dev defaults work locally                                                             |
| Install deps      | `pnpm install`                                                                                                      | Uses `allowBuilds` in root `pnpm-workspace.yaml`                                                                                |
| Build packages    | `pnpm build`                                                                                                        | Builds internal packages in dependency order + `apps/{api,web}`                                                                 |
| Start Docker      | `pnpm infra:up` or `node infrastructure/compose.mjs up -d`                                                          | `infra:*` scripts exist when Postgres and/or MongoDB are enabled; requires real `.env`                                          |
| Migrate Postgres  | `pnpm db:migrate` (dev) / `pnpm db:deploy` (prod)                                                                   | Only generated when PostgreSQL is enabled (`prisma.config.ts` loads root `.env`)                                                |
| Seed ADMIN user   | `pnpm --filter @<scope>/api seed:admin --email admin@example.com` or `pnpm seed:admin -- --email admin@example.com` | Hidden interactive password prompt; non-interactive uses `ADMIN_EMAIL` + `ADMIN_PASSWORD` env vars (`--password` flag rejected) |
| Start dev         | `pnpm dev`                                                                                                          | Runs `predev` (`vp run --filter ./packages/* build`) then starts web + API in parallel                                          |
| Lint/format/types | `pnpm check`                                                                                                        | Runs `vp check` across workspace                                                                                                |
| Tests & E2E       | `pnpm test` / `pnpm test:e2e`                                                                                       | Vitest/Supertest + Playwright in `apps/web`                                                                                     |

### Separate (`--structure separate`, mind working directories!)

In Separate mode there is **no root `package.json`** (`npm`/`pnpm` scripts live inside `backend/` and `frontend/`):

| Step              | Verified Command (from `<project>/`)                                                         | Notes                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Configure env     | Copy `backend/.env.example` -> `backend/.env` and `frontend/.env.example` -> `frontend/.env` | Secrets stay strictly in `backend/.env`                                                                             |
| Install deps      | `pnpm --dir backend install` and `pnpm --dir frontend install`                               | Independent lockfiles & standalone `allowBuilds`                                                                    |
| Start Docker      | `node infrastructure/compose.mjs up -d` or `pnpm --dir backend infra:up`                     | Always reads `backend/.env` (never falls back to `.env.example`)                                                    |
| Migrate Postgres  | `pnpm --dir backend db:migrate` (dev) / `pnpm --dir backend db:deploy` (prod)                | Present only when PostgreSQL is selected                                                                            |
| Seed ADMIN user   | `pnpm --dir backend seed:admin --email admin@example.com`                                    | Hidden prompt or `ADMIN_EMAIL` + `ADMIN_PASSWORD` env vars                                                          |
| Start dev servers | Terminal 1: `pnpm --dir backend dev`<br>Terminal 2: `pnpm --dir frontend dev`                | `backend` runs `predev` (`pnpm db:generate`) if Postgres enabled; Next.js proxies `/api/v1/*` to `API_INTERNAL_URL` |
| Build             | `pnpm --dir backend build` and `pnpm --dir frontend build`                                   | Independent `nest build` / `vp pack` and `next build`                                                               |
| Checks & Tests    | `pnpm --dir backend check` / `test`<br>`pnpm --dir frontend check` / `test` / `test:e2e`     | Both packages run `vp check` and `vp test --run` independently                                                      |

---

## Health Endpoint & Runtime Failure Behavior

- **Health endpoint:** `GET /api/v1/health` (via Next.js proxy on `:3000/api/v1/health` or direct API on `:4000/api/v1/health`):
  - Returns **HTTP `200`** with `data.status: "ok"` when all active services pass health checks.
  - Returns **HTTP `503`** with `data.status: "degraded"` when Redis or a secondary DB is unreachable while `primaryDatabase` is up, or `data.status: "unavailable"` when `primaryDatabase` is down.
  - Unauthenticated requests receive `{ status, timestamp }` only; authenticated requests also include `data.checks`.
- **Theme editor RBAC:** `/settings/appearance` lets authenticated `USER` accounts preview changes locally; saving (`PATCH /api/v1/theme`) or resetting (`POST /api/v1/theme/reset`) is server-enforced `ADMIN`-only.
- **Redis outages:** Redis startup never blocks API boot (`initRedisNonBlocking()`):
  - In `development`/`test`, auth rate limiting falls back to a bounded in-memory limiter with structured warnings.
  - In effective production (`NODE_ENV=production` or `https://` `APP_ORIGIN`/`CORS_ORIGIN`), `POST /api/v1/auth/login` and `POST /api/v1/auth/register` fail closed with **HTTP `503` (`SERVICE_UNAVAILABLE`)** while existing primary-DB sessions and DB theme reads continue operating, and Redis rate limiting resumes automatically once Redis reconnects.

---

## Troubleshooting

- **`Configuration file not found` (`compose.mjs`):** `infrastructure/compose.mjs` refuses to run with `.env.example` placeholders. Copy root `.env` (Monorepo) or `backend/.env` (Separate) first.
- **Host port conflict (`5432`, `27017`, `6379` in use):** Update `POSTGRES_PORT`/`MONGODB_PORT`/`REDIS_PORT` and the matching port in connection URLs inside `.env` (`backend/.env` in Separate), then re-run `node infrastructure/compose.mjs up -d`.
- **Prisma `P1000` (auth failed):** Verify `POSTGRES_URL` username, password, and database match `infrastructure/docker-compose.yml` (`postgres` / `postgres` / `<project-name>` by default) or your external DB, and URL-encode special characters in passwords.
- **Prisma `P1001` (server unreachable):** Ensure Docker containers are running (`node infrastructure/compose.mjs ps`) and verify host (`localhost` vs container hostname `postgres`) and port in `POSTGRES_URL`.
- **Prisma `P2021` (table missing during `seed:admin`):** Run `pnpm db:migrate` (Monorepo) or `pnpm --dir backend db:migrate` (Separate) first, and check `POSTGRES_URL` database name matches `/<project-name>`.
- **Production `SESSION_SECRET` startup error:** Production/HTTPS validation rejects missing, `<32`-char, placeholder, known-dev, or repeated-character secrets. Generate one with `openssl rand -hex 32`.
- **OAuth startup errors (`OAUTH_STATE_SECRET`, `API_PUBLIC_URL`, `GOOGLE_*`, `GITHUB_*`):** Only emitted when generated with `--oauth`. `OAUTH_STATE_SECRET` requires 64 hex chars (32 decoded random bytes via `openssl rand -hex 32`; PowerShell: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Keep provider secrets strictly in backend `.env` (never `frontend/.env`), use `same-origin` or PSL-validated same-site `cross-origin` with `API_PUBLIC_URL`, and register `<origin>/api/v1/auth/oauth/<provider>/callback`.

## Skill Maintenance Rule

Whenever generator CLI flags, supported stacks, generated scripts, env vars, or endpoints change in `packages/` or `templates/`, update `skills/create-web-starter/` + `references/` and run:

```bash
node scripts/sync-skills.mjs --sync
node scripts/sync-skills.mjs --check
```
