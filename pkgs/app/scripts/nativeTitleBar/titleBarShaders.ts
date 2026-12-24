import type { GuiFilter, GuiShader } from '@periberri/gui';

/** Standard deviation of the blur at the top edge, in layout units. */
const BLUR = 9;

/** The average color of the part `area` of the picture of the game, which is a corner and a size. */
const AVERAGE = /* wgsl */ `
fn averageColor(area: vec4f) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0; i < 96; i++) {
    let at = vec2f((f32(i / 4) + 0.5) / 24.0, (f32(i % 4) + 0.5) / 4.0);
    sum += guiBackdrop(area.xy + at * area.zw).rgb;
  }
  return sum / 96.0;
}
`;

/**
 * Tells whether the title bar is on a light color, the same for every pixel. Both shaders cover the bar from its corner.
 * `guiParams[0].x` is the opacity, and `guiParams[1]` the part of the picture that the color comes from.
 */
const IS_LIGHT = /* wgsl */ `
${AVERAGE}
fn isLight() -> bool {
  return dot(averageColor(guiParams[1]), vec3f(0.299, 0.587, 0.114)) > 0.5;
}
`;

const FADE = /* wgsl */ `
${IS_LIGHT}
fn shade(input: GuiShaderInput) -> vec4f {
  let up = clamp(1.0 - input.position.y / input.size.y, 0.0, 1.0);
  let strength = smoothstep(0.0, 1.0, up);
  // Points of a disc, the nearer ones closer together. Turning them for each pixel hides that they are few.
  let turn = fract(52.9829189 * fract(dot(floor(input.position * input.pixelRatio), vec2f(0.06711056, 0.00583715)))) * 6.2831853;
  var sum = vec3f(0.0);
  var total = 0.0;
  for (var i = 0; i < 40; i++) {
    let reach = sqrt((f32(i) + 0.5) / 40.0);
    let angle = f32(i) * 2.3999632 + turn;
    let weight = exp(-2.0 * reach * reach);
    sum += guiBackdrop(input.position + vec2f(cos(angle), sin(angle)) * reach * strength * ${(BLUR * 2).toFixed(1)}).rgb * weight;
    total += weight;
  }
  // Keeps the title readable where the picture is neither light nor dark.
  let base = select(vec3f(0.0), vec3f(1.0), isLight());
  let color = mix(sum / total, base, 0.24 * strength);
  let alpha = smoothstep(0.0, 0.2, up) * guiParams[0].x;
  return vec4f(color * alpha, alpha);
}
`;

const INK = /* wgsl */ `
${IS_LIGHT}
fn shade(input: GuiShaderInput) -> vec4f {
  let ink = select(1.0, 0.08, isLight());
  let alpha = guiContent(input.position).a * guiParams[0].x;
  return vec4f(vec3f(ink) * alpha, alpha);
}
`;

/** `guiParams[0].x` is how much of the new color to take, and `guiParams[1]` the part of the picture, from 0 to 1. */
const FOLLOW = /* wgsl */ `
${AVERAGE}
fn shade(input: GuiShaderInput) -> vec4f {
  let weight = guiParams[0].x;
  return vec4f(averageColor(guiParams[1]) * weight, weight);
}
`;

/** Moves the color of a box toward the average of a part of the picture. */
export const followShader = (params: Float32Array): GuiShader => ({ code: FOLLOW, params });

/** Blurs the picture under a box, the more the nearer to its top edge. */
export const fadeShader = (params: Float32Array): GuiShader => ({ code: FADE, params });

/** Draws what is in a box in black or white, whichever stands out from the picture under it. */
export const inkFilter = (params: Float32Array): GuiFilter => ({ code: INK, params });
