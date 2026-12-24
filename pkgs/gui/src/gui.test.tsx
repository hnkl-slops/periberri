import { describe, expect, it, vi } from 'vitest';
import {
  ActionMapStack,
  ProcedureRegistry,
  WorldStore,
  defineProcedure,
  defineResource,
  defineTable,
  t,
} from '@periberri/core';
import { HeadlessInputDevice } from '@periberri/hal';
import {
  ArcRing,
  Box,
  Button,
  Col,
  DEFAULT_GUI_THEME,
  Dialog,
  GUI_THEME_PRESETS,
  GuiRoot,
  Kbd,
  Meter,
  NineSlice,
  NumberInput,
  Row,
  ScrollView,
  Select,
  Slider,
  Spacer,
  Sprite,
  Surface,
  Text,
  VectorGraphic,
  getGuiTheme,
  measureTextIntrinsic,
  mergeGuiTheme,
  wrapTextLines,
  parseColor,
  parseGuiThemeJson,
  serializeGuiThemeJson,
  setGuiTheme,
  useAction,
  useEffect,
  useGuiTheme,
  useMemo,
  useProcedure,
  useRef,
  useResource,
  useSpring,
  useState,
  useTableRows,
  type GuiDrawCommand,
  type GuiRenderTarget,
} from './index.ts';

