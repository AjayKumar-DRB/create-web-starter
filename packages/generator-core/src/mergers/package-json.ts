import type { GeneratorConfig, PackageDelta } from '@web-starter/schemas';

export interface PackageJsonLike {
  name?: string;
  version?: string;
  private?: boolean;
  type?: string;
  engines?: Record<string, string>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

function sortRecord(
  record: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!record || Object.keys(record).length === 0) return undefined;
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).toSorted()) {
    sorted[key] = record[key];
  }
  return sorted;
}

const CANONICAL_PACKAGE_KEY_ORDER = [
  'name',
  'version',
  'private',
  'description',
  'license',
  'files',
  'type',
  'main',
  'types',
  'bin',
  'exports',
  'scripts',
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'engines',
  'packageManager',
];

function canonicalizePackageKeys(pkg: PackageJsonLike): PackageJsonLike {
  const ordered: PackageJsonLike = {};
  for (const key of CANONICAL_PACKAGE_KEY_ORDER) {
    if (key in pkg) {
      ordered[key] = pkg[key];
    }
  }
  for (const key of Object.keys(pkg)) {
    if (!(key in ordered)) {
      ordered[key] = pkg[key];
    }
  }
  return ordered;
}

export function canonicalizeAndSortPackageJson(pkg: PackageJsonLike): PackageJsonLike {
  const next: PackageJsonLike = { ...pkg };
  if (next.dependencies && typeof next.dependencies === 'object') {
    next.dependencies = sortRecord(next.dependencies);
  }
  if (next.devDependencies && typeof next.devDependencies === 'object') {
    next.devDependencies = sortRecord(next.devDependencies);
  }
  if (next.peerDependencies && typeof next.peerDependencies === 'object') {
    const cleanPeers = Object.fromEntries(
      Object.entries(next.peerDependencies).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    );
    next.peerDependencies = sortRecord(cleanPeers);
  }
  return canonicalizePackageKeys(next);
}

export function mergePackageJson(base: PackageJsonLike, delta: PackageDelta): PackageJsonLike {
  const next: PackageJsonLike = { ...base };

  if (delta.scripts) {
    next.scripts = { ...base.scripts, ...delta.scripts };
  }
  if (delta.dependencies) {
    next.dependencies = sortRecord({ ...base.dependencies, ...delta.dependencies });
  }
  if (delta.devDependencies) {
    next.devDependencies = sortRecord({
      ...base.devDependencies,
      ...delta.devDependencies,
    });
  }

  return canonicalizeAndSortPackageJson(next);
}

export function resolveCatalogDependencies(
  deps: Record<string, string> | undefined,
  catalog: Record<string, string>,
  stripScopePrefix?: string
): Record<string, string> | undefined {
  if (!deps) return undefined;
  const resolved: Record<string, string> = {};
  for (const [name, spec] of Object.entries(deps)) {
    if (stripScopePrefix && name.startsWith(`${stripScopePrefix}/`)) {
      continue;
    }
    if (spec === 'catalog:' || spec.startsWith('catalog:')) {
      const concrete = catalog[name];
      if (!concrete) {
        throw new Error(`Missing catalog version for dependency "${name}"`);
      }
      resolved[name] = concrete;
    } else if (spec.startsWith('workspace:')) {
      continue;
    } else {
      resolved[name] = spec;
    }
  }
  return sortRecord(resolved);
}

function formatYamlKey(pkg: string): string {
  return pkg.startsWith('@') || pkg.includes('/') ? `'${pkg}'` : pkg;
}

export function resolveAllowedBuildPackages(
  config: Pick<GeneratorConfig, 'hasPostgres'>,
  role: 'monorepo' | 'frontend' | 'backend'
): string[] {
  if (role === 'frontend') {
    return ['esbuild'];
  }
  return config.hasPostgres ? ['@prisma/engines', 'esbuild', 'prisma'] : ['esbuild'];
}

export function resolveDeniedBuildPackages(
  config: Pick<GeneratorConfig, 'aiEnabled' | 'aiRuntime'>,
  role: 'monorepo' | 'frontend' | 'backend' | 'ai-service'
): string[] {
  if (!config.aiEnabled || config.aiRuntime !== 'typescript') {
    return [];
  }
  if (role === 'monorepo' || role === 'ai-service') {
    return ['msgpackr-extract', 'protobufjs'];
  }
  return [];
}

export function buildAllowBuildsLines(
  allowedBuilds: readonly string[],
  deniedBuilds: readonly string[] = []
): string[] {
  const entries = new Map<string, boolean>();
  for (const pkg of allowedBuilds) {
    entries.set(pkg, true);
  }
  for (const pkg of deniedBuilds) {
    if (!entries.has(pkg)) {
      entries.set(pkg, false);
    }
  }
  if (entries.size === 0) return [];
  const lines = ['allowBuilds:'];
  for (const pkg of Array.from(entries.keys()).toSorted()) {
    lines.push(`  ${formatYamlKey(pkg)}: ${entries.get(pkg)}`);
  }
  return lines;
}

export function buildStandaloneAllowBuildsYaml(
  allowedBuilds: readonly string[],
  deniedBuilds: readonly string[] = []
): string {
  return `${buildAllowBuildsLines(allowedBuilds, deniedBuilds).join('\n')}\n`;
}

export function buildWorkspaceYaml(
  catalog: Record<string, string>,
  allowedBuilds: readonly string[] = [],
  deniedBuilds: readonly string[] = []
): string {
  const lines = ['packages:', "  - 'apps/*'", "  - 'packages/*'", '', 'catalog:'];
  for (const pkg of Object.keys(catalog).toSorted()) {
    const version = catalog[pkg];
    lines.push(`  ${formatYamlKey(pkg)}: ${version}`);
  }
  const allowBuildsLines = buildAllowBuildsLines(allowedBuilds, deniedBuilds);
  if (allowBuildsLines.length > 0) {
    lines.push('', ...allowBuildsLines);
  }
  lines.push('');
  return lines.join('\n');
}
