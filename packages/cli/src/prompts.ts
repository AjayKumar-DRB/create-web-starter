import { cancel, confirm, intro, isCancel, multiselect, outro, select, text } from '@clack/prompts';
import {
  type AiProvider,
  type AiRuntime,
  type BackendFramework,
  type DatabaseOption,
  type FrontendFramework,
  type OAuthProvider,
  PortSchema,
  type PrimaryDatabase,
  ProjectNameSchema,
  type ProjectStructure,
  type RawGeneratorInput,
} from '@web-starter/schemas';
import pc from 'picocolors';

export interface PartialCliFlags {
  projectName?: string;
  structure?: ProjectStructure;
  frontend?: FrontendFramework;
  backend?: BackendFramework;
  database?: DatabaseOption;
  primaryDb?: PrimaryDatabase;
  postgresPort?: number;
  mongodbPort?: number;
  ai?: boolean;
  aiRuntime?: AiRuntime;
  aiProviders?: AiProvider[];
  aiDefaultProvider?: AiProvider;
  aiVectorDb?: PrimaryDatabase;
  aiPort?: number;
  aiRedisPort?: number;
  redis?: boolean;
  redisPort?: number;
  oauth?: OAuthProvider[];
  install?: boolean;
  overwrite?: boolean;
  dryRun?: boolean;
}

function unwrapPrompt<T extends string | boolean>(value: T | symbol): T {
  if (isCancel(value) || typeof value === 'symbol') {
    cancel('Operation cancelled.');
    process.exit(0);
  }
  return value;
}

async function promptHostPort(
  serviceLabel: string,
  defaultPort: number,
  usedPorts: Array<{ service: string; port: number }>
): Promise<number> {
  const raw = unwrapPrompt<string>(
    await text({
      message: `${serviceLabel} host port:`,
      placeholder: String(defaultPort),
      defaultValue: String(defaultPort),
      validate: (val) => {
        const trimmed = (val ?? '').trim();
        const candidate = trimmed === '' ? defaultPort : trimmed;
        const parsed = PortSchema.safeParse(candidate);
        if (!parsed.success) {
          return parsed.error.issues[0]?.message ?? 'Port must be an integer between 1 and 65535';
        }
        const conflict = usedPorts.find((entry) => entry.port === parsed.data);
        if (conflict) {
          return `Port ${parsed.data} is already assigned to ${conflict.service}. Choose a distinct port.`;
        }
        return undefined;
      },
    })
  );

  const trimmed = raw.trim();
  const port = trimmed === '' ? defaultPort : PortSchema.parse(trimmed);
  usedPorts.push({ service: serviceLabel, port });
  return port;
}

