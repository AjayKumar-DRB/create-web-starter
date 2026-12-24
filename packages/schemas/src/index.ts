import { z } from 'zod';

export const ProjectStructureSchema = z.enum(['monorepo', 'separate']);
export type ProjectStructure = z.infer<typeof ProjectStructureSchema>;

export const FrontendFrameworkSchema = z.enum(['nextjs']);
export type FrontendFramework = z.infer<typeof FrontendFrameworkSchema>;

export const BackendFrameworkSchema = z.enum(['express', 'nestjs']);
export type BackendFramework = z.infer<typeof BackendFrameworkSchema>;

export const DatabaseOptionSchema = z.enum(['postgres', 'mongodb', 'both']);
export type DatabaseOption = z.infer<typeof DatabaseOptionSchema>;

export const PrimaryDatabaseSchema = z.enum(['postgres', 'mongodb']);
export type PrimaryDatabase = z.infer<typeof PrimaryDatabaseSchema>;

export const OAuthProviderSchema = z.enum(['google', 'github']);
export type OAuthProvider = z.infer<typeof OAuthProviderSchema>;

export const AiRuntimeSchema = z.enum(['typescript', 'python']);
export type AiRuntime = z.infer<typeof AiRuntimeSchema>;

export const AiProviderSchema = z.enum(['openai', 'anthropic', 'google-gemini']);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const AiQueueSchema = z.enum(['bullmq', 'celery']);
export type AiQueue = z.infer<typeof AiQueueSchema>;

const CANONICAL_AI_PROVIDER_ORDER: readonly AiProvider[] = ['openai', 'anthropic', 'google-gemini'];

export function normalizeAiProviders(providers: readonly AiProvider[]): AiProvider[] {
  const unique = new Set(providers);
  return CANONICAL_AI_PROVIDER_ORDER.filter((provider) => unique.has(provider));
}

/**
 * Parses `--ai-providers` comma-separated values: openai | anthropic | google-gemini.
 */
export function parseAiProvidersSelection(raw: string): AiProvider[] {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    throw new Error(
      'AI providers option cannot be empty. Allowed values: openai, anthropic, google-gemini.'
    );
  }
  const tokens = normalized.split(',').map((token) => token.trim());
  const selected: AiProvider[] = [];
  for (const token of tokens) {
    if (!token) {
      throw new Error(
        `Invalid --ai-providers value "${raw}". Use comma-separated values from: openai, anthropic, google-gemini.`
      );
    }
    const parsed = AiProviderSchema.safeParse(token);
    if (!parsed.success) {
      throw new Error(
        `Invalid AI provider "${token}". Allowed values: openai, anthropic, google-gemini.`
      );
    }
    selected.push(parsed.data);
  }
  return normalizeAiProviders(selected);
}

const CANONICAL_OAUTH_ORDER: readonly OAuthProvider[] = ['google', 'github'];

export function normalizeOAuthProviders(providers: readonly OAuthProvider[]): OAuthProvider[] {
  const unique = new Set(providers);
  return CANONICAL_OAUTH_ORDER.filter((provider) => unique.has(provider));
}

/**
 * Parses `--oauth` values: none | google | github | both | comma-separated (e.g. google,github).
 */
export function parseOAuthSelection(raw: string): OAuthProvider[] {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    throw new Error(
      'OAuth option cannot be empty. Use none, google, github, both, or google,github.'
    );
  }
  if (normalized === 'none') {
    return [];
  }
  if (normalized === 'both') {
    return ['google', 'github'];
  }
  const tokens = normalized.split(',').map((token) => token.trim());
  const selected: OAuthProvider[] = [];
  for (const token of tokens) {
    if (!token) {
      throw new Error(
        `Invalid --oauth value "${raw}". Use none, google, github, both, or google,github.`
      );
    }
    if (token === 'none' || token === 'both') {
      throw new Error(
        `Cannot combine "${token}" with other providers in --oauth "${raw}". Use none, google, github, both, or google,github.`
      );
    }
    const parsed = OAuthProviderSchema.safeParse(token);
    if (!parsed.success) {
      throw new Error(
        `Invalid OAuth provider "${token}". Allowed values: none, google, github, both, google,github.`
      );
    }
    selected.push(parsed.data);
  }
  return normalizeOAuthProviders(selected);
}

export const PortSchema = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .refine((val) => /^\d+$/.test(val), 'Port must be an integer between 1 and 65535')
      .transform((val) => Number.parseInt(val, 10)),
  ])
  .pipe(
    z
      .number()
      .int('Port must be an integer')
      .min(1, 'Port must be between 1 and 65535')
      .max(65535, 'Port must be between 1 and 65535')
  );

const PROJECT_NAME_REGEX = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

export const ProjectNameSchema = z
  .string()
  .trim()
  .min(1, 'Project name is required')
  .max(64, 'Project name must be 64 characters or fewer')
  .refine((val) => PROJECT_NAME_REGEX.test(val), {
    message:
      'Project name must be lowercase alphanumeric and may contain "-", "_", or "." (not at start/end)',
  });

