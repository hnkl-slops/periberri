/**
 * Retained 3D scene graph: transform hierarchy, camera, materials, textures and renderable nodes.
 * `Scene3DRenderer` draws it.
 */

import { clamp, copyFloats } from '@periberri/core';
import type { GpuTextureHandle } from '@periberri/hal';
import type { Geometry3D, Vec3Tuple } from './geometry3d.ts';
import {
  MAX_AO_BOXES,
  MAX_AO_CAPSULES,
  type AoCapsule,
  type AoMovingBox,
} from './hybridAo.ts';

export type EulerOrder = 'XYZ' | 'YXZ';
export type QuatTuple = [number, number, number, number];
export type Color3Tuple = [number, number, number];
export type Color4Tuple = [number, number, number, number];

// ---------------------------------------------------------------------------
// Quaternion, Euler & 4x4 Matrix Helpers (Column-Major, Right-Handed)
// ---------------------------------------------------------------------------

export function hexToRgb3D(hex: number): Color3Tuple {
  const r = ((hex >>> 16) & 0xff) / 255;
  const g = ((hex >>> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return [r, g, b];
}

export function quatFromEuler3D(
  x: number,
  y: number,
  z: number,
  order: EulerOrder = 'XYZ',
): QuatTuple {
  const c1 = Math.cos(x * 0.5);
  const c2 = Math.cos(y * 0.5);
  const c3 = Math.cos(z * 0.5);
  const s1 = Math.sin(x * 0.5);
  const s2 = Math.sin(y * 0.5);
  const s3 = Math.sin(z * 0.5);

  if (order === 'YXZ') {
    return [
      s1 * c2 * c3 + c1 * s2 * s3,
      c1 * s2 * c3 - s1 * c2 * s3,
      c1 * c2 * s3 - s1 * s2 * c3,
      c1 * c2 * c3 + s1 * s2 * s3,
    ];
  }
  // 'XYZ'
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

export function eulerFromQuat3D(
  q: readonly [number, number, number, number],
  order: EulerOrder = 'XYZ',
): [number, number, number] {
  const [x, y, z, w] = q;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = xz + wy;
  const m21 = xy + wz;
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m31 = xz - wy;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  if (order === 'YXZ') {
    const ex = Math.asin(-clamp(m23, -1, 1));
    if (Math.abs(m23) < 0.9999999) {
      return [ex, Math.atan2(m13, m33), Math.atan2(m21, m22)];
    }
    return [ex, Math.atan2(-m31, m11), 0];
  }
  // 'XYZ'
  const ey = Math.asin(clamp(m13, -1, 1));
  if (Math.abs(m13) < 0.9999999) {
    return [Math.atan2(-m23, m33), ey, Math.atan2(-m12, m11)];
  }
  return [Math.atan2(m32, m22), ey, 0];
}

export function quatMultiply3D(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): QuatTuple {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatNormalize3D(q: readonly [number, number, number, number]): QuatTuple {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  return len > 1e-12 ? [q[0] / len, q[1] / len, q[2] / len, q[3] / len] : [0, 0, 0, 1];
}

export function quatFromAxisAngle3D(axis: Vec3Tuple, rad: number): QuatTuple {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len <= 1e-12) return [0, 0, 0, 1];
  const half = rad * 0.5;
  const s = Math.sin(half) / len;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

export function quatFromUnitVectors3D(from: Vec3Tuple, to: Vec3Tuple): QuatTuple {
  const fl = Math.hypot(from[0], from[1], from[2]) || 1;
  const tl = Math.hypot(to[0], to[1], to[2]) || 1;
  const fx = from[0] / fl;
  const fy = from[1] / fl;
  const fz = from[2] / fl;
  const tx = to[0] / tl;
  const ty = to[1] / tl;
  const tz = to[2] / tl;

  let r = fx * tx + fy * ty + fz * tz + 1;
  if (r < 1e-6) {
    r = 0;
    if (Math.abs(fx) > Math.abs(fz)) {
      return quatNormalize3D([-fy, fx, 0, r]);
    }
    return quatNormalize3D([0, -fz, fy, r]);
  }
  return quatNormalize3D([
    fy * tz - fz * ty,
    fz * tx - fx * tz,
    fx * ty - fy * tx,
    r,
  ]);
}

export function composeMatrix43D(
  out: Float32Array,
  pos: Vec3Tuple,
  quat: readonly [number, number, number, number],
  scale: Vec3Tuple,
): Float32Array {
  const [x, y, z, w] = quat;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const [sx, sy, sz] = scale;
  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;

  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;

  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;

  out[12] = pos[0];
  out[13] = pos[1];
  out[14] = pos[2];
  out[15] = 1;
  return out;
}

/** Optimized for Perry: elements of an `ArrayLike` would each be looked up by a slow call. */
export function multiplyMatrix43D(
  out: Float32Array,
  a: Float32Array,
  b: Float32Array,
): Float32Array {
  const a00 = a[0]!, a01 = a[4]!, a02 = a[8]!, a03 = a[12]!;
  const a10 = a[1]!, a11 = a[5]!, a12 = a[9]!, a13 = a[13]!;
  const a20 = a[2]!, a21 = a[6]!, a22 = a[10]!, a23 = a[14]!;
  const a30 = a[3]!, a31 = a[7]!, a32 = a[11]!, a33 = a[15]!;

  for (let col = 0; col < 4; col++) {
    const off = col * 4;
    const b0 = b[off]!;
    const b1 = b[off + 1]!;
    const b2 = b[off + 2]!;
    const b3 = b[off + 3]!;
    out[off] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * b3;
    out[off + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * b3;
    out[off + 2] = a20 * b0 + a21 * b1 + a22 * b2 + a23 * b3;
    out[off + 3] = a30 * b0 + a31 * b1 + a32 * b2 + a33 * b3;
  }
  return out;
}

export function invertMatrix43D(out: Float32Array, m: ArrayLike<number>): boolean {
  const m00 = m[0]!, m01 = m[4]!, m02 = m[8]!, m03 = m[12]!;
  const m10 = m[1]!, m11 = m[5]!, m12 = m[9]!, m13 = m[13]!;
  const m20 = m[2]!, m21 = m[6]!, m22 = m[10]!, m23 = m[14]!;
  const m30 = m[3]!, m31 = m[7]!, m32 = m[11]!, m33 = m[15]!;

  const b00 = m00 * m11 - m01 * m10;
  const b01 = m00 * m12 - m02 * m10;
  const b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11;
  const b04 = m01 * m13 - m03 * m11;
  const b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30;
  const b07 = m20 * m32 - m22 * m30;
  const b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31;
  const b10 = m21 * m33 - m23 * m31;
  const b11 = m22 * m33 - m23 * m32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-14) {
    identityMatrix43D(out);
    return false;
  }
  const invDet = 1 / det;

  out[0] = (m11 * b11 - m12 * b10 + m13 * b09) * invDet;
  out[1] = (-m10 * b11 + m12 * b08 - m13 * b07) * invDet;
  out[2] = (m10 * b10 - m11 * b08 + m13 * b06) * invDet;
  out[3] = (-m10 * b09 + m11 * b07 - m12 * b06) * invDet;

  out[4] = (-m01 * b11 + m02 * b10 - m03 * b09) * invDet;
  out[5] = (m00 * b11 - m02 * b08 + m03 * b07) * invDet;
  out[6] = (-m00 * b10 + m01 * b08 - m03 * b06) * invDet;
  out[7] = (m00 * b09 - m01 * b07 + m02 * b06) * invDet;

  out[8] = (m31 * b05 - m32 * b04 + m33 * b03) * invDet;
  out[9] = (-m30 * b05 + m32 * b02 - m33 * b01) * invDet;
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * invDet;
  out[11] = (-m30 * b03 + m31 * b01 - m32 * b00) * invDet;

  out[12] = (-m21 * b05 + m22 * b04 - m23 * b03) * invDet;
  out[13] = (m20 * b05 - m22 * b02 + m23 * b01) * invDet;
  out[14] = (-m20 * b04 + m21 * b02 - m23 * b00) * invDet;
  out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * invDet;
  return true;
}

export function identityMatrix43D(out: Float32Array = new Float32Array(16)): Float32Array {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

function quatFromRotationMatrix3D(
  m00: number,
  m10: number,
  m20: number,
  m01: number,
  m11: number,
  m21: number,
  m02: number,
  m12: number,
  m22: number,
): QuatTuple {
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    return quatNormalize3D([(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    return quatNormalize3D([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]);
  }
  if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    return quatNormalize3D([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]);
  }
  const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
  return quatNormalize3D([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}

// ---------------------------------------------------------------------------
// Retained 3D Scene Graph Nodes
// ---------------------------------------------------------------------------

/** What a node is to the renderer. */
export type NodeKind3D = 'group' | 'mesh' | 'skinnedMesh' | 'instancedMesh' | 'sprite' | 'lines' | 'pointLight';

export class Node3D {
  /** Optimized for Perry: `instanceof` takes long there, and the renderer asks for every node in every frame. */
  readonly kind: NodeKind3D = 'group';
  name = '';
  visible = true;
  renderOrder = 0;
  frustumCulled = true;
  matrixAutoUpdate = true;
  userData: Record<string, unknown> = {};

  position: [number, number, number] = [0, 0, 0];
  rotation: [number, number, number] = [0, 0, 0];
  rotationOrder: EulerOrder = 'XYZ';
  quaternion: QuatTuple | null = null;
  scale: [number, number, number] = [1, 1, 1];

  readonly localMatrix = identityMatrix43D();
  readonly worldMatrix = identityMatrix43D();

  parent: Node3D | null = null;
  readonly children: Node3D[] = [];
  onBeforeRender?: () => void;

  private syncedRot: [number, number, number] = [NaN, NaN, NaN];
  private syncedOrder: EulerOrder = 'XYZ';
  private syncedQuat: QuatTuple = [NaN, NaN, NaN, NaN];

  setPosition(x: number, y: number, z: number): this {
    this.position[0] = x;
    this.position[1] = y;
    this.position[2] = z;
    return this;
  }

  setScale(x: number, y: number, z: number): this {
    this.scale[0] = x;
    this.scale[1] = y;
    this.scale[2] = z;
    return this;
  }

  setScaleScalar(s: number): this {
    this.scale[0] = s;
    this.scale[1] = s;
    this.scale[2] = s;
    return this;
  }

  setRotationFromEuler(x: number, y: number, z: number, order?: EulerOrder): this {
    this.rotation[0] = x;
    this.rotation[1] = y;
    this.rotation[2] = z;
    if (order !== undefined) this.rotationOrder = order;
    this.quaternion = null;
    return this;
  }

  setQuaternion(x: number, y: number, z: number, w: number): this {
    const q = quatNormalize3D([x, y, z, w]);
    this.applySyncedQuaternion(q);
    return this;
  }

  setQuaternionFromAxisAngle(axis: Vec3Tuple, rad: number): this {
    this.applySyncedQuaternion(quatFromAxisAngle3D(axis, rad));
    return this;
  }

  setQuaternionFromUnitVectors(from: Vec3Tuple, to: Vec3Tuple): this {
    this.applySyncedQuaternion(quatFromUnitVectors3D(from, to));
    return this;
  }

  /** Orients the node's `-Z` forward axis toward `target` in world space. */
  lookAt(target: Vec3Tuple, up: Vec3Tuple = [0, 1, 0]): this {
    this.parent?.updateMatrixWorldFromParents();
    const eye: Vec3Tuple = this.parent
      ? this.parent.localToWorld(this.position)
      : this.position;

    let zx = eye[0] - target[0];
    let zy = eye[1] - target[1];
    let zz = eye[2] - target[2];
    const zLen = Math.hypot(zx, zy, zz);
    if (zLen <= 1e-12) {
      zx = 0;
      zy = 0;
      zz = 1;
    } else {
      zx /= zLen;
      zy /= zLen;
      zz /= zLen;
    }

    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    let xLen = Math.hypot(xx, xy, xz);
    if (xLen <= 1e-12) {
      const altUp: Vec3Tuple = Math.abs(up[2]) < 0.999 ? [0, 0, 1] : [1, 0, 0];
      xx = altUp[1] * zz - altUp[2] * zy;
      xy = altUp[2] * zx - altUp[0] * zz;
      xz = altUp[0] * zy - altUp[1] * zx;
      xLen = Math.hypot(xx, xy, xz) || 1;
    }
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    let worldQ = quatFromRotationMatrix3D(xx, xy, xz, yx, yy, yz, zx, zy, zz);
    if (this.parent) {
      const pq = this.parent.getWorldQuaternion();
      const invPq: QuatTuple = [-pq[0], -pq[1], -pq[2], pq[3]];
      worldQ = quatNormalize3D(quatMultiply3D(invPq, worldQ));
    }
    this.applySyncedQuaternion(worldQ);
    return this;
  }

  protected resolveActiveQuaternion(): QuatTuple {
    if (this.quaternion !== null) {
      const q = this.quaternion;
      const quatChanged =
        q[0] !== this.syncedQuat[0] ||
        q[1] !== this.syncedQuat[1] ||
        q[2] !== this.syncedQuat[2] ||
        q[3] !== this.syncedQuat[3];
      if (quatChanged) {
        const norm = quatNormalize3D(q);
        this.applySyncedQuaternion(norm);
        return norm;
      }
      const rotChanged =
        this.rotation[0] !== this.syncedRot[0] ||
        this.rotation[1] !== this.syncedRot[1] ||
        this.rotation[2] !== this.syncedRot[2] ||
        this.rotationOrder !== this.syncedOrder;
      if (rotChanged) {
        this.quaternion = null;
        return quatFromEuler3D(
          this.rotation[0],
          this.rotation[1],
          this.rotation[2],
          this.rotationOrder,
        );
      }
      return q;
    }
    return quatFromEuler3D(
      this.rotation[0],
      this.rotation[1],
      this.rotation[2],
      this.rotationOrder,
    );
  }

  protected applySyncedQuaternion(q: QuatTuple): void {
    this.quaternion = [q[0], q[1], q[2], q[3]];
    const e = eulerFromQuat3D(q, this.rotationOrder);
    this.rotation[0] = e[0];
    this.rotation[1] = e[1];
    this.rotation[2] = e[2];
    this.syncedRot[0] = e[0];
    this.syncedRot[1] = e[1];
    this.syncedRot[2] = e[2];
    this.syncedOrder = this.rotationOrder;
    this.syncedQuat[0] = q[0];
    this.syncedQuat[1] = q[1];
    this.syncedQuat[2] = q[2];
    this.syncedQuat[3] = q[3];
  }

  add(...nodes: Node3D[]): this {
    for (const node of nodes) {
      if (node === this) continue;
      if (node.parent) node.removeFromParent();
      node.parent = this;
      this.children.push(node);
    }
    return this;
  }

  remove(...nodes: Node3D[]): this {
    for (const node of nodes) {
      const idx = this.children.indexOf(node);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        node.parent = null;
      }
    }
    return this;
  }

  removeFromParent(): this {
    if (this.parent) {
      this.parent.remove(this);
    }
    return this;
  }

  clear(): this {
    for (const child of this.children) {
      child.parent = null;
    }
    this.children.length = 0;
    return this;
  }

  traverse(fn: (node: Node3D) => void): void {
    fn(this);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i]!.traverse(fn);
    }
  }

  getObjectByName(name: string): Node3D | undefined {
    if (this.name === name) return this;
    for (let i = 0; i < this.children.length; i++) {
      const found = this.children[i]!.getObjectByName(name);
      if (found) return found;
    }
    return undefined;
  }

  updateMatrixLocal(): void {
    const q = this.resolveActiveQuaternion();
    composeMatrix43D(this.localMatrix, this.position, q, this.scale);
  }

  updateMatrixWorld(force = false): void {
    if (this.matrixAutoUpdate || force) {
      this.updateMatrixLocal();
    }
    if (this.parent === null) {
      copyFloats(this.worldMatrix, 0, this.localMatrix);
    } else if (this.matrixAutoUpdate || force) {
      multiplyMatrix43D(this.worldMatrix, this.parent.worldMatrix, this.localMatrix);
    }
    for (let i = 0; i < this.children.length; i++) {
      this.children[i]!.updateMatrixWorld(force);
    }
  }

  /** `updateMatrixWorld` for this node and those it is in, without the ones in it, which may be a whole scene. */
  updateMatrixWorldFromParents(force = false): void {
    this.parent?.updateMatrixWorldFromParents();
    if (this.matrixAutoUpdate || force) this.updateMatrixLocal();
    if (this.parent === null) copyFloats(this.worldMatrix, 0, this.localMatrix);
    else if (this.matrixAutoUpdate || force) multiplyMatrix43D(this.worldMatrix, this.parent.worldMatrix, this.localMatrix);
  }

  getWorldPosition(): [number, number, number] {
    return [this.worldMatrix[12]!, this.worldMatrix[13]!, this.worldMatrix[14]!];
  }

  getWorldScale(): [number, number, number] {
    const m = this.worldMatrix;
    const sx = Math.hypot(m[0]!, m[1]!, m[2]!);
    const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
    const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
    const det =
      m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
      m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) +
      m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
    return [det < 0 ? -sx : sx, sy, sz];
  }

  getWorldQuaternion(): QuatTuple {
    const m = this.worldMatrix;
    const [sx, sy, sz] = this.getWorldScale();
    const invX = Math.abs(sx) > 1e-12 ? 1 / sx : 0;
    const invY = Math.abs(sy) > 1e-12 ? 1 / sy : 0;
    const invZ = Math.abs(sz) > 1e-12 ? 1 / sz : 0;
    return quatFromRotationMatrix3D(
      m[0]! * invX,
      m[1]! * invX,
      m[2]! * invX,
      m[4]! * invY,
      m[5]! * invY,
      m[6]! * invY,
      m[8]! * invZ,
      m[9]! * invZ,
      m[10]! * invZ,
    );
  }

  localToWorld(pt: Vec3Tuple): [number, number, number] {
    const m = this.worldMatrix;
    const [x, y, z] = pt;
    return [
      m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
      m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
      m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
    ];
  }

  worldToLocal(pt: Vec3Tuple): [number, number, number] {
    const inv = new Float32Array(16);
    invertMatrix43D(inv, this.worldMatrix);
    const [x, y, z] = pt;
    return [
      inv[0]! * x + inv[4]! * y + inv[8]! * z + inv[12]!,
      inv[1]! * x + inv[5]! * y + inv[9]! * z + inv[13]!,
      inv[2]! * x + inv[6]! * y + inv[10]! * z + inv[14]!,
    ];
  }
}

// ---------------------------------------------------------------------------
// Scene & Camera
// ---------------------------------------------------------------------------

export interface Fog3D {
  color: Color3Tuple;
  near: number;
  far: number;
}

export class Scene3D extends Node3D {
  backgroundColor: Color4Tuple = [0.827, 0.89, 0.945, 1];
  fog: Fog3D | null = null;
  sunDirection: Color3Tuple = [-0.458, 0.825, 0.33];
  sunColor: Color3Tuple = [1.0, 0.96, 0.9];
  sunIntensity = 0.85;
  skyLightColor: Color3Tuple = [0.86, 0.91, 0.97];
  groundLightColor: Color3Tuple = [0.68, 0.71, 0.75];
  ambientIntensity = 0.65;
  aoAtlasTexture: Texture3D | null = null;

  readonly contactCapsules: AoCapsule[] = [];
  readonly contactBoxes: AoMovingBox[] = [];

  /** Stores up to 16 nearest capsules and 8 nearest moving boxes relative to `eye` for live contact AO. */
  setContactOccluders(
    eye: Vec3Tuple,
    capsules: readonly AoCapsule[],
    boxes: readonly AoMovingBox[],
  ): void {
    const [ex, ey, ez] = eye;
    const capDist = (c: AoCapsule): number => {
      const dx = c.ax - ex;
      const dy = c.ay - ey;
      const dz = c.az - ez;
      return dx * dx + dy * dy + dz * dz;
    };
    const sortedCaps =
      capsules.length > MAX_AO_CAPSULES
        ? [...capsules].sort((a, b) => capDist(a) - capDist(b))
        : capsules;

    this.contactCapsules.length = 0;
    const capLimit = Math.min(MAX_AO_CAPSULES, sortedCaps.length);
    for (let i = 0; i < capLimit; i++) {
      this.contactCapsules.push(sortedCaps[i]!);
    }

    const boxDist = (b: AoMovingBox): number => {
      const dx = (b.min[0] + b.max[0]) * 0.5 - ex;
      const dy = (b.min[1] + b.max[1]) * 0.5 - ey;
      const dz = (b.min[2] + b.max[2]) * 0.5 - ez;
      return dx * dx + dy * dy + dz * dz;
    };
    const sortedBoxes =
      boxes.length > MAX_AO_BOXES
        ? [...boxes].sort((a, b) => boxDist(a) - boxDist(b))
        : boxes;

    this.contactBoxes.length = 0;
    const boxLimit = Math.min(MAX_AO_BOXES, sortedBoxes.length);
    for (let i = 0; i < boxLimit; i++) {
      this.contactBoxes.push(sortedBoxes[i]!);
    }
  }
}

export interface NdcProjection3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
  readonly behind: boolean;
}

export class PerspectiveCamera3D extends Node3D {
  fovDeg = 75;
  aspect = 16 / 9;
  near = 0.05;
  far = 700;

  readonly viewMatrix = identityMatrix43D();
  readonly projMatrix = identityMatrix43D();
  readonly viewProjMatrix = identityMatrix43D();
  private readonly frustumPlanes = new Float32Array(24);

  constructor(fovDeg = 75, aspect = 16 / 9, near = 0.05, far = 700) {
    super();
    this.rotationOrder = 'YXZ';
    this.fovDeg = fovDeg;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }

  /** Builds a right-handed perspective projection with `NDC z in [-1, +1]`. */
  updateProjectionMatrix(): this {
    const fovRad = (clamp(this.fovDeg, 1, 179) * Math.PI) / 180;
    const f = 1 / Math.tan(fovRad * 0.5);
    const nf = 1 / (this.near - this.far);
    const asp = Math.max(1e-4, this.aspect);

    this.projMatrix.fill(0);
    this.projMatrix[0] = f / asp;
    this.projMatrix[5] = f;
    this.projMatrix[10] = (this.far + this.near) * nf;
    this.projMatrix[11] = -1;
    this.projMatrix[14] = 2 * this.far * this.near * nf;
    return this;
  }

  updateCameraMatrices(): this {
    this.updateMatrixWorldFromParents(true);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i]!.updateMatrixWorld(true);
    }

    invertMatrix43D(this.viewMatrix, this.worldMatrix);
    this.updateProjectionMatrix();
    multiplyMatrix43D(this.viewProjMatrix, this.projMatrix, this.viewMatrix);
    this.extractFrustumPlanes();
    return this;
  }

  private extractFrustumPlanes(): void {
    const m = this.viewProjMatrix;
    const setPlane = (idx: number, a: number, b: number, c: number, d: number): void => {
      const len = Math.hypot(a, b, c) || 1;
      const off = idx * 4;
      this.frustumPlanes[off] = a / len;
      this.frustumPlanes[off + 1] = b / len;
      this.frustumPlanes[off + 2] = c / len;
      this.frustumPlanes[off + 3] = d / len;
    };
    setPlane(0, m[3]! + m[0]!, m[7]! + m[4]!, m[11]! + m[8]!, m[15]! + m[12]!); // Left
    setPlane(1, m[3]! - m[0]!, m[7]! - m[4]!, m[11]! - m[8]!, m[15]! - m[12]!); // Right
    setPlane(2, m[3]! + m[1]!, m[7]! + m[5]!, m[11]! + m[9]!, m[15]! + m[13]!); // Bottom
    setPlane(3, m[3]! - m[1]!, m[7]! - m[5]!, m[11]! - m[9]!, m[15]! - m[13]!); // Top
    setPlane(4, m[3]! + m[2]!, m[7]! + m[6]!, m[11]! + m[10]!, m[15]! + m[14]!); // Near
    setPlane(5, m[3]! - m[2]!, m[7]! - m[6]!, m[11]! - m[10]!, m[15]! - m[14]!); // Far
  }

  /** Post-multiplies a local Y-axis yaw turn onto the camera's orientation (e.g. `HandSway`). */
  rotateLocalY(yawRad: number): this {
    const cur = this.resolveActiveQuaternion();
    const dq = quatFromAxisAngle3D([0, 1, 0], yawRad);
    this.applySyncedQuaternion(quatNormalize3D(quatMultiply3D(cur, dq)));
    return this;
  }

  /** Post-multiplies a local X-axis pitch turn onto the camera's orientation (e.g. `HandSway`). */
  rotateLocalX(pitchRad: number): this {
    const cur = this.resolveActiveQuaternion();
    const dq = quatFromAxisAngle3D([1, 0, 0], pitchRad);
    this.applySyncedQuaternion(quatNormalize3D(quatMultiply3D(cur, dq)));
    return this;
  }

  /** Returns the normalized world-space `-Z` forward direction of the camera. */
  getWorldDirection(): [number, number, number] {
    const m = this.worldMatrix;
    const dx = -m[8]!;
    const dy = -m[9]!;
    const dz = -m[10]!;
    const len = Math.hypot(dx, dy, dz) || 1;
    return [dx / len, dy / len, dz / len];
  }

  projectToNdc(worldPt: Vec3Tuple): NdcProjection3D {
    const m = this.viewProjMatrix;
    const [x, y, z] = worldPt;
    const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    const cz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    const invW = Math.abs(cw) > 1e-8 ? 1 / cw : 1;
    return {
      x: cx * invW,
      y: cy * invW,
      z: cz * invW,
      w: cw,
      behind: cw <= 0,
    };
  }

  intersectsSphere(center: Vec3Tuple, radius: number): boolean {
    const [cx, cy, cz] = center;
    const p = this.frustumPlanes;
    for (let i = 0; i < 6; i++) {
      const off = i * 4;
      const dist = p[off]! * cx + p[off + 1]! * cy + p[off + 2]! * cz + p[off + 3]!;
      if (dist < -radius) return false;
    }
    return true;
  }
}

/**
 * Finds where the ray through a point of the screen meets the local XY plane of `node`, in the
 * node's local coordinates. `ndcX` and `ndcY` run from -1 to 1 with +y up. The world matrix of
 * `node` and the matrices of `camera` must be up to date. Returns null when the ray is parallel to
 * the plane or meets it behind the camera.
 */
export function screenPointOnNodePlane3D(
  camera: PerspectiveCamera3D,
  node: Node3D,
  ndcX: number,
  ndcY: number,
): [number, number] | null {
  const m = multiplyMatrix43D(new Float32Array(16), camera.viewProjMatrix, node.worldMatrix);
  // A local point (x, y, 0) lands on the screen point when clip.xy equals ndc * clip.w, which is two linear equations in x and y.
  const a = m[0]! - ndcX * m[3]!;
  const b = m[4]! - ndcX * m[7]!;
  const c = m[1]! - ndcY * m[3]!;
  const d = m[5]! - ndcY * m[7]!;
  const e = ndcX * m[15]! - m[12]!;
  const f = ndcY * m[15]! - m[13]!;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return null;
  const x = (e * d - b * f) / det;
  const y = (a * f - e * c) / det;
  if (x * m[3]! + y * m[7]! + m[15]! <= 0) return null;
  return [x, y];
}

// ---------------------------------------------------------------------------
// Textures & Materials
// ---------------------------------------------------------------------------

export type Texture3DSource =
  | { readonly kind: 'rgba'; readonly width: number; readonly height: number; readonly data: Uint8Array }
  | { readonly kind: 'r8'; readonly width: number; readonly height: number; readonly data: Uint8Array }
  | { readonly kind: 'canvas'; readonly canvas: HTMLCanvasElement | OffscreenCanvas }
  /** A texture the caller renders into and keeps owning. Its first row is the top of the picture. */
  | { readonly kind: 'gpu'; readonly texture: GpuTextureHandle; readonly width: number; readonly height: number };

export interface Texture3DInit {
  wrapRepeat?: boolean;
  nearest?: boolean;
  flipY?: boolean;
  repeat?: [number, number];
  offset?: [number, number];
}

export class Texture3D {
  source: Texture3DSource;
  wrapRepeat: boolean;
  nearest: boolean;
  flipY: boolean;
  repeat: [number, number];
  offset: [number, number];
  version = 1;

  constructor(source: Texture3DSource, init?: Texture3DInit) {
    this.source = source;
    this.wrapRepeat = init?.wrapRepeat ?? true;
    this.nearest = init?.nearest ?? false;
    this.flipY = init?.flipY ?? source.kind === 'canvas';
    this.repeat = init?.repeat ? [init.repeat[0], init.repeat[1]] : [1, 1];
    this.offset = init?.offset ? [init.offset[0], init.offset[1]] : [0, 0];
  }

  get width(): number {
    return this.source.kind === 'canvas' ? this.source.canvas.width : this.source.width;
  }

  get height(): number {
    return this.source.kind === 'canvas' ? this.source.canvas.height : this.source.height;
  }

  markNeedsUpdate(): void {
    this.version++;
  }
}

export type Material3DKind =
  | 'standard'
  | 'basic'
  | 'physicalGlass'
  | 'xray'
  | 'sky'
  | 'sprite'
  | 'line';

export interface SkyUniforms3D {
  zenith: Color3Tuple;
  middle: Color3Tuple;
  middleAt: number;
  horizon: Color3Tuple;
  cloud: Color3Tuple;
  cloudShade: Color3Tuple;
  cloudCover: number;
  sunDirection: Color3Tuple;
  time: number;
}

export interface Material3DInit {
  kind?: Material3DKind;
  color?: Color3Tuple;
  opacity?: number;
  emissive?: Color3Tuple;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  map?: Texture3D | null;
  alphaMap?: Texture3D | null;
  alphaTest?: number;
  overlayMaskMap?: Texture3D | null;
  overlayColor?: Color3Tuple;
  overlayWorldSize?: [number, number];
  useAo?: boolean;
  toonSteps?: boolean;
  vertexColors?: boolean;
  transparent?: boolean;
  premultipliedAlpha?: boolean;
  depthWrite?: boolean;
  depthTest?: boolean;
  doubleSide?: boolean;
  polygonOffset?: number;
  sizeAttenuation?: boolean;
  glint?: number;
  glintOpacity?: number;
  glintSharpness?: number;
  skyUniforms?: SkyUniforms3D;
}

export class Material3D {
  kind: Material3DKind;
  color: Color3Tuple;
  opacity: number;
  emissive: Color3Tuple;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
  map: Texture3D | null;
  alphaMap: Texture3D | null;
  alphaTest: number;
  overlayMaskMap: Texture3D | null;
  overlayColor: Color3Tuple;
  overlayWorldSize: [number, number];
  useAo: boolean;
  toonSteps: boolean;
  vertexColors: boolean;
  transparent: boolean;
  /** The colours of `map` are already multiplied by its alpha, as in a texture a GUI was rendered into. */
  premultipliedAlpha: boolean;
  depthWrite: boolean;
  depthTest: boolean;
  doubleSide: boolean;
  polygonOffset: number;
  sizeAttenuation: boolean;
  glint: number;
  glintOpacity: number;
  glintSharpness: number;
  skyUniforms?: SkyUniforms3D;

  constructor(init?: Material3DInit) {
    this.kind = init?.kind ?? 'standard';
    this.color = init?.color ? [...init.color] : [1, 1, 1];
    this.opacity = init?.opacity ?? 1;
    this.emissive = init?.emissive ? [...init.emissive] : [0, 0, 0];
    this.emissiveIntensity = init?.emissiveIntensity ?? 1;
    this.roughness = init?.roughness ?? 0.8;
    this.metalness = init?.metalness ?? 0;
    this.map = init?.map ?? null;
    this.alphaMap = init?.alphaMap ?? null;
    this.alphaTest = init?.alphaTest ?? 0;
    this.overlayMaskMap = init?.overlayMaskMap ?? null;
    this.overlayColor = init?.overlayColor ? [...init.overlayColor] : [0.953, 0.89, 0.765];
    this.overlayWorldSize = init?.overlayWorldSize ? [...init.overlayWorldSize] : [1, 1];
    this.useAo = init?.useAo ?? false;
    this.toonSteps = init?.toonSteps ?? false;
    this.vertexColors = init?.vertexColors ?? false;
    this.transparent = init?.transparent ?? (this.kind === 'physicalGlass' || this.kind === 'sprite');
    this.premultipliedAlpha = init?.premultipliedAlpha ?? false;
    this.depthWrite =
      init?.depthWrite ??
      !(this.kind === 'physicalGlass' || this.kind === 'sky' || this.kind === 'xray');
    this.depthTest = init?.depthTest ?? this.kind !== 'xray';
    this.doubleSide = init?.doubleSide ?? false;
    this.polygonOffset = init?.polygonOffset ?? 0;
    this.sizeAttenuation = init?.sizeAttenuation ?? true;
    this.glint = init?.glint ?? 0.3;
    this.glintOpacity = init?.glintOpacity ?? 0.3;
    this.glintSharpness = init?.glintSharpness ?? 4;
    if (init?.skyUniforms) {
      this.skyUniforms = {
        zenith: [...init.skyUniforms.zenith],
        middle: [...init.skyUniforms.middle],
        middleAt: init.skyUniforms.middleAt,
        horizon: [...init.skyUniforms.horizon],
        cloud: [...init.skyUniforms.cloud],
        cloudShade: [...init.skyUniforms.cloudShade],
        cloudCover: init.skyUniforms.cloudCover,
        sunDirection: [...init.skyUniforms.sunDirection],
        time: init.skyUniforms.time,
      };
    }
  }

  clone(): Material3D {
    return new Material3D({
      kind: this.kind,
      color: this.color,
      opacity: this.opacity,
      emissive: this.emissive,
      emissiveIntensity: this.emissiveIntensity,
      roughness: this.roughness,
      metalness: this.metalness,
      map: this.map,
      alphaMap: this.alphaMap,
      alphaTest: this.alphaTest,
      overlayMaskMap: this.overlayMaskMap,
      overlayColor: this.overlayColor,
      overlayWorldSize: this.overlayWorldSize,
      useAo: this.useAo,
      toonSteps: this.toonSteps,
      vertexColors: this.vertexColors,
      transparent: this.transparent,
      premultipliedAlpha: this.premultipliedAlpha,
      depthWrite: this.depthWrite,
      depthTest: this.depthTest,
      doubleSide: this.doubleSide,
      polygonOffset: this.polygonOffset,
      sizeAttenuation: this.sizeAttenuation,
      glint: this.glint,
      glintOpacity: this.glintOpacity,
      glintSharpness: this.glintSharpness,
      skyUniforms: this.skyUniforms,
    });
  }
}

// ---------------------------------------------------------------------------
// Renderable Scene Graph Nodes
// ---------------------------------------------------------------------------

export class MeshNode3D extends Node3D {
  override readonly kind: 'mesh' | 'skinnedMesh' = 'mesh';
  geometry: Geometry3D;
  material: Material3D;
  outlineColor: Color4Tuple | null = null;

  constructor(geometry: Geometry3D, material: Material3D) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
}

export class SkinnedMeshNode3D extends MeshNode3D {
  override readonly kind = 'skinnedMesh';
  readonly joints: Float32Array;
  readonly weights: Float32Array;
  boneMatrices: Float32Array;
  boneCount: number;

  constructor(
    geometry: Geometry3D,
    material: Material3D,
    joints: ArrayLike<number>,
    weights: Float32Array,
    boneCount: number,
  ) {
    super(geometry, material);
    this.frustumCulled = false;
    this.joints = joints instanceof Float32Array ? joints : Float32Array.from(joints);
    this.weights = weights;
    this.boneCount = Math.max(1, boneCount | 0);
    this.boneMatrices = new Float32Array(this.boneCount * 16);
    for (let b = 0; b < this.boneCount; b++) {
      this.boneMatrices[b * 16] = 1;
      this.boneMatrices[b * 16 + 5] = 1;
      this.boneMatrices[b * 16 + 10] = 1;
      this.boneMatrices[b * 16 + 15] = 1;
    }
  }
}

export class InstancedMeshNode3D extends Node3D {
  override readonly kind = 'instancedMesh';
  geometry: Geometry3D;
  material: Material3D;
  maxCount: number;
  count: number;
  billboard = false;
  outlineColor: Color4Tuple | null = null;

  instanceMatrices: Float32Array;
  instanceColors: Float32Array;
  instanceUvRects: Float32Array;
  instanceVersion = 1;

  constructor(geometry: Geometry3D, material: Material3D, maxCount: number) {
    super();
    this.geometry = geometry;
    this.material = material;
    this.maxCount = Math.max(1, maxCount | 0);
    this.count = this.maxCount;
    this.frustumCulled = false;

    this.instanceMatrices = new Float32Array(this.maxCount * 16);
    this.instanceColors = new Float32Array(this.maxCount * 4);
    this.instanceUvRects = new Float32Array(this.maxCount * 4);
    this.initInstanceDefaults(0, this.maxCount);
  }

  private initInstanceDefaults(start: number, end: number): void {
    for (let i = start; i < end; i++) {
      const mOff = i * 16;
      this.instanceMatrices[mOff] = 1;
      this.instanceMatrices[mOff + 5] = 1;
      this.instanceMatrices[mOff + 10] = 1;
      this.instanceMatrices[mOff + 15] = 1;

      const cOff = i * 4;
      this.instanceColors[cOff] = 1;
      this.instanceColors[cOff + 1] = 1;
      this.instanceColors[cOff + 2] = 1;
      this.instanceColors[cOff + 3] = 1;

      this.instanceUvRects[cOff] = 0;
      this.instanceUvRects[cOff + 1] = 0;
      this.instanceUvRects[cOff + 2] = 1;
      this.instanceUvRects[cOff + 3] = 1;
    }
  }

  grow(newMaxCount: number): void {
    if (newMaxCount <= this.maxCount) return;
    const prevMax = this.maxCount;
    const nextMax = Math.max(newMaxCount | 0, prevMax * 2);

    const nextMatrices = new Float32Array(nextMax * 16);
    nextMatrices.set(this.instanceMatrices);
    this.instanceMatrices = nextMatrices;

    const nextColors = new Float32Array(nextMax * 4);
    nextColors.set(this.instanceColors);
    this.instanceColors = nextColors;

    const nextRects = new Float32Array(nextMax * 4);
    nextRects.set(this.instanceUvRects);
    this.instanceUvRects = nextRects;

    this.maxCount = nextMax;
    this.initInstanceDefaults(prevMax, nextMax);
    this.instanceVersion++;
  }

  setMatrixAt(index: number, mat16: ArrayLike<number>): void {
    if (index < 0) return;
    if (index >= this.maxCount) this.grow(index + 1);
    const off = index * 16;
    for (let k = 0; k < 16; k++) {
      this.instanceMatrices[off + k] = mat16[k]!;
    }
    this.instanceVersion++;
  }

  setColorAt(index: number, rgb: Color3Tuple): void {
    if (index < 0) return;
    if (index >= this.maxCount) this.grow(index + 1);
    const off = index * 4;
    this.instanceColors[off] = rgb[0];
    this.instanceColors[off + 1] = rgb[1];
    this.instanceColors[off + 2] = rgb[2];
    this.instanceVersion++;
  }

  setOpacityAt(index: number, alpha: number): void {
    if (index < 0) return;
    if (index >= this.maxCount) this.grow(index + 1);
    this.instanceColors[index * 4 + 3] = alpha;
    this.instanceVersion++;
  }

  setUvRectAt(index: number, u0: number, v0: number, uw: number, vh: number): void {
    if (index < 0) return;
    if (index >= this.maxCount) this.grow(index + 1);
    const off = index * 4;
    this.instanceUvRects[off] = u0;
    this.instanceUvRects[off + 1] = v0;
    this.instanceUvRects[off + 2] = uw;
    this.instanceUvRects[off + 3] = vh;
    this.instanceVersion++;
  }

  markInstancesDirty(): void {
    this.instanceVersion++;
  }
}

export class SpriteNode3D extends Node3D {
  override readonly kind = 'sprite';
  material: Material3D;
  rotationZ = 0;

  constructor(material: Material3D) {
    super();
    this.material = material;
  }
}

export class LineSegmentsNode3D extends Node3D {
  override readonly kind = 'lines';
  positions: Float32Array;
  drawVertexCount?: number;
  material: Material3D;
  version = 1;

  constructor(positions: Float32Array, material: Material3D, drawVertexCount?: number) {
    super();
    this.positions = positions;
    this.material = material;
    this.drawVertexCount = drawVertexCount;
    this.frustumCulled = false;
  }

  setPositions(positions: Float32Array, vertexCount?: number): void {
    this.positions = positions;
    this.drawVertexCount = vertexCount;
    this.version++;
  }

  markPositionsDirty(): void {
    this.version++;
  }
}

export class PointLightNode3D extends Node3D {
  override readonly kind = 'pointLight';
  color: Color3Tuple;
  intensity: number;
  reach: number;

  constructor(color: Color3Tuple = [1, 1, 1], intensity = 1, reach = 10) {
    super();
    this.color = [...color];
    this.intensity = intensity;
    this.reach = reach;
  }
}

interface NodesByKind {
  readonly mesh: MeshNode3D;
  readonly skinnedMesh: SkinnedMeshNode3D;
  readonly instancedMesh: InstancedMeshNode3D;
  readonly sprite: SpriteNode3D;
  readonly lines: LineSegmentsNode3D;
  readonly pointLight: PointLightNode3D;
}

/** `instanceof` by the `kind` of a node. */
export function isKind<Kind extends keyof NodesByKind>(node: Node3D, kind: Kind): node is NodesByKind[Kind] {
  return node.kind === kind;
}
