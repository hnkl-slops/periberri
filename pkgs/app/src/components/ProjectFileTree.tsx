import {
  ChevronRight,
  File,
  FilePlus,
  FileCode2,
  FileImage,
  FileMusic,
  Pencil,
  Trash2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Languages,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { IconButton } from './IconButton.tsx';
import { RunTestsButton, TestStatusMark, useTestStatuses } from './TestStatusControls.tsx';
import { TreeView, type TreeNode } from './TreeView.tsx';
import type { TestStatus } from '../state/projectTests.ts';
import type { ProjectTextFile } from '../types/project.ts';
import { useTranslation } from '../locales/index.ts';

/** `other` is a file that Studio cannot open as text. */
export type ProjectFileKind = ProjectTextFile['kind'] | 'other';

export interface ProjectFileItemView {
  readonly path: string;
  readonly kind: ProjectFileKind;
}

export interface ProjectFileTreeNodeData {
  readonly isDir: boolean;
  readonly fullPath: string;
  readonly kind?: ProjectFileKind;
}

function iconForFile(file: ProjectFileItemView): ReactNode {
  if (file.kind === 'tsx' || file.kind === 'ts') {
    return <FileCode2 className="size-3.5 shrink-0 text-studio-muted" />;
  }
  if (file.kind === 'json' || file.kind === 'yaml') {
    return <FileJson className="size-3.5 shrink-0 text-studio-muted" />;
  }
  if (file.kind === 'ftl') {
    return <Languages className="size-3.5 shrink-0 text-studio-muted" />;
  }
  if (file.kind === 'other') {
    const Icon = /\.(png|jpe?g|webp|gif|svg|icns|ico)$/i.test(file.path)
      ? FileImage
      : /\.(wav|mp3|ogg|m4a|flac)$/i.test(file.path)
        ? FileMusic
        : File;
    return <Icon className="size-3.5 shrink-0 text-studio-muted" />;
  }
  return <FileText className="size-3.5 shrink-0 text-studio-muted" />;
}

interface InternalDirNode {
  id: string;
  name: string;
  fullPath: string;
  dirs: Map<string, InternalDirNode>;
  files: Array<{
    file: ProjectFileItemView;
    basename: string;
  }>;
}

function sortAndConvert(
  dir: InternalDirNode,
  dirtySet: ReadonlySet<string>,
): TreeNode<ProjectFileTreeNodeData>[] {
  const folderNodes: TreeNode<ProjectFileTreeNodeData>[] = Array.from(
    dir.dirs.values(),
  )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((sub) => ({
      id: sub.id,
      label: sub.name,
      icon: <Folder className="size-3.5 text-studio-muted" />,
      children: sortAndConvert(sub, dirtySet),
      data: {
        isDir: true,
        fullPath: sub.fullPath,
      },
    }));

  const fileNodes: TreeNode<ProjectFileTreeNodeData>[] = [...dir.files]
    .sort((a, b) => a.basename.localeCompare(b.basename))
    .map(({ file, basename }) => {
      const isDirty = dirtySet.has(file.path);
      return {
        id: file.path,
        label: basename,
        icon: iconForFile(file),
        badge: isDirty ? '●' : undefined,
        data: {
          isDir: false,
          fullPath: file.path,
          kind: file.kind,
        },
      };
    });

  return [...folderNodes, ...fileNodes];
}

/**
 * Converts a flat map/list of project files into nested collapsible `TreeNode`s
 * grouped by directory segments (folders first alphabetically, then files).
 * Leaf nodes display only their basename (e.g. `Hud.tsx`).
 */
export function buildProjectFileTreeNodes(
  files: Readonly<Record<string, ProjectFileItemView>> | readonly ProjectFileItemView[],
  dirtyFiles: readonly string[] = [],
): TreeNode<ProjectFileTreeNodeData>[] {
  const list = Array.isArray(files) ? files : Object.values(files);
  const dirtySet = new Set(dirtyFiles);

  const root: InternalDirNode = {
    id: 'dir:',
    name: '',
    fullPath: '',
    dirs: new Map(),
    files: [],
  };

  for (const file of list) {
    const normalized = file.path.replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let sub = cursor.dirs.get(seg);
      if (!sub) {
        const fullPath = cursor.fullPath ? `${cursor.fullPath}/${seg}` : seg;
        sub = {
          id: `dir:${fullPath}`,
          name: seg,
          fullPath,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, sub);
      }
      cursor = sub;
    }

    const basename = parts[parts.length - 1]!;
    cursor.files.push({ file, basename });
  }

  return sortAndConvert(root, dirtySet);
}

