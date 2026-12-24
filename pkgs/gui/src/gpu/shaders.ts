/**
 * WGSL for the GUI pipelines: SDF shapes on instanced quads, instanced fill triangles, and the
 * shaders games attach to boxes, which reuse the shape quads.
 */

import { GUI_SHADER_MAX_PARAMS } from '../types.ts';

const COMMON = /* wgsl */ `
struct Frame {
  viewport: vec2f,
  /** 1 when the target encodes linear colour to sRGB on write. */
  srgbTarget: f32,
  /** Corner and size of the part of the viewport that the target shows. */
  region: vec4f,
}

@group(0) @binding(0) var<uniform> frame: Frame;

fn toClip(screen: vec2f) -> vec4f {
  let at = (screen - frame.region.xy) / frame.region.zw;
  return vec4f(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}

fn sdRoundRect(p: vec2f, halfSize: vec2f, radius: f32) -> f32 {
  let r = min(radius, min(halfSize.x, halfSize.y));
  let q = abs(p) - halfSize + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

fn pixelSize(p: vec2f) -> f32 {
  return max(max(length(dpdx(p)), length(dpdy(p))), 1e-6);
}

fn clipCoverage(screen: vec2f, clip: vec4f, clipRadius: f32) -> f32 {
  let sd = sdRoundRect(screen - clip.xy, clip.zw, clipRadius);
  return clamp(0.5 - sd / pixelSize(screen), 0.0, 1.0);
}

/** Straight-alpha sRGB colour in, premultiplied colour in the target's encoding out. */
fn encode(color: vec4f) -> vec4f {
  let rgb = select(color.rgb, pow(max(color.rgb, vec3f(0.0)), vec3f(2.2)), frame.srgbTarget > 0.5);
  return vec4f(rgb * color.a, color.a);
}
`;

export const SHAPE_KIND = {
  solid: 0,
  image: 1,
  glyph: 2,
  gradient: 3,
  arc: 4,
  backdrop: 5,
  /** Painted by a game's `GuiShader` in a pipeline of its own. */
  shader: 6,
} as const;

/**
 * One direction of a separable Gaussian blur, drawn as a full-screen triangle. The taps reach three
 * standard deviations, and \`blur.step\` is a quarter of a standard deviation in UV units.
 */
/** A triangle that covers the whole target, for passes that touch every pixel. */
const FULLSCREEN_VERTEX = /* wgsl */ `
struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> Varyings {
  let corner = vec2f(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  var out: Varyings;
  out.position = vec4f(corner * 2.0 - vec2f(1.0), 0.0, 1.0);
  out.uv = vec2f(corner.x, 1.0 - corner.y);
  return out;
}
`;

export const BLUR_SHADER = /* wgsl */ `
${FULLSCREEN_VERTEX}

struct Blur {
  step: vec2f,
  unused: vec2f,
}

@group(0) @binding(0) var<uniform> blur: Blur;
@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var texSampler: sampler;

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var i = -12; i <= 12; i++) {
    let offset = f32(i);
    let weight = exp(-0.03125 * offset * offset);
    sum += textureSampleLevel(tex, texSampler, in.uv + blur.step * offset, 0.0) * weight;
    total += weight;
  }
  return sum / total;
}
`;

