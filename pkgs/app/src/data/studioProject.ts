import {
  createSceneYaml,
  decodeProjectManifest,
  MANIFEST_FILE,
  isSandboxPath,
  parseManifestYaml,
  parseSceneYaml,
  parseYaml,
  PREFAB_FILE_SUFFIX,
  SCENE_FILE_SUFFIX,
  SKETCH_FILE_SUFFIX,
  updateSceneYaml,
  type ProjectManifest,
} from '@periberri/builder';
import { decodeScene, type PrefabDef, type SceneDiagnostic } from '@periberri/core';
import type {
  EditableScene,
  EditableSceneEntity,
  LevelSketchDocument,
  ProjectTextFile,
  StudioProject,
  StudioSceneFile,
} from '../types/project.ts';
import { ref } from 'valtio';
import { createSceneDoc, readScene } from '../state/sceneDocument.ts';
import { createDiskRecord, type ProjectDiskRecord } from '../state/projectDiskRecord.ts';
import { isRecord } from './isRecord.ts';

/**
 * Project state built only from files that were actually read (or created) in Studio.
 * `scene` and `levelSketch` are `null` when the project has no such file.
 */
export interface OpenedProject
  extends Pick<StudioProject, 'id' | 'rootPath' | 'files'> {
  manifest: ProjectManifest;
  scene: StudioSceneFile | null;
  /** What was wrong with the scene file when it was read. Values listed here were dropped and are lost on save. */
  sceneDiagnostics: readonly SceneFileDiagnostic[];
  levelSketch: LevelSketchDocument | null;
  /** `false` when the project exists only in this window's memory. */
  onDisk: boolean;
  disk: ProjectDiskRecord;
}

export interface SceneFileDiagnostic extends SceneDiagnostic {
  readonly file: string;
}

export interface ProjectEntry {
  path: string;
  content: string;
}

function sceneIdFromPath(path: string): string {
  return path.split('/').pop()!.replace(SCENE_FILE_SUFFIX, '');
}

/**
 * Puts entities in the order of the file. Children of one parent keep the order they have in `entities`, and entities
 * the file did not have follow the one before them.
 */
function orderAsInFile(entities: readonly EditableSceneEntity[], fileOrder: readonly string[]): EditableSceneEntity[] {
  const places = new Map(fileOrder.map((id, index) => [id, index]));
  const known = entities.filter(({ id }) => places.has(id!));
  const siblings = Map.groupBy(known, ({ parent }) => parent);
  const ordered = known
    .toSorted((a, b) => places.get(a.id!)! - places.get(b.id!)!)
    .map(({ parent }) => siblings.get(parent)!.shift()!);
  entities.forEach((entity, index) => {
    if (!places.has(entity.id!)) ordered.splice(index === 0 ? 0 : ordered.indexOf(entities[index - 1]!) + 1, 0, entity);
  });
  return ordered;
}

/** The text a scene file is saved as. What was not edited stays as it is on disk, comments and order included. */
export function serializeScene({
  savedText,
  definition,
  fileOrder,
}: Pick<StudioSceneFile, 'savedText' | 'definition' | 'fileOrder'>): string {
  const entities = orderAsInFile(definition.entities, fileOrder).map((entity) => {
    if (!entity.id?.startsWith(SESSION_ID_PREFIX)) return entity;
    return { ...entity, id: undefined };
  });
  const saved = { ...definition, entities };
  return savedText === '' ? createSceneYaml(saved) : updateSceneYaml(savedText, saved);
}

/** What `definition` holds, in a form that is quick to compare on every edit. */
export function sceneFingerprint(definition: EditableScene): string {
  return JSON.stringify(definition);
}

/**
 * Opens `definition` for editing in a LoroDoc of its own. `label` names the first change. `savedText` is the text of
 * the file, and is empty for a new scene, so that undoing every edit of it still leaves it to be saved.
 */
function openSceneFile(path: string, definition: EditableScene, label: string, savedText: string): StudioSceneFile {
  const doc = createSceneDoc(definition, label);
  const read = readScene(doc);
  const savedFingerprint = savedText === '' ? '' : sceneFingerprint(read);
  const fileOrder = definition.entities.map((entity) => entity.id!);
  return { path, doc: ref(doc), definition: read, savedText, savedFingerprint, fileOrder };
}

export function createEmptyScene(path: string): StudioSceneFile {
  return openSceneFile(path, { id: sceneIdFromPath(path), entities: [] }, 'New scene', '');
}

/** Starts the ids that entities without one in the file have while the project is open. They are not saved. */
const SESSION_ID_PREFIX = 'open_';

/** Makes a fresh entity id. Studio uses it to keep pointing at an entity while its name changes. */
export function createEntityId(prefix = 'ent_'): string {
  return `${prefix}${crypto.randomUUID().slice(0, 8)}`;
}

export function createEmptySketch(path: string): LevelSketchDocument {
  return {
    name: path.split('/').pop()!.slice(0, -SKETCH_FILE_SUFFIX.length),
    path,
    terrainPoints: [],
    buildings: [],
    roads: [],
    memos: [],
    snapshots: [],
  };
}

function parseYamlOrNull(text: string): unknown {
  try {
    return parseYaml(text);
  } catch {
    return null;
  }
}

/**
 * Gives every entity of `definition` an id to be selected by. An entity without one gets the id that the entity of the
 * same name has in `previous`, so that it stays the same entity when its file is read again.
 */