export async function runInteractivePrompts(flags: PartialCliFlags): Promise<RawGeneratorInput> {
  intro(pc.bgBlue(pc.white(' create-web-starter ')) + ' Full-stack project generator');

  let projectName = flags.projectName;
  if (!projectName) {
    projectName = unwrapPrompt<string>(
      await text({
        message: 'Project name:',
        placeholder: 'my-web-app',
        defaultValue: 'my-web-app',
        validate: (val) => {
          const res = ProjectNameSchema.safeParse(val);
          return res.success ? undefined : res.error.issues[0]?.message;
        },
      })
    );
  }

  const structure =
    flags.structure ??
    unwrapPrompt<ProjectStructure>(
      await select<ProjectStructure>({
        message: 'Select project structure:',
        options: [
          {
            value: 'monorepo',
            label: 'Monorepo (pnpm workspace — apps/web, apps/api, packages/*)',
          },
          {
            value: 'separate',
            label: 'Separate folders (standalone frontend/ and backend/)',
          },
        ],
      })
    );

  const frontend =
    flags.frontend ??
    unwrapPrompt<FrontendFramework>(
      await select<FrontendFramework>({
        message: 'Select frontend framework:',
        options: [
          {
            value: 'nextjs',
            label: 'Next.js 16 (App Router, React 19, Tailwind CSS v4)',
          },
        ],
      })
    );

  const backend =
    flags.backend ??
    unwrapPrompt<BackendFramework>(
      await select<BackendFramework>({
        message: 'Select backend framework:',
        options: [
          { value: 'express', label: 'Express 5 (Minimal, fast TS adapter)' },
          { value: 'nestjs', label: 'NestJS 11 (Modular DI, Guards & Filters)' },
        ],
      })
    );

  const database =
    flags.database ??
    unwrapPrompt<DatabaseOption>(
      await select<DatabaseOption>({
        message: 'Select database setup:',
        options: [
          { value: 'postgres', label: 'PostgreSQL (Prisma 7)' },
          { value: 'mongodb', label: 'MongoDB (Mongoose 9)' },
          { value: 'both', label: 'Both (PostgreSQL + MongoDB)' },
        ],
      })
    );

  let primaryDatabase: PrimaryDatabase | undefined = flags.primaryDb;
  if (database === 'both' && !primaryDatabase) {
    primaryDatabase = unwrapPrompt<PrimaryDatabase>(
      await select<PrimaryDatabase>({
        message: 'Which database should own core Auth & Theme data?',
        options: [
          { value: 'postgres', label: 'PostgreSQL (Primary)' },
          { value: 'mongodb', label: 'MongoDB (Primary)' },
        ],
      })
    );
  }

  const hasPostgres = database === 'postgres' || database === 'both';
  const hasMongodb = database === 'mongodb' || database === 'both';
  const usedPorts: Array<{ service: string; port: number }> = [];

  let postgresPort = flags.postgresPort ?? 5432;
  if (hasPostgres) {
    if (flags.postgresPort !== undefined) {
      usedPorts.push({ service: 'PostgreSQL', port: flags.postgresPort });
    } else {
      postgresPort = await promptHostPort('PostgreSQL', 5432, usedPorts);
    }
  }

  let mongodbPort = flags.mongodbPort ?? 27017;
  if (hasMongodb) {
    if (flags.mongodbPort !== undefined) {
      usedPorts.push({ service: 'MongoDB', port: flags.mongodbPort });
    } else {
      mongodbPort = await promptHostPort('MongoDB', 27017, usedPorts);
    }
  }

  const ai =
    flags.ai !== undefined
      ? flags.ai
      : unwrapPrompt<boolean>(
          await confirm({
            message:
              'Enable independent AI service foundation (Fastify/FastAPI, BYOK, RAG, queues)?',
            initialValue: false,
          })
        );

  let aiRuntime: AiRuntime | undefined = flags.aiRuntime;
  let aiProviders: AiProvider[] | undefined = flags.aiProviders;
  let aiDefaultProvider: AiProvider | undefined = flags.aiDefaultProvider;
  let aiVectorDb: PrimaryDatabase | undefined = flags.aiVectorDb;
  let aiPort = flags.aiPort ?? 8000;
  let aiRedisPort = flags.aiRedisPort ?? 6380;

  if (ai) {
    aiRuntime =
      flags.aiRuntime ??
      unwrapPrompt<AiRuntime>(
        await select<AiRuntime>({
          message: 'Select AI service runtime (independent of backend):',
          options: [
            { value: 'typescript', label: 'TypeScript (Fastify 5, LangChain.js, BullMQ)' },
            { value: 'python', label: 'Python (FastAPI, LangChain, Celery)' },
          ],
        })
      );

    if (flags.aiProviders === undefined) {
      const pickedProviders = await multiselect<AiProvider>({
        message: 'Select AI providers (Space to toggle, at least one required):',
        required: true,
        initialValues: ['openai'],
        options: [
          { value: 'openai', label: 'OpenAI' },
          { value: 'anthropic', label: 'Anthropic (chat-only)' },
          { value: 'google-gemini', label: 'Google Gemini' },
        ],
      });
      if (isCancel(pickedProviders)) {
        cancel('Operation cancelled.');
        process.exit(0);
      }
      aiProviders = pickedProviders;
    }

    if (aiProviders && aiProviders.length > 1 && !aiDefaultProvider) {
      aiDefaultProvider = unwrapPrompt<AiProvider>(
        await select<AiProvider>({
          message: 'Select default AI provider:',
          options: aiProviders.map((p) => ({ value: p, label: p })),
        })
      );
    } else if (aiProviders && aiProviders.length === 1 && !aiDefaultProvider) {
      aiDefaultProvider = aiProviders[0];
    }

    if (database === 'both' && !aiVectorDb) {
      aiVectorDb = unwrapPrompt<PrimaryDatabase>(
        await select<PrimaryDatabase>({
          message: 'Select vector database for AI embeddings:',
          options: [
            { value: 'postgres', label: 'PostgreSQL (pgvector)' },
            { value: 'mongodb', label: 'MongoDB (Vector Search / Atlas Local)' },
          ],
        })
      );
    }

    usedPorts.push({ service: 'Web', port: 3000 });
    usedPorts.push({ service: 'API', port: 4000 });

    if (flags.aiPort !== undefined) {
      usedPorts.push({ service: 'AI Service', port: flags.aiPort });
    } else {
      aiPort = await promptHostPort('AI Service', 8000, usedPorts);
    }

    if (flags.aiRedisPort !== undefined) {
      usedPorts.push({ service: 'AI Redis', port: flags.aiRedisPort });
    } else {
      aiRedisPort = await promptHostPort('AI Redis', 6380, usedPorts);
    }

    const queueLabel = aiRuntime === 'python' ? 'Celery' : 'BullMQ';
    console.log(
      pc.dim(
        `  Note: Dedicated ai-redis (host ${aiRedisPort} / Compose ai-redis:6379) and ${queueLabel} are auto-enabled. App Redis stays separate.`
      )
    );
  }

  // Only prompt for optional App Redis when AI is disabled (Rev. 5.3 Section C).
  const redis =
    flags.redis !== undefined
      ? flags.redis
      : ai
        ? false
        : unwrapPrompt<boolean>(
            await confirm({
              message: 'Enable Redis (caching, rate limiting, session cache)?',
              initialValue: true,
            })
          );

  let redisPort = flags.redisPort ?? 6379;
  if (redis) {
    if (flags.redisPort !== undefined) {
      usedPorts.push({ service: 'Redis', port: flags.redisPort });
    } else {
      redisPort = await promptHostPort('Redis', 6379, usedPorts);
    }
  }

  let oauth: OAuthProvider[] = flags.oauth ?? [];
  if (flags.oauth === undefined) {
    const picked = await multiselect<OAuthProvider>({
      message: 'Enable social sign-in providers? (Space to select, Enter for none)',
      required: false,
      initialValues: [],
      options: [
        { value: 'google', label: 'Google (OIDC + PKCE)' },
        { value: 'github', label: 'GitHub (OAuth 2.0 + PKCE)' },
      ],
    });
    if (isCancel(picked)) {
      cancel('Operation cancelled.');
      process.exit(0);
    }
    oauth = picked;
  }

  const install =
    flags.install !== undefined
      ? flags.install
      : unwrapPrompt<boolean>(
          await confirm({
            message: 'Install dependencies with pnpm now?',
            initialValue: true,
          })
        );

  return {
    projectName,
    structure,
    frontend,
    backend,
    database,
    primaryDatabase,
    postgresPort,
    mongodbPort,
    redis,
    redisPort,
    ...(ai
      ? {
          ai: true,
          aiRuntime,
          aiProviders,
          aiDefaultProvider,
          aiVectorDatabase: aiVectorDb,
          aiPort,
          aiRedisPort,
        }
      : { ai: false }),
    oauth,
    install,
    overwrite: flags.overwrite ?? false,
    dryRun: flags.dryRun ?? false,
  };
}

