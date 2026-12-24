/**
 * 2D Spatial Focus Navigation (D-pad / Gamepad stick `up | down | left | right`),
 * Pointer Hover / Click / Drag Capture (`pointerDown`, `pointerMove`, `pointerUp`, `pointerWheel`),
 * and Pass-Through Interactive Hit-Testing (`hitTestInteractive`) across laid-out `@periberri/gui` nodes.
 */

import type { FocusDirection, LayoutNode, LayoutRect } from './types.ts';

function rectCenterX(r: LayoutRect): number {
  return r.x + r.width * 0.5;
}

function rectCenterY(r: LayoutRect): number {
  return r.y + r.height * 0.5;
}

function pointInRect(x: number, y: number, r: LayoutRect): boolean {
  return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}

function inverseTransformNodePoint(
  node: LayoutNode,
  px: number,
  py: number,
): { readonly x: number; readonly y: number } | null {
  const style = node.style;
  const tx = style.translateX ?? 0;
  const ty = style.translateY ?? 0;
  const sx = style.scaleX ?? style.scale ?? 1;
  const sy = style.scaleY ?? style.scale ?? 1;
  const rot = style.rotation ?? 0;

  if (sx === 0 || sy === 0) return null;
  if (tx === 0 && ty === 0 && sx === 1 && sy === 1 && rot === 0) {
    return { x: px, y: py };
  }

  const origin = style.transformOrigin ?? [0.5, 0.5];
  const ox = node.rect.x + node.rect.width * origin[0];
  const oy = node.rect.y + node.rect.height * origin[1];

  const dx = px - (ox + tx);
  const dy = py - (oy + ty);

  let rx = dx;
  let ry = dy;
  if (rot !== 0) {
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    rx = dx * cos + dy * sin;
    ry = -dx * sin + dy * cos;
  }

  return {
    x: rx / sx + ox,
    y: ry / sy + oy,
  };
}

/** Maps a point in the frame of `node` to the frame of its parent. The inverse of `inverseTransformNodePoint`. */
function transformNodePoint({ style, rect }: LayoutNode, x: number, y: number): { x: number; y: number } {
  const [originX, originY] = style.transformOrigin ?? [0.5, 0.5];
  const ox = rect.x + rect.width * originX;
  const oy = rect.y + rect.height * originY;
  const dx = (x - ox) * (style.scaleX ?? style.scale ?? 1);
  const dy = (y - oy) * (style.scaleY ?? style.scale ?? 1);
  const cos = Math.cos(style.rotation ?? 0);
  const sin = Math.sin(style.rotation ?? 0);
  return {
    x: dx * cos - dy * sin + ox + (style.translateX ?? 0),
    y: dx * sin + dy * cos + oy + (style.translateY ?? 0),
  };
}

/** The corners of `node` in the viewport, with the transforms of everything it is in. */
export function getNodeCorners(node: LayoutNode): { x: number; y: number }[] {
  const { x, y, width, height } = node.rect;
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ].map((corner) => {
    let at = corner;
    for (let frame: LayoutNode | null = node; frame; frame = frame.parent) at = transformNodePoint(frame, at.x, at.y);
    return at;
  });
}

/** Whether what lies outside of `node` is cut off from the elements in it. */
export function clipsChildren({ hostType, style }: LayoutNode): boolean {
  return hostType === 'clip' || style.overflow === 'hidden' || style.overflow === 'scroll';
}

function isPainted({ hostType, style, props }: LayoutNode): boolean {
  if (hostType === 'text') return (props.text ?? '') !== '';
  if (hostType !== 'box' && hostType !== 'clip') return true;
  return (
    style.backgroundColor !== undefined ||
    style.backgroundGradient !== undefined ||
    style.backdropFilter !== undefined ||
    style.shader !== undefined ||
    style.filter !== undefined ||
    style.boxShadow !== undefined ||
    (style.borderWidth ?? 0) > 0
  );
}

/** Every node under `root` that paints something at a point of the viewport, from the front, whether or not it takes the pointer. */
export function findNodesAt(root: LayoutNode, x: number, y: number): LayoutNode[] {
  const found: { node: LayoutNode; order: number }[] = [];
  const visit = (node: LayoutNode, px: number, py: number): void => {
    if (node.effectiveOpacity <= 0) return;
    const at = inverseTransformNodePoint(node, px, py);
    if (!at) return;
    const inside = pointInRect(at.x, at.y, node.rect);
    if (clipsChildren(node) && !inside) return;
    if (inside && isPainted(node)) found.push({ node, order: found.length });
    for (const child of node.children) visit(child, at.x, at.y);
  };
  visit(root, x, y);
  return found
    .sort((a, b) => b.node.effectiveZIndex - a.node.effectiveZIndex || b.order - a.order)
    .map(({ node }) => node);
}