/** IDs of the folders that must be open for `path` to be visible. */
export function ancestorDirectoryIds(path: string): string[] {
  const segments = path.split('/').slice(0, -1);
  return segments.map((_, i) => `dir:${segments.slice(0, i + 1).join('/')}`);
}

/** The row of a file that has no name yet. */
const NEW_FILE_ID = 'new-file';

/** Puts the row of a new file into `folder`, after the folders in it and before its files. */
function insertNewFile(
  nodes: readonly TreeNode<ProjectFileTreeNodeData>[],
  folder: string,
): TreeNode<ProjectFileTreeNodeData>[] {
  if (folder !== '') {
    return nodes.map((node) => {
      const at = node.data!;
      if (!at.isDir || !`${folder}/`.startsWith(`${at.fullPath}/`)) return node;
      return { ...node, children: insertNewFile(node.children ?? [], folder === at.fullPath ? '' : folder) };
    });
  }
  const isFolder = (node: TreeNode<ProjectFileTreeNodeData>) => node.data!.isDir;
  const newFile = { id: NEW_FILE_ID, label: '', icon: <File className="size-3.5 shrink-0 text-studio-muted" /> };
  return [...nodes.filter(isFolder), newFile, ...nodes.filter((node) => !isFolder(node))];
}

export interface ProjectFileTreeProps {
  files: Readonly<Record<string, ProjectFileItemView>> | readonly ProjectFileItemView[];
  dirtyFiles?: readonly string[];
  selectedPath?: string | null;
  onSelectFile: (filePath: string) => void;
  /** Called with the new path when a file or folder is renamed in place. Without it, rows cannot be renamed. */
  onRename?: (path: string, isFolder: boolean, newPath: string) => void;
  /** Called when a file or folder should be deleted. Without it, rows cannot be deleted. */
  onDelete?: (path: string, isFolder: boolean) => void;
  /** Whether the tree has a row for a new file, in the selected folder or beside the selected file. */
  isCreating?: boolean;
  /** Called when a folder's button for a new file is pressed. Without it, folders have none. */
  onCreateStart?: () => void;
  /** Called with the path of the new file once it is named, or with `null` when it was given up. */
  onCreateEnd?: (path: string | null) => void;
  /** Why no file can be made at `path`, or `null` when one can. */
  refuseNewFile?: (path: string) => string | null;
  /** Paths that cannot be renamed or deleted, such as `periberri.yaml`. */
  fixedPaths?: readonly string[];
  /** Whether files that Studio cannot open as text can be renamed and deleted. */
  canChangeOtherFiles?: boolean;
  searchQuery?: string;
  className?: string;
  'aria-label'?: string;
}

