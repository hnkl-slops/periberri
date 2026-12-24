/**
 * Unified WebGPU (WGSL) shaders shared across Native (`wgpu` + `naga`) and Web (`navigator.gpu`).
 */

/** Instanced 2D sprite batching shader (position, size, rotation, anchor, shear, UV rect, tint). */
export const SPRITE_BATCH_WGSL = /* wgsl */ `
struct ViewportUniforms {
  viewProj: mat4x4<f32>,
  screenSize: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uView: ViewportUniforms;
@group(0) @binding(1) var uTex: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

struct InstanceInput {
  @location(0) posSize: vec4<f32>,      // x, y, width, height
  @location(1) rotAnchorShear: vec4<f32>, // rotation, anchorX, anchorY, shearX
  @location(2) uvRect: vec4<f32>,       // u0, v0, u1, v1
  @location(3) tint: vec4<f32>,         // r, g, b, a
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) tint: vec4<f32>,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  inst: InstanceInput,
) -> VertexOutput {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vertexIndex];
  var local = (corner - inst.rotAnchorShear.yz) * inst.posSize.zw;
  local.x += (0.5 - corner.y) * inst.posSize.w * inst.rotAnchorShear.w;

  let c = cos(inst.rotAnchorShear.x);
  let s = sin(inst.rotAnchorShear.x);
  let rotated = vec2<f32>(
    local.x * c - local.y * s,
    local.x * s + local.y * c,
  );
  let worldPos = inst.posSize.xy + rotated;

  var out: VertexOutput;
  out.clipPos = uView.viewProj * vec4<f32>(worldPos, 0.0, 1.0);
  out.uv = mix(inst.uvRect.xy, inst.uvRect.zw, corner);
  out.tint = inst.tint;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let texColor = textureSample(uTex, uSampler, in.uv);
  return texColor * in.tint;
}
`;

/** Chunked instanced 2D tilemap shader. */
export const TILEMAP_WGSL = /* wgsl */ `
struct TilemapUniforms {
  viewProj: mat4x4<f32>,
  atlasParams: vec4<f32>, // tileW, tileH, invAtlasCols, invAtlasRows
};

@group(0) @binding(0) var<uniform> uTile: TilemapUniforms;
@group(0) @binding(1) var uAtlas: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

struct TileInstance {
  @location(0) worldOrigin: vec2<f32>,
  @location(1) uvOrigin: vec2<f32>,
  @location(2) uvSize: vec2<f32>,
  @location(3) tint: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) tint: vec4<f32>,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  tile: TileInstance,
) -> VertexOutput {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vertexIndex];
  let worldPos = tile.worldOrigin + corner * uTile.atlasParams.xy;
  var out: VertexOutput;
  out.clipPos = uTile.viewProj * vec4<f32>(worldPos, 0.0, 1.0);
  out.uv = tile.uvOrigin + corner * tile.uvSize;
  out.tint = tile.tint;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  return textureSample(uAtlas, uSampler, in.uv) * in.tint;
}
`;

/** 9-Slice UI shader preserving unstretched corner insets. */
export const NINE_SLICE_WGSL = /* wgsl */ `
struct ViewportUniforms {
  viewProj: mat4x4<f32>,
  screenSize: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uView: ViewportUniforms;
@group(0) @binding(1) var uTex: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

struct SliceInstance {
  @location(0) posSize: vec4<f32>, // x, y, w, h
  @location(1) uvRect: vec4<f32>,  // u0, v0, u1, v1
  @location(2) tint: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) tint: vec4<f32>,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  inst: SliceInstance,
) -> VertexOutput {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vertexIndex];
  let worldPos = inst.posSize.xy + corner * inst.posSize.zw;
  var out: VertexOutput;
  out.clipPos = uView.viewProj * vec4<f32>(worldPos, 0.0, 1.0);
  out.uv = mix(inst.uvRect.xy, inst.uvRect.zw, corner);
  out.tint = inst.tint;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  return textureSample(uTex, uSampler, in.uv) * in.tint;
}
`;

/**
 * MSDF / SDF text & inline icon shader (supports screen-space 2D and 3D world-space,
 * vertical-rl rotation, Western italic shear, outline, and full-color inline icon glyphs).
 */
