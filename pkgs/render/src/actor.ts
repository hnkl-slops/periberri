/**
 * Unified `Actor` World Store schema + layered 2D sprite compositor
 * (pose + face + auto-blink eyes + 3-stage lip-sync mouth + cheek layers)
 * and alpha video layer quad helper.
 */

import { Rng, clamp, defineTable, t, type WorldStore } from '@periberri/core';
import type { GpuTextureHandle } from '@periberri/hal';
import type { SpriteBlendMode, SpriteQuad } from './passes2d.ts';

export type ActorBackend = 'sprite' | 'vrm';

/**
 * Unified Actor schema in World Store so scripts, `@periberri/audio` lip-sync,
 * 2D layered sprites, and 3D VRM share one data table.
 */
export const ActorTable = defineTable(
  'periberri.actors',
  {
    actorKey: t.str(''),
    backend: t.str('sprite'),
    pose: t.str('default'),
    face: t.str('neutral'),
    x: t.f32(0),
    y: t.f32(0),
    z: t.f32(0),
    scale: t.f32(1),
    alpha: t.f32(1),
    mouthOpen: t.f32(0),
    blinkTimer: t.f32(3.0),
    blinkState: t.f32(0),
    lookX: t.f32(0),
    lookY: t.f32(0),
  },
  { lifetime: 'session', sync: 'local' },
);

export interface ActorPartLayer {
  readonly texture: GpuTextureHandle;
  readonly width: number;
  readonly height: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly zOffset?: number;
  readonly uv?: readonly [number, number, number, number];
  readonly alpha?: number;
  readonly tint?: readonly [number, number, number, number];
  readonly blend?: SpriteBlendMode;
}

export interface ActorEyeVariants {
  readonly open: ActorPartLayer;
  readonly half?: ActorPartLayer;
  readonly closed: ActorPartLayer;
}

export interface ActorMouthVariants {
  readonly closed: ActorPartLayer;
  readonly half: ActorPartLayer;
  readonly open: ActorPartLayer;
}

/** Layered 2D character standing-art (立ち絵) rig definition. */
export interface ActorRigDef {
  readonly actorKey: string;
  readonly baseWidth: number;
  readonly baseHeight: number;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly poses: Readonly<Record<string, ActorPartLayer>>;
  readonly brows?: Readonly<Record<string, ActorPartLayer>>;
  readonly eyes: Readonly<Record<string, ActorEyeVariants>>;
  readonly mouths: Readonly<Record<string, ActorMouthVariants>>;
  readonly cheeks?: Readonly<Record<string, ActorPartLayer>>;
  readonly extras?: readonly ActorPartLayer[];
  /** Minimum seconds between automatic blinks (default `2.2`). */
  readonly blinkIntervalMin?: number;
  /** Maximum seconds between automatic blinks (default `5.5`). */
  readonly blinkIntervalMax?: number;
  /** Total blink open->closed->open duration in seconds (default `0.18`). */
  readonly blinkDuration?: number;
}

export interface ActorSnapshot {
  readonly actorKey: string;
  readonly backend: ActorBackend;
  readonly pose: string;
  readonly face: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly alpha: number;
  readonly mouthOpen: number;
  readonly blinkTimer: number;
  readonly blinkState: number;
  readonly lookX: number;
  readonly lookY: number;
}

export type EyeStage = 'open' | 'half' | 'closed';
export type MouthStage = 'closed' | 'half' | 'open';

export function selectEyeStage(blinkState: number): EyeStage {
  if (blinkState >= 0.7) return 'closed';
  if (blinkState >= 0.25) return 'half';
  return 'open';
}

export function selectMouthStage(mouthOpen: number): MouthStage {
  if (mouthOpen >= 0.6) return 'open';
  if (mouthOpen >= 0.2) return 'half';
  return 'closed';
}

