import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spinner } from '@clack/prompts';
import { generateProject, inspectTargetDir } from '@web-starter/generator-core';
import {
  AiProviderSchema,
  AiRuntimeSchema,
  BackendFrameworkSchema,
  DatabaseOptionSchema,
  FrontendFrameworkSchema,
  type AiProvider,
  type OAuthProvider,
  PortSchema,
  PrimaryDatabaseSchema,
  ProjectStructureSchema,
  parseAiProvidersSelection,
  parseOAuthSelection,
  resolveGeneratorConfig,
} from '@web-starter/schemas';
import { defineCommand, runMain } from 'citty';
import pc from 'picocolors';
import { ZodError, type ZodType } from 'zod';
import { confirmOverwrite, printSuccessOutro, runInteractivePrompts } from './prompts.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

const KNOWN_ARG_KEYS = new Set([
  '_',
  'projectName',
  'structure',
  'frontend',
  'backend',
  'b',
  'database',
  'd',
  'primary-db',
  'primaryDb',
  'postgres-port',
  'postgresPort',
  'mongodb-port',
  'mongodbPort',
  'ai',
  'ai-runtime',
  'aiRuntime',
  'ai-providers',
  'aiProviders',
  'ai-default-provider',
  'aiDefaultProvider',
  'ai-vector-db',
  'aiVectorDb',
  'ai-port',
  'aiPort',
  'ai-redis-port',
  'aiRedisPort',
  'redis',
  'redis-port',
  'redisPort',
  'oauth',
  'install',
  'overwrite',
  'dry-run',
  'dryRun',
  'help',
  'h',
  'version',
  'v',
]);

class CliUsageError extends Error {}

function formatFriendlyError(err: unknown): string {
  if (err instanceof ZodError) {
    return err.issues.map((issue) => issue.message).join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

function parseOptionFlag<T>(flagName: string, schema: ZodType<T>, raw: unknown): T | undefined {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues[0]?.message ?? `Invalid value ${JSON.stringify(raw)}`;
    throw new CliUsageError(`Invalid value for ${flagName}: ${detail}`);
  }
  return parsed.data;
}

function assertKnownArgs(args: Record<string, unknown>): void {
  for (const key of Object.keys(args)) {
    if (!KNOWN_ARG_KEYS.has(key)) {
      const prefix = key.length === 1 ? '-' : '--';
      throw new CliUsageError(
        `Unknown option "${prefix}${key}". Run "create-web-starter --help" for valid options.`
      );
    }
  }
  const positionals = Array.isArray(args._) ? args._ : [];
  if (positionals.length > 1) {
    throw new CliUsageError(
      `Unexpected extra argument(s): ${positionals.slice(1).join(' ')}. Only a single project directory is accepted.`
    );
  }
}

function resolveTemplatesRoot(): string {
  const candidates = [
    path.resolve(currentDir, '../templates'),
    path.resolve(currentDir, '../../templates'),
    path.resolve(currentDir, '../../../templates'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate templates directory. Checked: ${candidates.join(', ')}`);
}

function runPnpmInstall(cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child =
      process.platform === 'win32'
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'pnpm install'], {
            cwd,
            stdio: 'pipe',
            shell: false,
          })
        : spawn('pnpm', ['install'], {
            cwd,
            stdio: 'pipe',
            shell: false,
          });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pnpm install failed (exit ${code}): ${stderr.trim()}`));
    });
    child.on('error', reject);
  });
}

function readCliVersion(): string {
  try {
    const pkgUrl = new URL('../package.json', import.meta.url);
    const raw = fs.readFileSync(pkgUrl, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof parsed.version === 'string'
    ) {
      return parsed.version;
    }
  } catch {
    // Fallback if package.json is unavailable
  }
  return '0.2.0';
}