export const MSDF_TEXT_WGSL = /* wgsl */ `
struct TextUniforms {
  viewProj: mat4x4<f32>,
  pxRangeOutline: vec4<f32>, // pxRange, outlineWidth, outlineAlpha, reserved
  outlineColor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uText: TextUniforms;
@group(0) @binding(1) var uAtlas: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

struct GlyphInstance {
  @location(0) posSize: vec4<f32>,       // x, y, width, height
  @location(1) uvRect: vec4<f32>,        // u0, v0, u1, v1
  @location(2) color: vec4<f32>,         // r, g, b, a
  @location(3) rotShearFlags: vec4<f32>, // rotationRad, italicShear, isIcon, depthZ
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
  @location(2) isIcon: f32,
};

fn median3(r: f32, g: f32, b: f32) -> f32 {
  return max(min(r, g), min(max(r, g), b));
}

@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  glyph: GlyphInstance,
) -> VertexOutput {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vertexIndex];
  let center = glyph.posSize.xy + glyph.posSize.zw * 0.5;
  var local = (corner - vec2<f32>(0.5, 0.5)) * glyph.posSize.zw;
  local.x += (0.5 - corner.y) * glyph.posSize.w * glyph.rotShearFlags.y;

  let c = cos(glyph.rotShearFlags.x);
  let s = sin(glyph.rotShearFlags.x);
  let rotated = vec2<f32>(
    local.x * c - local.y * s,
    local.x * s + local.y * c,
  );
  let worldPos = center + rotated;

  var out: VertexOutput;
  out.clipPos = uText.viewProj * vec4<f32>(worldPos, glyph.rotShearFlags.w, 1.0);
  out.uv = mix(glyph.uvRect.xy, glyph.uvRect.zw, corner);
  out.color = glyph.color;
  out.isIcon = glyph.rotShearFlags.z;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let sampleColor = textureSample(uAtlas, uSampler, in.uv);
  if (in.isIcon > 0.5) {
    return sampleColor * in.color;
  }
  let sd = median3(sampleColor.r, sampleColor.g, sampleColor.b);
  let screenPxDistance = uText.pxRangeOutline.x * (sd - 0.5);
  let opacity = clamp(screenPxDistance + 0.5, 0.0, 1.0);
  let outlineWidth = uText.pxRangeOutline.y;
  if (outlineWidth > 0.0) {
    let outlineAlpha = clamp(screenPxDistance + outlineWidth + 0.5, 0.0, 1.0);
    let rgb = mix(uText.outlineColor.rgb, in.color.rgb, opacity);
    return vec4<f32>(rgb, outlineAlpha * in.color.a);
  }
  return vec4<f32>(in.color.rgb, opacity * in.color.a);
}
`;

/**
 * Offscreen staging composition & PostFX shader:
 * - Universal rule-image wipe transition & crossfade between front and back offscreen buffers
 * - Screen shake offset
 * - Color grading (sepia, monochrome, RGBA tint)
 * - 9-tap separable/box blur
 */
export const TRANSITION_POST_WGSL = /* wgsl */ `
struct PostFxUniforms {
  params0: vec4<f32>, // transitionType (0=none, 1=crossfade, 2=rule), progress, softness, blurRadius
  params1: vec4<f32>, // shakeX, shakeY, sepia, monochrome
  tint: vec4<f32>,    // r, g, b, a
  texelSize: vec4<f32>, // 1/w, 1/h, w, h
};

@group(0) @binding(0) var<uniform> uPost: PostFxUniforms;
@group(0) @binding(1) var uFrontTex: texture_2d<f32>;
@group(0) @binding(2) var uBackTex: texture_2d<f32>;
@group(0) @binding(3) var uRuleTex: texture_2d<f32>;
@group(0) @binding(4) var uSampler: sampler;

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let pos = positions[vertexIndex];
  var out: VertexOutput;
  out.clipPos = vec4<f32>(pos, 0.0, 1.0);
  out.uv = vec2<f32>(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  return out;
}

fn sampleBlurred(tex: texture_2d<f32>, uv: vec2<f32>, radius: f32) -> vec4<f32> {
  if (radius <= 0.001) {
    return textureSample(tex, uSampler, uv);
  }
  let stepUv = uPost.texelSize.xy * radius;
  var acc = textureSample(tex, uSampler, uv) * 0.25;
  acc += textureSample(tex, uSampler, uv + vec2<f32>( stepUv.x,  0.0)) * 0.125;
  acc += textureSample(tex, uSampler, uv + vec2<f32>(-stepUv.x,  0.0)) * 0.125;
  acc += textureSample(tex, uSampler, uv + vec2<f32>( 0.0,  stepUv.y)) * 0.125;
  acc += textureSample(tex, uSampler, uv + vec2<f32>( 0.0, -stepUv.y)) * 0.125;
  acc += textureSample(tex, uSampler, uv + vec2<f32>( stepUv.x,  stepUv.y)) * 0.0625;
  acc += textureSample(tex, uSampler, uv + vec2<f32>(-stepUv.x,  stepUv.y)) * 0.0625;
  acc += textureSample(tex, uSampler, uv + vec2<f32>( stepUv.x, -stepUv.y)) * 0.0625;
  acc += textureSample(tex, uSampler, uv + vec2<f32>(-stepUv.x, -stepUv.y)) * 0.0625;
  return acc;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let shakenUv = clamp(in.uv + uPost.params1.xy * uPost.texelSize.xy, vec2<f32>(0.0), vec2<f32>(1.0));
  let blurRadius = uPost.params0.w;
  let frontColor = sampleBlurred(uFrontTex, shakenUv, blurRadius);
  let backColor = sampleBlurred(uBackTex, shakenUv, blurRadius);

  let mode = uPost.params0.x;
  let progress = clamp(uPost.params0.y, 0.0, 1.0);
  var color = frontColor;

  if (mode > 1.5) {
    // Universal rule-image wipe
    let ruleLuma = textureSample(uRuleTex, uSampler, in.uv).r;
    let softness = max(uPost.params0.z, 0.001);
    let edge = progress * (1.0 + softness);
    let blend = 1.0 - smoothstep(edge - softness, edge, ruleLuma);
    color = mix(frontColor, backColor, blend);
  } else if (mode > 0.5) {
    // Crossfade
    color = mix(frontColor, backColor, progress);
  }

  let luma = dot(color.rgb, vec3<f32>(0.299, 0.587, 0.114));
  let mono = vec3<f32>(luma, luma, luma);
  color = vec4<f32>(mix(color.rgb, mono, clamp(uPost.params1.w, 0.0, 1.0)), color.a);

  let sepiaRgb = vec3<f32>(
    dot(color.rgb, vec3<f32>(0.393, 0.769, 0.189)),
    dot(color.rgb, vec3<f32>(0.349, 0.686, 0.168)),
    dot(color.rgb, vec3<f32>(0.272, 0.534, 0.131)),
  );
  color = vec4<f32>(mix(color.rgb, sepiaRgb, clamp(uPost.params1.z, 0.0, 1.0)), color.a);

  return color * uPost.tint;
}
`;