/** Places a shape instance's quad. Expects `COMMON` before it. */
const SHAPE_VERTEX = /* wgsl */ `
struct Instance {
  @location(0) basis: vec4f,
  @location(1) translateCenter: vec4f,
  @location(2) halfPadRadius: vec4f,
  @location(3) strokeBlurKind: vec4f,
  @location(4) paramsA: vec4f,
  @location(5) uvRect: vec4f,
  @location(6) color: vec4f,
  @location(7) clip: vec4f,
  @location(8) clipRadius: f32,
}

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) screen: vec2f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) halfRadiusStroke: vec4f,
  @location(4) @interpolate(flat) blurKind: vec2f,
  @location(5) @interpolate(flat) paramsA: vec4f,
  @location(6) @interpolate(flat) color: vec4f,
  @location(7) @interpolate(flat) clip: vec4f,
  @location(8) @interpolate(flat) clipRadius: f32,
  @location(9) @interpolate(flat) basis: vec4f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32, instance: Instance) -> Varyings {
  let corners = array(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vertexIndex];
  let halfSize = instance.halfPadRadius.xy;
  let local = corner * (halfSize + vec2f(instance.halfPadRadius.z));
  let point = instance.translateCenter.zw + local;
  let screen = vec2f(
    instance.basis.x * point.x + instance.basis.z * point.y,
    instance.basis.y * point.x + instance.basis.w * point.y,
  ) + instance.translateCenter.xy;

  var out: Varyings;
  out.position = toClip(screen);
  out.local = local;
  out.screen = screen;
  out.uv = mix(instance.uvRect.xy, instance.uvRect.zw, corner * 0.5 + vec2f(0.5));
  out.halfRadiusStroke = vec4f(halfSize, instance.halfPadRadius.w, instance.strokeBlurKind.x);
  out.blurKind = instance.strokeBlurKind.yz;
  out.paramsA = instance.paramsA;
  out.color = instance.color;
  out.clip = instance.clip;
  out.clipRadius = instance.clipRadius;
  out.basis = instance.basis;
  return out;
}
`;

export const SHAPE_SHADER = /* wgsl */ `
${COMMON}

@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var texSampler: sampler;

${SHAPE_VERTEX}

/** Distance to an arc stroke of half-aperture paramsA.y around the direction paramsA.x. */
fn sdArc(p: vec2f, radius: f32, halfWidth: f32, params: vec4f) -> f32 {
  let c = cos(params.x);
  let s = sin(params.x);
  // Rotated so the middle of the arc points along +y, then mirrored onto x >= 0.
  let q = vec2f(abs(p.x * s - p.y * c), p.x * c + p.y * s);
  let edge = vec2f(sin(params.y), cos(params.y));
  let ring = abs(length(q) - radius) - halfWidth;
  let beyond = q.x * edge.y - q.y * edge.x;
  if (params.z > 0.5) {
    return select(ring, length(q - edge * radius) - halfWidth, beyond > 0.0);
  }
  return max(ring, beyond);
}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let kind = i32(in.blurKind.y + 0.5);
  let halfSize = in.halfRadiusStroke.xy;
  let radius = in.halfRadiusStroke.z;
  let stroke = in.halfRadiusStroke.w;
  let blur = in.blurKind.x;
  let px = pixelSize(in.local);
  let sampled = textureSample(tex, texSampler, in.uv);
  let screenUv = in.screen / frame.viewport;
  let behind = textureSample(tex, texSampler, screenUv);

  var color = in.color;
  var coverage = 1.0;
  if (kind == ${SHAPE_KIND.image}) {
    color = in.color * sampled;
  } else if (kind == ${SHAPE_KIND.glyph}) {
    coverage = sampled.r;
  } else if (kind == ${SHAPE_KIND.arc}) {
    coverage = clamp(0.5 - sdArc(in.local, radius, stroke * 0.5, in.paramsA) / px, 0.0, 1.0);
  } else {
    var sd = sdRoundRect(in.local, halfSize, radius);
    if (stroke > 0.0) {
      sd = max(sd, -(sd + stroke));
    }
    if (blur > 0.0) {
      coverage = 1.0 - smoothstep(-blur, blur, sd);
    } else {
      coverage = clamp(0.5 - sd / px, 0.0, 1.0);
    }
    if (kind == ${SHAPE_KIND.gradient}) {
      let linearT = dot(in.local, in.paramsA.xy) * in.paramsA.z + 0.5;
      let radialT = length(in.local * in.paramsA.xy);
      let t = clamp(select(linearT, radialT, in.paramsA.w > 0.5), 0.0, 1.0);
      color = in.color * textureSampleLevel(tex, texSampler, vec2f(t, 0.5), 0.0);
    } else if (kind == ${SHAPE_KIND.backdrop}) {
      let luminance = dot(behind.rgb, vec3f(0.2126, 0.7152, 0.0722));
      let saturated = mix(vec3f(luminance), behind.rgb, in.paramsA.x);
      let contrasted = (saturated - vec3f(0.5)) * in.paramsA.y + vec3f(0.5);
      color = vec4f(clamp(contrasted, vec3f(0.0), vec3f(1.0)), in.color.a);
    }
  }

  color.a = color.a * coverage * clipCoverage(in.screen, in.clip, in.clipRadius);
  return encode(color);
}
`;