export function ProjectFileTree({
  files,
  dirtyFiles = [],
  selectedPath = null,
  onSelectFile,
  onRename,
  onDelete,
  isCreating = false,
  onCreateStart,
  onCreateEnd,
  refuseNewFile,
  fixedPaths = [],
  canChangeOtherFiles = false,
  searchQuery = '',
  className,
  'aria-label': ariaLabel,
}: ProjectFileTreeProps) {
  const t = useTranslation();
  const testStatuses = useTestStatuses();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // A folder or a file that does not open can be selected for renaming and deleting by key, while the open file stays
  // the parent's selection.
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const projectPathForNode = (node: TreeNode<ProjectFileTreeNodeData>) => node.data?.fullPath ?? node.id;
  const isFolder = (node: TreeNode<ProjectFileTreeNodeData>) => node.data?.isDir ?? node.id.startsWith('dir:');
  const canChange = (node: TreeNode<ProjectFileTreeNodeData>) =>
    !fixedPaths.includes(projectPathForNode(node)) && (node.data?.kind !== 'other' || canChangeOtherFiles);
  const selectedId = selectedRowId ?? selectedPath;
  const newFileFolder = selectedId?.startsWith('dir:') ? selectedId.slice('dir:'.length) : parentDirOf(selectedId ?? '');
  const inNewFileFolder = (name: string) => (newFileFolder ? `${newFileFolder}/${name}` : name);
  const nodes = useMemo(() => {
    const existing = buildProjectFileTreeNodes(files, dirtyFiles);
    return isCreating ? insertNewFile(existing, newFileFolder) : existing;
  }, [files, dirtyFiles, isCreating, newFileFolder]);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(
    () => new Set(ancestorDirectoryIds(selectedPath ?? '')),
  );

  useEffect(() => {
    if (!selectedPath) return;
    setExpandedIds((prev) => new Set([...prev, ...ancestorDirectoryIds(selectedPath)]));
  }, [selectedPath]);

  const toggleDir = (dirId: string, nextExpanded?: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      const shouldExpand = nextExpanded ?? !next.has(dirId);
      if (shouldExpand) {
        next.add(dirId);
      } else {
        next.delete(dirId);
      }
      return next;
    });
  };

  return (
    <TreeView
      aria-label={ariaLabel ?? t('files.projectFiles')}
      nodes={nodes}
      selectedId={selectedId}
      expandedIds={isCreating ? new Set([...expandedIds, ...ancestorDirectoryIds(inNewFileFolder(''))]) : expandedIds}
      searchQuery={searchQuery}
      className={className}
      onToggleExpand={(id, expanded) => toggleDir(id, expanded)}
      onSelect={(node) => {
        if (node.data?.isDir || node.id.startsWith('dir:')) {
          setSelectedRowId(node.id);
          toggleDir(node.id);
          return;
        }
        if (node.data?.kind === 'other') {
          setSelectedRowId(node.id);
          return;
        }
        setSelectedRowId(null);
        onSelectFile(node.id);
      }}
      onRowKeyDown={(node, e) => {
        if (!canChange(node)) return;
        if (e.key === 'F2' && onRename) {
          e.preventDefault();
          setRenamingId(node.id);
        } else if ((e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) && onDelete) {
          e.preventDefault();
          onDelete(projectPathForNode(node), isFolder(node));
        }
      }}
      dropFolderOf={(node) => (isFolder(node) ? projectPathForNode(node) : parentDirOf(projectPathForNode(node)))}
      renamingId={isCreating ? NEW_FILE_ID : renamingId}
      refuseName={(node, name) => (node.id === NEW_FILE_ID && name.trim() ? (refuseNewFile?.(inNewFileFolder(name)) ?? null) : null)}
      onRenameCancel={() => {
        if (isCreating) onCreateEnd?.(null);
        setRenamingId(null);
      }}
      onRenameCommit={(node, name) => {
        if (node.id === NEW_FILE_ID) {
          if (name.trim()) setSelectedRowId(null);
          onCreateEnd?.(name.trim() ? inNewFileFolder(name) : null);
          return;
        }
        setRenamingId(null);
        if (name === node.label) return;
        const path = projectPathForNode(node);
        const parent = path.slice(0, path.lastIndexOf('/') + 1);
        onRename?.(path, isFolder(node), parent + name);
      }}
      renderActions={(node) => node.id !== NEW_FILE_ID && (
        <>
          {isFolder(node) && onCreateStart && (
            <IconButton
              size="xs"
              label={t('files.newFile')}
              onClick={() => {
                setSelectedRowId(node.id);
                onCreateStart();
              }}
            >
              <FilePlus />
            </IconButton>
          )}
          <RunTestsButton path={projectPathForNode(node)} status={testStatuses.get(projectPathForNode(node))} />
          {canChange(node) && onRename && (
            <IconButton size="xs" label={t('files.rename')} onClick={() => setRenamingId(node.id)}>
              <Pencil />
            </IconButton>
          )}
          {canChange(node) && onDelete && (
            <IconButton size="xs" label={t('common.delete')} onClick={() => onDelete(projectPathForNode(node), isFolder(node))}>
              <Trash2 />
            </IconButton>
          )}
        </>
      )}
      renderMark={(node) => (
        <TestStatusMark path={projectPathForNode(node)} status={testStatuses.get(projectPathForNode(node))} />
      )}
    />
  );
}

