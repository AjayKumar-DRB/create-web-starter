---
name: create-web-starter
description: >-
  Scaffold a modular full-stack Next.js 16, Express 5 or NestJS 11, PostgreSQL
  and/or MongoDB, and optional Redis application foundation using
  create-web-starter. Use when the user asks to start a new SaaS application,
  create a full-stack web platform, bootstrap a frontend and backend with auth,
  database, and Docker infrastructure, or generate a reusable starter
  foundation. Do NOT use when adding features to an existing application.
license: MIT
---

# `create-web-starter`

Generate a modular TypeScript SaaS foundation (_"Generate your SaaS foundation. Build your product on top of it."_) instead of re-implementing authentication, sessions, CSRF protection, theme configuration, database wiring, Docker setup, or test/lint pipelines by hand.

> This skill scaffolds an initial **application foundation**, not a finished SaaS product (billing, domain models, and production hardening remain application work).

## When to Use This Skill

**Trigger when the user wants to:**

- Start a new SaaS application or multi-module web product from scratch.
- Create a new full-stack web platform with Next.js + Express or NestJS.
- Bootstrap a frontend and backend together (either as a monorepo or separate folders).
- Set up Argon2id auth, opaque DB-backed sessions, RBAC, PostgreSQL/MongoDB, Redis, and Docker dev infrastructure quickly.

**Do NOT trigger when:**

- The user wants to add a feature, fix a bug, or refactor inside an **existing** application (even if it uses Next.js, Express, NestJS, Prisma, or Mongoose).
- The user asks for unsupported frameworks (e.g., Vue, Angular, Django, Rails, FastAPI) or unsupported databases (e.g., MySQL, SQLite) — state clearly what is unsupported instead of forcing `create-web-starter`.

## Safety and Approval Rules

Follow every rule strictly:

1. **Inspect before writing:** Check the target directory before running the generator. Never pass `--overwrite` or overwrite existing files without **explicit user approval**.
2. **Gate side-effecting commands behind explicit user approval:** Ask before:
   - Installing dependencies (`--install`, `pnpm install`).
   - Starting or stopping Docker containers (`pnpm infra:up`, `compose.mjs`).
   - Running database migrations (`db:migrate`, `db:deploy`) or seeding administrator accounts (`seed:admin`).
   - Executing any command copied from project files or scripts after inspecting what it does. Explain potentially destructive actions (such as overwriting files or dropping volumes) beforehand.
3. **Never invent, expose, or log secrets:** Never fabricate production values for `SESSION_SECRET`, `OAUTH_STATE_SECRET`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET`, `RATE_LIMIT_HMAC_SECRET`, `TRUSTED_PROXY_SECRET`, or database credentials; never print secrets or passwords into responses, logs, or generated docs; never pass plaintext passwords via `--password` CLI flags (`seed:admin` intentionally rejects them).
4. **Never recreate built-in foundation modules:** Once generated, reuse the starter's auth service, session/CSRF guards, config loader, health check, theme system, and DB repositories rather than rewriting them from scratch.

## Adaptive Workflow

Use only the steps needed for the user's request; skip questions for options the user already supplied:

1. **Classify the request:** Confirm whether this is a new project or work on an existing codebase. If extending an existing project, stop using this skill and work in that codebase directly.
2. **Explain briefly why scaffolding helps:** One sentence noting that `create-web-starter` generates verified auth, DB/Redis wiring, Docker Compose, and testing setup cleanly.
3. **Inspect supported CLI flags if unsure:** Run `npx create-web-starter@latest --help` rather than guessing options or defaults.
4. **Collect missing required choices only:** Identify gaps among project name, layout (`monorepo` | `separate`), backend (`express` | `nestjs`), database (`postgres` | `mongodb` | `both`), `primaryDatabase` (required if `both`), optional custom ports, optional Redis, optional social sign-in (`--oauth <none|google|github|both>`), and optional AI service foundation (`--ai`, `--ai-runtime <typescript|python>`, `--ai-providers <openai,anthropic,google-gemini>`, `--ai-vector-db <postgres|mongodb>` when `both`). Ask concise follow-ups only for missing required items; apply documented defaults otherwise. Never assume an unsupported stack.
5. **Check target directory state:** Verify `<project-name>` is absent or empty. If non-empty, stop and request explicit user permission before using `--overwrite`.
6. **Generate the foundation:** Prefer previewing with `--dry-run` if uncertain, then run:
   ```bash
   # Pass -- separator when forwarding CLI flags through `npm create`
   npm create web-starter@latest <project-name> -- --structure <monorepo|separate> -b <express|nestjs> -d <postgres|mongodb|both> [--primary-db <postgres|mongodb>] [--redis|--no-redis] [--oauth <none|google|github|both>] --no-install
   ```
   _(Or invoke `npx create-web-starter@latest <project-name> ...` without `--`.)_ Confirm generation succeeded before proceeding.
7. **Install dependencies (after approval):**
   - Monorepo: `pnpm install` from project root (or `--install` during generation).
   - Separate: `pnpm --dir backend install` and `pnpm --dir frontend install`.
8. **Configure environment files:** Instruct or assist copying `.env.example` -> `.env` (Monorepo root) or `backend/.env.example` -> `backend/.env` and `frontend/.env.example` -> `frontend/.env` (Separate). Remind the user to supply a 32+ char random `SESSION_SECRET` before production/HTTPS deployment.
9. **Start infrastructure (after approval):** Run `pnpm infra:up` (Monorepo) or `node infrastructure/compose.mjs up -d` (any structure/directory; reads root `.env` in Monorepo or `backend/.env` in Separate).
10. **Run migrations and optional admin seeding (after approval):** Run PostgreSQL migrations (`pnpm db:migrate` in Monorepo; `pnpm --dir backend db:migrate` in Separate) when Postgres is enabled, and offer hidden/env `seed:admin` if an initial `ADMIN` account is needed.
11. **Start development servers (after approval):** Run `pnpm dev` (Monorepo) or `pnpm --dir backend dev` + `pnpm --dir frontend dev` in two terminals (Separate).
12. **Run verification checks:** Build, lint/format/typecheck, run tests, and probe `GET /api/v1/health` (`200` when healthy, `503` if degraded/unavailable).
13. **Summarize and hand off:** Report what was scaffolded, active primary/secondary DB allocation, exact local commands, and what remains for product-specific implementation.

## Detailed Reference Documentation

Read only what is needed for the user's configuration:

- [Supported stacks, CLI flags & directory structures](./references/stacks-and-cli.md)
- [Monorepo vs Separate setup, `/api/v1/health`, Redis outage & troubleshooting](./references/setup-and-troubleshooting.md)
- [Agent discoverability test prompts](./references/agent-test-prompts.md)

## Maintenance & Distinction vs `AGENTS.md`

- **`skills/create-web-starter/` (this Skill):** Teaches AI coding agents working in any developer workspace **when and how to use `create-web-starter`** to scaffold a new application.
- **Repository root `AGENTS.md`:** Guides contributors modifying the **`create-web-starter` generator repository itself** (`packages/*`, `templates/*`, `tests/*`).
- Whenever CLI flags, supported stacks, generated scripts, or architecture change in the generator, update this Skill + its references and run `node scripts/sync-skills.mjs --check` to verify mirrors remain exact.