/**
 * Shared Hybrid AO WGSL fragment snippet + full stage shader:
 * Static baked r8unorm AO atlas + analytic 3-step SDF contact occlusion for
 * up to 16 nearest capsules and 8 moving boxes (doors / lift cars).
 * The including shader declares `var<uniform> uAo: HybridAoUniforms`.
 */
export const HYBRID_AO_WGSL = /* wgsl */ `
const MAX_AO_CAPSULES: u32 = 16u;
const MAX_AO_BOXES: u32 = 8u;
const AO_BODY_REACH: f32 = 0.6;
const AO_CONTACT_STEPS: i32 = 3;
const AO_CONTACT_STRENGTH: f32 = 0.6;

struct HybridAoUniforms {
  counts: vec4<u32>, // x = capsuleCount, y = boxCount
  capsuleA: array<vec4<f32>, 16>, // xyz = point A, w = radius
  capsuleB: array<vec4<f32>, 16>, // xyz = point B
  boxMin: array<vec4<f32>, 8>,    // xyz = min corner, w = reach
  boxMax: array<vec4<f32>, 8>,    // xyz = max corner
};

fn aoCapsuleDistance(p: vec3<f32>, a: vec4<f32>, b: vec3<f32>) -> f32 {
  let pa = p - a.xyz;
  let ba = b - a.xyz;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - a.w;
}

fn aoBoxDistance(p: vec3<f32>, low: vec3<f32>, high: vec3<f32>) -> f32 {
  let center = (low + high) * 0.5;
  let extent = (high - low) * 0.5;
  let q = abs(p - center) - extent;
  return length(max(q, vec3<f32>(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

// Reads the includer's uAo binding directly: passing the struct by value copies it for every fragment
fn aoContact(p: vec3<f32>, n: vec3<f32>) -> f32 {
  var light = 1.0;
  let capCount = min(uAo.counts.x, MAX_AO_CAPSULES);
  for (var i: u32 = 0u; i < capCount; i = i + 1u) {
    let a = uAo.capsuleA[i];
    let b = uAo.capsuleB[i].xyz;
    if (aoCapsuleDistance(p, a, b) > AO_BODY_REACH * 2.0) {
      continue;
    }
    var occlusion = 0.0;
    for (var k: i32 = 1; k <= AO_CONTACT_STEPS; k = k + 1) {
      let h = AO_BODY_REACH * f32(k) / f32(AO_CONTACT_STEPS);
      let q = p + n * h;
      occlusion += clamp((h - aoCapsuleDistance(q, a, b)) / h, 0.0, 1.0);
    }
    light *= 1.0 - AO_CONTACT_STRENGTH * occlusion / f32(AO_CONTACT_STEPS);
  }
  let boxCount = min(uAo.counts.y, MAX_AO_BOXES);
  for (var i: u32 = 0u; i < boxCount; i = i + 1u) {
    let low = uAo.boxMin[i].xyz;
    let high = uAo.boxMax[i].xyz;
    let reach = uAo.boxMin[i].w;
    if (aoBoxDistance(p, low, high) > reach * 2.0) {
      continue;
    }
    var occlusion = 0.0;
    for (var k: i32 = 1; k <= AO_CONTACT_STEPS; k = k + 1) {
      let h = reach * f32(k) / f32(AO_CONTACT_STEPS);
      let q = p + n * h;
      occlusion += clamp((h - aoBoxDistance(q, low, high)) / h, 0.0, 1.0);
    }
    light *= 1.0 - AO_CONTACT_STRENGTH * occlusion / f32(AO_CONTACT_STEPS);
  }
  return light;
}
`;

