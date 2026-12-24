import { listSceneFiles } from '../data/studioProject.ts';
import { switchScene } from '../state/sceneSwitching.ts';
import { SearchSelect } from './SearchSelect.tsx';
import {
  Box,
  Code2,
  Copy,
  FolderTree,
  Globe,
  Layers,
  LayoutTemplate,
  Lightbulb,
  Palette,
  Plus,
  Search,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useMemo, useState } from 'react';
import { useSnapshot } from 'valtio';
import { findUiPart, SCENE_FILE_SUFFIX, type UiPart, type UiPartPath } from '@periberri/builder';
import type { SceneEntityDef } from '@periberri/core';
import { Button } from './Button.tsx';
import { EmptyState } from './EmptyState.tsx';
import { IconButton } from './IconButton.tsx';
import { Input } from './Input.tsx';
import { Panel, PanelHeader } from './Panel.tsx';
import { toast } from './Toast.tsx';
import { TreeView, type TreeNode } from './TreeView.tsx';
import type { ProjectMetadata, UiLayerFile } from '@periberri/builder/projectIndex';
import { useProjectMetadata } from '../feats/symbol-indexing/index.ts';
import {
  addSceneEntity,
  attachedNames,
  createSceneDocument,
  deleteSceneEntities,
  duplicateSceneEntities,
  renameSceneEntity,
  setSceneEntitiesEnabled,
  setUiLayerEnabled,
  UI_LAYER_PREFIX,
  uiLayerId,
} from '../state/sceneEditing.ts';
import { studioStore, type PreviewElement } from '../state/studioStore.ts';
import { codeTreeId } from '../state/uiCodeRows.ts';
import {
  canAddUiPart,
  canDropUiPart,
  deleteUiPart,
  dropUiPart,
  duplicateUiPart,
  isPlainPart,
  parseUiPartTreeId,
  removeUiLayer,
  shiftUiPart,
  uiPartTreeId,
} from '../state/uiLayerEditing.ts';
import { AddUiLayerMenu, AddUiPartMenu, iconOfUiPart, NewUiLayerDialog } from './UiLayerMenus.tsx';
import { useTranslation } from '../locales/index.ts';

function iconForComponents(names: readonly string[]): ReactNode {
  if (names.some((name) => name.includes('Camera'))) return <Video />;
  if (names.some((name) => name.includes('Light') || name.includes('Environment'))) return <Lightbulb />;
  return <Box />;
}

type Prefabs = ProjectMetadata['prefabs'];

/** What a prefab puts under its instance. These rows belong to the prefab's file, not to the scene. */
function buildPrefabNodes(prefabName: string | undefined, prefabs: Prefabs, parentTreeId: string): TreeNode[] {
  const entry = prefabName === undefined ? undefined : prefabs.get(prefabName);
  if (!entry) return [];
  return buildNodes(
    entry.prefab.children ?? [],
    prefabs,
    (_entity, index) => `${parentTreeId}/${index}`,
    // Visibility is set on the entities of the scene.
    () => ({}),
  );
}

function buildNodes(
  entities: readonly SceneEntityDef[],
  prefabs: Prefabs,
  createTreeId: (entity: SceneEntityDef, index: number) => string,
  extras: (entity: SceneEntityDef) => Pick<TreeNode, 'visible'>,
): TreeNode[] {
  const childrenByParent = new Map<string | undefined, number[]>();
  const names = new Set(entities.map((entity) => entity.name));
  entities.forEach(({ parent }, index) => {
    // An entity whose parent does not exist is shown at the top, where it can be found and fixed.
    const key = parent !== undefined && names.has(parent) ? parent : undefined;
    childrenByParent.set(key, [...(childrenByParent.get(key) ?? []), index]);
  });
  const nodesUnder = (parent: string | undefined): TreeNode[] =>
    (childrenByParent.get(parent) ?? []).map((index) => {
      const entity = entities[index]!;
      const id = createTreeId(entity, index);
      const prefab = entity.prefab === undefined ? undefined : prefabs.get(entity.prefab)?.prefab;
      const components = [...attachedNames(prefab ?? {}), ...attachedNames(entity)];
      const children = [
        ...(entity.name === undefined ? [] : nodesUnder(entity.name)),
        ...buildPrefabNodes(entity.prefab, prefabs, id),
      ];
      return {
        id,
        label: entity.name ?? entity.prefab ?? components[0] ?? `#${index}`,
        icon: iconForComponents(components),
        isPrefab: entity.prefab !== undefined,
        children: children.length > 0 ? children : undefined,
        ...extras(entity),
      };
    });
  return nodesUnder(undefined);
}

