import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeProjectManifest, listManifestLocales, MANIFEST_FILE, parseManifestYaml } from '@periberri/builder';
import { readProjectScenes } from '@periberri/builder/projectScenes';
import type { GameApp } from '@periberri/core';

/**
 * Hands `game` the languages, scenes and prefabs of the project in `projectDir`, as a preview or a build does before it
 * starts the game. What they are is read from `periberri.yaml` and the files on disk.
 */
export function loadProject(game: GameApp, projectDir: string | URL): void {
  const root = projectDir instanceof URL ? fileURLToPath(projectDir) : projectDir;
  const manifest = decodeProjectManifest(parseManifestYaml(fs.readFileSync(path.join(root, MANIFEST_FILE), 'utf8')));
  game.setLocales(listManifestLocales(manifest));
  const scenes = readProjectScenes(root, manifest.entryScene);
  if (scenes) game.loadScenes(scenes);
}
