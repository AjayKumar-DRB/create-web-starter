# create-web-starter

Interactive and non-interactive CLI generator for full-stack TypeScript monorepos powered by pnpm workspaces and Vite+.

## Requirements

- Node.js `^22.18.0 || ^24.11.0 || >=26.0.0`
- pnpm `>=10` (recommended)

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
  --frontend nextjs \
  --backend express \
  --database postgres \
  --no-redis \
  --no-install
```

When `--database both` is selected, specify `--primary-db`:

```bash
npx create-web-starter my-project -b nestjs -d both --primary-db mongodb --redis
```

## Options

| Flag                       | Description                                   | Values                        |
| -------------------------- | --------------------------------------------- | ----------------------------- |
| `-b, --backend`            | Backend framework                             | `express`, `nestjs`           |
| `-d, --database`           | Database setup                                | `postgres`, `mongodb`, `both` |
| `--primary-db`             | Primary DB when `both` is used                | `postgres`, `mongodb`         |
| `--frontend`               | Frontend framework                            | `nextjs`                      |
| `--redis / --no-redis`     | Enable/disable Redis caching & rate limiting  | boolean                       |
| `--install / --no-install` | Run `pnpm install` after generation           | boolean                       |
| `--overwrite`              | Overwrite existing non-empty target directory | boolean                       |
| `--dry-run`                | Preview files without writing to disk         | boolean                       |
| `--help`                   | Show help output                              | flag                          |
| `--version`                | Show CLI version                              | flag                          |