/** The elements of the running game by the file and place they are written in. */
function indexElements(elements: readonly PreviewElement[], found = new Map<string, PreviewElement[]>()): ReadonlyMap<string, readonly PreviewElement[]> {
  for (const element of elements) {
    const key = placeKey(element.file, element.at);
    const same = found.get(key);
    if (same) same.push(element);
    else found.set(key, [element]);
    indexElements(element.children, found);
  }
  return found;
}

const placeKey = (file: string, at: string): string => `${file}:${at}`;

/** What the code of a component has made. Elements from one place, as a loop makes them, share a row. */
function buildCodeNodes(elements: readonly PreviewElement[], parentId: string): TreeNode[] {
  return Array.from(Map.groupBy(elements, ({ file, at }) => placeKey(file, at)), ([place, [first, ...more]]) => {
    const id = codeTreeId(parentId, place);
    return {
      id,
      label: first!.id ?? first!.name,
      icon: <Code2 />,
      meta: more.length > 0 ? `×${more.length + 1}` : undefined,
      children: buildCodeNodes(first!.children, id),
    };
  });
}

/**
 * The parts of a layer as its file has them, with how often the running game has made each. `shown` is null while no game
 * tells its elements. What is inside a part that is not there now is not marked again.
 */
function buildPartNodes({ path: file, layer }: UiLayerFile, shown: ReadonlyMap<string, readonly PreviewElement[]> | null): TreeNode[] {
  const build = (part: UiPart, path: UiPartPath, isParentShown: boolean): TreeNode => {
    const { id, type, component, children = [], at } = part;
    const treeId = uiPartTreeId(layer.id, path);
    const made = shown?.get(placeKey(file, at)) ?? [];
    const isMarked = shown !== null && isParentShown && made.length !== 1;
    // What its own code adds around the parts of the file.
    const inside = component === undefined ? [] : (made[0]?.children.filter((element) => element.file !== file) ?? []);
    return {
      id: treeId,
      label: id ?? component ?? type!,
      icon: iconOfUiPart(type),
      meta: isMarked ? `×${made.length}` : undefined,
      children:
        children.length > 0
          ? children.map((child, index) => build(child, [...path, index], made.length > 0))
          : inside.length > 0
            ? buildCodeNodes(inside, treeId)
            : undefined,
    };
  };
  return [build(layer.root, [], true)];
}

