import { describe, expect, it, vi } from 'vitest';
import {
  ActionMapStack,
  WorldStore,
  defineResource,
  defineTextTag,
  t,
  type InputContext,
} from '@periberri/core';
import { DialogueRunner, compilePbtalk } from '@periberri/dialogue';
import { GuiRoot, parseColor, setProjectTheme, type GuiDrawCommand, type LayoutNode } from '@periberri/gui';
import {
  BacklogModalView,
  BacklogTable,
  ChoiceOverlayView,
  DEFAULT_NOVEL_SKIN,
  DialogueConfig,
  DialoguePresenterView,
  NOVEL_ACTIONS,
  NOVEL_SKIN_PRESETS,
  NovelController,
  NovelWindowView,
  SaveLoadScreenView,
  SpeechChannelTable,
  applyNovelSkinPreset,
  createCommsOverlayActionMap,
  createNovelModalActionMap,
  decodeNvlParagraphs,
  encodeNvlParagraphs,
  extractNovelMetadata,
  findSpeechChannel,
  getCgGalleryGroups,
  getNovelSkin,
  getStageProjection,
  isProfileLineRead,
  mergeNovelSkin,
  parseNovelSkinJson,
  registerCgGroup,
  serializeNovelSkinJson,
  setNovelSkin,
  useNovelSkin,
  type NovelSkin,
  startSceneReplay,
  unlockCgDiff,
  type NovelAudioSink,
} from './index.ts';

type HalInputDevice = Parameters<ActionMapStack['update']>[0];
type KeyCode = Parameters<HalInputDevice['isKeyDown']>[0];

function createMockInputDevice(
  pressedKeys: Set<KeyCode>,
  pressedButtons: Set<number>,
): HalInputDevice {
  return {
    mouseX: 0,
    mouseY: 0,
    mouseDeltaX: 0,
    mouseDeltaY: 0,
    wheelDeltaX: 0,
    wheelDeltaY: 0,
    pointerLocked: false,
    isKeyDown: (code) => pressedKeys.has(code),
    getPressedKeys: () => Array.from(pressedKeys),
    isMouseButtonDown: (btn) => pressedButtons.has(btn),
    requestPointerLock: () => {},
    exitPointerLock: () => {},
    getGamepads: () => [],
    getTouches: () => [],
    getFrameEvents: () => [],
    preventBrowserDefaults: () => {},
    setTouchAreas: () => {},
    setTextInput: () => {},
    setMasked: () => {},
    isMasked: () => false,
    poll: () => {},
    endFrame: () => {},
    destroy: () => {},
  };
}

function getTextByNodeId(cmds: readonly GuiDrawCommand[], nodeId: string): string | undefined {
  const cmd = cmds.find((c) => c.kind === 'text' && c.nodeId === nodeId);
  return cmd && cmd.kind === 'text' ? cmd.text : undefined;
}