/** 3D Level / Terrain / Glazing mesh shader integrated with Hybrid AO. */
export const MESH_3D_WGSL = /* wgsl */ `
${HYBRID_AO_WGSL}

struct Scene3DUniforms {
  viewProj: mat4x4<f32>,
  sunDirAndAmbient: vec4<f32>, // xyz = normalized sun dir, w = ambient
  cameraPos: vec4<f32>,
  fogColorAndNear: vec4<f32>,  // rgb = fog color, w = fogNear
  fogParams: vec4<f32>,        // x = fogFar (0 = disabled), y = skyTintStrength
};

struct MeshObjectUniforms {
  model: mat4x4<f32>,
  baseColor: vec4<f32>,
  flags: vec4<f32>, // x = useAoAtlas, y = panelGridScale, z = roughness, w = fresnelGlint
};

@group(0) @binding(0) var<uniform> uScene: Scene3DUniforms;
@group(0) @binding(1) var<uniform> uAo: HybridAoUniforms;
@group(0) @binding(2) var uAoAtlas: texture_2d<f32>;
@group(0) @binding(3) var uAoSampler: sampler;
@group(1) @binding(0) var<uniform> uObj: MeshObjectUniforms;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) aoUv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) aoUv: vec2<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  let worldPos = (uObj.model * vec4<f32>(in.position, 1.0)).xyz;
  let worldNormal = normalize((uObj.model * vec4<f32>(in.normal, 0.0)).xyz);
  var out: VertexOutput;
  out.clipPos = uScene.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.uv = in.uv;
  out.aoUv = in.aoUv;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  // Unlit sky-dome mode when panelGridScale < -0.5: smooth daylight sky gradient from horizon to zenith
  if (uObj.flags.y < -0.5) {
    let dir = normalize(in.worldPos - uScene.cameraPos.xyz);
    let up = clamp(dir.y, 0.0, 1.0);
    let horizon = vec3<f32>(0.835, 0.902, 0.957);
    let middle = vec3<f32>(0.680, 0.835, 0.968);
    let zenith = vec3<f32>(0.455, 0.718, 0.955);
    let skyCol = select(
      mix(middle, zenith, smoothstep(0.28, 0.95, up)),
      mix(horizon, middle, smoothstep(0.0, 0.28, up)),
      up < 0.28
    );
    return vec4<f32>(skyCol, 1.0);
  }

  let n = normalize(in.worldNormal);
  let sunDir = normalize(uScene.sunDirAndAmbient.xyz);
  let ndl = max(dot(n, sunDir), 0.0);
  // Crisp sunlit architectural daylight: sunlit roofs/walls reach full clean brightness while shaded walls keep cool sky fill
  let skyFill = 0.64 + 0.10 * n.y + 0.03 * n.x;
  let directLight = clamp(skyFill + 0.42 * ndl, 0.58, 1.06);
  let sampledAo = textureSample(uAoAtlas, uAoSampler, in.aoUv).r;
  let staticAo = select(1.0, sampledAo, uObj.flags.x > 0.5);
  let contactAo = aoContact(in.worldPos, n);

  var baseRgb = uObj.baseColor.rgb;
  var alpha = uObj.baseColor.a;

  // World-space metric cladding panel seam shading (panelGridScale > 0, in metres)
  let gridScale = uObj.flags.y;
  if (gridScale > 0.01) {
    let an = abs(n);
    var planeUv = in.worldPos.xz;
    if (an.x > an.y && an.x > an.z) {
      planeUv = in.worldPos.zy;
    } else if (an.z >= an.y && an.z >= an.x) {
      planeUv = in.worldPos.xy;
    }
    let cell = fract(planeUv / gridScale);
    let edge = min(min(cell.x, 1.0 - cell.x), min(cell.y, 1.0 - cell.y));
    let seamWidth = clamp(0.016 / max(gridScale, 0.8), 0.004, 0.022);
    let seam = smoothstep(0.0, seamWidth, edge);
    baseRgb *= mix(0.935, 1.0, seam);
  }

  var lit = clamp(baseRgb * directLight * staticAo * contactAo, vec3<f32>(0.0), vec3<f32>(1.0));
  // Subtle cool sky tint in shadowed faces so white walls read cleanly against sunlit planes
  let shadowShare = 1.0 - smoothstep(0.0, 0.35, ndl);
  lit = mix(lit, lit * vec3<f32>(0.95, 0.98, 1.03), shadowShare * 0.45);

  // Glancing-angle Fresnel glass sheen + subtle edge highlight (fresnelGlint > 0)
  let glintStrength = uObj.flags.w;
  if (glintStrength > 0.001) {
    let viewVec = uScene.cameraPos.xyz - in.worldPos;
    let viewDist = max(length(viewVec), 1e-4);
    let viewDir = viewVec / viewDist;
    let glint = pow(1.0 - clamp(abs(dot(n, viewDir)), 0.0, 1.0), 4.0) * glintStrength;
    lit = clamp(lit + vec3<f32>(glint), vec3<f32>(0.0), vec3<f32>(1.0));
    alpha = min(1.0, alpha + glint);
  }

  // Linear distance fog toward horizon (fogParams.x = fogFar > 0)
  let fogFar = uScene.fogParams.x;
  if (fogFar > 0.0) {
    let fogNear = uScene.fogColorAndNear.w;
    let dist = length(in.worldPos - uScene.cameraPos.xyz);
    let fogFactor = clamp((dist - fogNear) / max(fogFar - fogNear, 1.0), 0.0, 1.0);
    lit = mix(lit, uScene.fogColorAndNear.rgb, fogFactor);
  }

  // Canvas uses premultiplied alpha mode in WebGPU: premultiply translucent outputs cleanly
  if (alpha < 0.999) {
    return vec4<f32>(lit * alpha, alpha);
  }
  return vec4<f32>(lit, 1.0);
}
`;

/**
 * Instanced Skinning + Morph Targets + Toon Outline.
 * Reads all instances' bone matrices and morph weights from `storage<read>` buffers
 * indexed by `@builtin(instance_index)` -> `batchSlot` for 1-draw-call crowd rendering.
 */
