import { UI_PART_TYPES, type UiPartPath, type UiPartType } from '@periberri/builder';
import {
  Columns3,
  Frame,
  Gauge,
  Image,
  MousePointerClick,
  Plus,
  Puzzle,
  Rows3,
  ScrollText,
  Square,
  StretchVertical,
  Type,
} from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { useSnapshot } from 'valtio';
import { useProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { useTranslation } from '../locales/index.ts';
import { uiLayerId } from '../state/sceneEditing.ts';
import { studioStore } from '../state/studioStore.ts';
import { addUiLayer, addUiPart, createUiLayer, listComponentsToEmbed, listUiLayers, refuseUiLayerName } from '../state/uiLayerEditing.ts';
import { Button } from './Button.tsx';
import { Dialog } from './Dialog.tsx';
import { IconButton } from './IconButton.tsx';
import { Input } from './Input.tsx';
import { Menu } from './Menu.tsx';

const PART_ICONS: Readonly<Record<UiPartType, ReactNode>> = {
  Box: <Square />,
  Row: <Columns3 />,
  Col: <Rows3 />,
  ScrollView: <ScrollText />,
  NineSlice: <Frame />,
  Text: <Type />,
  Button: <MousePointerClick />,
  Sprite: <Image />,
  Meter: <Gauge />,
  Spacer: <StretchVertical />,
};

export function iconOfUiPart(type: UiPartType | undefined): ReactNode {
  return type === undefined ? <Puzzle /> : PART_ICONS[type];
}

function AddMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="h-auto p-0" render={<IconButton size="xs" label={label} />}>
        <Plus />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="start" sideOffset={4}>
          <Menu.Popup className="max-h-(--available-height) overflow-y-auto [&_svg]:size-3.5 [&_svg]:text-studio-muted">{children}</Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The button on the UI row of the scene tree: makes a new layer, or lists one that the project has. */
export function AddUiLayerMenu({ onCreate }: { onCreate: () => void }) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const metadata = useProjectMetadata();
  const listed = snap.project.scene?.definition.ui?.map(uiLayerId) ?? [];
  const others = listUiLayers(studioStore, metadata).filter((id) => !listed.includes(id));
  return (
    <AddMenu label={t('uiPart.addLayer')}>
      <Menu.Item onClick={onCreate}>
        <Plus />
        {t('uiPart.newLayer')}
      </Menu.Item>
      {others.length > 0 && <Menu.Separator />}
      {others.map((id) => (
        <Menu.Item key={id} onClick={() => addUiLayer(studioStore, id)}>
          {iconOfUiPart(undefined)}
          {id}
        </Menu.Item>
      ))}
    </AddMenu>
  );
}

/** The button on a part of a layer: adds a part into it or after it. */
export function AddUiPartMenu({ layer, path }: { layer: string; path: UiPartPath }) {
  const t = useTranslation();
  const embeddable = listComponentsToEmbed(useProjectMetadata(), layer);
  return (
    <AddMenu label={t('uiPart.add')}>
      {UI_PART_TYPES.map((type) => (
        <Menu.Item key={type} onClick={() => addUiPart(studioStore, layer, path, { type })}>
          {iconOfUiPart(type)}
          <span className="flex-1">{t(`uiPart.types.${type}`)}</span>
          <span className="font-mono text-[11px] text-studio-muted">{type}</span>
        </Menu.Item>
      ))}
      {embeddable.length > 0 && <Menu.Separator />}
      {embeddable.map((component) => (
        <Menu.Item key={component} onClick={() => addUiPart(studioStore, layer, path, { component })}>
          {iconOfUiPart(undefined)}
          {component}
        </Menu.Item>
      ))}
    </AddMenu>
  );
}

/** Asks for the name of a new layer. */
export function NewUiLayerDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const trimmed = name.trim();
  const refusal = trimmed === '' ? null : refuseUiLayerName(studioStore, trimmed);
  const isReady = trimmed !== '' && refusal === null;
  const create = () => {
    if (!isReady) return;
    createUiLayer(studioStore, trimmed);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="sm"
      initialFocus={inputRef}
      title={t('uiPart.newLayerTitle')}
      description={t('uiPart.newLayerHint')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!isReady} onClick={create}>
            {t('uiPart.create')}
          </Button>
        </>
      }
    >
      <Input
        ref={inputRef}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          // The focus goes back to the button of the menu, which the key would press again.
          e.preventDefault();
          create();
        }}
        placeholder="Hud"
        aria-label={t('common.name')}
        aria-invalid={refusal !== null}
      />
      {refusal !== null && (
        <p role="alert" className="mt-1.5 text-xs text-studio-danger">
          {refusal}
        </p>
      )}
    </Dialog>
  );
}
