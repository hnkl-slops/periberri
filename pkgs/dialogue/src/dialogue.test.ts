import { describe, expect, it } from 'vitest';
import {
  DialogueRunner,
  compilePbtalk,
  computeStringId,
  decodePbc,
  parseInlineMarkup,
  parsePbtalk,
} from './index.ts';

const CH01_RAIN_PBTALK = `
@proc nod(who, dy=12)
  @move who, dy=dy, duration=0.12, ease=outQuad
  @move who, dy=0, duration=0.15, ease=inOutQuad


@scene ch01_rain, title="第一章：雨の放課後"

@transition rule=blind_wipe, duration=0.8
  @background classroom_evening
  @show alice, pose=uniform, face=shy, at=left
  @show bob, pose=uniform, face=serious, at=right

@bgs rain_loop, volume=0.5

窓の外で、雨脚が強くなっていた。[wait]
誰もいなくなった教室には、時計の秒針の音だけが響いている。 #id:p01_001

---

アリス(shy) "？？？":
「……ねえ、[wait][!avert]昨日の[ruby=やつ]例の件[/ruby]、[em]本気[/em]なの？
　私、まだ信じられなくて……」 #id:p01_002
  !avert
    @face alice, look_away
    @se cloth_rustle, volume=0.6

@nod bob

@if route.canEnterTruth()
  > 本当のことを話す #id:p01_003
    @route.commitTruth()
    @goto ch01_truth
  > ごまかす #id:p01_004
    @goto ch01_evade

@scene ch01_truth, title="真実ルート"

すべてを打ち明けた。 #id:p01_010

@scene ch01_evade, title="回避ルート"

曖昧に笑ってごまかした。 #id:p01_020
`;

describe('@periberri/dialogue: inline markup parser', () => {
  it('parses [wait], [ruby], [em], [tcy], [color], [speed], and [!cue] into plain text & spans', () => {
    const raw =
      '「……ねえ、[wait][!avert]昨日の[ruby=やつ]例の件[/ruby]、[em]本気[/em]なの？[tcy]12[/tcy][color=#ff88aa][speed=0.5]赤字[/speed][/color]」';
    const parsed = parseInlineMarkup(raw);

    expect(parsed.diagnostics).toHaveLength(0);
    expect(parsed.plainText).toBe('「……ねえ、昨日の例の件、本気なの？12赤字」');
    expect(parsed.waits).toEqual([6]);
    expect(parsed.cues).toHaveLength(1);
    expect(parsed.cues[0]!.name).toBe('avert');
    expect(parsed.cues[0]!.charIndex).toBe(6);
    expect(parsed.rubies).toEqual([{ start: 9, end: 12, base: '例の件', reading: 'やつ' }]);
    expect(parsed.emphases).toEqual([{ start: 13, end: 15 }]);
    expect(parsed.tcys).toEqual([{ start: 18, end: 20 }]);
    expect(parsed.colors).toEqual([{ start: 20, end: 22, color: '#ff88aa' }]);
    expect(parsed.speeds).toEqual([{ start: 20, end: 22, speed: 0.5 }]);
  });

  it('reports unclosed and mismatched markup tags', () => {
    const parsed = parseInlineMarkup('テスト[ruby=あ]未閉じ[/em]');
    expect(parsed.diagnostics.length).toBeGreaterThanOrEqual(2);
    expect(parsed.diagnostics.some((d) => d.code === 'mismatched-tag')).toBe(true);
    expect(parsed.diagnostics.some((d) => d.code === 'unclosed-tag')).toBe(true);
  });
});

