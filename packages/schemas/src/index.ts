import { z } from 'zod';

export const FrontendFrameworkSchema = z.enum(['nextjs']);
export type FrontendFramework = z.infer<typeof FrontendFrameworkSchema>;

export const BackendFrameworkSchema = z.enum(['express', 'nestjs']);
export type BackendFramework = z.infer<typeof BackendFrameworkSchema>;

export const DatabaseOptionSchema = z.enum(['postgres', 'mongodb', 'both']);
export type DatabaseOption = z.infer<typeof DatabaseOptionSchema>;

export const PrimaryDatabaseSchema = z.enum(['postgres', 'mongodb']);
export type PrimaryDatabase = z.infer<typeof PrimaryDatabaseSchema>;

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
  frontend: FrontendFrameworkSchema.default('nextjs'),
  backend: BackendFrameworkSchema,
  database: DatabaseOptionSchema,
  primaryDatabase: PrimaryDatabaseSchema.optional(),
  redis: z.boolean().default(false),
  install: z.boolean().default(false),
  overwrite: z.boolean().default(false),
  dryRun: z.boolean().default(false),
});

export type RawGeneratorInput = z.input<typeof RawGeneratorInputSchema>;

export interface GeneratorConfig {
  projectName: string;
  projectScope: string;
  frontend: FrontendFramework;
  backend: BackendFramework;
  database: DatabaseOption;
  primaryDatabase: PrimaryDatabase;
  secondaryDatabase: PrimaryDatabase | null;
  hasPostgres: boolean;
  hasMongodb: boolean;
  redis: boolean;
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

  const secondaryDatabase: PrimaryDatabase | null =
    parsed.database === 'both' ? (primaryDatabase === 'postgres' ? 'mongodb' : 'postgres') : null;

  const scopeSlug = parsed.projectName.replace(/[^a-z0-9-]/g, '-');

  return {
    projectName: parsed.projectName,
    projectScope: `@${scopeSlug}`,
    frontend: parsed.frontend,
    backend: parsed.backend,
    database: parsed.database,
    primaryDatabase,
    secondaryDatabase,
    hasPostgres: parsed.database === 'postgres' || parsed.database === 'both',
    hasMongodb: parsed.database === 'mongodb' || parsed.database === 'both',
    redis: parsed.redis,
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
