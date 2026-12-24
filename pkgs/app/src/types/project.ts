import type { AssetKind } from '@periberri/asset';
import type { ProjectManifest, ProjectTemplateId } from '@periberri/builder';
import type { SceneDefinition } from '@periberri/core';
import type { LoroDoc } from 'loro-crdt';

export type { ProjectTemplateId, TargetPlatformId } from '@periberri/builder';

export type StudioMode = 'workspace' | 'script' | 'level' | 'assets' | 'project' | 'build';

/** Removes `readonly` at every depth, so Studio can edit an engine type in place. */
type DeepMutable<T> = T extends readonly (infer U)[]
  ? DeepMutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
    : T;

/** The engine's scene format, opened for editing. */
export type EditableScene = DeepMutable<SceneDefinition>;
export type EditableSceneEntity = EditableScene['entities'][number];

/** A `.scene.yaml` file opened in Studio. `path` is where it is saved and is not written into the file. */
export interface StudioSceneFile {
  path: string;
  /** Edits are written here first. It sits in valtio's `ref()`, so the store does not wrap it in a proxy. */
  doc: LoroDoc;
  /** What `doc` holds, read back for the screen and for saving. */
  definition: EditableScene;
  /** The file's text as last read from or written to disk. Its comments are kept on save. Empty for a new scene. */
  savedText: string;
  /** `sceneFingerprint` of what is on disk, to tell whether undo has brought it back. Empty for a new scene. */
  savedFingerprint: string;
  /** The ids of the entities in the order the file has them. Saving keeps that order. */
  fileOrder: readonly string[];
}

/** A component or behavior the running game defines, as its preview page reports it. */
export interface RuntimeComponentMeta {
  readonly name: string;
  readonly kind: 'component' | 'behavior';
  /** Components a behavior needs on the same entity. */
  readonly use: readonly string[];
  readonly fields: readonly {
    readonly name: string;
    /** The value an entity gets when it does not set one. */
    readonly value: number | boolean | string;
    readonly min?: number;
    readonly max?: number;
  }[];
}

export interface TerrainControlPoint {
  id: string;
  label: string;
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  height: number;
  flat: boolean;
}

export interface SketchBuilding {
  id: string;
  label: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  floors: number;
  rotationDeg: number;
  color: string;
}

export interface SketchRoad {
  id: string;
  label: string;
  width: number;
  p0: { x: number; z: number };
  p1: { x: number; z: number };
  p2: { x: number; z: number };
}

export interface SpatialMemo {
  id: string;
  x: number;
  z: number;
  tag: 'dialogue' | 'audio' | 'gameplay' | 'art';
  text: string;
}

export interface LevelSnapshotEntry {
  id: string;
  label: string;
  timestamp: string;
  summary: string;
  data: {
    terrainPoints: TerrainControlPoint[];
    buildings: SketchBuilding[];
    roads: SketchRoad[];
    memos: SpatialMemo[];
  };
}

export interface LevelSketchDocument {
  name: string;
  path: string;
  terrainPoints: TerrainControlPoint[];
  buildings: SketchBuilding[];
  roads: SketchRoad[];
  memos: SpatialMemo[];
  snapshots: LevelSnapshotEntry[];
}

export interface ProjectTextFile {
  path: string;
  /** `text` is any other format. */
  kind: 'pbtalk' | 'ts' | 'tsx' | 'ftl' | 'json' | 'yaml' | 'text';
  content: string;
}

export interface ProjectBinaryAsset {
  logicalPath: string;
  kind: AssetKind;
  data: Uint8Array;
  locale?: string;
  label: string;
}

export interface StudioProject {
  id: string;
  rootPath: string;
  manifest: ProjectManifest;
  files: Record<string, ProjectTextFile>;
  scene: StudioSceneFile;
  levelSketch: LevelSketchDocument;
  rawAssets: ProjectBinaryAsset[];
  includeForbiddenVrmDemo: boolean;
}

export interface RecentProjectEntry {
  id: string;
  name: string;
  rootPath: string;
  template: ProjectTemplateId;
  entryScene: string;
  lastOpened: string;
}

export type DoctorStatus = 'ok' | 'warning' | 'missing';

export interface HelpLink {
  label: string;
  url: string;
}

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: DoctorStatus;
  version?: string;
  detail: string;
  /** Pages where a missing tool comes from. */
  links?: HelpLink[];
}

export interface DoctorReport {
  hostOs: string;
  hostArch: string;
  webGpuAvailable: boolean;
  tauriRuntime: boolean;
  checkedAt: string;
  checks: DoctorCheckItem[];
}

export interface ConsoleLogEntry {
  id: string;
  timestamp: string;
  source: 'VM' | 'Build' | 'Test' | 'Studio' | 'LSP' | 'Tauri';
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
}
