import { describe, expect, it } from 'vitest';
import {
  PeriBerriLanguageService,
  ensureLineIds,
  type PeriBerriProjectManifest,
} from './index.ts';

const MANIFEST: PeriBerriProjectManifest = {
  actors: {
    alice: { aliases: ['アリス'], poses: ['uniform', 'casual'], faces: ['shy', 'smile', 'look_away'] },
    bob: { aliases: ['ボブ'], poses: ['uniform'], faces: ['serious', 'smile'] },
  },
  assets: {
    backgrounds: ['classroom_evening', 'rooftop'],
    bgm: ['rain_theme'],
    bgs: ['rain_loop'],
    se: ['cloth_rustle', 'door_open'],
    rules: ['blind_wipe', 'crossfade'],
  },
  hostProcs: [
    { name: 'route.canEnterTruth', doc: 'Checks whether truth route conditions are met.' },
    { name: 'route.commitTruth', doc: 'Locks the player into the truth route.' },
  ],
};

const VALID_SAMPLE = `@proc nod(who, dy=12)
  @move who, dy=dy, duration=0.12, ease=outQuad
  @move who, dy=0, duration=0.15, ease=inOutQuad

@scene ch01_rain, title="第一章：雨の放課後"

@transition rule=blind_wipe, duration=0.8
  @background classroom_evening
  @show alice, pose=uniform, face=shy, at=left
  @show bob, pose=uniform, face=serious, at=right

@bgs rain_loop, volume=0.5

アリス(shy) "？？？":
「……ねえ、[!avert]本当に大丈夫？」 #id:p01_001
  !avert
    @face alice, look_away
    @se cloth_rustle, volume=0.6

@nod bob
@goto ch01_truth

@scene ch01_truth, title="真実"

わかった。 #id:p01_002
`;

