import {
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../utils/cn.ts";
import { useEventCallback } from "../utils/hooks.ts";
import { useTranslation } from "../locales/index.ts";

export type TreeNode<T = unknown> = {
  id: string;
  label: string;
  icon?: ReactNode;
  children?: readonly TreeNode<T>[];
  /** Optional short badge text (e.g. "UI", "3D", "2D"). */
  badge?: string;
  /** Marks the node as a Prefab instance (its icon and label get the accent color). */
  isPrefab?: boolean;
  /** Visibility state; when defined, renders an interactive eye toggle. */
  visible?: boolean;
  /** Shows a subtle lock icon. */
  locked?: boolean;
  disabled?: boolean;
  /** Optional muted metadata string aligned on the right (e.g. file size or entity ID). */
  meta?: string;
  data?: T;
};

/** Where a dragged row goes: before or after the row under the mouse, or into it. */
export type TreeDropPlace = "before" | "inside" | "after";

export type TreeViewProps<T = unknown> = {
  nodes: readonly TreeNode<T>[];
  selectedId?: string | null;
  onSelect?: (node: TreeNode<T>) => void;
  /** The selected nodes of a tree that takes several, the one selected last at the end. Used instead of `selectedId`. */
  selectedIds?: readonly string[];
  /** Lets ⌘ or Ctrl add and remove nodes, and Shift select a range. Gets the new selection in the order of `selectedIds`. */
  onSelectMany?: (ids: string[]) => void;
  expandedIds?: ReadonlySet<string> | readonly string[];
  defaultExpandedIds?: readonly string[];
  onToggleExpand?: (id: string, expanded: boolean) => void;
  onToggleVisibility?: (id: string, nextVisible: boolean) => void;
  onDoubleClick?: (node: TreeNode<T>) => void;
  onContextMenu?: (node: TreeNode<T>, e: React.MouseEvent) => void;
  /** Called with the node the mouse goes over, and with `null` when it leaves the tree. */
  onHover?: (node: TreeNode<T> | null) => void;
  /** A key the tree does not use for moving, pressed with `node` selected. Not called while a name is edited. */
  onRowKeyDown?: (node: TreeNode<T>, e: React.KeyboardEvent<HTMLDivElement>) => void;
  /** The node whose name is being edited in place. */
  renamingId?: string | null;
  /** Called with the edited name on Enter or when the field loses focus. */
  onRenameCommit?: (node: TreeNode<T>, name: string) => void;
  /** Called on Escape. */
  onRenameCancel?: () => void;
  /** Why `name` cannot be committed, or `null` when it can. Enter shows it under the field, and leaving the field cancels. */
  refuseName?: (node: TreeNode<T>, name: string) => string | null;
  renderActions?: (node: TreeNode<T>) => ReactNode;
  /** What stays visible at the end of a row, such as a status. */
  renderMark?: (node: TreeNode<T>) => ReactNode;
  /** The project folder that files dropped on the row of `node` go into. */
  dropFolderOf?: (node: TreeNode<T>) => string;
  /** Whether a row can be dragged onto another one, and where it goes there. Without it, rows stay in their place. */
  canDrop?: (id: string, targetId: string, place: TreeDropPlace) => boolean;
  onDrop?: (id: string, targetId: string, place: TreeDropPlace) => void;
  /** Optional search string to filter matching nodes and auto-reveal their ancestors. */
  searchQuery?: string;
  emptyMessage?: string;
  indentPx?: number;
  className?: string;
  "aria-label": string;
};

type FlattenedRow<T> = {
  node: TreeNode<T>;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  parentId: string | null;
};

function filterTree<T>(
  nodes: readonly TreeNode<T>[],
  query: string,
): TreeNode<T>[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...nodes];

  const out: TreeNode<T>[] = [];
  for (const node of nodes) {
    const filteredChildren = node.children
      ? filterTree(node.children, q)
      : [];
    const matchesSelf =
      node.label.toLowerCase().includes(q) ||
      (node.badge?.toLowerCase().includes(q) ?? false);
    if (matchesSelf || filteredChildren.length > 0) {
      out.push({
        ...node,
        children:
          filteredChildren.length > 0 ? filteredChildren : node.children,
      });
    }
  }
  return out;
}

