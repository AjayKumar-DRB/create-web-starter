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
    cleanPkg.scripts = cleanScripts;
  }
  return cleanPkg;
}

const mode = process.argv[2];

if (mode === 'pre') {
  const distEntry = path.join(cliDir, 'dist', 'index.js');
  const templatesDir = path.join(cliDir, 'templates');
  if (!fs.existsSync(distEntry) || !fs.existsSync(templatesDir)) {
    throw new Error(
      'dist/index.js and templates/ must exist before packing. Run `pnpm --filter create-web-starter build` first.'
    );
  }

  // Recover previous backup if an earlier pack run was aborted
  const sourceText = fs.existsSync(backupPath)
    ? fs.readFileSync(backupPath, 'utf8')
    : fs.readFileSync(pkgPath, 'utf8');

  if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, sourceText, 'utf8');
  }

  const pkg = JSON.parse(sourceText);
  const catalog = parsePnpmCatalog(fs.readFileSync(workspaceYamlPath, 'utf8'));
  const resolved = resolvePublishManifest(pkg, catalog);
  fs.writeFileSync(pkgPath, `${JSON.stringify(resolved, null, 2)}\n`, 'utf8');
} else if (mode === 'post') {
  if (fs.existsSync(backupPath)) {
    fs.writeFileSync(pkgPath, fs.readFileSync(backupPath, 'utf8'), 'utf8');
    fs.rmSync(backupPath, { force: true });
  }
}