export const SKINNED_MESH_WGSL = /* wgsl */ `
struct SkinnedCameraUniforms {
  viewProj: mat4x4<f32>,
  sunDirAndRim: vec4<f32>,
  counts: vec4<u32>, // x = bonesPerInstance, y = morphTargetCount, z = vertexCount, w = outlineEnabled
};

struct SkinnedInstanceRecord {
  worldMatrix: mat4x4<f32>,
  outlineColor: vec4<f32>,
  meta: vec4<u32>, // x = batchSlot, y = outlineWidthBits (f32 bitcast), z = flags, w = pad
};

@group(0) @binding(0) var<uniform> uCam: SkinnedCameraUniforms;
@group(0) @binding(1) var<storage, read> uInstances: array<SkinnedInstanceRecord>;
@group(0) @binding(2) var<storage, read> uBoneMatrices: array<mat4x4<f32>>;
@group(0) @binding(3) var<storage, read> uMorphWeights: array<f32>;
@group(0) @binding(4) var<storage, read> uMorphDeltas: array<vec4<f32>>;

struct VertexInput {
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instanceIndex: u32,
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) joints: vec4<u32>,
  @location(4) weights: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) outlineColor: vec4<f32>,
};

fn evalSkinnedPositionAndNormal(
  in: VertexInput,
  batchSlot: u32,
  worldMatrix: mat4x4<f32>,
) -> array<vec3<f32>, 2> {
  var pos = in.position;
  let morphCount = uCam.counts.y;
  let vertCount = uCam.counts.z;
  let morphWeightBase = batchSlot * morphCount;
  for (var m: u32 = 0u; m < morphCount; m = m + 1u) {
    let w = uMorphWeights[morphWeightBase + m];
    if (abs(w) > 1e-5) {
      let delta = uMorphDeltas[m * vertCount + in.vertexIndex].xyz;
      pos += delta * w;
    }
  }

  let boneBase = batchSlot * uCam.counts.x;
  let skinMat =
    uBoneMatrices[boneBase + in.joints.x] * in.weights.x +
    uBoneMatrices[boneBase + in.joints.y] * in.weights.y +
    uBoneMatrices[boneBase + in.joints.z] * in.weights.z +
    uBoneMatrices[boneBase + in.joints.w] * in.weights.w;

  let skinnedLocalPos = (skinMat * vec4<f32>(pos, 1.0)).xyz;
  let skinnedLocalNormal = normalize((skinMat * vec4<f32>(in.normal, 0.0)).xyz);
  let worldPos = (worldMatrix * vec4<f32>(skinnedLocalPos, 1.0)).xyz;
  let worldNormal = normalize((worldMatrix * vec4<f32>(skinnedLocalNormal, 0.0)).xyz);
  return array<vec3<f32>, 2>(worldPos, worldNormal);
}

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  let inst = uInstances[in.instanceIndex];
  let batchSlot = inst.meta.x;
  let skinned = evalSkinnedPositionAndNormal(in, batchSlot, inst.worldMatrix);
  var out: VertexOutput;
  out.clipPos = uCam.viewProj * vec4<f32>(skinned[0], 1.0);
  out.worldNormal = skinned[1];
  out.uv = in.uv;
  out.outlineColor = inst.outlineColor;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(in.worldNormal);
  let sunDir = normalize(uCam.sunDirAndRim.xyz);
  let ndl = dot(n, sunDir);
  let toonStep = smoothstep(-0.05, 0.08, ndl);
  let shade = mix(0.45, 1.0, toonStep);
  return vec4<f32>(vec3<f32>(shade), 1.0);
}

@vertex
fn vs_outline(in: VertexInput) -> VertexOutput {
  let inst = uInstances[in.instanceIndex];
  let batchSlot = inst.meta.x;
  let outlineWidth = bitcast<f32>(inst.meta.y);
  let skinned = evalSkinnedPositionAndNormal(in, batchSlot, inst.worldMatrix);
  let extruded = skinned[0] + skinned[1] * outlineWidth;
  var out: VertexOutput;
  out.clipPos = uCam.viewProj * vec4<f32>(extruded, 1.0);
  out.worldNormal = skinned[1];
  out.uv = in.uv;
  out.outlineColor = inst.outlineColor;
  return out;
}

@fragment
fn fs_outline(in: VertexOutput) -> @location(0) vec4<f32> {
  return in.outlineColor;
}
`;

/**
 * Shader of the retained `Scene3D` graph: sky dome, line segments, and one lit/unlit mesh shader
 * shared by static, instanced, skinned, sprite and outline draws.
 */