/** The ids of the nodes that `id` is under, from the top, or `null` when no node has that id. */
function findPath<T>(nodes: readonly TreeNode<T>[], id: string): string[] | null {
  for (const node of nodes) {
    if (node.id === id) return [];
    const below = node.children && findPath(node.children, id);
    if (below) return [node.id, ...below];
  }
  return null;
}

export function TreeView<T = unknown>({
  nodes,
  selectedId,
  onSelect,
  selectedIds,
  onSelectMany,
  expandedIds: controlledExpanded,
  defaultExpandedIds = [],
  onToggleExpand,
  onToggleVisibility,
  onDoubleClick,
  onContextMenu,
  onHover,
  onRowKeyDown,
  renamingId = null,
  onRenameCommit,
  onRenameCancel,
  refuseName,
  renderActions,
  renderMark,
  dropFolderOf,
  canDrop,
  onDrop,
  searchQuery = "",
  emptyMessage,
  indentPx = 14,
  className,
  "aria-label": ariaLabel,
}: TreeViewProps<T>) {
  const t = useTranslation();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState<Set<string>>(
    () => new Set(defaultExpandedIds),
  );

  const expandedSet = useMemo(() => {
    if (!controlledExpanded) return uncontrolledExpanded;
    return controlledExpanded instanceof Set
      ? controlledExpanded
      : new Set(controlledExpanded);
  }, [controlledExpanded, uncontrolledExpanded]);

  const isFiltering = searchQuery.trim().length > 0;

  const visibleNodes = useMemo(
    () => (isFiltering ? filterTree(nodes, searchQuery) : nodes),
    [nodes, searchQuery, isFiltering],
  );

  const rows = useMemo(() => {
    const flat: FlattenedRow<T>[] = [];
    const walk = (
      list: readonly TreeNode<T>[],
      depth: number,
      parentId: string | null,
    ) => {
      for (const node of list) {
        const hasChildren = Boolean(node.children && node.children.length > 0);
        const isExpanded = isFiltering || expandedSet.has(node.id);
        flat.push({ node, depth, hasChildren, isExpanded, parentId });
        if (hasChildren && isExpanded && node.children) {
          walk(node.children, depth + 1, node.id);
        }
      }
    };
    walk(visibleNodes, 0, null);
    return flat;
  }, [visibleNodes, expandedSet, isFiltering]);

  const toggleExpand = useEventCallback((id: string) => {
    const nextExpanded = !expandedSet.has(id);
    if (!controlledExpanded) {
      setUncontrolledExpanded((prev) => {
        const next = new Set(prev);
        if (nextExpanded) next.add(id);
        else next.delete(id);
        return next;
      });
    }
    onToggleExpand?.(id, nextExpanded);
  });

  const selection = selectedIds ?? (selectedId == null ? [] : [selectedId]);
  const activeId = selection.at(-1);
  // Where a Shift range starts: the node last picked without Shift.
  const anchorRef = useRef<string | null>(null);

  const select = useEventCallback(
    (node: TreeNode<T>, keys: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
      if (onSelectMany && keys.shiftKey && activeId !== undefined) {
        const anchor =
          anchorRef.current !== null && selection.includes(anchorRef.current)
            ? anchorRef.current
            : activeId;
        const from = rows.findIndex((r) => r.node.id === anchor);
        const to = rows.findIndex((r) => r.node.id === node.id);
        if (from >= 0) {
          anchorRef.current = anchor;
          const ids = rows
            .slice(Math.min(from, to), Math.max(from, to) + 1)
            .filter((r) => !r.node.disabled)
            .map((r) => r.node.id);
          onSelectMany(from <= to ? ids : ids.reverse());
          return;
        }
      }
      anchorRef.current = node.id;
      if (onSelectMany && (keys.metaKey || keys.ctrlKey)) {
        const others = selection.filter((id) => id !== node.id);
        onSelectMany(others.length < selection.length ? others : [...others, node.id]);
        return;
      }
      onSelect?.(node);
    },
  );

  const handleKeyDown = useEventCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (rows.length === 0 || renamingId !== null) return;
      const currentIdx = rows.findIndex((r) => r.node.id === activeId);
      const activeIdx = currentIdx >= 0 ? currentIdx : 0;
      const currentRow = rows[activeIdx];
      if (!currentRow) return;
      // Alt with an arrow is for moving the row itself.
      if (e.altKey && currentIdx >= 0) {
        onRowKeyDown?.(currentRow.node, e);
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        const next = rows[Math.min(rows.length - 1, activeIdx + 1)];
        if (next && !next.node.disabled) select(next.node, e);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const prev = rows[Math.max(0, activeIdx - 1)];
        if (prev && !prev.node.disabled) select(prev.node, e);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (currentRow.hasChildren && !currentRow.isExpanded) {
          toggleExpand(currentRow.node.id);
        } else if (currentRow.hasChildren && currentRow.isExpanded) {
          const child = rows[activeIdx + 1];
          if (child && !child.node.disabled) onSelect?.(child.node);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (currentRow.hasChildren && currentRow.isExpanded) {
          toggleExpand(currentRow.node.id);
        } else if (currentRow.parentId) {
          const parentRow = rows.find((r) => r.node.id === currentRow.parentId);
          if (parentRow && !parentRow.node.disabled) onSelect?.(parentRow.node);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        onDoubleClick?.(currentRow.node);
      } else if (currentIdx >= 0) {
        onRowKeyDown?.(currentRow.node, e);
      }
    },
  );

  // Shows the row of a node that was selected elsewhere, such as in the preview. Folding a parent later leaves it folded.
  const activeRowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeId === undefined) return;
    const path = findPath(nodes, activeId);
    if (!path) return;
    for (const id of path) if (!expandedSet.has(id)) toggleExpand(id);
  }, [activeId]);
  const isActiveShown = rows.some((r) => r.node.id === activeId);
  useEffect(() => {
    if (isActiveShown) activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeId, isActiveShown]);

  const drag = useRowDrag(canDrop, onDrop);
  const selectedRows = new Set(selection);

  if (rows.length === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center px-3 py-6 text-xs text-studio-muted select-none",
          className,
        )}
      >
        {emptyMessage ?? t('parts.noItems')}
      </div>
    );
  }

  return (
    <div
      role="tree"
      aria-label={ariaLabel}
      aria-multiselectable={onSelectMany ? true : undefined}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseLeave={() => onHover?.(null)}
      className={cn(
        "flex flex-col py-1 text-xs select-none outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-studio-accent/50",
        className,
      )}
    >
      {rows.map(({ node, depth, hasChildren, isExpanded }) => {
        const isSelected = selectedRows.has(node.id);
        const isHidden = node.visible === false;

        return (
          <div
            key={node.id}
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={hasChildren ? isExpanded : undefined}
            aria-level={depth + 1}
            data-drop-folder={dropFolderOf?.(node)}
            data-tree-row={canDrop ? node.id : undefined}
            onPointerDown={canDrop && node.id !== renamingId ? (e) => drag.start(node.id, e) : undefined}
            onClick={(e) => !node.disabled && !drag.hasJustEnded() && select(node, e)}
            onDoubleClick={() => !node.disabled && onDoubleClick?.(node)}
            onContextMenu={(e) => onContextMenu?.(node, e)}
            onMouseEnter={() => onHover?.(node)}
            ref={node.id === activeId ? activeRowRef : undefined}
            style={{ paddingLeft: 8 + depth * indentPx }}
            className={cn(
              "group flex min-h-[28px] mx-1.5 items-center gap-1.5 pr-2 rounded-md text-xs cursor-pointer transition-colors",
              isSelected
                ? "bg-studio-accent-soft text-studio-fg font-medium"
                : "text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg",
              isHidden && "opacity-50",
              drag.target?.id === node.id && DROP_MARKS[drag.target.place],
              node.disabled && "opacity-40 pointer-events-none",
            )}
          >
            <button
              type="button"
              tabIndex={-1}
              aria-label={isExpanded ? t('parts.collapse') : t('parts.expand')}
              onClick={(e) => {
                e.stopPropagation();
                if (hasChildren) toggleExpand(node.id);
              }}
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded text-studio-muted hover:text-studio-fg",
                !hasChildren && "invisible",
              )}
            >
              <ChevronRight
                className={cn(
                  "size-3 transition-transform duration-100",
                  isExpanded && "rotate-90",
                )}
              />
            </button>

            {node.icon && (
              <span
                title={node.isPrefab ? t('parts.prefabInstance') : undefined}
                className={cn(
                  "shrink-0 flex items-center [&_svg]:size-3.5",
                  node.isPrefab
                    ? "text-studio-accent-ink"
                    : isSelected
                      ? "text-studio-fg"
                      : "text-studio-muted",
                )}
              >
                {node.icon}
              </span>
            )}

            {node.id === renamingId ? (
              <RenameField
                initial={node.label}
                onCommit={(name) => onRenameCommit?.(node, name)}
                onCancel={() => onRenameCancel?.()}
                refuse={(name) => refuseName?.(node, name) ?? null}
              />
            ) : (
              <span
                title={node.label}
                className={cn(
                  "flex-1 min-w-0 truncate",
                  node.isPrefab && "text-studio-accent-ink",
                )}
              >
                {node.label}
              </span>
            )}

            {node.badge && (
              <span
                className={cn(
                  "text-xs shrink-0",
                  node.badge === "UI"
                    ? "font-medium text-studio-accent-ink"
                    : "text-studio-muted",
                )}
              >
                {node.badge}
              </span>
            )}

            {node.meta && (
              <span className="font-mono text-xs text-studio-muted shrink-0">
                {node.meta}
              </span>
            )}

            {node.locked && (
              <Lock
                className="size-3 shrink-0 text-studio-warm"
                aria-label={t('parts.locked')}
              />
            )}

            {renderActions && (
              <div
                className="flex w-0 shrink-0 items-center gap-0.5 overflow-hidden focus-within:w-auto group-hover:w-auto has-data-popup-open:w-auto"
                onClick={(e) => e.stopPropagation()}
              >
                {renderActions(node)}
              </div>
            )}

            {renderMark?.(node)}

            {node.visible !== undefined && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={node.visible ? t('parts.hide') : t('parts.show')}
                title={node.visible ? t('parts.hide') : t('parts.show')}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleVisibility?.(node.id, !node.visible);
                }}
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer",
                  node.visible
                    ? "text-studio-muted opacity-0 group-hover:opacity-100 hover:bg-studio-subtle hover:text-studio-fg"
                    : "text-studio-muted opacity-100 hover:bg-studio-subtle hover:text-studio-fg",
                )}
              >
                {node.visible ? (
                  <Eye className="size-3" />
                ) : (
                  <EyeOff className="size-3" />
                )}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

