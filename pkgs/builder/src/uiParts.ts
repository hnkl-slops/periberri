/** What a UI layer in a `.ui.tsx` file is made of, as Studio shows and edits it. `uiLayerFile.ts` reads it from the code. */

/** An expression of the code, for a value that is not written out. */
export interface UiCode {
  readonly code: string;
  /** The field of a resource that it reads and nothing else, such as `hp` of `HeroResource`. */
  readonly reads?: { readonly identifier: string; readonly field: string };
  /** Whether it is several things beside each other in an element, which no single expression can take the place of. */
  readonly isMixed?: true;
}

/** A field of a resource to read. Writing it adds the import and the hook that it needs. */
export interface UiSource {
  /** The variable that holds the resource, and the module that exports it. */
  readonly identifier: string;
  readonly from: string;
  readonly field: string;
}

export type UiScalar = string | number | boolean;
export type UiValue<T extends UiScalar = UiScalar> = T | UiCode | { readonly source: UiSource };

/** Calls a procedure. */
export interface UiAction {
  readonly proc: string;
  readonly args?: Readonly<Record<string, UiValue>>;
}

export type UiPartStyle = Readonly<Record<string, unknown>>;

/** The values of a part that Studio edits. It is either of a `type` of the engine, or a `component` of the project. */
export interface UiPartValues {
  readonly type?: UiPartType;
  readonly component?: string;
  /** What a component is given. */
  readonly props?: Readonly<Record<string, unknown>>;
  /** The name for `ui/theme.yaml` and for tests. */
  readonly id?: string;
  /** The entries that are written out in it. What it takes from a constant is not among them. */
  readonly style?: UiPartStyle;
  readonly text?: UiValue;
  /** The ID of a text in `locales/`, in place of `text`, and what goes into places such as `{ $hp }` of it. */
  readonly message?: string;
  readonly with?: Readonly<Record<string, UiValue>>;
  readonly onClick?: UiAction | UiCode;
  readonly disabled?: UiValue<boolean>;
  /** The look of the text of a button. */
  readonly textStyle?: UiPartStyle;
  /** These go over `style` while the button is in the state. */
  readonly hoveredStyle?: UiPartStyle;
  readonly focusedStyle?: UiPartStyle;
  readonly pressedStyle?: UiPartStyle;
  readonly texture?: UiValue<string>;
  readonly slices?: readonly number[] | UiCode;
  readonly value?: UiValue<number>;
  readonly max?: UiValue<number>;
  readonly orientation?: string | UiCode;
  readonly size?: UiValue<number>;
}

/** One element of a layer. */
export interface UiPart extends UiPartValues {
  readonly children?: readonly UiPart[];
  /** `line:column` of its tag, by which the running game names what it has made of it. */
  readonly at: string;
  /** How the code decides whether it is there, or how often. Only the code can move such a part or take it away. */
  readonly made?: 'condition' | 'loop';
}

export interface UiLayer {
  /** The name of the component, which scenes list in `ui`. */
  readonly id: string;
  readonly root: UiPart;
}

export const isUiCode = (value: unknown): value is UiCode => typeof value === 'object' && value !== null && typeof (value as UiCode).code === 'string';

/** How Studio edits a value of a part. */
export type UiFieldKind =
  | { readonly kind: 'number' | 'boolean' | 'image' }
  | { readonly kind: 'choice'; readonly options: readonly string[] }
  | { readonly kind: 'text' | 'action' | 'slices' | 'style' };

/** The parts of the engine that Studio offers, with the values that each has besides those of every part. */
export const UI_PARTS = {
  Box: {},
  Row: {},
  Col: {},
  ScrollView: {},
  NineSlice: { texture: { kind: 'image' }, slices: { kind: 'slices' } },
  Text: { text: { kind: 'text' } },
  Button: {
    text: { kind: 'text' },
    onClick: { kind: 'action' },
    disabled: { kind: 'boolean' },
    textStyle: { kind: 'style' },
    hoveredStyle: { kind: 'style' },
    focusedStyle: { kind: 'style' },
    pressedStyle: { kind: 'style' },
  },
  Sprite: { texture: { kind: 'image' } },
  Meter: {
    value: { kind: 'number' },
    max: { kind: 'number' },
    orientation: { kind: 'choice', options: ['horizontal', 'vertical'] },
  },
  Spacer: { size: { kind: 'number' } },
} as const satisfies Record<string, Record<string, UiFieldKind>>;

export type UiPartType = keyof typeof UI_PARTS;

export const UI_PART_TYPES = Object.keys(UI_PARTS) as readonly UiPartType[];

const CONTAINERS: readonly string[] = ['Box', 'Row', 'Col', 'ScrollView', 'NineSlice'] satisfies UiPartType[];

export const isUiContainer = ({ type }: Pick<UiPart, 'type'>): boolean => type !== undefined && CONTAINERS.includes(type);

/** What a value of `style` can be. A `length` is a number or a share such as `50%`, and `edges` one for all sides or one each. */
export type UiStyleKind = 'number' | 'boolean' | 'string' | 'color' | 'length' | 'edges' | 'weight' | 'record' | readonly string[];

/** The values of `style` that Studio edits. */
export const UI_STYLES = {
  position: ['relative', 'absolute'],
  left: 'length',
  top: 'length',
  right: 'length',
  bottom: 'length',
  width: 'length',
  height: 'length',
  minWidth: 'number',
  maxWidth: 'number',
  minHeight: 'number',
  maxHeight: 'number',
  direction: ['row', 'column'],
  gap: 'number',
  alignItems: ['start', 'center', 'end', 'stretch'],
  justifyContent: ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'],
  padding: 'edges',
  margin: 'edges',
  flexGrow: 'number',
  flexShrink: 'number',
  overflow: ['visible', 'hidden', 'scroll'],
  anchorX: 'number',
  anchorY: 'number',
  translateX: 'number',
  translateY: 'number',
  scale: 'number',
  scaleX: 'number',
  scaleY: 'number',
  rotation: 'number',
  zIndex: 'number',
  opacity: 'number',
  backgroundColor: 'color',
  backgroundGradient: 'record',
  backdropFilter: 'record',
  boxShadow: 'record',
  borderColor: 'color',
  borderWidth: 'number',
  borderRadius: 'number',
  scrollbarColor: 'color',
  pointerEvents: ['auto', 'none'],
  color: 'color',
  fontSize: 'number',
  fontFamily: 'string',
  fontWeight: 'weight',
  fontStyle: ['normal', 'italic'],
  lineHeight: 'number',
  letterSpacing: 'number',
  textAlign: ['left', 'center', 'right'],
  tabularNums: 'boolean',
  nowrap: 'boolean',
  textShadow: 'record',
  textStroke: 'record',
} as const satisfies Record<string, UiStyleKind>;

export type UiStyleName = keyof typeof UI_STYLES;

/** Calls `visit` with every part of the layer and the path that leads to it, a part before its children. */
export function eachUiPart(layer: UiLayer, visit: (part: UiPart, path: readonly number[]) => void): void {
  const walk = (part: UiPart, path: readonly number[]): void => {
    visit(part, path);
    part.children?.forEach((child, index) => walk(child, [...path, index]));
  };
  walk(layer.root, []);
}

/** The part at `path`, which has the position in each list of children. */
export function findUiPart(layer: UiLayer, path: readonly number[]): UiPart | undefined {
  return path.reduce<UiPart | undefined>((part, index) => part?.children?.[index], layer.root);
}
