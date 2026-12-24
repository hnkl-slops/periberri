import { Layers } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { FieldEditor } from './FieldEditor.tsx';
import { Accordion, AccordionItem } from './Accordion.tsx';
import { NumberScrubInput } from './NumberScrubInput.tsx';
import { Switch } from './Switch.tsx';
import { setUiLayerEnabled, setUiLayerOrder, setUiLayerProp, uiLayerId } from '../state/sceneEditing.ts';
import type { VocabularyFieldKind } from '@periberri/builder/sceneVocabulary';
import { studioStore } from '../state/studioStore.ts';
import { useTranslation } from '../locales/index.ts';

/** Edits one UI layer of the open scene. Its name is edited in the list on the scene itself. */
export function UiLayerInspector({ layerId }: { layerId: string }) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const layer = snap.project.scene?.definition.ui?.find((candidate) => uiLayerId(candidate) === layerId);
  if (layer === undefined) return null;
  const { zOrder = 0, enabled = true, props = {} } = typeof layer === 'string' ? {} : layer;
  const fields = snap.previewUi.layers.find(({ id }) => id === layerId)?.fields ?? [];

  return (
    <Accordion>
      <AccordionItem title={t('uiLayer.title')} subtitle={layerId} icon={<Layers className="size-3.5 text-studio-muted" />} defaultOpen>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-studio-fg">{t('uiLayer.enabled')}</span>
            <Switch
              aria-label={t('uiLayer.layerEnabled')}
              checked={enabled}
              onCheckedChange={(next) => setUiLayerEnabled(studioStore, layerId, next)}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-studio-secondary">{t('uiLayer.order')}</span>
            <NumberScrubInput
              className="w-28"
              value={zOrder}
              step={1}
              onChange={(next) => setUiLayerOrder(studioStore, layerId, next)}
            />
          </div>
          {fields.map((field) => (
            <FieldEditor
              key={field.name}
              label={field.name}
              value={props[field.name] ?? field.value}
              field={{ ...field, key: field.name, kind: typeof field.value as VocabularyFieldKind, defaultValue: field.value }}
              step={1}
              onChange={(value) => setUiLayerProp(studioStore, layerId, field.name, value)}
            />
          ))}
        </div>
      </AccordionItem>
    </Accordion>
  );
}
