import {
  extractPlaceables,
  findUiPart,
  IMAGE_FOLDER,
  isExpression,
  isUiCode,
  isUiContainer,
  THEME_FILE,
  UI_PARTS,
  UI_STYLES,
  type UiCode,
  type UiFieldKind,
  type UiPart,
  type UiPartPath,
  type UiStyleKind,
  type UiStyleName,
} from '@periberri/builder';
import type { UiLayerFile } from '@periberri/builder/projectIndex';
import type { VocabularyField, VocabularyTable } from '@periberri/builder/sceneVocabulary';
import { Braces, Check, Code2, Link2, Puzzle, SlidersHorizontal, X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useSnapshot } from 'valtio';
import { listCallableProcedures, useProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { en } from '../locales/en.ts';
import { useTranslation, type LocalizeKeys } from '../locales/index.ts';
import { openFileInScriptEditor, readTranslations, studioStore } from '../state/studioStore.ts';
import { findUiComponent, setUiPart, uiSourceOf } from '../state/uiLayerEditing.ts';
import { getThemeValue } from '../state/uiTheme.ts';
import { Accordion, AccordionItem } from './Accordion.tsx';
import { CodeField } from './CodeField.tsx';
import { ColorInput } from './ColorInput.tsx';
import { CommitInput } from './CommitInput.tsx';
import { FieldEditor } from './FieldEditor.tsx';
import { FileField } from './FileField.tsx';
import { FontField } from './FontField.tsx';
import { IconButton } from './IconButton.tsx';
import { InsetsField, isInsets } from './InsetsField.tsx';
import { Menu } from './Menu.tsx';
import { SearchSelect } from './SearchSelect.tsx';
import { Select } from './Select.tsx';

const IMAGE_FORMATS = ['.png'];

/** What a style is when the part does not set it. */
const UNSET_STYLES: Partial<Record<UiStyleName, unknown>> = {
  position: 'relative',
  direction: 'column',
  alignItems: 'stretch',
  justifyContent: 'start',
  overflow: 'visible',
  pointerEvents: 'auto',
  fontStyle: 'normal',
  textAlign: 'left',
  fontWeight: 400,
  fontSize: 16,
  opacity: 1,
  scale: 1,
  scaleX: 1,
  scaleY: 1,
  flexShrink: 1,
  backgroundColor: 'rgba(0, 0, 0, 0)',
  borderColor: 'rgba(0, 0, 0, 0)',
  scrollbarColor: 'rgba(0, 0, 0, 0)',
  color: '#ffffff',
};
const UNSET_BY_KIND: Partial<Record<Extract<UiStyleKind, string>, unknown>> = { number: 0, boolean: false, string: '', length: '', edges: 0 };

const PLACE_STYLES: readonly UiStyleName[] = ['position', 'left', 'top', 'right', 'bottom', 'width', 'height'];
const BOX_STYLES: readonly UiStyleName[] = ['padding', 'backgroundColor', 'borderColor', 'borderWidth', 'borderRadius', 'opacity'];
const TEXT_STYLES: readonly UiStyleName[] = ['color', 'fontSize', 'fontFamily', 'fontWeight', 'textAlign', 'lineHeight', 'opacity'];

/** The styles that are always listed. The others are added from a list. */
function listLookStyles({ type }: UiPart): readonly UiStyleName[] {
  if (type === undefined) return BOX_STYLES;
  if (type === 'Text') return TEXT_STYLES;
  if (type === 'Sprite' || type === 'Spacer') return ['opacity'];
  if (!isUiContainer({ type })) return BOX_STYLES;
  return [...(type === 'Box' ? (['direction'] as const) : []), 'gap', 'alignItems', 'justifyContent', ...BOX_STYLES];
}

function useFieldLabel(): (name: string) => string {
  const t = useTranslation();
  return (name) => {
    if (name in en.uiPart.fields) return t(`uiPart.fields.${name}` as LocalizeKeys);
    return name in en.themeField ? t(`themeField.${name}` as LocalizeKeys) : name;
  };
}

/** A field with what can be done to its value beside it. */
function WithActions({ children, actions }: { children: ReactNode; actions: ReactNode }) {
  return (
    <div className="flex items-end gap-1">
      <div className="min-w-0 flex-1">{children}</div>
      {/* The fields stay in line where there is nothing to do. */}
      <div className="w-6 shrink-0">{actions}</div>
    </div>
  );
}

/** Edits an expression of the code. One that does not parse stays in the field with a note, and the file is not changed. */
function ExpressionField({ label, code, onChange }: { label: string; code: UiCode; onChange: (value: unknown) => void }) {
  const t = useTranslation();
  const [refused, setRefused] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-studio-secondary">{label}</span>
      {code.isMixed ? (
        <>
          <code className="truncate font-mono text-xs text-studio-fg">{code.code}</code>
          <span className="text-xs text-studio-muted">{t('uiPart.editInFile')}</span>
        </>
      ) : (
        <CommitInput
          value={refused ?? code.code}
          aria-label={label}
          onCommit={(text) => {
            const isReady = isExpression(text);
            setRefused(isReady ? null : text);
            if (isReady) onChange({ code: text });
          }}
        />
      )}
      {refused !== null && (
        <p role="alert" className="text-xs text-studio-danger">
          {t('uiPart.badExpression')}
        </p>
      )}
    </div>
  );
}

