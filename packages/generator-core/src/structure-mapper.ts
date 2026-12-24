import path from 'node:path';
import type { EnvEntry, GeneratorConfig } from '@web-starter/schemas';
import { buildEnvExample } from './mergers/env.js';
import {
  type PackageJsonLike,
  buildStandaloneAllowBuildsYaml,
  canonicalizeAndSortPackageJson,
  resolveAllowedBuildPackages,
  resolveCatalogDependencies,
  resolveDeniedBuildPackages,
} from './mergers/package-json.js';
import { rewriteModuleSpecifiers } from './specifier-rewriter.js';

const SHARED_ENGINE_NODE = '^22.21.0 || ^24.10.0 || ^26.0.0';
const SHARED_ENGINE_PNPM = '>=11.29.1 <12';
const PACKAGE_MANAGER_PIN = 'pnpm@11.29.1';

const FRONTEND_ENV_KEYS = new Set([
  'NODE_ENV',
  'WEB_PORT',
  'APP_ORIGIN',
  'API_INTERNAL_URL',
  'NEXT_PUBLIC_API_BASE',
  'TRUST_PROXY_EDGE_HEADERS',
  'HSTS_INCLUDE_SUBDOMAINS',
]);

const SHARED_SEPARATE_ENV_KEYS = new Set(['NODE_ENV', 'APP_ORIGIN', 'HSTS_INCLUDE_SUBDOMAINS']);

