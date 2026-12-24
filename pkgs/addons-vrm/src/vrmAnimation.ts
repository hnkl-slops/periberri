import { type ParsedGlbTrack, parseGlbMeshAndSkin } from '@periberri/addons-gltf';
import { Node3D, type QuatTuple, quatMultiply3D, quatNormalize3D } from '@periberri/render';
import type { VrmHumanBoneName, VrmHumanoid } from './humanoid.ts';
import { createNode } from './nodes.ts';

interface VrmAnimationJson {
  humanoid?: { humanBones?: Record<string, { node: number }> };
}

/** Keys of a turn or a place, four or three numbers each. */
interface Track {
  readonly times: Float32Array;
  readonly values: Float32Array;
  readonly steps: boolean;
}

/** The key at or before `time`, and the share of the way from it to the next one. */
function locate({ times, steps }: Track, time: number): { key: number; share: number } {
  let low = 0;
  let high = times.length - 1;
  if (time >= times[high]!) return { key: high, share: 0 };
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (times[middle]! <= time) low = middle;
    else high = middle;
  }
  const span = times[high]! - times[low]!;
  return { key: low, share: steps || span <= 0 ? 0 : Math.max(0, (time - times[low]!) / span) };
}

function slerp(a: QuatTuple, b: QuatTuple, share: number): QuatTuple {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  const sine = Math.sin(angle);
  const keep = sine < 1e-3 ? 1 - share : Math.sin((1 - share) * angle) / sine;
  const take = (sine < 1e-3 ? share : Math.sin(share * angle) / sine) * (dot < 0 ? -1 : 1);
  return quatNormalize3D([a[0] * keep + b[0] * take, a[1] * keep + b[1] * take, a[2] * keep + b[2] * take, a[3] * keep + b[3] * take]);
}

const turnAt = (values: Float32Array, key: number): QuatTuple => [values[key * 4]!, values[key * 4 + 1]!, values[key * 4 + 2]!, values[key * 4 + 3]!];

const conjugate = ([x, y, z, w]: QuatTuple): QuatTuple => [-x, -y, -z, w];

/** A motion of a humanoid, which fits every VRM model whatever its size and its bones. */
export class VrmAnimation {
  /** Seconds from the first key to the last. */
  readonly duration: number;
  private readonly turns: ReadonlyMap<VrmHumanBoneName, Track>;
  /** The place of the hips, in units of their height at rest. */
  private readonly hips: Track | undefined;

  constructor(turns: ReadonlyMap<VrmHumanBoneName, Track>, hips: Track | undefined) {
    this.turns = turns;
    this.hips = hips;
    this.duration = Math.max(0, ...[...turns.values(), ...(hips ? [hips] : [])].map(({ times }) => times.at(-1) ?? 0));
  }

  /** Turns the bones of `humanoid` `weight` of the way from the pose they are in to the one at `time`, which starts over after the end. */
  pose(humanoid: VrmHumanoid, time: number, weight = 1): void {
    if (weight <= 0) return;
    const at = this.duration > 0 ? time % this.duration : 0;
    this.turns.forEach((track, bone) => {
      const rotation = humanoid.getNormalizedBoneNode(bone)?.rotation;
      if (!rotation) return;
      const { key, share } = locate(track, at);
      const from = turnAt(track.values, key);
      const turn = share > 0 ? slerp(from, turnAt(track.values, key + 1), share) : from;
      rotation.setFromQuaternion(weight < 1 ? slerp(rotation.toQuaternion(), turn, weight) : turn);
    });
    const hips = humanoid.getNormalizedBoneNode('hips')?.position;
    const height = humanoid.normalizedRestPose.hips?.position[1];
    if (!this.hips || !hips || height === undefined) return;
    const { key, share } = locate(this.hips, at);
    const { values } = this.hips;
    const next = share > 0 ? key + 1 : key;
    const place = (axis: number): number =>
      (values[key * 3 + axis]! + (values[next * 3 + axis]! - values[key * 3 + axis]!) * share) * height;
    hips.set(hips.x + (place(0) - hips.x) * weight, hips.y + (place(1) - hips.y) * weight, hips.z + (place(2) - hips.z) * weight);
  }
}

/** Reads the motion of the bones from a VRM Animation file, `.vrma`. Its expressions and its look-at are left out. */
export function loadVrmAnimation(bytes: Uint8Array): VrmAnimation {
  const { nodes, animations, extensions } = parseGlbMeshAndSkin(bytes);
  const json = extensions['VRMC_vrm_animation'] as VrmAnimationJson | undefined;
  if (!json) throw new Error('loadVrmAnimation: the file has no VRMC_vrm_animation extension');
  const root = new Node3D();
  const bones = nodes.map(createNode);
  nodes.forEach(({ parent }, index) => (bones[parent] ?? root).add(bones[index]!));
  root.updateMatrixWorld();

  const names = new Map(Object.entries(json.humanoid?.humanBones ?? {}).map(([name, { node }]) => [node, name as VrmHumanBoneName]));
  const track = ({ times, interpolation }: ParsedGlbTrack, values: Float32Array): Track => ({ times, values, steps: interpolation === 'STEP' });
  const turns = new Map<VrmHumanBoneName, Track>();
  let hips: Track | undefined;
  for (const source of animations[0]?.tracks ?? []) {
    const bone = names.get(source.node);
    if (!bone) continue;
    if (source.interpolation === 'CUBICSPLINE') throw new Error(`loadVrmAnimation: "${bone}" is animated with CUBICSPLINE, which is not read`);
    const node = bones[source.node]!;
    const count = source.times.length;
    const values = new Float32Array(source.values.length);
    if (source.path === 'rotation') {
      // A turn from the rest pose, seen in the axes of the model, which the normalized bones of every model share.
      const before = node.parent!.getWorldQuaternion();
      const after = conjugate(node.getWorldQuaternion());
      for (let key = 0; key < count; key++) {
        const turn = quatMultiply3D(quatMultiply3D(before, turnAt(source.values, key)), after);
        for (let i = 0; i < 4; i++) values[key * 4 + i] = turn[i]!;
      }
      turns.set(bone, track(source, values));
    } else if (source.path === 'translation' && bone === 'hips') {
      const height = node.getWorldPosition()[1];
      for (let key = 0; key < count; key++) {
        const place = node.parent!.localToWorld([source.values[key * 3]!, source.values[key * 3 + 1]!, source.values[key * 3 + 2]!]);
        for (let i = 0; i < 3; i++) values[key * 3 + i] = place[i]! / height;
      }
      hips = track(source, values);
    }
  }
  return new VrmAnimation(turns, hips);
}