describe('@periberri/dialogue: .pbtalk parser & .pbc compiler', () => {
  it('parses ch01_rain of the design document verbatim with zero diagnostics', () => {
    const doc = parsePbtalk(CH01_RAIN_PBTALK);
    expect(doc.diagnostics).toEqual([]);
    expect(doc.procs).toHaveLength(1);
    expect(doc.procs[0]!.name).toBe('nod');
    expect(doc.procs[0]!.params.map((p) => p.name)).toEqual(['who', 'dy']);
    expect(doc.procs[0]!.params[1]!.defaultValue).toEqual({ kind: 'number', value: 12 });

    expect(doc.scenes.map((s) => s.name)).toEqual(['ch01_rain', 'ch01_truth', 'ch01_evade']);
    expect(doc.scenes[0]!.title).toBe('第一章：雨の放課後');
  });

  it('compiles .pbtalk to compact .pbc with ZERO raw dialogue strings embedded', () => {
    const compiled = compilePbtalk(CH01_RAIN_PBTALK, {
      file: 'scenarios/ch01_rain.pbtalk',
      speakerAliases: { アリス: 'alice' },
    });
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.scenes).toEqual(['ch01_rain', 'ch01_truth', 'ch01_evade']);
    expect(compiled.procs).toEqual(['nod']);
    expect(compiled.imports.map((i) => i.name)).toEqual([
      'route.canEnterTruth',
      'route.commitTruth',
    ]);

    // Verify ZERO raw dialogue / choice / title strings appear inside .pbc binary!
    const pbcText = new TextDecoder().decode(compiled.bytecode);
    expect(pbcText.includes('窓の外で')).toBe(false);
    expect(pbcText.includes('昨日の')).toBe(false);
    expect(pbcText.includes('本当のことを話す')).toBe(false);
    expect(pbcText.includes('第一章：雨の放課後')).toBe(false);
    expect(pbcText.includes('？？？')).toBe(false);

    // Roundtrip decode check
    const decoded = decodePbc(compiled.bytecode);
    expect(decoded.scenes).toHaveLength(3);
    expect(decoded.procs).toHaveLength(1);
    expect(decoded.imports).toHaveLength(2);
  });

  it('recovers from broken lines while reporting exact diagnostics', () => {
    const broken = `
@scene broken_scene
@show alice, pose="unterminated
@move bob, x=
まともなセリフ。 #id:ok_001
`;
    const doc = parsePbtalk(broken);
    expect(doc.diagnostics.length).toBeGreaterThanOrEqual(2);
    expect(doc.scenes).toHaveLength(1);
    const utterance = doc.scenes[0]!.body.find((s) => s.kind === 'Utterance');
    expect(utterance).toBeDefined();
    expect(utterance!.kind === 'Utterance' ? utterance!.lineId : '').toBe('ok_001');
  });
});

