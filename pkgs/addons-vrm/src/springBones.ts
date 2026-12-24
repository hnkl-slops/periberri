import { mat4Multiply } from '@periberri/core';
import { type Node3D, type QuatTuple, quatMultiply3D, type Vec3Tuple } from '@periberri/render';
import type { VrmSpringJoint } from './springBoneMeta.ts';

/** How far a bone at the end of a chain reaches, in metres, as VRM 0.x takes it. */
const END_LENGTH = 0.07;

/** Where the ends of a collider are now, in the frame of the model. */
interface Collider {
  readonly node: Node3D;
  readonly offset: Vec3Tuple;
  readonly tail: Vec3Tuple | null;
  readonly radius: number;
  /** The offset, and from there to the tail. */
  readonly at: Float64Array;
  /** The update that `at` was worked out in. */
  stamp: number;
}

interface Joint {
  readonly bone: Node3D;
  /** The bones between this one and the next that swing, which keep their pose and only move along. */
  readonly followers: readonly Node3D[];
  readonly colliders: readonly Collider[];
  readonly center: Node3D | null;
  readonly hitRadius: number;
  readonly stiffness: number;
  readonly drag: number;
  /** Speed that gravity gives the tip, in world space. */
  readonly pull: Vec3Tuple;
  readonly restTurn: QuatTuple;
  /** From the bone to its tip at rest, in the frame of the bone's parent: the direction and the length. */
  readonly restAxis: Vec3Tuple;
  readonly length: number;
  /** The tip now and a step ago, three numbers each, in the frame of `center` or else in world space. */
  readonly tips: Float64Array;
}

