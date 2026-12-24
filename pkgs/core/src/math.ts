/**
 * Zero-allocation `out`-parameter Vec2, Vec3, and column-major Mat4 math
 * plus preallocated module scratch buffers (PerryTS AOT / GC-friendly).
 */

export type Vec2 = Float32Array;
export type Vec3 = Float32Array;
export type Mat4 = Float32Array;
export type VecLike = ArrayLike<number>;

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export function clamp(x: number, min: number, max: number): number {
  return x < min ? min : x > max ? max : x;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Copies `count` numbers of `from`, from `fromOffset` on, to `outOffset` of `out`. The two must not overlap.
 * For copies on every frame: in a native build, `TypedArray.set` between arrays of floats is hundreds of times slower.
 */
export function copyFloats(
  out: Float32Array,
  outOffset: number,
  from: Float32Array,
  fromOffset = 0,
  count = from.length - fromOffset,
): void {
  for (let i = 0; i < count; i++) out[outOffset + i] = from[fromOffset + i]!;
}

/** `copyFloats` for arrays of doubles, which has to be a function of its own to be as fast. */
export function copyDoubles(
  out: Float64Array,
  outOffset: number,
  from: Float64Array,
  fromOffset = 0,
  count = from.length - fromOffset,
): void {
  for (let i = 0; i < count; i++) out[outOffset + i] = from[fromOffset + i]!;
}

// ---------------------------------------------------------------------------
// Vec2
// ---------------------------------------------------------------------------

export function vec2(x = 0, y = 0): Vec2 {
  const v = new Float32Array(2);
  v[0] = x;
  v[1] = y;
  return v;
}

export function vec2Set(out: Vec2, x: number, y: number): Vec2 {
  out[0] = x;
  out[1] = y;
  return out;
}

export function vec2Copy(out: Vec2, a: VecLike): Vec2 {
  out[0] = a[0]!;
  out[1] = a[1]!;
  return out;
}

export function vec2Add(out: Vec2, a: VecLike, b: VecLike): Vec2 {
  out[0] = a[0]! + b[0]!;
  out[1] = a[1]! + b[1]!;
  return out;
}

export function vec2Sub(out: Vec2, a: VecLike, b: VecLike): Vec2 {
  out[0] = a[0]! - b[0]!;
  out[1] = a[1]! - b[1]!;
  return out;
}

export function vec2Scale(out: Vec2, a: VecLike, s: number): Vec2 {
  out[0] = a[0]! * s;
  out[1] = a[1]! * s;
  return out;
}

export function vec2Dot(a: VecLike, b: VecLike): number {
  return a[0]! * b[0]! + a[1]! * b[1]!;
}

export function vec2LengthSq(a: VecLike): number {
  const x = a[0]!;
  const y = a[1]!;
  return x * x + y * y;
}

export function vec2Length(a: VecLike): number {
  return Math.hypot(a[0]!, a[1]!);
}

export function vec2Normalize(out: Vec2, a: VecLike): Vec2 {
  const len = Math.hypot(a[0]!, a[1]!);
  if (len > 0) {
    const inv = 1 / len;
    out[0] = a[0]! * inv;
    out[1] = a[1]! * inv;
  } else {
    out[0] = 0;
    out[1] = 0;
  }
  return out;
}

export function vec2Lerp(out: Vec2, a: VecLike, b: VecLike, t: number): Vec2 {
  out[0] = a[0]! + (b[0]! - a[0]!) * t;
  out[1] = a[1]! + (b[1]! - a[1]!) * t;
  return out;
}

// ---------------------------------------------------------------------------
// Vec3
// ---------------------------------------------------------------------------

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  const v = new Float32Array(3);
  v[0] = x;
  v[1] = y;
  v[2] = z;
  return v;
}