describe('@periberri/dialogue: DialogueRunner execution, @proc, cues, skip, auto, save/restore', () => {
  it('executes ch01_rain end-to-end: transition, [wait], [!avert] cue, @proc nod, choices, and @goto', () => {
    const compiled = compilePbtalk(CH01_RAIN_PBTALK, {
      speakerAliases: { アリス: 'alice' },
    });

    let truthCommitted = false;
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 100,
      hostProcs: {
        'route.canEnterTruth': () => true,
        'route.commitTruth': () => {
          truthCommitted = true;
        },
      },
    });

    runner.startScene('main', 'ch01_rain');

    // Step 1: starts transition (duration 0.8s)
    const s1 = runner.step(0);
    const transEv = s1.events.find((e) => e.type === 'transition');
    expect(transEv).toBeDefined();
    expect(transEv?.type === 'transition' ? transEv.staged.length : 0).toBe(3);

    const stAfterTrans = runner.getChannelState('main')!;
    expect(stAfterTrans.waitMode).toBe('tween');
    expect(stAfterTrans.stage.background).toBe('classroom_evening');
    expect(stAfterTrans.stage.actors['alice']?.face).toBe('shy');
    expect(stAfterTrans.stage.actors['bob']?.at).toBe('right');

    // Finish transition (0.85s) -> @bgs -> utterance p01_001
    runner.step(0.85);
    const stU1 = runner.getChannelState('main')!;
    expect(stU1.stage.bgs).toBe('rain_loop');
    expect(stU1.waitMode).toBe('utterance');
    expect(stU1.utterance?.markup.plainText).toContain('窓の外で、雨脚が強くなっていた。');

    // Typewriter hits [wait], advance past [wait], reveal rest, then advance to p01_002
    runner.step(0.5);
    expect(runner.getChannelState('main')!.utterance?.waitingForMidClick).toBe(true);
    runner.step(0.01, { advanceAll: true }); // resume past [wait]
    runner.step(1.0); // finish revealing p01_001
    expect(runner.getChannelState('main')!.utterance?.fullyRevealed).toBe(true);

    // Advance -> PageBreak -> utterance p01_002
    const sPage = runner.step(0.01, { advanceAll: true });
    expect(sPage.events.some((e) => e.type === 'page_break')).toBe(true);

    const stU2 = runner.getChannelState('main')!;
    expect(stU2.utterance?.speaker).toBe('alice');
    expect(stU2.utterance?.displayName).toBe('？？？');
    expect(stU2.stage.actors['alice']?.face).toBe('shy');

    // Advance typewriter past index 6 where [wait][!avert] sits
    const sCue = runner.step(0.2);
    expect(sCue.events.some((e) => e.type === 'cue_fired' && e.cueName === 'avert')).toBe(true);
    expect(
      sCue.events.some(
        (e) =>
          e.type === 'directive' &&
          e.directive.name === 'se' &&
          e.directive.positional[0] === 'cloth_rustle',
      ),
    ).toBe(true);
    // !avert changed alice's face to look_away!
    expect(runner.getChannelState('main')!.stage.actors['alice']?.face).toBe('look_away');

    // Save mid-dialogue snapshot here before finishing p01_002!
    const snapshot = runner.serialize();

    // Finish p01_002 -> @nod bob (two @move tweens: dy=12 then dy=0)
    runner.step(0.01, { advanceAll: true }); // past [wait]
    runner.step(1.0); // finish reveal
    const sNodStart = runner.step(0.01, { advanceAll: true }); // enters @nod bob
    expect(
      sNodStart.events.some(
        (e) =>
          e.type === 'directive' &&
          e.directive.name === 'move' &&
          e.directive.positional[0] === 'bob' &&
          e.directive.named['dy'] === 12,
      ),
    ).toBe(true);
    expect(runner.getChannelState('main')!.callStackDepth).toBe(1);

    // Complete first move (0.12s) -> second move (dy=0, 0.15s) -> reaches choices
    const sNod2 = runner.step(0.15);
    expect(runner.getChannelState('main')!.stage.actors['bob']?.dy).toBe(12);
    expect(
      sNod2.events.some(
        (e) =>
          e.type === 'directive' &&
          e.directive.name === 'move' &&
          e.directive.positional[0] === 'bob' &&
          e.directive.named['dy'] === 0,
      ),
    ).toBe(true);

    const sChoices = runner.step(0.2);
    expect(runner.getChannelState('main')!.stage.actors['bob']?.dy).toBe(0);
    expect(runner.getChannelState('main')!.waitMode).toBe('choice');
    const choiceEv = sChoices.events.find((e) => e.type === 'choices');
    expect(choiceEv).toBeDefined();
    expect(choiceEv?.type === 'choices' ? choiceEv.options.map((o) => o.text) : []).toEqual([
      '本当のことを話す',
      'ごまかす',
    ]);

    // Pick option 0 -> @route.commitTruth() -> @goto ch01_truth
    runner.selectChoice('main', 0);
    runner.step(0);
    expect(truthCommitted).toBe(true);
    expect(runner.getChannelState('main')!.sceneName).toBe('ch01_truth');
    expect(runner.getChannelState('main')!.utterance?.markup.plainText).toBe('すべてを打ち明けた。');

    // Restore from mid-dialogue snapshot (Backlog Jump / Clean Save)
    const restored = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 100,
      hostProcs: {
        'route.canEnterTruth': () => true,
        'route.commitTruth': () => {},
      },
    });
    restored.deserialize(snapshot);
    const restoredState = restored.getChannelState('main')!;
    expect(restoredState.sceneName).toBe('ch01_rain');
    expect(restoredState.utterance?.speaker).toBe('alice');
    expect(restoredState.utterance?.displayName).toBe('？？？');
    expect(restoredState.stage.actors['alice']?.face).toBe('look_away');
    expect(restoredState.utterance?.firedCueIndices).toEqual([0]);
  });

  it('snaps tweens on force-skip and stops at choices; read-skip stops at unread lines', () => {
    const compiled = compilePbtalk(CH01_RAIN_PBTALK, {
      speakerAliases: { アリス: 'alice' },
    });

    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      hostProcs: { 'route.canEnterTruth': () => true },
    });
    // Mark only p01_001 as read
    runner.markLineRead(computeStringId('p01_001'));
    runner.startScene('main', 'ch01_rain');

    // Read-skip should snap transition + skip p01_001, then STOP at unread p01_002
    runner.step(0.016, { skipMode: 'read' });
    const st = runner.getChannelState('main')!;
    expect(st.waitMode).toBe('utterance');
    expect(st.utterance?.stringId).toBe(computeStringId('p01_002'));

    // Force-skip (Ctrl) should snap p01_002 + @nod bob and STOP at choice prompt!
    runner.step(0.016, { skipMode: 'force' });
    const st2 = runner.getChannelState('main')!;
    expect(st2.waitMode).toBe('choice');
    expect(st2.activeTweens).toHaveLength(0);
    expect(st2.stage.actors['bob']?.dy).toBe(0);
  });

  it('respects voice-aware auto-advance timing', () => {
    const pbtalk = `
@scene auto_test

短い台詞。 #id:a01

次の台詞。 #id:a02
`;
    const compiled = compilePbtalk(pbtalk);
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
      autoCharDelay: 0.05,
      autoBaseDelay: 0.5,
      autoPostVoicePad: 0.4,
    });
    runner.startScene('main', 'auto_test');
    runner.step(0.1); // reveals a01 fully

    // Text delay = 5*0.05 + 0.5 = 0.75s, but voice has 2.0s remaining -> required = 2.4s
    runner.step(1.0, { autoMode: true, voiceRemainingByChannel: { main: 2.0 } });
    expect(runner.getChannelState('main')!.utterance?.stringId).toBe(computeStringId('a01'));

    // Voice finished (0s remaining), autoElapsed reaches >= 0.75s -> advances to a02!
    runner.step(0.2, { autoMode: true, voiceRemainingByChannel: { main: 0 } });
    expect(runner.getChannelState('main')!.utterance?.stringId).toBe(computeStringId('a02'));
  });
});

