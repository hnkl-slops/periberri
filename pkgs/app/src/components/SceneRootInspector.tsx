import { Globe } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { Accordion, AccordionItem } from './Accordion.tsx';
import { editSceneRoot, UI_LAYER_PREFIX, uiLayerId } from '../state/sceneEditing.ts';
import { findScenePlaces, listCallableProcedures, openPlaces, useProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { openFileInScriptEditor, studioStore } from '../state/studioStore.ts';
import { listUiLayers } from '../state/uiLayerEditing.ts';
import { CodeField } from './CodeField.tsx';
import { CommitInput } from './CommitInput.tsx';
import { PickList } from './PickList.tsx';
import { SearchSelect } from './SearchSelect.tsx';
import { useTranslation } from '../locales/index.ts';

/** Edits the scene's own fields in the engine's `SceneDefinition` shape. */
export function SceneRootInspector() {
  const t = useTranslation();
  const { previewUi, project, runtimeProcedures } = useSnapshot(studioStore);
  const { scene } = project;
  const symbols = useProjectMetadata();
  const sceneId = scene?.definition.id ?? '';
  const scenePlaces = findScenePlaces(symbols, sceneId);
  if (!scene) return null;
  const { definition } = scene;
  const onEnter = definition.onEnter?.proc ?? '';
  const layers = listUiLayers({ project: studioStore.project, previewUi }, symbols);
  const known = new Set([...previewUi.layers.map(({ id }) => id), ...symbols.uiComponents.map(({ name }) => name)]);
  const callable = listCallableProcedures({ runtimeProcedures }, symbols);
  const procedure = symbols.procedures.find(({ name }) => name === onEnter);

  return (
    <Accordion>
      <AccordionItem title={t('sceneRoot.title')} icon={<Globe className="size-3.5 text-studio-muted" />} defaultOpen>
        <div className="flex flex-col gap-2.5">
          <CodeField
            label={t('sceneRoot.sceneId')}
            codeLabel={scenePlaces.length > 0 ? t('sceneRoot.openUses') : t('sceneRoot.noUses')}
            onOpenCode={scenePlaces.length > 0 ? () => openPlaces(studioStore, sceneId, scenePlaces) : null}
          >
            <CommitInput
              aria-label={t('sceneRoot.sceneId')}
              value={sceneId}
              onCommit={(id) => {
                if (id.trim() !== '') editSceneRoot(studioStore, (s) => void (s.id = id.trim()));
              }}
            />
          </CodeField>
          <CodeField
            label={t('sceneRoot.onEnter')}
            codeLabel={t('sceneRoot.openProcedure')}
            onOpenCode={procedure ? () => openFileInScriptEditor(studioStore, procedure.path, procedure) : null}
          >
            <SearchSelect
              size="xs"
              aria-label={t('sceneRoot.onEnter')}
              value={onEnter}
              options={[...new Set(['', onEnter, ...callable])].sort().map((name) => ({
                value: name,
                label: name === '' ? t('common.none') : name,
              }))}
              onChange={(proc) =>
                editSceneRoot(studioStore, (s) => {
                  if (proc === '') delete s.onEnter;
                  else s.onEnter = { ...s.onEnter, proc };
                })
              }
            />
          </CodeField>
          {onEnter !== '' && !callable.includes(onEnter) && (
            <p role="status" className="text-xs text-studio-warm">
              {procedure ? t('yamlProblem.unregisteredProcedure', { name: onEnter }) : t('entity.notFoundInCode')}
            </p>
          )}
          <PickList
            label={t('sceneRoot.uiLayers')}
            value={(definition.ui ?? []).map(uiLayerId)}
            options={layers}
            hasCode={(id) => symbols.components.some(({ name }) => name === id)}
            onOpenCode={(id) => openPlaces(studioStore, id, symbols.components.filter(({ name }) => name === id))}
            problemOf={(id) => (previewUi.layers.length === 0 || known.has(id) ? null : t('yamlProblem.unknownLayer', { name: id }))}
            onSelect={(id) => {
              studioStore.selectedTreeIds = [`${UI_LAYER_PREFIX}${id}`];
            }}
            onChange={(ids) =>
              editSceneRoot(studioStore, (s) => {
                // Layers that stay keep their props and zOrder.
                const kept = new Map((s.ui ?? []).map((layer) => [uiLayerId(layer), layer]));
                const ui = ids.map((id) => kept.get(id) ?? id);
                if (ui.length === 0) delete s.ui;
                else s.ui = ui;
              })
            }
          />
        </div>
      </AccordionItem>
    </Accordion>
  );
}