/** A kind of value that a field of a resource must have. A `text` can show numbers as well. */
type SourceKind = 'number' | 'boolean' | 'string' | 'text';

/** What a layer can read: the fields of resources that a variable of a module holds. */
function useSources(layerPath: string, kind?: SourceKind) {
  const { resources } = useProjectMetadata().vocabulary;
  return useMemo(
    () =>
      resources
        .flatMap((resource) =>
          resource.fields
            .filter((field) => kind === undefined || (kind === 'text' ? field.kind !== 'boolean' : field.kind === kind))
            .flatMap(({ key }) => {
              const source = uiSourceOf(layerPath, resource, key);
              return source ? [{ name: `${resource.name}.${key}`, source, place: resource.place }] : [];
            }),
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [resources, layerPath, kind],
  );
}

/** Chooses a field of a resource. */
function SourceField({ label, code, kind, layerPath, onChange }: { label: string; code: UiCode; kind?: SourceKind; layerPath: string; onChange: (value: unknown) => void }) {
  const t = useTranslation();
  const sources = useSources(layerPath, kind);
  const chosen = sources.find(({ source }) => source.identifier === code.reads?.identifier && source.field === code.reads.field);
  const { place } = chosen ?? {};
  return (
    <CodeField
      label={label}
      codeLabel={t('entity.openDefinition', { name: chosen?.name ?? code.code })}
      onOpenCode={place ? () => openFileInScriptEditor(studioStore, place.path, place) : null}
    >
      <SearchSelect
        size="xs"
        aria-label={label}
        value={chosen?.name ?? ''}
        placeholder={code.code}
        options={sources.map(({ name }) => ({ value: name, label: name }))}
        onChange={(name) => onChange({ source: sources.find((source) => source.name === name)!.source })}
      />
    </CodeField>
  );
}

const kindOfValue = (value: unknown): 'fixed' | 'source' | 'expression' => (!isUiCode(value) ? 'fixed' : value.reads ? 'source' : 'expression');

/** Edits a value that is fixed, read from a resource or worked out by code, with a menu to go between them. */
function ValueField({
  label,
  value,
  kind,
  fallback,
  layerPath,
  onChange,
  children,
}: {
  label: string;
  value: unknown;
  /** Any field without one. */
  kind?: SourceKind;
  /** What the value is without one, and what it goes back to from the code. */
  fallback: number | boolean | string;
  layerPath: string;
  onChange: (value: unknown) => void;
  /** Edits a fixed value. */
  children?: ReactNode;
}) {
  const t = useTranslation();
  const [first] = useSources(layerPath, kind);
  const now = kindOfValue(value);
  const choices = [
    { is: 'fixed', label: t('uiPart.useValue'), icon: <SlidersHorizontal />, next: fallback },
    { is: 'source', label: t('uiPart.useSource'), icon: <Link2 />, next: first && { source: first.source } },
    { is: 'expression', label: t('uiPart.useExpression'), icon: <Braces />, next: { code: isUiCode(value) ? value.code : JSON.stringify(value ?? fallback) } },
  ] as const;
  // An expression that is a literal reads as a fixed value, so the field for one is open before it is written.
  const [isWriting, setIsWriting] = useState(false);
  const shown = isWriting && now === 'fixed' ? 'expression' : now;
  return (
    <WithActions
      actions={
        <Menu.Root>
          <Menu.Trigger className="h-auto p-0" render={<IconButton size="xs" label={t('uiPart.valueKind', { name: label })} pressed={shown !== 'fixed'} />}>
            {choices.find(({ is }) => is === shown)!.icon}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner align="end" sideOffset={4}>
              <Menu.Popup className="[&_svg]:size-3.5 [&_svg]:text-studio-muted">
                {choices.map(({ is, label: text, icon, next }) => (
                  <Menu.Item
                    key={is}
                    disabled={next === undefined}
                    onClick={() => {
                      if (is === shown) return;
                      setIsWriting(is === 'expression');
                      if (is !== 'expression' && !(is === 'fixed' && now === 'fixed')) onChange(next);
                    }}
                  >
                    {icon}
                    <span className="flex-1">{text}</span>
                    {is === shown && <Check />}
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      }
    >
      {shown === 'expression' || (isWriting && isUiCode(value)) ? (
        <ExpressionField label={label} code={choices[2].next as UiCode} onChange={onChange} />
      ) : shown === 'source' ? (
        <SourceField label={label} code={value as UiCode} kind={kind} layerPath={layerPath} onChange={onChange} />
      ) : (
        (children ?? <FieldEditor label={label} value={value ?? fallback} step={1} onChange={onChange} />)
      )}
    </WithActions>
  );
}

/** Edits values by name, as the arguments of a procedure are. */
function NamedValuesField({
  label,
  values,
  layerPath,
  onChange,
}: {
  label: string;
  values: Readonly<Record<string, unknown>>;
  layerPath: string;
  onChange: (name: string, value: unknown) => void;
}) {
  const t = useTranslation();
  return (
    <div className="flex flex-col gap-2 border-l border-studio-border pl-2">
      <span className="text-xs text-studio-muted">{label}</span>
      {Object.entries(values).map(([name, value]) => (
        <WithActions
          key={name}
          actions={
            <IconButton size="xs" label={t('uiPart.clear', { name })} onClick={() => onChange(name, undefined)}>
              <X />
            </IconButton>
          }
        >
          <ValueField label={name} value={value} fallback="" layerPath={layerPath} onChange={(next) => onChange(name, readScalar(next))} />
        </WithActions>
      ))}
      <CommitInput
        value=""
        placeholder={t('uiPart.addValue')}
        aria-label={t('uiPart.addValue')}
        onCommit={(name) => {
          if (name.trim() !== '' && !(name.trim() in values)) onChange(name.trim(), '');
        }}
      />
    </div>
  );
}

/** Typed arguments are numbers or switches when they look like one. */
function readScalar(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value === 'true' || value === 'false') return value === 'true';
  return value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
}

interface PartEditorProps {
  readonly part: UiPart;
  /** The file of the layer, from which imports start. */
  readonly layerPath: string;
  readonly set: (keys: readonly string[], value: unknown) => void;
  readonly setAll: (changes: readonly (readonly [keys: readonly string[], value: unknown])[]) => void;
}

function TextEditor({ part, layerPath, set, setAll }: PartEditorProps) {
  const t = useTranslation();
  const label = useFieldLabel()('text');
  const { files, manifest } = useSnapshot(studioStore).project;
  const texts = useMemo(() => readTranslations(files, manifest.defaultLocale), [files, manifest.defaultLocale]);
  const { text, message } = part;
  const kind = message !== undefined ? 'message' : kindOfValue(text);
  const [first] = useSources(layerPath, 'text');
  const names = [...new Set([...extractPlaceables(texts.get(message ?? '') ?? ''), ...Object.keys(part.with ?? {})])];
  const change = (next: typeof kind): void => {
    if (next === kind) return;
    const written = isUiCode(text) || text === undefined ? (texts.get(message ?? '') ?? 'Text') : text;
    if (next === 'message') {
      setAll([[['text'], undefined], [['message'], [...texts.keys()][0] ?? '']]);
      return;
    }
    const value = next === 'source' ? first && { source: first.source } : next === 'expression' ? { code: `String(${JSON.stringify(written)})` } : written;
    if (value !== undefined) setAll([[['message'], undefined], [['with'], undefined], [['text'], value]]);
  };
  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="text-xs text-studio-secondary">{t('uiPart.textKind')}</span>
        <Select
          size="xs"
          aria-label={t('uiPart.textKind')}
          value={kind}
          options={[
            { value: 'fixed', label: t('uiPart.textFixed') },
            { value: 'message', label: t('uiPart.textMessage') },
            { value: 'source', label: t('uiPart.textSource') },
            { value: 'expression', label: t('uiPart.textExpression') },
          ]}
          onChange={change}
        />
      </div>
      {kind === 'fixed' && <FieldEditor label={label} value={String(text ?? '')} onChange={(next) => set(['text'], next)} />}
      {kind === 'source' && <SourceField label={label} code={text as UiCode} kind="text" layerPath={layerPath} onChange={(next) => set(['text'], next)} />}
      {kind === 'expression' && <ExpressionField label={label} code={text as UiCode} onChange={(next) => set(['text'], next)} />}
      {kind === 'message' && (
        <>
          <SearchSelect
            size="xs"
            aria-label={label}
            value={message!}
            placeholder={message || t('uiPart.chooseMessage')}
            options={Array.from(texts, ([id, value]) => ({ value: id, label: id, note: value }))}
            onChange={(id) => setAll([[['message'], id], [['with'], undefined]])}
          />
          {names.map((name) => (
            <ValueField key={name} label={name} value={part.with?.[name]} kind="text" fallback="" layerPath={layerPath} onChange={(next) => set(['with', name], readScalar(next))} />
          ))}
        </>
      )}
    </>
  );
}

function ActionEditor({ part, layerPath, set }: PartEditorProps) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const metadata = useProjectMetadata();
  const { onClick } = part;
  if (isUiCode(onClick)) return <ExpressionField label={t('uiPart.onClick')} code={onClick} onChange={(next) => set(['onClick'], next)} />;
  const proc = onClick?.proc ?? '';
  const place = metadata.procedures.find(({ name }) => name === proc);
  return (
    <>
      <CodeField
        label={t('uiPart.onClick')}
        codeLabel={t('sceneRoot.openProcedure')}
        onOpenCode={place ? () => openFileInScriptEditor(studioStore, place.path, place) : null}
      >
        <SearchSelect
          size="xs"
          aria-label={t('uiPart.onClick')}
          value={proc}
          options={[...new Set(['', proc, ...listCallableProcedures(snap, metadata)])].map((name) => ({ value: name, label: name || t('common.none') }))}
          onChange={(name) => set(['onClick'], name === '' ? undefined : { ...onClick, proc: name })}
        />
      </CodeField>
      {proc !== '' && (
        <NamedValuesField label={t('uiPart.args')} values={onClick?.args ?? {}} layerPath={layerPath} onChange={(name, value) => set(['onClick', 'args', name], value)} />
      )}
    </>
  );
}

/** Edits one of the values that only some parts have. */
function PartField({ name, kind, ...editor }: PartEditorProps & { name: string; kind: UiFieldKind }) {
  const t = useTranslation();
  const label = useFieldLabel()(name);
  const { part, layerPath, set } = editor;
  const value = part[name as keyof UiPart];
  const onChange = (next: unknown) => set([name], next);
  switch (kind.kind) {
    case 'text':
      return <TextEditor {...editor} />;
    // It has a section of its own.
    case 'style':
      return null;
    case 'action':
      return <ActionEditor {...editor} />;
    case 'choice':
      if (isUiCode(value)) return <ExpressionField label={label} code={value} onChange={onChange} />;
      return (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-studio-secondary">{label}</span>
          <Select
            size="xs"
            className="w-28"
            aria-label={label}
            value={String(value ?? kind.options[0])}
            options={kind.options.map((option) => ({ value: option, label: option }))}
            onChange={onChange}
          />
        </div>
      );
    case 'slices':
      if (isUiCode(value)) return <ExpressionField label={label} code={value} onChange={onChange} />;
      return <InsetsField label={label} value={isInsets(value) ? value : [0, 0, 0, 0]} onChange={onChange} />;
    case 'image':
      return (
        <ValueField label={label} value={value} kind="string" fallback="" layerPath={layerPath} onChange={onChange}>
          <FileField label={label} value={String(value ?? '')} formats={IMAGE_FORMATS} importFolder={IMAGE_FOLDER} onChange={onChange} />
        </ValueField>
      );
    case 'number':
    case 'boolean': {
      const fallback = kind.kind === 'boolean' ? false : name === 'max' ? 1 : 0;
      return (
        <ValueField label={label} value={value} kind={kind.kind} fallback={fallback} layerPath={layerPath} onChange={onChange}>
          <FieldEditor label={label} value={value ?? fallback} step={name === 'size' ? 1 : 0.1} onChange={onChange} />
        </ValueField>
      );
    }
  }
}

/** A length is a number of pixels, or a share such as `50%`. */
function readLength(text: string): number | string | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  if (/^(?:auto|-?\d+(?:\.\d+)?%)$/.test(trimmed)) return trimmed;
  return Number.isFinite(Number(trimmed)) ? Number(trimmed) : undefined;
}

