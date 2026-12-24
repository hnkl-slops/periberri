import { AssetKind, AssetManager, deriveBuildKey, hashAssetId } from '@periberri/asset';
import { DialogueRunner, compilePbtalk, decodeLocaleTable, encodeLocaleTable } from '@periberri/dialogue';
import { describe, expect, it } from 'vitest';
import {
  CSV_COLUMNS,
  buildGlbFromJson,
  checkVrmReleasePolicy,
  buildProject,
  exportTranslationCsv,
  extractPlaceables,
  importTranslationCsv,
  inspectVrmLicense,
  parseCsvRows,
  parseFtl,
  serializeFtl,
} from './index.ts';

describe('@periberri/builder: Fluent (.ftl) & binary PLLT locale table', () => {
  it('serializes and parses .ftl with multiline blocks and { $var } placeables', () => {
    const ftl = serializeFtl(
      [
        { id: 'p01_001', value: 'Hello, { $playerName }!', comment: 'Greeting line' },
        { id: 'p01_002', value: 'Line one.\nLine two with { $count } items.' },
      ],
      'PeriBerri Project Locale (en)',
    );

    const parsed = parseFtl(ftl);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.map.get('p01_001')).toBe('Hello, { $playerName }!');
    expect(parsed.map.get('p01_002')).toBe('Line one.\nLine two with { $count } items.');
    expect(extractPlaceables(parsed.map.get('p01_002')!)).toEqual(['count']);

    const bin = encodeLocaleTable(parsed.map);
    const decoded = decodeLocaleTable(bin);
    expect(decoded.size).toBe(2);
  });
});

describe('@periberri/builder: Scenario Translation CSV exporter & validated importer', () => {
  const samplePbtalk = `
@scene ch01

アリス(shy):
「ねえ、[!avert]ようこそ { $player } さん。[ruby=やつ]例の件[/ruby]、大丈夫？」 #id:p01_001
  !avert
    @face alice, look_away

今日はいい天気ですね。 #id:p01_002
`;

  it('exports RFC 4180 CSV with UTF-8 BOM and filters diff mode (new | changed)', () => {
    const compiled = compilePbtalk(samplePbtalk, {
      file: 'content/main/scenarios/ch01.pbtalk',
      speakerAliases: { アリス: 'alice' },
    });
    const utterances = compiled.lines.filter((l) => l.kind === 'utterance');

    // First export (all)
    const expAll = exportTranslationCsv(utterances, { mode: 'all', bom: true });
    expect(expAll.csv.startsWith('\uFEFF')).toBe(true);
    expect(expAll.rowCount).toBe(2);

    const rows = parseCsvRows(expAll.csv);
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows[1]![0]).toBe('p01_001');
    expect(rows[1]![7]).toBe('new');
    expect(rows[1]![9]).toBe('avert');

    // Now simulate existing translations where p01_002 is already translated & unchanged,
    // while p01_001's source text changed (hash mismatch)
    const existingTarget = new Map<string, string>([
      ['p01_001', 'Old translation'],
      ['p01_002', 'Nice weather today.'],
    ]);
    const prevHashes: Record<string, string> = {
      ...expAll.sourceHashes,
      p01_001: '00000000', // force changed status
    };

    const expDiff = exportTranslationCsv(utterances, {
      mode: 'diff',
      existingTarget,
      previousSourceHashes: prevHashes,
    });
    expect(expDiff.rowCount).toBe(1);
    const diffRows = parseCsvRows(expDiff.csv);
    expect(diffRows[1]![0]).toBe('p01_001');
    expect(diffRows[1]![7]).toBe('changed');
  });

  it('validates [!cue], { $var } placeables, unclosed markup tags, maxLength, and preserves existing translations', () => {
    const compiled = compilePbtalk(samplePbtalk, { file: 'content/main/scenarios/ch01.pbtalk' });
    const utterances = compiled.lines.filter((l) => l.kind === 'utterance');
    const existing = new Map<string, string>([
      ['p01_001', 'Existing valid translation [!avert] { $player }'],
      ['p01_002', 'Existing weather line.'],
    ]);

    // Case 1: broken row for p01_001 (missing [!avert], missing { $player }, extra { $oops }, unclosed [ruby])
    // and valid long row for p01_002 (exceeds maxLength)
    const badCsv = [
      CSV_COLUMNS.join(','),
      `p01_001,ch01.pbtalk,ch01,alice,utterance,"src","Broken { $oops } [ruby=x]unclosed",changed,p01_001.ogg,avert`,
      `p01_002,ch01.pbtalk,ch01,,utterance,"src","The weather today is extraordinarily sunny and bright!",ok,p01_002.ogg,`,
    ].join('\r\n');

    const res = importTranslationCsv(badCsv, {
      sourceLines: utterances,
      existingTarget: existing,
      maxLength: 25,
    });

    expect(res.hasErrors).toBe(true);
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain('missing-cue');
    expect(codes).toContain('missing-placeable');
    expect(codes).toContain('extra-placeable');
    expect(codes).toContain('markup-error');
    expect(codes).toContain('max-length');

    // Safe import preserved existing p01_001 instead of overwriting with broken translation!
    expect(res.merged.get('p01_001')).toBe('Existing valid translation [!avert] { $player }');
    // Valid p01_002 was updated (max-length is a warning, not an error)
    expect(res.merged.get('p01_002')).toBe(
      'The weather today is extraordinarily sunny and bright!',
    );
  });
});