export async function confirmOverwrite(targetDir: string): Promise<boolean> {
  const answer = await confirm({
    message: `Directory ${pc.cyan(targetDir)} already exists and is not empty. Overwrite?`,
    initialValue: false,
  });
  if (isCancel(answer) || !answer) {
    cancel('Aborted without modifying existing directory.');
    return false;
  }
  return true;
}

export function printSuccessOutro(options: {
  structure: ProjectStructure;
  projectScope: string;
  projectName: string;
  targetDir: string;
  installed: boolean;
  hasPostgres: boolean;
  oauthProviders?: OAuthProvider[];
  aiEnabled?: boolean;
  aiRuntime?: AiRuntime;
}): void {
  const {
    structure,
    projectScope,
    projectName,
    targetDir,
    installed,
    hasPostgres,
    oauthProviders = [],
    aiEnabled = false,
    aiRuntime,
  } = options;

  const oauthHints: string[] = [];
  if (oauthProviders.length > 0) {
    const envFile = structure === 'separate' ? 'backend/.env' : '.env';
    oauthHints.push(
      `Generate OAUTH_STATE_SECRET (openssl rand -hex 32) and configure ${oauthProviders.join(', ').toUpperCase()} credentials in ${envFile}`
    );
  }

  const aiHints: string[] = [];
  if (aiEnabled) {
    if (structure === 'separate') {
      aiHints.push(
        'Copy ai-service/.env.example -> ai-service/.env (and ai-service/.env.migrate.example -> ai-service/.env.migrate)'
      );
      if (aiRuntime === 'python') {
        aiHints.push('Install Python AI service dependencies (see README.md)');
      }
    }
    aiHints.push(
      'Run AI migrations: node infrastructure/compose.mjs --profile migrate up ai-migrate'
    );
  }

  const steps =
    structure === 'separate'
      ? [
          `cd ${projectName}`,
          'Copy backend/.env.example -> backend/.env and frontend/.env.example -> frontend/.env',
          ...oauthHints,
          ...aiHints,
          ...(installed
            ? []
            : [
                aiEnabled && aiRuntime === 'typescript'
                  ? 'pnpm --dir backend install && pnpm --dir frontend install && pnpm --dir ai-service install'
                  : 'pnpm --dir backend install && pnpm --dir frontend install',
              ]),
          'node infrastructure/compose.mjs up -d',
          ...(hasPostgres ? ['pnpm --dir backend db:migrate'] : []),
          'pnpm --dir backend seed:admin',
          'pnpm --dir backend dev   (and in a second terminal: pnpm --dir frontend dev)',
        ]
      : [
          `cd ${projectName}`,
          'Copy .env.example -> .env  (e.g., cp .env.example .env)',
          ...oauthHints,
          ...aiHints,
          ...(installed ? [] : ['pnpm install']),
          'pnpm infra:up',
          ...(hasPostgres ? ['pnpm db:migrate'] : []),
          `pnpm --filter ${projectScope}/api seed:admin`,
          'pnpm dev',
        ];

  outro(
    `${pc.green('Ready!')} Created ${pc.bold(projectName)} (${structure}) at ${pc.dim(targetDir)}\n\n` +
      pc.bold('Next steps:\n') +
      steps.map((s) => `  ${pc.cyan(s)}`).join('\n')
  );
}