/** The styles of a button that are listed for its text and for each of its states. */
const STATE_STYLES: Readonly<Record<string, readonly UiStyleName[]>> = {
  textStyle: ['color', 'fontSize', 'fontWeight'],
  hoveredStyle: ['backgroundColor', 'borderColor'],
  focusedStyle: ['backgroundColor', 'borderColor'],
  pressedStyle: ['backgroundColor', 'borderColor'],
};
/** What `ui/theme.yaml` calls the looks of an element. */
const THEME_GROUPS: Readonly<Record<string, readonly string[]>> = { style: [], hoveredStyle: ['hovered'], focusedStyle: ['focused'], pressedStyle: ['pressed'] };

/** Edits one style, in `style` of the part or in the mapping at `group`. */
function StyleField({ name, part, set, group = 'style' }: PartEditorProps & { name: UiStyleName; group?: string }) {
  const t = useTranslation();
  const label = useFieldLabel()(name);
  const kind: UiStyleKind = UI_STYLES[name];
  const { project, pickedElement } = useSnapshot(studioStore);
  const themeText = project.files[THEME_FILE]?.content;
  // The game knows what the part looks like where it sets nothing, such as the padding of a button.
  const drawn = group === 'style' && part.type !== undefined && part.id !== undefined && pickedElement?.id === part.id ? pickedElement.style[name] : undefined;
  const own = (part[group as keyof UiPart] as UiPart['style'])?.[name];
  const value = own ?? drawn ?? UNSET_STYLES[name] ?? (typeof kind === 'string' ? UNSET_BY_KIND[kind] : kind[0]);
  const onChange = (next: unknown) => set([group, name], next);
  const themeGroup = THEME_GROUPS[group];
  const isThemed = part.id !== undefined && themeGroup !== undefined && getThemeValue(themeText, ['elements', part.id, ...themeGroup, name]) !== undefined;

  const renderEditor = (): ReactNode => {
    if (isUiCode(value)) return <ExpressionField label={label} code={value} onChange={onChange} />;
    if (typeof kind !== 'string') {
      return (
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs text-studio-secondary">{label}</span>
          <Select
            size="xs"
            className="w-28"
            aria-label={label}
            value={String(value)}
            options={kind.map((option) => ({ value: option, label: option }))}
            onChange={onChange}
          />
        </div>
      );
    }
    if (kind === 'color') return <ColorInput size="xs" label={label} value={String(value)} onChange={onChange} />;
    if (name === 'fontFamily') return <FontField label={label} value={String(value)} onChange={onChange} />;
    if (kind === 'length') {
      return (
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs text-studio-secondary">{label}</span>
          <div className="w-28">
            <CommitInput value={String(value)} placeholder="auto" aria-label={label} onCommit={(text) => onChange(readLength(text))} />
          </div>
        </div>
      );
    }
    if (typeof value === 'object' && kind === 'edges' && !Object.values(value as object).some(isUiCode)) {
      const { top = 0, right = 0, bottom = 0, left = 0 } = value as Partial<Record<'top' | 'right' | 'bottom' | 'left', number>>;
      return (
        <InsetsField
          label={label}
          value={[top, right, bottom, left]}
          onChange={([nextTop, nextRight, nextBottom, nextLeft]) => onChange({ top: nextTop, right: nextRight, bottom: nextBottom, left: nextLeft })}
        />
      );
    }
    if (kind === 'record' || typeof value === 'object') {
      return (
        <div className="flex flex-col gap-0.5 text-xs">
          <span className="text-studio-secondary">{label}</span>
          <span className="text-studio-muted">{t('uiPart.editInFile')}</span>
        </div>
      );
    }
    return <FieldEditor label={label} value={value} step={/opacity|scale|flex|anchor/i.test(name) ? 0.05 : name === 'fontWeight' ? 100 : 1} onChange={onChange} />;
  };

  return (
    <div className="flex flex-col gap-0.5">
      <WithActions
        actions={
          own !== undefined && (
            <IconButton size="xs" label={t('uiPart.clear', { name: label })} onClick={() => onChange(undefined)}>
              <X />
            </IconButton>
          )
        }
      >
        {renderEditor()}
      </WithActions>
      {isThemed && <p className="text-[11px] text-studio-warm">{t('uiPart.inherited')}</p>}
    </div>
  );
}

