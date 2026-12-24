# `@periberri/gui`

In-game UI written in TSX (`jsxImportSource: "@periberri/gui"`), with React-style hooks, Flexbox layout and `WorldStore` bindings. It does not use the DOM.

`GpuGuiRenderer` draws the UI through a `GpuDevice`, in browsers and in native builds.

## Architecture

- **Custom JSX Runtime (`jsx-runtime.ts`)**: Automatic `react-jsx` runtime (`jsx`, `jsxs`, `jsxDEV`, `Fragment`, `JSX` namespace) targeting host UI primitives (`box`, `text`, `sprite`, `nineSlice`, `clip`, `vector`, `surface`) and function components.
- **Clear Separation of Ephemeral vs. World State (`hooks.ts`, `reconciler.ts`)**:
  - **Ephemeral UI state** (`useState`, `useMemo`, `useRef`, `useEffect`, `useSpring`, `useScroll`): stored in per-fiber hook slot arrays and never written to `WorldStore`.
  - **Persistent / simulation state** (`useResource`, `useTable`, `useTableRows`, `useProcedure`): subscribes to `@periberri/core`'s `WorldStore` via `changedTick` and dispatches mutations unidirectionally through `ProcedureDef`s.
  - **Logical actions** (`useAction`): reads frame action state from `ActionMapStack`.
  - **Sticks and buttons on the screen** (`useTouchControls`): gives the state of `TouchControls` of `@periberri/core` to a component that draws them.
- **Yoga Layout (`yogaLayout.ts`)**: `computeLayout` flattens the tree into a numeric spec (`yogaSpec.ts`), has Yoga solve it, and reads back `{ x, y, width, height }` for every node. On top of Flexbox it handles `anchorX`/`anchorY` pivots and the scroll range of `overflow: 'scroll'` columns. The solver in `yogaSolver.ts` is `yoga-layout`, which is WebAssembly loaded with a top-level await, so bundles that include this package must be ES modules. It does not run in a Perry native build, where `yogaSolver.native.ts` takes its place and calls the same version of Yoga in `native/periberri-gui`.
- **Text Measurement & Draw Command Emitter (`layout.ts`)**: Wraps and measures text, and walks the laid-out tree to emit the flat `GuiDrawCommand` list.
- **2D Spatial Focus, Drag Capture & Pass-Through Hit-Testing (`focus.ts`)**: `moveFocus('up' | 'down' | 'left' | 'right')` moves to the nearest control; call it from your own gamepad or keyboard handling. Also pointer drag capture (`pointerDown`, `pointerMove`, `pointerUp`), `pointerWheel`, `pointerEvents: 'auto' | 'none'` pass-through, and `hitTestInteractive(x, y)` for 3D viewport click filtering.
- **Reusable Primitives (`primitives.tsx`)**: `Box`, `Row`, `Col`, `Text`, `Button`, `Slider` (continuous drag), `ScrollView`, `NineSlice`, `Sprite`, `Spacer`, `Meter`, `ArcRing`, `VectorGraphic`, `Surface`, `Kbd`, `Select`, `TextInput`, `NumberInput`, and `Dialog`. `TextInput` is one line with a caret and takes IMEs. Selecting a part of the text and copying are not supported. `GameUi` hands it the keys; a game that drives a `GuiRoot` itself calls `readTextInput(input, scale)` once a frame and leaves the keys alone while `isTyping`.
- **GPU Renderer (`gpu/`)**: `GpuGuiRenderer` implementing `GuiRenderTarget` on a `GpuDevice`. `submitGuiCommands` lowers the commands to instance runs, and `render()` draws them in one pass over the current texture or a texture you pass. `surface` painters run on the GPU through `GuiPainter`. Text is drawn by a `GuiTextRasterizer`: `CanvasTextRasterizer` in browsers, and the system fonts through `native/periberri-gui` in native builds. The renderer picks the one for its platform. Both draw colour emoji in their own colours. When web fonts finish loading, text is measured, laid out and rasterized again on the next frame. `onFontsLoaded()` tells the game, which paints its own pictures again. The two rasterizers use different fonts, so line widths and wrapping differ between a browser and a native build. `backdropFilter` blurs and recolours the picture under a box once `setBackdrop()` is given the `GpuImage` the scene was rendered to, such as a `Scene3DRenderer` render target; the blur is two Gaussian passes over a copy of that texture.
- **Data-Driven UI Theme & Skinning (`theme.ts`)**: JSON-serializable `GuiThemeTokens` with built-in presets (`'midnight-slate'`, `'coastal-paper'`, `'classic-frame'`, `'tactical-amber'`), `WorldStore`-backed `GuiThemeJsonResource` (`lifetime: 'profile'`), `setGuiTheme()` / `getGuiTheme()`, `useGuiTheme()`, and automatic 9-slice button framing (`buttonFrameTexture`) without modifying TSX components.

## Usage

