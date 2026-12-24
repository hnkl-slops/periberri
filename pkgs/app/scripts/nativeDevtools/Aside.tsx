/** @jsxImportSource @periberri/gui */
import { Box, Row, Text, type GuiChild } from '@periberri/gui';
import { Cell } from './controls.tsx';
import { ROW_HEIGHT, TEXT } from './look.ts';
import type { PanelState } from './panelState.ts';
import { readField } from './worldModel.ts';

const WIDTH = 240;
const MARGIN = 12;
/** What the box takes of the width of the panel. */
export const ASIDE_SPACE = WIDTH + MARGIN * 2;

export interface AsideProps {
  readonly state: PanelState;
  readonly height: number;
  readonly children: GuiChild;
}

/** The box at the right of a tab. */
export function Aside({ state: { palette }, height, children }: AsideProps) {
  return (
    <Box
      style={{
        width: WIDTH,
        height: height - 4 - MARGIN,
        flexShrink: 0,
        direction: 'column',
        overflow: 'hidden',
        margin: { left: MARGIN, right: MARGIN, top: 4 },
        padding: { top: 10, bottom: 10 },
        borderRadius: 14,
        backgroundColor: palette.aside,
      }}
    >
      {children}
    </Box>
  );
}

/** The values that the user has pinned in the World tab. */
export function Pinned({ state, height }: Omit<AsideProps, 'children'>) {
  const { game, palette, pins, changes } = state;
  return (
    <Aside state={state} height={height}>
      <Text style={{ ...TEXT, color: palette.caption, margin: { left: 14, bottom: 4 } }}>Pinned</Text>
      {pins.map((path) => {
        const value = readField(game.store, path);
        const isRecent = value !== null && changes.isRecent(path, value, performance.now());
        const owner = path.entity === null ? path.part : `${path.part} #${path.entity}`;
        return (
          <Row
            id={`devtools.pin.${owner}.${path.field}`}
            onClick={() => state.togglePin(path)}
            style={{ height: ROW_HEIGHT, flexShrink: 0, padding: { left: 14, right: 14 } }}
          >
            <Text style={{ ...TEXT, flexShrink: 0, color: palette.muted, margin: { right: 6 } }}>{owner}</Text>
            <Text style={{ ...TEXT, flexShrink: 0, color: palette.secondary, margin: { right: 8 } }}>{path.field}</Text>
            <Cell isRight color={isRecent ? palette.changed : value === null ? palette.muted : palette.text}>{value ?? 'gone'}</Cell>
          </Row>
        );
      })}
    </Aside>
  );
}
