import { buildGlbBuffer } from '@periberri/addons-gltf';
import { Node3D } from '@periberri/render';
import { describe, expect, it } from 'vitest';
import { VrmHumanoid } from './humanoid.ts';
import { loadVrmAnimation } from './vrmAnimation.ts';

const S = Math.SQRT1_2;

/** Hips 1 m up that rise by half of that in 2 s, while the left arm, whose own axes are turned, lifts by a quarter turn. */
function makeMotion(interpolation = 'LINEAR'): Uint8Array {
  const chunks = [Float32Array.of(0, 2), Float32Array.of(0, 1, 0, 0, 1.5, 0), Float32Array.of(S, 0, 0, S, 0.5, 0.5, 0.5, 0.5)];
  const bin = new Uint8Array(chunks.reduce((sum, { byteLength }) => sum + byteLength, 0));
  let end = 0;
  const bufferViews = chunks.map((chunk) => {
    bin.set(new Uint8Array(chunk.buffer), end);
    end += chunk.byteLength;
    return { buffer: 0, byteOffset: end - chunk.byteLength, byteLength: chunk.byteLength };
  });
  return buildGlbBuffer(
    {
      asset: { version: '2.0' },
      bufferViews,
      accessors: [
        { bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR' },
        { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: 2, type: 'VEC4' },
      ],
      nodes: [{ translation: [0, 1, 0], children: [1] }, { translation: [0, 0.5, 0], rotation: [S, 0, 0, S] }],
      extensions: { VRMC_vrm_animation: { specVersion: '1.0', humanoid: { humanBones: { hips: { node: 0 }, leftUpperArm: { node: 1 } } } } },
      animations: [
        {
          samplers: [
            { input: 0, output: 1, interpolation },
            { input: 0, output: 2, interpolation },
          ],
          channels: [
            { sampler: 0, target: { node: 0, path: 'translation' } },
            { sampler: 1, target: { node: 1, path: 'rotation' } },
          ],
        },
      ],
    },
    bin,
  );
}

/** A body twice as tall as the one the motion was made on. */
function makeHumanoid(): VrmHumanoid {
  const hips = new Node3D().setPosition(0, 2, 0);
  const arm = new Node3D().setPosition(0, 1, 0);
  hips.add(arm);
  hips.updateMatrixWorld();
  return new VrmHumanoid(new Map([['hips', hips], ['leftUpperArm', arm]] as const));
}

describe('VrmAnimation', () => {
  it('fits a model of another size and with other axes', () => {
    const motion = loadVrmAnimation(makeMotion());
    const humanoid = makeHumanoid();
    expect(motion.duration).toBe(2);
    motion.pose(humanoid, 1);
    const { x, y, z } = humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation;
    expect([x, y, z]).toEqual([0, 0, Math.PI / 4].map((value) => expect.closeTo(value, 5)));
    expect(humanoid.getNormalizedBoneNode('hips')!.position.y).toBeCloseTo(2.5);
  });

  it('starts over after its end', () => {
    const motion = loadVrmAnimation(makeMotion());
    const humanoid = makeHumanoid();
    motion.pose(humanoid, 4.5);
    expect(humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.z).toBeCloseTo(Math.PI / 8);
  });

  it('blends with the pose that the body is in', () => {
    const motion = loadVrmAnimation(makeMotion());
    const humanoid = makeHumanoid();
    humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.set(0, 0, -Math.PI / 4);
    motion.pose(humanoid, 1, 0.5);
    expect(humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.z).toBeCloseTo(0);
    expect(humanoid.getNormalizedBoneNode('hips')!.position.y).toBeCloseTo(2.25);
  });

  it('holds each key of a stepped track', () => {
    const humanoid = makeHumanoid();
    loadVrmAnimation(makeMotion('STEP')).pose(humanoid, 1.9);
    expect(humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.z).toBeCloseTo(0);
  });

  it('refuses files that it cannot play', () => {
    expect(() => loadVrmAnimation(makeMotion('CUBICSPLINE'))).toThrow('CUBICSPLINE');
    expect(() => loadVrmAnimation(buildGlbBuffer({ asset: { version: '2.0' } }))).toThrow('VRMC_vrm_animation');
  });
});