function layerToQuad(
  layer: ActorPartLayer,
  actor: ActorSnapshot,
  anchorX: number,
  anchorY: number,
  layerOrder: number,
): SpriteQuad {
  const scale = actor.scale;
  const ox = (layer.offsetX ?? 0) * scale;
  const oy = (layer.offsetY ?? 0) * scale;
  const uv = layer.uv;
  const tint = layer.tint;
  return {
    texture: layer.texture,
    x: actor.x + ox,
    y: actor.y + oy,
    width: layer.width * scale,
    height: layer.height * scale,
    z: actor.z + (layer.zOffset ?? layerOrder * 0.001),
    anchorX,
    anchorY,
    u0: uv ? uv[0] : 0,
    v0: uv ? uv[1] : 0,
    u1: uv ? uv[2] : 1,
    v1: uv ? uv[3] : 1,
    r: tint ? tint[0] : 1,
    g: tint ? tint[1] : 1,
    b: tint ? tint[2] : 1,
    a: clamp(actor.alpha * (layer.alpha ?? 1) * (tint ? tint[3] : 1), 0, 1),
    blend: layer.blend ?? 'normal',
  };
}

/**
 * Layered 2D sprite compositor and deterministic auto-blink controller for `ActorTable`.
 */
export class ActorCompositor {
  private readonly rigs = new Map<string, ActorRigDef>();
  private readonly rng: Rng;

  constructor(seed = 0x51a7f3) {
    this.rng = new Rng(seed);
  }

  registerRig(rig: ActorRigDef): this {
    this.rigs.set(rig.actorKey, rig);
    return this;
  }

  getRig(actorKey: string): ActorRigDef | undefined {
    return this.rigs.get(actorKey);
  }

  /**
   * Advances deterministic random-period auto-blink timers & blinkState `[0..1]` for all actors
   * in `WorldStore`'s `ActorTable`.
   */
  updateBlinks(store: WorldStore, dt: number): void {
    if (!store.hasTable(ActorTable) || dt <= 0) return;
    const tbl = store.table(ActorTable);
    if (tbl.count === 0) return;

    const actorKeys = tbl.columns.actorKey;
    const blinkTimers = tbl.columns.blinkTimer;
    const blinkStates = tbl.columns.blinkState;

    for (let row = 0; row < tbl.count; row++) {
      const rig = this.rigs.get(actorKeys[row]!);
      const minInterval = rig?.blinkIntervalMin ?? 2.2;
      const maxInterval = rig?.blinkIntervalMax ?? 5.5;
      const blinkDuration = rig?.blinkDuration ?? 0.18;

      let timer = blinkTimers[row]! - dt;
      if (timer > 0) {
        blinkTimers[row] = timer;
        blinkStates[row] = 0;
      } else {
        const elapsed = -timer;
        if (elapsed >= blinkDuration) {
          blinkTimers[row] = this.rng.range(minInterval, maxInterval);
          blinkStates[row] = 0;
        } else {
          blinkTimers[row] = timer;
          // Triangle wave 0 -> 1 -> 0 over blinkDuration
          const half = blinkDuration * 0.5;
          const phase = elapsed <= half ? elapsed / half : 1 - (elapsed - half) / half;
          blinkStates[row] = clamp(phase, 0, 1);
        }
      }
    }
    tbl.markChanged();
  }

