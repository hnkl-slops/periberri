import { describe, expect, it } from 'vitest';
import { buildGlbBuffer, parseGlbMeshAndSkin } from './glb.ts';

function makeTestSkinnedGlb(): Uint8Array {
  // 3 vertices (1 triangle), 2 bones, 1 morph target
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const joints = new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0]);
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const morphPos = new Float32Array([0, 0.1, 0, 0, 0.2, 0, 0, 0.3, 0]);
  const invBind = new Float32Array(32);
  invBind[0] = invBind[5] = invBind[10] = invBind[15] = 1;
  invBind[16] = invBind[21] = invBind[26] = invBind[31] = 1;
  invBind[28] = -0.5; // second bone IBM translation X

  const image = new Uint8Array([1, 2, 3, 4]);

  const chunks = [positions, normals, uvs, joints, weights, indices, morphPos, invBind, image];
  let totalBytes = 0;
  const offsets: number[] = [];
  for (const c of chunks) {
    // 4-byte align
    totalBytes = (totalBytes + 3) & ~3;
    offsets.push(totalBytes);
    totalBytes += c.byteLength;
  }
  const bin = new Uint8Array(totalBytes);
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    bin.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), offsets[i]!);
  }

  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: totalBytes }],
    bufferViews: chunks.map((c, i) => ({
      buffer: 0,
      byteOffset: offsets[i]!,
      byteLength: c.byteLength,
    })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, // 0: pos
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' }, // 1: norm
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' }, // 2: uv
      { bufferView: 3, componentType: 5123, count: 3, type: 'VEC4' }, // 3: joints
      { bufferView: 4, componentType: 5126, count: 3, type: 'VEC4' }, // 4: weights
      { bufferView: 5, componentType: 5123, count: 3, type: 'SCALAR' }, // 5: indices
      { bufferView: 6, componentType: 5126, count: 3, type: 'VEC3' }, // 6: morph0
      { bufferView: 7, componentType: 5126, count: 2, type: 'MAT4' }, // 7: ibm
    ],
    meshes: [
      {
        name: 'AvatarBody',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 },
            indices: 5,
            targets: [{ POSITION: 6 }],
          },
        ],
        weights: [0],
      },
    ],
    skins: [{ name: 'Armature', joints: [0, 1], inverseBindMatrices: 7 }],
    nodes: [
      { name: 'hips', children: [1] },
      { name: 'head' },
      { name: 'meshNode', mesh: 0, skin: 0 },
    ],
    materials: [
      {
        name: 'Skin',
        pbrMetallicRoughness: {
          baseColorFactor: [1, 0.5, 0.5, 1],
          baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0] } } },
        },
        alphaMode: 'MASK',
        alphaCutoff: 0.25,
        doubleSided: true,
        extensions: { EXT_example: { glow: 1 } },
      },
    ],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ wrapS: 33071 }],
    images: [{ mimeType: 'image/png', bufferView: 8 }],
    extensions: { EXT_example: { version: 1 } },
  };

  return buildGlbBuffer(json, bin);
}

describe('parseGlbMeshAndSkin', () => {
  it('reads meshes, skins, morph targets, materials and images', () => {
    const glbBytes = makeTestSkinnedGlb();
    const parsed = parseGlbMeshAndSkin(glbBytes);

    expect(parsed.version).toBe(2);
    expect(parsed.meshes).toHaveLength(1);
    expect(parsed.meshes[0]!.primitives[0]!.vertexCount).toBe(3);
    expect(parsed.meshes[0]!.primitives[0]!.morphTargetDeltas).toHaveLength(1);
    expect(parsed.skins).toHaveLength(1);
    expect(parsed.skins[0]!.joints).toEqual([0, 1]);
    expect(parsed.skins[0]!.inverseBindMatrices[28]).toBeCloseTo(-0.5, 5);
    expect(parsed.extensions).toEqual({ EXT_example: { version: 1 } });
    expect(parsed.materials).toEqual([
      {
        name: 'Skin',
        baseColor: [1, 0.5, 0.5, 1],
        baseColorTexture: { image: 0, wrapRepeat: false, offset: [0.5, 0], scale: [1, 1] },
        emissive: [0, 0, 0],
        emissiveTexture: null,
        alphaMode: 'MASK',
        alphaCutoff: 0.25,
        doubleSided: true,
        extensions: { EXT_example: { glow: 1 } },
      },
    ]);
    expect(parsed.images).toEqual([{ mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3, 4]) }]);
  });
});