function ComponentEditor({ part, layerPath, set }: PartEditorProps) {
  const kindOf = (value: unknown) => typeof value as 'number' | 'boolean' | 'string';
  const fields = findUiComponent(useProjectMetadata(), part.component)?.fields ?? [];
  const known = new Set(fields.map(({ key }) => key));
  const others = Object.fromEntries(Object.entries(part.props ?? {}).filter(([name]) => !known.has(name)));
  const t = useTranslation();
  return (
    <>
      {fields.map((field) => {
        const { key, defaultValue } = field;
        const value = part.props?.[key];
        const onChange = (next: unknown) => set(['props', key], next);
        return (
          <ValueField key={key} label={key} value={value} kind={kindOf(defaultValue)} fallback={defaultValue} layerPath={layerPath} onChange={onChange}>
            <FieldEditor label={key} value={value} field={field} step={1} onChange={onChange} />
          </ValueField>
        );
      })}
      <NamedValuesField label={t('uiPart.otherProps')} values={others} layerPath={layerPath} onChange={(name, value) => set(['props', name], value)} />
    </>
  );
}

/** Edits one part of a `.ui.tsx` file. */
export function UiPartInspector({ file, layer, path }: { file: UiLayerFile; layer: string; path: UiPartPath }) {
  const t = useTranslation();
  const { previewUi, previewWorld } = useSnapshot(studioStore);
  const metadata = useProjectMetadata();
  const part = findUiPart(file.layer, path);
  if (!part) return null;
  const editor: PartEditorProps = {
    part,
    layerPath: file.path,
    set: (keys, value) => setUiPart(studioStore, layer, path, [[keys, value]]),
    setAll: (changes) => setUiPart(studioStore, layer, path, changes),
  };
  const { type, component, made } = part;
  const [line, column] = part.at.split(':').map(Number) as [number, number];
  const definition = findUiComponent(metadata, component);
  // A component that takes no style is placed by a box around it.
  const takesStyle = type !== undefined || definition?.takesStyle === true || part.style !== undefined;
  const isAbsolute = part.style?.['position'] === 'absolute';
  const place = PLACE_STYLES.filter((name) => isAbsolute || !['left', 'top', 'right', 'bottom'].includes(name) || part.style?.[name] !== undefined);
  const look = listLookStyles(part);
  const others = (Object.keys(UI_STYLES) as UiStyleName[]).filter((name) => !PLACE_STYLES.includes(name) && !look.includes(name));
  const contentFields = type === undefined ? [] : Object.entries(UI_PARTS[type] as Readonly<Record<string, UiFieldKind>>);
  const isNotDrawn = previewWorld !== null && !previewUi.layers.some(({ id }) => id === layer);

  return (
    <>
      <div className="flex items-center gap-2 border-b border-studio-border bg-studio-canvas px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-xs text-studio-fg">{type === undefined ? component : t(`uiPart.types.${type}`)}</span>
        {definition && (
          <IconButton size="xs" label={t('uiPart.openComponent')} onClick={() => openFileInScriptEditor(studioStore, definition.path, definition)}>
            <Puzzle />
          </IconButton>
        )}
        <IconButton size="xs" label={t('uiPart.openFile')} onClick={() => openFileInScriptEditor(studioStore, file.path, { line, column })}>
          <Code2 />
        </IconButton>
      </div>
      {isNotDrawn && (
        <p role="status" className="border-b border-studio-border px-3 py-2 text-xs text-studio-warm">
          {t('uiPart.notDrawn')}
        </p>
      )}
      {made && <p className="border-b border-studio-border px-3 py-2 text-xs text-studio-muted">{t(made === 'loop' ? 'uiPart.madeByLoop' : 'uiPart.madeByCondition')}</p>}
      <Accordion>
        <AccordionItem title={t('uiPart.content')} defaultOpen>
          <div className="flex flex-col gap-2.5">
            {(type !== undefined || definition?.takesId || part.id !== undefined) && (
              <div className="flex flex-col gap-1">
                <span className="text-xs text-studio-secondary">id</span>
                <CommitInput value={part.id ?? ''} aria-label="id" onCommit={(id) => editor.set(['id'], id.trim() || undefined)} />
              </div>
            )}
            {contentFields.map(([name, kind]) => (
              <PartField key={name} name={name} kind={kind} {...editor} />
            ))}
            {type === undefined && <ComponentEditor {...editor} />}
          </div>
        </AccordionItem>
        {takesStyle && (
          <>
            <AccordionItem title={t('uiPart.place')} defaultOpen>
              <div className="flex flex-col gap-2">
                {place.map((name) => (
                  <StyleField key={name} name={name} {...editor} />
                ))}
              </div>
            </AccordionItem>
            <AccordionItem title={t('uiPart.look')} defaultOpen>
              <div className="flex flex-col gap-2">
                {look.map((name) => (
                  <StyleField key={name} name={name} {...editor} />
                ))}
              </div>
            </AccordionItem>
          </>
        )}
        {contentFields.map(
          ([group, kind]) =>
            kind.kind === 'style' && (
              <AccordionItem key={group} title={t(`uiPart.groups.${group}` as LocalizeKeys)}>
                <div className="flex flex-col gap-2">
                  {STATE_STYLES[group]!.map((name) => (
                    <StyleField key={name} name={name} group={group} {...editor} />
                  ))}
                </div>
              </AccordionItem>
            ),
        )}
        {takesStyle && (
          <AccordionItem title={t('uiPart.moreStyles')}>
            <div className="flex flex-col gap-2">
              {others
                .filter((name) => part.style?.[name] !== undefined)
                .map((name) => (
                  <StyleField key={name} name={name} {...editor} />
                ))}
              <SearchSelect
                size="xs"
                aria-label={t('uiPart.addStyle')}
                value=""
                placeholder={t('uiPart.addStyle')}
                options={others
                  .filter((name) => part.style?.[name] === undefined && UI_STYLES[name] !== 'record')
                  .map((name) => ({ value: name, label: name }))}
                onChange={(name) => {
                  const kind: UiStyleKind = UI_STYLES[name as UiStyleName];
                  editor.set(['style', name], UNSET_STYLES[name as UiStyleName] ?? (typeof kind === 'string' ? UNSET_BY_KIND[kind] : kind[0]));
                }}
              />
            </div>
          </AccordionItem>
        )}
      </Accordion>
    </>
  );
}