describe('@periberri/gui', () => {
  it('renders TSX primitives to flat GuiDrawCommands and submits to structural GuiRenderTarget', () => {
    const store = new WorldStore();
    const submitted: { cmds: readonly GuiDrawCommand[]; w: number; h: number }[] = [];
    const renderTarget: GuiRenderTarget = {
      submitGuiCommands(cmds, w, h) {
        submitted.push({ cmds, w, h });
      },
    };

    function Hud() {
      return (
        <Col id="root" style={{ width: 800, height: 600, padding: 20, gap: 12 }}>
          <NineSlice
            id="panel"
            texture="ui_frame"
            slices={[12, 12, 12, 12]}
            style={{ width: 300, height: 120, padding: 16 }}
          >
            <Row style={{ gap: 8, alignItems: 'center' }}>
              <Sprite id="icon" texture="avatar_alice" style={{ width: 48, height: 48 }} />
              <Text id="title" fontSize={20} color="#ffffff">
                PeriBerri HUD
              </Text>
            </Row>
          </NineSlice>
          <ScrollView id="scroll" scrollY={10} style={{ width: 300, height: 100 }}>
            <Text id="item1">Entry 1</Text>
          </ScrollView>
        </Col>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 800, viewportHeight: 600, renderTarget });
    gui.mount(<Hud />);
    const cmds = gui.render();

    expect(submitted.length).toBe(1);
    expect(submitted[0]!.w).toBe(800);
    expect(submitted[0]!.h).toBe(600);

    const kinds = cmds.map((c) => c.kind);
    expect(kinds).toContain('nineSlice');
    expect(kinds).toContain('sprite');
    expect(kinds).toContain('text');
    expect(kinds).toContain('clipPush');
    expect(kinds).toContain('clipPop');

    const titleCmd = cmds.find((c) => c.kind === 'text' && c.nodeId === 'title');
    expect(titleCmd).toBeDefined();
    if (titleCmd && titleCmd.kind === 'text') {
      expect(titleCmd.text).toBe('PeriBerri HUD');
      expect(titleCmd.fontSize).toBe(20);
    }
  });

  it('keeps useState local toggle in fiber slots without dirtying WorldStore', () => {
    const PlayerState = defineResource('PlayerState', { hp: t.i32(100) }, { lifetime: 'session' });
    const store = new WorldStore();
    const res = store.resource(PlayerState);
    const initialTick = store.getChangedTick(PlayerState);
    let effectRuns = 0;
    let effectCleanups = 0;

    function Dropdown() {
      const [open, setOpen] = useState(false);
      const renderCounter = useRef(0);
      renderCounter.current += 1;

      const label = useMemo(() => (open ? 'Menu: OPEN' : 'Menu: CLOSED'), [open]);

      useEffect(() => {
        effectRuns += 1;
        return () => {
          effectCleanups += 1;
        };
      }, [open]);

      return (
        <Col style={{ width: 400, height: 300, padding: 10 }}>
          <Button
            id="toggle-btn"
            label={label}
            style={{ width: 180, height: 40 }}
            onClick={() => setOpen(!open)}
          />
          {open ? <Text id="drawer">Secret Settings</Text> : null}
        </Col>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 400, viewportHeight: 300 });
    gui.mount(<Dropdown />);
    gui.render();

    expect(gui.findNodeById('drawer')).toBeNull();
    expect(effectRuns).toBe(1);
    expect(effectCleanups).toBe(0);

    // Clicking toggles local fiber state without touching WorldStore
    const btn = gui.findNodeById('toggle-btn')!;
    const clicked = gui.pointerClick(btn.rect.x + 10, btn.rect.y + 10);
    expect(clicked).toBe(true);

    gui.render();
    expect(gui.findNodeById('drawer')).not.toBeNull();
    expect(effectRuns).toBe(2);
    expect(effectCleanups).toBe(1);

    // WorldStore resource tick & state remain completely untouched
    expect(store.getChangedTick(PlayerState)).toBe(initialTick);
    expect(res.get().hp).toBe(100);

    // Unmount runs final effect cleanup
    gui.unmount();
    expect(effectCleanups).toBe(2);
  });

  it('reactively updates via useResource, useTableRows, and useProcedure on WorldStore mutation', () => {
    const ScoreRes = defineResource('ScoreRes', { score: t.i32(0), name: t.str('Hero') });
    const InventoryTbl = defineTable('InventoryTbl', { item: t.str('') }, { lifetime: 'session' });
    const AddScore = defineProcedure<{ amount: number }, void>({
      name: 'score.add',
      run({ store }, args) {
        const cur = store.resource(ScoreRes).get().score;
        store.resource(ScoreRes).set({ score: cur + args.amount });
      },
    });

    const store = new WorldStore();
    const procedures = new ProcedureRegistry();
    procedures.register(AddScore);

    function ScoreBoard() {
      const scoreState = useResource(ScoreRes);
      const items = useTableRows(InventoryTbl);
      const addScore = useProcedure(AddScore);

      return (
        <Col style={{ width: 600, height: 400, padding: 16, gap: 8 }}>
          <Text id="score-text">{`${scoreState.name}: ${scoreState.score} (${items.length})`}</Text>
          <Button
            id="add-btn"
            label="+10"
            style={{ width: 100, height: 36 }}
            onClick={() => addScore({ amount: 10 })}
          />
        </Col>
      );
    }

    const gui = new GuiRoot({ store, procedures, viewportWidth: 600, viewportHeight: 400 });
    gui.mount(<ScoreBoard />);
    let cmds = gui.render();
    expect(gui.getRenderCount()).toBe(1);

    const getScoreText = (list: readonly GuiDrawCommand[]) => {
      const c = list.find((x) => x.kind === 'text' && x.nodeId === 'score-text');
      return c && c.kind === 'text' ? c.text : '';
    };
    expect(getScoreText(cmds)).toBe('Hero: 0 (0)');

    // No dirty state -> skips unnecessary reconciliation
    gui.render();
    expect(gui.getRenderCount()).toBe(1);

    // Trigger unidirectional procedure via button click
    const btn = gui.findNodeById('add-btn')!;
    gui.pointerClick(btn.rect.x + 20, btn.rect.y + 10);
    store.advanceTick();
    cmds = gui.render();
    expect(getScoreText(cmds)).toBe('Hero: 10 (0)');

    // Mutate WorldStore directly (e.g. from simulation System)
    store.advanceTick();
    const e1 = store.spawn();
    store.table(InventoryTbl).insert(e1, { item: 'Key' });
    cmds = gui.render();
    expect(getScoreText(cmds)).toBe('Hero: 10 (1)');
  });

  it('computes exact Flexbox geometry (row/col, padding, gap, flexGrow, align, justify, absolute, zIndex, opacity)', () => {
    const store = new WorldStore();

    function LayoutSample() {
      return (
        <Box
          id="container"
          style={{
            width: 500,
            height: 300,
            direction: 'row',
            padding: 20,
            gap: 10,
            alignItems: 'center',
            opacity: 0.8,
          }}
        >
          <Box id="left" style={{ width: 100, height: 60 }} />
          <Box id="middle" style={{ flexGrow: 1, height: 80 }} />
          <Spacer />
          <Box id="right" style={{ width: 80, height: 40, opacity: 0.5 }} />
          <Box
            id="overlay"
            style={{
              position: 'absolute',
              right: 15,
              bottom: 10,
              width: 120,
              height: 50,
              zIndex: 50,
              backgroundColor: '#ff0000',
            }}
          />
        </Box>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 500, viewportHeight: 300 });
    gui.mount(<LayoutSample />);
    const cmds = gui.render();

    // Inner width = 500 - 40 = 460. 4 flow items => 3 gaps = 30.
    // Fixed widths = 100 + 80 = 180. Remaining = 460 - 180 - 30 = 250 split across 2 flexGrow:1 items => 125 each.
    const left = gui.findNodeById('left')!;
    const middle = gui.findNodeById('middle')!;
    const right = gui.findNodeById('right')!;
    const overlay = gui.findNodeById('overlay')!;

    expect(left.rect).toEqual({ x: 20, y: 120, width: 100, height: 60 });
    expect(middle.rect).toEqual({ x: 130, y: 110, width: 125, height: 80 });
    expect(right.rect).toEqual({ x: 400, y: 130, width: 80, height: 40 });
    expect(right.effectiveOpacity).toBeCloseTo(0.4, 5);

    // Absolute overlay: right: 15 => x = 500 - 15 - 120 = 365; bottom: 10 => y = 300 - 10 - 50 = 240
    expect(overlay.rect).toEqual({ x: 365, y: 240, width: 120, height: 50 });
    expect(overlay.effectiveZIndex).toBe(50);

    const overlayCmd = cmds.find((c) => c.kind === 'rect' && c.nodeId === 'overlay');
    expect(overlayCmd).toBeDefined();
    if (overlayCmd && overlayCmd.kind === 'rect') {
      expect(overlayCmd.zIndex).toBe(50);
      expect(overlayCmd.opacity).toBeCloseTo(0.8, 5);
    }
  });

  it('performs 2D spatial D-pad focus navigation and pointer hover/click across grid buttons', () => {
    const store = new WorldStore();
    const clickedIds: string[] = [];
    const focusedLog: string[] = [];

    function GridMenu() {
      return (
        <Col style={{ width: 400, height: 300, padding: 20, gap: 20 }}>
          <Row style={{ gap: 20 }}>
            <Button
              id="btn-tl"
              label="TL"
              style={{ width: 100, height: 50 }}
              onFocus={() => focusedLog.push('btn-tl')}
              onClick={() => clickedIds.push('btn-tl')}
            />
            <Button
              id="btn-tr"
              label="TR"
              style={{ width: 100, height: 50 }}
              onFocus={() => focusedLog.push('btn-tr')}
              onClick={() => clickedIds.push('btn-tr')}
            />
          </Row>
          <Row style={{ gap: 20 }}>
            <Button
              id="btn-bl"
              label="BL"
              style={{ width: 100, height: 50 }}
              onFocus={() => focusedLog.push('btn-bl')}
              onClick={() => clickedIds.push('btn-bl')}
            />
            <Button
              id="btn-br"
              label="BR"
              style={{ width: 100, height: 50 }}
              onFocus={() => focusedLog.push('btn-br')}
              onClick={() => clickedIds.push('btn-br')}
            />
          </Row>
        </Col>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 400, viewportHeight: 300 });
    gui.mount(<GridMenu />);
    gui.render();

    // First D-pad move focuses top-left item
    expect(gui.moveFocus('down')).toBe('btn-tl');
    expect(gui.moveFocus('right')).toBe('btn-tr');
    expect(gui.moveFocus('down')).toBe('btn-br');
    expect(gui.moveFocus('left')).toBe('btn-bl');
    expect(gui.moveFocus('up')).toBe('btn-tl');

    // Activate currently focused button via gamepad confirm
    expect(gui.activateFocused()).toBe(true);
    expect(clickedIds).toEqual(['btn-tl']);
    expect(focusedLog).toEqual(['btn-tl', 'btn-tr', 'btn-br', 'btn-bl', 'btn-tl']);

    // Pointer hover + click on bottom-right button
    const br = gui.findNodeById('btn-br')!;
    expect(gui.pointerMove(br.rect.x + 15, br.rect.y + 15)).toBe('btn-br');
    expect(gui.pointerClick(br.rect.x + 15, br.rect.y + 15)).toBe(true);
    expect(gui.getFocusedId()).toBe('btn-br');
    expect(clickedIds).toEqual(['btn-tl', 'btn-br']);
  });

  it('renders a component again when an action it reads changes', () => {
    const actionMap = new ActionMapStack();
    actionMap.push({ id: 'pad', priority: 1, bindings: [{ action: 'Go', sources: [{ type: 'key', code: 'KeyG' }] }] });
    const input = new HeadlessInputDevice();
    const seen: string[] = [];
    function Light() {
      const { down, justPressed } = useAction('Go');
      seen.push(`${down}:${justPressed}`);
      return <Text>{down ? 'on' : 'off'}</Text>;
    }
    const gui = new GuiRoot({ store: new WorldStore(), actionMap });
    gui.mount(<Light />);
    const frame = (): void => {
      actionMap.update(input);
      gui.render(1 / 60);
      input.endFrame();
    };
    frame();
    frame();
    input.setKey('KeyG', true);
    for (let i = 0; i < 3; i++) frame();
    input.setKey('KeyG', false);
    for (let i = 0; i < 3; i++) frame();
    expect(seen).toEqual(['false:false', 'true:true', 'true:false', 'false:false', 'false:false']);
  });

  it('animates useSpring smoothly across frames and supports Slider & useAction', () => {
    const store = new WorldStore();
    const actionMap = new ActionMapStack();
    const onSliderChange = vi.fn();

    let latestSpringVal = 0;
    let latestActionDown = false;
    let setTargetFn: ((v: number) => void) | null = null;

    function AnimatedPanel() {
      const [target, setTarget] = useState(0);
      setTargetFn = setTarget;
      const springX = useSpring(target, { stiffness: 200, damping: 20 });
      const confirm = useAction('Confirm');
      latestSpringVal = springX;
      latestActionDown = confirm.down;

      return (
        <Col style={{ width: 400, height: 200, padding: 10 }}>
          <Box id="mover" style={{ position: 'absolute', left: springX, top: 10, width: 20, height: 20 }} />
          <Slider
            id="vol-slider"
            value={0.5}
            min={0}
            max={1}
            width={200}
            height={20}
            onChange={onSliderChange}
          />
        </Col>
      );
    }

    const gui = new GuiRoot({ store, actionMap, viewportWidth: 400, viewportHeight: 200 });
    gui.mount(<AnimatedPanel />);
    gui.render(1 / 60);
    expect(latestSpringVal).toBe(0);
    expect(latestActionDown).toBe(false);

    // Trigger spring target change and step frames
    setTargetFn!(100);
    gui.render(1 / 60);
    expect(latestSpringVal).toBeGreaterThan(0);
    expect(latestSpringVal).toBeLessThan(100);

    for (let i = 0; i < 120; i++) {
      gui.render(1 / 60);
    }
    expect(latestSpringVal).toBeCloseTo(100, 1);

    // Click slider at 75% width
    const slider = gui.findNodeById('vol-slider')!;
    gui.pointerClick(slider.rect.x + 150, slider.rect.y + 10);
    expect(onSliderChange).toHaveBeenCalledTimes(1);
    expect(onSliderChange.mock.calls[0]![0]).toBeCloseTo(0.75, 2);
  });

  it('supports data-driven GuiTheme presets, JSON round-trip, WorldStore live updates, and Button 9-slice skinning', () => {
    const store = new WorldStore();

    // JSON round-trip with partial overrides
    const serialized = serializeGuiThemeJson(
      mergeGuiTheme(GUI_THEME_PRESETS['coastal-paper'], {
        accentColor: '#ff5500',
        buttonBorderRadius: 14,
      }),
    );
    const parsed = parseGuiThemeJson(serialized);
    expect(parsed.accentColor).toBe('#ff5500');
    expect(parsed.buttonBorderRadius).toBe(14);
    expect(parsed.fontFamily).toBe(GUI_THEME_PRESETS['coastal-paper'].fontFamily);
    expect(getGuiTheme(store)).toEqual(DEFAULT_GUI_THEME);

    function ThemedScreen() {
      const theme = useGuiTheme();
      return (
        <Col style={{ width: 600, height: 300, padding: 16, gap: 12 }}>
          <Text id="theme-font" fontFamily={theme.fontFamily} color={theme.textColor}>
            Themed Title
          </Text>
          <Button id="themed-btn" label="Confirm" style={{ width: 160, height: 44 }} />
          <Button
            id="override-btn"
            label="Custom"
            style={{ width: 160, height: 44, backgroundColor: '#112233' }}
          />
        </Col>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 600, viewportHeight: 300 });
    gui.mount(<ThemedScreen />);
    let cmds = gui.render();

    // Default 'midnight-slate' emits vector rect for Button
    const defaultBtnCmd = cmds.find((c) => c.kind === 'rect' && c.nodeId === 'themed-btn');
    expect(defaultBtnCmd).toBeDefined();
    if (defaultBtnCmd && defaultBtnCmd.kind === 'rect') {
      expect(defaultBtnCmd.color).toEqual(parseColor(DEFAULT_GUI_THEME.buttonBackgroundColor));
      expect(defaultBtnCmd.borderRadius).toBe(DEFAULT_GUI_THEME.buttonBorderRadius);
    }

    // Explicit style prop still overrides theme backgroundColor
    const overrideCmd = cmds.find((c) => c.kind === 'rect' && c.nodeId === 'override-btn');
    expect(overrideCmd).toBeDefined();
    if (overrideCmd && overrideCmd.kind === 'rect') {
      expect(overrideCmd.color).toEqual(parseColor('#112233'));
    }

    // Switch live in WorldStore to 'classic-frame' preset (uses 9-slice buttonFrameTexture!)
    store.advanceTick();
    setGuiTheme(store, 'classic-frame');
    cmds = gui.render();

    const nineSliceBtn = cmds.find((c) => c.kind === 'nineSlice' && c.nodeId === 'themed-btn');
    expect(nineSliceBtn).toBeDefined();
    if (nineSliceBtn && nineSliceBtn.kind === 'nineSlice') {
      expect(nineSliceBtn.texture).toBe('ui/classic_button_frame');
      expect(nineSliceBtn.slices).toEqual([12, 12, 12, 12]);
    }

    // Partial override on top of active preset + GuiRootOptions.theme overlay
    store.advanceTick();
    setGuiTheme(store, {
      buttonFrameTexture: '',
      buttonBackgroundColor: '#442266',
      buttonBorderRadius: 18,
    });
    cmds = gui.render();

    const patchedBtn = cmds.find((c) => c.kind === 'rect' && c.nodeId === 'themed-btn');
    expect(patchedBtn).toBeDefined();
    if (patchedBtn && patchedBtn.kind === 'rect') {
      expect(patchedBtn.color).toEqual(parseColor('#442266'));
      expect(patchedBtn.borderRadius).toBe(18);
    }

    // GuiRootOptions.theme overlays WorldStore theme
    gui.setTheme({ fontFamily: 'CustomStudioFont' });
    cmds = gui.render();
    const titleCmd = cmds.find((c) => c.kind === 'text' && c.nodeId === 'theme-font');
    expect(titleCmd && titleCmd.kind === 'text' ? titleCmd.fontFamily : '').toBe(
      'CustomStudioFont',
    );
  });

  it('parses modern CSS rgb(r g b / a) colors and centers widgets via percentage offsets + anchorX/anchorY', () => {
    const slashAlpha = parseColor('rgb(255 255 255 / 0.85)');
    expect(slashAlpha[0]).toBeCloseTo(1, 5);
    expect(slashAlpha[1]).toBeCloseTo(1, 5);
    expect(slashAlpha[2]).toBeCloseTo(1, 5);
    expect(slashAlpha[3]).toBeCloseTo(0.85, 5);

    const pctAlpha = parseColor('rgb(255 0 128 / 50%)');
    expect(pctAlpha[0]).toBeCloseTo(1, 5);
    expect(pctAlpha[1]).toBeCloseTo(0, 5);
    expect(pctAlpha[2]).toBeCloseTo(128 / 255, 4);
    expect(pctAlpha[3]).toBeCloseTo(0.5, 5);

    expect(parseColor('rgb(0 255 0)')).toEqual([0, 1, 0, 1]);

    // nowrap prevents wrapping on width unless \n is present
    const wrapped = measureTextIntrinsic('AMMO 030 / 120 READY', 16, 20, 60, { nowrap: false });
    const singleLine = measureTextIntrinsic('AMMO 030 / 120 READY', 16, 20, 60, { nowrap: true });
    const explicitBreak = measureTextIntrinsic('LINE A\nLINE B', 16, 20, 60, { nowrap: true });
    expect(wrapped.height).toBeGreaterThan(20);
    expect(singleLine.height).toBe(20);
    expect(singleLine.width).toBeGreaterThan(60);
    expect(explicitBreak.height).toBe(40);

    const store = new WorldStore();
    function CenteredHud() {
      return (
        <Box id="screen" style={{ width: 1000, height: 600 }}>
          <Box
            id="crosshair-card"
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              anchorX: 0.5,
              anchorY: 0.5,
              width: 200,
              height: 80,
              backgroundColor: 'rgb(15 23 42 / 0.85)',
            }}
          />
          <Box
            id="bottom-bar"
            style={{
              position: 'absolute',
              left: '50%',
              bottom: '5%',
              anchorX: 0.5,
              anchorY: 0,
              width: 300,
              height: 40,
            }}
          />
          <Box
            id="stretched-banner"
            style={{
              position: 'absolute',
              left: '10%',
              right: '10%',
              top: '10%',
              height: 50,
            }}
          />
        </Box>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 1000, viewportHeight: 600 });
    gui.mount(<CenteredHud />);
    gui.render();

    // 50% of 1000 = 500 - 0.5*200 = 400; 50% of 600 = 300 - 0.5*80 = 260
    expect(gui.findNodeById('crosshair-card')!.rect).toEqual({
      x: 400,
      y: 260,
      width: 200,
      height: 80,
    });
    // bottom: 5% of 600 = 30 => y = 600 - 30 - 40 = 530; x = 500 - 150 = 350
    expect(gui.findNodeById('bottom-bar')!.rect).toEqual({
      x: 350,
      y: 530,
      width: 300,
      height: 40,
    });
    // left: 100, right: 100 => width = 800; top: 60
    expect(gui.findNodeById('stretched-banner')!.rect).toEqual({
      x: 100,
      y: 60,
      width: 800,
      height: 50,
    });
  });

  it('emits balanced transformPush/transformPop, rich text/box styles, vector shapes, and surface commands', () => {
    const store = new WorldStore();
    const paintFn = vi.fn();

    function RichHud() {
      return (
        <Box id="hud" style={{ width: 800, height: 600 }}>
          <Box
            id="weapon-cluster"
            style={{
              position: 'absolute',
              right: 24,
              bottom: 24,
              width: 220,
              height: 90,
              scale: 1.25,
              rotation: 0.1,
              translateX: -8,
              translateY: -4,
              transformOrigin: [0, 1],
              backgroundGradient: {
                kind: 'linear',
                angleDeg: 90,
                stops: [
                  { offset: 0, color: 'rgb(15 23 42 / 0.9)' },
                  { offset: 1, color: 'rgb(59 130 246 / 0.4)' },
                ],
              },
              boxShadow: { color: 'rgb(0 0 0 / 0.6)', blur: 16, offsetY: 4 },
            }}
          >
            <Text
              id="ammo-counter"
              fontSize={28}
              fontWeight="bold"
              fontStyle="italic"
              letterSpacing={2}
              tabularNums
              nowrap
              textShadow={{ color: '#000000', blur: 6, offsetX: 1, offsetY: 2 }}
              textStroke={{ color: '#111827', width: 2 }}
            >
              030 / 120
            </Text>
            <ArcRing
              id="reload-ring"
              size={48}
              radius={18}
              startAngle={-Math.PI / 2}
              endAngle={Math.PI * 1.5}
              progress={0.5}
              strokeWidth={4}
            />
          </Box>
          <VectorGraphic
            id="reticle"
            width={40}
            height={40}
            shapes={[
              { kind: 'circle', cx: 20, cy: 20, r: 3, fillColor: '#22c55e' },
              {
                kind: 'line',
                x1: 0,
                y1: 20,
                x2: 12,
                y2: 20,
                strokeColor: '#22c55e',
                strokeWidth: 2,
                dash: [2, 2],
              },
              {
                kind: 'polygon',
                points: [
                  [20, 2],
                  [24, 8],
                  [16, 8],
                ],
                fillColor: '#22c55e',
              },
            ]}
          />
          <Surface
            id="minimap"
            width={160}
            height={160}
            borderRadius={80}
            onPaint={paintFn}
            style={{ position: 'absolute', left: 20, top: 20 }}
          />
        </Box>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 800, viewportHeight: 600 });
    gui.mount(<RichHud />);
    const cmds = gui.render();

    const pushIdx = cmds.findIndex(
      (c) => c.kind === 'transformPush' && c.nodeId === 'weapon-cluster',
    );
    const popIdx = cmds.findIndex(
      (c) => c.kind === 'transformPop' && c.nodeId === 'weapon-cluster',
    );
    const clusterRectIdx = cmds.findIndex(
      (c) => c.kind === 'rect' && c.nodeId === 'weapon-cluster',
    );
    const ammoIdx = cmds.findIndex((c) => c.kind === 'text' && c.nodeId === 'ammo-counter');
    const ringIdx = cmds.findIndex((c) => c.kind === 'vector' && c.nodeId === 'reload-ring');

    expect(pushIdx).toBeGreaterThanOrEqual(0);
    expect(clusterRectIdx).toBeGreaterThan(pushIdx);
    expect(ammoIdx).toBeGreaterThan(pushIdx);
    expect(ringIdx).toBeGreaterThan(pushIdx);
    expect(popIdx).toBeGreaterThan(ringIdx);

    const pushCmd = cmds[pushIdx]!;
    if (pushCmd.kind === 'transformPush') {
      expect(pushCmd.scaleX).toBe(1.25);
      expect(pushCmd.scaleY).toBe(1.25);
      expect(pushCmd.rotation).toBeCloseTo(0.1, 5);
      expect(pushCmd.translateX).toBe(-8);
      expect(pushCmd.translateY).toBe(-4);
      expect(pushCmd.transformOrigin).toEqual([0, 1]);
    }

    const rectCmd = cmds[clusterRectIdx]!;
    if (rectCmd.kind === 'rect') {
      expect(rectCmd.backgroundGradient?.kind).toBe('linear');
      expect(rectCmd.backgroundGradient?.angleDeg).toBe(90);
      expect(rectCmd.backgroundGradient?.stops.length).toBe(2);
      expect(rectCmd.boxShadow?.blur).toBe(16);
    }

    const textCmd = cmds[ammoIdx]!;
    if (textCmd.kind === 'text') {
      expect(textCmd.fontWeight).toBe('bold');
      expect(textCmd.fontStyle).toBe('italic');
      expect(textCmd.letterSpacing).toBe(2);
      expect(textCmd.tabularNums).toBe(true);
      expect(textCmd.nowrap).toBe(true);
      expect(textCmd.textShadow?.blur).toBe(6);
      expect(textCmd.textStroke?.width).toBe(2);
    }

    const ringCmd = cmds[ringIdx]!;
    if (ringCmd.kind === 'vector') {
      expect(ringCmd.shapes.length).toBe(2);
      const progressArc = ringCmd.shapes[1]!;
      expect(progressArc.kind).toBe('arc');
      if (progressArc.kind === 'arc') {
        expect(progressArc.endAngle).toBeCloseTo(Math.PI * 0.5, 5);
      }
    }

    const surfaceCmd = cmds.find((c) => c.kind === 'surface' && c.nodeId === 'minimap');
    expect(surfaceCmd).toBeDefined();
    if (surfaceCmd && surfaceCmd.kind === 'surface') {
      expect(surfaceCmd.width).toBe(160);
      expect(surfaceCmd.height).toBe(160);
      expect(surfaceCmd.borderRadius).toBe(80);
      expect(surfaceCmd.onPaint).toBe(paintFn);
    }
  });

  it('supports Slider drag capture, pointerWheel, pointerEvents pass-through, and hitTestInteractive', () => {
    const store = new WorldStore();
    const sliderValues: number[] = [];
    const wheelDeltas: number[] = [];
    const behindClicks: string[] = [];

    function InteractiveHud() {
      const [vol, setVol] = useState(0.1);
      return (
        <Box id="viewport" style={{ width: 800, height: 600 }}>
          <Button
            id="behind-btn"
            label="World Button"
            style={{ position: 'absolute', left: 40, top: 40, width: 140, height: 44 }}
            onClick={() => behindClicks.push('behind')}
          />

          {/* Decorative HUD bar without interactive handlers does NOT block 3D pass-through */}
          <Box
            id="passive-bar"
            style={{
              position: 'absolute',
              left: 300,
              top: 40,
              width: 160,
              height: 24,
              backgroundColor: '#1e293b',
            }}
          />

          {/* Full-screen pointerEvents: 'none' overlay passes clicks to behind-btn except on explicit interactive child */}
          <Box
            id="hud-overlay"
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 20,
            }}
          >
            <Box
              id="passive-overlay-badge"
              style={{
                position: 'absolute',
                left: 40,
                top: 40,
                width: 140,
                height: 44,
                backgroundColor: 'rgb(255 255 255 / 0.1)',
              }}
            >
              <Text>Overlay Text</Text>
            </Box>
            <Slider
              id="drag-slider"
              value={vol}
              min={0}
              max={100}
              step={5}
              width={200}
              height={24}
              style={{ position: 'absolute', left: 100, top: 200 }}
              onChange={(v) => {
                sliderValues.push(v);
                setVol(v);
              }}
            />
            <ScrollView
              id="log-scroll"
              onWheel={(dy) => wheelDeltas.push(dy)}
              style={{ position: 'absolute', left: 100, top: 260, width: 200, height: 120 }}
            >
              <Text>Combat Log Line 1</Text>
            </ScrollView>
          </Box>
        </Box>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 800, viewportHeight: 600 });
    gui.mount(<InteractiveHud />);
    gui.render();

    // Empty viewport and passive decorative HUD bar are NOT interactive (pass through to 3D canvas)
    expect(gui.hitTestInteractive(700, 500)).toBe(false);
    expect(gui.hitTestInteractive(320, 50)).toBe(false);
    expect(gui.pointerDown(700, 500)).toBe(false);

    // Button covered by pointerEvents: 'none' overlay badge IS interactive and receives pointerDown/pointerUp click!
    expect(gui.hitTestInteractive(60, 55)).toBe(true);
    expect(gui.pointerDown(60, 55)).toBe(true);
    expect(gui.pointerUp(60, 55)).toBe(true);
    expect(behindClicks).toEqual(['behind']);

    // Smooth continuous Slider drag via pointerDown -> pointerMove (including clamping outside bounds) -> pointerUp
    const slider = gui.findNodeById('drag-slider')!;
    expect(gui.hitTestInteractive(slider.rect.x + 50, slider.rect.y + 10)).toBe(true);
    expect(gui.pointerDown(slider.rect.x + 50, slider.rect.y + 10)).toBe(true); // 25% => 25
    gui.render();
    gui.pointerMove(slider.rect.x + 150, slider.rect.y + 10); // 75% => 75
    gui.render();
    gui.pointerMove(slider.rect.x + 260, slider.rect.y + 80); // outside right/bottom => clamped to 100!
    gui.render();
    expect(gui.pointerUp(slider.rect.x + 180, slider.rect.y + 10)).toBe(true); // does NOT double-fire onClick!
    expect(sliderValues).toEqual([25, 75, 100]);

    // Wheel event dispatches to ScrollView ancestor
    const scroll = gui.findNodeById('log-scroll')!;
    expect(gui.hitTestInteractive(scroll.rect.x + 20, scroll.rect.y + 20)).toBe(true);
    expect(gui.pointerWheel(scroll.rect.x + 20, scroll.rect.y + 20, 48)).toBe(true);
    expect(wheelDeltas).toEqual([48]);
  });

  it('renders Meter, Kbd, Select, NumberInput, and Dialog primitives with full state & modal blocking', () => {
    const store = new WorldStore();
    const qualityChanges: string[] = [];
    const fovChanges: number[] = [];
    let closeCount = 0;

    function SettingsScreen() {
      const [quality, setQuality] = useState('medium');
      const [fov, setFov] = useState(90);
      const [dialogOpen, setDialogOpen] = useState(true);

      return (
        <Box style={{ width: 800, height: 600, padding: 24, gap: 16 }}>
          <Row style={{ gap: 12, alignItems: 'center' }}>
            {['W', 'A', 'S', 'D'].map((k) => (
              <Kbd key={k} id={`kbd-${k}`}>
                {k}
              </Kbd>
            ))}
            <Meter id="hp-meter" value={0.75} width={200} height={12} />
            <Meter id="boost-meter" value={0.4} orientation="vertical" width={12} height={100} />
          </Row>

          <Select
            id="quality-select"
            value={quality}
            options={[
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'ultra', label: 'Ultra' },
            ]}
            onChange={(next) => {
              qualityChanges.push(next);
              setQuality(next);
            }}
          />

          <NumberInput
            id="fov-input"
            value={fov}
            min={70}
            max={110}
            step={5}
            onChange={(next) => {
              fovChanges.push(next);
              setFov(next);
            }}
          />

          <Dialog
            id="pause-dialog"
            open={dialogOpen}
            title="PAUSED"
            width={360}
            onClose={() => {
              closeCount += 1;
              setDialogOpen(false);
            }}
          >
            <Text id="dialog-body">Match settings</Text>
          </Dialog>
        </Box>
      );
    }

    const gui = new GuiRoot({ store, viewportWidth: 800, viewportHeight: 600 });
    gui.mount(<SettingsScreen />);
    gui.render();

    // Meter horizontal & vertical fill sizes
    expect(gui.findNodeById('hp-meter-fill')!.rect.width).toBeCloseTo(150, 2);
    expect(gui.findNodeById('boost-meter-fill')!.rect.height).toBeCloseTo(40, 2);
    expect(gui.findNodeById('boost-meter-fill')!.rect.y).toBeCloseTo(
      gui.findNodeById('boost-meter')!.rect.y + 60,
      2,
    );

    // Dialog card is centered at 50%/50% with anchor 0.5/0.5 and blocks hitTestInteractive everywhere
    const card = gui.findNodeById('pause-dialog-card')!;
    expect(card.rect.x).toBeCloseTo(400 - 180, 2);
    expect(gui.hitTestInteractive(10, 10)).toBe(true); // backdrop blocks 3D pass-through
    expect(gui.hitTestInteractive(400, 300)).toBe(true); // card blocks 3D pass-through

    // Clicking inside the dialog card body does NOT trigger backdrop onClose
    gui.pointerClick(card.rect.x + 20, card.rect.y + 20);
    gui.render();
    expect(closeCount).toBe(0);
    expect(gui.findNodeById('pause-dialog-card')).not.toBeNull();

    // Clicking backdrop closes the dialog
    gui.pointerClick(10, 10);
    gui.render();
    expect(closeCount).toBe(1);
    expect(gui.findNodeById('pause-dialog-card')).toBeNull();

    // Open Select dropdown and pick 'ultra'
    const selectTrigger = gui.findNodeById('quality-select')!;
    gui.pointerClick(selectTrigger.rect.x + 10, selectTrigger.rect.y + 10);
    gui.render();
    const ultraOpt = gui.findNodeById('quality-select-option-ultra')!;
    expect(ultraOpt).not.toBeNull();
    gui.pointerClick(ultraOpt.rect.x + 10, ultraOpt.rect.y + 10);
    gui.render();
    expect(qualityChanges).toEqual(['ultra']);
    expect(gui.findNodeById('quality-select-dropdown')).toBeNull();

    // NumberInput increment & decrement
    const incBtn = gui.findNodeById('fov-input-inc')!;
    const decBtn = gui.findNodeById('fov-input-dec')!;
    gui.pointerClick(incBtn.rect.x + 5, incBtn.rect.y + 5);
    gui.render();
    gui.pointerClick(decBtn.rect.x + 5, decBtn.rect.y + 5);
    gui.render();
    expect(fovChanges).toEqual([95, 90]);
  });

  it('wraps text in a Row at the width left for it and gives the Row that height', () => {
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
    gui.mount(
      <Col id="card" style={{ position: 'absolute', left: 0, top: 0, width: 200 }}>
        <Row id="row" style={{ gap: 10 }}>
          <Box style={{ width: 90, height: 10, flexShrink: 0 }} />
          <Text id="words" style={{ flexGrow: 1, fontSize: 10, lineHeight: 20 }}>
            {'あ'.repeat(25)}
          </Text>
        </Row>
        <Box id="below" style={{ width: 10, height: 10 }} />
      </Col>,
    );
    gui.render();
    const words = gui.findNodeById('words')!.rect;
    expect(words.width).toBeCloseTo(100);
    expect(words.height).toBeGreaterThanOrEqual(60);
    expect(words.height % 20).toBe(0);
    expect(gui.findNodeById('row')!.rect.height).toBe(words.height);
    expect(gui.findNodeById('below')!.rect.y).toBe(words.height);
    expect(gui.findNodeById('card')!.rect.height).toBe(words.height + 10);
  });

  it('scrolls a ScrollView by the wheel, from its top to the end of its content', () => {
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
    gui.mount(
      <ScrollView id="list" interactive style={{ position: 'absolute', left: 0, top: 0, width: 100, maxHeight: 100 }}>
        {[0, 1, 2, 3].map((i) => (
          <Box key={i} id={`item-${i}`} style={{ width: 50, height: 40 }} />
        ))}
      </ScrollView>,
    );
    const wheel = (by: number): number => {
      gui.pointerWheel(50, 50, by);
      gui.render();
      return gui.findNodeById('item-0')!.rect.y;
    };
    gui.render();
    expect(gui.findNodeById('list')!.rect.height).toBe(100);
    expect(gui.findNodeById('item-1')!.rect.height).toBe(40);
    expect(wheel(25)).toBe(-25);
    expect(wheel(500)).toBe(-60);
    expect(wheel(-10)).toBe(-50);
    expect(wheel(-500)).toBe(0);
  });

  it('draws a scrollbar thumb only while the content does not fit, and moves it with the scroll', () => {
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
    gui.mount(
      <Row>
        <ScrollView id="long" interactive style={{ width: 100, height: 100, scrollbarColor: '#ff0000' }}>
          <Box style={{ width: 50, height: 200 }} />
        </ScrollView>
        <ScrollView id="short" style={{ width: 100, height: 100, scrollbarColor: '#ff0000' }}>
          <Box style={{ width: 50, height: 40 }} />
        </ScrollView>
      </Row>,
    );
    const thumbs = (id: string) => gui.render().filter((c) => c.kind === 'rect' && c.nodeId === id);
    expect(thumbs('short')).toEqual([]);
    expect(thumbs('long')).toMatchObject([{ y: 4, height: 46 }]);
    gui.pointerWheel(50, 50, 500);
    expect(thumbs('long')).toMatchObject([{ y: 50, height: 46 }]);
  });

  it('hands the shape of a gradient and the backdrop filter of a box to the renderer', () => {
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
    gui.mount(
      <Box
        id="veil"
        style={{
          width: 400,
          height: 300,
          backdropFilter: { saturate: 0.3, contrast: 1.15 },
          backgroundGradient: {
            kind: 'radial',
            shape: 'ellipse',
            stops: [
              { offset: 0, color: '#000000' },
              { offset: 1, color: '#ffffff' },
            ],
          },
        }}
      />,
    );
    expect(gui.render().find((c) => c.kind === 'rect' && c.nodeId === 'veil')).toMatchObject({
      backdropFilter: { saturate: 0.3, contrast: 1.15 },
      backgroundGradient: { kind: 'radial', shape: 'ellipse' },
    });
  });

  it('paints a shader box over its background, under its border and children, and in zIndex order', () => {
    const shader = { code: 'fn shade(input: GuiShaderInput) -> vec4f { return vec4f(1.0); }' };
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
    gui.mount(
      <Box style={{ width: 400, height: 300 }}>
        <Box id="above" style={{ width: 50, height: 50, zIndex: 2, backgroundColor: '#ff0000' }} />
        <Box
          id="painted"
          style={{
            width: 100,
            height: 100,
            opacity: 0.5,
            backgroundColor: '#00ff00',
            borderRadius: 12,
            borderWidth: 2,
            borderColor: '#ffffff',
            shader,
          }}
        >
          <Box id="child" style={{ width: 10, height: 10, backgroundColor: '#0000ff' }} />
        </Box>
      </Box>,
    );
    const drawn = gui.render().filter((c) => c.kind === 'rect' || c.kind === 'shader');
    expect(drawn.map((c) => [c.kind, 'nodeId' in c ? c.nodeId : null])).toEqual([
      ['rect', 'painted'],
      ['shader', 'painted'],
      ['rect', 'painted'],
      ['rect', 'child'],
      ['rect', 'above'],
    ]);
    expect(drawn[0]).toMatchObject({ color: [0, 1, 0, 1], borderRadius: 12 });
    expect(drawn[0]).not.toHaveProperty('borderWidth');
    expect(drawn[1]).toMatchObject({ shader, opacity: 0.5, width: 100, height: 100, borderRadius: 12 });
    expect(drawn[2]).toMatchObject({ color: [0, 0, 0, 0], borderRadius: 12, borderWidth: 2, borderColor: [1, 1, 1, 1] });
  });

  it('hands a filtered element and its children to the filter as one command, with the opacity on the result', () => {
    const filter = { code: 'fn shade(input: GuiShaderInput) -> vec4f { return guiContent(input.position); }' };
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 400, viewportHeight: 300 });
    gui.mount(
      <Box style={{ width: 400, height: 300, opacity: 0.8 }}>
        <Box id="filtered" style={{ width: 100, height: 100, opacity: 0.5, rotation: 1, backgroundColor: '#00ff00', filter }}>
          <Box id="raised" style={{ width: 10, height: 10, zIndex: 5, opacity: 0.5, backgroundColor: '#0000ff' }} />
          <Box id="child" style={{ width: 10, height: 10, backgroundColor: '#0000ff' }} />
        </Box>
        <Box id="after" style={{ width: 50, height: 50, backgroundColor: '#ff0000' }} />
      </Box>,
    );
    const drawn = gui.render();
    expect(drawn.map((c) => c.kind)).toEqual(['transformPush', 'filter', 'transformPop', 'rect']);
    const command = drawn[1]!;
    if (command.kind !== 'filter') throw new Error('Expected a filter');
    expect(command).toMatchObject({ nodeId: 'filtered', filter, opacity: 0.4 });
    expect(command.content.map((c) => [c.kind, 'nodeId' in c && c.nodeId, 'opacity' in c && c.opacity])).toEqual([
      ['rect', 'filtered', 1],
      ['rect', 'child', 1],
      ['rect', 'raised', 0.5],
    ]);
  });

  it('keeps closing punctuation off the start of a line and opening brackets off the end', () => {
    const wide = (segment: string): number => segment.length;
    expect(wrapTextLines('投げる物。次', 4, wide)).toEqual(['投げる', '物。次']);
    expect(wrapTextLines('上限（0で）', 3, wide)).toEqual(['上限', '（0', 'で）']);
  });
});