export function vec3Set(out: Vec3, x: number, y: number, z: number): Vec3 {
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

export function vec3Copy(out: Vec3, a: VecLike): Vec3 {
  out[0] = a[0]!;
  out[1] = a[1]!;
  out[2] = a[2]!;
  return out;
}

export function vec3Add(out: Vec3, a: VecLike, b: VecLike): Vec3 {
  out[0] = a[0]! + b[0]!;
  out[1] = a[1]! + b[1]!;
  out[2] = a[2]! + b[2]!;
  return out;
}

export function vec3Sub(out: Vec3, a: VecLike, b: VecLike): Vec3 {
  out[0] = a[0]! - b[0]!;
  out[1] = a[1]! - b[1]!;
  out[2] = a[2]! - b[2]!;
  return out;
}

export function vec3Scale(out: Vec3, a: VecLike, s: number): Vec3 {
  out[0] = a[0]! * s;
  out[1] = a[1]! * s;
  out[2] = a[2]! * s;
  return out;
}

export function vec3AddScaled(out: Vec3, a: VecLike, b: VecLike, s: number): Vec3 {
  out[0] = a[0]! + b[0]! * s;
  out[1] = a[1]! + b[1]! * s;
  out[2] = a[2]! + b[2]! * s;
  return out;
}

export function vec3Dot(a: VecLike, b: VecLike): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

export function vec3Cross(out: Vec3, a: VecLike, b: VecLike): Vec3 {
  const ax = a[0]!;
  const ay = a[1]!;
  const az = a[2]!;
  const bx = b[0]!;
  const by = b[1]!;
  const bz = b[2]!;
  out[0] = ay * bz - az * by;
  out[1] = az * bx - ax * bz;
  out[2] = ax * by - ay * bx;
  return out;
}

export function vec3LengthSq(a: VecLike): number {
  const x = a[0]!;
  const y = a[1]!;
  const z = a[2]!;
  return x * x + y * y + z * z;
}

export function vec3Length(a: VecLike): number {
  return Math.hypot(a[0]!, a[1]!, a[2]!);
}

export function vec3Normalize(out: Vec3, a: VecLike): Vec3 {
  const len = Math.hypot(a[0]!, a[1]!, a[2]!);
  if (len > 0) {
    const inv = 1 / len;
    out[0] = a[0]! * inv;
    out[1] = a[1]! * inv;
    out[2] = a[2]! * inv;
  } else {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
  }
  return out;
}

export function vec3Lerp(out: Vec3, a: VecLike, b: VecLike, t: number): Vec3 {
  out[0] = a[0]! + (b[0]! - a[0]!) * t;
  out[1] = a[1]! + (b[1]! - a[1]!) * t;
  out[2] = a[2]! + (b[2]! - a[2]!) * t;
  return out;
}

export function vec3TransformMat4(out: Vec3, v: VecLike, m: Mat4, mOffset = 0): Vec3 {
  const x = v[0]!;
  const y = v[1]!;
  const z = v[2]!;
  const w =
    m[mOffset + 3]! * x + m[mOffset + 7]! * y + m[mOffset + 11]! * z + m[mOffset + 15]! || 1;
  const invW = 1 / w;
  out[0] = (m[mOffset + 0]! * x + m[mOffset + 4]! * y + m[mOffset + 8]! * z + m[mOffset + 12]!) * invW;
  out[1] = (m[mOffset + 1]! * x + m[mOffset + 5]! * y + m[mOffset + 9]! * z + m[mOffset + 13]!) * invW;
  out[2] = (m[mOffset + 2]! * x + m[mOffset + 6]! * y + m[mOffset + 10]! * z + m[mOffset + 14]!) * invW;
  return out;
}

// ---------------------------------------------------------------------------
// Mat4 (column-major, WebGPU/WGSL clip-space Z in [0, 1])
// ---------------------------------------------------------------------------

export function mat4(): Mat4 {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Identity(out: Mat4, offset = 0): Mat4 {
  out[offset + 0] = 1;
  out[offset + 1] = 0;
  out[offset + 2] = 0;
  out[offset + 3] = 0;
  out[offset + 4] = 0;
  out[offset + 5] = 1;
  out[offset + 6] = 0;
  out[offset + 7] = 0;
  out[offset + 8] = 0;
  out[offset + 9] = 0;
  out[offset + 10] = 1;
  out[offset + 11] = 0;
  out[offset + 12] = 0;
  out[offset + 13] = 0;
  out[offset + 14] = 0;
  out[offset + 15] = 1;
  return out;
}

export function mat4Copy(out: Mat4, a: Mat4, outOffset = 0, aOffset = 0): Mat4 {
  for (let i = 0; i < 16; i++) {
    out[outOffset + i] = a[aOffset + i]!;
  }
  return out;
}

/**
 * Multiplies two column-major 4x4 matrices: `out = a * b`.
 * Safe even when `out` aliases `a` or `b` (including offsets into the same backing Float32Array).
 */
export function mat4Multiply(
  out: Mat4,
  a: Mat4,
  b: Mat4,
  outOffset = 0,
  aOffset = 0,
  bOffset = 0,
): Mat4 {
  const a00 = a[aOffset + 0]!;
  const a01 = a[aOffset + 1]!;
  const a02 = a[aOffset + 2]!;
  const a03 = a[aOffset + 3]!;
  const a10 = a[aOffset + 4]!;
  const a11 = a[aOffset + 5]!;
  const a12 = a[aOffset + 6]!;
  const a13 = a[aOffset + 7]!;
  const a20 = a[aOffset + 8]!;
  const a21 = a[aOffset + 9]!;
  const a22 = a[aOffset + 10]!;
  const a23 = a[aOffset + 11]!;
  const a30 = a[aOffset + 12]!;
  const a31 = a[aOffset + 13]!;
  const a32 = a[aOffset + 14]!;
  const a33 = a[aOffset + 15]!;

  let b0 = b[bOffset + 0]!;
  let b1 = b[bOffset + 1]!;
  let b2 = b[bOffset + 2]!;
  let b3 = b[bOffset + 3]!;
  out[outOffset + 0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[outOffset + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[outOffset + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[outOffset + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[bOffset + 4]!;
  b1 = b[bOffset + 5]!;
  b2 = b[bOffset + 6]!;
  b3 = b[bOffset + 7]!;
  out[outOffset + 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[outOffset + 5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[outOffset + 6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[outOffset + 7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[bOffset + 8]!;
  b1 = b[bOffset + 9]!;
  b2 = b[bOffset + 10]!;
  b3 = b[bOffset + 11]!;
  out[outOffset + 8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[outOffset + 9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[outOffset + 10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[outOffset + 11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[bOffset + 12]!;
  b1 = b[bOffset + 13]!;
  b2 = b[bOffset + 14]!;
  b3 = b[bOffset + 15]!;
  out[outOffset + 12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[outOffset + 13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[outOffset + 14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[outOffset + 15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  return out;
}

/**
 * Builds a column-major TRS matrix `T * Rz * Ry * Rx * S` from Euler radians `(rx, ry, rz)`.
 */
export function mat4FromTrs(
  out: Mat4,
  tx: number,
  ty: number,
  tz: number,
  rx: number,
  ry: number,
  rz: number,
  sx: number,
  sy: number,
  sz: number,
  offset = 0,
): Mat4 {
  const cx = Math.cos(rx);
  const sinx = Math.sin(rx);
  const cy = Math.cos(ry);
  const siny = Math.sin(ry);
  const cz = Math.cos(rz);
  const sinz = Math.sin(rz);

  // R = Rz * Ry * Rx
  const r00 = cz * cy;
  const r01 = cz * siny * sinx - sinz * cx;
  const r02 = cz * siny * cx + sinz * sinx;

  const r10 = sinz * cy;
  const r11 = sinz * siny * sinx + cz * cx;
  const r12 = sinz * siny * cx - cz * sinx;

  const r20 = -siny;
  const r21 = cy * sinx;
  const r22 = cy * cx;

  out[offset + 0] = r00 * sx;
  out[offset + 1] = r10 * sx;
  out[offset + 2] = r20 * sx;
  out[offset + 3] = 0;

  out[offset + 4] = r01 * sy;
  out[offset + 5] = r11 * sy;
  out[offset + 6] = r21 * sy;
  out[offset + 7] = 0;

  out[offset + 8] = r02 * sz;
  out[offset + 9] = r12 * sz;
  out[offset + 10] = r22 * sz;
  out[offset + 11] = 0;

  out[offset + 12] = tx;
  out[offset + 13] = ty;
  out[offset + 14] = tz;
  out[offset + 15] = 1;

  return out;
}

/** Right-handed perspective projection with WebGPU Z in `[0, 1]`. */
export function mat4Perspective(
  out: Mat4,
  fovYRad: number,
  aspect: number,
  near: number,
  far: number,
): Mat4 {
  const f = 1 / Math.tan(fovYRad * 0.5);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far * nf;
  out[11] = -1;
  out[14] = far * near * nf;
  return out;
}

/** Orthographic projection with WebGPU Z in `[0, 1]`. */
export function mat4Ortho(
  out: Mat4,
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
): Mat4 {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = near * nf;
  out[15] = 1;
  return out;
}

/** Right-handed look-at view matrix. */
export function mat4LookAt(out: Mat4, eye: VecLike, target: VecLike, up: VecLike): Mat4 {
  let zx = eye[0]! - target[0]!;
  let zy = eye[1]! - target[1]!;
  let zz = eye[2]! - target[2]!;
  let len = Math.hypot(zx, zy, zz);
  if (len === 0) {
    zz = 1;
  } else {
    zx /= len;
    zy /= len;
    zz /= len;
  }

  let xx = up[1]! * zz - up[2]! * zy;
  let xy = up[2]! * zx - up[0]! * zz;
  let xz = up[0]! * zy - up[1]! * zx;
  len = Math.hypot(xx, xy, xz);
  if (len > 0) {
    xx /= len;
    xy /= len;
    xz /= len;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eye[0]! + xy * eye[1]! + xz * eye[2]!);
  out[13] = -(yx * eye[0]! + yy * eye[1]! + yz * eye[2]!);
  out[14] = -(zx * eye[0]! + zy * eye[1]! + zz * eye[2]!);
  out[15] = 1;
  return out;
}

/** Preallocated module-level scratch buffers for hot-path math. */
export const MathScratch = {
  vec2A: vec2(),
  vec2B: vec2(),
  vec3A: vec3(),
  vec3B: vec3(),
  vec3C: vec3(),
  mat4A: mat4(),
  mat4B: mat4(),
} as const;
