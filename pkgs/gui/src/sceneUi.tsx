import { normalizeSchema, type InferRow, type NormalizedField, type SceneUiLayerDef, type SchemaInput } from '@periberri/core';
import { provideUiTexts, type UiTexts } from './hooks.ts';
import { inspectLayers } from './inspector.ts';
import { Box } from './primitives.tsx';
import type { GuiChild, VNode } from './types.ts';
import { getUiComponents } from './uiComponents.ts';

/** A UI layer that takes values from the scene. */
export interface UiLayer {
  (props: any): VNode<any> | null;
  readonly fields?: readonly NormalizedField[];
}

/**
 * Makes a UI layer whose look or behavior the `props` of the scene can set. `props` lists them with their defaults,
 * as the columns of a table are, and Studio offers them when the layer is selected.
 */
export function defineUiLayer<S extends SchemaInput>(props: S, draw: (props: InferRow<S> & { readonly children?: GuiChild }) => VNode<any> | null): UiLayer {
  const fields = normalizeSchema(props);
  const Layer = (given: Readonly<Record<string, unknown>>): VNode<any> | null =>
    draw({
      ...(Object.fromEntries(
        fields.map(({ name, spec }) => [name, typeof given[name] === typeof spec.default ? given[name] : spec.default]),
      ) as InferRow<S>),
      children: given['children'] as GuiChild,
    });
  return Object.assign(Layer, { fields });
}

export interface SceneUiProps {
  /** `MountedScene.ui`, or `SceneDefinition.ui` directly. */
  readonly layers: readonly SceneUiLayerDef[];
  /**
   * The components for layers that need something of the game, by layer id. Exported ones that take plain values only
   * are found without it.
   */
  readonly components?: Readonly<Record<string, UiLayer>>;
  /** What `useUiTexts` gives to the layers. */
  readonly texts?: UiTexts;
}

/**
 * Draws the UI layers a scene lists, each over the whole viewport and passing the pointer through where it is empty.
 * `zOrder` becomes the `zIndex` of the layer, so a `zIndex` inside a layer still counts against the whole screen.
 */
export function SceneUi({ layers, components = {}, texts }: SceneUiProps): VNode<any> {
  provideUiTexts(texts);
  const known = { ...getUiComponents(), ...components };
  inspectLayers(Object.entries(known).map(([id, { fields = [] }]) => ({ id, fields })));
  const ids = new Set<string>();
  const boxes = layers
    .map((layer): Exclude<SceneUiLayerDef, string> => (typeof layer === 'string' ? { id: layer } : layer))
    .filter((layer) => layer.enabled !== false)
    .map(({ id, props, zOrder }) => {
      const Layer = Object.hasOwn(known, id) ? known[id] : undefined;
      if (!Layer) throw new Error(`SceneUi has no component for the UI layer "${id}". Registered: ${Object.keys(known).join(', ') || 'none'}.`);
      // The id is the key that keeps the state of a layer, so two layers cannot share one.
      if (ids.has(id)) throw new Error(`SceneUi got the UI layer "${id}" twice.`);
      ids.add(id);
      return (
        <Box
          key={id}
          id={`layer:${id}`}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            zIndex: zOrder ?? 0,
          }}
        >
          <Layer {...props} />
        </Box>
      );
    });
  return <>{boxes}</>;
}