export const RawGeneratorInputSchema = z.object({
  projectName: ProjectNameSchema,
  structure: ProjectStructureSchema.default('monorepo'),
  frontend: FrontendFrameworkSchema.default('nextjs'),
  backend: BackendFrameworkSchema,
  database: DatabaseOptionSchema,
  primaryDatabase: PrimaryDatabaseSchema.optional(),
  postgresPort: PortSchema.default(5432),
  mongodbPort: PortSchema.default(27017),
  redis: z.boolean().default(false),
  redisPort: PortSchema.default(6379),
  ai: z.boolean().default(false),
  aiRuntime: AiRuntimeSchema.optional(),
  aiProviders: z.array(AiProviderSchema).optional(),
  aiDefaultProvider: AiProviderSchema.optional(),
  aiVectorDatabase: PrimaryDatabaseSchema.optional(),
  aiPort: PortSchema.optional(),
  aiRedisPort: PortSchema.optional(),
  oauth: z.array(OAuthProviderSchema).default([]),
  install: z.boolean().default(false),
  overwrite: z.boolean().default(false),
  dryRun: z.boolean().default(false),
});

export type RawGeneratorInput = z.input<typeof RawGeneratorInputSchema>;

export interface GeneratorConfig {
  projectName: string;
  projectScope: string;
  structure: ProjectStructure;
  frontend: FrontendFramework;
  backend: BackendFramework;
  database: DatabaseOption;
  primaryDatabase: PrimaryDatabase;
  secondaryDatabase: PrimaryDatabase | null;
  hasPostgres: boolean;
  hasMongodb: boolean;
  postgresPort: number;
  mongodbPort: number;
  redis: boolean;
  redisPort: number;
  aiEnabled: boolean;
  aiRuntime: AiRuntime | null;
  aiQueue: AiQueue | null;
  aiProviders: AiProvider[];
  aiDefaultProvider: AiProvider | null;
  aiOperationalDatabase: PrimaryDatabase | null;
  aiVectorDatabase: PrimaryDatabase | null;
  aiDedicatedRedis: boolean;
  aiPort: number;
  aiRedisPort: number;
  oauthProviders: OAuthProvider[];
  hasOAuth: boolean;
  hasGoogleOAuth: boolean;
  hasGithubOAuth: boolean;
  install: boolean;
  overwrite: boolean;
  dryRun: boolean;
}

/**
 * Validates raw CLI/prompt options and derives normalized flags for template composition.
 */
