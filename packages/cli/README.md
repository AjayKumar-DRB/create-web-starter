# create-web-starter

Interactive and non-interactive CLI generator for full-stack TypeScript monorepos powered by pnpm workspaces and Vite+.

## Requirements

- Node.js `^22.21.0 || ^24.10.0 || ^26.0.0`
- pnpm `>=11.29.1 <12` (`pnpm@11.29.1`)

## Usage

### Interactive

```bash
npm create web-starter@latest my-project
# or
npx create-web-starter my-project
```

### Non-Interactive

```bash
npx create-web-starter my-project \
  --structure monorepo \
  --frontend nextjs \
  --backend express \
  --database postgres \
  --postgres-port 5432 \
  --no-redis \
  --no-install
```

Scaffold independent `frontend/` and `backend/` folders instead of a monorepo:

```bash
npx create-web-starter my-project \
  --structure separate \
  --backend nestjs \
  --database both \
  --primary-db mongodb \
  --postgres-port 5433 \
  --mongodb-port 27018 \
  --redis \
  --redis-port 6380
```

## Options

| Flag                       | Description                                   | Values / Defaults                |
| -------------------------- | --------------------------------------------- | -------------------------------- |
| `--structure`              | Project layout (`monorepo` or `separate`)     | `monorepo` (default), `separate` |
| `-b, --backend`            | Backend framework                             | `express`, `nestjs`              |
| `-d, --database`           | Database setup                                | `postgres`, `mongodb`, `both`    |
| `--primary-db`             | Primary DB when `both` is used                | `postgres`, `mongodb`            |
| `--postgres-port`          | PostgreSQL host port                          | `1..65535` (default `5432`)      |
| `--mongodb-port`           | MongoDB host port                             | `1..65535` (default `27017`)     |
| `--frontend`               | Frontend framework                            | `nextjs`                         |
| `--redis / --no-redis`     | Enable/disable Redis caching & rate limiting  | boolean                          |
| `--redis-port`             | Redis host port                               | `1..65535` (default `6379`)      |
| `--install / --no-install` | Run `pnpm install` after generation           | boolean                          |
| `--overwrite`              | Overwrite existing non-empty target directory | boolean                          |
| `--dry-run`                | Preview files without writing to disk         | boolean                          |
| `--help`                   | Show help output                              | flag                             |
| `--version`                | Show CLI version                              | flag                             |
