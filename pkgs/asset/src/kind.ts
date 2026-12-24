export const AssetKind = {
  Texture: 0,
  Mesh3D: 1,
  VrmMeta: 2,
  Font: 3,
  MsdfFont: 4,
  Audio: 5,
  Level: 6,
  DialoguePbc: 7,
  LocaleTable: 8,
  Raw: 9,
} as const;

export type AssetKind = (typeof AssetKind)[keyof typeof AssetKind];

const KIND_NAMES: Record<AssetKind, string> = {
  [AssetKind.Texture]: 'Texture',
  [AssetKind.Mesh3D]: 'Mesh3D',
  [AssetKind.VrmMeta]: 'VrmMeta',
  [AssetKind.Font]: 'Font',
  [AssetKind.MsdfFont]: 'MsdfFont',
  [AssetKind.Audio]: 'Audio',
  [AssetKind.Level]: 'Level',
  [AssetKind.DialoguePbc]: 'DialoguePbc',
  [AssetKind.LocaleTable]: 'LocaleTable',
  [AssetKind.Raw]: 'Raw',
};

export function assetKindName(kind: AssetKind): string {
  return KIND_NAMES[kind] ?? `Unknown(${String(kind)})`;
}

export function isValidAssetKind(value: number): value is AssetKind {
  return Number.isInteger(value) && value >= AssetKind.Texture && value <= AssetKind.Raw;
}
