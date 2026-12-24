# Studio components

The reusable React components of PeriBerri Studio, with a light theme (`[data-theme="light"]`, default) and a dark theme (`[data-theme="dark"]`) defined in `../theme.css`.

## Overview

- **Stack**: React 19 (`jsx: "react-jsx"`, `jsxImportSource: "react"` — standard DOM React, distinct from `@periberri/gui`), Tailwind CSS v4 utilities, `tailwind-merge`, `tailwind-variants`, `lucide-react`, and `@base-ui/react`.
- **Color tokens**: `studio-canvas`, `studio-sidebar`, `studio-subtle`, `studio-elevated`, `studio-border`, `studio-primary`, `studio-accent`, `studio-warm`, `studio-success`, `studio-danger`.

## Parts

### Utilities (`../utils/`)
- **`cn(...inputs)`** — Conditional class join + `tailwind-merge` conflict resolution.
- **`useEventCallback(fn)`** — Stable callback ref hook for pointer-capture handlers and window listeners.

### Simple parts
- **`Accordion`** & **`AccordionItem`** — Collapsible inspector component sections with built-in **`locked` / `lockReason`** badge for `use` (`RequireComponent`) dependencies.
- **`AutoSaveRing`** — Animated SVG progress/status ring (`"saved" | "saving" | "dirty" | "recovery"`).
- **`Badge`**, **`Button`**, **`IconButton`**, **`Kbd`** — Dense studio buttons, icon toggles, semantic badges, and keycap shortcut hints.
- **`AppIconSelect`** — Chooses the icon of the app from the `.png` and `.icns` files of the project.
- **`PickList`** — A list of names chosen from those the project has, with a way to the code of each.
- **`LanguageList`** — The languages of the project in the Release tab.
- **`FontField`** — Chooses the fonts of a text in the order they are tried, each shown in itself, from the project and the machine.
- **`FileField`** — Chooses a file of given formats from the project's assets, or imports one from the disk in the desktop app.
- **`Checkbox`**, **`Switch`**, **`Select`**, **`SearchSelect`** (for long lists), **`Slider`**, **`ToggleGroup`** — Form and toolbar controls on Base UI.
- **`ColorSwatch`** & **`ColorInput`** — Transparency checkerboard swatch + hex input + system picker & studio preset popover.
- **`CurveEditor`** — Interactive SVG curve editor supporting both:
  - **Cubic-Bézier easing** (`mode="bezier"`): draggable P1/P2 handles with overshoot support, `CURVE_PRESETS` (`linear`, `outQuad`, `inOutSine`, `inQuad`, `inOutQuad`, `outCubic`, `outBack`), and `evaluateCubicBezier`.
  - **ADSR envelope** (`mode="adsr"`): draggable Attack / Decay-Sustain / Release vertices with `ADSR_PRESETS` (`pluck`, `pad`, `percussive`, `organ`).
- **`Dialog`** — Base UI modal dialog with a title, a scrolling body and a footer slot for its buttons.
- **`EmptyState`** — Icon, title and description for an empty pane.
- **`Input`** — Compact text/search input with optional `leftIcon`, `prefix`, `unit`, `clearable`, and `invalid` state.
- **`Menu`** & **`Menubar`** — Base UI menu and menu bar in the look of the studio.
- **`NumberScrubInput`** — Numeric input whose label can be dragged to change the value (`x`/`y`/`z`/`w` color-coded axis labels, `Shift` = 0.1× fine, `Alt` = 10× coarse, click to type).
- **`ScrollArea`**, **`Separator`** — Scroll container with bars that show while in use, and 1px hairlines.
- **`TabsRoot`**, **`TabsList`**, **`TabsTrigger`**, **`TabsContent`** — Controlled/uncontrolled tabs in `underline`, `pills`, and `chrome` studio dock variants.
- **`ToastProvider`** & **`toast()`** — Stacked notifications (`info`, `success`, `warning`, `error`).

### Composite parts
- **`CanvasPane`**, **`DeviceRecoveryOverlay`**, **`FatalErrorOverlay`** — Preview container with a status bar and zoom controls, and two error overlays. Studio does not use the overlays yet.
- **`DesktopMenuBar`** — Tauri title/menu bar with `data-tauri-drag-region`, a `Menubar` with menus passed in as `MenuBarGroup[]` with icons, checkmarks, and shortcut hints, centered `transportSlot` (Play/Pause/Stop/Native Run), `projectTitle`, and `autoSaveSlot`.
- **`CodeEditor`** — Monaco editor of one project file. Editors of the same file share its text and undo history.
- **`ScriptTabs`** — Tabs of the open files, with a mark for unsaved ones.
- **`FilePreviewPane`** — An editor over the Inspector for the file chosen in the project files.
- **`EditorLayerStack`** — Files and names reached by going to a definition, stacked over the right of the editor. The edges of the earlier ones show behind the latest.
- **`NameTargetsView`** — What a name in a script may stand for: pictures, sounds, and the places in the project that write it.
- **`EditingScopeBreadcrumb`** — Clickable scope breadcrumb bar with icons and right-side actions slot.
- **`TestStatusMark`** & **`RunTestsButton`** — How the tests of a file or folder went, and a button to run them.
- **`KeptPane`** — A pane that is hidden rather than removed while another tab is shown, so it keeps its state.
- **`Panel`**, **`PanelHeader`** & **`Section`** — Pane with a header (title, subtitle, actions), and titled sections inside it.
- **`SplitViewContainer`** & **`ResizablePane`** — Pointer-capture horizontal/vertical splitters and pixel-sized dock panes for the 4-pane Studio layout (Left Outliner, Center Viewport/Editor, Right Inspector, Bottom Assets/Console).
- **`TreeView`** — Keyboard-navigable hierarchical tree with icons, visibility eye toggle (`visible` / `onToggleVisibility`), accent color for prefab instances (`isPrefab`), search filtering, selection of several rows with ⌘ and Shift (`selectedIds` / `onSelectMany`), the row under the mouse (`onHover`), custom row actions (`renderActions`) and a mark at the end of a row (`renderMark`), for the Scene Outliner (`World`/`UI`) and Asset Browser.