```tsx
import { WorldStore, defineResource, t } from '@periberri/core';
import { Button, Col, GuiRoot, Text, useResource, useState } from '@periberri/gui';

const PlayerHud = defineResource('PlayerHud', { hp: t.i32(100) });

function HudView() {
  const hud = useResource(PlayerHud);
  const [expanded, setExpanded] = useState(false);

  return (
    <Col style={{ width: 1280, height: 720, padding: 24, gap: 12 }}>
      <Text fontSize={24}>{`HP: ${hud.hp}`}</Text>
      <Button
        id="details-btn"
        label={expanded ? 'Hide Details' : 'Show Details'}
        onClick={() => setExpanded(!expanded)}
      />
      {expanded ? <Text>Status: Nominal</Text> : null}
    </Col>
  );
}

const store = new WorldStore();
const root = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
root.mount(<HudView />);
const drawCommands = root.render(1 / 60);
```

## Drawing without a UI

`GpuCanvas` covers the window with a canvas that has the calls of Canvas 2D. It draws through `hal.gpu`, so the same code runs in browsers and in native builds.

```ts
const canvas = new GpuCanvas(hal);

// every frame
canvas.draw((ctx, width, height) => {
  ctx.fillStyle = '#f04a12';
  ctx.fillRect(0, 0, width, height);
});
```

`GuiPainter` lists the calls it has. Inside a UI, `onPaint` of a `Surface` has the same ones.

## Text that is typed and moves

`visibleChars` of a `Text` shows only its first characters. The lines are broken for the whole text, so no word jumps to the next line while it is typed.

`tags` moves the letters in a part of the text. The game declares what a tag does:

```tsx
const wave = defineTextTag({
  name: 'wave',
  args: { strength: 1 },
  move: ({ index }, { strength }, { seconds }) => ({ y: Math.sin(seconds * 5 - index * 0.5) * 5 * strength }),
});

export default defineGame({ textTags: [wave], /* ... */ });

// The line is `はい、[~wave strength=2]たぶん[/~wave]。`
const { plainText, textTags } = useMemo(() => parseInlineMarkup(line), [line]);
<Text tags={textTags} visibleChars={visibleChars}>{plainText}</Text>;
```

- `move` returns how far a letter is from its place, and its angle. It runs for each letter in every frame, while the components are not rendered again.
- `seconds` counts from the first letter in the tag, and `completeSeconds` from the end of the whole text.
- `createState` and `step` are for motions that remember something, such as letters that fall and bump into each other. `step` runs 60 times a second. `examples/06-meme-quest` has one.
- The motions begin again with another text, when less of it is shown than before, and when the `Text` is made anew. Give it another `key` to start the same text again.
- `GameUi` takes the tags from the game. A `GuiRoot` of your own needs `textTags: app.textTags`.
- A tag that is not declared leaves its text as it is, with one warning in the console.

## The UI layers of a scene

`SceneUi` draws the layers that a scene lists in `ui`. The game maps each layer id to a component, and the `props` of the layer go to that component.

```tsx
<SceneUi layers={mounted.ui} components={{ Minimap, Vitals, Menu }} />
```

Each layer covers the viewport and lets the pointer through where it is empty. Its `zOrder` becomes its `zIndex`, and later layers are in front when it is equal. A layer with `"enabled": false` is not drawn. An id without a component, or used twice, is an error.

`defineUiLayer` makes a layer that reads its `props`. They are listed with their defaults, as the columns of a table are, and Studio offers them when the layer is selected.

```tsx
const Minimap = defineUiLayer({ size: t.range(80, 400, 176) }, ({ size }) => <MapView size={size} />);
```

## Layers that Studio edits

A layer in `content/<group>/ui/<name>.ui.tsx` is a component like any other. Studio also shows it as a tree, and edits its code. Scenes list it in `ui` by the name of the component.

```tsx
import { Button, Col, Meter, Text, useProcedureByName, useResource, useUiTexts } from '@periberri/gui';
import { Hero } from '../../../src/hero.ts';

export function Vitals() {
  const hero = useResource(Hero);
  const t = useUiTexts();
  const call = useProcedureByName();
  return (
    <Col id="vitals" style={{ position: 'absolute', left: 24, top: 24, gap: 8 }}>
      <Text>{t('hud-hp', { hp: hero.hp })}</Text>
      <Meter value={hero.hp} max={hero.maxHp} />
      {hero.hp < hero.maxHp && <Button id="heal" label="Heal" onClick={() => call('hero.heal', { by: 10 })} />}
    </Col>
  );
}
```

- Studio reads the first exported component of the file that returns an element, and the last `return` of it.
- `useUiTexts` gives the texts of `locales/`. Pass `texts` to `SceneUi` or `GameUi`, such as a `LocaleTexts`.
- `useProcedureByName` calls a procedure that the game has registered.
- Studio has fields for `Box`, `Row`, `Col`, `ScrollView`, `NineSlice`, `Text`, `Button`, `Sprite`, `Meter`, `Spacer` and the components of the project. The code can use anything.
- `ui/theme.yaml` wins over `style`.