/**
 * The module of a `GuiShader`: the shape quad, the game's `code`, and a fragment stage around its
 * `shade`. A shape instance of kind `shader` carries the opacity in its colour alpha and the corner
 * radius in its radius. Its params are the pixel ratio, whether there is a backdrop, whether there is
 * a content, and how far past the box the shader paints. The rest of its colour tells where the
 * content's texture lies: the corner in the viewport, and the texels per layout unit.
 */
export function guiShaderModule(code: string): string {
  return /* wgsl */ `
${COMMON}

struct GuiShaderInput {
  position: vec2f,
  size: vec2f,
  pixelRatio: f32,
}

@group(1) @binding(0) var<uniform> guiParams: array<vec4f, ${GUI_SHADER_MAX_PARAMS}>;
@group(2) @binding(0) var guiBackdropTexture: texture_2d<f32>;
@group(2) @binding(1) var guiBackdropSampler: sampler;
@group(3) @binding(0) var guiContentTexture: texture_2d<f32>;
@group(3) @binding(1) var guiContentSampler: sampler;

/** Screen position of the box's corner, and the directions of its axes there. */
var<private> guiOrigin: vec2f;
var<private> guiBasis: vec4f;
var<private> guiSize: vec2f;
var<private> guiReach: f32;
var<private> guiHasBackdrop: f32;
var<private> guiHasContent: f32;
var<private> guiContentPlace: vec3f;

fn guiScreen(position: vec2f) -> vec2f {
  return guiOrigin + guiBasis.xy * position.x + guiBasis.zw * position.y;
}

fn guiBackdrop(position: vec2f) -> vec4f {
  let uv = guiScreen(position) / frame.viewport;
  return vec4f(textureSampleLevel(guiBackdropTexture, guiBackdropSampler, uv, 0.0).rgb, 1.0) * guiHasBackdrop;
}

fn guiContent(position: vec2f) -> vec4f {
  let texel = (guiScreen(position) - guiContentPlace.xy) * guiContentPlace.z;
  let uv = texel / vec2f(textureDimensions(guiContentTexture));
  let drawn = all(position >= vec2f(-guiReach)) && all(position <= guiSize + vec2f(guiReach))
    && all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
  return textureSampleLevel(guiContentTexture, guiContentSampler, uv, 0.0) * select(0.0, guiHasContent, drawn);
}

${SHAPE_VERTEX}

${code}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let halfSize = in.halfRadiusStroke.xy;
  let position = in.local + halfSize;
  guiBasis = in.basis;
  guiOrigin = in.screen - in.basis.xy * position.x - in.basis.zw * position.y;
  guiSize = halfSize * 2.0;
  guiHasBackdrop = in.paramsA.y;
  guiHasContent = in.paramsA.z;
  guiReach = in.paramsA.w;
  guiContentPlace = in.color.rgb;
  let shaded = shade(GuiShaderInput(position, guiSize, in.paramsA.x));
  let sd = sdRoundRect(in.local, halfSize + vec2f(guiReach), in.halfRadiusStroke.z);
  let coverage = clamp(0.5 - sd / pixelSize(in.local), 0.0, 1.0);
  var rgb = shaded.rgb;
  if (frame.srgbTarget > 0.5) {
    // The alpha is linear already, so only the colour without it is decoded.
    let alpha = select(1.0, shaded.a, shaded.a > 0.0);
    rgb = pow(max(rgb / alpha, vec3f(0.0)), vec3f(2.2)) * alpha;
  }
  return vec4f(rgb, shaded.a) * (in.color.a * coverage * clipCoverage(in.screen, in.clip, in.clipRadius));
}
`;
}

