import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const cliDir = path.resolve(currentDir, '..');
const repoRoot = path.resolve(cliDir, '../..');
const pkgPath = path.join(cliDir, 'package.json');
const backupPath = path.join(cliDir, '.package.json.prepack.bak');
const workspaceYamlPath = path.join(repoRoot, 'pnpm-workspace.yaml');

/**
 * Parses top-level `catalog:` entries from `pnpm-workspace.yaml` without extra YAML deps.
 */
export function parsePnpmCatalog(yamlContent) {
  const catalog = {};
  let inCatalog = false;
  for (const rawLine of yamlContent.split(/\r?\n/)) {
    const trimmedEnd = rawLine.trimEnd();
    if (!trimmedEnd || trimmedEnd.trimStart().startsWith('#')) {
      continue;
    }
    if (/^[a-zA-Z0-9_-]+:\s*$/.test(trimmedEnd)) {
      inCatalog = trimmedEnd === 'catalog:';
      continue;
    }
    if (!inCatalog) {
      continue;
    }
    if (!rawLine.startsWith('  ')) {
      inCatalog = false;
      continue;
    }
    const match = trimmedEnd.match(/^\s+(['"]?)([^'":]+)\1:\s*(.+)$/);
    if (match) {
      const key = match[2].trim();
      let val = match[3].trim();
      if (
        (val.startsWith("'") && val.endsWith("'")) ||
        (val.startsWith('"') && val.endsWith('"'))
      ) {
        val = val.slice(1, -1);
      }
      catalog[key] = val;
    }
  }
  return catalog;
}

export function resolvePublishManifest(pkg, catalog) {
  const resolvedDeps = {};
  for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (spec === 'catalog:' || spec.startsWith('catalog:')) {
      const resolved = catalog[dep];
      if (!resolved) {
        throw new Error(`Missing catalog version for dependency "${dep}" in pnpm-workspace.yaml`);
      }
      resolvedDeps[dep] = resolved;
    } else {
      resolvedDeps[dep] = spec;
    }
  }

  const cleanPkg = { ...pkg, dependencies: resolvedDeps };
  delete cleanPkg.devDependencies;
  if (cleanPkg.scripts) {
    const cleanScripts = { ...cleanPkg.scripts };
    delete cleanScripts.prepack;
    delete cleanScripts.postpack;
    delete cleanScripts.prepublishOnly;
    delete cleanScripts['stage:npm'];
    delete cleanScripts['publish:npm'];
    cleanPkg.scripts = cleanScripts;
  }
  return cleanPkg;
}

const stageDir = path.join(cliDir, '.npm-publish');

export function buildResolvedPackageJson() {
  const sourceText = fs.existsSync(backupPath)
    ? fs.readFileSync(backupPath, 'utf8')
    : fs.readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(sourceText);
  const catalog = parsePnpmCatalog(fs.readFileSync(workspaceYamlPath, 'utf8'));
  return {
    sourceText,
    resolved: resolvePublishManifest(pkg, catalog),
  };
}

function assertBuildArtifactsExist() {
  const distEntry = path.join(cliDir, 'dist', 'index.js');
  const templatesDir = path.join(cliDir, 'templates');
  if (!fs.existsSync(distEntry) || !fs.existsSync(templatesDir)) {
    throw new Error(
      'dist/index.js and templates/ must exist before packing or staging. Run `pnpm --filter create-web-starter build` first.'
    );
  }
}

export function stagePublishDirectory(targetDir = stageDir) {
  assertBuildArtifactsExist();
  const { resolved } = buildResolvedPackageJson();

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify(resolved, null, 2)}\n`,
    'utf8'
  );
  fs.cpSync(path.join(cliDir, 'dist'), path.join(targetDir, 'dist'), { recursive: true });
  fs.cpSync(path.join(cliDir, 'templates'), path.join(targetDir, 'templates'), {
    recursive: true,
  });

  for (const docFile of ['README.md', 'LICENSE']) {
    const srcDoc = path.join(cliDir, docFile);
    if (fs.existsSync(srcDoc)) {
      fs.copyFileSync(srcDoc, path.join(targetDir, docFile));
    }
  }
  return targetDir;
}

const mode = process.argv[2];

if (mode === 'pre') {
  assertBuildArtifactsExist();

  const { sourceText, resolved } = buildResolvedPackageJson();
  if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, sourceText, 'utf8');
  }

  fs.writeFileSync(pkgPath, `${JSON.stringify(resolved, null, 2)}\n`, 'utf8');
} else if (mode === 'post') {
  if (fs.existsSync(backupPath)) {
    fs.writeFileSync(pkgPath, fs.readFileSync(backupPath, 'utf8'), 'utf8');
    fs.rmSync(backupPath, { force: true });
  }
} else if (mode === 'stage') {
  const stagedPath = stagePublishDirectory();
  console.log(`Staged publish-ready npm package at ${stagedPath}`);
} else if (mode === 'guard') {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const depsText = JSON.stringify(pkg.dependencies ?? {});
  if (depsText.includes('catalog:') || depsText.includes('workspace:')) {
    console.error(
      'ERROR: Refusing `npm publish` directly from packages/cli because dependencies contain `catalog:` or `workspace:`.\n' +
        'Publish from the staged directory instead so npm registry metadata gets resolved semver versions:\n' +
        '  pnpm --filter create-web-starter run stage:npm\n' +
        '  npm publish packages/cli/.npm-publish --access public\n' +
        'Or run: pnpm --filter create-web-starter run publish:npm'
    );
    process.exit(1);
  }
}
