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

  const enabledPorts: Array<{ service: string; port: number }> = [];
  if (hasPostgres) enabledPorts.push({ service: 'PostgreSQL', port: parsed.postgresPort });
  if (hasMongodb) enabledPorts.push({ service: 'MongoDB', port: parsed.mongodbPort });
  if (parsed.redis) enabledPorts.push({ service: 'Redis', port: parsed.redisPort });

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
