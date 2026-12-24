export {
  FRAGMENT_SYMBOL,
  GUI_SHADER_MAX_PARAMS,
  formatCssColor,
  normalizeEdges,
  parseColor,
  type AlignItems,
  type ColorInput,
  type ColorTuple,
  type ComponentFunction,
  type EdgeInsets,
  type EdgesInput,
  type FlexDirection,
  type FocusDirection,
  type FontStyle,
  type FontWeight,
  type GuiBackdropFilter,
  type GuiChild,
  type GuiDrawCommand,
  type GuiFilter,
  type GuiGradientStop,
  type GuiGradientStopInput,
  type GuiGradientStyle,
  type GuiPointerButtonEvent,
  type GuiPointerEvent,
  type GuiRenderTarget,
  type GuiResolvedGradient,
  type GuiResolvedShadow,
  type GuiResolvedTextStroke,
  type GuiShader,
  type GuiShadowStyle,
  type GuiStyle,
  type GuiTextPiece,
  type GuiTextStrokeStyle,
  type GuiTextTagSpan,
  type GuiVectorShape,
  type GuiWheelEvent,
  type HostNodeProps,
  type HostNodeType,
  type JsxSource,
  type JustifyContent,
  type LayoutNode,
  type LayoutRect,
  type OverflowMode,
  type PointerEventsMode,
  type PositionMode,
  type SizeValue,
  type SurfacePaintCallback,
  type TextAlign,
  type TextFieldHandlers,
  type VNode,
  type VectorLineCap,
} from './types.ts';

export { Fragment, jsx, jsxDEV, jsxs, type JSX, type VNodeType } from './jsx-runtime.ts';

export {
  DEFAULT_GUI_THEME,
  GUI_THEME_PRESETS,
  GuiThemeJsonResource,
  getGuiTheme,
  isGuiThemePresetId,
  mergeGuiTheme,
  parseGuiThemeJson,
  resolveGuiThemeFromRecord,
  serializeGuiThemeJson,
  setGuiTheme,
  type GuiThemePresetId,
  type GuiThemeTokens,
  type NineSliceInsets,
  type SetGuiThemeInput,
} from './theme.ts';

export {
  useAction,
  useEffect,
  useFocusState,
  useGuiTheme,
  useHoverState,
  usePressState,
  useMemo,
  useProcedure,
  useProcedureByName,
  useRef,
  useResource,
  useScroll,
  useSpring,
  useState,
  useTable,
  useTableRows,
  useUiTexts,
  useWorldStore,
  type ActionHookState,
  type ScrollState,
  type SpringConfig,
  type UiTexts,
} from './hooks.ts';

export { computeLayout } from './yogaLayout.ts';

export {
  emitDrawCommands,
  estimateTextWidth,
  measureTextIntrinsic,
  wrapTextLines,
  type MeasureTextOptions,
} from './layout.ts';

export { FocusManager, computeSpatialNavScore } from './focus.ts';

export { GuiRoot, type ElementNode, type GuiRootOptions } from './reconciler.ts';

export {
  ArcRing,
  Box,
  Button,
  Col,
  Dialog,
  Kbd,
  Meter,
  NineSlice,
  NumberInput,
  Row,
  ScrollView,
  Select,
  Slider,
  Spacer,
  Sprite,
  Surface,
  Text,
  TextInput,
  VectorGraphic,
  type ArcRingProps,
  type BoxProps,
  type ButtonProps,
  type DialogProps,
  type KbdProps,
  type MeterProps,
  type NineSliceProps,
  type NumberInputProps,
  type ScrollViewProps,
  type SelectOption,
  type SelectProps,
  type SliderProps,
  type SpacerProps,
  type SpriteProps,
  type SurfaceProps,
  type TextInputProps,
  type TextProps,
  type VectorGraphicProps,
} from './primitives.tsx';

export { defineUiLayer, SceneUi, type SceneUiProps, type UiLayer } from './sceneUi.tsx';
export { GameUi, type GameUiOptions } from './gameUi.tsx';
export { setUiComponents } from './uiComponents.ts';
export { getProjectTheme, setProjectTheme, type ElementTheme, type ProjectTheme } from './projectTheme.ts';
export { recordThemeReads } from './themeReads.ts';
export { IMAGE_FILE_FORMATS } from './imageFiles.ts';
export { loadFontFiles, type FontFile } from './fontFiles.ts';
export type { GuiInspector, InspectedElement, InspectedLayer, ShownElement } from './inspector.ts';
export { useTouchControls } from './useTouchControls.ts';

export {
  GpuGuiRenderer,
  type GpuGuiRendererOptions,
  type GpuGuiRenderOptions,
  type GpuPaintedImage,
} from './gpu/gpuGuiRenderer.ts';
export {
  type GuiPaintedImage,
  type GuiPaintOptions,
  type GuiPaintRegion,
} from './paintedImage.ts';
export type { GuiGradient, GuiPaintImage, GuiPainter, GuiTextMetrics } from './painter.ts';
export { CanvasTextRasterizer, type GuiTextBitmap, type GuiTextRasterizer } from './gpu/textRasterizer.ts';
export { GpuCanvas } from './gpu/gpuCanvas.ts';
export { GuiPanel3D, type GuiPanel3DOptions } from './gpu/guiPanel3d.ts';
export type { GuiFont } from './gpu/lowering.ts';
export { installNativeGui, type NativeGuiBindings } from './native.ts';
