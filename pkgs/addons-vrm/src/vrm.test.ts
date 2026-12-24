import { buildGlbBuffer } from '@periberri/addons-gltf';
import { SkinnedMeshNode3D } from '@periberri/render';
import { describe, expect, it } from 'vitest';
import { loadVrm } from './vrmModel.ts';
import { VrmInstance } from './vrmInstance.ts';
import { parseVrmMeta } from './vrmMeta.ts';

const S = Math.SQRT1_2;

interface Fixture {
  spec: '0.x' | '1.0';
  /** Turn of the upper arm's own axes at rest. The body stands the same whatever it is. */
  armAxes?: [number, number, number, number];
  json?: Record<string, unknown>;
}

/** Hips 1 m up, a left shoulder joint 0.5 m above them, and a triangle whose first corner is 1 m out along the arm. */
function makeVrm({ spec, armAxes = [0, 0, 0, 1], json }: Fixture): Uint8Array {
  // A model of VRM 0.x faces -Z, which puts its left on -X.
  const left = spec === '1.0' ? 1 : -1;
  const [x, y, z, w] = armAxes;
  const inverseTurn = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const inverseBind = [
    ...[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1],
    ...inverseTurn.flatMap((column) => [...column, 0]),
    ...inverseTurn[1]!.map((_, row) => -1.5 * inverseTurn[1]![row]!),
    1,
  ];
  const chunks = [
    // The last corner belongs to no triangle.
    new Float32Array([left, 1.5, 0, left, 1.6, 0, 0, 1, 0, 9, 9, 9]),
    new Uint16Array([1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    new Uint32Array([0, 1, 2]),
    new Float32Array(inverseBind),
  ];
  const bin = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let end = 0;
  const bufferViews = chunks.map((chunk) => {
    bin.set(new Uint8Array(chunk.buffer), end);
    end += chunk.byteLength;
    return { buffer: 0, byteOffset: end - chunk.byteLength, byteLength: chunk.byteLength };
  });
  const bones = { hips: 0, leftUpperArm: 1 };
  return buildGlbBuffer(
    {
      asset: { version: '2.0' },
      bufferViews,
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 4, type: 'VEC4' },
        { bufferView: 2, componentType: 5126, count: 4, type: 'VEC4' },
        { bufferView: 3, componentType: 5125, count: 3, type: 'SCALAR' },
        { bufferView: 4, componentType: 5126, count: 2, type: 'MAT4' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }, indices: 3 }] }],
      skins: [{ joints: [0, 1], inverseBindMatrices: 4 }],
      nodes: [
        { translation: [0, 1, 0], children: [1] },
        { translation: [0, 0.5, 0], rotation: armAxes },
        { mesh: 0, skin: 0 },
      ],
      extensions:
        spec === '1.0'
          ? { VRMC_vrm: { humanoid: { humanBones: { hips: { node: 0 }, leftUpperArm: { node: 1 } } } } }
          : { VRM: { humanoid: { humanBones: Object.entries(bones).map(([bone, node]) => ({ bone, node })) } } },
      ...json,
    },
    bin,
  );
}

/** Where the corner out along the arm is drawn, in the frame of the body's object. */
function drawnHand(instance: VrmInstance): number[] {
  instance.object.updateMatrixWorld();
  let mesh: SkinnedMeshNode3D | undefined;
  instance.object.traverse((node) => {
    if (node instanceof SkinnedMeshNode3D) mesh = node;
  });
  const [x, y, z] = mesh!.geometry.positions;
  const m = mesh!.boneMatrices.subarray(mesh!.joints[0]! * 16);
  const at = [0, 1, 2].map((row) => m[row]! * x! + m[row + 4]! * y! + m[row + 8]! * z! + m[row + 12]!);
  return mesh!.localToWorld([at[0]!, at[1]!, at[2]!]);
}

const closeTo = (values: number[]) => values.map((value) => expect.closeTo(value, 5));