function computeLocalCoords(
  node: LayoutNode,
  viewportX: number,
  viewportY: number,
  clampToRect = false,
): { readonly localX: number; readonly localY: number } {
  const chain: LayoutNode[] = [];
  let cur: LayoutNode | null = node;
  while (cur) {
    chain.push(cur);
    cur = cur.parent;
  }

  let px = viewportX;
  let py = viewportY;
  for (let i = chain.length - 1; i >= 0; i--) {
    const mapped = inverseTransformNodePoint(chain[i]!, px, py);
    if (mapped) {
      px = mapped.x;
      py = mapped.y;
    }
  }

  let localX = px - node.rect.x;
  let localY = py - node.rect.y;
  if (clampToRect) {
    localX = Math.max(0, Math.min(node.rect.width, localX));
    localY = Math.max(0, Math.min(node.rect.height, localY));
  }
  return { localX, localY };
}

function hasExplicitAutoSurface(node: LayoutNode): boolean {
  if (node.style.pointerEvents !== 'auto') return false;
  return (
    node.style.backgroundColor !== undefined ||
    node.style.backgroundGradient !== undefined ||
    (node.style.borderWidth ?? 0) > 0 ||
    node.hostType === 'nineSlice' ||
    node.hostType === 'sprite' ||
    node.hostType === 'surface'
  );
}

function isInteractiveHitNode(node: LayoutNode): boolean {
  if (node.props.disabled || node.style.pointerEvents === 'none') return false;
  return Boolean(
    node.props.focusable ||
      node.props.interactive ||
      node.props.onClick ||
      node.props.onPointerDown ||
      node.props.onWheel,
  );
}

function isWithin(node: LayoutNode, ancestor: LayoutNode): boolean {
  for (let at: LayoutNode | null = node; at; at = at.parent) if (at === ancestor) return true;
  return false;
}

function isPointerCapturableNode(node: LayoutNode): boolean {
  if (node.props.disabled || node.style.pointerEvents === 'none') return false;
  return Boolean(
    node.props.focusable ||
      node.props.interactive ||
      node.props.onClick ||
      node.props.onPointerDown ||
      node.props.onPointerMove ||
      node.props.onPointerUp ||
      hasExplicitAutoSurface(node),
  );
}

/**
 * Computes spatial navigation score from `origin` toward `candidate` along `dir`.
 * Returns `Infinity` if `candidate` does not lie in the requested direction half-plane.
 */
export function computeSpatialNavScore(
  origin: LayoutRect,
  candidate: LayoutRect,
  dir: FocusDirection,
): number {
  const ox = rectCenterX(origin);
  const oy = rectCenterY(origin);
  const cx = rectCenterX(candidate);
  const cy = rectCenterY(candidate);

  const dx = cx - ox;
  const dy = cy - oy;

  let primaryDist = 0;
  let perpDist = 0;
  let crossOverlap = false;

  switch (dir) {
    case 'right': {
      if (dx <= 0.5) return Infinity;
      primaryDist = Math.max(0, candidate.x - (origin.x + origin.width)) + dx * 0.25;
      perpDist = Math.abs(dy);
      crossOverlap = candidate.y < origin.y + origin.height && candidate.y + candidate.height > origin.y;
      break;
    }
    case 'left': {
      if (dx >= -0.5) return Infinity;
      primaryDist = Math.max(0, origin.x - (candidate.x + candidate.width)) + -dx * 0.25;
      perpDist = Math.abs(dy);
      crossOverlap = candidate.y < origin.y + origin.height && candidate.y + candidate.height > origin.y;
      break;
    }
    case 'down': {
      if (dy <= 0.5) return Infinity;
      primaryDist = Math.max(0, candidate.y - (origin.y + origin.height)) + dy * 0.25;
      perpDist = Math.abs(dx);
      crossOverlap = candidate.x < origin.x + origin.width && candidate.x + candidate.width > origin.x;
      break;
    }
    case 'up': {
      if (dy >= -0.5) return Infinity;
      primaryDist = Math.max(0, origin.y - (candidate.y + candidate.height)) + -dy * 0.25;
      perpDist = Math.abs(dx);
      crossOverlap = candidate.x < origin.x + origin.width && candidate.x + candidate.width > origin.x;
      break;
    }
  }

  // Strongly prefer candidates aligned with the current item along the cross-axis
  const perpWeight = crossOverlap ? 1.2 : 3.0;
  return primaryDist + perpDist * perpWeight;
}

