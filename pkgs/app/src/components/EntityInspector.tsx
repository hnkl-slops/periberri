import { Box, Code2, Cpu, Database, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSnapshot } from 'valtio';
import { Accordion, AccordionItem } from './Accordion.tsx';
import { Badge } from './Badge.tsx';
import { IconButton } from './IconButton.tsx';
import { NumberScrubInput } from './NumberScrubInput.tsx';
import { SearchSelect } from './SearchSelect.tsx';
import { Select } from './Select.tsx';
import { Switch } from './Switch.tsx';
import { toast } from './Toast.tsx';
import type { SceneVocabulary } from '@periberri/builder/sceneVocabulary';
import { useProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { CodeField } from './CodeField.tsx';
import { CommitInput } from './CommitInput.tsx';
import { FieldEditor } from './FieldEditor.tsx';
import { formatValue } from '../../scripts/nativeDevtools/formatValue.ts';
import {
  attachSceneRecord,
  behaviorsRequiring,
  deleteSceneEntities,
  detachSceneRecord,
  renameSceneEntity,
  setSceneEntitiesEnabled,
  setSceneEntityParent,
  setSceneEntityPrefab,
  setSceneEntityTransform,
  setSceneRecordField,
  type SceneRecordKind,
  type TransformKey,
} from '../state/sceneEditing.ts';
import { openFileInScriptEditor, studioStore, type LiveRows } from '../state/studioStore.ts';
import type { PrefabDef, SceneEntityDef } from '@periberri/core';
import { useTranslation, type LocalizeKeys } from '../locales/index.ts';

const DEG_PER_RAD = 180 / Math.PI;

const TRANSFORM_ROWS: ReadonlyArray<{
  labelKey: LocalizeKeys;
  keys: readonly [TransformKey, TransformKey, TransformKey];
  fallback: number;
  step: number;
  /** Shown units per unit in the file. */
  perUnit: number;
}> = [
  { labelKey: 'entity.position', keys: ['x', 'y', 'z'], fallback: 0, step: 0.1, perUnit: 1 },
  // Scene files hold radians.
  { labelKey: 'entity.rotation', keys: ['rx', 'ry', 'rz'], fallback: 0, step: 1, perUnit: DEG_PER_RAD },
  { labelKey: 'entity.scale', keys: ['sx', 'sy', 'sz'], fallback: 1, step: 0.05, perUnit: 1 },
];

const AXIS_COLORS = ['x', 'y', 'z'] as const;
const NO_PARENT = '__none__';
const NO_PREFAB = '';
/** The tables that the engine fills from `transform` and `parent` of an entity. */
const ENTITY_TABLES = new Set(['Transform', 'Hierarchy']);

const findDefinition = ({ behaviors, tables }: SceneVocabulary, name: string) =>
  behaviors.find((behavior) => behavior.name === name) ?? tables.find((table) => table.name === name);

/** Goes to the code of a component or a behavior. Those of the engine have none in the project, and get no button. */
function DefinitionButton({ name, vocabulary }: { name: string; vocabulary: SceneVocabulary }) {
  const t = useTranslation();
  const place = findDefinition(vocabulary, name)?.place;
  if (!place) return null;
  return (
    <IconButton size="xs" label={t('entity.openDefinition', { name })} onClick={() => openFileInScriptEditor(studioStore, place.path, place)}>
      <Code2 />
    </IconButton>
  );
}

/**
 * Edits one `components` or `behaviors` entry. Fields the code defines come first, then any others in the file.
 * Values its prefab sets show through until the entity sets its own.
 */
function RecordSection({
  entity,
  inherited,
  kind,
  name,
  vocabulary,
  live,
}: {
  entity: SceneEntityDef;
  inherited: PrefabDef | undefined;
  kind: SceneRecordKind;
  name: string;
  vocabulary: SceneVocabulary;
  /** The values in the running game, shown in place of those in the file. */
  live: Readonly<Record<string, unknown>> | undefined;
}) {
  const t = useTranslation();
  const values: Record<string, unknown> = { ...inherited?.[kind]?.[name], ...entity[kind]?.[name], ...live };
  const isOwn = entity[kind]?.[name] !== undefined;
  // `components` may name a behavior too.
  const behavior = vocabulary.behaviors.find((b) => b.name === name);
  const definition = findDefinition(vocabulary, name);
  const fields = definition?.fields ?? [];
  const extraKeys = Object.keys(values).filter((key) => !fields.some((f) => f.key === key));
  const lockedBy = kind === 'components' ? behaviorsRequiring(entity, name, vocabulary) : [];
  const requires = behavior?.requires ?? [];
  const id = entity.id!;

  return (
    <AccordionItem
      title={name}
      subtitle={isOwn ? (definition ? definition.place?.path : t('entity.notFoundInCode')) : t('entity.fromPrefab')}
      icon={!behavior ? <Database className="size-3.5 text-studio-muted" /> : <Cpu className="size-3.5 text-studio-muted" />}
      locked={lockedBy.length > 0}
      lockReason={lockedBy.length > 0 ? t('entity.requiredBy', { names: lockedBy.join(', ') }) : undefined}
      actions={<>
        <DefinitionButton name={name} vocabulary={vocabulary} />
        {isOwn && <IconButton
          size="xs"
          variant="danger"
          label={lockedBy.length > 0 ? t('entity.requiredBy', { names: lockedBy.join(', ') }) : t('entity.remove', { name })}
          disabled={lockedBy.length > 0}
          onClick={() => {
            const res = detachSceneRecord(studioStore, id, kind, name, vocabulary);
            if (!res.removed) {
              toast({ variant: 'warning', title: t('entity.cannotRemove', { name }), description: t('entity.requiredBy', { names: res.blockedBy.join(', ') }) });
            }
          }}
        >
          <Trash2 />
        </IconButton>}
      </>}
    >
      <div className="flex flex-col gap-2">
        {requires.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 rounded bg-studio-subtle px-2 py-1 text-[11px] text-studio-secondary">
            <span className="font-mono text-studio-accent-ink">use:</span>
            {requires.map((table) => (
              <Badge key={table} variant="cyan" size="xs">
                {table}
              </Badge>
            ))}
          </div>
        )}
        {fields.map((field) => (
          <FieldEditor
            key={field.key}
            label={field.key}
            value={values[field.key]}
            field={field}
            onChange={(v) => setSceneRecordField(studioStore, id, kind, name, field.key, v)}
          />
        ))}
        {extraKeys.map((key) => (
          <FieldEditor
            key={key}
            label={key}
            value={values[key]}
            field={undefined}
            onChange={(v) => setSceneRecordField(studioStore, id, kind, name, key, v)}
          />
        ))}
        {fields.length === 0 && extraKeys.length === 0 && (
          <p className="text-xs text-studio-muted">{t('entity.noValues')}</p>
        )}
      </div>
    </AccordionItem>
  );
}

