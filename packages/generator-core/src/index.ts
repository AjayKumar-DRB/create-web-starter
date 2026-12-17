export { generateProject, type ComposeOptions, type ComposeResult } from './compose.js';
export { inspectTargetDir, prepareTargetDir, walkFiles } from './fs-safety.js';
export { loadLayerManifest, resolveLayerIds } from './manifest.js';
export { buildDockerCompose } from './mergers/docker.js';
export { buildEnvExample } from './mergers/env.js';
export {
  buildAllowBuildsLines,
  buildStandaloneAllowBuildsYaml,
  buildWorkspaceYaml,
  mergePackageJson,
  resolveAllowedBuildPackages,
  resolveCatalogDependencies,
} from './mergers/package-json.js';
export { buildGeneratedReadme } from './mergers/readme.js';
export { rewriteModuleSpecifiers, type SpecifierResolver } from './specifier-rewriter.js';
export { transformToSeparateStructure } from './structure-mapper.js';
export {
  createTemplateContext,
  findUnresolvedPlaceholders,
  interpolateTemplate,
  normalizeOutputRelPath,
} from './template-vars.js';