export function SceneOutlinerPane() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const [search, setSearch] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const { scene, manifest, files } = snap.project;
  // Rows of the scene's own entities. Prefab children, groups and UI layers are not edited from the tree.
  const entityIds = useMemo(() => new Set(scene?.definition.entities.map((e) => e.id)), [scene]);
  const isEntityRow = (node: TreeNode) => entityIds.has(node.id);
  // An action on a selected row goes to the whole selection. On another row it goes to that row alone.
  const actionTargets = (id: string): readonly string[] =>
    snap.selectedTreeIds.includes(id) ? snap.selectedTreeIds : [id];
  const metadata = useProjectMetadata();
  const { prefabs, uiLayers } = metadata;
  const [isNamingLayer, setIsNamingLayer] = useState(false);

  const elements = snap.previewElements as readonly PreviewElement[] | null;
  const shownElements = useMemo(() => elements && indexElements(elements), [elements]);

  const treeNodes = useMemo<TreeNode[]>(() => {
    if (!scene) return [];
    // While an edit is on its way to the game, the places that it tells are those of the text before.
    const buildLayerNodes = (file: UiLayerFile) => buildPartNodes(file, snap.previewUiLayers[file.path] === files[file.path]?.content ? shownElements : null);
    return [
      {
        id: 'scene-root',
        label: scene.definition.id,
        icon: <Globe />,
        children: [
          {
            id: 'group-world',
            label: t('outliner.world'),
            icon: <FolderTree />,
            meta: String(scene.definition.entities.length),
            children: buildNodes(scene.definition.entities, prefabs, (entity) => entity.id!, (entity) => ({
              visible: entity.enabled !== false,
            })),
          },
          {
            id: 'group-ui',
            label: t('outliner.ui'),
            icon: <Layers />,
            meta: String(scene.definition.ui?.length ?? 0),
            children: scene.definition.ui?.map((layer) => ({
              id: `${UI_LAYER_PREFIX}${uiLayerId(layer)}`,
              label: uiLayerId(layer),
              icon: <LayoutTemplate />,
              visible: typeof layer === 'string' || layer.enabled !== false,
              children: uiLayers.has(uiLayerId(layer)) ? buildLayerNodes(uiLayers.get(uiLayerId(layer))!) : undefined,
            })),
          },
        ],
      },
    ];
  }, [scene, prefabs, uiLayers, shownElements, snap.previewUiLayers, files, t]);

  const handlePartKey = (treeId: string, e: KeyboardEvent): void => {
    const { layer, path } = parseUiPartTreeId(treeId)!;
    const part = findUiPart(uiLayers.get(layer)!.layer, path);
    if (!part || !isPlainPart(part, path)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') deleteUiPart(studioStore, layer, path);
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') duplicateUiPart(studioStore, layer, path);
    else if (e.altKey && e.key === 'ArrowUp') shiftUiPart(studioStore, layer, path, -1);
    else if (e.altKey && e.key === 'ArrowDown') shiftUiPart(studioStore, layer, path, 1);
    else return;
    e.preventDefault();
  };

  const renderUiActions = (id: string): ReactNode => {
    if (id.startsWith(UI_LAYER_PREFIX)) {
      const layer = id.slice(UI_LAYER_PREFIX.length);
      return (
        <IconButton size="xs" label={t('uiPart.removeLayer')} onClick={() => removeUiLayer(studioStore, layer)}>
          <X />
        </IconButton>
      );
    }
    const place = parseUiPartTreeId(id);
    const file = place && uiLayers.get(place.layer);
    const part = file && findUiPart(file.layer, place.path);
    if (!place || !file || !part) return null;
    const { layer, path } = place;
    return (
      <>
        {canAddUiPart(metadata, file, path) && <AddUiPartMenu layer={layer} path={path} />}
        {isPlainPart(part, path) && (
          <>
            <IconButton size="xs" label={t('uiPart.duplicate')} onClick={() => duplicateUiPart(studioStore, layer, path)}>
              <Copy />
            </IconButton>
            <IconButton size="xs" label={t('uiPart.delete')} onClick={() => deleteUiPart(studioStore, layer, path)}>
              <Trash2 />
            </IconButton>
          </>
        )}
      </>
    );
  };

  const scenePaths = listSceneFiles([...Object.keys(snap.project.files), ...(scene ? [scene.path] : [])]);

  return (
    <Panel className="bg-studio-sidebar">
      <PanelHeader
        title={scenePaths.length > 0 ? <SceneSelect paths={scenePaths} openPath={scene?.path} entryScene={manifest.entryScene} /> : t('outliner.sceneTree')}
        actions={
          <>
            <IconButton
              size="xs"
              label={t('outliner.editTheme')}
              pressed={snap.selectedTreeIds.includes('group-ui')}
              onClick={() => {
                studioStore.pickedElement = null;
                studioStore.selectedTreeIds = ['group-ui'];
              }}
            >
              <Palette />
            </IconButton>
            {scene && (
              <IconButton size="xs" label={t('outliner.addEntity')} onClick={() => addSceneEntity(studioStore)}>
                <Plus />
              </IconButton>
            )}
          </>
        }
      />

      {isNamingLayer && <NewUiLayerDialog onClose={() => setIsNamingLayer(false)} />}
      {scene ? (
        <>
          <div className="px-2 pt-2">
            <Input
              size="xs"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('outliner.filter')}
              aria-label={t('outliner.filterTree')}
              leftIcon={<Search className="size-3" />}
              clearable
              onClear={() => setSearch('')}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            <TreeView
              aria-label={t('outliner.tree')}
              nodes={treeNodes}
              selectedIds={snap.selectedTreeIds}
              defaultExpandedIds={['scene-root', 'group-world', 'group-ui']}
              searchQuery={search}
              onSelect={(node) => {
                if (node.id === 'group-world') return;
                studioStore.selectedTreeIds = [node.id];
                const place = parseUiPartTreeId(node.id);
                const part = place && findUiPart(uiLayers.get(place.layer)!.layer, place.path);
                // The preview outlines it.
                if (part?.id !== undefined) studioStore.elementToFind = part.id;
              }}
              canDrop={(id, targetId, place) => {
                const [from, to] = [parseUiPartTreeId(id), parseUiPartTreeId(targetId)];
                return from !== null && to?.layer === from.layer && canDropUiPart(studioStore, from.layer, from.path, to.path, place);
              }}
              onDrop={(id, targetId, place) => {
                const { layer, path } = parseUiPartTreeId(id)!;
                dropUiPart(studioStore, layer, path, parseUiPartTreeId(targetId)!.path, place);
              }}
              onHover={(node) => {
                studioStore.hoveredTreeId = node?.id ?? null;
              }}
              onSelectMany={(ids) => {
                // Only entities are selected together. The scene, UI layers and prefab parts are selected alone.
                const entities = ids.filter((id) => entityIds.has(id));
                if (entities.length > 0) studioStore.selectedTreeIds = entities;
                else if (ids.length === 0) studioStore.selectedTreeIds = ['scene-root'];
              }}
              onToggleVisibility={(id, nextVisible) => {
                if (id.startsWith(UI_LAYER_PREFIX)) setUiLayerEnabled(studioStore, id.slice(UI_LAYER_PREFIX.length), nextVisible);
                else setSceneEntitiesEnabled(studioStore, actionTargets(id), nextVisible);
              }}
              onDoubleClick={(node) => {
                if (isEntityRow(node)) setRenamingId(node.id);
              }}
              onRowKeyDown={(node, e) => {
                if (parseUiPartTreeId(node.id)) handlePartKey(node.id, e);
                if (!isEntityRow(node)) return;
                if (e.key === 'F2') {
                  e.preventDefault();
                  setRenamingId(node.id);
                } else if (e.key === 'Delete' || e.key === 'Backspace') {
                  e.preventDefault();
                  deleteSceneEntities(studioStore, actionTargets(node.id));
                } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
                  e.preventDefault();
                  duplicateSceneEntities(studioStore, actionTargets(node.id));
                }
              }}
              renamingId={renamingId}
              onRenameCancel={() => setRenamingId(null)}
              onRenameCommit={(node, name) => {
                setRenamingId(null);
                if (name === node.label) return;
                const reason = renameSceneEntity(studioStore, node.id, name);
                if (reason) toast({ variant: 'warning', title: t('entity.nameNotChanged'), description: reason });
              }}
              renderMark={(node) => node.id === 'group-ui' && <AddUiLayerMenu onCreate={() => setIsNamingLayer(true)} />}
              renderActions={(node) =>
                isEntityRow(node) ? (
                  <>
                    <IconButton
                      size="xs"
                      label={t('outliner.duplicate')}
                      onClick={() => duplicateSceneEntities(studioStore, actionTargets(node.id))}
                    >
                      <Copy />
                    </IconButton>
                    <IconButton
                      size="xs"
                      label={t('outliner.deleteEntity')}
                      onClick={() => deleteSceneEntities(studioStore, actionTargets(node.id))}
                    >
                      <Trash2 />
                    </IconButton>
                  </>
                ) : (
                  renderUiActions(node.id)
                )
              }
            />
          </div>
        </>
      ) : (
        <EmptyState
          className="flex-1"
          icon={<FolderTree />}
          title={t('outliner.noScene')}
          description={
            manifest.entryScene.endsWith(SCENE_FILE_SUFFIX)
              ? t('outliner.sceneUnreadable', { path: manifest.entryScene })
              : manifest.entryScene
                ? t('outliner.sceneNotYaml', { path: manifest.entryScene })
                : t('outliner.sceneMissing')
          }
          actions={
            <Button size="xs" onClick={() => createSceneDocument(studioStore)}>
              {t('outliner.createScene')}
            </Button>
          }
        />
      )}
    </Panel>
  );
}

/** Names the open scene, and opens another one. */
function SceneSelect({ paths, openPath, entryScene }: { paths: readonly string[]; openPath: string | undefined; entryScene: string }) {
  const t = useTranslation();
  return (
    <SearchSelect
      size="xs"
      className="max-w-full border-transparent bg-transparent font-semibold"
      aria-label={t('outliner.openScene')}
      placeholder={t('outliner.sceneTree')}
      value={openPath ?? ''}
      options={paths.map((path) => ({
        value: path,
        label: path.split('/').at(-1)!.slice(0, -SCENE_FILE_SUFFIX.length),
        ...(path === entryScene ? { note: t('outliner.entryScene') } : {}),
      }))}
      onChange={(path) => {
        const problem = switchScene(studioStore, path);
        if (problem) toast({ variant: 'warning', title: t('outliner.sceneNotOpened'), description: problem });
      }}
    />
  );
}