describe('@periberri/builder: VRM 0.x & 1.0 license verification', () => {
  it('blocks VRM 1.0 and VRM 0.x models that forbid redistribution in release builds', () => {
    const vrm1Forbidden = buildGlbFromJson({
      asset: { version: '2.0' },
      extensions: {
        VRMC_vrm: {
          meta: {
            name: 'NoRedistAvatar',
            authors: ['Artist A'],
            allowRedistribution: false,
            commercialUsage: 'personalNonProfit',
          },
        },
      },
    });
    const res1 = checkVrmReleasePolicy(vrm1Forbidden);
    expect(res1.allowed).toBe(false);
    expect(res1.format).toBe('vrm1');
    expect(res1.violations[0]).toContain('forbids redistribution');

    const vrm1Allowed = buildGlbFromJson({
      asset: { version: '2.0' },
      extensions: {
        VRMC_vrm: {
          meta: {
            name: 'OpenAvatar',
            authors: ['Artist B'],
            allowRedistribution: true,
            commercialUsage: 'corporation',
            creditNotation: 'unnecessary',
          },
        },
      },
    });
    const res1Ok = checkVrmReleasePolicy(vrm1Allowed, { requireCommercial: 'corporation' });
    expect(res1Ok.allowed).toBe(true);
    expect(res1Ok.warnings).toHaveLength(0);

    const vrm0Prohibited = buildGlbFromJson({
      asset: { version: '2.0' },
      extensions: {
        VRM: {
          meta: {
            title: 'LegacyClosed',
            author: 'Artist C',
            licenseName: 'Redistribution_Prohibited',
          },
        },
      },
    });
    expect(checkVrmReleasePolicy(vrm0Prohibited).allowed).toBe(false);

    const vrm0OtherAllowed = buildGlbFromJson({
      asset: { version: '2.0' },
      extensions: {
        VRM: {
          meta: {
            title: 'HubAllowed',
            author: 'Artist D',
            licenseName: 'Other',
            otherLicenseUrl: 'https://hub.vroid.com/license?redistribution=allow',
          },
        },
      },
    });
    expect(inspectVrmLicense(vrm0OtherAllowed).allowRedistribution).toBe(true);
    expect(checkVrmReleasePolicy(vrm0OtherAllowed).allowed).toBe(true);
  });
});

