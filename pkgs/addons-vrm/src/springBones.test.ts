import type { ParsedGlbNode } from '@periberri/addons-gltf';
import { Node3D } from '@periberri/render';
import { describe, expect, it } from 'vitest';
import { parseVrmSprings } from './springBoneMeta.ts';
import { SpringBones } from './springBones.ts';

const STEP = 1 / 60;

/** A chain that hangs straight down from a head at the origin, one bone every 0.1 m. The two in the middle swing. */
const nodes: ParsedGlbNode[] = [0, 1, 2, 3].map((index) => ({
  index,
  name: `bone_${index}`,
  parent: index - 1,
  children: index < 3 ? [index + 1] : [],
  mesh: -1,
  skin: -1,
  translation: [0, index === 0 ? 0 : -0.1, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  matrix: null,
}));

interface Settings {
  stiffness?: number;
  gravityPower?: number;
  gravityDir?: [number, number, number];
  center?: number;
  collider?: { x: number; radius: number };
}

function hang({ collider, center, ...settings }: Settings = {}) {
  const joint = { dragForce: 0.2, stiffness: 1, ...settings };
  const springs = parseVrmSprings(
    {
      VRMC_springBone: {
        colliders: collider ? [{ node: 0, shape: { sphere: { offset: [collider.x, -0.3, 0], radius: collider.radius } } }] : [],
        colliderGroups: collider ? [{ colliders: [0] }] : [],
        springs: [{ joints: [1, 2, 3].map((node) => ({ node, ...joint })), colliderGroups: collider ? [0] : [], center }],
      },
    },
    nodes,
  );
  const bones = nodes.map(({ translation }) => new Node3D().setPosition(...translation).setQuaternion(0, 0, 0, 1));
  bones.forEach((bone, i) => bones[i - 1]?.add(bone));
  bones[0]!.updateMatrixWorld();
  const chain = new SpringBones(springs, bones);
  const body = new Node3D();
  body.updateMatrixWorld();
  chain.settle(body.worldMatrix);
  return {
    body,
    head: bones[0]!,
    /** The end of the chain in world space. */
    tip: () => body.localToWorld(bones[3]!.getWorldPosition()),
    swing(steps: number, move: (i: number) => void = () => {}) {
      for (let i = 0; i < steps; i++) {
        move(i);
        body.updateMatrixWorld();
        bones[0]!.updateMatrixWorld();
        chain.swing(body.worldMatrix, STEP);
      }
    },
  };
}

const closeTo = (values: number[], digits = 3) => values.map((value) => expect.closeTo(value, digits));

describe('SpringBones', () => {
  it('stays where it hangs on a body that stands still', () => {
    const chain = hang();
    chain.swing(60);
    expect(chain.tip()).toEqual(closeTo([0, -0.3, 0]));
  });

  it('trails a body that sets off and comes back to rest once it stops', () => {
    const chain = hang();
    chain.swing(20, (i) => chain.body.setPosition(i * 0.05, 0, 0));
    const [x] = chain.tip();
    expect(chain.body.position[0] - x).toBeGreaterThan(0.05);
    chain.swing(300);
    expect(chain.tip()).toEqual(closeTo([chain.body.position[0], -0.3, 0]));
  });

  it('trails a body that turns, as seen from the world', () => {
    const chain = hang();
    chain.head.setPosition(0.5, 0, 0);
    chain.swing(200);
    chain.swing(5, (i) => chain.body.setRotationFromEuler(0, (i + 1) * 0.15, 0));
    const [x, , z] = chain.tip();
    const [hx, , hz] = chain.body.localToWorld([0.5, 0, 0]);
    expect(Math.hypot(x - hx, z - hz)).toBeGreaterThan(0.03);
  });

  it('does not feel the motion of its centre', () => {
    const chain = hang({ center: 0 });
    chain.swing(20, (i) => chain.body.setPosition(i * 0.05, 0, 0));
    expect(chain.tip()).toEqual(closeTo([chain.body.position[0], -0.3, 0]));
  });

  it('is pulled the way of its gravity in the world, however the body is turned', () => {
    const chain = hang({ stiffness: 0, gravityPower: 1, gravityDir: [1, 0, 0] });
    chain.body.setRotationFromEuler(0, 2, 0);
    chain.swing(400);
    expect(chain.tip()).toEqual(closeTo([0.2, -0.1, 0], 2));
  });

  it('stays out of colliders', () => {
    const chain = hang({ collider: { x: 0.02, radius: 0.1 } });
    chain.swing(200);
    const [x, y, z] = chain.tip();
    expect(Math.hypot(x - 0.02, y + 0.3, z)).toBeGreaterThan(0.09);
  });

  it('keeps every bone as long as it is', () => {
    const chain = hang();
    chain.swing(30, (i) => chain.body.setPosition(Math.sin(i) * 0.5, 0, 0));
    expect(Math.hypot(...chain.head.children[0]!.children[0]!.children[0]!.position)).toBeCloseTo(0.1);
    const [x, y, z] = chain.tip();
    expect(Math.hypot(x - chain.body.position[0], y, z)).toBeLessThan(0.301);
  });
});

describe('parseVrmSprings', () => {
  it('swings every bone below the roots that a VRM 0.x file names, and turns its colliders to face like the model', () => {
    const springs = parseVrmSprings(
      {
        VRM: {
          secondaryAnimation: {
            boneGroups: [{ bones: [1], center: -1, stiffiness: 2, colliderGroups: [0] }],
            colliderGroups: [{ node: 0, colliders: [{ offset: { x: 1, y: 2, z: 3 }, radius: 0.5 }] }],
          },
        },
      },
      nodes,
    );
    expect(springs.map(({ node, child, stiffness, center }) => ({ node, child, stiffness, center }))).toEqual([
      { node: 1, child: 2, stiffness: 2, center: null },
      { node: 2, child: 3, stiffness: 2, center: null },
      { node: 3, child: null, stiffness: 2, center: null },
    ]);
    expect(springs[0]!.colliders).toEqual([{ node: 0, offset: [1, 2, -3], tail: null, radius: 0.5 }]);
  });

  it('puts bones after those that they and their colliders hang on', () => {
    const springs = parseVrmSprings(
      {
        VRMC_springBone: {
          colliders: [{ node: 3, shape: { sphere: { radius: 0.1 } } }],
          colliderGroups: [{ colliders: [0] }],
          springs: [{ joints: [{ node: 2 }, { node: 3 }] }, { joints: [{ node: 1 }, { node: 2 }] }],
        },
      },
      nodes,
    );
    expect(springs.map(({ node }) => node)).toEqual([1, 2]);
  });
});
