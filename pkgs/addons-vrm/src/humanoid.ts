import {
  type Node3D,
  type QuatTuple,
  type Vec3Tuple,
  eulerFromQuat3D,
  quatFromEuler3D,
  quatMultiply3D,
} from '@periberri/render';

type VrmSide = 'left' | 'right';
type VrmFinger = 'Index' | 'Middle' | 'Ring' | 'Little';

/** The humanoid bones of VRM 1.0. */
export type VrmHumanBoneName =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'upperChest'
  | 'neck'
  | 'head'
  | 'jaw'
  | `${VrmSide}${'Eye' | 'Shoulder' | 'UpperArm' | 'LowerArm' | 'Hand' | 'UpperLeg' | 'LowerLeg' | 'Foot' | 'Toes'}`
  | `${VrmSide}Thumb${'Metacarpal' | 'Proximal' | 'Distal'}`
  | `${VrmSide}${VrmFinger}${'Proximal' | 'Intermediate' | 'Distal'}`;

export class VrmVec3 {
  x: number;
  y: number;
  z: number;

  constructor([x, y, z]: Vec3Tuple) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  set(x: number, y: number, z: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  length(): number {
    return Math.hypot(this.x, this.y, this.z);
  }
}

/** Radians about X, Y and Z, applied in the order XYZ. */
export class VrmEuler {
  x = 0;
  y = 0;
  z = 0;

  set(x: number, y: number, z: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  toQuaternion(): QuatTuple {
    return quatFromEuler3D(this.x, this.y, this.z);
  }

  /** Takes the turn of `q`, which has to be of unit length. */
  setFromQuaternion(q: QuatTuple): void {
    this.set(...eulerFromQuat3D(q));
  }
}

/**
 * A bone whose axes at rest are those of the model, whatever axes the file gave it. One pose therefore fits every model.
 * `position` is measured from the parent bone.
 */
export interface VrmBoneNode {
  readonly position: VrmVec3;
  readonly rotation: VrmEuler;
  /** The nearest bone above that the model has. */
  readonly parent: VrmBoneNode | null;
}

interface Bone extends VrmBoneNode {
  readonly raw: Node3D;
  readonly parent: Bone | null;
  readonly rest: Vec3Tuple;
  /** What turns a normalized rotation into the local one of `raw`: `before * rotation * after`. */
  readonly before: QuatTuple;
  readonly after: QuatTuple;
}

/** Every bone after its parent. A chain that a model leaves bones out of is joined to the nearest one it has. */
const PARENTS: readonly (readonly [bone: VrmHumanBoneName, parent: VrmHumanBoneName | null])[] = [
  ['hips', null],
  ['spine', 'hips'],
  ['chest', 'spine'],
  ['upperChest', 'chest'],
  ['neck', 'upperChest'],
  ['head', 'neck'],
  ['jaw', 'head'],
  ...(['left', 'right'] as const).flatMap((side): [VrmHumanBoneName, VrmHumanBoneName][] => [
    [`${side}Eye`, 'head'],
    [`${side}Shoulder`, 'upperChest'],
    [`${side}UpperArm`, `${side}Shoulder`],
    [`${side}LowerArm`, `${side}UpperArm`],
    [`${side}Hand`, `${side}LowerArm`],
    [`${side}UpperLeg`, 'hips'],
    [`${side}LowerLeg`, `${side}UpperLeg`],
    [`${side}Foot`, `${side}LowerLeg`],
    [`${side}Toes`, `${side}Foot`],
    [`${side}ThumbMetacarpal`, `${side}Hand`],
    [`${side}ThumbProximal`, `${side}ThumbMetacarpal`],
    [`${side}ThumbDistal`, `${side}ThumbProximal`],
    ...(['Index', 'Middle', 'Ring', 'Little'] as const).flatMap((finger): [VrmHumanBoneName, VrmHumanBoneName][] => [
      [`${side}${finger}Proximal`, `${side}Hand`],
      [`${side}${finger}Intermediate`, `${side}${finger}Proximal`],
      [`${side}${finger}Distal`, `${side}${finger}Intermediate`],
    ]),
  ]),
];

const conjugate = ([x, y, z, w]: QuatTuple): QuatTuple => [-x, -y, -z, w];

function rotate([x, y, z]: Vec3Tuple, q: QuatTuple): [number, number, number] {
  const [rx, ry, rz] = quatMultiply3D(quatMultiply3D(q, [x, y, z, 0]), conjugate(q));
  return [rx, ry, rz];
}

/** Poses the humanoid bones of one model through normalized bones, in the frame of a model that faces +Z. */
export class VrmHumanoid {
  readonly normalizedRestPose: { readonly hips?: { readonly position: Vec3Tuple } };
  private readonly bones = new Map<VrmHumanBoneName, Bone>();

