import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    // Fallback allows `prisma generate` during CI builds before .env is provisioned
    url: process.env.POSTGRES_URL ?? 'postgresql://postgres:postgres@localhost:5432/postgres',
  },
});