describe('VrmInstance', () => {
  it.each([
    { name: 'VRM 1.0', fixture: { spec: '1.0' } },
    { name: 'VRM 0.x, which faces the other way', fixture: { spec: '0.x' } },
    { name: 'bones with axes of their own', fixture: { spec: '1.0', armAxes: [S, 0, 0, S] } },
  ] satisfies { name: string; fixture: Fixture }[])('stands and moves the same with $name', async ({ fixture }) => {
    const instance = new VrmInstance(await loadVrm(makeVrm(fixture)));
    // The body faces -Z, so its left is on -X.
    expect(drawnHand(instance)).toEqual(closeTo([-1, 1.5, 0]));

    instance.humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.set(0, 0, Math.PI / 2);
    instance.update();
    expect(drawnHand(instance)).toEqual(closeTo([0, 2.5, 0]));

    instance.humanoid.resetNormalizedPose();
    instance.humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.set(0, -Math.PI / 2, 0);
    instance.humanoid.getNormalizedBoneNode('hips')!.position.set(0, 0.6, 0);
    instance.update();
    expect(drawnHand(instance)).toEqual(closeTo([0, 1.1, -1]));
  });

  it('keeps the pose of each body made from a model apart', async () => {
    const model = await loadVrm(makeVrm({ spec: '1.0' }));
    const [posed, other] = [new VrmInstance(model), new VrmInstance(model)];
    posed.humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.set(0, 0, Math.PI / 2);
    posed.update();
    expect(drawnHand(other)).toEqual(closeTo([-1, 1.5, 0]));
  });
});

describe('loadVrm', () => {
  it('leaves out the vertices that no triangle uses', async () => {
    const { parts } = await loadVrm(makeVrm({ spec: '1.0' }));
    expect(parts.map(({ geometry }) => geometry.vertexCount)).toEqual([3]);
  });

  it('keeps only the joints that weigh on a vertex, in one skin', async () => {
    const { skin, parts } = await loadVrm(makeVrm({ spec: '1.0' }));
    // The upper arm moves two corners and the hips the third.
    expect(new Set(skin.joints)).toEqual(new Set([0, 1]));
    expect(skin.inverseBindMatrices).toHaveLength(32);
    const [{ joints, weights }] = parts as [(typeof parts)[0]];
    expect([...joints].map((slot, i) => (weights[i]! > 0 ? skin.joints[slot] : slot))).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('joins the meshes that are drawn one after another with the same material', async () => {
    const nodes = [
      { translation: [0, 1, 0], children: [1] },
      { translation: [0, 0.5, 0] },
      { mesh: 0, skin: 0 },
      { mesh: 0, skin: 0 },
    ];
    const model = await loadVrm(makeVrm({ spec: '1.0', json: { nodes } }));
    expect(model.parts.map(({ geometry }) => geometry.vertexCount)).toEqual([6]);
    expect(model.skin.joints).toHaveLength(2);
    expect(drawnHand(new VrmInstance(model))).toEqual(closeTo([-1, 1.5, 0]));
  });

  it('refuses files it cannot draw', async () => {
    await expect(loadVrm(makeVrm({ spec: '1.0', json: { extensions: {} } }))).rejects.toThrow(/no VRM extension/);
    const jpeg = {
      materials: [{ name: 'Skin', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ mimeType: 'image/jpeg', bufferView: 0 }],
    };
    await expect(loadVrm(makeVrm({ spec: '1.0', json: jpeg }))).rejects.toThrow(/"Skin" is image\/jpeg/);
  });
});

describe('parseVrmMeta', () => {
  it('reads both versions under the names of VRM 1.0', () => {
    const vrm0 = parseVrmMeta({
      VRM: {
        meta: { title: 'Old' },
        humanoid: { humanBones: [{ bone: 'leftThumbProximal', node: 3 }, { bone: 'leftThumbIntermediate', node: 4 }] },
        blendShapeMaster: { blendShapeGroups: [{ name: 'A', presetName: 'a', binds: [{ mesh: 0, index: 2, weight: 50 }] }] },
      },
    });
    expect(vrm0).toEqual({
      spec: '0.x',
      title: 'Old',
      humanBones: new Map([['leftThumbMetacarpal', 3], ['leftThumbProximal', 4]]),
      expressionPresets: { a: [{ targetIndex: 2, weight: 0.5 }] },
    });
    const vrm1 = parseVrmMeta({
      VRMC_vrm: {
        meta: { name: 'New' },
        humanoid: { humanBones: { head: { node: 1 } } },
        expressions: { preset: { aa: { morphTargetBinds: [{ node: 2, index: 0, weight: 1 }] } } },
      },
    });
    expect(vrm1).toEqual({
      spec: '1.0',
      title: 'New',
      humanBones: new Map([['head', 1]]),
      expressionPresets: { aa: [{ targetIndex: 0, weight: 1 }] },
    });
  });
});