const DROP_MARKS: Record<TreeDropPlace, string> = {
  before: "shadow-[inset_0_2px_0_var(--color-studio-accent)]",
  inside: "ring-1 ring-inset ring-studio-accent",
  after: "shadow-[inset_0_-2px_0_var(--color-studio-accent)]",
};

/** How far the mouse moves with its button down before the press is a drag. */
const DRAG_DISTANCE = 4;

/**
 * Moves rows with the mouse. It listens to the pointer, since the desktop app takes the drag events of the browser for
 * files that are dropped on it.
 */
function useRowDrag(canDrop: TreeViewProps["canDrop"], onDrop: TreeViewProps["onDrop"]) {
  const [target, setTarget] = useState<{ id: string; place: TreeDropPlace } | null>(null);
  const endedAt = useRef(0);

  const findTarget = (id: string, x: number, y: number) => {
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tree-row]");
    if (!row) return null;
    const targetId = row.dataset["treeRow"]!;
    const { top, height } = row.getBoundingClientRect();
    const share = (y - top) / height;
    // The middle of a row that takes others puts the dragged one into it.
    const places: TreeDropPlace[] = share < 0.3 ? ["before", "inside"] : share > 0.7 ? ["after", "inside"] : ["inside", share < 0.5 ? "before" : "after"];
    const place = places.find((candidate) => canDrop?.(id, targetId, candidate));
    return place ? { id: targetId, place } : null;
  };

  const start = (id: string, down: React.PointerEvent) => {
    if (down.button !== 0 || (down.target as Element).closest("button, input")) return;
    let isDragging = false;
    const listeners = new AbortController();
    const { signal } = listeners;
    const end = () => {
      listeners.abort();
      setTarget(null);
      if (isDragging) endedAt.current = performance.now();
    };
    window.addEventListener(
      "pointermove",
      (e) => {
        isDragging ||= Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > DRAG_DISTANCE;
        if (isDragging) setTarget(findTarget(id, e.clientX, e.clientY));
      },
      { signal },
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        const found = isDragging ? findTarget(id, e.clientX, e.clientY) : null;
        end();
        if (found) onDrop?.(id, found.id, found.place);
      },
      { signal },
    );
    window.addEventListener("pointercancel", end, { signal });
    window.addEventListener("keydown", (e) => e.key === "Escape" && end(), { signal });
  };

  return {
    target,
    start,
    /** The browser sends a click after the drag, which is not one on the row. */
    hasJustEnded: () => performance.now() - endedAt.current < 50,
  };
}

