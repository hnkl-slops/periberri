/** @jsxImportSource @periberri/gui */
import { Box, Row, Text } from '@periberri/gui';
import { Cell, Pill } from './controls.tsx';
import { FRAME_CAPACITY, type FramePart } from './frameHistory.ts';
import { PADDING, ROW_HEIGHT, TEXT } from './look.ts';
import type { PanelState } from './panelState.ts';
import { RowList } from './RowList.tsx';
import { isSlowerThanUsual } from './slowness.ts';
import { graphTop, TimeGraph } from './timeGraph.tsx';

const GRAPH_HEIGHT = 56;
const GRAPH_TOP = 12;
const RATE_WIDTH = 88;
/** A display shows a few frames less than the game has ticks without anyone noticing. */
const GOOD_RATE = 0.9;
const HEADER_TOP = GRAPH_TOP + GRAPH_HEIGHT + 10;
const NAME_WIDTH = 228;
const TIME_WIDTH = 80;
const BAR_HEIGHT = 12;
const MAX_LABELS = 4;
const LABEL_WIDTH = 64;
const DOT = 7;

/** The longest frames over the budget whose labels do not cover each other, after the selected one. */
function chooseLabels({ budget, selectedFrame }: PanelState, times: readonly number[], step: number): number[] {
  const chosen: number[] = [];
  if (selectedFrame !== null && times[selectedFrame]! > budget) chosen.push(selectedFrame);
  while (chosen.length < MAX_LABELS) {
    let longest = -1;
    let longestTime = budget;
    for (let i = 0; i < times.length; i++) {
      if (times[i]! <= longestTime || chosen.some((other) => Math.abs(other - i) * step < LABEL_WIDTH)) continue;
      longest = i;
      longestTime = times[i]!;
    }
    if (longest < 0) break;
    chosen.push(longest);
  }
  return chosen;
}

function Graph({ state, width }: { readonly state: PanelState; readonly width: number }) {
  const { frames, palette, budget, selectedFrame } = state;
  const { length } = frames;
  const step = width / (FRAME_CAPACITY - 1);
  // The newest frame is at the right end, also before the graph is full.
  const left = width - Math.max(0, length - 1) * step;
  const times = Array.from({ length }, (_, i) => frames.timeAt(i));
  let longest = 0;
  for (const time of times) longest = Math.max(longest, time);
  const top = graphTop(longest, budget);
  const yOf = (time: number): number => GRAPH_HEIGHT * (1 - time / top);
  const labels = chooseLabels(state, times, step);
  const isEndFree = labels.every((i) => left + i * step < width - LABEL_WIDTH * 1.5);
  return (
    <Box
      id="devtools.graph"
      onPointerDown={({ localX }) => {
        const index = Math.round((localX - left) / step);
        if (index >= 0 && index < length) state.selectFrame(index);
      }}
      style={{ position: 'absolute', left: PADDING + RATE_WIDTH, top: GRAPH_TOP, width, height: GRAPH_HEIGHT }}
    >
      <Box style={{ position: 'absolute', left, top: 0, width: width - left, height: GRAPH_HEIGHT }}>
        <TimeGraph
          palette={palette}
          width={width - left}
          height={GRAPH_HEIGHT}
          length={length}
          readTime={(i) => times[i]!}
          budget={budget}
          isDimmed={selectedFrame !== null}
        />
      </Box>
      {isEndFree && (
        <Text style={{ ...TEXT, position: 'absolute', right: 0, top: yOf(budget) - ROW_HEIGHT, color: palette.secondary }}>
          {`${budget.toFixed(1)} ms`}
        </Text>
      )}
      {labels.map((i) => {
        const x = left + i * step;
        const y = yOf(times[i]!);
        const size = i === selectedFrame ? DOT + 4 : DOT;
        const isAtEnd = x > width - LABEL_WIDTH * 2;
        return [
          <Box
            style={{
              position: 'absolute', left: x - size / 2, top: y - size / 2, width: size, height: size, borderRadius: size / 2,
              backgroundColor: palette.slowBar, borderColor: palette.canvas, borderWidth: 1,
            }}
          />,
          <Row
            style={{
              position: 'absolute', left: isAtEnd ? x - LABEL_WIDTH - 8 : x + 8, top: y - 9, width: LABEL_WIDTH, height: ROW_HEIGHT,
              justifyContent: isAtEnd ? 'end' : 'start',
            }}
          >
            <Text style={{ ...TEXT, color: palette.slow }}>{`${times[i]!.toFixed(0)} ms`}</Text>
          </Row>,
        ];
      })}
    </Box>
  );
}