export const SCENE_3D_WGSL = /* wgsl */ `
${HYBRID_AO_WGSL}

const MAX_POINT_LIGHTS: u32 = 8u;

const KIND_LIT: u32 = 0u;
const KIND_UNLIT: u32 = 1u;
const KIND_GLASS: u32 = 2u;

const FLAG_VERTEX_COLORS: u32 = 1u;
const FLAG_DOUBLE_SIDE: u32 = 2u;
const FLAG_TOON_STEPS: u32 = 4u;
const FLAG_USE_AO: u32 = 8u;
const FLAG_SIZE_ATTENUATION: u32 = 16u;
const FLAG_BILLBOARD: u32 = 32u;
const FLAG_FOG: u32 = 64u;
const FLAG_OVERLAY: u32 = 128u;

struct SceneUniforms {
  view: mat4x4<f32>,
  proj: mat4x4<f32>,      // clip z in 0..w
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,      // xyz = normalized direction, w = intensity
  sunColor: vec4<f32>,    // rgb, w = ambient intensity
  skyColor: vec4<f32>,
  groundColor: vec4<f32>,
  fogColor: vec4<f32>,
  fogRange: vec4<f32>,    // x = near, y = far
  lightCount: vec4<u32>,  // x = point light count
  lightPosReach: array<vec4<f32>, MAX_POINT_LIGHTS>,
  lightColorIntensity: array<vec4<f32>, MAX_POINT_LIGHTS>,
};

struct DrawUniforms {
  model: mat4x4<f32>,
  color: vec4<f32>,        // rgb, a = opacity
  emissive: vec4<f32>,     // rgb * intensity, w = alpha test threshold
  surface: vec4<f32>,      // x = roughness, y = metalness, z = sprite rotation, w = outline width
  glint: vec4<f32>,        // x = strength, y = opacity, z = sharpness
  uvTransform: vec4<f32>,  // xy = repeat, zw = offset
  overlayColor: vec4<f32>,
  overlaySize: vec4<f32>,
  outlineColor: vec4<f32>,
  mode: vec4<u32>,         // x = KIND_*, y = FLAG_* bits, z = first matrix of the first body, w = matrices of a body
};

struct SkyUniforms {
  zenith: vec4<f32>,       // w = height where the middle colour sits
  middle: vec4<f32>,       // w = cloud cover
  horizon: vec4<f32>,      // w = time in seconds
  cloud: vec4<f32>,        // w = 1 draws the sun disc
  cloudShade: vec4<f32>,   // w = dome radius
  sunDir: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uScene: SceneUniforms;
@group(0) @binding(1) var<uniform> uAo: HybridAoUniforms;
@group(0) @binding(2) var uAoAtlas: texture_2d<f32>;
@group(0) @binding(3) var uAoSampler: sampler;

// Both are the same per-draw binding; the sky pipeline reads it as SkyUniforms.
@group(1) @binding(0) var<uniform> uDraw: DrawUniforms;
@group(1) @binding(0) var<uniform> uSky: SkyUniforms;

@group(2) @binding(0) var uMap: texture_2d<f32>;
@group(2) @binding(1) var uMapSampler: sampler;
@group(2) @binding(2) var uAlphaMap: texture_2d<f32>;
@group(2) @binding(3) var uAlphaMapSampler: sampler;
@group(2) @binding(4) var uOverlayMap: texture_2d<f32>;
@group(2) @binding(5) var uOverlayMapSampler: sampler;

// For each body the matrix that places it in the world, and then its bones.
@group(3) @binding(0) var<storage, read> uBones: array<mat4x4<f32>>;

fn hasFlag(flag: u32) -> bool {
  return (uDraw.mode.y & flag) != 0u;
}

fn applyFog(rgb: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  if (!hasFlag(FLAG_FOG)) {
    return rgb;
  }
  let dist = length(worldPos - uScene.cameraPos.xyz);
  let span = max(uScene.fogRange.y - uScene.fogRange.x, 1e-4);
  return mix(rgb, uScene.fogColor.rgb, clamp((dist - uScene.fogRange.x) / span, 0.0, 1.0));
}

// --- Sky dome ---------------------------------------------------------------

struct SkyVertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldDir: vec3<f32>,
};

@vertex
fn vs_sky(@location(0) position: vec3<f32>) -> SkyVertexOutput {
  var out: SkyVertexOutput;
  out.worldDir = position * uSky.cloudShade.w;
  // w = 0 drops the view translation, so the dome stays centred on the camera
  let viewPos = (uScene.view * vec4<f32>(out.worldDir, 0.0)).xyz;
  out.clipPos = (uScene.proj * vec4<f32>(viewPos, 1.0)).xyww;
  return out;
}

fn skyHash(p: vec2<f32>) -> f32 {
  var q = fract(p.xyx * vec3<f32>(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn skyNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skyHash(i), skyHash(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(skyHash(i + vec2<f32>(0.0, 1.0)), skyHash(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

fn skyFbm(start: vec2<f32>) -> f32 {
  var p = start;
  var sum = 0.0;
  var amp = 0.5;
  for (var i = 0; i < 5; i++) {
    sum += skyNoise(p) * amp;
    p *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

@fragment
fn fs_sky(in: SkyVertexOutput) -> @location(0) vec4<f32> {
  let dir = normalize(in.worldDir);
  let up = clamp(dir.y, 0.0, 1.0);
  let mid = clamp(uSky.zenith.w, 0.02, 0.98);
  var colour = select(
    mix(uSky.middle.rgb, uSky.zenith.rgb, smoothstep(mid, 1.0, up)),
    mix(uSky.horizon.rgb, uSky.middle.rgb, smoothstep(0.0, mid, up)),
    up < mid,
  );

  if (uSky.cloud.w > 0.5) {
    let sunDot = max(dot(dir, normalize(uSky.sunDir.xyz)), 0.0);
    colour += vec3<f32>(1.0, 0.96, 0.88) * (pow(sunDot, 16.0) * 0.14 + pow(sunDot, 256.0) * 0.65);
  }

  let cloudCover = uSky.middle.w;
  if (dir.y > 0.02 && cloudCover > 0.001) {
    let time = uSky.horizon.w;
    let at = dir.xz / (dir.y + 0.12) * 1.6 + vec2<f32>(time * 0.004, time * 0.0015);
    let cover = smoothstep(1.0 - cloudCover, 1.0 - cloudCover + 0.1, skyFbm(at));
    let shade = smoothstep(0.35, 0.85, skyFbm(at * 1.7 + 4.0));
    let tone = mix(uSky.cloudShade.rgb, uSky.cloud.rgb, shade);
    colour = mix(colour, tone, cover * smoothstep(0.02, 0.18, dir.y));
  }
  return vec4<f32>(colour, 1.0);
}

// --- Line segments ----------------------------------------------------------

struct LineVertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
};

@vertex
fn vs_line(@location(0) position: vec3<f32>) -> LineVertexOutput {
  let worldPos = uDraw.model * vec4<f32>(position, 1.0);
  var out: LineVertexOutput;
  out.worldPos = worldPos.xyz;
  out.clipPos = uScene.proj * (uScene.view * worldPos);
  return out;
}

@fragment
fn fs_line(in: LineVertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(applyFog(uDraw.color.rgb, in.worldPos), uDraw.color.a);
}

// --- Meshes -----------------------------------------------------------------

struct MeshVertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) aoUv: vec2<f32>,
  @location(4) color: vec4<f32>,
};

struct InstanceInput {
  @location(5) matrix0: vec4<f32>,
  @location(6) matrix1: vec4<f32>,
  @location(7) matrix2: vec4<f32>,
  @location(8) matrix3: vec4<f32>,
  @location(9) color: vec4<f32>,
  @location(10) uvRect: vec4<f32>,
};

struct SkinInput {
  @location(5) joints: vec4<f32>,
  @location(6) weights: vec4<f32>,
};

struct MeshVertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) aoUv: vec2<f32>,
  @location(4) color: vec4<f32>,
};

fn meshUv(uv: vec2<f32>) -> vec2<f32> {
  return uv * uDraw.uvTransform.xy + uDraw.uvTransform.zw;
}

fn vertexColor(color: vec4<f32>) -> vec4<f32> {
  return select(vec4<f32>(1.0), color, hasFlag(FLAG_VERTEX_COLORS));
}

/** Transforms a mesh vertex to world space, pushing it along its normal for outline draws. */
fn placeVertex(
  world: mat4x4<f32>,
  position: vec3<f32>,
  normal: vec3<f32>,
  uv: vec2<f32>,
  aoUv: vec2<f32>,
  color: vec4<f32>,
) -> MeshVertexOutput {
  // The cofactor matrix keeps normals perpendicular under non-uniform scale
  let m0 = world[0].xyz;
  let m1 = world[1].xyz;
  let m2 = world[2].xyz;
  let scaled = mat3x3<f32>(cross(m1, m2), cross(m2, m0), cross(m0, m1)) * normal;
  let len = length(scaled);
  var worldNormal = vec3<f32>(0.0, 1.0, 0.0);
  if (len > 1e-8) {
    worldNormal = scaled / len;
  }

  var worldPos = world * vec4<f32>(position, 1.0);
  let outlineWidth = uDraw.surface.w;
  if (outlineWidth > 0.0) {
    let viewDepth = max(0.05, -(uScene.view * worldPos).z);
    let push = outlineWidth * viewDepth / max(0.01, uScene.proj[1][1]);
    worldPos = vec4<f32>(worldPos.xyz + worldNormal * push, worldPos.w);
  }

  var out: MeshVertexOutput;
  out.worldPos = worldPos.xyz;
  out.worldNormal = worldNormal;
  out.uv = meshUv(uv);
  out.aoUv = aoUv;
  out.color = color;
  out.clipPos = uScene.proj * (uScene.view * worldPos);
  return out;
}

/** Places a quad corner in view space, so the quad always faces the camera. */
fn placeBillboard(
  world: mat4x4<f32>,
  corner: vec2<f32>,
  rotation: f32,
  uv: vec2<f32>,
  aoUv: vec2<f32>,
  color: vec4<f32>,
) -> MeshVertexOutput {
  var viewPos = uScene.view * vec4<f32>(world[3].xyz, 1.0);
  var size = vec2<f32>(length(world[0].xyz), length(world[1].xyz));
  if (!hasFlag(FLAG_SIZE_ATTENUATION)) {
    size *= max(0.0001, -viewPos.z);
  }
  let p = corner * size;
  let c = cos(rotation);
  let s = sin(rotation);
  viewPos.x += c * p.x - s * p.y;
  viewPos.y += s * p.x + c * p.y;

  var out: MeshVertexOutput;
  out.worldPos = world[3].xyz;
  out.worldNormal = vec3<f32>(0.0, 1.0, 0.0);
  out.uv = meshUv(uv);
  out.aoUv = aoUv;
  out.color = color;
  out.clipPos = uScene.proj * viewPos;
  return out;
}

@vertex
fn vs_mesh(in: MeshVertexInput) -> MeshVertexOutput {
  let color = vertexColor(in.color);
  if (hasFlag(FLAG_BILLBOARD)) {
    return placeBillboard(uDraw.model, in.position.xy, uDraw.surface.z, in.uv, in.aoUv, color);
  }
  return placeVertex(uDraw.model, in.position, in.normal, in.uv, in.aoUv, color);
}

@vertex
fn vs_instanced(in: MeshVertexInput, inst: InstanceInput) -> MeshVertexOutput {
  let world = uDraw.model * mat4x4<f32>(inst.matrix0, inst.matrix1, inst.matrix2, inst.matrix3);
  let color = vertexColor(in.color) * inst.color;
  let uv = inst.uvRect.xy + in.uv * inst.uvRect.zw;
  if (hasFlag(FLAG_BILLBOARD)) {
    var rotation = 0.0;
    if (abs(inst.matrix0.x) + abs(inst.matrix0.y) > 1e-8) {
      rotation = atan2(inst.matrix0.y, inst.matrix0.x);
    }
    return placeBillboard(world, in.position.xy, rotation, uv, in.aoUv, color);
  }
  return placeVertex(world, in.position, in.normal, uv, in.aoUv, color);
}

@vertex
fn vs_skinned(in: MeshVertexInput, skin: SkinInput, @builtin(instance_index) instance: u32) -> MeshVertexOutput {
  let body = uDraw.mode.z + instance * uDraw.mode.w;
  let joints = vec4<u32>(skin.joints + 0.5) + body + 1u;
  let skinMat =
    uBones[joints.x] * skin.weights.x +
    uBones[joints.y] * skin.weights.y +
    uBones[joints.z] * skin.weights.z +
    uBones[joints.w] * skin.weights.w;
  return placeVertex(
    uBones[body],
    (skinMat * vec4<f32>(in.position, 1.0)).xyz,
    (skinMat * vec4<f32>(in.normal, 0.0)).xyz,
    in.uv,
    in.aoUv,
    vertexColor(in.color),
  );
}

@fragment
fn fs_outline() -> @location(0) vec4<f32> {
  return uDraw.outlineColor;
}

fn pointLighting(worldPos: vec3<f32>, n: vec3<f32>) -> vec3<f32> {
  var sum = vec3<f32>(0.0);
  for (var i = 0u; i < min(uScene.lightCount.x, MAX_POINT_LIGHTS); i++) {
    let posReach = uScene.lightPosReach[i];
    let light = uScene.lightColorIntensity[i];
    let toLight = posReach.xyz - worldPos;
    let dist = length(toLight);
    let reach = max(0.01, posReach.w);
    if (dist < reach) {
      let falloff = 1.0 - dist / reach;
      let facing = max(dot(n, toLight / max(dist, 1e-4)), 0.0);
      sum += light.rgb * (light.w * falloff * falloff * facing * 0.35);
    }
  }
  return sum;
}

@fragment
fn fs_mesh(in: MeshVertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  // Textures are sampled before any branch because implicit derivatives need uniform control flow
  let mapColor = textureSample(uMap, uMapSampler, in.uv);
  let alphaColor = textureSample(uAlphaMap, uAlphaMapSampler, in.uv);
  let overlayUv = in.worldPos.xz / max(uDraw.overlaySize.xy, vec2<f32>(1e-4)) + 0.5;
  let overlayMask = textureSample(uOverlayMap, uOverlayMapSampler, overlayUv).r;
  let staticAo = textureSample(uAoAtlas, uAoSampler, in.aoUv).r;

  var base = uDraw.color * in.color * mapColor;
  if (hasFlag(FLAG_OVERLAY)) {
    base = vec4<f32>(mix(base.rgb, uDraw.overlayColor.rgb, overlayMask), base.a);
  }
  base.a *= alphaColor.r * alphaColor.a;
  let alphaTest = uDraw.emissive.w;
  if (alphaTest > 0.0 && base.a < alphaTest) {
    discard;
  }

  let kind = uDraw.mode.x;
  if (kind == KIND_UNLIT) {
    return vec4<f32>(applyFog(base.rgb + uDraw.emissive.rgb, in.worldPos), base.a);
  }

  var n = vec3<f32>(0.0, 1.0, 0.0);
  if (length(in.worldNormal) > 1e-6) {
    n = normalize(in.worldNormal);
  }
  if (hasFlag(FLAG_DOUBLE_SIDE) && !frontFacing) {
    n = -n;
  }
  let toCamera = uScene.cameraPos.xyz - in.worldPos;
  let v = toCamera / max(length(toCamera), 1e-6);
  let l = uScene.sunDir.xyz;
  let ndl = max(dot(n, l), 0.0);
  let edge = 1.0 - clamp(abs(dot(n, v)), 0.0, 1.0);
  let sunIntensity = uScene.sunDir.w;
  let ambientIntensity = uScene.sunColor.w;

  var lighting: vec3<f32>;
  var sheen = vec3<f32>(0.0);
  if (hasFlag(FLAG_TOON_STEPS)) {
    let tone = select(0.55, 1.0, ndl > 0.15);
    lighting = (ambientIntensity * 0.55 + sunIntensity * 0.75) * tone *
      mix(vec3<f32>(1.0), uScene.sunColor.rgb, 0.35);
  } else {
    let hemisphere = mix(uScene.groundColor.rgb, uScene.skyColor.rgb, n.y * 0.5 + 0.5) * ambientIntensity;
    lighting = hemisphere + uScene.sunColor.rgb * (sunIntensity * ndl) + pointLighting(in.worldPos, n);

    let smoothness = clamp(1.0 - uDraw.surface.x, 0.0, 1.0);
    if (smoothness > 0.02) {
      let halfSum = l + v;
      let halfLen = length(halfSum);
      var h = n;
      if (halfLen > 1e-6) {
        h = halfSum / halfLen;
      }
      let shininess = mix(8.0, 96.0, smoothness);
      let spec = smoothness * (0.22 + 0.25 * uDraw.surface.y) * pow(max(dot(n, h), 0.0), shininess) * ndl;
      let skyReflect = smoothness * 0.12 * pow(edge, 3.0);
      sheen = uScene.sunColor.rgb * spec + uScene.skyColor.rgb * skyReflect;
    }
  }

  if (hasFlag(FLAG_USE_AO)) {
    let ao = staticAo * aoContact(in.worldPos, n);
    lighting *= ao;
    sheen *= ao;
  }

  var rgb = base.rgb * lighting + sheen + uDraw.emissive.rgb;
  if (kind == KIND_GLASS) {
    let glint = pow(edge, uDraw.glint.z);
    rgb += glint * uDraw.glint.x;
    base.a = min(1.0, base.a + glint * uDraw.glint.y);
  }
  return vec4<f32>(applyFog(rgb, in.worldPos), base.a);
}
`;
