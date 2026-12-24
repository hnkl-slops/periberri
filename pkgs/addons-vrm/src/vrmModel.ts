import {
  type ParsedGlbMaterial,
  type ParsedGlbModel,
  type ParsedGlbNode,
  type ParsedGlbPrimitive,
  type ParsedGlbSkin,
  parseGlbMeshAndSkin,
} from '@periberri/addons-gltf';
import { decodePng } from '@periberri/asset';
import { type Color3Tuple, Geometry3D, Material3D, mergeGeometries3D, Texture3D } from '@periberri/render';
import { parseVrmSprings, type VrmSpringJoint } from './springBoneMeta.ts';
import { type ParsedVrmMeta, parseVrmMeta } from './vrmMeta.ts';

/** Joints that move vertices, as node indices, with one inverse bind matrix of 16 numbers each. */
export interface VrmSkin {
  readonly joints: readonly number[];
  readonly inverseBindMatrices: Float32Array;
}

/** What one draw of a body takes. */
export interface VrmPart {
  readonly geometry: Geometry3D;
  readonly material: Material3D;
  /** Four joints of the model's `skin` for each vertex. */
  readonly joints: Float32Array;
  readonly weights: Float32Array;
}

/** A loaded VRM file. The bodies made from it share its geometry and textures. */
export interface VrmModel {
  readonly meta: ParsedVrmMeta;
  readonly nodes: readonly ParsedGlbNode[];
  /** In the order they are drawn. */
  readonly parts: readonly VrmPart[];
  readonly skin: VrmSkin;
  /** The bones that swing, such as those of hair and clothes. */
  readonly springs: readonly VrmSpringJoint[];
}

/** What only the VRM extensions say about a material. */
interface MaterialHints {
  /** Whether a see-through material hides what is behind it from later draws. */
  readonly writesDepth: boolean;
  readonly renderQueue: number;
}

interface Vrm0MaterialJson {
  renderQueue?: number;
  floatProperties?: { _ZWrite?: number };
}

interface MtoonJson {
  transparentWithZWrite?: boolean;
  renderQueueOffsetNumber?: number;
}

const IDENTITY = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

/** The renderer lights colours as they are shown on screen, while glTF gives them in linear light. */
const fromLinear = ([r, g, b]: Color3Tuple | readonly [number, number, number, number]): Color3Tuple => [
  r ** (1 / 2.2),
  g ** (1 / 2.2),
  b ** (1 / 2.2),
];

function readMaterialHints({ extensions, materials }: ParsedGlbModel, index: number): MaterialHints {
  const vrm0 = extensions['VRM'] as { materialProperties?: Vrm0MaterialJson[] } | undefined;
  const vrm1 = materials[index]?.extensions['VRMC_materials_mtoon'] as MtoonJson | undefined;
  const properties = vrm0?.materialProperties?.[index];
  return {
    writesDepth: vrm1?.transparentWithZWrite ?? properties?.floatProperties?._ZWrite === 1,
    renderQueue: vrm1?.renderQueueOffsetNumber ?? properties?.renderQueue ?? 0,
  };
}

function createMaterial(source: ParsedGlbMaterial, map: Texture3D | null, { writesDepth }: MaterialHints): Material3D {
  const { baseColor, alphaMode } = source;
  const transparent = alphaMode === 'BLEND';
  return new Material3D({
    color: fromLinear(baseColor),
    opacity: transparent ? baseColor[3] : 1,
    // The glow of a texture is not drawn. Its factor alone would make the whole surface glow.
    emissive: source.emissiveTexture ? [0, 0, 0] : fromLinear([...source.emissive]),
    map,
    alphaTest: alphaMode === 'MASK' ? source.alphaCutoff : 0,
    toonSteps: true,
    transparent,
    depthWrite: !transparent || writesDepth,
    doubleSide: source.doubleSided,
  });
}

/** Leaves the vertices that no triangle uses out. Exporters often give each part the vertices of the whole mesh. */
function compactPrimitive(source: ParsedGlbPrimitive): Pick<VrmPart, 'geometry' | 'joints' | 'weights'> {
  const slots = new Int32Array(source.vertexCount).fill(-1);
  const used: number[] = [];
  const indices = source.indices.map((vertex) => {
    if (slots[vertex] === -1) slots[vertex] = used.push(vertex) - 1;
    return slots[vertex]!;
  });
  const pick = (values: ArrayLike<number>, size: number): Float32Array => {
    const out = new Float32Array(used.length * size);
    used.forEach((vertex, slot) => {
      for (let i = 0; i < size; i++) out[slot * size + i] = values[vertex * size + i]!;
    });
    return out;
  };
  return {
    geometry: new Geometry3D({
      positions: pick(source.positions, 3),
      normals: pick(source.normals, 3),
      uvs: pick(source.uvs, 2),
      indices,
    }),
    joints: pick(source.joints, 4),
    weights: pick(source.weights, 4),
  };
}

/**
 * Gathers the joints that weigh on a vertex, from every skin of a file, into one skin. Exporters often give each mesh a
 * skin with every joint of the model, although only a few of them move it.
 */