interface HitRecord {
  readonly node: LayoutNode;
  readonly zIndex: number;
  readonly order: number;
}

export class FocusManager {
  private focusedId: string | null = null;
  private hoveredId: string | null = null;
  private capturedId: string | null = null;
  private pressClickTargetId: string | null = null;
  private focusables: LayoutNode[] = [];
  private nodeById = new Map<string, LayoutNode>();
  private layoutRoot: LayoutNode | null = null;

  getFocusedId(): string | null {
    return this.focusedId;
  }

  /** The text field that has the focus. */
  getTextField(): LayoutNode | null {
    const node = this.focusedId === null ? undefined : this.nodeById.get(this.focusedId);
    return node?.props.textField ? node : null;
  }

  /** Follows a press. One beside a text field leaves it, as on a web page. Other nodes keep the focus for a gamepad. */
  private focusPressed(target: LayoutNode | null): void {
    if (target) this.focus(target.id);
    else if (this.getTextField()) this.focus(null);
  }

  getHoveredId(): string | null {
    return this.hoveredId;
  }

  getCapturedId(): string | null {
    return this.capturedId;
  }

  /** The node the pointer went down on, until it goes up. */
  getPressedId(): string | null {
    return this.pressClickTargetId ?? this.capturedId;
  }

  getFocusableIds(): readonly string[] {
    return this.focusables.map((n) => n.id);
  }

  syncTree(root: LayoutNode | null): void {
    this.layoutRoot = root;
    this.focusables = [];
    this.nodeById.clear();

    if (root) {
      this.collectNodes(root);
    }

    // Clear focus/hover/capture if the targeted node disappeared or became disabled
    if (this.focusedId !== null) {
      const current = this.nodeById.get(this.focusedId);
      if (!current || !current.props.focusable || current.props.disabled) {
        this.focusedId = null;
      }
    }
    if (this.hoveredId !== null && !this.nodeById.has(this.hoveredId)) {
      this.hoveredId = null;
    }
    if (this.capturedId !== null) {
      const captured = this.nodeById.get(this.capturedId);
      if (!captured || captured.props.disabled) {
        this.capturedId = null;
      }
    }
    if (this.pressClickTargetId !== null) {
      const clickNode = this.nodeById.get(this.pressClickTargetId);
      if (!clickNode || clickNode.props.disabled) {
        this.pressClickTargetId = null;
      }
    }
  }

  private collectNodes(node: LayoutNode): void {
    this.nodeById.set(node.id, node);
    if (node.props.focusable && !node.props.disabled && node.effectiveOpacity > 0) {
      this.focusables.push(node);
    }
    for (let i = 0; i < node.children.length; i++) {
      this.collectNodes(node.children[i]!);
    }
  }

  focus(nodeId: string | null): boolean {
    if (nodeId === this.focusedId) return nodeId !== null;

    if (this.focusedId !== null) {
      const prev = this.nodeById.get(this.focusedId);
      prev?.props.onBlur?.();
    }

    if (nodeId === null) {
      this.focusedId = null;
      return false;
    }

    const next = this.nodeById.get(nodeId);
    if (!next || !next.props.focusable || next.props.disabled) {
      this.focusedId = null;
      return false;
    }

    this.focusedId = next.id;
    next.props.onFocus?.();
    return true;
  }

  /**
   * Moves focus to the geometrically nearest focusable node in `direction`.
   * If nothing is focused yet, focuses the first focusable node (by `tabIndex`, then top-left).
   */
  moveFocus(direction: FocusDirection): string | null {
    if (this.focusables.length === 0) return null;

    if (this.focusedId === null) {
      const sorted = [...this.focusables].sort((a, b) => {
        const ta = a.props.tabIndex ?? 0;
        const tb = b.props.tabIndex ?? 0;
        if (ta !== tb) return ta - tb;
        if (Math.abs(a.rect.y - b.rect.y) > 1) return a.rect.y - b.rect.y;
        return a.rect.x - b.rect.x;
      });
      const first = sorted[0]!;
      this.focus(first.id);
      return first.id;
    }

    const origin = this.nodeById.get(this.focusedId);
    if (!origin) {
      this.focusedId = null;
      return this.moveFocus(direction);
    }

    let bestNode: LayoutNode | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < this.focusables.length; i++) {
      const candidate = this.focusables[i]!;
      if (candidate.id === origin.id) continue;
      const score = computeSpatialNavScore(origin.rect, candidate.rect, direction);
      if (score < bestScore) {
        bestScore = score;
        bestNode = candidate;
      }
    }