describe('@periberri/builder: end-to-end project build, encrypted .pak, runtime locale switch & codegen', () => {
  it('builds .pbtalk + .ftl + assets into encrypted boot.pak & lang-*.pak and generates assets.gen.ts + bootstrap', () => {
    const key = deriveBuildKey('periberri-wave1b-key');
    const pbtalkSource = `
@scene ch01_intro, title="序章"

@background classroom_evening

アリス(smile):
「こんにちは！」 #id:intro_001

@route.markIntroDone()
`;
    const enFtl = `
__scene_ch01_intro_title = Prologue
intro_001 = "Hello there!"
`;

    const built = buildProject({
      manifest: {
        name: 'demo-novel',
        defaultLocale: 'ja',
        locales: ['ja', 'en'],
        entryScene: 'content/main/scenes/title.scene.yaml',
        entryScript: './src/main.ts',
        release: true,
        encryptionKey: key,
        speakerAliases: { アリス: 'alice' },
      },
      pbtalkFiles: [{ path: 'content/main/scenarios/ch01.pbtalk', source: pbtalkSource }],
      localeFiles: [{ path: 'content/main/locales/en.ftl', locale: 'en', source: enFtl }],
      assets: [
        {
          logicalPath: 'images/bg/classroom_evening.tex',
          kind: AssetKind.Texture,
          data: new Uint8Array([10, 20, 30, 40]),
        },
      ],
    });

    expect(built.ok).toBe(true);
    expect(built.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    // Verify generated assets.gen.ts
    expect(built.assetsGenTs).toContain('export const Assets = {');
    expect(built.assetsGenTs).toContain('export const Scenes = {');
    expect(built.assetsGenTs).toContain('ch01_intro: "ch01_intro"');
    expect(built.assetsGenTs).toContain('export const LineIds = {');
    expect(built.assetsGenTs).toContain('intro_001:');
    expect(built.assetsGenTs).toContain('export const Procs = {');
    expect(built.assetsGenTs).toContain('"route.markIntroDone": 1');

    // Verify PerryTS bootstrap uses entryScene + entryScript and NEVER entryProc
    expect(built.bootstrapTs).toContain('ENTRY_SCENE = "content/main/scenes/title.scene.yaml"');
    expect(built.bootstrapTs).toContain('import gameEntry from "./src/main.ts"');
    expect(built.bootstrapTs.includes('entryProc')).toBe(false);

    // Mount built encrypted paks into AssetManager & run DialogueRunner in ja and en!
    const assets = new AssetManager();
    assets.mountPak('boot.pak', built.bootPak, { key });
    assets.mountLocalePak('ja', built.localePaks['ja']!, { key });
    assets.mountLocalePak('en', built.localePaks['en']!, { key });

    const pbcBytes = assets.getSlice('content/main/scenarios/ch01.pbc')!;
    expect(pbcBytes).toBeDefined();

    assets.setActiveLocale('ja');
    const jaStrings = decodeLocaleTable(assets.getSlice('locale/strings.pllt')!);
    const runner = new DialogueRunner({
      pbc: pbcBytes,
      localeResolver: (id) => jaStrings.get(id),
    });
    runner.startScene('main', 'ch01_intro');
    runner.step(0);
    expect(runner.getChannelState('main')!.utterance?.rawText).toBe('「こんにちは！」');

    assets.setActiveLocale('en');
    const enStrings = decodeLocaleTable(assets.getSlice('locale/strings.pllt')!);
    runner.setLocaleResolver((id) => enStrings.get(id));
    runner.startScene('main', 'ch01_intro');
    runner.step(0);
    expect(runner.getChannelState('main')!.utterance?.rawText).toBe('"Hello there!"');

    // Confirm raw asset hash lookup works too
    expect(assets.getSlice(hashAssetId('images/bg/classroom_evening.tex'))).toEqual(
      new Uint8Array([10, 20, 30, 40]),
    );
  });

  it('fails release build when a forbidden-redistribution VRM is included', () => {
    const forbiddenVrm = buildGlbFromJson({
      asset: { version: '2.0' },
      extensions: {
        VRMC_vrm: {
          meta: { name: 'LockedVRM', allowRedistribution: false },
        },
      },
    });

    const built = buildProject({
      manifest: {
        name: 'bad-vrm-game',
        defaultLocale: 'ja',
        locales: ['ja'],
        entryScene: 'content/main/scenes/main.scene.yaml',
        release: true,
      },
      assets: [
        { logicalPath: 'models/hero.vrm', kind: AssetKind.VrmMeta, data: forbiddenVrm },
      ],
    });

    expect(built.ok).toBe(false);
    expect(built.diagnostics.some((d) => d.code === 'vrm-license-violation')).toBe(true);
  });
});
