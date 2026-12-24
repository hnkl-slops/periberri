import { mat4Multiply } from '@periberri/core';
import { type Color4Tuple, Node3D, SkinnedMeshNode3D } from '@periberri/render';
import { VrmHumanoid } from './humanoid.ts';
import { createNode } from './nodes.ts';
import { SpringBones } from './springBones.ts';
import type { VrmModel } from './vrmModel.ts';

/** How small a hidden head is drawn. A scale of zero would leave its normals without a direction. */
const HIDDEN_SCALE = 1e-4;

/** Longest step that hanging parts take at once, in seconds. A longer frame would fling them out. */
const SWING_STEP_MAX = 1 / 20;

/** One body of a `VrmModel`, with bones of its own. Pose `humanoid`, then call `update`. */
export class VrmInstance {
  /** Faces -Z with its feet at the origin, as `Node3D.lookAt` turns nodes. */
  readonly object = new Node3D();
  /** The frame that `humanoid` is posed in, which faces +Z. Things that the body holds go in here. */
  readonly rig = new Node3D();
  readonly humanoid: VrmHumanoid;
  /** Kept out of the scene, since the renderer would go through every bone although it draws none. */
  private readonly skeleton = new Node3D();
  private readonly head: Node3D | undefined;
  private readonly headScale: readonly [number, number, number];
  /** The node of each joint that moves vertices. */
  private readonly joints: readonly Node3D[];
  private readonly inverseBinds: Float32Array;
  /** One matrix for each joint, which all the meshes share, written on every update. */
  private readonly boneMatrices: Float32Array;
  private readonly meshes: readonly SkinnedMeshNode3D[];
  private readonly springs: SpringBones;
  /** Whether the hanging parts have followed the body up to its last pose. */
  private swinging = false;

  constructor({ meta, nodes, parts, skin, springs }: VrmModel) {
    const bones = nodes.map(createNode);
    nodes.forEach(({ parent }, index) => (bones[parent] ?? this.skeleton).add(bones[index]!));
    // Models of VRM 0.x face -Z.
    if (meta.spec === '0.x') this.skeleton.setQuaternion(0, 1, 0, 0);
    this.skeleton.updateMatrixWorld();
    this.springs = new SpringBones(springs, bones);
    this.humanoid = new VrmHumanoid(new Map(Array.from(meta.humanBones, ([name, node]) => [name, bones[node]!])));
    this.head = bones[meta.humanBones.get('head') ?? -1];
    this.headScale = [...(this.head?.scale ?? ([1, 1, 1] as const))];

    this.joints = skin.joints.map((joint) => bones[joint]!);
    this.inverseBinds = skin.inverseBindMatrices;
    this.boneMatrices = new Float32Array(skin.joints.length * 16);
    this.meshes = parts.map(({ geometry, material, joints, weights }) => {
      const mesh = new SkinnedMeshNode3D(geometry, material, joints, weights, skin.joints.length);
      mesh.boneMatrices = this.boneMatrices;
      return mesh;
    });

    this.rig.setRotationFromEuler(0, Math.PI, 0);
    this.rig.add(...this.meshes);
    this.object.add(this.rig);
    this.update();
  }

  /**
   * Draws the body in the pose that its `humanoid` is in. Its hair and clothes swing for `dt` seconds after how the pose
   * and `object` have moved. Without `dt` they keep the shape they are in, which costs less, and hang at rest again when
   * they next swing.
   */
  update(dt = 0): void {
    this.humanoid.applyPose();
    this.skeleton.updateMatrixWorld();
    if (dt > 0) this.swing(dt);
    else {
      this.springs.carry();
      this.swinging = false;
    }
    const { joints, inverseBinds, boneMatrices } = this;
    for (let i = 0; i < joints.length; i++) {
      mat4Multiply(boneMatrices, joints[i]!.worldMatrix, inverseBinds, i * 16, 0, i * 16);
    }
  }

  private swing(dt: number): void {
    this.rig.updateMatrixWorldFromParents();
    if (!this.swinging) this.springs.settle(this.rig.worldMatrix);
    else this.springs.swing(this.rig.worldMatrix, Math.min(dt, SWING_STEP_MAX));
    this.swinging = true;
  }

  /** Lets hair and clothes hang at rest in the next `update`, for a body that has jumped to where it is. */
  settle(): void {
    this.swinging = false;
  }

  /** Hides the head and what hangs on it, such as hair, for a camera inside it. Takes effect on the next `update`. */
  hideHead(hidden: boolean): void {
    if (hidden) this.head?.setScaleScalar(HIDDEN_SCALE);
    else this.head?.setScale(...this.headScale);
  }

  setOutline(color: Color4Tuple | null): void {
    for (const mesh of this.meshes) mesh.outlineColor = color;
  }
}