/** How many frames the game shows in a second. */
function Rate({ state: { game, frames: { framesPerSecond }, palette } }: { readonly state: PanelState }) {
  const isLow = framesPerSecond !== null && framesPerSecond < GOOD_RATE / game.loop.fixedDt;
  return (
    <Box style={{ position: 'absolute', left: PADDING, top: GRAPH_TOP, width: RATE_WIDTH, height: GRAPH_HEIGHT, direction: 'column', justifyContent: 'end' }}>
      <Text style={{ ...TEXT, fontSize: 30, lineHeight: 34, color: isLow ? palette.slow : palette.text }}>
        {framesPerSecond === null ? '–' : String(Math.round(framesPerSecond))}
      </Text>
      <Text style={{ ...TEXT, color: palette.muted }}>fps</Text>
    </Box>
  );
}

interface PartRowProps {
  readonly state: PanelState;
  readonly part: FramePart;
  readonly longest: number;
  readonly barSpace: number;
}

function PartRow({ state: { palette, selectedFrame }, part: { name, time, compared }, longest, barSpace }: PartRowProps) {
  const isSlow = selectedFrame !== null && isSlowerThanUsual(time, compared);
  const isSometimesSlow = selectedFrame === null && isSlowerThanUsual(compared, time);
  const difference = time - compared;
  return (
    <Row style={{ height: ROW_HEIGHT, flexShrink: 0, alignItems: 'center', padding: { left: PADDING, right: PADDING } }}>
      <Cell width={NAME_WIDTH} color={isSlow ? palette.slow : palette.text}>{name}</Cell>
      <Box style={{ width: barSpace, height: BAR_HEIGHT, flexShrink: 0 }}>
        <Box
          style={{
            width: Math.max(1, (barSpace * Math.max(0, time)) / longest),
            height: BAR_HEIGHT,
            borderRadius: 3,
            backgroundColor: isSlow ? palette.slowBar : palette.timeBar,
          }}
        />
      </Box>
      <Cell width={TIME_WIDTH} isRight color={isSlow ? palette.slow : palette.text}>{time.toFixed(1)}</Cell>
      <Cell width={TIME_WIDTH} isRight color={isSometimesSlow ? palette.slow : palette.muted}>{compared.toFixed(1)}</Cell>
      <Cell width={TIME_WIDTH} isRight color={isSlow ? palette.slow : palette.muted}>
        {selectedFrame === null || Math.abs(difference) < 0.05 ? '' : `${difference > 0 ? '+' : '−'}${Math.abs(difference).toFixed(1)}`}
      </Cell>
    </Row>
  );
}

export interface TabProps {
  readonly state: PanelState;
  readonly width: number;
  readonly height: number;
}

/** How long the game took for the newest frames, and which parts of them took the longest. */
export function FrameTab({ state, width, height }: TabProps) {
  const { frames, palette, selectedFrame } = state;
  const parts = frames.listParts(selectedFrame).filter(({ time, compared }) => time >= 0.05 || compared >= 0.05);
  const barSpace = Math.max(40, width - PADDING * 2 - NAME_WIDTH - TIME_WIDTH * 3);
  const headings = selectedFrame === null ? ['Average', 'Worst', ''] : ['This frame', 'Usual', 'Diff'];
  const shownSeconds = frames.length === 0 ? 0 : frames.ageAt(selectedFrame ?? 0) / 1000;
  const listTop = HEADER_TOP + ROW_HEIGHT;
  return (
    <Box style={{ width, height }}>
      <Rate state={state} />
      <Graph state={state} width={width - PADDING * 2 - RATE_WIDTH} />
      <Row style={{ position: 'absolute', left: PADDING, top: HEADER_TOP, width: width - PADDING * 2, height: ROW_HEIGHT, alignItems: 'center' }}>
        <Cell color={palette.caption}>
          {selectedFrame === null ? `Last ${shownSeconds.toFixed(1)} s, in ms` : `${frames.timeAt(selectedFrame).toFixed(1)} ms, ${shownSeconds.toFixed(1)} s ago`}
        </Cell>
        {selectedFrame !== null && (
          <Pill id="devtools.live" hovered={palette.bar} onClick={() => state.selectFrame(null)}>
            <Text style={{ ...TEXT, color: palette.secondary }}>Back to live</Text>
          </Pill>
        )}
        {headings.map((heading) => <Cell width={TIME_WIDTH} isRight color={palette.caption}>{heading}</Cell>)}
      </Row>
      <Box style={{ position: 'absolute', left: 0, top: listTop, width, height: height - listTop }}>
        <RowList
          rowCount={parts.length}
          height={height - listTop}
          scrollbarColor={palette.disabled}
          renderRows={(first, count) =>
            parts.slice(first, first + count).map((part) => (
              <PartRow state={state} part={part} longest={Math.max(0.1, parts[0]!.time)} barSpace={barSpace} />
            ))
          }
        />
      </Box>
    </Box>
  );
}
