/**
 * Declarative `@periberri/gui` primitives (`Box`, `Row`, `Col`, `Text`, `Button`,
 * `Slider`, `ScrollView`, `NineSlice`, `Sprite`, `Spacer`, `Meter`, `ArcRing`,
 * `VectorGraphic`, `Surface`, `Kbd`, `Select`, `TextInput`, `NumberInput`, `Dialog`).
 */

import type { KeyCode } from '@periberri/hal';
import { useFocusState, useGuiTheme, useHoverState, usePressState, useRef, useState, useTextPieces } from './hooks.ts';
import { measureTextIntrinsic } from './layout.ts';
import type { NineSliceInsets } from './theme.ts';
import type {
  ColorInput,
  FontStyle,
  FontWeight,
  GuiChild,
  GuiPointerButtonEvent,
  GuiPointerEvent,
  GuiShadowStyle,
  GuiStyle,
  GuiTextStrokeStyle,
  GuiTextTagSpan,
  GuiVectorShape,
  GuiWheelEvent,
  SizeValue,
  SurfacePaintCallback,
  TextAlign,
  VNode,
  VectorLineCap,
} from './types.ts';

export interface BoxProps {
  readonly id?: string;
  readonly style?: GuiStyle;
  readonly focusable?: boolean;
  readonly interactive?: boolean;
  readonly disabled?: boolean;
  readonly tabIndex?: number;
  readonly onClick?: (event?: GuiPointerEvent) => void;
  readonly onPointerDown?: (event: GuiPointerButtonEvent) => void;
  readonly onPointerMove?: (event: GuiPointerEvent) => void;
  readonly onPointerUp?: (event: GuiPointerButtonEvent) => void;
  readonly onWheel?: (deltaY: number, event: GuiWheelEvent) => void;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onHover?: (hovered: boolean) => void;
  readonly children?: GuiChild;
}