### Components in JSX

A layer needs no registration. Export it, and the `ui` of scenes can name it. The project index finds it, and previews, builds and Run Tests import those that are named.

```tsx
export function Panel({ title, tone = 'calm', children }: { title: string; tone?: 'calm' | 'loud'; children?: GuiChild }) {
  const { hp } = useResource(Hero);
  return <Col style={{ padding: 12 }}><Text>{`${title} ${hp}`}</Text>{children}</Col>;
}
```

- Its props have to be texts, numbers and switches, with their type written in the same file. Studio makes fields of them, and can put the component into a layer. `defineUiLayer` works too, and gives a field its limits.
- One that needs an object of the game goes into `components` of `GameUi` or `SceneUi` instead, under the name for the scenes.
- Two exported components cannot share a name that a scene uses.

`GameUi` draws the layers of the open scene and hands them the pointer:

```ts
onInit(app) {
  ui = new GameUi(app, { texts });
},
onRender(_app, _alpha, frameDt) {
  ui?.render(frameDt);
},
```

A game that has a `GuiRoot` of its own puts `<SceneUi>` into it instead.

## The theme of a project

`content/main/ui/theme.yaml` restyles the GUI over whatever the code says. Studio edits it, and previews, Web builds and native builds start the game with it.

`panelFrameTexture`, `buttonFrameTexture` and the `texture` of `<NineSlice>` and `<Sprite>` take the path of a PNG among the assets, such as `content/main/assets/images/frame.png`. `GpuGuiRenderer` loads it when it is first drawn. A name that is no such path needs `registerTexture`.

```yaml
preset: coastal-paper
tokens:
  accentColor: "#f04a12"
novel:
  window:
    height: 220
elements:
  title-start:
    translateX: 12
    hovered:
      backgroundColor: "#fde047"
```

### Fonts

A `.ttf` or `.otf` file among the assets, such as `content/main/assets/fonts/hand.ttf`, is loaded before the game starts. `fontFamily` names it by the family in the file. `fontFamily` can also name a font of the player's machine, which is not shipped with the game. Of a list, the first font that is there is used. Check that the license of a font allows to ship it before you put it into the project.

- `tokens` are the `GuiThemeTokens` that `useGuiTheme()` gives. `preset` fills in all of them first.
- `elements` are styles by the `id` of an element. `hovered`, `focused` and `pressed` go on top while the element is in that state.
- Other packages read sections of their own with `getProjectTheme()`, as `@periberri/novel` does with `novel`.

A component that asks the theme only for what it draws with lets Studio list just the values that change something.

## A GUI inside a 3D scene

`GuiPanel3D` renders a GUI into a texture and shows it on a plane mesh of a `Scene3D`.

```tsx
const panel = new GuiPanel3D(hal.gpu, { width: 320, height: 200, worldHeight: 1.6, root: { store } });
panel.root.mount(<Menu />);
scene.add(panel.node);

// every frame, before the scene is drawn
const point = panel.pointAt(camera, ndcX, ndcY);
if (point) panel.root.pointerMove(point.x, point.y);
panel.render(dt);
```

`pointAt` maps a screen point to GUI coordinates, or returns null off the panel. Forwarding the pointer and the buttons to `panel.root` is up to the game. `backdropFilter` has no effect on a panel, because the panel has no backdrop. `guiBackdrop` is transparent there for the same reason.

## Shaders

`style.shader` paints a box with WGSL. `style.filter` redraws an element together with its children. Both define `shade`, which returns a colour with its alpha multiplied in.

```tsx
const wave: GuiFilter = {
  code: `fn shade(input: GuiShaderInput) -> vec4f {
    let shift = sin(input.position.y * 0.15 + guiParams[0].x) * 8.0;
    return guiContent(input.position + vec2f(shift, 0.0));
  }`,
  params: new Float32Array(4),
  bleed: 10,
};

<Box style={{ filter: wave }}>...</Box>;
```

- `guiContent(position)` reads the element and its children, in a `filter` only.
- `guiBackdrop(position)` reads the picture given to `setBackdrop()`, in both. `backdropBlur` blurs it first. It does not show the GUI elements behind the box.
- `params` can be changed in place every frame. Keep `code` constant, because each distinct one gets a pipeline of its own.
- `bleed` is how far past the box a filter draws. What reaches farther, such as a wide `boxShadow`, is cut off.
- `zIndex` inside a filtered element orders only what is in it.
- Each filter draws into a texture of its own every frame, so put one filter around a list rather than one on each row.

The comments of `GuiShader` and `GuiFilter` in `src/types.ts` list everything a shader receives.

## Native builds

`installNativeGui(bindings)` connects layout and text to `native/periberri-gui`. `stageNativeProject.mjs` writes that call into the program it generates for every project that imports `@periberri/gui`, so games do not call it.
