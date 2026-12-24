import path from 'node:path';

/** The name that keeps the saves of a project apart from those of others, in browsers and in built native games. */
export function getProjectId(manifest, projectDir) {
  return manifest?.bundle?.identifier || path.basename(projectDir);
}
