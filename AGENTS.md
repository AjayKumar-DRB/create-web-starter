# `AGENTS.md` — Generator Repository Contributor Guide

This file guides AI coding agents and human contributors working inside the **`create-web-starter` generator repository**.

> **Important distinction:** `AGENTS.md` is for contributing to **this generator repository**. To teach AI agents when and how to run `create-web-starter` inside a **developer's new project**, see the canonical user-facing Agent Skill at [skills/create-web-starter/SKILL.md](./skills/create-web-starter/SKILL.md).

## Repository Layout

- `packages/schemas` — Zod `GeneratorConfig`, project-name rules, port conflict validation, and `TemplateManifest` schemas.
- `packages/generator-core` — Layered template composition engine (`compose.ts`), AST-based import specifier rewriter (`specifier-rewriter.ts`), Separate project mapper (`structure-mapper.ts`), and `allowBuilds`/env/Docker/README mergers.
- `packages/cli` — Publishable CLI (`create-web-starter`), interactive prompts (`prompts.ts`), and `scripts/prepare-pack.mjs`.
- `templates/` — Canonical source layers (`base/`, `backend/`, `database/`, `integrations/`, `features/`). Never maintain duplicate copy-pasted app trees.
- `tests/matrix/` — 32-configuration matrix runner (`2 structures × 2 backends × 4 DB setups × 2 Redis states`).
- `tests/integration/` — Live Docker (PostgreSQL, MongoDB, Redis), Playwright E2E, and isolated npm tarball verification.
- `skills/create-web-starter/` — Canonical user-facing Agent Skill synced to `.agents/skills/`, `.claude/skills/`, and `.github/skills/` via `scripts/sync-skills.mjs`.

## Tooling & Architecture Rules

- **Package manager & toolchain:** Use `pnpm@11.29.1` and **Vite+** (`vp check`, `vp run -r build`, `vp run -r test`). Do **not** add Turborepo or replace Next.js `next dev`/`next build` with Vite.
- **Supply-chain `strictDepBuilds`:** Keep `strictDepBuilds: true` active in pnpm 11. Only explicitly vetted build-script packages (`esbuild` in root; `esbuild` + PostgreSQL's `'@prisma/engines'` and `prisma` in generated projects) belong in `allowBuilds`. Never add `strict-dep-builds=false` or `ignore-scripts=false` permanently.
- **Generated separation invariants:** Separate mode must emit `frontend/` and `backend/` with zero `workspace:*` or `catalog:` references, standalone `allowBuilds`-only `pnpm-workspace.yaml` files (no `packages:` field), and zero root `pnpm-workspace.yaml`.
- **Database independence:** PostgreSQL and MongoDB remain completely independent (no cross-DB foreign keys, joins, or sync logic).
- **npm packaging:** Never publish directly from `packages/cli/`. Stage resolved semver manifests into `packages/cli/.npm-publish/` via `pnpm --filter create-web-starter run stage:npm`.

## Verification Commands

```bash
pnpm install --frozen-lockfile
vp check
pnpm build
pnpm test
node scripts/sync-skills.mjs --check
```

When modifying templates, composition logic, or CLI flags:

1. Run `pnpm test:matrix` (`--full` when changing dependencies, scripts, or builds).
2. Update `skills/create-web-starter/` references if user-facing CLI flags, stacks, or generated commands changed, then run `node scripts/sync-skills.mjs --sync` and `node scripts/sync-skills.mjs --check`.
3. Never commit, tag, push, or publish without explicit user instruction.