describe('@periberri/dialogue/lsp: diagnostics, completions, hover, definition, symbols, auto-tag', () => {
  it('produces zero diagnostics for valid script with manifest', () => {
    const svc = new PeriBerriLanguageService(MANIFEST);
    svc.openDocument('file:///ch01.pbtalk', VALID_SAMPLE);
    expect(svc.getDiagnostics('file:///ch01.pbtalk')).toEqual([]);
  });

  it('detects missing #id, undefined scene, unknown actor/face/asset/proc, missing & unused !cue', () => {
    const bad = `@scene ch01
@background missing_bg
@show ghost, pose=uniform, face=shy
@show alice, pose=armor, face=angry
@unknown.proc()
@goto nonexistent_scene

アリス(shy):
「[!missing_cue]セリフだよ」
  !unused_cue
    @se cloth_rustle

> 未タグの選択肢
  @goto ch01
`;
    const svc = new PeriBerriLanguageService(MANIFEST);
    svc.openDocument('file:///bad.pbtalk', bad);
    const diags = svc.getDiagnostics('file:///bad.pbtalk');
    const codes = diags.map((d) => d.code);

    expect(codes).toContain('unknown-asset');
    expect(codes).toContain('unknown-actor');
    expect(codes).toContain('unknown-pose');
    expect(codes).toContain('unknown-face');
    expect(codes).toContain('unknown-proc');
    expect(codes).toContain('undefined-scene');
    expect(codes).toContain('missing-line-id');
    expect(codes).toContain('undefined-cue');
    expect(codes).toContain('unused-cue');
  });

  it('provides context-aware completions for directives, @goto scenes, assets, actors, faces, and cues', () => {
    const svc = new PeriBerriLanguageService(MANIFEST);
    const uri = 'file:///comp.pbtalk';
    svc.openDocument(
      uri,
      `@scene intro
@scene ending
@goto 
@background 
@show 
@face alice, 
@`,
    );

    const gotoItems = svc.getCompletions(uri, { line: 2, character: 6 });
    expect(gotoItems.map((i) => i.label)).toEqual(expect.arrayContaining(['intro', 'ending']));

    const bgItems = svc.getCompletions(uri, { line: 3, character: 12 });
    expect(bgItems.map((i) => i.label)).toContain('classroom_evening');

    const actorItems = svc.getCompletions(uri, { line: 4, character: 6 });
    expect(actorItems.map((i) => i.label)).toEqual(expect.arrayContaining(['alice', 'bob']));

    const faceItems = svc.getCompletions(uri, { line: 5, character: 13 });
    expect(faceItems.map((i) => i.label)).toEqual(['shy', 'smile', 'look_away']);

    const dirItems = svc.getCompletions(uri, { line: 6, character: 1 });
    expect(dirItems.map((i) => i.label)).toEqual(
      expect.arrayContaining(['@transition', '@route.commitTruth']),
    );
  });

  it('supports hover, go-to-definition (@goto, @proc, [!cue]), and document symbols', () => {
    const svc = new PeriBerriLanguageService(MANIFEST);
    const uri = 'file:///nav.pbtalk';
    svc.openDocument(uri, VALID_SAMPLE);

    // Go-to-definition for @nod -> @proc nod (line 0)
    const nodLineIdx = VALID_SAMPLE.split('\n').findIndex((l) => l.startsWith('@nod bob'));
    const procDef = svc.getDefinition(uri, { line: nodLineIdx, character: 2 });
    expect(procDef).not.toBeNull();
    expect(procDef!.range.start.line).toBe(0);

    // Go-to-definition for @goto ch01_truth -> @scene ch01_truth
    const gotoLineIdx = VALID_SAMPLE.split('\n').findIndex((l) => l.startsWith('@goto ch01_truth'));
    const truthSceneLineIdx = VALID_SAMPLE.split('\n').findIndex((l) =>
      l.startsWith('@scene ch01_truth'),
    );
    const sceneDef = svc.getDefinition(uri, { line: gotoLineIdx, character: 8 });
    expect(sceneDef).not.toBeNull();
    expect(sceneDef!.range.start.line).toBe(truthSceneLineIdx);

    // Hover on @goto ch01_truth shows title
    const hover = svc.getHover(uri, { line: gotoLineIdx, character: 8 });
    expect(hover?.contents.value).toContain('真実');

    // Go-to-definition on [!avert] -> !avert block
    const cueLineIdx = VALID_SAMPLE.split('\n').findIndex((l) => l.includes('[!avert]'));
    const cueCol = VALID_SAMPLE.split('\n')[cueLineIdx]!.indexOf('[!avert]') + 3;
    const avertDefLineIdx = VALID_SAMPLE.split('\n').findIndex((l) => l.trim() === '!avert');
    const cueDef = svc.getDefinition(uri, { line: cueLineIdx, character: cueCol });
    expect(cueDef).not.toBeNull();
    expect(cueDef!.range.start.line).toBe(avertDefLineIdx);

    // Document symbols
    const symbols = svc.getDocumentSymbols(uri);
    expect(symbols.map((s) => s.name)).toEqual(['nod', 'ch01_rain', 'ch01_truth']);
    expect(symbols[1]!.children?.map((c) => c.name)).toEqual(['!avert']);
  });

  it('goes to a scene or proc defined in another document, also from inside a choice', () => {
    const svc = new PeriBerriLanguageService();
    svc.openDocument('b.pbtalk', `@proc nod(who)\n  @move who, dy=1\n\n@scene second\n\nここ。 #id:b_1\n`);
    svc.openDocument('a.pbtalk', `@scene first\n\n@nod bob\n\n> 進む #id:a_1\n  @goto second\n`);

    expect(svc.getDefinition('a.pbtalk', { line: 5, character: 10 })).toMatchObject({
      uri: 'b.pbtalk',
      range: { start: { line: 3 } },
    });
    expect(svc.getDefinition('a.pbtalk', { line: 2, character: 2 })).toMatchObject({
      uri: 'b.pbtalk',
      range: { start: { line: 0 } },
    });
  });

  it('reads the name of an asset, an actor or a look at the cursor', () => {
    const text = `@scene s
@transition rule="blind_wipe", duration=1
  @background room
@show bob, pose=uniform, face=serious, at=left
@face alice, shy
@se knock, volume=0.5

アリス(smile):
「[!turn]ねえ」 #id:x_1
  !turn
    @bgm calm
`;
    const svc = new PeriBerriLanguageService();
    svc.openDocument('a.pbtalk', text);
    const lines = text.split('\n');
    const nameAt = (word: string) => {
      const line = lines.findIndex((l) => l.includes(word));
      const found = svc.getGameNameAt('a.pbtalk', { line, character: lines[line]!.indexOf(word) + 1 });
      return found && [found.name, found.actor];
    };

    expect(nameAt('blind_wipe')).toEqual(['blind_wipe', undefined]);
    expect(nameAt('room')).toEqual(['room', undefined]);
    expect(nameAt('bob')).toEqual(['bob', undefined]);
    expect(nameAt('uniform')).toEqual(['uniform', 'bob']);
    expect(nameAt('serious')).toEqual(['serious', 'bob']);
    expect(nameAt('shy')).toEqual(['shy', 'alice']);
    expect(nameAt('knock')).toEqual(['knock', undefined]);
    expect(nameAt('calm')).toEqual(['calm', undefined]);
    expect(nameAt('アリス')).toEqual(['アリス', undefined]);
    expect(nameAt('smile')).toEqual(['smile', 'アリス']);
    expect(nameAt('left')).toBeNull();
    expect(nameAt('0.5')).toBeNull();
  });

  it('auto-tags missing #id: via ensureLineIds without overwriting existing IDs', () => {
    const raw = `@scene s1

最初の行。 #id:ch01_001

二行目。
続きの行。

> 選択肢A
  @goto s1
> 選択肢B #id:ch01_002
  @goto s1
`;
    const res = ensureLineIds(raw, 'ch01');
    expect(res.addedIds.map((a) => a.id)).toEqual(['ch01_003', 'ch01_004']);
    expect(res.text).toContain('続きの行。 #id:ch01_003');
    expect(res.text).toContain('> 選択肢A #id:ch01_004');
    expect(res.text).toContain('最初の行。 #id:ch01_001');
    expect(res.text).toContain('> 選択肢B #id:ch01_002');
  });

  it('handles JSON-RPC lifecycle and publishes diagnostics on didOpen/didChange', () => {
    const svc = new PeriBerriLanguageService(MANIFEST);
    const initRes = svc.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    expect(initRes.response?.result).toBeDefined();

    const openRes = svc.handleJsonRpcMessage({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: { uri: 'file:///rpc.pbtalk', text: '@scene s1\n@goto missing\n', version: 1 },
      },
    });
    expect(openRes.notifications).toHaveLength(1);
    expect(openRes.notifications[0]!.method).toBe('textDocument/publishDiagnostics');
    const pubParams = openRes.notifications[0]!.params as { diagnostics: Array<{ code: string }> };
    expect(pubParams.diagnostics.some((d) => d.code === 'undefined-scene')).toBe(true);
  });
});
