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
});
