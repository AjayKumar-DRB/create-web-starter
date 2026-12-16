# create-web-starter

Modular full-stack application generator built as a `pnpm` + **Vite+** monorepo.

## Requirements

- **Node.js:** `^22.21.0 || ^24.10.0 || ^26.0.0` (`.node-version` pins `24.24.0`)
- **pnpm:** `11.29.1` (`>=11.29.1 <12`, pinned via `packageManager`)
- **Vite+ CLI (`vp`):** `>=1.0.0`

## Usage

```bash
# Interactive mode
npx create-web-starter my-app

# Non-interactive mode (Monorepo)
npx create-web-starter my-app \
  --structure monorepo \
  --backend express \
  --database both \
  --primary-db postgres \
  --redis \
  --install

# Non-interactive mode (Separate frontend/ and backend/ with custom ports)
npx create-web-starter my-app \
  --structure separate \
  --backend nestjs \
  --database postgres \
  --postgres-port 5433 \
  --no-redis \
  --install
```

### CLI Options

- `--structure <monorepo|separate>` (default: `monorepo`)
- `--frontend nextjs`
- `--backend <express|nestjs>` (`-b`)
- `--database <postgres|mongodb|both>` (`-d`)
- `--primary-db <postgres|mongodb>`
- `--postgres-port <port>` (default: `5432`)
- `--mongodb-port <port>` (default: `27017`)
- `--redis` / `--no-redis`
- `--redis-port <port>` (default: `6379`)
- `--install` / `--no-install`
- `--overwrite`
- `--dry-run`

## Development

```bash
pnpm install
pnpm build
vp check
pnpm test
pnpm test:matrix
```

## Architecture

- `packages/schemas` — Zod `GeneratorConfig`, port & structure validation
- `packages/generator-core` — Structure-aware template composer (`monorepo` & `separate`), AST specifier rewriter, dependency/env/Docker/README mergers
- `packages/cli` — Publishable `create-web-starter` CLI (`citty` + `@clack/prompts`)
- `templates/` — Canonical composable layers (`base/`, `backend/`, `database/`, `integrations/`, `features/`)
- `tests/matrix/` — 32-configuration automated verification suite (`2 × 4 × 2 × 2`)
- `tests/integration/` — Representative live Docker integration & isolated npm tarball suite
