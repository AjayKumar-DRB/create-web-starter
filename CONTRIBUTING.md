# Contributing to `create-web-starter`

Thank you for helping improve `create-web-starter`.

## Scope of Contributions

`create-web-starter` generates a clean, verified full-stack TypeScript foundation (`Next.js 16`, `Express 5` or `NestJS 11`, `PostgreSQL` / `MongoDB`, optional `Redis`, Docker infrastructure, and Vite+ tooling). Keep pull requests aligned with maintainability, strict modularity, and accurate generated setups.

## Local Prerequisites

- **Node.js:** `^22.21.0 || ^24.10.0 || ^26.0.0` (`.node-version` pins `24.24.0`)
- **pnpm:** `>=11.29.1 <12` (`pnpm@11.29.1`)
- **Vite+ CLI (`vp`):** installed globally (`npm install -g vite-plus`) or invoked via `vp`
- **Docker:** required when running live integration tests (`tests/integration/docker-verify.ts`)

## Development Workflow

1. Fork the repository and create a branch from `main`:
   ```bash
   git checkout -b fix/your-topic
   ```
2. Install dependencies and verify baseline checks:
   ```bash
   pnpm install --frozen-lockfile
   pnpm build
   vp check
   pnpm test
   ```
3. Make focused changes inside `packages/*`, `templates/*`, or `tests/*`:
   - Preserve PostgreSQL/MongoDB independence (no cross-DB foreign keys or joins).
   - Keep `Express 5` and `NestJS 11` API contracts equivalent.
   - Keep generated code compatible with both `monorepo` and `separate` layouts.
   - Preserve `strictDepBuilds: true` and avoid unresolved `catalog:`/`workspace:` specs in published CLI manifests.
4. If CLI flags, supported stacks, generated scripts, or troubleshooting guidance changed, update [skills/create-web-starter/](./skills/create-web-starter/SKILL.md) and sync mirrors:
   ```bash
   node scripts/sync-skills.mjs --sync
   node scripts/sync-skills.mjs --check
   ```

## Pre-PR Verification Checklist

Before opening a pull request, run:

```bash
vp check
pnpm build
pnpm test
pnpm test:matrix
node scripts/sync-skills.mjs --check
pnpm --filter create-web-starter run stage:npm
```

Use `--full` with `pnpm test:matrix` when changing generated dependencies, scripts, imports, or builds. See [AGENTS.md](./AGENTS.md) for concise repository invariants.