export function assignEntityIds(definition: EditableScene, previous: EditableScene | undefined): void {
  /** The entities under their name and how many of that name came before. */
  const keyByOccurrence = (entities: EditableScene['entities']) => {
    const seen = new Map<string, number>();
    return entities.map((entity) => {
      const name = entity.name ?? '';
      const nth = seen.get(name) ?? 0;
      seen.set(name, nth + 1);
      return [`${nth}:${name}`, entity] as const;
    });
  };
  const taken = new Set(definition.entities.map((entity) => entity.id));
  const known = new Map(keyByOccurrence(previous?.entities ?? []).map(([key, entity]) => [key, entity.id]));
  for (const [key, entity] of keyByOccurrence(definition.entities)) {
    if (entity.id !== undefined) continue;
    const id = known.get(key);
    entity.id = id === undefined || taken.has(id) ? createEntityId(SESSION_ID_PREFIX) : id;
  }
}

/**
 * Reads the text of a scene file for editing. `definition` is `null` when it is not a scene. `previous` is what Studio
 * holds of the same file already.
 */
export function parseSceneDefinition(
  entry: ProjectEntry,
  previous?: EditableScene,
): { definition: EditableScene | null; diagnostics: SceneFileDiagnostic[] } {
  let content: unknown;
  try {
    content = parseSceneYaml(entry.content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { definition: null, diagnostics: [{ severity: 'error', path: '', message, file: entry.path }] };
  }
  const decoded = decodeScene(content, sceneIdFromPath(entry.path));
  const diagnostics = decoded.diagnostics.map((d) => ({ ...d, file: entry.path }));
  const { scene } = decoded;
  if (!scene) return { definition: null, diagnostics };
  // Copied so Studio can edit it.
  const definition = structuredClone(scene) as EditableScene;
  assignEntityIds(definition, previous);
  return { definition, diagnostics };
}

/** Opens a scene file for editing. `scene` is `null` when its text is not a scene. */
export function parseScene(entry: ProjectEntry): { scene: StudioSceneFile | null; diagnostics: SceneFileDiagnostic[] } {
  const { definition, diagnostics } = parseSceneDefinition(entry);
  return { scene: definition && openSceneFile(entry.path, definition, 'Open scene', entry.content), diagnostics };
}

/** The scene files among `paths`, leaving out experiments. */
export function listSceneFiles(paths: readonly string[]): string[] {
  return paths.filter((path) => path.endsWith(SCENE_FILE_SUFFIX) && !isSandboxPath(path)).toSorted();
}

/** The scene file to edit out of `paths`, leaving out experiments, or `undefined` when there is none. The one named by `entryScene` wins. */
export function chooseSceneFile(paths: readonly string[], entryScene: string): string | undefined {
  const scenes = listSceneFiles(paths);
  return scenes.includes(entryScene) ? entryScene : scenes[0];
}

/** The level sketch to edit out of `paths`, leaving out experiments, or `undefined` when there is none. */
export function chooseSketchFile(paths: readonly string[]): string | undefined {
  return paths.filter((path) => path.endsWith(SKETCH_FILE_SUFFIX) && !isSandboxPath(path)).toSorted()[0];
}

/** Reads the text of `periberri.yaml`. A project without a name is called after its folder. Throws when it is broken. */
export function decodeManifestText(rootPath: string, text: string): ProjectManifest {
  const manifest = decodeProjectManifest(parseManifestYaml(text));
  manifest.name ||= rootPath.split('/').filter(Boolean).pop() ?? rootPath;
  return manifest;
}

/** Reads the text of a level sketch, or returns `null` when it is not one. */
export function parseSketch(entry: ProjectEntry): LevelSketchDocument | null {
  const sketch = parseYamlOrNull(entry.content);
  if (!isRecord(sketch) || !Array.isArray(sketch['terrainPoints'])) return null;
  return { ...createEmptySketch(entry.path), ...sketch, path: entry.path };
}

/** The kind of a text file, by its extension. */
export function inferFileKind(path: string): ProjectTextFile['kind'] {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  return ext === 'pbtalk' || ext === 'tsx' || ext === 'ts' || ext === 'ftl' || ext === 'json' || ext === 'yaml'
    ? ext
    : 'text';
}

/**
 * Builds a project from the files read out of `rootPath`.
 * Throws when `periberri.yaml` is missing or broken, so callers can report it instead of
 * opening something that isn't the requested project.
 */
export function buildProjectFromEntries(
  rootPath: string,
  entries: readonly ProjectEntry[],
  onDisk: boolean,
): OpenedProject {
  const manifestEntry = entries.find((e) => e.path === MANIFEST_FILE);
  if (!manifestEntry) throw new Error(`No ${MANIFEST_FILE} in ${rootPath}.`);
  const manifest = decodeManifestText(rootPath, manifestEntry.content);

  const scenePath = chooseSceneFile(entries.map((e) => e.path), manifest.entryScene);
  const sceneEntry = entries.find((e) => e.path === scenePath);
  const { scene, diagnostics: sceneDiagnostics } = sceneEntry ? parseScene(sceneEntry) : { scene: null, diagnostics: [] };
  const sketchPath = chooseSketchFile(entries.map((e) => e.path));
  const sketchEntry = entries.find((e) => e.path === sketchPath);
  const levelSketch = sketchEntry ? parseSketch(sketchEntry) : null;

  const files: Record<string, ProjectTextFile> = {};
  for (const entry of entries) {
    // Files edited through a structured view live in `scene` / `levelSketch`, not as text.
    if (entry.path === scene?.path || entry.path === levelSketch?.path) continue;
    files[entry.path] = { path: entry.path, kind: inferFileKind(entry.path), content: entry.content };
  }

  return {
    id: rootPath,
    rootPath,
    manifest,
    files,
    scene,
    sceneDiagnostics,
    levelSketch,
    onDisk,
    disk: createDiskRecord(entries),
  };
}
