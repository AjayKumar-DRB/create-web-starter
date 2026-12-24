import type { GeneratorConfig } from '@web-starter/schemas';

export interface TemplateContext {
  PROJECT_NAME: string;
  PROJECT_SCOPE: string;
  PROJECT_STRUCTURE: string;
  FRONTEND: string;
  BACKEND: string;
  DATABASE: string;
  PRIMARY_DB: string;
  SECONDARY_DB: string;
  HAS_POSTGRES: string;
  HAS_MONGODB: string;
  HAS_REDIS: string;
  HAS_OAUTH: string;
  HAS_GOOGLE_OAUTH: string;
  HAS_GITHUB_OAUTH: string;
  OAUTH_PROVIDERS: string;
  POSTGRES_PORT: string;
  MONGODB_PORT: string;
  REDIS_PORT: string;
  HAS_AI: string;
  AI_RUNTIME: string;
  AI_QUEUE: string;
  AI_PROVIDERS: string;
  AI_DEFAULT_PROVIDER: string;
  AI_OPERATIONAL_DB: string;
  AI_VECTOR_DB: string;
  AI_PORT: string;
  AI_REDIS_PORT: string;
  AI_REDIS_HOST_URL: string;
  AI_REDIS_COMPOSE_URL: string;
  AI_INTERNAL_URL: string;
  INFRA_ENV_PATH: string;
  INFRA_ENV_EXAMPLE_PATH: string;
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
  const isSeparate = config.structure === 'separate';
  return {
    PROJECT_NAME: config.projectName,
    PROJECT_SCOPE: config.projectScope,
    PROJECT_STRUCTURE: config.structure,
    FRONTEND: config.frontend,
    BACKEND: config.backend,
    DATABASE: config.database,
    PRIMARY_DB: config.primaryDatabase,
    SECONDARY_DB: config.secondaryDatabase ?? 'none',
    HAS_POSTGRES: String(config.hasPostgres),
    HAS_MONGODB: String(config.hasMongodb),
    HAS_REDIS: String(config.redis),
    HAS_OAUTH: String(config.hasOAuth),
    HAS_GOOGLE_OAUTH: String(config.hasGoogleOAuth),
    HAS_GITHUB_OAUTH: String(config.hasGithubOAuth),
    OAUTH_PROVIDERS: config.oauthProviders.join(','),
    POSTGRES_PORT: String(config.postgresPort),
    MONGODB_PORT: String(config.mongodbPort),
    REDIS_PORT: String(config.redisPort),
    HAS_AI: String(config.aiEnabled),
    AI_RUNTIME: config.aiRuntime ?? 'none',
    AI_QUEUE: config.aiQueue ?? 'none',
    AI_PROVIDERS: config.aiProviders.join(','),
    AI_DEFAULT_PROVIDER: config.aiDefaultProvider ?? 'none',
    AI_OPERATIONAL_DB: config.aiOperationalDatabase ?? 'none',
    AI_VECTOR_DB: config.aiVectorDatabase ?? 'none',
    AI_PORT: String(config.aiPort),
    AI_REDIS_PORT: String(config.aiRedisPort),
    AI_REDIS_HOST_URL: `redis://127.0.0.1:${config.aiRedisPort}`,
    AI_REDIS_COMPOSE_URL: 'redis://ai-redis:6379',
    AI_INTERNAL_URL: `http://127.0.0.1:${config.aiPort}`,
    INFRA_ENV_PATH: isSeparate ? 'backend/.env' : '.env',
    INFRA_ENV_EXAMPLE_PATH: isSeparate ? 'backend/.env.example' : '.env.example',
    // Keep .env.example strictly placeholder-only; production rejects this value.
    SESSION_SECRET_DEV: 'replace-with-at-least-32-char-random-secret',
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

export function processConditionalBlocks(content: string, ctx: TemplateContext): string {
  const flags = new Map<string, boolean>([
    ['HAS_POSTGRES', ctx.HAS_POSTGRES === 'true'],
    ['HAS_MONGODB', ctx.HAS_MONGODB === 'true'],
    ['HAS_REDIS', ctx.HAS_REDIS === 'true'],
    ['HAS_OAUTH', ctx.HAS_OAUTH === 'true'],
    ['HAS_GOOGLE_OAUTH', ctx.HAS_GOOGLE_OAUTH === 'true'],
    ['HAS_GITHUB_OAUTH', ctx.HAS_GITHUB_OAUTH === 'true'],
    ['PRIMARY_POSTGRES', ctx.PRIMARY_DB === 'postgres'],
    ['PRIMARY_MONGODB', ctx.PRIMARY_DB === 'mongodb'],
    ['PRIMARY_POSTGRES_WITH_OAUTH', ctx.PRIMARY_DB === 'postgres' && ctx.HAS_OAUTH === 'true'],
    ['PRIMARY_MONGODB_WITH_OAUTH', ctx.PRIMARY_DB === 'mongodb' && ctx.HAS_OAUTH === 'true'],
    ['BACKEND_EXPRESS', ctx.BACKEND === 'express'],
    ['BACKEND_NESTJS', ctx.BACKEND === 'nestjs'],
    ['HAS_AI', ctx.HAS_AI === 'true'],
    ['AI_RUNTIME_TYPESCRIPT', ctx.HAS_AI === 'true' && ctx.AI_RUNTIME === 'typescript'],
    ['AI_RUNTIME_PYTHON', ctx.HAS_AI === 'true' && ctx.AI_RUNTIME === 'python'],
    ['AI_OP_POSTGRES', ctx.HAS_AI === 'true' && ctx.AI_OPERATIONAL_DB === 'postgres'],
    ['AI_OP_MONGODB', ctx.HAS_AI === 'true' && ctx.AI_OPERATIONAL_DB === 'mongodb'],
    ['AI_VEC_POSTGRES', ctx.HAS_AI === 'true' && ctx.AI_VECTOR_DB === 'postgres'],
    ['AI_VEC_MONGODB', ctx.HAS_AI === 'true' && ctx.AI_VECTOR_DB === 'mongodb'],
    ['AI_PROVIDER_OPENAI', ctx.HAS_AI === 'true' && ctx.AI_PROVIDERS.split(',').includes('openai')],
    [
      'AI_PROVIDER_ANTHROPIC',
      ctx.HAS_AI === 'true' && ctx.AI_PROVIDERS.split(',').includes('anthropic'),
    ],
    [
      'AI_PROVIDER_GOOGLE_GEMINI',
      ctx.HAS_AI === 'true' && ctx.AI_PROVIDERS.split(',').includes('google-gemini'),
    ],
  ]);

  // Iteratively evaluate innermost {{#if FLAG}}...{{else}}...{{/if}} blocks
  // supporting nested conditionals safely with zero regex backtracking issues.
  let output = content;
  const blockRe = /\{\{#if\s+([A-Z0-9_]+)\}\}((?:(?!\{\{#if\s)[\s\S])*?)\{\{\/if\}\}/;

  for (let i = 0; i < 256; i += 1) {
    const match = blockRe.exec(output);
    if (!match) break;
    const [fullMatch, flagName, body] = match;
    if (!flags.has(flagName)) {
      throw new Error(`Unknown template conditional flag "${flagName}"`);
    }
    const isEnabled = flags.get(flagName) === true;
    const elseIdx = body.indexOf('{{else}}');
    const chosen =
      elseIdx === -1
        ? isEnabled
          ? body
          : ''
        : isEnabled
          ? body.slice(0, elseIdx)
          : body.slice(elseIdx + '{{else}}'.length);
    output = `${output.slice(0, match.index)}${chosen}${output.slice(match.index + fullMatch.length)}`;
  }

  if (output.includes('{{#if') || output.includes('{{/if}}')) {
    throw new Error('Unbalanced or unresolved {{#if}} conditional block in template');
  }

  return output;
}

export function interpolateTemplate(content: string, ctx: TemplateContext): string {
  const afterConditionals = processConditionalBlocks(content, ctx);
  const entries = new Map<string, string>(Object.entries(ctx));
  return afterConditionals.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) => {
    return entries.get(key) ?? match;
  });
}

export function findUnresolvedPlaceholders(content: string): string[] {
  const matches = content.match(/\{\{[A-Z0-9_]+\}\}/g);
  return matches ? Array.from(new Set(matches)) : [];
}
