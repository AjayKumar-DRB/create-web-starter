import crypto from 'node:crypto';
import type { GeneratorConfig } from '@web-starter/schemas';

export interface TemplateContext {
  PROJECT_NAME: string;
  PROJECT_SCOPE: string;
  FRONTEND: string;
  BACKEND: string;
  DATABASE: string;
  PRIMARY_DB: string;
  SECONDARY_DB: string;
  HAS_POSTGRES: string;
  HAS_MONGODB: string;
  HAS_REDIS: string;
  SESSION_SECRET_DEV: string;
}

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.yaml',
  '.yml',
  '.md',
  '.css',
  '.prisma',
  '.env',
  '.example',
  '.txt',
  '.html',
  '.tmpl',
]);

export function createTemplateContext(config: GeneratorConfig): TemplateContext {
  return {
    PROJECT_NAME: config.projectName,
    PROJECT_SCOPE: config.projectScope,
    FRONTEND: config.frontend,
    BACKEND: config.backend,
    DATABASE: config.database,
    PRIMARY_DB: config.primaryDatabase,
    SECONDARY_DB: config.secondaryDatabase ?? 'none',
    HAS_POSTGRES: String(config.hasPostgres),
    HAS_MONGODB: String(config.hasMongodb),
    HAS_REDIS: String(config.redis),
    SESSION_SECRET_DEV: crypto.randomBytes(32).toString('hex'),
  };
}

export function isTextFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (
    lower.endsWith('_gitignore') ||
    lower.endsWith('.gitignore') ||
    lower.endsWith('.node-version')
  ) {
    return true;
  }
  for (const ext of TEXT_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function normalizeOutputRelPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/');
  const parts = normalized.split('/');
  const last = parts[parts.length - 1];

  if (last === '_gitignore') {
    parts[parts.length - 1] = '.gitignore';
  } else if (last.endsWith('.tmpl')) {
    parts[parts.length - 1] = last.slice(0, -'.tmpl'.length);
  }

  return parts.join('/');
}

export function interpolateTemplate(content: string, ctx: TemplateContext): string {
  const entries = new Map<string, string>(Object.entries(ctx));
  return content.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) => {
    return entries.get(key) ?? match;
  });
}

export function findUnresolvedPlaceholders(content: string): string[] {
  const matches = content.match(/\{\{[A-Z0-9_]+\}\}/g);
  return matches ? Array.from(new Set(matches)) : [];
}
