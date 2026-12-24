import { Code2, SquareMousePointer, X } from 'lucide-react';
import { useTranslation } from '../locales/index.ts';
import { openFileInScriptEditor, studioStore, type PickedElement } from '../state/studioStore.ts';
import { Accordion, AccordionItem } from './Accordion.tsx';
import { Button } from './Button.tsx';
import { IconButton } from './IconButton.tsx';
import { ThemeField } from './ThemeField.tsx';

/** What can be changed about an element, with the value of a style that does not set it. */
const TEXT_FIELDS: Readonly<Record<string, unknown>> = { color: '#ffffff', fontSize: 16, fontFamily: '', lineHeight: 0, letterSpacing: 0 };
const BOX_FIELDS: Readonly<Record<string, unknown>> = {
  backgroundColor: 'rgba(0, 0, 0, 0)',
  borderColor: 'rgba(0, 0, 0, 0)',
  borderWidth: 0,
  borderRadius: 0,
  gap: 0,
};
const PLACE_FIELDS: Readonly<Record<string, unknown>> = { translateX: 0, translateY: 0, scale: 1, opacity: 1 };
/** Shown only for an element that sets them, since what they are otherwise depends on the layout. */
const SIZE_FIELDS = ['width', 'height', 'padding'];

/** Restyles the element of the GUI that was clicked in the preview, through `elements` of the theme file. */
export function ElementInspector({ element }: { element: PickedElement }) {
  const t = useTranslation();
  const { id, style, location } = element;
  const own = { ...(element.type === 'text' ? TEXT_FIELDS : BOX_FIELDS), ...PLACE_FIELDS };
  const fields = [
    ...Object.entries(own).map(([name, unset]) => [name, style[name] ?? unset] as const),
    ...SIZE_FIELDS.filter((name) => style[name] !== undefined).map((name) => [name, style[name]] as const),
  ];
  const parent = element.ancestors[0];

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 border-b border-studio-border bg-studio-canvas px-3 py-2">
        <SquareMousePointer className="size-4 shrink-0 text-studio-accent-ink" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-studio-fg">{id ?? (element.text || element.type)}</span>
        {location && location.file in studioStore.project.files && (
          <IconButton size="xs" label={t('element.openCode')} onClick={() => openFileInScriptEditor(studioStore, location.file, location)}>
            <Code2 />
          </IconButton>
        )}
        <IconButton
          size="xs"
          label={t('element.deselect')}
          onClick={() => {
            studioStore.pickedElement = null;
          }}
        >
          <X />
        </IconButton>
      </div>
      {parent !== undefined && (
        <div className="border-b border-studio-border bg-studio-canvas px-3 py-1.5">
          <Button size="xs" variant="ghost" onClick={() => (studioStore.elementToFind = parent)}>
            {t('element.selectParent', { id: parent })}
          </Button>
        </div>
      )}
      {id === null ? (
        <p className="px-3 py-2 text-xs text-studio-secondary">{t('element.noId')}</p>
      ) : (
        <Accordion>
          <AccordionItem title={t('element.style')}>
            <div className="flex flex-col gap-2">
              {fields.map(([name, value]) => (
                <ThemeField key={name} path={['elements', id, name]} name={name} value={value} />
              ))}
            </div>
          </AccordionItem>
          {element.interactive &&
            (['hovered', 'pressed'] as const).map((state) => (
              <AccordionItem key={state} title={t(`element.${state}`)}>
                <div className="flex flex-col gap-2">
                  {(['backgroundColor', 'borderColor'] as const).map((name) => (
                    <ThemeField key={name} path={['elements', id, state, name]} name={name} value={style[name] ?? BOX_FIELDS[name]} />
                  ))}
                </div>
              </AccordionItem>
            ))}
        </Accordion>
      )}
    </div>
  );
}