  /** Takes the pose that `rawBones` stand in, with their world matrices up to date, as the rest pose. */
  constructor(rawBones: ReadonlyMap<VrmHumanBoneName, Node3D>) {
    const nearest = new Map<VrmHumanBoneName, Bone | null>();
    for (const [name, parentName] of PARENTS) {
      const parent = (parentName && nearest.get(parentName)) ?? null;
      const raw = rawBones.get(name);
      if (!raw) {
        nearest.set(name, parent);
        continue;
      }
      const [x, y, z] = raw.getWorldPosition();
      const [px, py, pz] = parent?.raw.getWorldPosition() ?? [0, 0, 0];
      const rest: Vec3Tuple = [x - px, y - py, z - pz];
      const before = conjugate(raw.parent?.getWorldQuaternion() ?? [0, 0, 0, 1]);
      const bone: Bone = {
        raw,
        parent,
        rest,
        position: new VrmVec3(rest),
        rotation: new VrmEuler(),
        before,
        after: raw.getWorldQuaternion(),
      };
      nearest.set(name, bone);
      this.bones.set(name, bone);
    }
    const hips = this.bones.get('hips');
    this.normalizedRestPose = hips ? { hips: { position: hips.rest } } : {};
  }

  getNormalizedBoneNode(name: VrmHumanBoneName): VrmBoneNode | null {
    return this.bones.get(name) ?? null;
  }

  resetNormalizedPose(): void {
    for (const { position, rotation, rest } of this.bones.values()) {
      position.set(...rest);
      rotation.set(0, 0, 0);
    }
  }

  /** Where a normalized bone stands in its current pose, in the frame of the model. Null for a bone the model lacks. */
  placeOf(name: VrmHumanBoneName): { position: [number, number, number]; quaternion: QuatTuple } | null {
    const bone = this.bones.get(name);
    if (!bone) return null;
    let position: [number, number, number] = [0, 0, 0];
    let quaternion: QuatTuple = [0, 0, 0, 1];
    for (let at: Bone | null = bone; at; at = at.parent) {
      const turn = at.rotation.toQuaternion();
      const [x, y, z] = rotate(position, turn);
      position = [x + at.position.x, y + at.position.y, z + at.position.z];
      quaternion = quatMultiply3D(turn, quaternion);
    }
    return { position, quaternion };
  }

  /** Writes the pose of the normalized bones to the bones of the model. */
  applyPose(): void {
    for (const { raw, rotation, before, after } of this.bones.values()) {
      raw.setQuaternion(...quatMultiply3D(quatMultiply3D(before, rotation.toQuaternion()), after));
    }
    const hips = this.bones.get('hips');
    if (!hips) return;
    const { x, y, z } = hips.position;
    // Only the hips move, and no posed bone is above them, so the matrix of their parent is still that of the rest pose.
    hips.raw.setPosition(...(hips.raw.parent?.worldToLocal([x, y, z]) ?? [x, y, z]));
  }
}