describe('@periberri/dialogue: changing the language of a shown line', () => {
  it('goes on from the same pause, and shows a finished line whole', () => {
    const { bytecode, stringTable } = compilePbtalk('@scene s, title="Opening"\n\nabcd[wait]efgh #id:l1\n');
    const long = new Map([
      [computeStringId('l1'), 'ABCDEFGH[wait]IJ'],
      [computeStringId('__scene_s_title'), 'OPENING'],
    ]);
    let translated = false;
    const runner = new DialogueRunner({
      pbc: bytecode,
      fallbackStrings: stringTable,
      localeResolver: (id) => (translated ? long.get(id) : undefined),
      charsPerSecond: 1,
    });
    const switchTo = (next: boolean) => {
      translated = next;
      runner.reloadTexts();
      return runner.getChannelState('main')!.utterance!;
    };
    runner.startScene('main', 's');
    runner.step(0);
    runner.step(2);
    expect(switchTo(true)).toMatchObject({ visibleChars: 4, rawText: 'ABCDEFGH[wait]IJ' });
    expect(runner.resolveSceneTitle('s')).toBe('OPENING');
    runner.step(10);
    expect(switchTo(false)).toMatchObject({ visibleChars: 4, waitingForMidClick: true });
    runner.step(0, { advanceAll: true });
    runner.step(10);
    expect(switchTo(true)).toMatchObject({ visibleChars: 10, fullyRevealed: true });
  });
});
