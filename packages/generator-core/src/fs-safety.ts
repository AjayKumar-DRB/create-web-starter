import fs from 'node:fs/promises';
import path from 'node:path';

export interface DirectoryStatus {
  exists: boolean;
  isEmpty: boolean;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

export async function inspectTargetDir(targetDir: string): Promise<DirectoryStatus> {
  try {
    const stat = await fs.stat(targetDir);
    if (!stat.isDirectory()) {
      throw new Error(`Target path "${targetDir}" exists and is not a directory.`);
    }
    const entries = await fs.readdir(targetDir);
    return { exists: true, isEmpty: entries.length === 0 };
  } catch (error) {
    if (isEnoent(error)) {
      return { exists: false, isEmpty: true };
    }
    throw error;
  }
}

export async function prepareTargetDir(
  targetDir: string,
  options: { overwrite: boolean; dryRun: boolean }
): Promise<void> {
  const status = await inspectTargetDir(targetDir);
  if (status.exists && !status.isEmpty) {
    if (!options.overwrite) {
      throw new Error(
        `Target directory "${targetDir}" already exists and is not empty. Use --overwrite to replace it.`
      );
    }
    if (!options.dryRun) {
      await fs.rm(targetDir, { recursive: true, force: true });
    }
  }

  if (!options.dryRun) {
    await fs.mkdir(targetDir, { recursive: true });
  }
}

export async function walkFiles(dir: string, baseDir = dir): Promise<string[]> {
  const results: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) {
      return results;
    }
    throw error;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'dist') {
        continue;
      }
      results.push(...(await walkFiles(full, baseDir)));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full));
    }
  }
  return results;
}
