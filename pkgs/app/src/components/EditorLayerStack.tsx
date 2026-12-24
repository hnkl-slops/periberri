import { PanelTop, X } from 'lucide-react';
import type * as MonacoEditor from 'monaco-editor';
import { type CSSProperties, useEffect, useRef } from 'react';
import { useSnapshot } from 'valtio';
import { useTranslation } from '../locales/index.ts';
import { closeOnEscape } from '../monaco/closeOnEscape.ts';
import { rememberEditorLayer } from '../monaco/goToDefinition.ts';
import {
  closeEditorLayersAbove,
  openEditorLayer,
  openFileInScriptEditor,
  studioStore,
  type EditorLayer,
} from '../state/studioStore.ts';
import type { NamePlace } from '../feats/symbol-indexing/index.ts';
import { cn } from '../utils/cn.ts';
import { CodeEditor } from './CodeEditor.tsx';
import { IconButton } from './IconButton.tsx';
import { NameTargetsView } from './NameTargetsView.tsx';
import { PanelHeader } from './Panel.tsx';

/** How many layers show behind the front one. Deeper ones hide behind the last of them. */
const MAX_VISIBLE_BEHIND = 3;
const SHIFT_PER_LAYER_PX = 18;

/** Moves a layer back and to the left, so that its edge shows. `depth` is how many layers are in front of it. */
function layerDepthStyle(depth: number): CSSProperties {
  if (depth === 0) return {};
  const step = Math.min(depth, MAX_VISIBLE_BEHIND);
  return {
    transform: `translateX(${-step * SHIFT_PER_LAYER_PX}px) scale(${1 - step * 0.03})`,
    opacity: depth > MAX_VISIBLE_BEHIND ? 0 : 1,
  };
}

/**
 * What was reached by going to a definition, over the right of the editor. The latest is in front, and the ones it
 * was reached through show their edges behind it. `onEmpty` runs after the user closes the last one.
 */
export function EditorLayerStack({ onEmpty }: { onEmpty: () => void }) {
  const { editorLayers } = useSnapshot(studioStore);

  const closeFront = () => {
    studioStore.editorLayers = studioStore.editorLayers.slice(0, -1);
    if (studioStore.editorLayers.length === 0) onEmpty();
  };

  return (
    <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-3/5">
      {editorLayers.map((layer, index) => (
        <EditorLayerPane
          key={layer.id}
          layer={layer}
          depth={editorLayers.length - 1 - index}
          onClose={closeFront}
        />
      ))}
    </div>
  );
}

interface EditorLayerPaneProps {
  layer: Readonly<EditorLayer>;
  depth: number;
  onClose: () => void;
}

function EditorLayerPane({ layer, depth, onClose }: EditorLayerPaneProps) {
  const t = useTranslation();
  const editorRef = useRef<MonacoEditor.editor.IStandaloneCodeEditor | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const isFront = depth === 0;
  const title = layer.kind === 'file' ? layer.path : layer.name;

  useEffect(() => {
    if (isFront) (layer.kind === 'file' ? editorRef : sectionRef).current?.focus();
  }, [isFront, layer.kind]);

  const openPlace = (place: NamePlace) => {
    if (place.kind === 'line') {
      const { path, line, column } = place;
      openEditorLayer(studioStore, { kind: 'file', path, line, column }, layer.id);
      return;
    }
    studioStore.selectedTreeIds = [place.entityId];
    studioStore.activeMode = 'workspace';
  };

  const openAsTab = () => {
    if (layer.kind !== 'file') return;
    const position = editorRef.current?.getPosition();
    openFileInScriptEditor(
      studioStore,
      layer.path,
      position ? { line: position.lineNumber, column: position.column } : layer,
    );
  };

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={title}
      onKeyDown={(e) => {
        if (layer.kind === 'name' && e.key === 'Escape') onClose();
      }}
      style={layerDepthStyle(depth)}
      className={cn(
        'pointer-events-auto absolute inset-0 origin-left overflow-hidden bg-studio-canvas outline-none',
        'rounded-l-xl border border-r-0 border-studio-border-strong',
        'shadow-[var(--studio-popover-shadow)] transition-[transform,opacity] duration-300 ease-out',
        'starting:translate-x-full motion-reduce:transition-none',
      )}
    >
      <div inert={!isFront} className="isolate flex h-full flex-col">
        <PanelHeader
          title={title}
          actions={
            <>
              {layer.kind === 'file' && (
                <IconButton size="xs" label={t('script.openAsTab')} onClick={openAsTab}>
                  <PanelTop />
                </IconButton>
              )}
              <IconButton size="xs" label={t('script.closeLayer')} onClick={onClose}>
                <X />
              </IconButton>
            </>
          }
        />
        <div className="min-h-0 flex-1">
          {layer.kind === 'file' ? (
            <CodeEditor
              path={layer.path}
              onMount={(editor, monaco) => {
                editorRef.current = editor;
                closeOnEscape(editor, monaco, t('script.closeLayer'), onClose);
                rememberEditorLayer(editor, layer.id);
                editor.setPosition({ lineNumber: layer.line, column: layer.column });
                // The editor does not know its height yet, and would put the line at the top, under the sticky lines.
                editor.layout();
                editor.revealLineInCenter(layer.line);
                editor.focus();
              }}
            />
          ) : (
            <NameTargetsView targets={layer.targets} onOpenPlace={openPlace} />
          )}
        </div>
      </div>
      {!isFront && (
        <button
          type="button"
          aria-label={t('script.backToLayer', { path: title })}
          title={title}
          className={cn(
            // Opaque, since the sliver of code that would show is unreadable.
            'absolute inset-0 cursor-pointer bg-studio-subtle hover:bg-studio-border',
            'transition-[background-color,opacity] duration-300 starting:opacity-0 motion-reduce:transition-none',
          )}
          onClick={() => closeEditorLayersAbove(studioStore, layer.id)}
        />
      )}
    </section>
  );
}
