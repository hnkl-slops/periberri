/**
 * What Studio's preview and `@periberri/testing` see of the GUI of a running game: the elements on the screen, the theme
 * values in use, and the UI layers with their props.
 */

import { isInspectionOn, registerInspector, type NormalizedField } from '@periberri/core';
import { clipsChildren, findNodesAt, getNodeCorners } from './focus.ts';
import { setProjectTheme } from './projectTheme.ts';
import type { ElementNode, GuiRoot } from './reconciler.ts';
import { GUI_THEME_PRESETS } from './theme.ts';
import { listThemeReads, startRecordingThemeReads } from './themeReads.ts';
import { formatCssColor, parseColor, type ColorInput, type HostNodeType, type JsxSource, type LayoutNode } from './types.ts';
import { replaceUiComponent } from './uiComponents.ts';

export interface InspectedElement {
  /** The `id` it has in the code. Without one, `ui/theme.yaml` cannot name it. */
  readonly id: string | null;
  readonly type: HostNodeType;
  readonly text: string;
  readonly interactive: boolean;
  /** Its style as drawn, with colors as CSS colors and without values that are not plain data. */
  readonly style: Readonly<Record<string, unknown>>;
  /** The box around it, as shares of the width and height of the screen. */
  readonly bounds: ShownBounds;
  /** The `id`s of the elements it is in, from the nearest. */
  readonly ancestors: readonly string[];
  /** The JSX that made it, from the innermost. */
  readonly sources: readonly JsxSource[];
}

/** An element as far as the player can see it. */
export interface ShownElement {
  readonly id: string | null;
  readonly type: HostNodeType;
  readonly text: string;
  /** Whether it, or an element it is in, is disabled. */
  readonly disabled: boolean;
  /** The box around the part that no edge cuts off, as shares of the width and height of the screen. */
  readonly bounds: ShownBounds;
  /** Names what would take a press in the middle of `bounds` in its place, or gives `null` when nothing lies in front. */
  findCover(): string | null;
}

export interface ShownBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface InspectedLayer {
  readonly id: string;
  readonly fields: readonly NormalizedField[];
}

export interface GuiInspector {
  readonly presets: readonly string[];
  setProjectTheme(raw: unknown): void;
  replaceUiComponent: typeof replaceUiComponent;
  /** The JSX that the GUIs on the screen were made of in their last frame. */
  describeElements(): readonly ElementNode[];
  listThemeReads: typeof listThemeReads;
  listLayers(): readonly InspectedLayer[];
  /**
   * What is drawn at a point, given as shares of the width and height of the screen, from the front. An element
   * without an `id` comes after the one with an `id` that it is a part of, since only that can be restyled.
   */
  pick(x: number, y: number): readonly InspectedElement[];
  find(id: string): InspectedElement | null;
  /** Everything the player can see of the GUIs rendered since `time`, in milliseconds of `performance.now`. */
  listShownSince(time: number): readonly ShownElement[];
}

/** How long after its last frame a GUI still counts as shown. */
const SHOWN_MS = 1000;
/** An element that covers this share of the screen is a page, and not what someone means by clicking in it. */
const SCREEN_SHARE = 0.6;

const roots = new Set<GuiRoot>();
let layers: readonly InspectedLayer[] = [];

/** Takes note of a GUI that covers the screen, once Studio is watching. */
export function inspectRoot(root: GuiRoot): void {
  if (!isInspectionOn()) return;
  if (roots.size === 0) {
    startRecordingThemeReads();
    registerInspector('gui', INSPECTOR);
  }
  roots.add(root);
}

export function forgetRoot(root: GuiRoot): void {
  roots.delete(root);
}

export function inspectLayers(shown: readonly InspectedLayer[]): void {
  if (isInspectionOn()) layers = shown;
}

/** The GUIs on the screen now, the one drawn last first. */
function listShownRoots(): GuiRoot[] {
  const shown = [...roots].filter((root) => root.onScreen).sort((a, b) => b.renderedAt - a.renderedAt);
  return shown.filter((root) => shown[0]!.renderedAt - root.renderedAt < SHOWN_MS);
}

