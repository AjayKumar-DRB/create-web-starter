export { generateProject, type ComposeOptions, type ComposeResult } from './compose.js';
export { inspectTargetDir, prepareTargetDir, walkFiles } from './fs-safety.js';
export { loadLayerManifest, resolveLayerIds } from './manifest.js';
export { buildDockerCompose } from './mergers/docker.js';
export { buildEnvExample } from './mergers/env.js';
export { buildWorkspaceYaml, mergePackageJson } from './mergers/package-json.js';
export {
  createTemplateContext,
  findUnresolvedPlaceholders,
  interpolateTemplate,
  normalizeOutputRelPath,
} from './template-vars.js';
