import { useSnapshot } from 'valtio';
import { Button } from './Button.tsx';
import { EmptyState } from './EmptyState.tsx';
import { Panel, PanelHeader } from './Panel.tsx';
import { UI_LAYER_PREFIX } from '../state/sceneEditing.ts';
import { openFileInScriptEditor, studioStore, type PickedElement } from '../state/studioStore.ts';
import { EntityInspector, LiveEntityInspector } from './EntityInspector.tsx';
import { ElementInspector } from './ElementInspector.tsx';
import { SceneRootInspector } from './SceneRootInspector.tsx';
import { ThemeInspector } from './ThemeInspector.tsx';
import { UiLayerInspector } from './UiLayerInspector.tsx';
import { UiPartInspector } from './UiPartInspector.tsx';
import { parseCodeTreeId } from '../state/uiCodeRows.ts';
import { parseUiPartTreeId } from '../state/uiLayerEditing.ts';
import { useProjectMetadata, useSceneVocabulary } from '../feats/symbol-indexing/index.ts';
import { THEME_FILE } from '@periberri/builder';
import { useTranslation } from '../locales/index.ts';

/** Shows the editor for what the Scene Tree has selected: an entity, the UI skin, or the scene itself. */
export function InspectorPane() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const vocabulary = useSceneVocabulary();
  const metadata = useProjectMetadata();
  const selectedCount = snap.selectedTreeIds.length;
  const selectedId = snap.selectedTreeIds.at(-1)!;
  const { scene } = snap.project;
  const selectedEntity = scene?.definition.entities.find((e) => e.id === selectedId);
  // Rows under a prefab instance have the ID of the instance, a slash, and their place in the prefab.
  const codePlace = parseCodeTreeId(selectedId);
  const isPrefabPart = !codePlace && selectedId.includes('/');
  const uiPart = parseUiPartTreeId(selectedId);
  const uiFile = uiPart && metadata.uiLayers.get(uiPart.layer);
  const liveRows = snap.isPlaying && snap.previewEntity?.path === selectedId ? snap.previewEntity.rows : null;
  const isTheme = selectedId === 'group-ui';
  const isLayer = selectedId.startsWith(UI_LAYER_PREFIX);
  const element = isTheme || isLayer ? (snap.pickedElement as PickedElement | null) : null;

  return (
    <Panel className="bg-studio-sidebar">
      <PanelHeader
        title={isTheme && !element ? t('inspector.theme') : t('inspector.title')}
        subtitle={
          selectedCount > 1
            ? undefined
            : selectedEntity
              ? selectedEntity.name
              : uiFile
                ? uiFile.path.split('/').at(-1)
              : isTheme || element
                ? THEME_FILE
                : isLayer
                  ? selectedId.slice(UI_LAYER_PREFIX.length)
                  : scene?.definition.id
        }
      />

      <div className="flex-1 min-h-0 overflow-y-auto">
        {selectedCount > 1 ? (
          <EmptyState title={t('inspector.selected', { count: selectedCount })} />
        ) : selectedEntity?.id ? (
          <EntityInspector entityId={selectedEntity.id} vocabulary={vocabulary} />
        ) : codePlace ? (
          <EmptyState
            title={t('inspector.codePart')}
            description={t('inspector.codePartHint', { place: `${codePlace.path}:${codePlace.line}` })}
            actions={
              <Button size="xs" onClick={() => openFileInScriptEditor(studioStore, codePlace.path, codePlace)}>
                {t('element.openCode')}
              </Button>
            }
          />
        ) : uiPart && uiFile ? (
          <UiPartInspector key={selectedId} file={uiFile} layer={uiPart.layer} path={uiPart.path} />
        ) : isPrefabPart && liveRows ? (
          <LiveEntityInspector rows={liveRows} vocabulary={vocabulary} />
        ) : isPrefabPart ? (
          <EmptyState
            title={t('inspector.prefabPart')}
            description={t('inspector.prefabPartHint')}
          />
        ) : element ? (
          <ElementInspector element={element} />
        ) : isTheme ? (
          <ThemeInspector />
        ) : isLayer ? (
          <UiLayerInspector layerId={selectedId.slice(UI_LAYER_PREFIX.length)} />
        ) : scene ? (
          <SceneRootInspector />
        ) : (
          <EmptyState
            title={t('inspector.nothing')}
            description={t('inspector.nothingHint')}
          />
        )}
      </div>
    </Panel>
  );
}