class SkinMerger {
  private readonly joints: number[] = [];
  private readonly inverseBinds: Float32Array[] = [];
  private readonly slots = new Map<string, number>();

  /** The joints of `source` as joints of the merged skin. Those without a weight become the first one. */
  add(source: Pick<ParsedGlbSkin, 'joints' | 'inverseBindMatrices'>, joints: Float32Array, weights: Float32Array): Float32Array {
    const slots = new Map<number, number>();
    return joints.map((joint, i) => {
      if (weights[i] === 0) return 0;
      let slot = slots.get(joint);
      if (slot === undefined) {
        slot = this.slotOf(source.joints[joint]!, source.inverseBindMatrices.slice(joint * 16, joint * 16 + 16));
        slots.set(joint, slot);
      }
      return slot;
    });
  }

  private slotOf(joint: number, inverseBind: Float32Array): number {
    const key = `${joint}|${inverseBind.join()}`;
    let slot = this.slots.get(key);
    if (slot === undefined) {
      slot = this.joints.push(joint) - 1;
      this.inverseBinds.push(inverseBind);
      this.slots.set(key, slot);
    }
    return slot;
  }

  finish(): VrmSkin {
    const inverseBindMatrices = new Float32Array(this.joints.length * 16);
    this.inverseBinds.forEach((matrix, i) => inverseBindMatrices.set(matrix, i * 16));
    return { joints: this.joints, inverseBindMatrices };
  }
}

function concat(arrays: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(arrays.reduce((length, array) => length + array.length, 0));
  let end = 0;
  for (const array of arrays) {
    out.set(array, end);
    end += array.length;
  }
  return out;
}

/** Joins the parts that are drawn one after another with the same material, so that each run takes one draw. */
function joinParts(parts: readonly VrmPart[]): VrmPart[] {
  const runs: VrmPart[][] = [];
  for (const part of parts) {
    const run = runs.at(-1);
    if (run && run[0]!.material === part.material) run.push(part);
    else runs.push([part]);
  }
  return runs.map((run) => ({
    material: run[0]!.material,
    geometry: mergeGeometries3D(run.map(({ geometry }) => geometry)),
    joints: concat(run.map(({ joints }) => joints)),
    weights: concat(run.map(({ weights }) => weights)),
  }));
}

/**
 * Loads a VRM 0.x or 1.0 file. Decoding large textures takes long, so other work gets a turn before each one.
 * Throws for a file that is no VRM, that has no hips, or that has textures other than PNG.
 */
export async function loadVrm(bytes: Uint8Array): Promise<VrmModel> {
  const glb = parseGlbMeshAndSkin(bytes);
  const meta = parseVrmMeta(glb.extensions);
  if (!meta) throw new Error('loadVrm: the file has no VRM extension');
  if (!meta.humanBones.has('hips')) throw new Error('loadVrm: the model has no hips');

  const textures = new Map<string, Texture3D>();
  const pictures = new Map<number, ReturnType<typeof decodePng>>();
  const materials: Material3D[] = [];
  for (const [index, source] of glb.materials.entries()) {
    const place = source.baseColorTexture;
    const key = JSON.stringify(place);
    if (place && !textures.has(key)) {
      if (!pictures.has(place.image)) {
        const image = glb.images[place.image];
        if (image?.mimeType !== 'image/png') {
          throw new Error(`loadVrm: the texture of "${source.name}" is ${image?.mimeType ?? 'not in the file'}. Only PNG is read.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        pictures.set(place.image, decodePng(image.bytes));
      }
      textures.set(
        key,
        new Texture3D(
          { kind: 'rgba', ...pictures.get(place.image)! },
          { wrapRepeat: place.wrapRepeat, repeat: [...place.scale], offset: [...place.offset] },
        ),
      );
    }
    materials.push(createMaterial(source, textures.get(key) ?? null, readMaterialHints(glb, index)));
  }
  const plain = new Material3D({ toonSteps: true });

  const merger = new SkinMerger();
  const parts = glb.nodes.flatMap((node) => {
    const mesh = glb.meshes[node.mesh];
    if (!mesh) return [];
    // A mesh without a skin follows its node, as if every vertex hung on that one joint.
    const skin = glb.skins[node.skin] ?? { joints: [node.index], inverseBindMatrices: IDENTITY };
    return mesh.primitives.map((primitive) => {
      const { geometry, joints, weights } = compactPrimitive(primitive);
      return {
        part: {
          geometry,
          material: materials[primitive.materialIndex] ?? plain,
          joints: merger.add(skin, joints, weights),
          weights,
        },
        renderQueue: readMaterialHints(glb, primitive.materialIndex).renderQueue,
      };
    });
  });
  parts.sort((a, b) => a.renderQueue - b.renderQueue);
  return {
    meta,
    nodes: glb.nodes,
    parts: joinParts(parts.map(({ part }) => part)),
    skin: merger.finish(),
    springs: parseVrmSprings(glb.extensions, glb.nodes),
  };
}