describe('@periberri/novel', () => {
  it('supports ADV per-utterance clear vs NVL paragraph accumulation cleared by --- page_break', () => {
    const pbtalk = `
@scene intro, title="Prologue"

First paragraph in the rain. #id:nvl_1

Second paragraph builds tension. #id:nvl_2

---

Fresh page after divider. #id:nvl_3
`;
    const compiled = compilePbtalk(pbtalk);
    const meta = extractNovelMetadata(compiled);

    // 1. NVL Mode test
    const nvlStore = new WorldStore();
    const nvlRunner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const nvlCtrl = new NovelController({
      store: nvlStore,
      runner: nvlRunner,
      ...meta,
    });
    nvlCtrl.setMode('nvl');
    nvlCtrl.startScene('intro');

    // Reach utterance 1 and fully reveal
    nvlCtrl.step(1.0);
    let ch = findSpeechChannel(nvlStore, 'main')!;
    expect(decodeNvlParagraphs(ch.nvlBuffer)).toEqual(['First paragraph in the rain.']);

    // Advance to utterance 2 -> should accumulate without clearing!
    nvlCtrl.advance();
    nvlCtrl.step(1.0);
    ch = findSpeechChannel(nvlStore, 'main')!;
    expect(decodeNvlParagraphs(ch.nvlBuffer)).toEqual([
      'First paragraph in the rain.',
      'Second paragraph builds tension.',
    ]);

    // Verify NovelWindowView renders both NVL paragraphs
    const gui = new GuiRoot({ store: nvlStore, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(<DialoguePresenterView />);
    const cmds = gui.render();
    expect(gui.findNodeById('novel-nvl-overlay')).not.toBeNull();
    expect(getTextByNodeId(cmds, 'novel-nvl-para-0')).toBe('First paragraph in the rain.');
    expect(getTextByNodeId(cmds, 'novel-nvl-para-1')).toBe('Second paragraph builds tension.');

    // Advance across `---` page break -> clears NVL buffer and starts fresh page!
    nvlCtrl.advance();
    nvlCtrl.step(1.0);
    ch = findSpeechChannel(nvlStore, 'main')!;
    expect(decodeNvlParagraphs(ch.nvlBuffer)).toEqual(['Fresh page after divider.']);

    // 2. ADV Mode comparison: replaces buffer on every utterance
    const advStore = new WorldStore();
    const advRunner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const advCtrl = new NovelController({ store: advStore, runner: advRunner, ...meta });
    advCtrl.setMode('adv');
    advCtrl.startScene('intro');
    advCtrl.step(1.0);
    advCtrl.advance();
    advCtrl.step(1.0);
    const advCh = findSpeechChannel(advStore, 'main')!;
    expect(decodeNvlParagraphs(advCh.nvlBuffer)).toEqual(['Second paragraph builds tension.']);
  });

  describe('text tags of the game', () => {
    const lift = defineTextTag({ name: 'lift', move: () => ({ y: -7 }) });

    function openNovel(set: (controller: NovelController) => void) {
      const compiled = compilePbtalk(`
@scene a

[~lift]Hi[/~lift]. #id:tag_1

Bob:
Oh [~lift]no[/~lift]! #id:tag_2
`);
      const store = new WorldStore();
      const runner = new DialogueRunner({ pbc: compiled.bytecode, fallbackStrings: compiled.stringTable, charsPerSecond: 10 });
      const controller = new NovelController({ store, runner, ...extractNovelMetadata(compiled) });
      set(controller);
      controller.startScene('a');
      controller.step(10);
      controller.advance();
      controller.step(0.45);
      const gui = new GuiRoot({ store, textTags: [lift], viewportWidth: 1280, viewportHeight: 720 });
      gui.mount(<DialoguePresenterView />);
      const readLine = (id: string) => {
        const command = gui.render().find((c) => c.kind === 'text' && c.nodeId === id);
        if (command?.kind !== 'text') throw new Error(`No text "${id}"`);
        return { text: command.text, x: command.x, width: command.width, lifted: (command.pieces ?? []).filter(({ offsetY }) => offsetY === -7).map((piece) => piece.text) };
      };
      return { store, controller, readLine };
    }

    it('moves the letters that are typed, in every view', () => {
      const adv = openNovel(() => {});
      expect(adv.readLine('novel-adv-text')).toMatchObject({ text: 'Oh n', lifted: ['n'] });
      const nvl = openNovel((controller) => controller.setMode('nvl'));
      expect(nvl.readLine('novel-nvl-para-0')).toMatchObject({ text: 'Hi.', lifted: [] });
      expect(nvl.readLine('novel-nvl-para-1')).toMatchObject({ text: 'Oh n', lifted: ['n'] });
      const overhead = openNovel((controller) => controller.setPresentation('overhead'));
      expect(overhead.readLine('overhead-text')).toMatchObject({ text: 'Oh n', lifted: ['n'] });
      const comms = openNovel((controller) => controller.setPresentation('comms_hud'));
      expect(comms.readLine('comms-subtitle-text')).toMatchObject({ text: 'Bob: Oh n', lifted: ['n'] });
    });

    it('keeps a centered line in its place while it is typed', () => {
      const { controller, readLine } = openNovel((novel) => novel.setPresentation('comms_hud'));
      const { x, width } = readLine('comms-subtitle-text');
      controller.step(10);
      expect(readLine('comms-subtitle-text')).toMatchObject({ text: 'Bob: Oh no!', x, width, lifted: ['n', 'o'] });
    });

    it('shows a line that a game wrote as plain text only', () => {
      const { store, readLine } = openNovel(() => {});
      const { entity } = findSpeechChannel(store, 'main')!;
      store.table(SpeechChannelTable).set(entity, { plainText: 'Plain', visibleChars: 3 });
      expect(readLine('novel-adv-text')).toMatchObject({ text: 'Pla', lifted: [] });
    });
  });

  it('writes a clean utterance-head checkpoint save even when invoked mid-@transition', () => {
    const pbtalk = `
@scene ch01, title="Chapter 1: Rainy Classroom"
@background classroom_evening
@show alice, pose=uniform, face=shy, at=left
@bgm rain_theme

alice: "Stay here until the rain stops." #id:ch01_001

@transition rule=blind_wipe, duration=0.8
  @background rooftop_night
  @show alice, pose=uniform, face=serious, at=center

alice: "The storm cleared." #id:ch01_002
`;
    const compiled = compilePbtalk(pbtalk);
    const meta = extractNovelMetadata(compiled);

    const store = new WorldStore();
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const ctrl = new NovelController({ store, runner, ...meta });
    ctrl.startScene('ch01');

    // Step to utterance 1 and reveal completely
    ctrl.step(1.0);
    expect(getStageProjection(store).background).toBe('classroom_evening');
    expect(getStageProjection(store).transitionActive).toBe(false);

    // Advance into the 0.8s @transition wipe and step halfway (0.4s)
    ctrl.advance();
    ctrl.step(0.4);
    const midStage = getStageProjection(store);
    expect(midStage.transitionActive).toBe(true);
    expect(midStage.transitionRule).toBe('blind_wipe');
    expect(midStage.transitionProgress).toBeCloseTo(0.5, 2);

    // Save mid-transition -> MUST capture clean utterance-head snapshot (ch01_001), NOT dirty wipe!
    const cleanSave = ctrl.saveCleanSlot({ slotId: 'slot_001', note: 'mid-wipe save' });
    expect(cleanSave.chapterTitle).toBe('Chapter 1: Rainy Classroom');
    expect(cleanSave.lineId).toBe('ch01_001');
    expect(cleanSave.previewText).toContain('Stay here until the rain stops.');

    // Load clean save into a brand-new WorldStore + DialogueRunner
    const loadedStore = new WorldStore();
    const loadedRunner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const loadedCtrl = new NovelController({
      store: loadedStore,
      runner: loadedRunner,
      ...meta,
    });

    loadedCtrl.loadCleanSlot(cleanSave.payloadBytes);

    const restoredStage = getStageProjection(loadedStore);
    expect(restoredStage.background).toBe('classroom_evening');
    expect(restoredStage.transitionActive).toBe(false);
    expect(restoredStage.actors['alice']?.face).toBe('shy');
    expect(findSpeechChannel(loadedStore)?.lineId).toBe('ch01_001');
    expect(loadedStore.resource(DialogueConfig).get().currentChapterTitle).toBe(
      'Chapter 1: Rainy Classroom',
    );
  });

  it('performs Backlog Jump time-travel rewind restoring earlier flags, actors, BGM, and backlog via BacklogModalView', () => {
    const RouteFlags = defineResource(
      'RouteFlags',
      { truthCommitted: t.bool(false), trust: t.i32(10) },
      { lifetime: 'session' },
    );

    const pbtalk = `
@scene ch02, title="Chapter 2: Truth"
@background classroom
@bgm calm_piano
@show alice, pose=uniform, face=smile, at=left

alice: "Everything feels peaceful today." #id:ch02_001

@route.commitTruth()
@background rooftop
@bgm dramatic_strings
@show alice, pose=uniform, face=serious, at=center

alice: "Now you know the truth." #id:ch02_002
`;
    const compiled = compilePbtalk(pbtalk);
    const meta = extractNovelMetadata(compiled);
    const store = new WorldStore();
    store.resource(RouteFlags); // register session resource before capturing checkpoints

    const playedVoices: string[] = [];
    const audio: NovelAudioSink = {
      playVoice(_ch, _speaker, asset) {
        playedVoices.push(asset);
      },
    };

    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
      hostProcs: {
        'route.commitTruth': () => {
          store.resource(RouteFlags).set({ truthCommitted: true, trust: 50 });
        },
      },
    });

    const ctrl = new NovelController({ store, runner, audio, ...meta });
    ctrl.startScene('ch02');

    // Play Line 1
    ctrl.step(1.0);
    expect(store.resource(RouteFlags).get().truthCommitted).toBe(false);
    expect(store.resource(RouteFlags).get().trust).toBe(10);
    expect(getStageProjection(store).background).toBe('classroom');
    expect(getStageProjection(store).bgm).toBe('calm_piano');
    expect(getStageProjection(store).actors['alice']?.face).toBe('smile');

    // Advance to Line 2 (host proc mutates RouteFlags + stage changes)
    ctrl.advance();
    ctrl.step(1.0);
    expect(store.resource(RouteFlags).get().truthCommitted).toBe(true);
    expect(store.resource(RouteFlags).get().trust).toBe(50);
    expect(getStageProjection(store).background).toBe('rooftop');
    expect(getStageProjection(store).bgm).toBe('dramatic_strings');
    expect(getStageProjection(store).actors['alice']?.face).toBe('serious');
    expect(store.table(BacklogTable).count).toBe(2);

    // Mount BacklogModalView and click Voice Replay + Jump Here for entry seq=1!
    const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(
      <BacklogModalView
        open={true}
        onReplayVoice={(seq) => ctrl.replayBacklogVoice(seq)}
        onJumpToEntry={(seq) => ctrl.jumpToBacklogEntry(seq)}
      />,
    );
    gui.render();

    const voiceBtn1 = gui.findNodeById('backlog-voice-1')!;
    expect(voiceBtn1).not.toBeNull();
    const prevVoiceCount = playedVoices.length;
    gui.pointerClick(voiceBtn1.rect.x + 5, voiceBtn1.rect.y + 5);
    expect(playedVoices.length).toBe(prevVoiceCount + 1);
    expect(playedVoices[playedVoices.length - 1]).toBe('voices/ch02_001');

    const jumpBtn1 = gui.findNodeById('backlog-jump-1')!;
    expect(jumpBtn1).not.toBeNull();
    gui.pointerClick(jumpBtn1.rect.x + 5, jumpBtn1.rect.y + 5);

    // Assert complete time-travel rewind to Line 1!
    expect(store.resource(RouteFlags).get().truthCommitted).toBe(false);
    expect(store.resource(RouteFlags).get().trust).toBe(10);
    expect(getStageProjection(store).background).toBe('classroom');
    expect(getStageProjection(store).bgm).toBe('calm_piano');
    expect(getStageProjection(store).actors['alice']?.face).toBe('smile');
    expect(findSpeechChannel(store)?.lineId).toBe('ch02_001');
    expect(store.table(BacklogTable).count).toBe(1);

    // Line 1 remains marked as read in profile (`lifetime: 'profile'`) even after session rewind!
    const line1Hash = compiled.lines.find((l) => l.id === 'ch02_001')!.stringId;
    expect(isProfileLineRead(store, line1Hash)).toBe(true);

    // The rewind undoes Line 2, so a save now holds Line 1.
    expect(ctrl.checkpoints.getLatest()?.seq).toBe(1);
    expect(ctrl.checkpoints.getBySeq(2)).toBeNull();
  });

  it('runs Scene Replay in an isolated forked WorldStore without mutating main playthrough state', () => {
    const StoryFlags = defineResource(
      'StoryFlags',
      { affection: t.i32(99), route: t.str('true_end') },
      { lifetime: 'session' },
    );

    const pbtalk = `
@scene memory_beach, title="Memory: Summer Beach"
@story.corruptFlag()

alice: "Remember that summer?" #id:mem_001

alice: "Let us go back." #id:mem_002
`;
    const compiled = compilePbtalk(pbtalk);
    const meta = extractNovelMetadata(compiled);

    const mainStore = new WorldStore();
    mainStore.resource(StoryFlags).set({ affection: 99, route: 'true_end' });
    mainStore.resource(DialogueConfig).set({ currentChapterTitle: 'Final Chapter' });

    // Start isolated replay sandbox from Gallery
    let sandboxStoreRef: WorldStore | null = null;
    const replay = startSceneReplay(mainStore, compiled.bytecode, 'memory_beach', {
      fallbackStrings: compiled.stringTable,
      ...meta,
      charsPerSecond: 1000,
      hostProcs: {
        'story.corruptFlag': () => {
          sandboxStoreRef?.resource(StoryFlags).set({ affection: 0, route: 'bad_end' });
        },
      },
    });
    sandboxStoreRef = replay.store;

    replay.step(1.0);
    expect(replay.store.resource(StoryFlags).get().affection).toBe(0);
    expect(replay.store.resource(StoryFlags).get().route).toBe('bad_end');
    expect(findSpeechChannel(replay.store, 'replay')?.lineId).toBe('mem_001');

    // Advance to end and dispose replay
    replay.advance();
    replay.step(1.0);
    replay.advance();
    replay.step(0.1);
    expect(replay.isEnded()).toBe(true);
    replay.dispose();

    // Main playthrough WorldStore MUST be 100% untouched!
    expect(mainStore.resource(StoryFlags).get().affection).toBe(99);
    expect(mainStore.resource(StoryFlags).get().route).toBe('true_end');
    expect(mainStore.resource(DialogueConfig).get().currentChapterTitle).toBe('Final Chapter');
    expect(findSpeechChannel(mainStore, 'replay')).toBeNull();
    expect(mainStore.table(BacklogTable).count).toBe(0);
  });

  it('projects the exact same WorldStore dialogue state from novel_window to comms_hud and keeps MouseLeft free for FPS Fire', () => {
    const pbtalk = `
@scene combat_comms, title="Sector 7 Skirmish"

alice(serious) "Operator":
"Hostiles incoming from the north ridge!" #id:comms_001
`;
    const compiled = compilePbtalk(pbtalk);
    const meta = extractNovelMetadata(compiled);
    const store = new WorldStore();
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const ctrl = new NovelController({ store, runner, ...meta });
    ctrl.startScene('combat_comms');
    ctrl.step(1.0);

    const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(<DialoguePresenterView />);

    // 1. Default presentation: full bottom NovelWindowView
    let cmds = gui.render();
    expect(gui.findNodeById('novel-adv-window')).not.toBeNull();
    expect(gui.findNodeById('comms-portrait-wipe')).toBeNull();
    expect(getTextByNodeId(cmds, 'novel-speaker-name')).toBe('Operator');

    // 2. Seamlessly switch to comms_hud (FPS-while-talking) without touching the script!
    store.advanceTick();
    ctrl.setPresentation('comms_hud');
    cmds = gui.render();
    expect(gui.findNodeById('novel-adv-window')).toBeNull();
    const wipe = gui.findNodeById('comms-portrait-wipe')!;
    const subtitle = gui.findNodeById('comms-subtitle-bar')!;
    expect(wipe).not.toBeNull();
    expect(subtitle).not.toBeNull();
    // Top-right position check (x near right edge, y near top)
    expect(wipe.rect.x).toBeGreaterThan(900);
    expect(wipe.rect.y).toBeLessThan(100);
    expect(getTextByNodeId(cmds, 'comms-subtitle-text')).toContain(
      'Hostiles incoming from the north ridge!',
    );

    // 3. ActionMap orthogonality: CommsOverlay leaves MouseLeft free for FPS Fire!
    const fpsContext: InputContext = {
      id: 'fps.combat',
      priority: 10,
      bindings: [
        { action: 'Fire', sources: [{ type: 'mouseButton', button: 0 }] },
      ],
    };

    const actionStack = new ActionMapStack();
    actionStack.push(fpsContext);
    actionStack.push(createCommsOverlayActionMap());

    const keys = new Set<KeyCode>(['KeyF']);
    const buttons = new Set<number>([0]); // MouseLeft held
    const input = createMockInputDevice(keys, buttons);
    actionStack.update(input);

    // Both FPS Fire (MouseLeft) and Comms DialogueAdvance (KeyF) fire concurrently!
    expect(actionStack.isDown('Fire')).toBe(true);
    expect(actionStack.isDown(NOVEL_ACTIONS.DialogueAdvance)).toBe(true);

    // Switching to modal VN map consumes MouseLeft as DialogueAdvance and blocks FPS Fire
    actionStack.push(createNovelModalActionMap());
    actionStack.update(createMockInputDevice(new Set(), new Set([0])));
    expect(actionStack.isDown('Fire')).toBe(false);
    expect(actionStack.isDown(NOVEL_ACTIONS.DialogueAdvance)).toBe(true);
  });

  it('groups CG gallery expression diffs under 1 slot and supports ChoiceOverlayView & SaveLoadScreenView', () => {
    const store = new WorldStore();

    // Register 4 expression variations grouped under 1 CG gallery slot
    registerCgGroup(
      store,
      'cg_rain_classroom',
      ['shy', 'smile', 'tears', 'blush'],
      'Rainy Classroom',
    );
    expect(getCgGalleryGroups(store)).toHaveLength(1);
    expect(getCgGalleryGroups(store)[0]!.isSlotUnlocked).toBe(false);

    unlockCgDiff(store, 'cg_rain_classroom', 'shy', 1000);
    unlockCgDiff(store, 'cg_rain_classroom', 'blush', 2000);

    const groups = getCgGalleryGroups(store);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.totalDiffs).toBe(4);
    expect(groups[0]!.unlockedCount).toBe(2);
    expect(groups[0]!.isSlotUnlocked).toBe(true);
    expect(groups[0]!.diffs.filter((d) => d.unlocked).map((d) => d.diffId)).toEqual([
      'shy',
      'blush',
    ]);

    // Test ChoiceOverlayView + SaveLoadScreenView interaction
    const pbtalk = `
@scene branch, title="Fork"
> Take left path #id:c_left
  alice: "Left!" #id:res_left
> Take right path #id:c_right
  alice: "Right!" #id:res_right
`;
    const compiled = compilePbtalk(pbtalk);
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const ctrl = new NovelController({ store, runner, ...extractNovelMetadata(compiled) });
    ctrl.startScene('branch');
    ctrl.step(0.1);

    const onSave = vi.fn();
    const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(
      <>
        <ChoiceOverlayView onSelectChoice={(idx) => ctrl.selectChoice(idx)} />
        <SaveLoadScreenView
          slots={[
            { slotId: 's1', label: 'Slot 1', empty: true },
          ]}
          onSaveSlot={onSave}
        />
      </>,
    );
    gui.render();

    // Click second choice button while SaveLoadScreenView is closed
    const choice1 = gui.findNodeById('choice-btn-1')!;
    expect(choice1).not.toBeNull();
    gui.pointerClick(choice1.rect.x + 10, choice1.rect.y + 10);
    ctrl.step(1.0);
    expect(findSpeechChannel(store)?.lineId).toBe('res_right');

    // Now open SaveLoadScreenView via DialogueConfig and click Save button
    store.advanceTick();
    store.resource(DialogueConfig).set({ saveMenuOpen: true });
    gui.render();
    const saveBtn = gui.findNodeById('slot-action-s1')!;
    expect(saveBtn).not.toBeNull();
    gui.pointerClick(saveBtn.rect.x + 10, saveBtn.rect.y + 10);
    expect(onSave).toHaveBeenCalledWith('s1');
  });

  it('reactively updates NovelWindowView and ChoiceOverlayView via NovelSkinResource (dimensions, typography, colors, waitIndicator, Box -> NineSlice)', () => {
    const pbtalk = `
@scene skin_demo, title="Skinning Demo"
alice: "Custom skins apply live without changing TSX!" #id:skin_001
> Option Alpha #id:skin_c1
  alice: "Alpha chosen." #id:skin_r1
> Option Beta #id:skin_c2
  alice: "Beta chosen." #id:skin_r2
`;
    const compiled = compilePbtalk(pbtalk);
    const store = new WorldStore();
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const ctrl = new NovelController({ store, runner, ...extractNovelMetadata(compiled) });
    ctrl.startScene('skin_demo');
    ctrl.step(1.0);

    const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(
      <>
        <NovelWindowView />
        <ChoiceOverlayView onSelectChoice={(i) => ctrl.selectChoice(i)} />
      </>,
    );

    // 1. Default 'midnight-slate' renders vector rect box with default dimensions
    let cmds = gui.render();
    let winNode = gui.findNodeById('novel-adv-window')!;
    expect(winNode.rect.height).toBe(DEFAULT_NOVEL_SKIN.window.height);
    expect(winNode.rect.x).toBe(DEFAULT_NOVEL_SKIN.window.marginX);
    expect(winNode.rect.width).toBe(1280 - DEFAULT_NOVEL_SKIN.window.marginX * 2);
    expect(cmds.find((c) => c.kind === 'rect' && c.nodeId === 'novel-adv-window')).toBeDefined();
    expect(cmds.find((c) => c.kind === 'nineSlice' && c.nodeId === 'novel-adv-window')).toBeUndefined();
    expect(getTextByNodeId(cmds, 'novel-wait-indicator')).toBe('▼');

    // 2. Live NovelSkinResource update changes dimensions, padding, colors, typography & waitIndicator
    store.advanceTick();
    setNovelSkin(store, {
      window: {
        height: 260,
        marginX: 120,
        marginBottom: 40,
        padding: 30,
        backgroundColor: '#1a1025',
      },
      typography: {
        fontFamily: 'Mincho, serif',
        fontSize: 24,
        lineHeight: 34,
        textColor: '#ffeedd',
        waitIndicator: '★',
        waitIndicatorColor: '#ffcc00',
      },
    });
    cmds = gui.render();

    winNode = gui.findNodeById('novel-adv-window')!;
    expect(winNode.rect).toEqual({
      x: 120,
      y: 720 - 40 - 260,
      width: 1280 - 240,
      height: 260,
    });
    const rectCmd = cmds.find((c) => c.kind === 'rect' && c.nodeId === 'novel-adv-window');
    expect(rectCmd && rectCmd.kind === 'rect' ? rectCmd.color : null).toEqual(parseColor('#1a1025'));

    const textCmd = cmds.find((c) => c.kind === 'text' && c.nodeId === 'novel-adv-text');
    expect(textCmd).toBeDefined();
    if (textCmd && textCmd.kind === 'text') {
      expect(textCmd.fontFamily).toBe('Mincho, serif');
      expect(textCmd.fontSize).toBe(24);
      expect(textCmd.lineHeight).toBe(34);
      expect(textCmd.color).toEqual(parseColor('#ffeedd'));
      expect(textCmd.x).toBe(120 + 30); // marginX + padding
    }
    expect(getTextByNodeId(cmds, 'novel-wait-indicator')).toBe('★');

    // 3. Apply 'classic-9slice' preset -> switches Box rect to NineSlice draw command for BOTH window & choices!
    store.advanceTick();
    applyNovelSkinPreset(store, 'classic-9slice');
    cmds = gui.render();

    const nineWin = cmds.find((c) => c.kind === 'nineSlice' && c.nodeId === 'novel-adv-window');
    expect(nineWin).toBeDefined();
    if (nineWin && nineWin.kind === 'nineSlice') {
      expect(nineWin.texture).toBe('ui/classic_window_frame');
      expect(nineWin.slices).toEqual([24, 24, 24, 24]);
    }
    expect(cmds.find((c) => c.kind === 'rect' && c.nodeId === 'novel-adv-window')).toBeUndefined();
    expect(getTextByNodeId(cmds, 'novel-wait-indicator')).toBe('▸');

    // Advance to choices and verify ChoiceOverlayView also emits NineSlice draw commands
    ctrl.advance();
    ctrl.step(0.1);
    store.advanceTick();
    cmds = gui.render();
    const choiceNine = cmds.find((c) => c.kind === 'nineSlice' && c.nodeId === 'choice-btn-0');
    expect(choiceNine).toBeDefined();
    if (choiceNine && choiceNine.kind === 'nineSlice') {
      expect(choiceNine.texture).toBe('ui/classic_choice_frame');
      expect(choiceNine.slices).toEqual([16, 16, 16, 16]);
      expect(choiceNine.width).toBe(NOVEL_SKIN_PRESETS['classic-9slice'].choice.width);
    }
  });

  it('round-trips a skin as JSON with partial overrides and supports per-view skin prop override', () => {
    // Partial JSON referencing a presetId inherits preset defaults and overlays partial fields
    const partialJson = JSON.stringify({
      presetId: 'literary-ivory',
      window: { height: 245, borderRadius: 16 },
      typography: { waitIndicator: '❖' },
    });

    const parsed = parseNovelSkinJson(partialJson);
    expect(parsed.presetId).toBe('literary-ivory');
    expect(parsed.window.height).toBe(245);
    expect(parsed.window.borderRadius).toBe(16);
    expect(parsed.window.backgroundColor).toBe(
      NOVEL_SKIN_PRESETS['literary-ivory'].window.backgroundColor,
    );
    expect(parsed.typography.fontFamily).toBe(
      NOVEL_SKIN_PRESETS['literary-ivory'].typography.fontFamily,
    );
    expect(parsed.typography.waitIndicator).toBe('❖');

    // Full serialize -> parse round-trip preserves all tokens cleanly
    const roundTripped = parseNovelSkinJson(serializeNovelSkinJson(parsed));
    expect(roundTripped).toEqual(parsed);

    // Store persistence + per-view prop override
    const store = new WorldStore();
    setNovelSkin(store, mergeNovelSkin(NOVEL_SKIN_PRESETS['tactical-comms'], {
      comms: { subtitleFontSize: 22 },
    }));
    const stored = getNovelSkin(store);
    expect(stored.presetId).toBe('tactical-comms');
    expect(stored.comms.subtitleFontSize).toBe(22);
    expect(stored.comms.accentColor).toBe(NOVEL_SKIN_PRESETS['tactical-comms'].comms.accentColor);

    const pbtalk = `@scene s\nalice: "Comms check." #id:c1\n`;
    const compiled = compilePbtalk(pbtalk);
    const runner = new DialogueRunner({
      pbc: compiled.bytecode,
      fallbackStrings: compiled.stringTable,
      charsPerSecond: 1000,
    });
    const ctrl = new NovelController({ store, runner, ...extractNovelMetadata(compiled) });
    ctrl.setPresentation('comms_hud');
    ctrl.startScene('s');
    ctrl.step(1.0);

    const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(<DialoguePresenterView skin={{ comms: { subtitleFontSize: 26 } }} />);
    const cmds = gui.render();
    const subCmd = cmds.find((c) => c.kind === 'text' && c.nodeId === 'comms-subtitle-text');
    expect(subCmd && subCmd.kind === 'text' ? subCmd.fontSize : 0).toBe(26);
  });

  it('scrolls a backlog and an NVL page that do not fit, starting at their latest lines', () => {
    const store = new WorldStore();
    const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`);
    lines.forEach((text, i) => {
      store.table(BacklogTable).insert(store.spawn(), { seq: i + 1, text });
    });
    store.table(SpeechChannelTable).insert(store.spawn(), {
      channelId: 'main',
      plainText: 'Line 30',
      visibleChars: 7,
      nvlBuffer: encodeNvlParagraphs(lines),
    });
    store.resource(DialogueConfig).set({ mode: 'nvl' });

    for (const [view, id] of [
      [<BacklogModalView open />, 'backlog-scroll'],
      [<NovelWindowView />, 'novel-nvl-paragraphs'],
    ] as const) {
      const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
      gui.mount(view);
      gui.render();
      const list = (): LayoutNode => gui.findNodeById(id)!;
      const { maxScrollY } = list();
      expect(maxScrollY).toBeGreaterThan(0);
      expect(list().scrollY).toBe(maxScrollY);

      gui.pointerWheel(640, 360, -100);
      gui.render();
      expect(list().scrollY).toBe(maxScrollY - 100);
      gui.pointerWheel(640, 360, -100000);
      gui.render();
      expect(list().scrollY).toBe(0);
    }
  });

  it('keeps the Up and Down buttons of the backlog within its lines', () => {
    const store = new WorldStore();
    for (let seq = 1; seq <= 30; seq++) store.table(BacklogTable).insert(store.spawn(), { seq, text: `Line ${seq}` });
    const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
    gui.mount(<BacklogModalView open />);
    gui.render();
    const press = (id: string): number => {
      const { rect } = gui.findNodeById(id)!;
      gui.pointerClick(rect.x + 5, rect.y + 5);
      gui.render();
      return gui.findNodeById('backlog-scroll')!.scrollY;
    };
    const bottom = gui.findNodeById('backlog-scroll')!.scrollY;
    expect(press('backlog-scroll-down')).toBe(bottom);
    expect(press('backlog-scroll-up')).toBeLessThan(bottom);
  });
});

describe('the project theme on the novel views', () => {
  it('wins over the skin of the code, from its tokens and its novel section', () => {
    const store = new WorldStore();
    setNovelSkin(store, { window: { borderRadius: 1, height: 111 }, typography: { textColor: '#111111' } });
    let skin: NovelSkin | undefined;
    const gui = new GuiRoot({ store });
    function Probe() {
      skin = useNovelSkin();
      return null;
    }
    gui.mount(<Probe />);
    setProjectTheme({ tokens: { textColor: '#222222', panelBorderRadius: 2 }, novel: { window: { borderRadius: 3 } } });
    gui.render();
    setProjectTheme(null);
    expect(skin?.typography.textColor).toBe('#222222');
    expect(skin?.window).toMatchObject({ borderRadius: 3, height: 111 });
  });
});