/** The field that replaces a row's label while its name is edited. It starts with the whole name selected. */
function RenameField({
  initial,
  onCommit,
  onCancel,
  refuse,
}: {
  initial: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
  refuse: (name: string) => string | null;
}) {
  const t = useTranslation();
  const [refusal, setRefusal] = useState<string | null>(null);
  // Escape and Enter end the edit before the field loses focus, so the blur that follows must not commit again.
  const done = useRef(false);
  const finish = (commit: boolean, name: string) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(name);
    else onCancel();
  };
  const input = (
    <input
      aria-label={t('common.name')}
      aria-invalid={refusal !== null}
      defaultValue={initial}
      onChange={() => setRefusal(null)}
      ref={(el) => {
        if (!el || el === document.activeElement) return;
        el.focus();
        // A file keeps its extension out of the selection, as file managers do.
        const dot = initial.lastIndexOf(".");
        el.setSelectionRange(0, dot > 0 ? dot : initial.length);
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        // Enter also ends the conversion of an input method, which is no end of the name.
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          const reason = refuse(e.currentTarget.value);
          setRefusal(reason);
          if (reason === null) finish(true, e.currentTarget.value);
        } else if (e.key === "Escape") finish(false, "");
      }}
      onBlur={(e) => finish(refuse(e.currentTarget.value) === null, e.currentTarget.value)}
      className={cn(
        "h-5 w-full rounded border bg-studio-canvas px-1 text-xs text-studio-fg outline-none",
        refusal === null ? "border-studio-accent" : "border-studio-danger",
      )}
    />
  );
  return (
    <div className="relative min-w-0 flex-1">
      {input}
      {refusal !== null && (
        <p
          role="alert"
          className="absolute inset-x-0 top-full z-10 mt-0.5 rounded border border-studio-danger bg-studio-elevated px-1.5 py-1 text-[11px] font-normal leading-relaxed text-studio-danger [overflow-wrap:anywhere]"
        >
          {refusal}
        </p>
      )}
    </div>
  );
}
