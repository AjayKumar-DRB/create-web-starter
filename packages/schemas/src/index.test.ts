import { describe, expect, it } from 'vitest';
import {
  DockerServiceFragmentSchema,
  ProjectNameSchema,
  parseAiProvidersSelection,
  resolveGeneratorConfig,
} from './index.js';

describe('GeneratorConfig schemas', () => {
  it('validates npm-safe project names', () => {
    expect(ProjectNameSchema.safeParse('my-saas-app').success).toBe(true);
    expect(ProjectNameSchema.safeParse('MyApp').success).toBe(false);
    expect(ProjectNameSchema.safeParse('-invalid').success).toBe(false);
    expect(ProjectNameSchema.safeParse('').success).toBe(false);
  });

  it('derives single-database primaryDatabase automatically', () => {
    const pg = resolveGeneratorConfig({
      projectName: 'demo-pg',
      backend: 'express',
      database: 'postgres',
    });
    expect(pg.primaryDatabase).toBe('postgres');
    expect(pg.secondaryDatabase).toBeNull();
    expect(pg.hasPostgres).toBe(true);
    expect(pg.hasMongodb).toBe(false);

    const mongo = resolveGeneratorConfig({
      projectName: 'demo-mongo',
      backend: 'nestjs',
      database: 'mongodb',
    });
    expect(mongo.primaryDatabase).toBe('mongodb');
    expect(mongo.secondaryDatabase).toBeNull();
    expect(mongo.hasPostgres).toBe(false);
    expect(mongo.hasMongodb).toBe(true);
  });

  it('requires primaryDatabase when database is both', () => {
    expect(() =>
      resolveGeneratorConfig({
        projectName: 'demo-both',
        backend: 'express',
        database: 'both',
      })
    ).toThrow(/primaryDatabase/);

    const both = resolveGeneratorConfig({
      projectName: 'demo-both',
      backend: 'nestjs',
      database: 'both',
      primaryDatabase: 'mongodb',
      redis: true,
    });
    expect(both.primaryDatabase).toBe('mongodb');
    expect(both.secondaryDatabase).toBe('postgres');
    expect(both.redis).toBe(true);
  });

  it('rejects mismatched primaryDatabase on single-DB selection', () => {
    expect(() =>
      resolveGeneratorConfig({
        projectName: 'bad-primary',
        backend: 'express',
        database: 'postgres',
        primaryDatabase: 'mongodb',
      })
    ).toThrow(/incompatible/);
  });

  it('defaults structure to monorepo and validates host ports & duplicate ports', () => {
    const defaults = resolveGeneratorConfig({
      projectName: 'port-defaults',
      backend: 'express',
      database: 'postgres',
    });
    expect(defaults.structure).toBe('monorepo');
    expect(defaults.postgresPort).toBe(5432);
    expect(defaults.mongodbPort).toBe(27017);
    expect(defaults.redisPort).toBe(6379);

    const custom = resolveGeneratorConfig({
      projectName: 'port-custom',
      structure: 'separate',
      backend: 'nestjs',
      database: 'both',
      primaryDatabase: 'postgres',
      postgresPort: 5433,
      mongodbPort: 27018,
      redis: true,
      redisPort: 6380,
    });
    expect(custom.structure).toBe('separate');
    expect(custom.postgresPort).toBe(5433);
    expect(custom.mongodbPort).toBe(27018);
    expect(custom.redisPort).toBe(6380);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'port-range',
        backend: 'express',
        database: 'postgres',
        postgresPort: 70000,
      })
    ).toThrow();

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'port-dup-db',
        backend: 'express',
        database: 'both',
        primaryDatabase: 'postgres',
        postgresPort: 5432,
        mongodbPort: 5432,
      })
    ).toThrow(/Duplicate host port 5432/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'port-dup-redis',
        backend: 'express',
        database: 'postgres',
        postgresPort: 6379,
        redis: true,
        redisPort: 6379,
      })
    ).toThrow(/Duplicate host port 6379/);
  });

  it('defaults oauth to disabled and normalizes google, github, and both selections', () => {
    const none = resolveGeneratorConfig({
      projectName: 'oauth-none',
      backend: 'express',
      database: 'postgres',
    });
    expect(none.oauthProviders).toEqual([]);
    expect(none.hasOAuth).toBe(false);
    expect(none.hasGoogleOAuth).toBe(false);
    expect(none.hasGithubOAuth).toBe(false);

    const googleOnly = resolveGeneratorConfig({
      projectName: 'oauth-google',
      backend: 'express',
      database: 'postgres',
      oauth: ['google', 'google'],
    });
    expect(googleOnly.oauthProviders).toEqual(['google']);
    expect(googleOnly.hasOAuth).toBe(true);
    expect(googleOnly.hasGoogleOAuth).toBe(true);
    expect(googleOnly.hasGithubOAuth).toBe(false);

    const both = resolveGeneratorConfig({
      projectName: 'oauth-both',
      backend: 'nestjs',
      database: 'mongodb',
      oauth: ['github', 'google'],
    });
    expect(both.oauthProviders).toEqual(['google', 'github']);
    expect(both.hasOAuth).toBe(true);
    expect(both.hasGoogleOAuth).toBe(true);
    expect(both.hasGithubOAuth).toBe(true);
  });

  it('defaults AI to disabled and rejects AI options when AI is disabled', () => {
    const disabled = resolveGeneratorConfig({
      projectName: 'no-ai',
      backend: 'express',
      database: 'postgres',
    });
    expect(disabled.aiEnabled).toBe(false);
    expect(disabled.aiRuntime).toBeNull();
    expect(disabled.aiQueue).toBeNull();
    expect(disabled.aiProviders).toEqual([]);
    expect(disabled.aiDefaultProvider).toBeNull();
    expect(disabled.aiOperationalDatabase).toBeNull();
    expect(disabled.aiVectorDatabase).toBeNull();
    expect(disabled.aiDedicatedRedis).toBe(false);
    expect(disabled.aiPort).toBe(8000);
    expect(disabled.aiRedisPort).toBe(6380);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'bad-ai-flag',
        backend: 'express',
        database: 'postgres',
        aiRuntime: 'python',
      })
    ).toThrow(/cannot be specified when ai is disabled/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'bad-ai-redis-port',
        backend: 'express',
        database: 'postgres',
        aiRedisPort: 6385,
      })
    ).toThrow(/aiRedisPort/);
  });

  it('derives AI runtime, queue, dedicated ai-redis, providers, and DBs independently of app Redis', () => {
    const tsAi = resolveGeneratorConfig({
      projectName: 'ts-ai-app',
      backend: 'express',
      database: 'postgres',
      ai: true,
    });
    expect(tsAi.aiEnabled).toBe(true);
    expect(tsAi.aiRuntime).toBe('typescript');
    expect(tsAi.aiQueue).toBe('bullmq');
    expect(tsAi.aiProviders).toEqual(['openai']);
    expect(tsAi.aiDefaultProvider).toBe('openai');
    expect(tsAi.aiOperationalDatabase).toBe('postgres');
    expect(tsAi.aiVectorDatabase).toBe('postgres');
    expect(tsAi.aiDedicatedRedis).toBe(true);
    expect(tsAi.redis).toBe(false);
    expect(tsAi.aiPort).toBe(8000);
    expect(tsAi.aiRedisPort).toBe(6380);

    const pyAiBoth = resolveGeneratorConfig({
      projectName: 'py-ai-both',
      structure: 'separate',
      backend: 'nestjs',
      database: 'both',
      primaryDatabase: 'postgres',
      redis: true,
      redisPort: 6379,
      ai: true,
      aiRuntime: 'python',
      aiProviders: ['google-gemini', 'openai', 'openai'],
      aiDefaultProvider: 'google-gemini',
      aiVectorDatabase: 'mongodb',
      aiPort: 8100,
      aiRedisPort: 6381,
    });
    expect(pyAiBoth.aiRuntime).toBe('python');
    expect(pyAiBoth.aiQueue).toBe('celery');
    expect(pyAiBoth.aiProviders).toEqual(['openai', 'google-gemini']);
    expect(pyAiBoth.aiDefaultProvider).toBe('google-gemini');
    expect(pyAiBoth.aiOperationalDatabase).toBe('postgres');
    expect(pyAiBoth.aiVectorDatabase).toBe('mongodb');
    expect(pyAiBoth.aiDedicatedRedis).toBe(true);
    expect(pyAiBoth.redis).toBe(true);
    expect(pyAiBoth.redisPort).toBe(6379);
    expect(pyAiBoth.aiRedisPort).toBe(6381);
  });

  it('validates AI providers, vector DB, and host port conflicts', () => {
    expect(parseAiProvidersSelection('google-gemini, openai')).toEqual(['openai', 'google-gemini']);
    expect(() => parseAiProvidersSelection('')).toThrow(/cannot be empty/);
    expect(() => parseAiProvidersSelection('openai,unknown')).toThrow(/Invalid AI provider/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'ai-no-providers',
        backend: 'express',
        database: 'postgres',
        ai: true,
        aiProviders: [],
      })
    ).toThrow(/At least one AI provider/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'ai-bad-default',
        backend: 'express',
        database: 'postgres',
        ai: true,
        aiProviders: ['openai'],
        aiDefaultProvider: 'anthropic',
      })
    ).toThrow(/must be included in aiProviders/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'ai-both-no-vec',
        backend: 'express',
        database: 'both',
        primaryDatabase: 'postgres',
        ai: true,
      })
    ).toThrow(/aiVectorDatabase/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'ai-vec-mismatch',
        backend: 'express',
        database: 'postgres',
        ai: true,
        aiVectorDatabase: 'mongodb',
      })
    ).toThrow(/incompatible/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'ai-port-collision-redis',
        backend: 'express',
        database: 'postgres',
        redis: true,
        redisPort: 6380,
        ai: true,
        aiRedisPort: 6380,
      })
    ).toThrow(/Duplicate host port 6380/);

    expect(() =>
      resolveGeneratorConfig({
        projectName: 'ai-port-collision-api',
        backend: 'express',
        database: 'postgres',
        ai: true,
        aiPort: 4000,
      })
    ).toThrow(/Duplicate host port 4000/);

    expect(
      DockerServiceFragmentSchema.safeParse({
        serviceName: 'postgres',
        yaml: '  postgres:\n    image: pgvector/pgvector:0.8.7-pg17',
        override: true,
      }).success
    ).toBe(true);
  });
});