export const TRIANGLE_SHADER = /* wgsl */ `
${COMMON}

struct Instance {
  @location(0) p0: vec2f,
  @location(1) p1: vec2f,
  @location(2) p2: vec2f,
  @location(3) color: vec4f,
  @location(4) boundaryMask: f32,
  @location(5) clip: vec4f,
  @location(6) clipRadius: f32,
}

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) barycentric: vec3f,
  @location(1) screen: vec2f,
  @location(2) @interpolate(flat) color: vec4f,
  @location(3) @interpolate(flat) boundaryMask: u32,
  @location(4) @interpolate(flat) clip: vec4f,
  @location(5) @interpolate(flat) clipRadius: f32,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32, instance: Instance) -> Varyings {
  let positions = array(instance.p0, instance.p1, instance.p2);
  let barycentrics = array(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
  var out: Varyings;
  out.screen = positions[vertexIndex];
  out.position = toClip(out.screen);
  out.barycentric = barycentrics[vertexIndex];
  out.color = instance.color;
  out.boundaryMask = u32(instance.boundaryMask);
  out.clip = instance.clip;
  out.clipRadius = instance.clipRadius;
  return out;
}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let edgeWidth = max(fwidth(in.barycentric), vec3f(1e-6));
  var coverage = 1.0;
  if ((in.boundaryMask & 1u) != 0u) {
    coverage *= smoothstep(0.0, edgeWidth.x, in.barycentric.x);
  }
  if ((in.boundaryMask & 2u) != 0u) {
    coverage *= smoothstep(0.0, edgeWidth.y, in.barycentric.y);
  }
  if ((in.boundaryMask & 4u) != 0u) {
    coverage *= smoothstep(0.0, edgeWidth.z, in.barycentric.z);
  }
  var color = in.color;
  color.a = color.a * coverage * clipCoverage(in.screen, in.clip, in.clipRadius);
  return encode(color);
}
`;

export const PAINT_KIND = {
  solid: 0,
  image: 1,
  glyph: 2,
  linearGradient: 3,
  radialGradient: 4,
} as const;

/**
 * Triangles of a `GuiPainter`, each filled with one paint. \`map\` is an affine map from the
 * viewport: to texture coordinates for images and glyphs, and to the painter's own space for
 * gradients. Edges in \`boundaryMask\` fade out over the last pixel inside them.
 */