  /**
   * Resolves an actor snapshot + rig into ordered `SpriteQuad[]` layers:
   * body/pose -> cheek blush -> eyes (open/half/closed) -> brows -> mouth (closed/half/open) -> extras.
   */
  resolveLayers(actor: ActorSnapshot, rig: ActorRigDef, out: SpriteQuad[] = []): SpriteQuad[] {
    if (actor.alpha <= 0) return out;
    const anchorX = rig.anchorX ?? 0.5;
    const anchorY = rig.anchorY ?? 1.0;

    // 1. Body / Pose
    const poseLayer = rig.poses[actor.pose] ?? rig.poses['default'] ?? Object.values(rig.poses)[0];
    if (poseLayer) {
      out.push(layerToQuad(poseLayer, actor, anchorX, anchorY, 0));
    }

    // 2. Cheek blush (optional per expression)
    const cheekLayer = rig.cheeks?.[actor.face];
    if (cheekLayer) {
      out.push(layerToQuad(cheekLayer, actor, anchorX, anchorY, 1));
    }

    // 3. Eyes (auto-blink: open / half / closed)
    const eyeSet = rig.eyes[actor.face] ?? rig.eyes['neutral'] ?? Object.values(rig.eyes)[0];
    if (eyeSet) {
      const stage = selectEyeStage(actor.blinkState);
      const chosenEye =
        stage === 'closed'
          ? eyeSet.closed
          : stage === 'half'
            ? (eyeSet.half ?? eyeSet.closed)
            : eyeSet.open;
      out.push(layerToQuad(chosenEye, actor, anchorX, anchorY, 2));
    }

    // 4. Brows (optional per expression)
    const browLayer = rig.brows?.[actor.face] ?? rig.brows?.['neutral'];
    if (browLayer) {
      out.push(layerToQuad(browLayer, actor, anchorX, anchorY, 3));
    }

    // 5. Mouth (3-stage lip-sync from mouthOpen)
    const mouthSet = rig.mouths[actor.face] ?? rig.mouths['neutral'] ?? Object.values(rig.mouths)[0];
    if (mouthSet) {
      const mouthStage = selectMouthStage(actor.mouthOpen);
      const chosenMouth =
        mouthStage === 'open'
          ? mouthSet.open
          : mouthStage === 'half'
            ? mouthSet.half
            : mouthSet.closed;
      out.push(layerToQuad(chosenMouth, actor, anchorX, anchorY, 4));
    }

    // 6. Extras (accessories, foreground overlays)
    if (rig.extras) {
      for (let i = 0; i < rig.extras.length; i++) {
        out.push(layerToQuad(rig.extras[i]!, actor, anchorX, anchorY, 5 + i));
      }
    }

    return out;
  }

  /**
   * Reads `ActorTable` directly via SoA columns and emits sprite quads for all `'sprite'` actors.
   */
  composeWorldActors(store: WorldStore, out: SpriteQuad[] = []): SpriteQuad[] {
    if (!store.hasTable(ActorTable)) return out;
    const tbl = store.table(ActorTable);
    const cols = tbl.columns;

    for (let row = 0; row < tbl.count; row++) {
      if (cols.backend[row] !== 'sprite') continue;
      const actorKey = cols.actorKey[row]!;
      const rig = this.rigs.get(actorKey);
      if (!rig) continue;

      const snapshot: ActorSnapshot = {
        actorKey,
        backend: 'sprite',
        pose: cols.pose[row]!,
        face: cols.face[row]!,
        x: cols.x[row]!,
        y: cols.y[row]!,
        z: cols.z[row]!,
        scale: cols.scale[row]!,
        alpha: cols.alpha[row]!,
        mouthOpen: cols.mouthOpen[row]!,
        blinkTimer: cols.blinkTimer[row]!,
        blinkState: cols.blinkState[row]!,
        lookX: cols.lookX[row]!,
        lookY: cols.lookY[row]!,
      };
      this.resolveLayers(snapshot, rig, out);
    }

    return out;
  }
}

// ---------------------------------------------------------------------------
// Alpha Video Layer Helper (OP movies / transparent VFX overlays)
// ---------------------------------------------------------------------------

export interface AlphaVideoLayerDesc {
  readonly texture: GpuTextureHandle;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly z?: number;
  readonly alpha?: number;
  readonly blend?: SpriteBlendMode;
  /**
   * Optional UV crop when using stacked RGB+Alpha video frames
   * (`'rgba'` uses full UV `[0,0,1,1]`; `'stacked-vertical'` crops top half for RGB).
   */
  readonly packing?: 'rgba' | 'stacked-vertical';
}

export function createAlphaVideoQuad(desc: AlphaVideoLayerDesc): SpriteQuad {
  const v1 = desc.packing === 'stacked-vertical' ? 0.5 : 1;
  return {
    texture: desc.texture,
    x: desc.x,
    y: desc.y,
    width: desc.width,
    height: desc.height,
    z: desc.z ?? 0,
    anchorX: 0,
    anchorY: 0,
    u0: 0,
    v0: 0,
    u1: 1,
    v1,
    r: 1,
    g: 1,
    b: 1,
    a: clamp(desc.alpha ?? 1, 0, 1),
    blend: desc.blend ?? 'normal',
  };
}
