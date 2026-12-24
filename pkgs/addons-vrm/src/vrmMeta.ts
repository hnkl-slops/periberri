import type { VrmHumanBoneName } from './humanoid.ts';

export interface VrmExpressionBind {
  readonly targetIndex: number;
  readonly weight: number;
}

export interface ParsedVrmMeta {
  readonly spec: '0.x' | '1.0';
  readonly title: string;
  /** The glTF node of each bone, under the names of VRM 1.0. */
  readonly humanBones: ReadonlyMap<VrmHumanBoneName, number>;
  readonly expressionPresets: Readonly<Record<string, readonly VrmExpressionBind[]>>;
}

interface Vrm0Json {
  meta?: { title?: string };
  humanoid?: { humanBones?: { bone: string; node: number }[] };
  blendShapeMaster?: {
    blendShapeGroups?: { name: string; presetName?: string; binds?: { index: number; weight: number }[] }[];
  };
}

interface Vrm1Json {
  meta?: { name?: string };
  humanoid?: { humanBones?: Record<string, { node: number }> };
  expressions?: { preset?: Record<string, { morphTargetBinds?: { index: number; weight: number }[] }> };
}

/** VRM 1.0 names the joints of the thumb one step closer to the wrist than VRM 0.x does. */
const VRM0_THUMBS: Readonly<Record<string, VrmHumanBoneName>> = {
  leftThumbProximal: 'leftThumbMetacarpal',
  leftThumbIntermediate: 'leftThumbProximal',
  rightThumbProximal: 'rightThumbMetacarpal',
  rightThumbIntermediate: 'rightThumbProximal',
};

function parseVrm1({ meta, humanoid, expressions }: Vrm1Json): ParsedVrmMeta {
  return {
    spec: '1.0',
    title: meta?.name ?? '',
    humanBones: new Map(
      Object.entries(humanoid?.humanBones ?? {}).map(([bone, { node }]) => [bone as VrmHumanBoneName, node]),
    ),
    expressionPresets: Object.fromEntries(
      Object.entries(expressions?.preset ?? {}).map(([name, { morphTargetBinds = [] }]) => [
        name,
        morphTargetBinds.map(({ index, weight }) => ({ targetIndex: index, weight })),
      ]),
    ),
  };
}

function parseVrm0({ meta, humanoid, blendShapeMaster }: Vrm0Json): ParsedVrmMeta {
  return {
    spec: '0.x',
    title: meta?.title ?? '',
    humanBones: new Map(
      (humanoid?.humanBones ?? []).map(({ bone, node }) => [VRM0_THUMBS[bone] ?? (bone as VrmHumanBoneName), node]),
    ),
    expressionPresets: Object.fromEntries(
      (blendShapeMaster?.blendShapeGroups ?? []).map(({ name, presetName, binds = [] }) => [
        presetName ?? name,
        binds.map(({ index, weight }) => ({ targetIndex: index, weight: weight / 100 })),
      ]),
    ),
  };
}

/** Reads the VRM 1.0 or 0.x extension among the root extensions of a glTF file, or returns null when it has neither. */
export function parseVrmMeta(extensions: Readonly<Record<string, unknown>>): ParsedVrmMeta | null {
  if (extensions['VRMC_vrm']) return parseVrm1(extensions['VRMC_vrm'] as Vrm1Json);
  if (extensions['VRM']) return parseVrm0(extensions['VRM'] as Vrm0Json);
  return null;
}
