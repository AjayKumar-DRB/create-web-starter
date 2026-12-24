import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type GeneratorConfig,
  type TemplateManifest,
  TemplateManifestSchema,
} from '@web-starter/schemas';

export function resolveLayerIds(config: GeneratorConfig): string[] {
  const layers: string[] = [
    'base/workspace',
    `base/${config.frontend}`,
    'backend/core',
    `backend/${config.backend}`,
  ];

  if (config.hasPostgres) {
    layers.push('database/postgres');
  }
  if (config.hasMongodb) {
    layers.push('database/mongodb');
  }
  if (config.redis) {
    layers.push('integrations/redis');
  }

  layers.push('features/auth');
  layers.push('features/theme-editor');

  if (config.hasOAuth) {
    layers.push('integrations/oauth');
  }
  if (config.aiEnabled) {
    layers.push('integrations/ai-contracts');
    layers.push('integrations/ai-backend-bridge');
    layers.push('ai/ai-redis');
    layers.push(config.aiVectorDatabase === 'mongodb' ? 'ai/vector-mongodb' : 'ai/vector-postgres');
    layers.push(config.aiRuntime === 'python' ? 'ai/runtime-python' : 'ai/runtime-typescript');
  }

  return layers;
}

export async function loadLayerManifest(
  templatesRoot: string,
  layerId: string
): Promise<TemplateManifest | null> {
  const manifestPath = path.join(templatesRoot, layerId, 'template.manifest.json');
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return TemplateManifestSchema.parse(parsed);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid manifest in layer "${layerId}": ${msg}`, {
      cause: error,
    });
  }
}
