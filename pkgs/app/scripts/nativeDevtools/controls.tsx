/** @jsxImportSource @periberri/gui */
import { Box, Button, Text, type GuiChild, type GuiStyle } from '@periberri/gui';
import { ROW_HEIGHT, SELECTION_RADIUS, TEXT, type Palette } from './look.ts';

/** Keeps the theme of the game out of a button. */
const PLAIN: GuiStyle = { borderWidth: 0, borderRadius: 0, borderColor: 'transparent', backgroundColor: 'transparent' };

export interface PillProps {
  readonly id: string;
  readonly background?: string;
  readonly hovered: string;
  readonly isDisabled?: boolean;
  /** Keeps its width when its text changes. */
  readonly width?: number;
  readonly onClick: () => void;
  readonly children: GuiChild;
}

/** A button of the bar or above a list. */
export function Pill({ id, background = 'transparent', hovered, isDisabled = false, width, onClick, children }: PillProps) {
  return (
    <Button
      id={id}
      frameTexture=""
      disabled={isDisabled}
      onClick={onClick}
      style={{
        ...PLAIN,
        direction: 'row',
        height: 28,
        flexShrink: 0,
        gap: 8,
        alignItems: 'center',
        padding: { left: 13, right: 13 },
        borderRadius: 14,
        backgroundColor: background,
        ...(width === undefined ? {} : { width }),
      }}
      hoveredStyle={background === 'transparent' ? { backgroundColor: hovered } : undefined}
      pressedStyle={{ opacity: 0.75 }}
    >
      {children}
    </Button>
  );
}

export interface ListRowProps {
  readonly id: string;
  readonly palette: Palette;
  readonly isSelected: boolean;
  readonly onClick: () => void;
  readonly children: GuiChild;
}

/** A row of a list that can be selected. */
export function ListRow({ id, palette, isSelected, onClick, children }: ListRowProps) {
  return (
    <Button
      id={id}
      frameTexture=""
      onClick={onClick}
      style={{
        ...PLAIN,
        direction: 'row',
        height: ROW_HEIGHT,
        flexShrink: 0,
        justifyContent: 'start',
        alignItems: 'center',
        margin: { left: 6, right: 6 },
        padding: { left: 10, right: 10 },
        borderRadius: SELECTION_RADIUS,
        backgroundColor: isSelected ? palette.selected : 'transparent',
      }}
      hoveredStyle={isSelected ? undefined : { backgroundColor: palette.bar }}
    >
      {children}
    </Button>
  );
}

export interface CellProps {
  readonly color: string;
  /** Takes what the other cells leave without it. */
  readonly width?: number;
  readonly isRight?: boolean;
  readonly weight?: number;
  readonly children: string;
}

/** Text in a column, which cuts off what does not fit. */
export function Cell({ color, width, isRight = false, weight = 400, children }: CellProps) {
  return (
    <Box
      style={{
        direction: 'row',
        height: ROW_HEIGHT,
        overflow: 'hidden',
        justifyContent: isRight ? 'end' : 'start',
        ...(width === undefined ? { flexGrow: 1, flexShrink: 1, width: 0 } : { width, flexShrink: 0 }),
      }}
    >
      <Text style={{ ...TEXT, color, fontWeight: weight }}>{children}</Text>
    </Box>
  );
}
