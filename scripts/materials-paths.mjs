import path from 'node:path';

export function materialsRoot(projectRoot, override = process.env.CONNECTIFY_MATERIALS_DIR) {
  return override ? path.resolve(projectRoot, override) : path.resolve(projectRoot, '..', 'Connectify-project-materials');
}

export function resolveMaterialsOutput(projectRoot, requested, fallback) {
  if (!requested || requested.startsWith('--')) return path.resolve(materialsRoot(projectRoot), fallback);
  if (path.isAbsolute(requested)) return path.normalize(requested);
  const normalized = requested.replaceAll('\\', '/').replace(/^\.\//, '');
  if (normalized === 'outputs' || normalized.startsWith('outputs/') || normalized.startsWith('docs/testing/')) {
    return path.resolve(materialsRoot(projectRoot), normalized);
  }
  return path.resolve(projectRoot, requested);
}
