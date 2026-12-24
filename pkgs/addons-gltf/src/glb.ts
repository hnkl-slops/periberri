/**
 * Pure-TS GLB / glTF 2.0 binary mesh, skin, morph-target, and material extractor.
 * Zero external dependencies — works identically in Native PerryTS AOT and Web/WASM.
 */

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_CHUNK_JSON = 0x4e4f534a; // 'JSON'
const GLB_CHUNK_BIN = 0x004e4942; // 'BIN\0'

const COMPONENT_BYTE_SIZE: Record<number, number> = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

/** What an integer of a normalized accessor is divided by. */
const NORMALIZED_MAX: Record<number, number> = {
  5120: 127,
  5121: 255,
  5122: 32767,
  5123: 65535,
};

const TYPE_COMPONENT_COUNT: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

interface GltfBufferViewJson {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfAccessorJson {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
}

interface GltfPrimitiveJson {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  targets?: Record<string, number>[];
}

interface GltfMeshJson {
  name?: string;
  primitives: GltfPrimitiveJson[];
  weights?: number[];
}

interface GltfSkinJson {
  name?: string;
  inverseBindMatrices?: number;
  skeleton?: number;
  joints: number[];
}

interface GltfNodeJson {
  name?: string;
  children?: number[];
  mesh?: number;
  skin?: number;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
}

interface GltfTextureInfoJson {
  index: number;
  extensions?: { KHR_texture_transform?: { offset?: [number, number]; scale?: [number, number] } };
}

interface GltfMaterialJson {
  name?: string;
  pbrMetallicRoughness?: { baseColorFactor?: [number, number, number, number]; baseColorTexture?: GltfTextureInfoJson };
  emissiveFactor?: [number, number, number];
  emissiveTexture?: GltfTextureInfoJson;
  alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  alphaCutoff?: number;
  doubleSided?: boolean;
  extensions?: Record<string, unknown>;
}

interface GltfAnimationJson {
  name?: string;
  channels: { sampler: number; target: { node?: number; path: string } }[];
  samplers: { input: number; output: number; interpolation?: 'LINEAR' | 'STEP' | 'CUBICSPLINE' }[];
}

interface GltfRootJson {
  asset?: { version?: string; generator?: string };
  bufferViews?: GltfBufferViewJson[];
  accessors?: GltfAccessorJson[];
  meshes?: GltfMeshJson[];
  skins?: GltfSkinJson[];
  nodes?: GltfNodeJson[];
  materials?: GltfMaterialJson[];
  textures?: { source?: number; sampler?: number }[];
  images?: { mimeType?: string; bufferView?: number }[];
  samplers?: { wrapS?: number }[];
  animations?: GltfAnimationJson[];
  extensions?: Record<string, unknown>;
}

export interface ParsedGlbPrimitive {
  readonly vertexCount: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly joints: Uint32Array;
  readonly weights: Float32Array;
  readonly indices: Uint32Array;
  readonly morphTargetDeltas: readonly Float32Array[];
  readonly materialIndex: number;
}

export interface ParsedGlbMesh {
  readonly name: string;
  readonly primitives: readonly ParsedGlbPrimitive[];
  readonly defaultMorphWeights: Float32Array;
}

export interface ParsedGlbSkin {
  readonly name: string;
  readonly joints: readonly number[];
  readonly skeletonNode: number;
  /** Tightly packed column-major 4x4 matrices (`joints.length * 16` floats). */
  readonly inverseBindMatrices: Float32Array;
}

export interface ParsedGlbNode {
  readonly index: number;
  readonly name: string;
  readonly parent: number;
  readonly children: readonly number[];
  readonly mesh: number;
  readonly skin: number;
  readonly translation: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
  readonly matrix: Float32Array | null;
}

/** What one property of one node does over an animation. */
export interface ParsedGlbTrack {
  readonly node: number;
  readonly path: 'translation' | 'rotation' | 'scale' | 'weights';
  readonly interpolation: 'LINEAR' | 'STEP' | 'CUBICSPLINE';
  /** Seconds of each key, rising. */
  readonly times: Float32Array;
  /** The keys one after another. Each key of a `CUBICSPLINE` is its tangent in, its value and its tangent out. */
  readonly values: Float32Array;
}

export interface ParsedGlbAnimation {
  readonly name: string;
  readonly tracks: readonly ParsedGlbTrack[];
}

export interface ParsedGlbTexture {
  /** Index into `images`. */
  readonly image: number;
  readonly wrapRepeat: boolean;
  readonly offset: readonly [number, number];
  readonly scale: readonly [number, number];
}

export interface ParsedGlbMaterial {
  readonly name: string;
  readonly baseColor: readonly [number, number, number, number];
  readonly baseColorTexture: ParsedGlbTexture | null;
  readonly emissive: readonly [number, number, number];
  readonly emissiveTexture: ParsedGlbTexture | null;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  /** The extensions of the material, uninterpreted. */
  readonly extensions: Readonly<Record<string, unknown>>;
}

/** An image as it is in the file, still encoded. */
export interface ParsedGlbImage {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface ParsedGlbModel {
  readonly version: number;
  readonly meshes: readonly ParsedGlbMesh[];
  readonly skins: readonly ParsedGlbSkin[];
  readonly nodes: readonly ParsedGlbNode[];
  readonly animations: readonly ParsedGlbAnimation[];
  readonly materials: readonly ParsedGlbMaterial[];
  /** Null for an image that is not stored in the file. */
  readonly images: readonly (ParsedGlbImage | null)[];
  /** The extensions at the root of the file, uninterpreted. */
  readonly extensions: Readonly<Record<string, unknown>>;
}

function readComponent(view: DataView, byteOffset: number, componentType: number): number {
  switch (componentType) {
    case 5120:
      return view.getInt8(byteOffset);
    case 5121:
      return view.getUint8(byteOffset);
    case 5122:
      return view.getInt16(byteOffset, true);
    case 5123:
      return view.getUint16(byteOffset, true);
    case 5125:
      return view.getUint32(byteOffset, true);
    case 5126:
      return view.getFloat32(byteOffset, true);
    default:
      throw new Error(`Unsupported glTF accessor componentType: ${componentType}`);
  }
}

function readAccessorAsFloat32(
  json: GltfRootJson,
  bin: DataView,
  accessorIndex: number,
): Float32Array {
  const accessor = json.accessors?.[accessorIndex];
  if (!accessor) throw new Error(`Missing glTF accessor ${accessorIndex}`);
  const numComps = TYPE_COMPONENT_COUNT[accessor.type];
  const compSize = COMPONENT_BYTE_SIZE[accessor.componentType];
  if (!numComps || !compSize) {
    throw new Error(`Unsupported accessor type "${accessor.type}" / ${accessor.componentType}`);
  }
  const out = new Float32Array(accessor.count * numComps);
  if (accessor.bufferView === undefined) return out;
  const bv = json.bufferViews?.[accessor.bufferView];
  if (!bv) throw new Error(`Missing glTF bufferView ${accessor.bufferView}`);

  const baseOffset = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = bv.byteStride ?? numComps * compSize;
  const divisor = accessor.normalized ? (NORMALIZED_MAX[accessor.componentType] ?? 1) : 1;

  for (let i = 0; i < accessor.count; i++) {
    const elemOff = baseOffset + i * stride;
    for (let c = 0; c < numComps; c++) {
      const value = readComponent(bin, elemOff + c * compSize, accessor.componentType) / divisor;
      // The most negative integer would fall just below -1.
      out[i * numComps + c] = divisor === 1 ? value : Math.max(-1, value);
    }
  }
  return out;
}

function readAccessorAsUint32(
  json: GltfRootJson,
  bin: DataView,
  accessorIndex: number,
): Uint32Array {
  const accessor = json.accessors?.[accessorIndex];
  if (!accessor) throw new Error(`Missing glTF accessor ${accessorIndex}`);
  const numComps = TYPE_COMPONENT_COUNT[accessor.type];
  const compSize = COMPONENT_BYTE_SIZE[accessor.componentType];
  if (!numComps || !compSize) {
    throw new Error(`Unsupported accessor type "${accessor.type}" / ${accessor.componentType}`);
  }
  const out = new Uint32Array(accessor.count * numComps);
  if (accessor.bufferView === undefined) return out;
  const bv = json.bufferViews?.[accessor.bufferView];
  if (!bv) throw new Error(`Missing glTF bufferView ${accessor.bufferView}`);

  const baseOffset = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = bv.byteStride ?? numComps * compSize;

  for (let i = 0; i < accessor.count; i++) {
    const elemOff = baseOffset + i * stride;
    for (let c = 0; c < numComps; c++) {
      out[i * numComps + c] =
        readComponent(bin, elemOff + c * compSize, accessor.componentType) >>> 0;
    }
  }
  return out;
}

const CLAMP_TO_EDGE = 33071;

function parseTexture(json: GltfRootJson, info: GltfTextureInfoJson | undefined): ParsedGlbTexture | null {
  const texture = info && json.textures?.[info.index];
  if (texture?.source === undefined) return null;
  const transform = info?.extensions?.KHR_texture_transform;
  return {
    image: texture.source,
    wrapRepeat: json.samplers?.[texture.sampler ?? -1]?.wrapS !== CLAMP_TO_EDGE,
    offset: transform?.offset ?? [0, 0],
    scale: transform?.scale ?? [1, 1],
  };
}

function parseMaterials(json: GltfRootJson): ParsedGlbMaterial[] {
  return (json.materials ?? []).map((material, index) => ({
    name: material.name ?? `material_${index}`,
    baseColor: material.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1],
    baseColorTexture: parseTexture(json, material.pbrMetallicRoughness?.baseColorTexture),
    emissive: material.emissiveFactor ?? [0, 0, 0],
    emissiveTexture: parseTexture(json, material.emissiveTexture),
    alphaMode: material.alphaMode ?? 'OPAQUE',
    alphaCutoff: material.alphaCutoff ?? 0.5,
    doubleSided: material.doubleSided ?? false,
    extensions: material.extensions ?? {},
  }));
}

const TRACK_PATHS: readonly string[] = ['translation', 'rotation', 'scale', 'weights'];

function parseAnimations(json: GltfRootJson, bin: DataView): ParsedGlbAnimation[] {
  return (json.animations ?? []).map(({ name, channels, samplers }, index) => ({
    name: name ?? `animation_${index}`,
    // Extensions animate other things, which have no node or a path of their own.
    tracks: channels.flatMap(({ sampler, target: { node, path } }) => {
      const source = samplers[sampler];
      if (!source || node === undefined || !TRACK_PATHS.includes(path)) return [];
      return [
        {
          node,
          path: path as ParsedGlbTrack['path'],
          interpolation: source.interpolation ?? 'LINEAR',
          times: readAccessorAsFloat32(json, bin, source.input),
          values: readAccessorAsFloat32(json, bin, source.output),
        },
      ];
    }),
  }));
}

function parseImages(json: GltfRootJson, bin: Uint8Array): (ParsedGlbImage | null)[] {
  return (json.images ?? []).map(({ mimeType, bufferView }) => {
    const view = json.bufferViews?.[bufferView ?? -1];
    if (!view) return null;
    const start = view.byteOffset ?? 0;
    return { mimeType: mimeType ?? '', bytes: bin.subarray(start, start + view.byteLength) };
  });
}

/**
 * Reads the meshes, skins, morph targets, nodes, animations, materials and still encoded images of a GLB file.
 */
export function parseGlbMeshAndSkin(input: Uint8Array | ArrayBuffer): ParsedGlbModel {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 12) {
    throw new Error(`Invalid GLB: expected at least 12 bytes, got ${bytes.byteLength}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`Unsupported GLB version: ${version}`);
  }
  const totalLength = view.getUint32(8, true);
  if (totalLength > bytes.byteLength) {
    throw new Error(`Truncated GLB: header length ${totalLength} > buffer ${bytes.byteLength}`);
  }

  let jsonText = '';
  let binSlice: Uint8Array = new Uint8Array(0);
  let offset = 12;
  const decoder = new TextDecoder('utf-8');

  while (offset + 8 <= totalLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLen;
    if (chunkEnd > totalLength) {
      throw new Error(`GLB chunk extends past end of file`);
    }
    if (chunkType === GLB_CHUNK_JSON) {
      jsonText = decoder.decode(bytes.subarray(chunkStart, chunkEnd));
    } else if (chunkType === GLB_CHUNK_BIN) {
      binSlice = bytes.subarray(chunkStart, chunkEnd);
    }
    offset = chunkEnd;
  }

  if (!jsonText) {
    throw new Error('GLB missing JSON chunk');
  }

  const root = JSON.parse(jsonText) as GltfRootJson;
  const binView = new DataView(binSlice.buffer, binSlice.byteOffset, binSlice.byteLength);

  // Parse nodes and parent relationships
  const rawNodes = root.nodes ?? [];
  const parents = new Int32Array(rawNodes.length).fill(-1);
  for (let i = 0; i < rawNodes.length; i++) {
    const children = rawNodes[i]!.children ?? [];
    for (let c = 0; c < children.length; c++) {
      const childIdx = children[c]!;
      if (childIdx >= 0 && childIdx < parents.length) {
        parents[childIdx] = i;
      }
    }
  }
  const nodes: ParsedGlbNode[] = rawNodes.map((n, index) => ({
    index,
    name: n.name ?? `node_${index}`,
    parent: parents[index]!,
    children: n.children ?? [],
    mesh: n.mesh ?? -1,
    skin: n.skin ?? -1,
    translation: n.translation ?? [0, 0, 0],
    rotation: n.rotation ?? [0, 0, 0, 1],
    scale: n.scale ?? [1, 1, 1],
    matrix: n.matrix ? new Float32Array(n.matrix) : null,
  }));

  const skins: ParsedGlbSkin[] = (root.skins ?? []).map((s, idx) => {
    let inverseBindMatrices: Float32Array;
    if (s.inverseBindMatrices !== undefined) {
      inverseBindMatrices = readAccessorAsFloat32(root, binView, s.inverseBindMatrices);
    } else {
      inverseBindMatrices = new Float32Array(s.joints.length * 16);
      for (let j = 0; j < s.joints.length; j++) {
        inverseBindMatrices[j * 16 + 0] = 1;
        inverseBindMatrices[j * 16 + 5] = 1;
        inverseBindMatrices[j * 16 + 10] = 1;
        inverseBindMatrices[j * 16 + 15] = 1;
      }
    }
    return {
      name: s.name ?? `skin_${idx}`,
      joints: s.joints,
      skeletonNode: s.skeleton ?? -1,
      inverseBindMatrices,
    };
  });

  const meshes: ParsedGlbMesh[] = (root.meshes ?? []).map((m, mIdx) => {
    const primitives: ParsedGlbPrimitive[] = m.primitives.map((p) => {
      const posAcc = p.attributes['POSITION'];
      if (posAcc === undefined) {
        throw new Error(`Mesh "${m.name ?? mIdx}" primitive missing POSITION attribute`);
      }
      const positions = readAccessorAsFloat32(root, binView, posAcc);
      const vertexCount = positions.length / 3;

      const normals =
        p.attributes['NORMAL'] !== undefined
          ? readAccessorAsFloat32(root, binView, p.attributes['NORMAL']!)
          : new Float32Array(vertexCount * 3);
      if (p.attributes['NORMAL'] === undefined) {
        for (let v = 0; v < vertexCount; v++) normals[v * 3 + 1] = 1;
      }

      const uvs =
        p.attributes['TEXCOORD_0'] !== undefined
          ? readAccessorAsFloat32(root, binView, p.attributes['TEXCOORD_0']!)
          : new Float32Array(vertexCount * 2);

      const joints =
        p.attributes['JOINTS_0'] !== undefined
          ? readAccessorAsUint32(root, binView, p.attributes['JOINTS_0']!)
          : new Uint32Array(vertexCount * 4);

      const weights =
        p.attributes['WEIGHTS_0'] !== undefined
          ? readAccessorAsFloat32(root, binView, p.attributes['WEIGHTS_0']!)
          : new Float32Array(vertexCount * 4);
      if (p.attributes['WEIGHTS_0'] === undefined) {
        for (let v = 0; v < vertexCount; v++) weights[v * 4] = 1;
      }

      let indices: Uint32Array;
      if (p.indices !== undefined) {
        indices = readAccessorAsUint32(root, binView, p.indices);
      } else {
        indices = new Uint32Array(vertexCount);
        for (let v = 0; v < vertexCount; v++) indices[v] = v;
      }

      const morphTargetDeltas: Float32Array[] = [];
      for (const target of p.targets ?? []) {
        if (target['POSITION'] !== undefined) {
          morphTargetDeltas.push(readAccessorAsFloat32(root, binView, target['POSITION']!));
        }
      }

      return {
        vertexCount,
        positions,
        normals,
        uvs,
        joints,
        weights,
        indices,
        morphTargetDeltas,
        materialIndex: p.material ?? -1,
      };
    });

    const morphCount = primitives[0]?.morphTargetDeltas.length ?? 0;
    const defaultMorphWeights = new Float32Array(morphCount);
    if (m.weights) {
      for (let i = 0; i < Math.min(morphCount, m.weights.length); i++) {
        defaultMorphWeights[i] = m.weights[i]!;
      }
    }

    return {
      name: m.name ?? `mesh_${mIdx}`,
      primitives,
      defaultMorphWeights,
    };
  });

  return {
    version,
    meshes,
    skins,
    nodes,
    animations: parseAnimations(root, binView),
    materials: parseMaterials(root),
    images: parseImages(root, binSlice),
    extensions: root.extensions ?? {},
  };
}

/**
 * Packs a JSON object and optional binary buffer into a 4-byte aligned GLB v2 payload.
 */
export function buildGlbBuffer(jsonObj: unknown, binData?: Uint8Array): Uint8Array {
  const encoder = new TextEncoder();
  const rawJson = encoder.encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const jsonChunkLen = rawJson.byteLength + jsonPad;

  const rawBin = binData ?? new Uint8Array(0);
  const binPad = (4 - (rawBin.byteLength % 4)) % 4;
  const binChunkLen = rawBin.byteLength + binPad;
  const hasBin = rawBin.byteLength > 0;

  const totalLength = 12 + 8 + jsonChunkLen + (hasBin ? 8 + binChunkLen : 0);
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);

  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);

  let off = 12;
  view.setUint32(off, jsonChunkLen, true);
  view.setUint32(off + 4, GLB_CHUNK_JSON, true);
  out.set(rawJson, off + 8);
  for (let i = 0; i < jsonPad; i++) out[off + 8 + rawJson.byteLength + i] = 0x20;
  off += 8 + jsonChunkLen;

  if (hasBin) {
    view.setUint32(off, binChunkLen, true);
    view.setUint32(off + 4, GLB_CHUNK_BIN, true);
    out.set(rawBin, off + 8);
  }

  return out;
}