export const PAINT_SHADER = /* wgsl */ `
${COMMON}

@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(1) var texSampler: sampler;

struct Instance {
  @location(0) p0p1: vec4f,
  @location(1) p2MaskKind: vec4f,
  @location(2) color: vec4f,
  @location(3) mapLinear: vec4f,
  @location(4) mapOffsetGradientA: vec4f,
  @location(5) gradientB: vec4f,
  @location(6) clip: vec4f,
  @location(7) clipRadius: f32,
}

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) barycentric: vec3f,
  @location(1) screen: vec2f,
  @location(2) mapped: vec2f,
  @location(3) @interpolate(flat) maskKind: vec2f,
  @location(4) @interpolate(flat) color: vec4f,
  @location(5) @interpolate(flat) gradientA: vec4f,
  @location(6) @interpolate(flat) gradientB: vec2f,
  @location(7) @interpolate(flat) clip: vec4f,
  @location(8) @interpolate(flat) clipRadius: f32,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32, instance: Instance) -> Varyings {
  let positions = array(instance.p0p1.xy, instance.p0p1.zw, instance.p2MaskKind.xy);
  let barycentrics = array(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
  let screen = positions[vertexIndex];
  let m = instance.mapLinear;
  var out: Varyings;
  out.position = toClip(screen);
  out.barycentric = barycentrics[vertexIndex];
  out.screen = screen;
  out.mapped = vec2f(m.x * screen.x + m.z * screen.y, m.y * screen.x + m.w * screen.y) + instance.mapOffsetGradientA.xy;
  out.maskKind = instance.p2MaskKind.zw;
  out.color = instance.color;
  out.gradientA = vec4f(instance.mapOffsetGradientA.zw, instance.gradientB.xy);
  out.gradientB = instance.gradientB.zw;
  out.clip = instance.clip;
  out.clipRadius = instance.clipRadius;
  return out;
}

/** Coverage of a pixel whose centre lies \`b\` inside an edge, in barycentric units. */
fn edgeCoverage(b: f32) -> f32 {
  let perPixel = max(length(vec2f(dpdx(b), dpdy(b))), 1e-6);
  return clamp(b / perPixel + 0.5, 0.0, 1.0);
}

const NO_GRADIENT = -1.0e9;

/** Canvas 2D's two-circle radial gradient: the largest t whose circle passes through p. */
fn radialT(p: vec2f, a: vec4f, b: vec2f) -> f32 {
  let c0 = a.xy;
  let r0 = a.z;
  let cd = vec2f(a.w, b.x) - c0;
  let dr = b.y - r0;
  let pd = p - c0;
  let qa = dot(cd, cd) - dr * dr;
  let qb = dot(pd, cd) + r0 * dr;
  let qc = dot(pd, pd) - r0 * r0;
  if (abs(qa) < 1e-6) {
    if (abs(qb) < 1e-6) {
      return NO_GRADIENT;
    }
    let t = qc / (2.0 * qb);
    return select(NO_GRADIENT, t, r0 + t * dr >= 0.0);
  }
  let disc = qb * qb - qa * qc;
  if (disc < 0.0) {
    return NO_GRADIENT;
  }
  let root = sqrt(disc);
  let hi = max((qb + root) / qa, (qb - root) / qa);
  let lo = min((qb + root) / qa, (qb - root) / qa);
  if (r0 + hi * dr >= 0.0) {
    return hi;
  }
  return select(NO_GRADIENT, lo, r0 + lo * dr >= 0.0);
}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let edges = vec3f(edgeCoverage(in.barycentric.x), edgeCoverage(in.barycentric.y), edgeCoverage(in.barycentric.z));
  let sampled = textureSample(tex, texSampler, in.mapped);
  let mask = u32(in.maskKind.x + 0.5);
  let kind = i32(in.maskKind.y + 0.5);

  var coverage = clipCoverage(in.screen, in.clip, in.clipRadius);
  if ((mask & 1u) != 0u) {
    coverage *= edges.x;
  }
  if ((mask & 2u) != 0u) {
    coverage *= edges.y;
  }
  if ((mask & 4u) != 0u) {
    coverage *= edges.z;
  }

  var color = in.color;
  if (kind == ${PAINT_KIND.image}) {
    color = in.color * sampled;
  } else if (kind == ${PAINT_KIND.glyph}) {
    coverage *= sampled.r;
  } else if (kind == ${PAINT_KIND.linearGradient} || kind == ${PAINT_KIND.radialGradient}) {
    var t = 0.0;
    if (kind == ${PAINT_KIND.linearGradient}) {
      let d = in.gradientA.zw - in.gradientA.xy;
      t = dot(in.mapped - in.gradientA.xy, d) / max(dot(d, d), 1e-12);
    } else {
      t = radialT(in.mapped, in.gradientA, in.gradientB);
    }
    if (t == NO_GRADIENT) {
      coverage = 0.0;
    }
    color = in.color * textureSampleLevel(tex, texSampler, vec2f(clamp(t, 0.0, 1.0), 0.5), 0.0);
  }

  color.a = color.a * coverage;
  return encode(color);
}
`;

/** Writes transparent black. With blending off and a scissor rect, it clears part of a target. */
export const CLEAR_SHADER = /* wgsl */ `
${FULLSCREEN_VERTEX}

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  return vec4f(0.0);
}
`;

/**
 * Copies a premultiplied texture of the same size with its alpha divided out, so painted images
 * hold straight alpha like every other picture the GUI and \`Texture3D\` sample. A transparent
 * texel takes the colour of its visible neighbours, weighted by alpha, as \`createGpuImage\` does,
 * so linear filtering at the edges of the picture does not pull them toward black.
 */
export const UNPREMULTIPLY_SHADER = /* wgsl */ `
${FULLSCREEN_VERTEX}

@group(0) @binding(0) var tex: texture_2d<f32>;

@fragment
fn fragmentMain(in: Varyings) -> @location(0) vec4f {
  let at = vec2i(in.position.xy);
  let color = textureLoad(tex, at, 0);
  if (color.a > 0.0) {
    return vec4f(color.rgb / color.a, color.a);
  }
  let last = vec2i(textureDimensions(tex)) - vec2i(1);
  var sum = vec4f(0.0);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      sum += textureLoad(tex, clamp(at + vec2i(dx, dy), vec2i(0), last), 0);
    }
  }
  if (sum.a <= 0.0) {
    return vec4f(0.0);
  }
  // Premultiplied colours summed and divided by their alpha are the alpha-weighted mean colour.
  return vec4f(sum.rgb / sum.a, 0.0);
}
`;
