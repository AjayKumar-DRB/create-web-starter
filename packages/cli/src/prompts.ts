import { cancel, confirm, intro, isCancel, outro, select, text } from '@clack/prompts';
import {
  type BackendFramework,
  type DatabaseOption,
  type FrontendFramework,
  type PrimaryDatabase,
  ProjectNameSchema,
  type RawGeneratorInput,
} from '@web-starter/schemas';
import pc from 'picocolors';

export interface PartialCliFlags {
  projectName?: string;
  frontend?: FrontendFramework;
  backend?: BackendFramework;
  database?: DatabaseOption;
  primaryDb?: PrimaryDatabase;
  redis?: boolean;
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

  const redis =
    flags.redis !== undefined
      ? flags.redis
      : unwrapPrompt<boolean>(
          await confirm({
            message: 'Enable Redis (caching, rate limiting, session cache)?',
            initialValue: true,
          })
        );

  const install =
    flags.install !== undefined
      ? flags.install
      : unwrapPrompt<boolean>(
          await confirm({
            message: 'Install workspace dependencies with pnpm now?',
            initialValue: true,
          })
        );

  return {
    projectName,
    frontend,
    backend,
    database,
    primaryDatabase,
    redis,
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

export function printSuccessOutro(
  projectScope: string,
  projectName: string,
  targetDir: string,
  installed: boolean,
  hasPostgres: boolean
): void {
  const steps = [
    `cd ${projectName}`,
    'cp .env.example .env',
    'docker compose -f infrastructure/docker-compose.yml up -d',
    ...(hasPostgres ? ['pnpm db:migrate'] : []),
    `pnpm --filter ${projectScope}/api seed:admin`,
    ...(installed ? [] : ['pnpm install']),
    'pnpm dev',
  ];

  outro(
    `${pc.green('Ready!')} Created ${pc.bold(projectName)} at ${pc.dim(targetDir)}\n\n` +
      pc.bold('Next steps:\n') +
      steps.map((s) => `  ${pc.cyan(s)}`).join('\n')
  );
}