/** What only the running game has put on an entity. It is not in the scene file, so it cannot be edited here. */
function LiveRecords({ rows, hidden, vocabulary }: { rows: LiveRows; hidden: ReadonlySet<string>; vocabulary: SceneVocabulary }) {
  const shown = Object.entries(rows).filter(([name]) => !ENTITY_TABLES.has(name) && !hidden.has(name));
  return shown.map(([name, values]) => (
    <AccordionItem
      key={name}
      title={name}
      icon={<Database className="size-3.5 text-studio-muted" />}
      actions={<DefinitionButton name={name} vocabulary={vocabulary} />}
      defaultOpen
    >
      <LiveValues values={values} />
    </AccordionItem>
  ));
}

function LiveValues({ values }: { values: Readonly<Record<string, unknown>> }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
      {Object.entries(values).map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-studio-secondary">{key}</dt>
          <dd className="text-right font-mono text-studio-fg [overflow-wrap:anywhere]">{formatValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Shows what the running game holds about an entity that the scene file does not list, such as a part of a prefab. */
export function LiveEntityInspector({ rows, vocabulary }: { rows: LiveRows; vocabulary: SceneVocabulary }) {
  const t = useTranslation();
  const { Transform } = rows;
  return (
    <Accordion>
      {Transform && (
        <AccordionItem title={t('entity.transform')} defaultOpen>
          <LiveValues values={Transform} />
        </AccordionItem>
      )}
      <LiveRecords rows={rows} hidden={new Set()} vocabulary={vocabulary} />
    </Accordion>
  );
}

/** Edits one entity of the open scene in the engine's `SceneEntityDef` shape. */
export function EntityInspector({ entityId, vocabulary }: { entityId: string; vocabulary: SceneVocabulary }) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const [recordKind, setRecordKind] = useState<SceneRecordKind>('behaviors');
  const entities = snap.project.scene?.definition.entities ?? [];
  const entity = entities.find((e) => e.id === entityId);
  const { prefabs } = useProjectMetadata();
  if (!entity) return null;

  const source = entity.prefab === undefined ? undefined : prefabs.get(entity.prefab);
  const inherited = source?.prefab;
  const inWorld = snap.isPlaying && snap.previewEntity?.path === entityId ? snap.previewEntity : null;
  const live = inWorld?.rows ?? undefined;
  const recordNames = new Set(
    (['components', 'behaviors'] as const).flatMap((kind) => [...Object.keys(inherited?.[kind] ?? {}), ...Object.keys(entity[kind] ?? {})]),
  );

  const refuse = (title: string, reason: string | null) => {
    if (reason) toast({ variant: 'warning', title, description: reason });
  };
  const parentOptions = [
    { value: NO_PARENT, label: t('entity.noParent') },
    ...entities
      .filter((e) => e.id !== entityId && e.name !== undefined)
      .map((e) => ({ value: e.id!, label: e.name! })),
  ];
  const parentId = entities.find((e) => e.name !== undefined && e.name === entity.parent)?.id ?? NO_PARENT;
  const addable = (recordKind === 'components' ? vocabulary.tables : vocabulary.behaviors).filter(
    ({ name }) => !recordNames.has(name) && !ENTITY_TABLES.has(name),
  );

  const handleAttach = (name: string) => {
    const added = attachSceneRecord(studioStore, entityId, recordKind, name, vocabulary);
    const brought = added.filter((n) => n !== name);
    toast({
      variant: 'success',
      title: t('entity.attached', { name }),
      description: brought.length > 0 ? t('entity.alsoAdded', { names: brought.join(', ') }) : undefined,
    });
  };

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 border-b border-studio-border bg-studio-canvas px-3 py-2">
        <Box className="size-4 shrink-0 text-studio-accent-ink" />
        <div className="min-w-0 flex-1">
          <CommitInput
            value={entity.name ?? ''}
            placeholder={t('common.name')}
            aria-label={t('entity.entityName')}
            onCommit={(name) => refuse(t('entity.nameNotChanged'), renameSceneEntity(studioStore, entityId, name))}
          />
        </div>
        <Switch
          aria-label={t('entity.enabled')}
          checked={entity.enabled !== false}
          onCheckedChange={(enabled) => setSceneEntitiesEnabled(studioStore, [entityId], enabled)}
        />
        <IconButton size="xs" variant="danger" label={t('entity.delete')} onClick={() => deleteSceneEntities(studioStore, [entityId])}>
          <Trash2 />
        </IconButton>
      </div>

      {inWorld && (
        <div className="flex items-center gap-1.5 border-b border-studio-border px-3 py-1.5 text-xs text-studio-secondary">
          <span className={`size-1.5 rounded-full ${live ? 'bg-studio-success' : 'bg-studio-muted'}`} />
          {live ? t('entity.liveValues') : t('entity.notInWorld')}
        </div>
      )}

      <Accordion>
        <AccordionItem title={t('entity.title')} defaultOpen>
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-studio-secondary">{t('entity.parent')}</span>
              <SearchSelect
                size="xs"
                aria-label={t('entity.parent')}
                value={parentId}
                options={parentOptions}
                onChange={(next) =>
                  refuse(t('entity.parentNotChanged'), setSceneEntityParent(studioStore, entityId, next === NO_PARENT ? null : next))
                }
              />
            </div>
            <CodeField
              label={t('entity.prefab')}
              codeLabel={t('entity.openPrefab')}
              onOpenCode={source ? () => openFileInScriptEditor(studioStore, source.path) : null}
            >
              <SearchSelect
                size="xs"
                className="w-full"
                aria-label={t('entity.prefab')}
                value={entity.prefab ?? NO_PREFAB}
                // A prefab that no longer exists is not among the options.
                placeholder={entity.prefab}
                options={[
                  { value: NO_PREFAB, label: t('common.none') },
                  ...vocabulary.prefabs.map(({ name }) => ({ value: name, label: name })),
                ]}
                onChange={(prefab) => setSceneEntityPrefab(studioStore, entityId, prefab)}
              />
            </CodeField>
          </div>
        </AccordionItem>

        <AccordionItem title={t('entity.transform')} defaultOpen>
          <div className="flex flex-col gap-2.5">
            {TRANSFORM_ROWS.map((row) => (
              <div key={t(row.labelKey)}>
                <div className="mb-1 text-xs font-medium text-studio-secondary">{t(row.labelKey)}</div>
                <div className="grid grid-cols-3 gap-1">
                  {row.keys.map((key, i) => (
                    <NumberScrubInput
                      key={key}
                      label={AXIS_COLORS[i]!.toUpperCase()}
                      labelColor={AXIS_COLORS[i]}
                      value={((live?.['Transform']?.[key] as number | undefined) ?? entity.transform?.[key] ?? inherited?.transform?.[key] ?? row.fallback) * row.perUnit}
                      step={row.step}
                      onChange={(v) => setSceneEntityTransform(studioStore, entityId, key, v / row.perUnit)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </AccordionItem>

        {(['components', 'behaviors'] as const).flatMap((kind) =>
          [...new Set([...Object.keys(inherited?.[kind] ?? {}), ...Object.keys(entity[kind] ?? {})])].map((name) => (
            <RecordSection key={`${kind}:${name}`} entity={entity} inherited={inherited} kind={kind} name={name} vocabulary={vocabulary} live={live?.[name]} />
          )),
        )}
        {live && <LiveRecords rows={live} hidden={recordNames} vocabulary={vocabulary} />}
      </Accordion>

      <div className="border-t border-studio-border bg-studio-sidebar p-2.5">
        <div className="mb-1.5 text-xs font-medium text-studio-secondary">{t('entity.add')}</div>
        <div className="flex items-center gap-1.5">
          <Select size="xs" className="w-28 shrink-0" value={recordKind} options={[
              { value: 'components', label: t('entity.component') },
              { value: 'behaviors', label: t('entity.behavior') },
            ]} onChange={setRecordKind} />
          <SearchSelect
            size="xs"
            className="min-w-0 flex-1"
            aria-label={t('entity.nameToAdd')}
            placeholder={addable.length > 0 ? t('pickList.addPlaceholder') : t('pickList.nothingToAdd')}
            value=""
            options={addable.map(({ name }) => ({ value: name, label: name }))}
            onChange={handleAttach}
          />
        </div>
      </div>
    </div>
  );
}