const main = defineCommand({
  meta: {
    name: 'create-web-starter',
    version: readCliVersion(),
    description:
      'Scaffold a modular full-stack Next.js + Express/NestJS + Postgres/MongoDB + Tailwind CSS v4 project.',
  },
  args: {
    projectName: {
      type: 'positional',
      description: 'Name / directory of the new project',
      required: false,
    },
    structure: {
      type: 'string',
      description: 'Project structure (monorepo | separate)',
    },
    frontend: {
      type: 'string',
      description: 'Frontend framework (nextjs)',
    },
    backend: {
      type: 'string',
      description: 'Backend framework (express | nestjs)',
      alias: 'b',
    },
    database: {
      type: 'string',
      description: 'Database selection (postgres | mongodb | both)',
      alias: 'd',
    },
    'primary-db': {
      type: 'string',
      description: 'Primary database when database=both (postgres | mongodb)',
    },
    'postgres-port': {
      type: 'string',
      description: 'PostgreSQL host port (default: 5432)',
    },
    'mongodb-port': {
      type: 'string',
      description: 'MongoDB host port (default: 27017)',
    },
    ai: {
      type: 'boolean',
      description: 'Enable independent AI service foundation (--ai / --no-ai)',
    },
    'ai-runtime': {
      type: 'string',
      description: 'AI service runtime (typescript | python)',
    },
    'ai-providers': {
      type: 'string',
      description: 'Enabled AI providers, comma-separated (openai,anthropic,google-gemini)',
    },
    'ai-default-provider': {
      type: 'string',
      description: 'Default AI provider (must be in --ai-providers)',
    },
    'ai-vector-db': {
      type: 'string',
      description: 'Vector database when database=both (postgres | mongodb)',
    },
    'ai-port': {
      type: 'string',
      description: 'AI service host port (default: 8000)',
    },
    'ai-redis-port': {
      type: 'string',
      description: 'Dedicated AI Redis host port (default: 6380)',
    },
    redis: {
      type: 'boolean',
      description: 'Enable or disable Redis (--redis / --no-redis)',
    },
    'redis-port': {
      type: 'string',
      description: 'Redis host port (default: 6379)',
    },
    oauth: {
      type: 'string',
      description: 'Social sign-in providers (none | google | github | both | google,github)',
    },
    install: {
      type: 'boolean',
      description: 'Run pnpm install after generation (--install / --no-install)',
    },
    overwrite: {
      type: 'boolean',
      description: 'Overwrite target directory if it already exists',
      default: false,
    },
    'dry-run': {
      type: 'boolean',
      description: 'Preview files to generate without writing to disk',
      default: false,
    },
  },
  async run({ args }) {
    try {
      assertKnownArgs(args as Record<string, unknown>);

      const parsedStructure = parseOptionFlag(
        '--structure',
        ProjectStructureSchema,
        args.structure
      );
      const parsedFrontend = parseOptionFlag('--frontend', FrontendFrameworkSchema, args.frontend);
      const parsedBackend = parseOptionFlag('--backend', BackendFrameworkSchema, args.backend);
      const parsedDatabase = parseOptionFlag('--database', DatabaseOptionSchema, args.database);
      const parsedPrimaryDb = parseOptionFlag(
        '--primary-db',
        PrimaryDatabaseSchema,
        args['primary-db']
      );
      const parsedPostgresPort = parseOptionFlag(
        '--postgres-port',
        PortSchema,
        args['postgres-port']
      );
      const parsedMongodbPort = parseOptionFlag('--mongodb-port', PortSchema, args['mongodb-port']);
      const parsedAiRuntime = parseOptionFlag('--ai-runtime', AiRuntimeSchema, args['ai-runtime']);
      const parsedAiDefaultProvider = parseOptionFlag(
        '--ai-default-provider',
        AiProviderSchema,
        args['ai-default-provider']
      );
      const parsedAiVectorDb = parseOptionFlag(
        '--ai-vector-db',
        PrimaryDatabaseSchema,
        args['ai-vector-db']
      );
      const parsedAiPort = parseOptionFlag('--ai-port', PortSchema, args['ai-port']);
      const parsedAiRedisPort = parseOptionFlag(
        '--ai-redis-port',
        PortSchema,
        args['ai-redis-port']
      );
      let parsedAiProviders: AiProvider[] | undefined;
      if (args['ai-providers'] !== undefined) {
        try {
          parsedAiProviders = parseAiProvidersSelection(args['ai-providers']);
        } catch (err) {
          throw new CliUsageError(formatFriendlyError(err));
        }
      }
      const parsedRedisPort = parseOptionFlag('--redis-port', PortSchema, args['redis-port']);
      let parsedOAuth: OAuthProvider[] | undefined;
      if (args.oauth !== undefined) {
        try {
          parsedOAuth = parseOAuthSelection(args.oauth);
        } catch (err) {
          throw new CliUsageError(formatFriendlyError(err));
        }
      }

      if (
        parsedDatabase &&
        parsedDatabase !== 'both' &&
        parsedPrimaryDb &&
        parsedPrimaryDb !== parsedDatabase
      ) {
        throw new CliUsageError(
          `--primary-db "${parsedPrimaryDb}" is incompatible with --database "${parsedDatabase}".`
        );
      }

      const hasAllRequiredFlags = Boolean(
        args.projectName &&
        parsedBackend &&
        parsedDatabase &&
        (parsedDatabase !== 'both' || parsedPrimaryDb) &&
        (!args.ai || parsedDatabase !== 'both' || parsedAiVectorDb)
      );

      if (!hasAllRequiredFlags && !process.stdin.isTTY) {
        const missing: string[] = [];
        if (!args.projectName) missing.push('<project-name>');
        if (!parsedBackend) missing.push('--backend <express|nestjs>');
        if (!parsedDatabase) missing.push('--database <postgres|mongodb|both>');
        if (parsedDatabase === 'both' && !parsedPrimaryDb) {
          missing.push('--primary-db <postgres|mongodb>');
        }
        if (args.ai && parsedDatabase === 'both' && !parsedAiVectorDb) {
          missing.push('--ai-vector-db <postgres|mongodb>');
        }
        throw new CliUsageError(
          `Incomplete arguments in non-interactive mode. Missing: ${missing.join(', ')}. Run with --help for usage.`
        );
      }

      const rawInput = hasAllRequiredFlags
        ? {
            projectName: args.projectName!,
            structure: parsedStructure ?? 'monorepo',
            frontend: parsedFrontend ?? 'nextjs',
            backend: parsedBackend!,
            database: parsedDatabase!,
            primaryDatabase: parsedPrimaryDb,
            postgresPort: parsedPostgresPort ?? 5432,
            mongodbPort: parsedMongodbPort ?? 27017,
            ai: args.ai ?? false,
            aiRuntime: parsedAiRuntime,
            aiProviders: parsedAiProviders,
            aiDefaultProvider: parsedAiDefaultProvider,
            aiVectorDatabase: parsedAiVectorDb,
            aiPort: parsedAiPort,
            aiRedisPort: parsedAiRedisPort,
            redis: args.redis ?? false,
            redisPort: parsedRedisPort ?? 6379,
            oauth: parsedOAuth ?? [],
            install: args.install ?? false,
            overwrite: args.overwrite,
            dryRun: args['dry-run'],
          }
        : await runInteractivePrompts({
            projectName: args.projectName,
            structure: parsedStructure,
            frontend: parsedFrontend,
            backend: parsedBackend,
            database: parsedDatabase,
            primaryDb: parsedPrimaryDb,
            postgresPort: parsedPostgresPort,
            mongodbPort: parsedMongodbPort,
            ai: args.ai,
            aiRuntime: parsedAiRuntime,
            aiProviders: parsedAiProviders,
            aiDefaultProvider: parsedAiDefaultProvider,
            aiVectorDb: parsedAiVectorDb,
            aiPort: parsedAiPort,
            aiRedisPort: parsedAiRedisPort,
            redis: args.redis,
            redisPort: parsedRedisPort,
            oauth: parsedOAuth,
            install: args.install,
            overwrite: args.overwrite,
            dryRun: args['dry-run'],
          });

      let config;
      try {
        config = resolveGeneratorConfig(rawInput);
      } catch (err) {
        throw new CliUsageError(formatFriendlyError(err));
      }

      const targetDir = path.resolve(process.cwd(), config.projectName);

      if (!config.dryRun && !config.overwrite) {
        const dirStatus = await inspectTargetDir(targetDir);
        if (dirStatus.exists && !dirStatus.isEmpty) {
          if (hasAllRequiredFlags || !process.stdin.isTTY) {
            throw new CliUsageError(
              `Target directory "${targetDir}" exists and is not empty. Pass --overwrite.`
            );
          }
          const ok = await confirmOverwrite(targetDir);
          if (!ok) {
            process.exit(0);
          }
          config.overwrite = true;
        }
      }

      const templatesRoot = resolveTemplatesRoot();
      const spin = hasAllRequiredFlags ? null : spinner();
      spin?.start('Scaffolding project...');

      const result = await generateProject({
        config,
        templatesRoot,
        targetDir,
        onProgress: (msg) => spin?.message(msg),
      });

      if (config.dryRun) {
        spin?.stop('Dry run complete');
        console.log(pc.bold(`\nDry run preview for ${config.projectName}:`));
        console.log(`Layers: ${result.layersApplied.join(', ')}`);
        console.log(`Files (${result.filesWritten.length}):`);
        for (const file of result.filesWritten) {
          console.log(`  ${pc.cyan('+')} ${file}`);
        }
        return;
      }

      spin?.stop(`Scaffolded ${result.filesWritten.length} files`);

      let installed = false;
      if (config.install) {
        const installSpin = hasAllRequiredFlags ? null : spinner();
        installSpin?.start(
          config.structure === 'separate'
            ? 'Installing backend and frontend dependencies via pnpm...'
            : 'Installing workspace dependencies via pnpm...'
        );
        try {
          if (config.structure === 'separate') {
            await runPnpmInstall(path.join(targetDir, 'backend'));
            await runPnpmInstall(path.join(targetDir, 'frontend'));
            if (config.aiEnabled && config.aiRuntime === 'typescript') {
              await runPnpmInstall(path.join(targetDir, 'ai-service'));
            }
          } else {
            await runPnpmInstall(targetDir);
          }
          installed = true;
          installSpin?.stop('Dependencies installed');
        } catch (err) {
          installSpin?.stop('Dependency installation failed');
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(pc.yellow(msg));
          console.warn(
            pc.yellow(
              config.structure === 'separate'
                ? config.aiEnabled && config.aiRuntime === 'typescript'
                  ? 'You can retry manually with `pnpm --dir backend install && pnpm --dir frontend install && pnpm --dir ai-service install`.'
                  : 'You can retry manually with `pnpm --dir backend install && pnpm --dir frontend install`.'
                : 'You can retry manually with `pnpm install`.'
            )
          );
        }
      }

      if (hasAllRequiredFlags) {
        console.log(
          pc.green(`Scaffolded ${config.projectName} (${result.filesWritten.length} files)`)
        );
      } else {
        printSuccessOutro({
          structure: config.structure,
          projectScope: config.projectScope,
          projectName: config.projectName,
          targetDir,
          installed,
          hasPostgres: config.hasPostgres,
          oauthProviders: config.oauthProviders,
          aiEnabled: config.aiEnabled,
          aiRuntime: config.aiRuntime ?? undefined,
        });
      }
    } catch (err) {
      if (err instanceof CliUsageError || err instanceof ZodError) {
        console.error(pc.red(`Error: ${formatFriendlyError(err)}`));
        process.exit(1);
      }
      console.error(pc.red(`Error: ${formatFriendlyError(err)}`));
      process.exit(1);
    }
  },
});

void runMain(main);