// ---------------------------------------------------------------------------
// Two-Pane Split Project Browser (Left: Directory Tree, Right: Files in Dir)
// ---------------------------------------------------------------------------

export interface DirectoryEntriesResult {
  readonly subdirs: readonly { readonly name: string; readonly fullPath: string; readonly count: number }[];
  readonly files: readonly { readonly path: string; readonly basename: string; readonly kind: ProjectFileKind; readonly dirty: boolean }[];
}

function parentDirOf(filePath: string): string {
  const clean = filePath.replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? '' : clean.slice(0, idx);
}

function buildInternalTree(
  files: Readonly<Record<string, ProjectFileItemView>> | readonly ProjectFileItemView[],
): InternalDirNode {
  const list = Array.isArray(files) ? files : Object.values(files);
  const root: InternalDirNode = {
    id: 'dir:',
    name: 'Project',
    fullPath: '',
    dirs: new Map(),
    files: [],
  };

  for (const file of list) {
    const normalized = file.path.replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let sub = cursor.dirs.get(seg);
      if (!sub) {
        const fullPath = cursor.fullPath ? `${cursor.fullPath}/${seg}` : seg;
        sub = {
          id: `dir:${fullPath}`,
          name: seg,
          fullPath,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, sub);
      }
      cursor = sub;
    }

    const basename = parts[parts.length - 1]!;
    cursor.files.push({ file, basename });
  }

  return root;
}