function readBufferJson(buffer: Map<string, string | Buffer>, relPath: string): PackageJsonLike {
  const raw = buffer.get(relPath);
  if (typeof raw !== 'string') {
    throw new Error(`Expected JSON string at "${relPath}" while mapping separate structure`);
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object at "${relPath}"`);
  }
  return { ...parsed };
}

function toImportTargetExt(filePath: string): string {
  if (filePath.endsWith('.tsx')) return `${filePath.slice(0, -4)}.js`;
  if (filePath.endsWith('.ts')) return `${filePath.slice(0, -3)}.js`;
  if (filePath.endsWith('.mts')) return `${filePath.slice(0, -4)}.mjs`;
  return filePath;
}

function toPosixRelativeImport(fromFilePath: string, targetFilePath: string): string {
  const adjustedTarget = toImportTargetExt(targetFilePath);
  const rel = path.posix.relative(path.posix.dirname(fromFilePath), adjustedTarget);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function lookupOriginalCandidate(
  pathMap: Map<string, string>,
  origFilePath: string,
  specifier: string
): string | null {
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(origFilePath), specifier));
  const candidates = [joined];
  if (joined.endsWith('.js')) {
    candidates.push(`${joined.slice(0, -3)}.ts`, `${joined.slice(0, -3)}.tsx`);
  } else if (joined.endsWith('.jsx')) {
    candidates.push(`${joined.slice(0, -4)}.tsx`, `${joined.slice(0, -4)}.ts`);
  } else if (joined.endsWith('.mjs')) {
    candidates.push(`${joined.slice(0, -4)}.mts`, joined);
  } else {
    candidates.push(`${joined}.ts`, `${joined}.tsx`, `${joined}/index.ts`, `${joined}/index.tsx`);
  }

  for (const candidate of candidates) {
    const mapped = pathMap.get(candidate);
    if (mapped) return mapped;
  }
  return null;
}

export function normalizeNamedImportsFormatting(code: string): string {
  // Collapse or expand top-level named imports around the 100-col Oxfmt boundary
  return code.replace(
    /^(import(?:\s+type)?\s+)\{([\s\S]*?)\}(\s+from\s+['"][^'"]+['"];)$/gm,
    (full, prefix: string, body: string, suffix: string) => {
      if (body.includes('//') || body.includes('/*')) return full;
      const items = body
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length <= 1) return full;
      const singleLine = `${prefix}{ ${items.join(', ')} }${suffix}`;
      if (singleLine.length <= 100) {
        return singleLine;
      }
      return `${prefix}{\n${items.map((item) => `  ${item},`).join('\n')}\n}${suffix}`;
    }
  );
}

function isModuleSourceFile(relPath: string): boolean {
  return (
    relPath.endsWith('.ts') ||
    relPath.endsWith('.tsx') ||
    relPath.endsWith('.mts') ||
    relPath.endsWith('.mjs') ||
    relPath.endsWith('.js')
  );
}

function buildStandaloneFrontendViteConfig(): string {
  return [
    "import { defineConfig } from 'vite-plus';",
    '',
    'export default defineConfig({',
    '  fmt: {',
    '    singleQuote: true,',
    '    semi: true,',
    '    tabWidth: 2,',
    "    trailingComma: 'es5',",
    "    ignorePatterns: ['.next/**', 'dist/**', 'coverage/**', 'next-env.d.ts'],",
    '  },',
    '  lint: {',
    "    plugins: ['typescript', 'import', 'unicorn', 'react', 'nextjs', 'jsx-a11y'],",
    '    options: {',
    '      typeAware: true,',
    '      typeCheck: true,',
    '    },',
    '    categories: {',
    "      correctness: 'error',",
    "      suspicious: 'warn',",
    '    },',
    '    rules: {',
    "      'no-console': 'off',",
    "      'react/react-in-jsx-scope': 'off',",
    '    },',
    '    settings: {',
    "      react: { version: '19.3' },",
    "      next: { rootDir: '.' },",
    '    },',
    "    ignorePatterns: ['.next/**', 'dist/**', 'coverage/**', 'next-env.d.ts'],",
    '  },',
    '});',
    '',
  ].join('\n');
}

function buildStandaloneBackendViteConfig(backend: 'express' | 'nestjs'): string {
  const lines = [
    "import { defineConfig } from 'vite-plus';",
    '',
    'export default defineConfig({',
    '  fmt: {',
    '    singleQuote: true,',
    '    semi: true,',
    '    tabWidth: 2,',
    "    trailingComma: 'es5',",
    "    ignorePatterns: ['dist/**', 'generated/**', 'coverage/**'],",
    '  },',
    '  lint: {',
    "    plugins: ['typescript', 'import', 'unicorn'],",
    '    options: {',
    '      typeAware: true,',
    '      typeCheck: true,',
    '    },',
    '    categories: {',
    "      correctness: 'error',",
    "      suspicious: 'warn',",
    '    },',
    '    rules: {',
    "      'no-console': 'off',",
    "      'no-underscore-dangle': ['warn', { allow: ['_id'] }],",
    '    },',
    "    ignorePatterns: ['dist/**', 'generated/**', 'coverage/**'],",
    '  },',
  ];

  if (backend === 'express') {
    lines.push(
      '  pack: {',
      "    entry: ['src/main.ts'],",
      "    format: ['esm'],",
      '    dts: false,',
      '    clean: true,',
      '    fixedExtension: false,',
      '  },'
    );
  }

  lines.push('});', '');
  return lines.join('\n');
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  return { ...parsed };
}

function isStringRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function buildStandaloneBackendTsconfig(baseTsconfigRaw: string, apiTsconfigRaw: string): string {
  const baseParsed = parseJsonObject(baseTsconfigRaw);
  const apiParsed = parseJsonObject(apiTsconfigRaw);
  const baseCompiler = isStringRecord(baseParsed.compilerOptions) ? baseParsed.compilerOptions : {};
  const apiCompiler = isStringRecord(apiParsed.compilerOptions) ? apiParsed.compilerOptions : {};
  const apiInclude = Array.isArray(apiParsed.include)
    ? apiParsed.include.filter((item): item is string => typeof item === 'string')
    : ['src/**/*.ts'];

  const merged = {
    compilerOptions: {
      ...baseCompiler,
      ...apiCompiler,
      rootDir: 'src',
      outDir: 'dist',
    },
    include: apiInclude,
  };
  return `${JSON.stringify(merged, null, 2)}\n`.replace(/\[\n\s+("[^"\n]+")\n\s+\]/g, '[$1]');
}

function buildStandaloneBackendNestCli(): string {
  return `${JSON.stringify(
    {
      $schema: 'https://json.schemastore.org/nest-cli',
      collection: '@nestjs/schematics',
      sourceRoot: 'src',
      compilerOptions: {
        deleteOutDir: true,
        assets: [{ include: '**/*.mjs', outDir: 'dist' }],
        watchAssets: true,
      },
    },
    null,
    2
  )}\n`;
}

export function transformToSeparateStructure(params: {
  sourceBuffer: Map<string, string | Buffer>;
  config: GeneratorConfig;
  catalog: Record<string, string>;
  envEntries: EnvEntry[];
}): Map<string, string | Buffer> {
  const { sourceBuffer, config, catalog, envEntries } = params;
  const out = new Map<string, string | Buffer>();

  const rootGitignore = sourceBuffer.get('.gitignore');
  const rootNodeVersion = sourceBuffer.get('.node-version') ?? '24.24.0\n';
  const rootNpmrc = sourceBuffer.get('.npmrc') ?? 'enable-pre-post-scripts=true\n';

  // Preserve root documentation, gitignore, and shared Docker infrastructure
  for (const keepRoot of [
    '.gitignore',
    'README.md',
    'infrastructure/docker-compose.yml',
    'infrastructure/compose.mjs',
  ]) {
    const val = sourceBuffer.get(keepRoot);
    if (val !== undefined) {
      out.set(keepRoot, val);
    }
  }

  // Track exact path mappings for backend + shared files before rewriting specifiers
  const backendPathMap = new Map<string, string>();
  const sharedPkgs = ['validation', 'config', 'database', 'core'] as const;

  for (const origPath of sourceBuffer.keys()) {
    if (origPath === 'packages/config/load-env.mjs') {
      backendPathMap.set(origPath, 'backend/src/shared/config/load-env.mjs');
    } else if (origPath === 'packages/config/load-env.d.mts') {
      backendPathMap.set(origPath, 'backend/src/shared/config/load-env.d.mts');
    } else if (origPath.startsWith('packages/config/test/')) {
      const rest = origPath.slice('packages/config/test/'.length);
      backendPathMap.set(origPath, `backend/test/shared/config/${rest}`);
    } else if (origPath === 'packages/database/prisma.config.ts') {
      backendPathMap.set(origPath, 'backend/prisma.config.ts');
    } else if (origPath.startsWith('packages/database/prisma/')) {
      const rest = origPath.slice('packages/database/prisma/'.length);
      backendPathMap.set(origPath, `backend/prisma/${rest}`);
    } else {
      let matchedPkg = false;
      for (const pkg of sharedPkgs) {
        const prefix = `packages/${pkg}/src/`;
        if (origPath.startsWith(prefix)) {
          const rest = origPath.slice(prefix.length);
          if (rest.endsWith('.test.ts')) {
            backendPathMap.set(origPath, `backend/test/shared/${pkg}/${rest}`);
          } else {
            backendPathMap.set(origPath, `backend/src/shared/${pkg}/${rest}`);
          }
          matchedPkg = true;
          break;
        }
      }
      if (!matchedPkg && origPath.startsWith('apps/api/')) {
        const rest = origPath.slice('apps/api/'.length);
        if (
          rest !== 'package.json' &&
          rest !== 'tsconfig.json' &&
          rest !== 'vite.config.ts' &&
          rest !== 'nest-cli.json'
        ) {
          backendPathMap.set(origPath, `backend/${rest}`);
        }
      }
    }
  }

  const backendAliasTargets: Record<string, string> = {
    [`${config.projectScope}/validation`]: 'backend/src/shared/validation/index.ts',
    [`${config.projectScope}/config`]: 'backend/src/shared/config/index.ts',
    [`${config.projectScope}/config/load-env`]: 'backend/src/shared/config/load-env.mjs',
    [`${config.projectScope}/database`]: 'backend/src/shared/database/index.ts',
    [`${config.projectScope}/core`]: 'backend/src/shared/core/index.ts',
    ...(config.aiEnabled
      ? { [`${config.projectScope}/ai-contracts`]: 'backend/src/shared/ai-contracts/index.ts' }
      : {}),
  };

  for (const [origPath, mappedPath] of backendPathMap.entries()) {
    const content = sourceBuffer.get(origPath);
    if (content === undefined) continue;
    if (typeof content !== 'string' || !isModuleSourceFile(mappedPath)) {
      out.set(mappedPath, content);
      continue;
    }

    const rewritten = normalizeNamedImportsFormatting(
      rewriteModuleSpecifiers(content, (specifier) => {
        const aliasTarget = backendAliasTargets[specifier];
        if (aliasTarget) {
          return toPosixRelativeImport(mappedPath, aliasTarget);
        }
        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          const movedTarget = lookupOriginalCandidate(backendPathMap, origPath, specifier);
          if (movedTarget) {
            return toPosixRelativeImport(mappedPath, movedTarget);
          }
        }
        return null;
      })
    );
    out.set(mappedPath, rewritten);
  }

  // Frontend files mapped from apps/web + validation contracts
  for (const [origPath, content] of sourceBuffer.entries()) {
    if (origPath.startsWith('apps/web/')) {
      const rest = origPath.slice('apps/web/'.length);
      if (rest === 'package.json' || rest === 'vite.config.ts') {
        continue;
      }
      const mappedPath = `frontend/${rest}`;
      if (rest === 'next.config.ts') {
        out.set(
          mappedPath,
          "import type { NextConfig } from 'next';\n\nconst nextConfig: NextConfig = {};\n\nexport default nextConfig;\n"
        );
        continue;
      }
      if (typeof content === 'string' && isModuleSourceFile(mappedPath)) {
        out.set(
          mappedPath,
          normalizeNamedImportsFormatting(
            rewriteModuleSpecifiers(content, (specifier) =>
              specifier === `${config.projectScope}/validation` ? '@/shared/validation' : null
            )
          )
        );
      } else {
        out.set(mappedPath, content);
      }
    } else if (origPath.startsWith('packages/validation/src/') && !origPath.endsWith('.test.ts')) {
      const rest = origPath.slice('packages/validation/src/'.length);
      const valContent =
        typeof content === 'string'
          ? rewriteModuleSpecifiers(content, (specifier) =>
              specifier.startsWith('./') && specifier.endsWith('.js')
                ? specifier.slice(0, -3)
                : null
            )
          : content;
      out.set(`frontend/src/shared/validation/${rest}`, valContent);
    }
  }

  // Frontend standalone support files & manifest
  out.set('frontend/public/.gitkeep', '');
  if (rootGitignore !== undefined) out.set('frontend/.gitignore', rootGitignore);
  out.set('frontend/.node-version', rootNodeVersion);
  out.set('frontend/.npmrc', rootNpmrc);
  out.set(
    'frontend/pnpm-workspace.yaml',
    buildStandaloneAllowBuildsYaml(resolveAllowedBuildPackages(config, 'frontend'))
  );
  // Keep APP_ORIGIN available in frontend/.env.example for exact OAuth callback origin checks only when OAuth is enabled
  const frontendAllowedEnvKeys = new Set(FRONTEND_ENV_KEYS);
  if (!config.hasOAuth) {
    frontendAllowedEnvKeys.delete('APP_ORIGIN');
  }

  out.set(
    'frontend/.env.example',
    buildEnvExample(envEntries.filter((entry) => frontendAllowedEnvKeys.has(entry.key)))
  );
  out.set('frontend/vite.config.ts', buildStandaloneFrontendViteConfig());

  const webPkg = readBufferJson(sourceBuffer, 'apps/web/package.json');
  const valPkg = readBufferJson(sourceBuffer, 'packages/validation/package.json');
  const frontendPkg = canonicalizeAndSortPackageJson({
    name: `${config.projectName}-frontend`,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      ...webPkg.scripts,
      check: 'vp check',
      'check:fix': 'vp check --fix',
    },
    dependencies: resolveCatalogDependencies(
      { ...valPkg.dependencies, ...webPkg.dependencies },
      catalog,
      config.projectScope
    ),
    devDependencies: resolveCatalogDependencies(
      { ...valPkg.devDependencies, ...webPkg.devDependencies },
      catalog,
      config.projectScope
    ),
    packageManager: PACKAGE_MANAGER_PIN,
    engines: {
      node: SHARED_ENGINE_NODE,
      pnpm: SHARED_ENGINE_PNPM,
    },
  });
  out.set('frontend/package.json', `${JSON.stringify(frontendPkg, null, 2)}\n`);

  // Backend standalone support files & manifest
  if (rootGitignore !== undefined) out.set('backend/.gitignore', rootGitignore);
  out.set('backend/.node-version', rootNodeVersion);
  out.set('backend/.npmrc', rootNpmrc);
  out.set(
    'backend/pnpm-workspace.yaml',
    buildStandaloneAllowBuildsYaml(resolveAllowedBuildPackages(config, 'backend'))
  );
  out.set(
    'backend/.env.example',
    buildEnvExample(
      envEntries.filter((entry) => {
        if (FRONTEND_ENV_KEYS.has(entry.key) && !SHARED_SEPARATE_ENV_KEYS.has(entry.key)) {
          return false;
        }
        // Keep provider keys and AI migration URLs strictly out of backend/.env.example.
        if (
          entry.key === 'OPENAI_API_KEY' ||
          entry.key === 'ANTHROPIC_API_KEY' ||
          entry.key === 'GEMINI_API_KEY' ||
          entry.key === 'AI_OPERATIONAL_MIGRATION_URL' ||
          entry.key === 'AI_VECTOR_MIGRATION_URL'
        ) {
          return false;
        }
        return true;
      })
    )
  );
  out.set(
    'backend/tsconfig.json',
    buildStandaloneBackendTsconfig(
      String(sourceBuffer.get('tsconfig.base.json') ?? '{}'),
      String(sourceBuffer.get('apps/api/tsconfig.json') ?? '{}')
    )
  );
  if (config.backend === 'nestjs') {
    out.set('backend/nest-cli.json', buildStandaloneBackendNestCli());
  }
  out.set('backend/vite.config.ts', buildStandaloneBackendViteConfig(config.backend));

  const cfgPkg = readBufferJson(sourceBuffer, 'packages/config/package.json');
  const dbPkg = readBufferJson(sourceBuffer, 'packages/database/package.json');
  const corePkg = readBufferJson(sourceBuffer, 'packages/core/package.json');
  const apiPkg = readBufferJson(sourceBuffer, 'apps/api/package.json');

  const mergedBackendDeps = {
    ...valPkg.dependencies,
    ...cfgPkg.dependencies,
    ...dbPkg.dependencies,
    ...corePkg.dependencies,
    ...apiPkg.dependencies,
  };
  const mergedBackendDevDeps = {
    ...valPkg.devDependencies,
    ...cfgPkg.devDependencies,
    ...dbPkg.devDependencies,
    ...corePkg.devDependencies,
    ...apiPkg.devDependencies,
  };

  const rawApiBuild =
    apiPkg.scripts?.build ?? (config.backend === 'nestjs' ? 'nest build' : 'vp pack');
  const backendScripts: Record<string, string> = {
    dev:
      apiPkg.scripts?.dev ??
      (config.backend === 'nestjs' ? 'nest start --watch' : 'tsx watch src/main.ts'),
    build: config.hasPostgres ? `prisma generate && ${rawApiBuild}` : rawApiBuild,
    start: 'node dist/main.js',
    check: 'vp check',
    'check:fix': 'vp check --fix',
    typecheck: 'tsc --noEmit',
    test: 'vp test --run',
    'seed:admin': 'tsx src/scripts/seed-admin.ts',
    'infra:up': 'node ../infrastructure/compose.mjs up -d',
    'infra:down': 'node ../infrastructure/compose.mjs down',
    'infra:logs': 'node ../infrastructure/compose.mjs logs -f',
    clean: "node -e \"require('fs').rmSync('dist',{recursive:true,force:true})\"",
  };

  if (config.hasPostgres) {
    backendScripts.predev = 'pnpm db:generate';
    backendScripts['preseed:admin'] = 'pnpm db:generate';
    backendScripts['db:generate'] = 'prisma generate';
    backendScripts['db:migrate'] = 'prisma migrate dev';
    backendScripts['db:deploy'] = 'prisma migrate deploy';
  }

  const backendPkg = canonicalizeAndSortPackageJson({
    name: `${config.projectName}-backend`,
    version: '0.1.0',
    private: true,
    type: 'module',
    main: apiPkg.main ?? './dist/main.js',
    scripts: backendScripts,
    dependencies: resolveCatalogDependencies(mergedBackendDeps, catalog, config.projectScope),
    devDependencies: resolveCatalogDependencies(mergedBackendDevDeps, catalog, config.projectScope),
    packageManager: PACKAGE_MANAGER_PIN,
    engines: {
      node: SHARED_ENGINE_NODE,
      pnpm: SHARED_ENGINE_PNPM,
    },
  });
  out.set('backend/package.json', `${JSON.stringify(backendPkg, null, 2)}\n`);

  if (config.aiEnabled) {
    // Standalone copy of ai-contracts inside backend/src/shared/ so backend has zero external imports.
    const contractsIndex = sourceBuffer.get('packages/ai-contracts/src/index.ts');
    if (contractsIndex !== undefined) {
      out.set('backend/src/shared/ai-contracts/index.ts', contractsIndex);
    }

    // Standalone contracts/ directory for external reference and AI service builds.
    const contractsPrefix = 'packages/ai-contracts/';
    for (const [origPath, content] of sourceBuffer.entries()) {
      if (!origPath.startsWith(contractsPrefix)) continue;
      const rest = origPath.slice(contractsPrefix.length);
      if (rest === 'package.json' && typeof content === 'string') {
        const parsedPkg = readBufferJson(sourceBuffer, origPath);
        const standaloneContractsPkg = canonicalizeAndSortPackageJson({
          ...parsedPkg,
          name: `${config.projectName}-ai-contracts`,
        });
        out.set(`contracts/${rest}`, `${JSON.stringify(standaloneContractsPkg, null, 2)}\n`);
      } else {
        out.set(`contracts/${rest}`, content);
      }
    }

    // Map apps/ai-service/** -> ai-service/** (independent standalone AI service project).
    const aiPrefix = 'apps/ai-service/';
    for (const [origPath, content] of sourceBuffer.entries()) {
      if (!origPath.startsWith(aiPrefix)) continue;
      const rest = origPath.slice(aiPrefix.length);
      if (
        config.aiRuntime === 'typescript' &&
        rest === 'package.json' &&
        typeof content === 'string'
      ) {
        const parsedAiPkg = readBufferJson(sourceBuffer, origPath);
        const deps = { ...parsedAiPkg.dependencies };
        delete deps[`${config.projectScope}/ai-contracts`];
        deps[`${config.projectName}-ai-contracts`] = 'link:./contracts';
        const aiScripts: Record<string, string> = { ...parsedAiPkg.scripts };
        if (
          typeof aiScripts.build === 'string' &&
          !aiScripts.build.includes('contracts/tsconfig.json')
        ) {
          aiScripts.build = `tsc -p contracts/tsconfig.json && ${aiScripts.build}`;
        }
        if (
          typeof aiScripts.typecheck === 'string' &&
          !aiScripts.typecheck.includes('contracts/tsconfig.json')
        ) {
          aiScripts.typecheck = `tsc -p contracts/tsconfig.json && ${aiScripts.typecheck}`;
        }
        const standaloneAiPkg = canonicalizeAndSortPackageJson({
          ...parsedAiPkg,
          name: `${config.projectName}-ai-service`,
          scripts: aiScripts,
          dependencies: deps,
          engines: {
            node: '^24.15.0 || ^26.8.1',
            pnpm: SHARED_ENGINE_PNPM,
          },
          packageManager: PACKAGE_MANAGER_PIN,
        });
        out.set('ai-service/package.json', `${JSON.stringify(standaloneAiPkg, null, 2)}\n`);
      } else if (
        config.aiRuntime === 'typescript' &&
        typeof content === 'string' &&
        isModuleSourceFile(rest)
      ) {
        out.set(
          `ai-service/${rest}`,
          content.replaceAll(
            `${config.projectScope}/ai-contracts`,
            `${config.projectName}-ai-contracts`
          )
        );
      } else {
        out.set(`ai-service/${rest}`, content);
      }
    }

    if (config.aiRuntime === 'typescript') {
      // Embed standalone contracts/ inside ai-service/contracts/ for zero parent-dir escapes.
      for (const [relPath, content] of Array.from(out.entries())) {
        if (relPath.startsWith('contracts/')) {
          out.set(`ai-service/${relPath}`, content);
        }
      }
      out.set('ai-service/.node-version', '24.24.0\n');
      out.set('ai-service/.npmrc', rootNpmrc);
      out.set(
        'ai-service/pnpm-workspace.yaml',
        buildStandaloneAllowBuildsYaml(
          ['esbuild'],
          resolveDeniedBuildPackages(config, 'ai-service')
        )
      );
    }

    // Separate-mode AI runtime env (NO migration URLs!) and separate migration env (NO S2S keys!).
    const aiRuntimeEnvKeys = new Set([
      'AI_PORT',
      'AI_REDIS_PORT',
      'AI_REDIS_URL',
      'AI_INSTALLATION_ID',
      'AI_OPERATIONAL_DB_KIND',
      'AI_VECTOR_DB_KIND',
      'AI_S2S_KEYS_JSON',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
    ]);
    const aiRuntimeEntries = envEntries.filter((entry) => aiRuntimeEnvKeys.has(entry.key));
    const opRuntimeUrl =
      config.aiOperationalDatabase === 'postgres'
        ? `postgresql://ai_op_runtime:ai_op_runtime_dev@127.0.0.1:${config.postgresPort}/${config.projectName}`
        : `mongodb://ai_op_runtime:ai_op_runtime_dev@127.0.0.1:${config.mongodbPort}/${config.projectName}_ai_op`;
    const vecRuntimeUrl =
      config.aiVectorDatabase === 'postgres'
        ? `postgresql://ai_vec_runtime:ai_vec_runtime_dev@127.0.0.1:${config.postgresPort}/${config.projectName}`
        : `mongodb://ai_vec_runtime:ai_vec_runtime_dev@127.0.0.1:${config.mongodbPort}/${config.projectName}_ai_vec`;
    aiRuntimeEntries.push(
      {
        key: 'AI_OPERATIONAL_DATABASE_URL',
        value: opRuntimeUrl,
        comment: 'Runtime-only operational DB URL (DML only)',
      },
      {
        key: 'AI_VECTOR_DATABASE_URL',
        value: vecRuntimeUrl,
        comment: 'Runtime-only vector DB URL (DML only)',
      }
    );
    out.set('ai-service/.env.example', buildEnvExample(aiRuntimeEntries));

    const opMigUrl =
      config.aiOperationalDatabase === 'postgres'
        ? `postgresql://ai_op_migrator:ai_op_migrator_dev@127.0.0.1:${config.postgresPort}/${config.projectName}`
        : `mongodb://ai_op_migrator:ai_op_migrator_dev@127.0.0.1:${config.mongodbPort}/${config.projectName}_ai_op`;
    const vecMigUrl =
      config.aiVectorDatabase === 'postgres'
        ? `postgresql://ai_vec_migrator:ai_vec_migrator_dev@127.0.0.1:${config.postgresPort}/${config.projectName}`
        : `mongodb://ai_vec_migrator:ai_vec_migrator_dev@127.0.0.1:${config.mongodbPort}/${config.projectName}_ai_vec`;
    out.set(
      'ai-service/.env.migrate.example',
      buildEnvExample([
        { key: 'AI_OPERATIONAL_DB_KIND', value: String(config.aiOperationalDatabase) },
        { key: 'AI_VECTOR_DB_KIND', value: String(config.aiVectorDatabase) },
        {
          key: 'AI_OPERATIONAL_MIGRATION_URL',
          value: opMigUrl,
          comment:
            'Migration-only owner credential (NEVER inject into runtime API/worker or frontend/backend)',
        },
        {
          key: 'AI_VECTOR_MIGRATION_URL',
          value: vecMigUrl,
          comment:
            'Migration-only owner credential (NEVER inject into runtime API/worker or frontend/backend)',
        },
      ])
    );

    // Fix relative Docker build context in Separate mode (../apps/ai-service -> ../ai-service)
    const composeRaw = out.get('infrastructure/docker-compose.yml');
    if (typeof composeRaw === 'string') {
      out.set(
        'infrastructure/docker-compose.yml',
        composeRaw.replaceAll('context: ../apps/ai-service', 'context: ../ai-service')
      );
    }
  }

  return out;
}