export function Box(props: BoxProps): VNode<any> {
  return (
    <box
      id={props.id}
      style={props.style}
      focusable={props.focusable}
      interactive={props.interactive}
      disabled={props.disabled}
      tabIndex={props.tabIndex}
      onClick={props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onWheel={props.onWheel}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onHover={props.onHover}
    >
      {props.children}
    </box>
  );
}

export function Row(props: BoxProps): VNode<any> {
  return (
    <box
      id={props.id}
      style={{ ...props.style, direction: 'row' }}
      focusable={props.focusable}
      interactive={props.interactive}
      disabled={props.disabled}
      tabIndex={props.tabIndex}
      onClick={props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onWheel={props.onWheel}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onHover={props.onHover}
    >
      {props.children}
    </box>
  );
}

export function Col(props: BoxProps): VNode<any> {
  return (
    <box
      id={props.id}
      style={{ ...props.style, direction: 'column' }}
      focusable={props.focusable}
      interactive={props.interactive}
      disabled={props.disabled}
      tabIndex={props.tabIndex}
      onClick={props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onWheel={props.onWheel}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onHover={props.onHover}
    >
      {props.children}
    </box>
  );
}

export interface TextProps {
  readonly id?: string;
  readonly style?: GuiStyle;
  readonly color?: ColorInput;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly align?: TextAlign;
  readonly fontFamily?: string;
  readonly fontWeight?: FontWeight;
  readonly fontStyle?: FontStyle;
  readonly letterSpacing?: number;
  readonly tabularNums?: boolean;
  readonly nowrap?: boolean;
  readonly textShadow?: GuiShadowStyle;
  readonly textStroke?: GuiTextStrokeStyle;
  /** Parts of the text that move, such as the `textTags` of a parsed line. `GuiRoot` needs the `textTags` they name. */
  readonly tags?: readonly GuiTextTagSpan[];
  /** Shows only the first characters, in the places they have in the whole text. */
  readonly visibleChars?: number;
  readonly children?: GuiChild;
}

function flattenTextContent(child: GuiChild): string {
  if (child === null || child === undefined || typeof child === 'boolean') return '';
  if (typeof child === 'string' || typeof child === 'number') return String(child);
  if (Array.isArray(child)) {
    let out = '';
    for (let i = 0; i < child.length; i++) {
      out += flattenTextContent(child[i]!);
    }
    return out;
  }
  return '';
}

export function Text(props: TextProps): VNode<any> {
  const mergedStyle: GuiStyle = {
    ...props.style,
    ...(props.color !== undefined ? { color: props.color } : {}),
    ...(props.fontSize !== undefined ? { fontSize: props.fontSize } : {}),
    ...(props.lineHeight !== undefined ? { lineHeight: props.lineHeight } : {}),
    ...(props.align !== undefined ? { textAlign: props.align } : {}),
    ...(props.fontFamily !== undefined ? { fontFamily: props.fontFamily } : {}),
    ...(props.fontWeight !== undefined ? { fontWeight: props.fontWeight } : {}),
    ...(props.fontStyle !== undefined ? { fontStyle: props.fontStyle } : {}),
    ...(props.letterSpacing !== undefined ? { letterSpacing: props.letterSpacing } : {}),
    ...(props.tabularNums !== undefined ? { tabularNums: props.tabularNums } : {}),
    ...(props.nowrap !== undefined ? { nowrap: props.nowrap } : {}),
    ...(props.textShadow !== undefined ? { textShadow: props.textShadow } : {}),
    ...(props.textStroke !== undefined ? { textStroke: props.textStroke } : {}),
  };
  const text = flattenTextContent(props.children);
  if (props.visibleChars === undefined && !props.tags?.length) return <text id={props.id} style={mergedStyle} text={text} />;
  return <TextInPieces id={props.id} style={mergedStyle} text={text} tags={props.tags ?? []} visibleChars={props.visibleChars ?? Infinity} />;
}

function TextInPieces({ id, style, text, tags, visibleChars }: {
  readonly id: string | undefined;
  readonly style: GuiStyle;
  readonly text: string;
  readonly tags: readonly GuiTextTagSpan[];
  readonly visibleChars: number;
}): VNode<any> {
  return <text id={id} style={style} text={text} pieces={useTextPieces(text, tags, visibleChars)} />;
}

export interface ButtonProps {
  readonly id?: string;
  readonly label?: string | number;
  readonly disabled?: boolean;
  readonly tabIndex?: number;
  readonly frameTexture?: string;
  readonly frameSlices?: NineSliceInsets;
  readonly style?: GuiStyle;
  /** These go over `style` while the button is in the state. Later ones win. */
  readonly hoveredStyle?: GuiStyle;
  readonly focusedStyle?: GuiStyle;
  readonly pressedStyle?: GuiStyle;
  readonly disabledStyle?: GuiStyle;
  readonly textStyle?: GuiStyle;
  readonly onClick?: (event?: GuiPointerEvent) => void;
  readonly onPointerDown?: (event: GuiPointerButtonEvent) => void;
  readonly onPointerMove?: (event: GuiPointerEvent) => void;
  readonly onPointerUp?: (event: GuiPointerButtonEvent) => void;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onHover?: (hovered: boolean) => void;
  readonly children?: GuiChild;
}

export function Button(props: ButtonProps): VNode<any> {
  const theme = useGuiTheme();
  const focused = useFocusState(props.id);
  const hovered = useHoverState(props.id);
  const pressed = usePressState(props.id);

  const resolvedFrameTexture = props.frameTexture ?? theme.buttonFrameTexture;
  const resolvedFrameSlices = props.frameSlices ?? theme.buttonFrameSlices;

  const style: GuiStyle = {
    ...props.style,
    ...(hovered && !props.disabled && props.hoveredStyle),
    ...(focused && props.focusedStyle),
    ...(pressed && !props.disabled && props.pressedStyle),
    ...(props.disabled && props.disabledStyle),
  };
  const chooseBackground = (): string => {
    if (props.disabled) return theme.buttonDisabledColor;
    if (pressed && theme.buttonPressedColor !== '') return theme.buttonPressedColor;
    if (focused) return theme.accentColor;
    return hovered ? theme.buttonHoverColor : theme.buttonBackgroundColor;
  };
  // The theme is asked only for what the style leaves open, which is how Studio knows what the theme changes here.
  const baseStyle: GuiStyle = {
    padding: { top: 8, bottom: 8, left: 16, right: 16 },
    borderWidth: focused ? 2 : 1,
    alignItems: 'center',
    justifyContent: 'center',
    ...style,
    borderRadius: style.borderRadius ?? theme.buttonBorderRadius,
    backgroundColor: style.backgroundColor ?? chooseBackground(),
    borderColor: style.borderColor ?? (focused ? theme.buttonFocusBorderColor : theme.buttonBorderColor),
  };

  const content =
    props.children !== undefined ? (
      props.children
    ) : (
      <Text
        style={{
          ...props.textStyle,
          color: props.textStyle?.color ?? (props.disabled ? theme.mutedTextColor : theme.buttonTextColor),
          fontSize: props.textStyle?.fontSize ?? theme.baseFontSize,
          fontFamily: props.textStyle?.fontFamily ?? theme.fontFamily,
        }}
      >
        {props.label ?? ''}
      </Text>
    );

  if (resolvedFrameTexture.length > 0) {
    return (
      <nineSlice
        id={props.id}
        texture={resolvedFrameTexture}
        slices={resolvedFrameSlices}
        style={baseStyle}
        focusable={!props.disabled}
        disabled={props.disabled}
        tabIndex={props.tabIndex}
        onClick={props.onClick}
        onPointerDown={props.onPointerDown}
        onPointerMove={props.onPointerMove}
        onPointerUp={props.onPointerUp}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        onHover={props.onHover}
      >
        {content}
      </nineSlice>
    );
  }

  return (
    <box
      id={props.id}
      style={baseStyle}
      focusable={!props.disabled}
      disabled={props.disabled}
      tabIndex={props.tabIndex}
      onClick={props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onHover={props.onHover}
    >
      {content}
    </box>
  );
}

export interface SliderProps {
  readonly id?: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly width?: number;
  readonly height?: number;
  readonly disabled?: boolean;
  readonly style?: GuiStyle;
  readonly trackColor?: ColorInput;
  readonly fillColor?: ColorInput;
  readonly thumbColor?: ColorInput;
  readonly onChange?: (nextValue: number) => void;
}

export function Slider(props: SliderProps): VNode<any> {
  const theme = useGuiTheme();
  const suppressClickAfterDragRef = useRef(false);
  const min = props.min ?? 0;
  const max = props.max ?? 1;
  const span = max > min ? max - min : 1;
  const clamped = Math.max(min, Math.min(max, props.value));
  const ratio = (clamped - min) / span;
  const width = props.width ?? 200;
  const height = props.height ?? 20;
  const fillWidth = Math.round(width * ratio);
  const thumbSize = Math.max(12, height);
  const thumbLeft = Math.max(0, Math.min(width - thumbSize, fillWidth - Math.round(thumbSize / 2)));

  const emitFromLocalX = (localX: number): void => {
    if (props.disabled || !props.onChange) return;
    const nextRaw = min + Math.max(0, Math.min(1, localX / Math.max(1, width))) * span;
    const snapped =
      props.step && props.step > 0
        ? Math.round((nextRaw - min) / props.step) * props.step + min
        : nextRaw;
    props.onChange(Math.max(min, Math.min(max, snapped)));
  };

  const handlePointerDown = (event: GuiPointerButtonEvent): void => {
    if (props.disabled) return;
    suppressClickAfterDragRef.current = false;
    emitFromLocalX(event.localX);
  };

  const handlePointerMove = (event: GuiPointerEvent): void => {
    if (props.disabled) return;
    emitFromLocalX(event.localX);
  };

  const handlePointerUp = (event: GuiPointerButtonEvent): void => {
    if (props.disabled) return;
    const releasedInside =
      event.localX >= 0 && event.localX <= width && event.localY >= 0 && event.localY <= height;
    suppressClickAfterDragRef.current = releasedInside;
  };

  const handleClick = (event?: GuiPointerEvent): void => {
    if (suppressClickAfterDragRef.current) {
      suppressClickAfterDragRef.current = false;
      return;
    }
    if (props.disabled || !props.onChange) return;
    if (!event) {
      // Keyboard/D-pad activation nudges value forward by step
      const step = props.step ?? span * 0.1;
      const next = clamped + step > max ? min : Math.min(max, clamped + step);
      props.onChange(next);
      return;
    }
    emitFromLocalX(event.localX);
  };

  return (
    <box
      id={props.id}
      focusable={!props.disabled}
      disabled={props.disabled}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      style={{
        width,
        height,
        position: 'relative',
        justifyContent: 'center',
        ...props.style,
      }}
    >
      <box
        style={{
          position: 'absolute',
          left: 0,
          top: Math.round((height - 6) / 2),
          width,
          height: 6,
          borderRadius: 3,
          backgroundColor: props.trackColor ?? theme.panelBorderColor,
          pointerEvents: 'none',
        }}
      />
      <box
        style={{
          position: 'absolute',
          left: 0,
          top: Math.round((height - 6) / 2),
          width: fillWidth,
          height: 6,
          borderRadius: 3,
          backgroundColor: props.fillColor ?? theme.accentColor,
          pointerEvents: 'none',
        }}
      />
      <box
        style={{
          position: 'absolute',
          left: thumbLeft,
          top: Math.round((height - thumbSize) / 2),
          width: thumbSize,
          height: thumbSize,
          borderRadius: Math.round(thumbSize / 2),
          backgroundColor: props.thumbColor ?? theme.textColor,
          pointerEvents: 'none',
        }}
      />
    </box>
  );
}

export interface ScrollViewProps {
  readonly id?: string;
  readonly scrollY?: number;
  readonly interactive?: boolean;
  readonly onClick?: (event?: GuiPointerEvent) => void;
  readonly onWheel?: (deltaY: number, event: GuiWheelEvent) => void;
  readonly style?: GuiStyle;
  readonly children?: GuiChild;
}

/**
 * A column that scrolls what does not fit in it. It scrolls by itself with the wheel, or stands where `scrollY` puts it
 * when that is given.
 */
export function ScrollView(props: ScrollViewProps): VNode<any> {
  const [ownScrollY, setOwnScrollY] = useState(0);
  const scrollByWheel = (deltaY: number, event: GuiWheelEvent): void => {
    setOwnScrollY(Math.max(0, Math.min(event.maxScrollY, event.scrollY + deltaY)));
  };
  return (
    <clip
      id={props.id}
      scrollY={props.scrollY ?? ownScrollY}
      interactive={props.interactive}
      onClick={props.onClick}
      onWheel={props.onWheel ?? (props.scrollY === undefined ? scrollByWheel : undefined)}
      style={{
        direction: 'column',
        overflow: 'scroll',
        ...props.style,
      }}
    >
      {props.children}
    </clip>
  );
}

export interface NineSliceProps {
  readonly id?: string;
  readonly texture: string;
  readonly slices: readonly [number, number, number, number];
  readonly tint?: ColorInput;
  readonly interactive?: boolean;
  readonly onClick?: (event?: GuiPointerEvent) => void;
  readonly onPointerDown?: (event: GuiPointerButtonEvent) => void;
  readonly onPointerMove?: (event: GuiPointerEvent) => void;
  readonly onPointerUp?: (event: GuiPointerButtonEvent) => void;
  readonly style?: GuiStyle;
  readonly children?: GuiChild;
}

export function NineSlice(props: NineSliceProps): VNode<any> {
  return (
    <nineSlice
      id={props.id}
      texture={props.texture}
      slices={props.slices}
      tint={props.tint}
      interactive={props.interactive}
      onClick={props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      style={props.style}
    >
      {props.children}
    </nineSlice>
  );
}

export interface SpriteProps {
  readonly id?: string;
  readonly texture: string;
  readonly tint?: ColorInput;
  readonly style?: GuiStyle;
}

export function Sprite(props: SpriteProps): VNode<any> {
  return <sprite id={props.id} texture={props.texture} tint={props.tint} style={props.style} />;
}

export interface SpacerProps {
  readonly size?: number;
  readonly flexGrow?: number;
}

export function Spacer(props: SpacerProps): VNode<any> {
  if (props.size !== undefined) {
    return <box style={{ width: props.size, height: props.size, flexShrink: 0 }} />;
  }
  return <box style={{ flexGrow: props.flexGrow ?? 1 }} />;
}

export interface MeterProps {
  readonly id?: string;
  readonly value: number;
  /** The value that fills it. 1 by default. */
  readonly max?: number;
  readonly orientation?: 'horizontal' | 'vertical';
  readonly trackColor?: ColorInput;
  readonly fillColor?: ColorInput;
  readonly width?: SizeValue;
  readonly height?: SizeValue;
  readonly borderRadius?: number;
  readonly style?: GuiStyle;
}

export function Meter(props: MeterProps): VNode<any> {
  const theme = useGuiTheme();
  const orientation = props.orientation ?? 'horizontal';
  const share = props.value / (props.max ?? 1);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0));
  const pct = `${Math.round(clamped * 10000) / 100}%` as `${number}%`;
  const radius = props.borderRadius ?? 4;
  const width = props.width ?? (orientation === 'horizontal' ? 160 : 10);
  const height = props.height ?? (orientation === 'horizontal' ? 10 : 120);

  return (
    <box
      id={props.id}
      style={{
        position: 'relative',
        overflow: 'hidden',
        width,
        height,
        borderRadius: radius,
        backgroundColor: props.trackColor ?? theme.panelBorderColor,
        ...props.style,
      }}
    >
      <box
        id={props.id ? `${props.id}-fill` : undefined}
        style={
          orientation === 'vertical'
            ? {
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                height: pct,
                borderRadius: radius,
                backgroundColor: props.fillColor ?? theme.accentColor,
              }
            : {
                position: 'absolute',
                left: 0,
                top: 0,
                bottom: 0,
                width: pct,
                borderRadius: radius,
                backgroundColor: props.fillColor ?? theme.accentColor,
              }
        }
      />
    </box>
  );
}

export interface ArcRingProps {
  readonly id?: string;
  readonly size: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly progress?: number;
  readonly trackColor?: ColorInput;
  readonly fillColor?: ColorInput;
  readonly strokeWidth?: number;
  readonly lineCap?: VectorLineCap;
  readonly counterClockwise?: boolean;
  readonly style?: GuiStyle;
  readonly children?: GuiChild;
}

export function ArcRing(props: ArcRingProps): VNode<any> {
  const theme = useGuiTheme();
  const cx = props.size * 0.5;
  const cy = props.size * 0.5;
  const strokeWidth = props.strokeWidth ?? 4;
  const lineCap = props.lineCap ?? 'round';
  const ccw = props.counterClockwise ?? false;
  const progress = Math.max(
    0,
    Math.min(1, props.progress !== undefined ? props.progress : 1),
  );

  const twoPi = Math.PI * 2;
  let sweep: number;
  if (!ccw) {
    sweep =
      props.endAngle >= props.startAngle
        ? props.endAngle - props.startAngle
        : twoPi - ((props.startAngle - props.endAngle) % twoPi);
  } else {
    sweep =
      props.startAngle >= props.endAngle
        ? props.startAngle - props.endAngle
        : twoPi - ((props.endAngle - props.startAngle) % twoPi);
  }

  const shapes: GuiVectorShape[] = [
    {
      kind: 'arc',
      cx,
      cy,
      radius: props.radius,
      startAngle: props.startAngle,
      endAngle: props.endAngle,
      counterClockwise: ccw,
      strokeColor: props.trackColor ?? theme.panelBorderColor,
      strokeWidth,
      lineCap,
    },
  ];

  if (progress > 0 && sweep > 0) {
    const progressEnd = ccw
      ? props.startAngle - sweep * progress
      : props.startAngle + sweep * progress;
    shapes.push({
      kind: 'arc',
      cx,
      cy,
      radius: props.radius,
      startAngle: props.startAngle,
      endAngle: progressEnd,
      counterClockwise: ccw,
      strokeColor: props.fillColor ?? theme.accentColor,
      strokeWidth,
      lineCap,
    });
  }

  return (
    <vector
      id={props.id}
      shapes={shapes}
      style={{
        width: props.size,
        height: props.size,
        alignItems: 'center',
        justifyContent: 'center',
        ...props.style,
      }}
    >
      {props.children}
    </vector>
  );
}

export interface VectorGraphicProps {
  readonly id?: string;
  readonly width: number;
  readonly height: number;
  readonly shapes: readonly GuiVectorShape[];
  readonly style?: GuiStyle;
  readonly children?: GuiChild;
}

export function VectorGraphic(props: VectorGraphicProps): VNode<any> {
  return (
    <vector
      id={props.id}
      shapes={props.shapes}
      style={{
        width: props.width,
        height: props.height,
        ...props.style,
      }}
    >
      {props.children}
    </vector>
  );
}

export interface SurfaceProps {
  readonly id?: string;
  readonly width?: SizeValue;
  readonly height?: SizeValue;
  readonly borderRadius?: number;
  readonly onPaint?: SurfacePaintCallback;
  /**
   * While it keeps the same value (by `Object.is`) from frame to frame, `GpuGuiRenderer` draws the
   * last frame's painting of this surface again instead of calling `onPaint`. It also needs the box
   * to stay where it was. For content that moves or changes often, paint a `GuiPaintedImage` and
   * draw that instead. Without it, `onPaint` runs every frame.
   */
  readonly paintKey?: unknown;
  readonly imageSource?: unknown;
  readonly interactive?: boolean;
  readonly onClick?: (event?: GuiPointerEvent) => void;
  readonly onPointerDown?: (event: GuiPointerButtonEvent) => void;
  readonly onPointerMove?: (event: GuiPointerEvent) => void;
  readonly onPointerUp?: (event: GuiPointerButtonEvent) => void;
  readonly onWheel?: (deltaY: number, event: GuiWheelEvent) => void;
  readonly style?: GuiStyle;
  readonly children?: GuiChild;
}

export function Surface(props: SurfaceProps): VNode<any> {
  const mergedStyle: GuiStyle = {
    ...props.style,
    ...(props.width !== undefined ? { width: props.width } : {}),
    ...(props.height !== undefined ? { height: props.height } : {}),
    ...(props.borderRadius !== undefined ? { borderRadius: props.borderRadius } : {}),
  };

  return (
    <surface
      id={props.id}
      borderRadius={props.borderRadius ?? mergedStyle.borderRadius}
      onPaint={props.onPaint}
      paintKey={props.paintKey}
      imageSource={props.imageSource}
      interactive={props.interactive}
      onClick={props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onWheel={props.onWheel}
      style={mergedStyle}
    >
      {props.children}
    </surface>
  );
}

export interface KbdProps {
  readonly id?: string;
  readonly style?: GuiStyle;
  readonly textStyle?: GuiStyle;
  readonly children?: GuiChild;
}

export function Kbd(props: KbdProps): VNode<any> {
  const theme = useGuiTheme();
  return (
    <box
      id={props.id}
      style={{
        padding: { top: 2, bottom: 2, left: 6, right: 6 },
        borderRadius: 4,
        backgroundColor: theme.buttonBackgroundColor,
        borderColor: theme.buttonBorderColor,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        ...props.style,
      }}
    >
      <Text
        style={{
          fontSize: Math.max(11, theme.baseFontSize - 3),
          lineHeight: Math.max(15, theme.baseFontSize + 1),
          fontFamily: 'monospace',
          fontWeight: 'bold',
          color: theme.textColor,
          nowrap: true,
          ...props.textStyle,
        }}
      >
        {props.children}
      </Text>
    </box>
  );
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export interface SelectProps {
  readonly id?: string;
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
  readonly style?: GuiStyle;
  readonly dropdownStyle?: GuiStyle;
}

export function Select(props: SelectProps): VNode<any> {
  const theme = useGuiTheme();
  const [open, setOpen] = useState(false);
  const triggerId = props.id;
  const focused = useFocusState(triggerId);
  const hovered = useHoverState(triggerId);

  const selected = props.options.find((o) => o.value === props.value);
  const wrapperWidth = props.style?.width ?? 180;

  return (
    <box
      style={{
        position: 'relative',
        width: wrapperWidth,
      }}
    >
      <box
        id={triggerId}
        focusable={!props.disabled}
        disabled={props.disabled}
        onClick={() => {
          if (!props.disabled) {
            setOpen((prev) => !prev);
          }
        }}
        style={{
          direction: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: { top: 6, bottom: 6, left: 12, right: 12 },
          height: 36,
          borderRadius: theme.buttonBorderRadius,
          backgroundColor: hovered ? theme.buttonHoverColor : theme.buttonBackgroundColor,
          borderColor:
            open || focused ? theme.buttonFocusBorderColor : theme.buttonBorderColor,
          borderWidth: open || focused ? 2 : 1,
          ...props.style,
          width: '100%',
        }}
      >
        <Text
          id={triggerId ? `${triggerId}-label` : undefined}
          style={{
            color: props.disabled ? theme.mutedTextColor : theme.buttonTextColor,
            fontSize: theme.baseFontSize,
            fontFamily: theme.fontFamily,
            nowrap: true,
          }}
        >
          {selected ? selected.label : props.value}
        </Text>
        <Text
          style={{
            color: theme.mutedTextColor,
            fontSize: Math.max(11, theme.baseFontSize - 4),
            fontFamily: theme.fontFamily,
            nowrap: true,
          }}
        >
          {open ? '▲' : '▼'}
        </Text>
      </box>
      {open ? (
        <box
          id={triggerId ? `${triggerId}-dropdown` : undefined}
          interactive
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            width: '100%',
            direction: 'column',
            padding: 4,
            gap: 2,
            borderRadius: theme.buttonBorderRadius,
            backgroundColor: theme.panelBackgroundColor,
            borderColor: theme.panelBorderColor,
            borderWidth: 1,
            zIndex: 500,
            ...props.dropdownStyle,
          }}
        >
          {props.options.map((opt) => {
            const isSelected = opt.value === props.value;
            return (
              <box
                key={opt.value}
                id={triggerId ? `${triggerId}-option-${opt.value}` : undefined}
                focusable
                onClick={() => {
                  props.onChange(opt.value);
                  setOpen(false);
                }}
                style={{
                  padding: { top: 6, bottom: 6, left: 10, right: 10 },
                  borderRadius: Math.max(2, theme.buttonBorderRadius - 2),
                  backgroundColor: isSelected ? theme.accentColor : 'transparent',
                }}
              >
                <Text
                  style={{
                    color: isSelected ? theme.buttonTextColor : theme.textColor,
                    fontSize: theme.baseFontSize,
                    fontFamily: theme.fontFamily,
                    nowrap: true,
                  }}
                >
                  {opt.label}
                </Text>
              </box>
            );
          })}
        </box>
      ) : null}
    </box>
  );
}

export interface TextInputProps {
  readonly id?: string;
  readonly value: string;
  /** Called with every change that is typed. The field shows `value`, so keep what it gets. */
  readonly onChange: (value: string) => void;
  /** Called with the text when Enter is pressed. */
  readonly onSubmit?: (value: string) => void;
  /** Called with the text when the field loses the focus, by Enter and Escape as well. */
  readonly onBlur?: (value: string) => void;
  /** A field for a number uses no IME, and a touch screen shows the keys of digits for it. */
  readonly kind?: 'text' | 'number';
  readonly placeholder?: string;
  /** The most characters it takes. */
  readonly maxLength?: number;
  /** Refuses a change to a text for which this is false. */
  readonly accepts?: (value: string) => boolean;
  /** Selects the whole text when the field gets the focus, so that typing replaces it. */
  readonly selectsOnFocus?: boolean;
  readonly align?: 'left' | 'center';
  readonly disabled?: boolean;
  /** The outer width. A longer text scrolls with the caret. */
  readonly width?: number;
  readonly style?: GuiStyle;
}

const TEXT_INPUT_PADDING = 8;

/** Spaces at the end of a text take no room in a layout, but the caret stands after them. */
const keepSpaces = (text: string): string => text.replaceAll(' ', '\u00a0');

/** What a `TextInput` changes between two renders, since several keys may arrive in one frame. */
interface TextEdit {
  value: string;
  /** How many characters are before the caret. */
  caret: number;
  composing: string;
  isFocused: boolean;
  isAllSelected: boolean;
  /** Until the pointer that gave it the focus has been handled. */
  isJustFocused: boolean;
}

/** One line of text to type in. The keys reach it through `GuiRoot.readTextInput`, which `GameUi` calls. */
export function TextInput(props: TextInputProps): VNode<any> {
  const theme = useGuiTheme();
  const [, redraw] = useState({});
  const { current: edit } = useRef<TextEdit>({
    value: props.value,
    caret: Array.from(props.value).length,
    composing: '',
    isFocused: false,
    isAllSelected: false,
    isJustFocused: false,
  });
  if (edit.value !== props.value) {
    edit.value = props.value;
    edit.caret = Math.min(edit.caret, Array.from(props.value).length);
  }

  const fontSize = props.style?.fontSize ?? theme.baseFontSize;
  const fontFamily = props.style?.fontFamily ?? theme.fontFamily;
  const width = props.width ?? 220;
  const room = width - TEXT_INPUT_PADDING * 2;
  const measure = (text: string): number =>
    measureTextIntrinsic(keepSpaces(text), fontSize, fontSize * 1.4, null, { fontFamily, nowrap: true }).width;
  const chars = Array.from(edit.value);
  const before = chars.slice(0, edit.caret).join('');
  const after = chars.slice(edit.caret).join('');
  const textWidth = measure(before + edit.composing + after);
  const caretX = measure(before + edit.composing);
  const start = props.align === 'center' ? Math.max(0, (room - textWidth) / 2) : 0;
  const shift = edit.isFocused ? Math.min(0, room - caretX - 1) : 0;

  const change = (next: readonly string[], caret: number): void => {
    const value = next.join('');
    if (props.maxLength !== undefined && next.length > props.maxLength) return;
    if (props.accepts && !props.accepts(value)) return;
    edit.isAllSelected = false;
    edit.caret = caret;
    if (value !== edit.value) {
      edit.value = value;
      props.onChange(value);
    }
    redraw({});
  };
  const onText = (typed: string): void => {
    const text = Array.from((props.kind === 'number' ? typed.normalize('NFKC') : typed).replace(/[\r\n\t]/g, ''));
    const now = edit.isAllSelected ? [] : Array.from(edit.value);
    const at = edit.isAllSelected ? 0 : edit.caret;
    change([...now.slice(0, at), ...text, ...now.slice(at)], at + text.length);
  };
  const onKey = (code: KeyCode): void => {
    const now = Array.from(edit.value);
    const { caret } = edit;
    const moveTo = (next: number): void => change(now, Math.max(0, Math.min(now.length, next)));
    if (code === 'Backspace' || code === 'Delete') {
      if (edit.isAllSelected) return change([], 0);
      const from = code === 'Backspace' ? caret - 1 : caret;
      if (from >= 0) change(now.toSpliced(from, 1), from);
    } else if (code === 'ArrowLeft') moveTo(edit.isAllSelected ? 0 : caret - 1);
    else if (code === 'ArrowRight') moveTo(edit.isAllSelected ? now.length : caret + 1);
    else if (code === 'Home') moveTo(0);
    else if (code === 'End') moveTo(now.length);
    else if (code === 'Enter' || code === 'NumpadEnter') props.onSubmit?.(edit.value);
  };
  const putCaretAt = (localX: number): void => {
    const x = localX - TEXT_INPUT_PADDING - start - shift;
    let caret = 0;
    while (caret < chars.length && x > (measure(chars.slice(0, caret).join('')) + measure(chars.slice(0, caret + 1).join(''))) / 2) {
      caret++;
    }
    change(chars, caret);
  };

  const color = props.style?.color ?? (props.disabled ? theme.mutedTextColor : theme.textColor);
  const textStyle: GuiStyle = { color, fontSize, fontFamily, nowrap: true, flexShrink: 0 };
  const piece = (text: string, style?: GuiStyle): GuiChild =>
    text === '' ? null : <Text style={{ ...textStyle, ...style }}>{keepSpaces(text)}</Text>;
  const caretHeight = Math.round(fontSize * 1.25);
  const showsPlaceholder = edit.value === '' && edit.composing === '';

  return (
    <box
      id={props.id}
      focusable={!props.disabled}
      disabled={props.disabled}
      textField={{
        kind: props.kind ?? 'text',
        onText,
        onCompose: (text) => {
          // The composition takes the place of what is selected.
          if (text !== '' && edit.isAllSelected) change([], 0);
          edit.composing = text;
          redraw({});
        },
        onKey,
      }}
      onFocus={() => {
        Object.assign(edit, {
          caret: Array.from(edit.value).length,
          isFocused: true,
          isAllSelected: props.selectsOnFocus === true,
          isJustFocused: true,
        });
        redraw({});
      }}
      onBlur={() => {
        Object.assign(edit, { composing: '', isFocused: false, isAllSelected: false });
        redraw({});
        props.onBlur?.(edit.value);
      }}
      onPointerDown={({ localX }) => {
        const keepsSelection = edit.isJustFocused && edit.isAllSelected;
        edit.isJustFocused = false;
        if (!keepsSelection) putCaretAt(localX);
      }}
      style={{
        direction: 'row',
        alignItems: 'center',
        width,
        height: 34,
        padding: { left: TEXT_INPUT_PADDING + start, right: TEXT_INPUT_PADDING },
        overflow: 'hidden',
        borderRadius: theme.buttonBorderRadius,
        backgroundColor: theme.buttonBackgroundColor,
        borderColor: edit.isFocused ? theme.accentColor : theme.buttonBorderColor,
        borderWidth: 1,
        ...props.style,
      }}
    >
      <box style={{ direction: 'row', alignItems: 'center', flexShrink: 0, translateX: shift }}>
        {edit.isAllSelected && edit.value !== '' ? (
          <box isCaret style={{ backgroundColor: theme.accentColor, borderRadius: 2 }}>
            {piece(edit.value, { color: '#ffffff' })}
          </box>
        ) : (
          <>
            {piece(before)}
            {edit.composing === '' ? null : (
              <box style={{ direction: 'column', flexShrink: 0 }}>
                {piece(edit.composing)}
                <box style={{ height: 1, backgroundColor: color }} />
              </box>
            )}
            {edit.isFocused ? (
              <box isCaret style={{ width: 0, height: caretHeight, flexShrink: 0 }}>
                <box
                  style={{ position: 'absolute', left: 0, top: 0, width: 2, height: caretHeight, backgroundColor: theme.accentColor }}
                />
              </box>
            ) : null}
            {piece(after)}
            {showsPlaceholder && props.placeholder ? piece(props.placeholder, { color: theme.mutedTextColor }) : null}
          </>
        )}
      </box>
    </box>
  );
}

function inferStepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0 || Number.isInteger(step)) return 0;
  const s = String(step);
  const dot = s.indexOf('.');
  return dot >= 0 ? Math.min(6, s.length - dot - 1) : 0;
}

export interface NumberInputProps {
  readonly id?: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly precision?: number;
  readonly onChange: (value: number) => void;
  readonly width?: number;
  readonly disabled?: boolean;
  readonly style?: GuiStyle;
}

/** A number to type, or to change by `step` with the buttons beside it. */
export function NumberInput(props: NumberInputProps): VNode<any> {
  const theme = useGuiTheme();
  const step = props.step !== undefined && props.step > 0 ? props.step : 1;
  const decimals = props.precision ?? inferStepDecimals(step);
  const width = props.width ?? 136;
  // What is typed takes effect once the field is left, since a number is out of range or cut short on the way to it.
  const [draft, setDraft] = useState<string | null>(null);
  const pattern = new RegExp(`^${props.min !== undefined && props.min >= 0 ? '' : '-?'}\\d*${decimals > 0 ? '\\.?\\d*' : ''}$`);

  const clampAndRound = (raw: number): number => {
    let v = raw;
    if (props.min !== undefined && v < props.min) v = props.min;
    if (props.max !== undefined && v > props.max) v = props.max;
    return decimals > 0 ? Number(v.toFixed(decimals)) : Math.round(v);
  };

  /** The number in a typed text, or the one before it for a text that is no number. */
  const readNumber = (text: string): number => {
    const typed = Number(text);
    return text.trim() === '' || !Number.isFinite(typed) ? props.value : clampAndRound(typed);
  };
  const current = draft === null ? props.value : readNumber(draft);
  const canDecrement = !props.disabled && (props.min === undefined || current > props.min + 1e-9);
  const canIncrement = !props.disabled && (props.max === undefined || current < props.max - 1e-9);
  const formatted = decimals > 0 ? props.value.toFixed(decimals) : String(Math.round(props.value));

  return (
    <box
      id={props.id}
      interactive
      style={{
        direction: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width,
        height: 34,
        padding: 2,
        borderRadius: theme.buttonBorderRadius,
        backgroundColor: theme.buttonBackgroundColor,
        borderColor: theme.buttonBorderColor,
        borderWidth: 1,
        ...props.style,
      }}
    >
      <box
        id={props.id ? `${props.id}-dec` : undefined}
        focusable={canDecrement}
        disabled={!canDecrement}
        onClick={() => {
          if (canDecrement) {
            props.onChange(clampAndRound(current - step));
          }
        }}
        style={{
          width: 28,
          height: 28,
          borderRadius: Math.max(2, theme.buttonBorderRadius - 2),
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: canDecrement ? theme.buttonHoverColor : 'transparent',
        }}
      >
        <Text
          style={{
            color: canDecrement ? theme.buttonTextColor : theme.mutedTextColor,
            fontSize: theme.baseFontSize,
            fontWeight: 'bold',
            nowrap: true,
          }}
        >
          −
        </Text>
      </box>
      <TextInput
        id={props.id ? `${props.id}-value` : undefined}
        value={draft ?? formatted}
        kind="number"
        align="center"
        selectsOnFocus
        disabled={props.disabled}
        width={Math.max(28, width - 64)}
        accepts={(text) => pattern.test(text)}
        onChange={setDraft}
        onBlur={(text) => {
          setDraft(null);
          const next = readNumber(text);
          if (next !== props.value) props.onChange(next);
        }}
        style={{ height: 28, backgroundColor: 'transparent', borderWidth: 0 }}
      />
      <box
        id={props.id ? `${props.id}-inc` : undefined}
        focusable={canIncrement}
        disabled={!canIncrement}
        onClick={() => {
          if (canIncrement) {
            props.onChange(clampAndRound(current + step));
          }
        }}
        style={{
          width: 28,
          height: 28,
          borderRadius: Math.max(2, theme.buttonBorderRadius - 2),
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: canIncrement ? theme.buttonHoverColor : 'transparent',
        }}
      >
        <Text
          style={{
            color: canIncrement ? theme.buttonTextColor : theme.mutedTextColor,
            fontSize: theme.baseFontSize,
            fontWeight: 'bold',
            nowrap: true,
          }}
        >
          +
        </Text>
      </box>
    </box>
  );
}

export interface DialogProps {
  readonly id?: string;
  readonly open: boolean;
  readonly onClose?: () => void;
  readonly title?: string;
  readonly width?: number;
  readonly backdropColor?: ColorInput;
  readonly cardStyle?: GuiStyle;
  readonly zIndex?: number;
  readonly children?: GuiChild;
}

export function Dialog(props: DialogProps): VNode<any> | null {
  const theme = useGuiTheme();
  if (!props.open) return null;

  const zIndex = props.zIndex ?? 1000;
  const dialogWidth = props.width ?? 420;

  return (
    <box
      id={props.id}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: '100%',
        height: '100%',
        zIndex,
      }}
    >
      <box
        id={props.id ? `${props.id}-backdrop` : undefined}
        interactive
        onClick={props.onClose ? () => props.onClose?.() : undefined}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: '100%',
          height: '100%',
          backgroundColor: props.backdropColor ?? 'rgb(0 0 0 / 0.65)',
        }}
      />
      <box
        id={props.id ? `${props.id}-card` : undefined}
        interactive
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          anchorX: 0.5,
          anchorY: 0.5,
          width: dialogWidth,
          direction: 'column',
          padding: 20,
          gap: 14,
          borderRadius: theme.panelBorderRadius,
          backgroundColor: theme.panelBackgroundColor,
          borderColor: theme.panelBorderColor,
          borderWidth: theme.panelBorderWidth,
          boxShadow: {
            color: 'rgb(0 0 0 / 0.55)',
            blur: 24,
            offsetY: 8,
          },
          ...props.cardStyle,
        }}
      >
        {props.title !== undefined || props.onClose !== undefined ? (
          <box
            style={{
              direction: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <Text
              id={props.id ? `${props.id}-title` : undefined}
              style={{
                color: theme.textColor,
                fontSize: theme.baseFontSize + 2,
                fontFamily: theme.fontFamily,
                fontWeight: 'bold',
                nowrap: true,
              }}
            >
              {props.title ?? ''}
            </Text>
            {props.onClose ? (
              <box
                id={props.id ? `${props.id}-close` : undefined}
                focusable
                onClick={() => props.onClose?.()}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: theme.buttonBorderRadius,
                  backgroundColor: theme.buttonBackgroundColor,
                  borderColor: theme.buttonBorderColor,
                  borderWidth: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text
                  style={{
                    color: theme.buttonTextColor,
                    fontSize: theme.baseFontSize,
                    fontWeight: 'bold',
                    nowrap: true,
                  }}
                >
                  ×
                </Text>
              </box>
            ) : null}
          </box>
        ) : null}
        {props.children}
      </box>
    </box>
  );
}