function convertDirsOnly(dir: InternalDirNode): TreeNode<ProjectFileTreeNodeData>[] {
  return Array.from(dir.dirs.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((sub) => {
      const childDirs = convertDirsOnly(sub);
      return {
        id: sub.id,
        label: sub.name,
        icon: <Folder className="size-3.5 text-studio-muted" />,
        meta: sub.files.length > 0 ? String(sub.files.length) : undefined,
        children: childDirs.length > 0 ? childDirs : undefined,
        data: {
          isDir: true,
          fullPath: sub.fullPath,
        },
      };
    });
}

/**
 * Builds a directory-only tree (no leaf files) for the left pane of the Project Browser.
 */
export function buildProjectDirectoryTreeNodes(
  files: Readonly<Record<string, ProjectFileItemView>> | readonly ProjectFileItemView[],
  rootLabel = 'Project',
): TreeNode<ProjectFileTreeNodeData>[] {
  const root = buildInternalTree(files);
  const children = convertDirsOnly(root);
  return [
    {
      id: 'dir:',
      label: rootLabel,
      icon: <FolderOpen className="size-3.5 text-studio-muted" />,
      meta: root.files.length > 0 ? String(root.files.length) : undefined,
      children: children.length > 0 ? children : undefined,
      data: {
        isDir: true,
        fullPath: '',
      },
    },
  ];
}

/**
 * Lists immediate subdirectories and files inside `dirPath` (`''` for root) for the right pane.
 */
export function listEntriesInDirectory(
  files: Readonly<Record<string, ProjectFileItemView>> | readonly ProjectFileItemView[],
  dirPath: string,
  dirtyFiles: readonly string[] = [],
): DirectoryEntriesResult {
  const root = buildInternalTree(files);
  const dirtySet = new Set(dirtyFiles);
  const segments = dirPath.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);

  let target: InternalDirNode | undefined = root;
  for (const seg of segments) {
    target = target?.dirs.get(seg);
    if (!target) {
      return { subdirs: [], files: [] };
    }
  }

  const subdirs = Array.from(target.dirs.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((sub) => ({
      name: sub.name,
      fullPath: sub.fullPath,
      count: sub.files.length + sub.dirs.size,
    }));

  const dirFiles = [...target.files]
    .sort((a, b) => a.basename.localeCompare(b.basename))
    .map(({ file, basename }) => ({
      path: file.path,
      basename,
      kind: file.kind,
      dirty: dirtySet.has(file.path),
    }));

  return { subdirs, files: dirFiles };
}

/** The test mark of a row in the right pane, with a button to run the tests while the mouse is over the row. */
function EntryTestControls({ path, status }: { path: string; status: TestStatus | undefined }) {
  return (
    <>
      <span className="flex w-0 shrink-0 overflow-hidden focus-within:w-auto group-hover:w-auto">
        <RunTestsButton path={path} status={status} />
      </span>
      <TestStatusMark path={path} status={status} />
    </>
  );
}

export interface ProjectSplitBrowserProps {
  files: Readonly<Record<string, ProjectFileItemView>> | readonly ProjectFileItemView[];
  dirtyFiles?: readonly string[];
  selectedPath?: string | null;
  onSelectFile: (filePath: string) => void;
  /** Called when a file is double-clicked, after `onSelectFile`. */
  onOpenFile?: (filePath: string) => void;
  rootLabel?: string;
}

export function ProjectSplitBrowser({
  files,
  dirtyFiles = [],
  selectedPath = null,
  onSelectFile,
  onOpenFile,
  rootLabel = 'Project',
}: ProjectSplitBrowserProps) {
  const t = useTranslation();
  const testStatuses = useTestStatuses();
  const dirNodes = useMemo(
    () => buildProjectDirectoryTreeNodes(files, rootLabel),
    [files, rootLabel],
  );

  const [activeDir, setActiveDir] = useState<string>(() =>
    selectedPath ? parentDirOf(selectedPath) : '',
  );

  const [expandedIds, setExpandedIds] = useState<Set<string>>(
    () => new Set(['dir:', ...ancestorDirectoryIds(selectedPath ?? '')]),
  );

  useEffect(() => {
    if (selectedPath) {
      setActiveDir(parentDirOf(selectedPath));
    }
  }, [selectedPath]);

  const entries = useMemo(
    () => listEntriesInDirectory(files, activeDir, dirtyFiles),
    [files, activeDir, dirtyFiles],
  );

  const breadcrumbSegments = useMemo(
    () => activeDir.split('/').filter(Boolean),
    [activeDir],
  );

  const toggleDirExpand = (dirId: string, nextExpanded?: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      const shouldExpand = nextExpanded ?? !next.has(dirId);
      if (shouldExpand) next.add(dirId);
      else next.delete(dirId);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 w-full">
      {/* Left Pane: Directory Tree ONLY */}
      <div className="w-48 shrink-0 overflow-y-auto border-r border-studio-border bg-studio-sidebar py-1">
        <TreeView
          aria-label={t('files.directories')}
          nodes={dirNodes}
          selectedId={`dir:${activeDir}`}
          expandedIds={expandedIds}
          dropFolderOf={(node) => node.data?.fullPath ?? ''}
          onToggleExpand={(id, expanded) => toggleDirExpand(id, expanded)}
          onSelect={(node) => {
            const fullPath = node.data?.fullPath ?? node.id.replace(/^dir:/, '');
            setActiveDir(fullPath);
            if (!expandedIds.has(node.id)) {
              toggleDirExpand(node.id, true);
            }
          }}
          renderActions={({ data }) => <RunTestsButton path={data!.fullPath} status={testStatuses.get(data!.fullPath)} />}
          renderMark={({ data }) => <TestStatusMark path={data!.fullPath} status={testStatuses.get(data!.fullPath)} />}
        />
      </div>

      {/* Right Pane: Subfolders & Files in Selected Directory */}
      <div className="flex min-w-0 flex-1 flex-col bg-studio-canvas">
        {/* Breadcrumb Header */}
        <div className="flex items-center justify-between border-b border-studio-border px-3 py-1.5 text-xs">
          <div className="flex items-center gap-1 overflow-x-auto text-studio-secondary">
            <button
              type="button"
              onClick={() => setActiveDir('')}
              className={`cursor-pointer rounded px-1 py-0.5 transition hover:bg-studio-subtle hover:text-studio-fg ${
                activeDir === '' ? 'font-medium text-studio-fg' : ''
              }`}
            >
              {rootLabel}
            </button>
            {breadcrumbSegments.map((seg, idx) => {
              const segPath = breadcrumbSegments.slice(0, idx + 1).join('/');
              const isLast = idx === breadcrumbSegments.length - 1;
              return (
                <span key={segPath} className="inline-flex items-center gap-1">
                  <ChevronRight className="size-3 text-studio-muted" />
                  <button
                    type="button"
                    onClick={() => setActiveDir(segPath)}
                    className={`cursor-pointer rounded px-1 py-0.5 transition hover:bg-studio-subtle hover:text-studio-fg ${
                      isLast ? 'font-medium text-studio-fg' : ''
                    }`}
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
          </div>
          <span className="shrink-0 tabular-nums text-studio-muted">
            {[
              entries.subdirs.length === 1 && t('files.oneFolder'),
              entries.subdirs.length > 1 && t('files.folders', { count: entries.subdirs.length }),
              entries.files.length === 1 ? t('files.oneFile') : t('files.files', { count: entries.files.length }),
            ]
              .filter(Boolean)
              .join(', ')}
          </span>
        </div>

        {/* Files & Immediate Subfolders */}
        <div className="flex-1 overflow-y-auto p-2" data-drop-folder={activeDir}>
          {entries.subdirs.length === 0 && entries.files.length === 0 ? (
            <div className="py-6 text-center text-xs text-studio-muted">
              {t('files.emptyFolder')}
            </div>
          ) : (
            <div
              role="list"
              aria-label={t('files.contents')}
              className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-2 gap-y-0.5"
            >
              {entries.subdirs.map((sub) => (
                <div
                  key={`sub:${sub.fullPath}`}
                  role="listitem"
                  data-drop-folder={sub.fullPath}
                  className="group flex h-7 items-center rounded-md pr-1 text-xs text-studio-fg transition-colors hover:bg-studio-subtle"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDir(sub.fullPath);
                      toggleDirExpand(`dir:${sub.fullPath}`, true);
                    }}
                    className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2 text-left"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Folder className="size-3.5 shrink-0 text-studio-muted" />
                      <span className="truncate font-medium">{sub.name}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-studio-muted">
                      {sub.count}
                    </span>
                  </button>
                  <EntryTestControls path={sub.fullPath} status={testStatuses.get(sub.fullPath)} />
                </div>
              ))}

              {entries.files.map((item) => {
                const isSelected = item.path === selectedPath;
                return (
                  <div
                    key={item.path}
                    role="listitem"
                    className={`group flex h-7 items-center rounded-md pr-1 text-xs transition-colors ${
                      isSelected
                        ? 'bg-studio-accent-soft font-medium text-studio-fg'
                        : 'text-studio-fg hover:bg-studio-subtle'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={item.kind === 'other'}
                      onClick={() => onSelectFile(item.path)}
                      onDoubleClick={() => onOpenFile?.(item.path)}
                      className="flex h-full min-w-0 flex-1 cursor-pointer disabled:cursor-default items-center justify-between gap-2 px-2 text-left"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {iconForFile(item)}
                        <span className="truncate">
                          {item.basename}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {item.dirty && (
                          <span
                            aria-label={t('files.unsavedChanges')}
                            className="size-1.5 rounded-full bg-studio-warm"
                          />
                        )}
                      </span>
                    </button>
                    <EntryTestControls path={item.path} status={testStatuses.get(item.path)} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
