/** @jsxImportSource @periberri/gui */
import { Box, Sprite, Text, VectorGraphic, type GuiVectorShape } from '@periberri/gui';
import { ICON_SIZE, LOOKS, placeButtons, titleBarReach, type PlacedTitle, type TitleBarLook, type WindowButton } from './titleBarLayout.ts';
import { fadeShader, inkFilter } from './titleBarShaders.ts';

export const TITLE_FONT_SIZE = 13;
export const TITLE_FONT_WEIGHT = 600;
/** The filter that colours the content reads only how opaque it is. */
const INK = '#ffffff';
const GLYPH = 10;
const WINDOWS_CLOSE = '#c42b1c';

export interface TitleBarProps {
  readonly look: TitleBarLook;
  readonly width: number;
  /** Of the row with the title and the buttons. */
  readonly height: number;
  /** What the shaders take: the opacity of all of it first, and from the fifth value the part of the picture it is on. */
  readonly params: Float32Array;
  readonly title: PlacedTitle | null;
  /** Name of the texture of the icon, or null without one. */
  readonly icon: string | null;
  readonly hovered: WindowButton | null;
  readonly isMaximized: boolean;
  /** Name of the texture that fills the row, or null for a blur of the picture under it. */
  readonly fill: string | null;
}

const line = (x1: number, y1: number, x2: number, y2: number, width = 1): GuiVectorShape => ({
  kind: 'line', x1, y1, x2, y2, strokeColor: INK, strokeWidth: width, lineCap: 'round',
});
const outline = (x: number, y: number, size: number): GuiVectorShape => ({
  kind: 'polygon', points: [[x, y], [x + size, y], [x + size, y + size], [x, y + size]], closed: true, strokeColor: INK, strokeWidth: 1,
});

function drawGlyph(look: TitleBarLook, button: WindowButton, isMaximized: boolean): GuiVectorShape[] {
  const weight = look === 'windows' ? 1 : 1.4;
  if (button === 'close') return [line(0.5, 0.5, 9.5, 9.5, weight), line(9.5, 0.5, 0.5, 9.5, weight)];
  if (look === 'windows') {
    if (button === 'minimize') return [line(0.5, 5.5, 9.5, 5.5)];
    return isMaximized ? [outline(0.5, 2.5, 7), line(2.5, 0.5, 9.5, 0.5), line(9.5, 0.5, 9.5, 7.5)] : [outline(0.5, 0.5, 9)];
  }
  if (button === 'minimize') return [line(1, 3, 5, 7, weight), line(5, 7, 9, 3, weight)];
  if (isMaximized) return [line(5, 1, 9, 5, weight), line(9, 5, 5, 9, weight), line(5, 9, 1, 5, weight), line(1, 5, 5, 1, weight)];
  return [line(1, 7, 5, 3, weight), line(5, 3, 9, 7, weight)];
}

/** The title bar of a game, over the top of its picture. */
export function TitleBar({ look, width, height, params, title, icon, hovered, isMaximized, fill }: TitleBarProps) {
  const { buttonWidth } = LOOKS[look];
  const opacity = params[0]!;
  const buttons = placeButtons(look, width);
  const isCloseLit = look === 'windows' && hovered === 'close';
  const glyph = (button: WindowButton, x: number) => (
    <VectorGraphic
      width={GLYPH}
      height={GLYPH}
      shapes={drawGlyph(look, button, isMaximized)}
      style={{ position: 'absolute', left: x + (buttonWidth - GLYPH) / 2, top: (height - GLYPH) / 2 }}
    />
  );
  return (
    <Box style={{ position: 'absolute', left: 0, top: 0, width, height: titleBarReach(height), pointerEvents: 'none' }}>
      {fill === null ? (
        <Box style={{ position: 'absolute', left: 0, top: 0, width, height: titleBarReach(height), shader: fadeShader(params) }} />
      ) : (
        <Sprite texture={fill} style={{ position: 'absolute', left: 0, top: 0, width, height, opacity }} />
      )}
      <Box style={{ position: 'absolute', left: 0, top: 0, width, height, filter: inkFilter(params) }}>
        {title && (
          <Text
            nowrap
            color={INK}
            fontFamily="system-ui"
            fontSize={TITLE_FONT_SIZE}
            fontWeight={TITLE_FONT_WEIGHT}
            lineHeight={height}
            style={{ position: 'absolute', left: title.textX, top: 0 }}
          >
            {title.text}
          </Text>
        )}
        {buttons.map(({ button, x }) => (
          <Box key={button} style={{ position: 'absolute', left: x, top: 0, width: buttonWidth, height }}>
            {look === 'gnome' ? (
              <Box
                style={{
                  position: 'absolute', left: (buttonWidth - 24) / 2, top: (height - 24) / 2, width: 24, height: 24, borderRadius: 12,
                  backgroundColor: hovered === button ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.16)',
                }}
              />
            ) : (
              hovered === button && !isCloseLit && (
                <Box
                  style={{
                    position: 'absolute', left: 0, top: 0, width: buttonWidth, height,
                    borderRadius: look === 'windows' ? 0 : 6, backgroundColor: 'rgba(255, 255, 255, 0.14)',
                  }}
                />
              )
            )}
          </Box>
        ))}
        {buttons.filter(({ button }) => !(isCloseLit && button === 'close')).map(({ button, x }) => glyph(button, x))}
      </Box>
      {isCloseLit && buttons.filter(({ button }) => button === 'close').map(({ x }) => (
        <Box style={{ position: 'absolute', left: 0, top: 0, width, height, opacity }}>
          <Box style={{ position: 'absolute', left: x, top: 0, width: buttonWidth, height, backgroundColor: WINDOWS_CLOSE }} />
          {glyph('close', x)}
        </Box>
      ))}
      {title && icon !== null && (
        <Sprite
          texture={icon}
          style={{ position: 'absolute', left: title.iconX, top: (height - ICON_SIZE) / 2, width: ICON_SIZE, height: ICON_SIZE, opacity }}
        />
      )}
    </Box>
  );
}