function unit([x, y, z]: Vec3Tuple): [number, number, number] {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

function turned([x, y, z]: Vec3Tuple, q: QuatTuple): [number, number, number] {
  const [rx, ry, rz] = quatMultiply3D(quatMultiply3D(q, [x, y, z, 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [rx, ry, rz];
}

function followersOf(bone: Node3D, swinging: ReadonlySet<Node3D>): Node3D[] {
  return bone.children.flatMap((child) => (swinging.has(child) ? [] : [child, ...followersOf(child, swinging)]));
}

/**
 * The parts of one body that hang and swing, such as its hair and clothes. The tip of each bone keeps the speed it had
 * in the world, and is pulled back to where it hangs at rest.
 *
 * Optimized for Perry: the arithmetic is written out over numbers, since calls and small arrays take long there and a
 * model has dozens of these bones.
 */
export class SpringBones {
  private readonly joints: readonly Joint[];
  private stamp = 0;

  /** `springs` come in the order they have to be placed in. `bones` stand at rest, with their world matrices up to date in the frame of the model. */
  constructor(springs: readonly VrmSpringJoint[], bones: readonly Node3D[]) {
    const swinging = new Set(springs.map(({ node }) => bones[node]!));
    const colliders = new Map<VrmSpringJoint['colliders'][number], Collider>();
    this.joints = springs.map((spring): Joint => {
      const bone = bones[spring.node]!;
      const restTurn = [...(bone.quaternion ?? [0, 0, 0, 1])] as QuatTuple;
      const [x, y, z] = bone.position;
      const tip: Vec3Tuple =
        spring.child === null ? (unit([x, y, z]).map((value) => value * END_LENGTH) as [number, number, number]) : bones[spring.child]!.position;
      return {
        bone,
        followers: followersOf(bone, swinging),
        colliders: spring.colliders.map((source) => {
          const known = colliders.get(source);
          if (known) return known;
          const collider: Collider = { ...source, node: bones[source.node]!, at: new Float64Array(6), stamp: 0 };
          colliders.set(source, collider);
          return collider;
        }),
        center: spring.center === null ? null : bones[spring.center]!,
        hitRadius: spring.hitRadius,
        stiffness: spring.stiffness,
        drag: spring.dragForce,
        pull: spring.gravityDir.map((value) => value * spring.gravityPower) as [number, number, number],
        restTurn,
        restAxis: unit(turned(tip, restTurn)),
        length: Math.hypot(...tip),
        tips: new Float64Array(6),
      };
    });
    // These bones are placed here, after the pose of the bones they hang on.
    for (const { bone } of this.joints) bone.matrixAutoUpdate = false;
  }

  /** Places the bones below `joint` after it has moved. */
  private static follow({ bone, followers }: Joint): void {
    mat4Multiply(bone.worldMatrix, bone.parent!.worldMatrix, bone.localMatrix);
    for (const node of followers) mat4Multiply(node.worldMatrix, node.parent!.worldMatrix, node.localMatrix);
  }

  /** Carries the hanging parts along with the pose, in the shape they are in. */
  carry(): void {
    for (const joint of this.joints) SpringBones.follow(joint);
  }

  /** Lets the hanging parts rest where they hang in the pose, for a body that stands at `world`. */
  settle(world: Float32Array): void {
    for (const joint of this.joints) {
      const { bone, center, restAxis, length, tips } = joint;
      // Swinging writes past the turn that the bone was made with, which this takes up again.
      bone.updateMatrixLocal();
      SpringBones.follow(joint);
      const parent = bone.parent!.worldMatrix;
      const own = bone.worldMatrix;
      const [ax, ay, az] = restAxis;
      const x = own[12]! + (parent[0]! * ax + parent[4]! * ay + parent[8]! * az) * length;
      const y = own[13]! + (parent[1]! * ax + parent[5]! * ay + parent[9]! * az) * length;
      const z = own[14]! + (parent[2]! * ax + parent[6]! * ay + parent[10]! * az) * length;
      SpringBones.keepTip(tips, center ? center.worldMatrix : world, center !== null, x, y, z);
      tips[3] = tips[0]!;
      tips[4] = tips[1]!;
      tips[5] = tips[2]!;
    }
  }

  /** Writes the tip at `x, y, z` in the frame of the model as the one now: into the frame `m` of a centre, or out through the body's own. */
  private static keepTip(tips: Float64Array, m: Float32Array, centred: boolean, x: number, y: number, z: number): void {
    if (!centred) {
      tips[0] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      tips[1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      tips[2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      return;
    }
    const scale = 1 / (m[0]! * m[0]! + m[1]! * m[1]! + m[2]! * m[2]!);
    const dx = x - m[12]!;
    const dy = y - m[13]!;
    const dz = z - m[14]!;
    tips[0] = (m[0]! * dx + m[1]! * dy + m[2]! * dz) * scale;
    tips[1] = (m[4]! * dx + m[5]! * dy + m[6]! * dz) * scale;
    tips[2] = (m[8]! * dx + m[9]! * dy + m[10]! * dz) * scale;
  }

  /** Swings the hanging parts for `dt` seconds after the pose, for a body that stands at `world`, which is not stretched. */
  swing(world: Float32Array, dt: number): void {
    const stamp = ++this.stamp;
    const worldScale = 1 / (world[0]! * world[0]! + world[1]! * world[1]! + world[2]! * world[2]!);
    // Speeds are given in the world, which a body drawn larger covers less of.
    const pace = Math.sqrt(worldScale) * dt;
    for (const joint of this.joints) {
      const { bone, center, tips, restAxis, colliders, hitRadius, pull } = joint;
      const parent = bone.parent!.worldMatrix;
      const p = bone.position;
      const hx = parent[0]! * p[0] + parent[4]! * p[1] + parent[8]! * p[2] + parent[12]!;
      const hy = parent[1]! * p[0] + parent[5]! * p[1] + parent[9]! * p[2] + parent[13]!;
      const hz = parent[2]! * p[0] + parent[6]! * p[1] + parent[10]! * p[2] + parent[14]!;
      // The parent may be scaled down, as a hidden head is.
      const scale = Math.sqrt(parent[0]! * parent[0]! + parent[1]! * parent[1]! + parent[2]! * parent[2]!);
      const length = joint.length * scale;

      // The tip now and the way it came, brought into the frame of the model.
      let x: number;
      let y: number;
      let z: number;
      let vx = tips[0]! - tips[3]!;
      let vy = tips[1]! - tips[4]!;
      let vz = tips[2]! - tips[5]!;
      if (center) {
        const c = center.worldMatrix;
        x = c[0]! * tips[0]! + c[4]! * tips[1]! + c[8]! * tips[2]! + c[12]!;
        y = c[1]! * tips[0]! + c[5]! * tips[1]! + c[9]! * tips[2]! + c[13]!;
        z = c[2]! * tips[0]! + c[6]! * tips[1]! + c[10]! * tips[2]! + c[14]!;
        const wx = c[0]! * vx + c[4]! * vy + c[8]! * vz;
        const wy = c[1]! * vx + c[5]! * vy + c[9]! * vz;
        vz = c[2]! * vx + c[6]! * vy + c[10]! * vz;
        vx = wx;
        vy = wy;
      } else {
        const dx = tips[0]! - world[12]!;
        const dy = tips[1]! - world[13]!;
        const dz = tips[2]! - world[14]!;
        x = (world[0]! * dx + world[1]! * dy + world[2]! * dz) * worldScale;
        y = (world[4]! * dx + world[5]! * dy + world[6]! * dz) * worldScale;
        z = (world[8]! * dx + world[9]! * dy + world[10]! * dz) * worldScale;
        const mx = (world[0]! * vx + world[1]! * vy + world[2]! * vz) * worldScale;
        const my = (world[4]! * vx + world[5]! * vy + world[6]! * vz) * worldScale;
        vz = (world[8]! * vx + world[9]! * vy + world[10]! * vz) * worldScale;
        vx = mx;
        vy = my;
      }

      const keep = 1 - joint.drag;
      const back = (joint.stiffness * pace) / scale;
      const a0 = restAxis[0];
      const a1 = restAxis[1];
      const a2 = restAxis[2];
      x += vx * keep + (parent[0]! * a0 + parent[4]! * a1 + parent[8]! * a2) * back - hx;
      y += vy * keep + (parent[1]! * a0 + parent[5]! * a1 + parent[9]! * a2) * back - hy;
      z += vz * keep + (parent[2]! * a0 + parent[6]! * a1 + parent[10]! * a2) * back - hz;
      if (pull[0] !== 0 || pull[1] !== 0 || pull[2] !== 0) {
        x += (world[0]! * pull[0] + world[1]! * pull[1] + world[2]! * pull[2]) * worldScale * dt;
        y += (world[4]! * pull[0] + world[5]! * pull[1] + world[6]! * pull[2]) * worldScale * dt;
        z += (world[8]! * pull[0] + world[9]! * pull[1] + world[10]! * pull[2]) * worldScale * dt;
      }
      // From here on `x, y, z` is measured from the bone.
      let reach = length / (Math.sqrt(x * x + y * y + z * z) || 1);
      x *= reach;
      y *= reach;
      z *= reach;

      for (let i = 0; i < colliders.length; i++) {
        const collider = colliders[i]!;
        const at = collider.at;
        if (collider.stamp !== stamp) {
          collider.stamp = stamp;
          SpringBones.locate(collider);
        }
        let ox = x + hx - at[0]!;
        let oy = y + hy - at[1]!;
        let oz = z + hz - at[2]!;
        if (collider.tail) {
          const tx = at[3]!;
          const ty = at[4]!;
          const tz = at[5]!;
          const along = Math.min(1, Math.max(0, (ox * tx + oy * ty + oz * tz) / (tx * tx + ty * ty + tz * tz || 1)));
          ox -= tx * along;
          oy -= ty * along;
          oz -= tz * along;
        }
        const room = hitRadius + collider.radius;
        const square = ox * ox + oy * oy + oz * oz;
        if (square >= room * room || square === 0) continue;
        const apart = Math.sqrt(square);
        const out = (room - apart) / apart;
        x += ox * out;
        y += oy * out;
        z += oz * out;
        reach = length / (Math.sqrt(x * x + y * y + z * z) || 1);
        x *= reach;
        y *= reach;
        z *= reach;
      }

      tips[3] = tips[0]!;
      tips[4] = tips[1]!;
      tips[5] = tips[2]!;
      SpringBones.keepTip(tips, center ? center.worldMatrix : world, center !== null, x + hx, y + hy, z + hz);

      // The turn from the way the bone points at rest to the way it points now, in the frame of its parent.
      const inverse = 1 / (scale * (length || 1));
      const dx = (parent[0]! * x + parent[1]! * y + parent[2]! * z) * inverse;
      const dy = (parent[4]! * x + parent[5]! * y + parent[6]! * z) * inverse;
      const dz = (parent[8]! * x + parent[9]! * y + parent[10]! * z) * inverse;
      SpringBones.aim(joint, a1 * dz - a2 * dy, a2 * dx - a0 * dz, a0 * dy - a1 * dx, 1 + a0 * dx + a1 * dy + a2 * dz);
      SpringBones.follow(joint);
    }
  }

  private static locate({ node, offset, tail, at }: Collider): void {
    const m = node.worldMatrix;
    at[0] = m[0]! * offset[0] + m[4]! * offset[1] + m[8]! * offset[2] + m[12]!;
    at[1] = m[1]! * offset[0] + m[5]! * offset[1] + m[9]! * offset[2] + m[13]!;
    at[2] = m[2]! * offset[0] + m[6]! * offset[1] + m[10]! * offset[2] + m[14]!;
    if (!tail) return;
    at[3] = m[0]! * tail[0] + m[4]! * tail[1] + m[8]! * tail[2] + m[12]! - at[0]!;
    at[4] = m[1]! * tail[0] + m[5]! * tail[1] + m[9]! * tail[2] + m[13]! - at[1]!;
    at[5] = m[2]! * tail[0] + m[6]! * tail[1] + m[10]! * tail[2] + m[14]! - at[2]!;
  }

  /** Turns the bone by `x, y, z, w`, of any length, from where it rests, straight into its local matrix. */
  private static aim({ bone, restTurn: r }: Joint, x: number, y: number, z: number, w: number): void {
    // A tip that points straight back has no one way round.
    const length = Math.sqrt(x * x + y * y + z * z + w * w);
    if (length < 1e-6) return;
    const s = 1 / length;
    const ax = x * s;
    const ay = y * s;
    const az = z * s;
    const aw = w * s;
    const qx = ax * r[3] + aw * r[0] + ay * r[2] - az * r[1];
    const qy = ay * r[3] + aw * r[1] + az * r[0] - ax * r[2];
    const qz = az * r[3] + aw * r[2] + ax * r[1] - ay * r[0];
    const qw = aw * r[3] - ax * r[0] - ay * r[1] - az * r[2];
    const m = bone.localMatrix;
    const sx = bone.scale[0];
    const sy = bone.scale[1];
    const sz = bone.scale[2];
    m[0] = (1 - 2 * (qy * qy + qz * qz)) * sx;
    m[1] = 2 * (qx * qy + qw * qz) * sx;
    m[2] = 2 * (qx * qz - qw * qy) * sx;
    m[4] = 2 * (qx * qy - qw * qz) * sy;
    m[5] = (1 - 2 * (qx * qx + qz * qz)) * sy;
    m[6] = 2 * (qy * qz + qw * qx) * sy;
    m[8] = 2 * (qx * qz + qw * qy) * sz;
    m[9] = 2 * (qy * qz - qw * qx) * sz;
    m[10] = (1 - 2 * (qx * qx + qy * qy)) * sz;
  }
}
