import fs from 'node:fs';
import path from 'node:path';

let loadedEnvFilePath = null;

/**
 * Walks upward from `startDir` to locate `.env` within the current workspace or package
 * without escaping the project boundary or overwriting pre-set `process.env` variables.
 */
export function loadWorkspaceEnv(startDir = process.cwd(), options = {}) {
  const force = Boolean(options?.force);
  if (!force && loadedEnvFilePath !== null) {
    return loadedEnvFilePath;
  }

  let dir = path.resolve(startDir);
  while (true) {
    const envPath = path.join(dir, '.env');
    const atMonorepoRoot = fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'));
    const atStandalonePkgRoot =
      !atMonorepoRoot &&
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, '.env.example'));

    if (fs.existsSync(envPath)) {
      if (force || loadedEnvFilePath !== envPath) {
        process.loadEnvFile(envPath);
      }
      loadedEnvFilePath = envPath;
      return envPath;
    }

    if (atMonorepoRoot || atStandalonePkgRoot) {
      return null;
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

export function resetWorkspaceEnvState() {
  loadedEnvFilePath = null;
}
