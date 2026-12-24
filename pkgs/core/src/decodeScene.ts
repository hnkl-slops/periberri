/**
 * Reads a `.scene.yaml` file into a `SceneDefinition`.
 *
 * The file is data written by hand, by Studio or by other tools, so every field is checked.
 * A field with the wrong type is dropped and reported, and the rest of the scene is kept.
 */

import type {
  SceneDefinition,
  SceneEntityDef,
  SceneOnEnter,
  SceneUiLayerDef,
  TransformOverride,
} from './scene.ts';

export interface SceneDiagnostic {
  readonly severity: 'error' | 'warning';
  /** Path of the offending value, such as `entities[2].transform.x`. */
  readonly path: string;
  readonly message: string;
}

export interface DecodedScene {
  /** `null` when the file cannot be read as a scene at all. */
  readonly scene: SceneDefinition | null;
  readonly diagnostics: readonly SceneDiagnostic[];
}

export const TRANSFORM_KEYS = ['x', 'y', 'z', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Collects what one decode run reports, so each reader below only says what is wrong. */
class DiagnosticSink {
  readonly list: SceneDiagnostic[] = [];

  warn(path: string, message: string): void {
    this.list.push({ severity: 'warning', path, message });
  }

  error(path: string, message: string): void {
    this.list.push({ severity: 'error', path, message });
  }
}

function readOptionalString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  sink: DiagnosticSink,
): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v === 'string') return v;
  sink.warn(path ? `${path}.${key}` : key, 'Expected a string. The value was dropped.');
  return undefined;
}

function readOptionalBoolean(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  sink: DiagnosticSink,
): boolean | undefined {
  const v = obj[key];
  if (v === undefined || typeof v === 'boolean') return v;
  sink.warn(`${path}.${key}`, 'Expected true or false. The value was dropped.');
  return undefined;
}

function readRecordOfRecords(
  v: unknown,
  path: string,
  sink: DiagnosticSink,
): Record<string, Record<string, unknown>> | undefined {
  if (v === undefined) return undefined;
  if (!isRecord(v)) {
    sink.warn(path, 'Expected an object. The value was dropped.');
    return undefined;
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, fields] of Object.entries(v)) {
    if (isRecord(fields)) out[name] = fields;
    else sink.warn(`${path}.${name}`, 'Expected an object. The entry was dropped.');
  }
  return out;
}

function readTransform(v: unknown, path: string, sink: DiagnosticSink): TransformOverride | undefined {
  if (v === undefined) return undefined;
  if (!isRecord(v)) {
    sink.warn(path, 'Expected an object. The transform was dropped.');
    return undefined;
  }
  const out: { -readonly [K in keyof TransformOverride]: TransformOverride[K] } = {};
  for (const key of TRANSFORM_KEYS) {
    const n = v[key];
    if (n === undefined) continue;
    if (typeof n === 'number' && Number.isFinite(n)) out[key] = n;
    else sink.warn(`${path}.${key}`, 'Expected a finite number. The value was dropped.');
  }
  return out;
}

function readEntity(v: unknown, path: string, sink: DiagnosticSink): SceneEntityDef | null {
  if (!isRecord(v)) {
    sink.warn(path, 'Expected an object. The entity was dropped.');
    return null;
  }
  const socket = v['socket'];
  const validSocket = socket === undefined || typeof socket === 'string' || typeof socket === 'number';
  if (!validSocket) sink.warn(`${path}.socket`, 'Expected a string or a number. The value was dropped.');

  const id = readOptionalString(v, 'id', path, sink);
  const enabled = readOptionalBoolean(v, 'enabled', path, sink);
  const name = readOptionalString(v, 'name', path, sink);
  const parent = readOptionalString(v, 'parent', path, sink);
  const prefab = readOptionalString(v, 'prefab', path, sink);
  const transform = readTransform(v['transform'], `${path}.transform`, sink);
  const components = readRecordOfRecords(v['components'], `${path}.components`, sink);
  const behaviors = readRecordOfRecords(v['behaviors'], `${path}.behaviors`, sink);
  return {
    ...(id !== undefined ? { id } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(parent !== undefined ? { parent } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(validSocket && socket !== undefined ? { socket } : {}),
    ...(prefab !== undefined ? { prefab } : {}),
    ...(transform !== undefined ? { transform } : {}),
    ...(components !== undefined ? { components } : {}),
    ...(behaviors !== undefined ? { behaviors } : {}),
  };
}

function readUiLayer(v: unknown, path: string, sink: DiagnosticSink): SceneUiLayerDef | null {
  if (typeof v === 'string') return v;
  if (!isRecord(v) || typeof v['id'] !== 'string') {
    sink.warn(path, 'Expected a string or an object with an "id". The layer was dropped.');
    return null;
  }
  const props = v['props'];
  const zOrder = v['zOrder'];
  const enabled = readOptionalBoolean(v, 'enabled', path, sink);
  if (props !== undefined && !isRecord(props)) sink.warn(`${path}.props`, 'Expected an object. The value was dropped.');
  if (zOrder !== undefined && typeof zOrder !== 'number') {
    sink.warn(`${path}.zOrder`, 'Expected a number. The value was dropped.');
  }
  return {
    id: v['id'],
    ...(isRecord(props) ? { props } : {}),
    ...(typeof zOrder === 'number' ? { zOrder } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
  };
}

function readOnEnter(v: unknown, sink: DiagnosticSink): SceneOnEnter | undefined {
  if (v === undefined) return undefined;
  if (!isRecord(v) || typeof v['proc'] !== 'string') {
    sink.warn('onEnter', 'Expected an object with a "proc" string. The value was dropped.');
    return undefined;
  }
  const args = v['args'];
  if (args !== undefined && !isRecord(args)) sink.warn('onEnter.args', 'Expected an object. The value was dropped.');
  return { proc: v['proc'], ...(isRecord(args) ? { args } : {}) };
}

function readList<T>(
  v: unknown,
  key: string,
  sink: DiagnosticSink,
  readItem: (item: unknown, path: string) => T | null,
): T[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) {
    sink.warn(key, 'Expected an array. The value was dropped.');
    return undefined;
  }
  return v.flatMap((item, i) => readItem(item, `${key}[${i}]`) ?? []);
}

/**
 * Builds a `SceneDefinition` from the parsed contents of a `.scene.yaml` file.
 * `fallbackId` names the scene when the file has no `id`; callers pass the file name.
 */
export function decodeScene(raw: unknown, fallbackId: string): DecodedScene {
  const sink = new DiagnosticSink();
  if (!isRecord(raw)) {
    sink.error('', 'A scene file must contain a mapping.');
    return { scene: null, diagnostics: sink.list };
  }
  if (!Array.isArray(raw['entities'])) {
    sink.error('entities', 'A scene needs an "entities" array.');
    return { scene: null, diagnostics: sink.list };
  }

  const id = readOptionalString(raw, 'id', '', sink) ?? fallbackId;
  const ui = readList(raw['ui'], 'ui', sink, (item, path) => readUiLayer(item, path, sink));
  const onEnter = readOnEnter(raw['onEnter'], sink);
  const entities = readList(raw['entities'], 'entities', sink, (item, path) => readEntity(item, path, sink)) ?? [];

  return {
    scene: {
      id,
      ...(ui !== undefined ? { ui } : {}),
      ...(onEnter !== undefined ? { onEnter } : {}),
      entities,
    },
    diagnostics: sink.list,
  };
}