function toCssColor(color: unknown): string {
  const [r, g, b, a] = parseColor(color as ColorInput);
  if (a < 1) return formatCssColor([r, g, b, a]);
  return `#${[r, g, b].map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')}`;
}

function describeStyle({ style }: LayoutNode): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(style)
      .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value) || Array.isArray(value))
      .map(([key, value]) => [key, /color$/i.test(key) ? toCssColor(value) : value]),
  );
}

function getBounds(root: GuiRoot, node: LayoutNode): ShownBounds {
  const { width, height } = root.getViewport();
  const corners = getNodeCorners(node);
  const xs = corners.map(({ x }) => x / width);
  const ys = corners.map(({ y }) => y / height);
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

function intersect(a: ShownBounds, b: ShownBounds): ShownBounds {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return {
    left,
    top,
    width: Math.min(a.left + a.width, b.left + b.width) - left,
    height: Math.min(a.top + a.height, b.top + b.height) - top,
  };
}

function listShownElements(root: GuiRoot): ShownElement[] {
  const shown: ShownElement[] = [];
  const { width, height } = root.getViewport();
  const visit = (node: LayoutNode, visible: ShownBounds, inDisabled: boolean): void => {
    if (node.effectiveOpacity <= 0) return;
    const bounds = intersect(getBounds(root, node), visible);
    const disabled = inDisabled || node.props.disabled === true;
    if (bounds.width > 0 && bounds.height > 0) {
      shown.push({
        id: node.props.id ?? null,
        type: node.hostType,
        text: node.props.text ?? '',
        disabled,
        bounds,
        findCover() {
          const cover = root.focusManager.findCover(
            node,
            (bounds.left + bounds.width / 2) * width,
            (bounds.top + bounds.height / 2) * height,
          );
          return cover && (cover.props.id ?? cover.hostType);
        },
      });
    }
    for (const child of node.children) visit(child, clipsChildren(node) ? bounds : visible, disabled);
  };
  const top = root.getLayoutRoot();
  if (top) visit(top, { left: 0, top: 0, width: 1, height: 1 }, false);
  return shown;
}

function describeNode(root: GuiRoot, node: LayoutNode): InspectedElement {
  const ancestors: string[] = [];
  for (let at = node.parent; at; at = at.parent) if (at.props.id !== undefined) ancestors.push(at.props.id);
  return {
    id: node.props.id ?? null,
    type: node.hostType,
    text: node.props.text ?? '',
    interactive: Boolean(node.props.focusable || node.props.onClick),
    style: describeStyle(node),
    bounds: getBounds(root, node),
    ancestors,
    sources: node.sources ?? [],
  };
}

/** The nearest element with an `id` that `node` is a part of, leaving out those that hold a whole screen. */
function findNamedOwner(root: GuiRoot, node: LayoutNode): LayoutNode | null {
  const { width, height } = root.getViewport();
  let owner: LayoutNode | null = node;
  while (owner && owner.props.id === undefined) owner = owner.parent;
  if (!owner || owner === node) return owner;
  return owner.rect.width * owner.rect.height < width * height * SCREEN_SHARE ? owner : null;
}

const INSPECTOR: GuiInspector = {
  presets: Object.keys(GUI_THEME_PRESETS),
  setProjectTheme,
  replaceUiComponent,
  describeElements: () => listShownRoots().flatMap((root) => root.describeElements()),
  listThemeReads,
  listLayers: () => layers,
  pick(x, y) {
    return listShownRoots().flatMap((root) => {
      const { width, height } = root.getViewport();
      const top = root.getLayoutRoot();
      if (!top) return [];
      const picked = new Set(findNodesAt(top, x * width, y * height).flatMap((node) => [findNamedOwner(root, node) ?? node, node]));
      return [...picked].map((node) => describeNode(root, node));
    });
  },
  find(id) {
    for (const root of listShownRoots()) {
      const node = root.findNodeById(id);
      if (node) return describeNode(root, node);
    }
    return null;
  },
  listShownSince: (time) => [...roots].filter((root) => root.onScreen && root.renderedAt >= time).flatMap(listShownElements),
};

