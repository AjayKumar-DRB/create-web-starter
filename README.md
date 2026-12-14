# create-web-starter

Modular full-stack application generator built as a `pnpm` + **Vite+** monorepo.

## Requirements

- **Node.js:** `^22.18.0 || ^24.11.0 || >=26.0.0` (`.node-version` pins `24.11.0`)
- **pnpm:** `>=10.0.0`
- **Vite+ CLI (`vp`):** `>=1.0.0`

## Usage

```bash
# Interactive mode
npx create-web-starter my-app

# Non-interactive mode
npx create-web-starter my-app \
  --backend express \
  --database both \
  --primary-db postgres \
  --redis \
  --install
```

### CLI Options

- `--frontend nextjs`
- `--backend <express|nestjs>` (`-b`)
- `--database <postgres|mongodb|both>` (`-d`)
- `--primary-db <postgres|mongodb>`
- `--redis` / `--no-redis`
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

- `packages/schemas` — Zod `GeneratorConfig` & manifest validation
- `packages/generator-core` — Layered template composer, dependency/env/Docker mergers
- `packages/cli` — Publishable `create-web-starter` CLI (`citty` + `@clack/prompts`)
- `templates/` — Composable layers (`base/`, `backend/`, `database/`, `integrations/`, `features/`)
- `tests/matrix/` — 12-configuration generation & exclusion verification suite
