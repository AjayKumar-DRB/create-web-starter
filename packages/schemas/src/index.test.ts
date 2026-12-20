import { describe, expect, it } from 'vitest';
import { ProjectNameSchema, resolveGeneratorConfig } from './index.js';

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
});