export function resolveGeneratorConfig(raw: RawGeneratorInput): GeneratorConfig {
  const parsed = RawGeneratorInputSchema.parse(raw);

  let primaryDatabase: PrimaryDatabase;
  if (parsed.database === 'both') {
    if (!parsed.primaryDatabase) {
      throw new Error('primaryDatabase must be specified when database is "both"');
    }
    primaryDatabase = parsed.primaryDatabase;
  } else {
    if (parsed.primaryDatabase && parsed.primaryDatabase !== parsed.database) {
      throw new Error(
        `primaryDatabase ("${parsed.primaryDatabase}") is incompatible with database ("${parsed.database}")`
      );
    }
    primaryDatabase = parsed.database;
  }

  const hasPostgres = parsed.database === 'postgres' || parsed.database === 'both';
  const hasMongodb = parsed.database === 'mongodb' || parsed.database === 'both';

  let aiRuntime: AiRuntime | null = null;
  let aiQueue: AiQueue | null = null;
  let aiProviders: AiProvider[] = [];
  let aiDefaultProvider: AiProvider | null = null;
  let aiOperationalDatabase: PrimaryDatabase | null = null;
  let aiVectorDatabase: PrimaryDatabase | null = null;
  let aiDedicatedRedis = false;
  let aiPort = 8000;
  let aiRedisPort = 6380;

  if (!parsed.ai) {
    const unexpectedAiFlags: string[] = [];
    if (parsed.aiRuntime !== undefined) unexpectedAiFlags.push('aiRuntime');
    if (parsed.aiProviders !== undefined) unexpectedAiFlags.push('aiProviders');
    if (parsed.aiDefaultProvider !== undefined) unexpectedAiFlags.push('aiDefaultProvider');
    if (parsed.aiVectorDatabase !== undefined) unexpectedAiFlags.push('aiVectorDatabase');
    if (parsed.aiPort !== undefined) unexpectedAiFlags.push('aiPort');
    if (parsed.aiRedisPort !== undefined) unexpectedAiFlags.push('aiRedisPort');
    if (unexpectedAiFlags.length > 0) {
      throw new Error(
        `AI options (${unexpectedAiFlags.join(', ')}) cannot be specified when ai is disabled.`
      );
    }
  } else {
    aiRuntime = parsed.aiRuntime ?? 'typescript';
    aiQueue = aiRuntime === 'typescript' ? 'bullmq' : 'celery';
    aiProviders =
      parsed.aiProviders === undefined ? ['openai'] : normalizeAiProviders(parsed.aiProviders);
    if (aiProviders.length === 0) {
      throw new Error(
        'At least one AI provider must be selected when ai is enabled (openai, anthropic, or google-gemini).'
      );
    }
    if (parsed.aiDefaultProvider !== undefined) {
      if (!aiProviders.includes(parsed.aiDefaultProvider)) {
        throw new Error(
          `aiDefaultProvider ("${parsed.aiDefaultProvider}") must be included in aiProviders (${aiProviders.join(', ')}).`
        );
      }
      aiDefaultProvider = parsed.aiDefaultProvider;
    } else {
      aiDefaultProvider = aiProviders[0];
    }

    aiOperationalDatabase = primaryDatabase;
    if (parsed.database === 'both') {
      if (!parsed.aiVectorDatabase) {
        throw new Error(
          'aiVectorDatabase ("postgres" or "mongodb") must be specified when ai is enabled and database is "both".'
        );
      }
      aiVectorDatabase = parsed.aiVectorDatabase;
    } else {
      if (parsed.aiVectorDatabase && parsed.aiVectorDatabase !== parsed.database) {
        throw new Error(
          `aiVectorDatabase ("${parsed.aiVectorDatabase}") is incompatible with database ("${parsed.database}").`
        );
      }
      aiVectorDatabase = parsed.database;
    }

    aiDedicatedRedis = true;
    aiPort = parsed.aiPort ?? 8000;
    aiRedisPort = parsed.aiRedisPort ?? 6380;
  }

  const enabledPorts: Array<{ service: string; port: number }> = [];
  if (parsed.ai) {
    enabledPorts.push({ service: 'Web', port: 3000 });
    enabledPorts.push({ service: 'API', port: 4000 });
  }
  if (hasPostgres) enabledPorts.push({ service: 'PostgreSQL', port: parsed.postgresPort });
  if (hasMongodb) enabledPorts.push({ service: 'MongoDB', port: parsed.mongodbPort });
  if (parsed.redis) enabledPorts.push({ service: 'Redis', port: parsed.redisPort });
  if (parsed.ai) {
    enabledPorts.push({ service: 'AI Service', port: aiPort });
    enabledPorts.push({ service: 'AI Redis', port: aiRedisPort });
  }

  const seenPorts = new Map<number, string>();
  for (const entry of enabledPorts) {
    const existing = seenPorts.get(entry.port);
    if (existing) {
      throw new Error(
        `Duplicate host port ${entry.port} assigned to ${existing} and ${entry.service}. Assign distinct ports.`
      );
    }
    seenPorts.set(entry.port, entry.service);
  }

  const secondaryDatabase: PrimaryDatabase | null =
    parsed.database === 'both' ? (primaryDatabase === 'postgres' ? 'mongodb' : 'postgres') : null;

  const scopeSlug = parsed.projectName.replace(/[^a-z0-9-]/g, '-');

  const oauthProviders = normalizeOAuthProviders(parsed.oauth);
  const hasGoogleOAuth = oauthProviders.includes('google');
  const hasGithubOAuth = oauthProviders.includes('github');
  const hasOAuth = oauthProviders.length > 0;

  return {
    projectName: parsed.projectName,
    projectScope: `@${scopeSlug}`,
    structure: parsed.structure,
    frontend: parsed.frontend,
    backend: parsed.backend,
    database: parsed.database,
    primaryDatabase,
    secondaryDatabase,
    hasPostgres,
    hasMongodb,
    postgresPort: parsed.postgresPort,
    mongodbPort: parsed.mongodbPort,
    redis: parsed.redis,
    redisPort: parsed.redisPort,
    aiEnabled: parsed.ai,
    aiRuntime,
    aiQueue,
    aiProviders,
    aiDefaultProvider,
    aiOperationalDatabase,
    aiVectorDatabase,
    aiDedicatedRedis,
    aiPort,
    aiRedisPort,
    oauthProviders,
    hasOAuth,
    hasGoogleOAuth,
    hasGithubOAuth,
    install: parsed.install,
    overwrite: parsed.overwrite,
    dryRun: parsed.dryRun,
  };
}

export const PackageDeltaSchema = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});

export const EnvEntrySchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  comment: z.string().optional(),
});

export const DockerServiceFragmentSchema = z.object({
  serviceName: z.string().min(1),
  yaml: z.string().min(1),
  volumeName: z.string().optional(),
  override: z.boolean().optional(),
});

export const TemplateManifestSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  packageMerges: z.record(z.string(), PackageDeltaSchema).optional(),
  catalogAdditions: z.record(z.string(), z.string()).optional(),
  envVars: z.array(EnvEntrySchema).optional(),
  dockerServices: z.array(DockerServiceFragmentSchema).optional(),
  ignoreFiles: z.array(z.string()).optional(),
});

export type TemplateManifest = z.infer<typeof TemplateManifestSchema>;
export type PackageDelta = z.infer<typeof PackageDeltaSchema>;
export type EnvEntry = z.infer<typeof EnvEntrySchema>;
export type DockerServiceFragment = z.infer<typeof DockerServiceFragmentSchema>;