    if (bestNode) {
      this.focus(bestNode.id);
      return bestNode.id;
    }
    return this.focusedId;
  }

  /** Activates (`onClick`) the currently focused node. Returns `true` if a handler ran. */
  activateFocused(): boolean {
    if (this.focusedId === null) return false;
    const node = this.nodeById.get(this.focusedId);
    if (!node || node.props.disabled) return false;
    if (node.props.onClick) {
      node.props.onClick({
        x: rectCenterX(node.rect),
        y: rectCenterY(node.rect),
        localX: node.rect.width * 0.5,
        localY: node.rect.height * 0.5,
        nodeId: node.id,
      });
      return true;
    }
    return false;
  }

  /**
   * Collects all hit nodes at viewport `(x, y)` sorted back-to-front (last entry is front-most),
   * respecting `pointerEvents: 'none' | 'auto'`, local transforms, clips, and `zIndex`.
   */
  private hitTestStack(x: number, y: number): HitRecord[] {
    if (!this.layoutRoot) return [];
    const hits: HitRecord[] = [];
    let orderCounter = 0;

    const visit = (node: LayoutNode, px: number, py: number, inheritedPointerNone: boolean): void => {
      if (node.effectiveOpacity <= 0) return;
      if (node.rect.width <= 0 || node.rect.height <= 0) {
        // Zero-sized wrapper may still contain positioned children unless it clips them
        if (clipsChildren(node)) return;
      }

      const localPt = inverseTransformNodePoint(node, px, py);
      if (!localPt) return;

      const insideSelf =
        node.rect.width > 0 &&
        node.rect.height > 0 &&
        pointInRect(localPt.x, localPt.y, node.rect);

      if (clipsChildren(node) && !insideSelf) {
        return;
      }

      const hasOwnInteractive = Boolean(
        node.props.focusable ||
          node.props.interactive ||
          node.props.onClick ||
          node.props.onPointerDown ||
          node.props.onPointerMove ||
          node.props.onPointerUp ||
          node.props.onWheel ||
          node.props.onHover,
      );

      const pe = node.style.pointerEvents;
      let selfPointerNone: boolean;
      let childInheritedNone: boolean;

      if (pe === 'none') {
        selfPointerNone = true;
        childInheritedNone = true;
      } else if (pe === 'auto') {
        selfPointerNone = false;
        childInheritedNone = false;
      } else if (inheritedPointerNone) {
        if (hasOwnInteractive) {
          selfPointerNone = false;
          childInheritedNone = false;
        } else {
          selfPointerNone = true;
          childInheritedNone = true;
        }
      } else {
        selfPointerNone = false;
        childInheritedNone = false;
      }

      if (insideSelf && !selfPointerNone) {
        hits.push({ node, zIndex: node.effectiveZIndex, order: orderCounter++ });
      }

      for (let i = 0; i < node.children.length; i++) {
        visit(node.children[i]!, localPt.x, localPt.y, childInheritedNone);
      }
    };

    visit(this.layoutRoot, x, y, false);
    if (hits.length > 1) {
      hits.sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.order - b.order));
    }
    return hits;
  }

  /** Returns the front-most hit node at viewport coordinates `(x, y)`, respecting clip, transform, pointerEvents & zIndex. */
  hitTest(x: number, y: number): LayoutNode | null {
    const hits = this.hitTestStack(x, y);
    return hits.length > 0 ? hits[hits.length - 1]!.node : null;
  }

  /**
   * Returns `true` iff `(x, y)` hits a node (or ancestor) with `focusable`, `onClick`,
   * `onPointerDown`, `onWheel`, or explicit `interactive: true`.
   */
  hitTestInteractive(x: number, y: number): boolean {
    const hits = this.hitTestStack(x, y);
    for (let i = hits.length - 1; i >= 0; i--) {
      let cur: LayoutNode | null = hits[i]!.node;
      while (cur) {
        if (cur.style.pointerEvents === 'none') break;
        if (isInteractiveHitNode(cur)) {
          return true;
        }
        cur = cur.parent;
      }
    }
    return false;
  }

  private findTopmostInteractiveLeaf(hits: readonly HitRecord[]): LayoutNode | null {
    for (let i = hits.length - 1; i >= 0; i--) {
      const leaf = hits[i]!.node;
      let cur: LayoutNode | null = leaf;
      while (cur) {
        if (cur.style.pointerEvents === 'none') break;
        if (isPointerCapturableNode(cur)) {
          return leaf;
        }
        cur = cur.parent;
      }
    }
    return null;
  }

  private findClickTargetAt(x: number, y: number): LayoutNode | null {
    const hits = this.hitTestStack(x, y);
    const leaf = this.findTopmostInteractiveLeaf(hits);
    let cur: LayoutNode | null = leaf;
    while (cur) {
      if (cur.style.pointerEvents === 'none') break;
      if (cur.props.onClick && !cur.props.disabled) {
        return cur;
      }
      cur = cur.parent;
    }
    return null;
  }

  /** Finds what would take a press at `(x, y)` in place of `target`, because it lies in front of it. */
  findCover(target: LayoutNode, x: number, y: number): LayoutNode | null {
    for (const { node } of this.hitTestStack(x, y).toReversed()) {
      if (isWithin(node, target) || isWithin(target, node)) return null;
      let owner: LayoutNode | null = node;
      while (owner && owner.style.pointerEvents !== 'none' && !isPointerCapturableNode(owner)) owner = owner.parent;
      if (owner && owner.style.pointerEvents !== 'none') return isWithin(target, owner) ? null : owner;
    }
    return null;
  }

  pointerDown(x: number, y: number, button = 0): boolean {
    const hits = this.hitTestStack(x, y);
    const leaf = this.findTopmostInteractiveLeaf(hits);
    if (!leaf) {
      this.focusPressed(null);
      return false;
    }

    let cur: LayoutNode | null = leaf;
    let focusTarget: LayoutNode | null = null;
    let pointerTarget: LayoutNode | null = null;
    let clickTarget: LayoutNode | null = null;
    let surfaceBlocker: LayoutNode | null = null;

    while (cur) {
      if (cur.style.pointerEvents === 'none') break;
      if (!cur.props.disabled) {
        if (!focusTarget && cur.props.focusable) {
          focusTarget = cur;
        }
        if (
          !pointerTarget &&
          (cur.props.onPointerDown || cur.props.onPointerMove || cur.props.onPointerUp)
        ) {
          pointerTarget = cur;
        }
        if (!clickTarget && cur.props.onClick) {
          clickTarget = cur;
        }
        if (!surfaceBlocker && (cur.props.interactive || hasExplicitAutoSurface(cur))) {
          surfaceBlocker = cur;
        }
      }
      cur = cur.parent;
    }

    this.focusPressed(focusTarget);

    const captureNode = pointerTarget ?? clickTarget ?? focusTarget ?? surfaceBlocker;
    if (!captureNode) return false;

    this.capturedId = captureNode.id;
    this.pressClickTargetId = clickTarget ? clickTarget.id : null;

    if (pointerTarget?.props.onPointerDown) {
      const { localX, localY } = computeLocalCoords(pointerTarget, x, y, false);
      pointerTarget.props.onPointerDown({
        x,
        y,
        localX,
        localY,
        nodeId: pointerTarget.id,
        button,
      });
    }

    return true;
  }

  pointerMove(x: number, y: number): string | null {
    if (this.capturedId !== null) {
      const captured = this.nodeById.get(this.capturedId);
      if (captured && !captured.props.disabled && captured.props.onPointerMove) {
        const { localX, localY } = computeLocalCoords(captured, x, y, true);
        captured.props.onPointerMove({
          x,
          y,
          localX,
          localY,
          nodeId: captured.id,
        });
      }
    }
    return this.handlePointerMove(x, y);
  }

  pointerUp(x: number, y: number, button = 0): boolean {
    const captured = this.capturedId !== null ? (this.nodeById.get(this.capturedId) ?? null) : null;
    const pressedClickId = this.pressClickTargetId;
    this.capturedId = null;
    this.pressClickTargetId = null;

    let handled = captured !== null;

    if (captured && !captured.props.disabled && captured.props.onPointerUp) {
      const { localX, localY } = computeLocalCoords(captured, x, y, false);
      captured.props.onPointerUp({
        x,
        y,
        localX,
        localY,
        nodeId: captured.id,
        button,
      });
      handled = true;
    } else if (!captured) {
      // Check if an uncaptured drop/release listener is directly under (x, y)
      const hits = this.hitTestStack(x, y);
      const leaf = this.findTopmostInteractiveLeaf(hits);
      let cur: LayoutNode | null = leaf;
      while (cur) {
        if (cur.style.pointerEvents === 'none') break;
        if (!cur.props.disabled && cur.props.onPointerUp) {
          const { localX, localY } = computeLocalCoords(cur, x, y, false);
          cur.props.onPointerUp({ x, y, localX, localY, nodeId: cur.id, button });
          handled = true;
          break;
        }
        cur = cur.parent;
      }
    }

    if (pressedClickId !== null) {
      const releasedClickTarget = this.findClickTargetAt(x, y);
      if (
        releasedClickTarget &&
        releasedClickTarget.id === pressedClickId &&
        !releasedClickTarget.props.disabled &&
        releasedClickTarget.props.onClick
      ) {
        const { localX, localY } = computeLocalCoords(releasedClickTarget, x, y, false);
        releasedClickTarget.props.onClick({
          x,
          y,
          localX,
          localY,
          nodeId: releasedClickTarget.id,
        });
        handled = true;
      }
    }

    return handled;
  }

  pointerWheel(x: number, y: number, deltaY: number): boolean {
    const hits = this.hitTestStack(x, y);
    for (let i = hits.length - 1; i >= 0; i--) {
      let cur: LayoutNode | null = hits[i]!.node;
      let hitModalBlocker = false;
      while (cur) {
        if (cur.style.pointerEvents === 'none') break;
        if (!cur.props.disabled && cur.props.onWheel) {
          const { localX, localY } = computeLocalCoords(cur, x, y, false);
          cur.props.onWheel(deltaY, {
            x,
            y,
            localX,
            localY,
            nodeId: cur.id,
            scrollY: cur.scrollY,
            maxScrollY: cur.maxScrollY,
          });
          return true;
        }
        if (!cur.props.disabled && cur.props.interactive) {
          hitModalBlocker = true;
        }
        cur = cur.parent;
      }
      if (hitModalBlocker) {
        return false;
      }
    }
    return false;
  }

  handlePointerMove(x: number, y: number): string | null {
    const hits = this.hitTestStack(x, y);
    let hoverTarget: LayoutNode | null = null;

    for (let i = hits.length - 1; i >= 0 && !hoverTarget; i--) {
      let cur: LayoutNode | null = hits[i]!.node;
      let blocked = false;
      while (cur) {
        if (cur.style.pointerEvents === 'none') break;
        if (
          !cur.props.disabled &&
          (cur.props.onHover ||
            cur.props.focusable ||
            cur.props.onClick ||
            cur.props.onPointerDown)
        ) {
          hoverTarget = cur;
          break;
        }
        if (!cur.props.disabled && cur.props.interactive) {
          blocked = true;
          break;
        }
        cur = cur.parent;
      }
      if (blocked) break;
    }

    const nextHoverId = hoverTarget ? hoverTarget.id : null;

    if (nextHoverId !== this.hoveredId) {
      if (this.hoveredId !== null) {
        const prev = this.nodeById.get(this.hoveredId);
        prev?.props.onHover?.(false);
      }
      this.hoveredId = nextHoverId;
      if (hoverTarget) {
        hoverTarget.props.onHover?.(true);
      }
    }
    return this.hoveredId;
  }

  handlePointerClick(x: number, y: number): boolean {
    const hits = this.hitTestStack(x, y);
    const leaf = this.findTopmostInteractiveLeaf(hits);
    if (!leaf) {
      this.focusPressed(null);
      return false;
    }

    // Bubble up to find focusable / clickable ancestor
    let cur: LayoutNode | null = leaf;
    let focusTarget: LayoutNode | null = null;
    let clickTarget: LayoutNode | null = null;

    while (cur) {
      if (cur.style.pointerEvents === 'none') break;
      if (!focusTarget && cur.props.focusable && !cur.props.disabled) {
        focusTarget = cur;
      }
      if (!clickTarget && cur.props.onClick && !cur.props.disabled) {
        clickTarget = cur;
      }
      if (focusTarget && clickTarget) break;
      cur = cur.parent;
    }

    this.focusPressed(focusTarget);

    if (clickTarget && clickTarget.props.onClick) {
      const { localX, localY } = computeLocalCoords(clickTarget, x, y, false);
      clickTarget.props.onClick({
        x,
        y,
        localX,
        localY,
        nodeId: clickTarget.id,
      });
      return true;
    }

    return false;
  }
}
