/** @jsxImportSource @periberri/gui */
import { Box, Row, Text, useRef, type GuiChild } from '@periberri/gui';
import { Aside, ASIDE_SPACE } from './Aside.tsx';
import { Cell, ListRow } from './controls.tsx';
import type { TabProps } from './FrameTab.tsx';
import { PADDING, ROW_HEIGHT, TEXT } from './look.ts';
import type { PanelState } from './panelState.ts';
import { isSlowerThanUsual } from './slowness.ts';
import { TimeGraph } from './timeGraph.tsx';
import type { RecordedTrace } from './traceModel.ts';

const OVERVIEW_HEIGHT = 53;
const OVERVIEW_TOP = 5;
const RULER_HEIGHT = 24;
const NAMES_WIDTH = 128;
const SPAN_HEIGHT = 18;
const LANE_PADDING = 4;
/** A name of fewer letters says too little. */
const MIN_LETTERS = 6;
const LETTER_WIDTH = 6.6;
/** How far the pointer moves before a press is a drag. */
const DRAG_DISTANCE = 3;
const ZOOM_PER_PIXEL = 1.003;
/** Lines between narrower frames would hide the spans. */
const MIN_FRAME_WIDTH = 24;

const laneHeight = (rowCount: number): number => rowCount * ROW_HEIGHT + LANE_PADDING * 2;

function shorten(name: string, width: number): string {
  const letters = Math.floor((width - 10) / LETTER_WIDTH);
  if (name.length <= letters) return name;
  return letters < MIN_LETTERS ? '' : `${name.slice(0, letters - 1)}…`;
}

/** The whole trace. A press or a drag moves the part that is looked at. */
function Overview({ state, trace, width }: { readonly state: PanelState; readonly trace: RecordedTrace; readonly width: number }) {
  const { palette, range } = state;
  const isHeld = useRef(false);
  const graphWidth = width - PADDING * 2;
  const duration = Math.max(1, trace.duration);
  const height = OVERVIEW_HEIGHT - OVERVIEW_TOP * 2;
  const moveTo = (localX: number): void => {
    const half = (range.to - range.from) / 2;
    const center = (localX / graphWidth) * duration;
    state.showRange({ from: center - half, to: center + half });
  };
  const left = (range.from / duration) * graphWidth;
  const windowWidth = Math.max(8, ((range.to - range.from) / duration) * graphWidth);
  return (
    <Box
      id="devtools.trace.overview"
      onPointerDown={({ localX }) => {
        isHeld.current = true;
        moveTo(localX);
      }}
      onPointerMove={({ localX }) => {
        if (isHeld.current) moveTo(localX);
      }}
      onPointerUp={() => {
        isHeld.current = false;
      }}
      style={{ position: 'absolute', left: PADDING, top: OVERVIEW_TOP, width: graphWidth, height }}
    >
      <TimeGraph
        palette={palette}
        width={graphWidth}
        height={height}
        length={trace.overview.length}
        readTime={(i) => trace.overview[i]!}
        budget={trace.budget}
        isDimmed={false}
      />
      <Box
        style={{
          position: 'absolute', left: Math.min(left, graphWidth - windowWidth), top: -2, width: windowWidth, height: height + 4,
          borderRadius: 4, borderWidth: 1, borderColor: palette.slow, backgroundColor: `${palette.slowBar}38`,
        }}
      />
    </Box>
  );
}

/** The spans of all threads under each other, in the time that is looked at. */
function Threads({ state, trace, width, height }: TabProps & { readonly trace: RecordedTrace }) {
  const { palette, range, selectedSpan } = state;
  const press = useRef<{ x: number; y: number; from: number; to: number; scroll: number; isDrag: boolean } | null>(null);
  const timeWidth = width - NAMES_WIDTH;
  const spansHeight = height - RULER_HEIGHT;
  const scale = timeWidth / (range.to - range.from);
  const contentHeight = trace.lanes.reduce((sum, { rowCount }) => sum + laneHeight(rowCount), 0);
  const maxScroll = Math.max(0, contentHeight - spansHeight);
  const scroll = Math.min(state.laneScroll, maxScroll);

  const names: GuiChild[] = [];
  const spans: GuiChild[] = [];
  let top = -scroll;
  const laneTops = trace.lanes.map(({ thread, rowCount }, lane) => {
    const laneTop = top;
    top += laneHeight(rowCount);
    if (top < 0 || laneTop > spansHeight) return laneTop;
    names.push(
      <Box style={{ position: 'absolute', left: PADDING, top: laneTop + LANE_PADDING, width: NAMES_WIDTH - PADDING - 6, height: ROW_HEIGHT, direction: 'row' }}>
        <Cell color={palette.text}>{shorten(thread.replace('.worker.ts', ''), NAMES_WIDTH - PADDING)}</Cell>
      </Box>,
    );
    spans.push(<Box style={{ position: 'absolute', left: 0, top: top - 1, width: timeWidth, height: 1, backgroundColor: palette.rule }} />);
    for (const { index, row, x, width: spanWidth, isSlow, isSlowFrame } of trace.listBoxes(lane, range, timeWidth)) {
      const from = Math.max(0, x);
      const shownWidth = Math.min(timeWidth, x + spanWidth) - from;
      const label = shorten(trace.nameOf(lane, index), shownWidth);
      const isSelected = selectedSpan?.lane === lane && selectedSpan.index === index;
      spans.push(
        <Box
          style={{
            position: 'absolute',
            left: from,
            top: laneTop + LANE_PADDING + row * ROW_HEIGHT,
            // A gap keeps neighbors apart.
            width: Math.max(1, shownWidth - 1),
            height: SPAN_HEIGHT,
            overflow: 'hidden',
            borderRadius: shownWidth > 8 ? 3 : 0,
            backgroundColor: isSlow ? palette.slowBar : isSlowFrame ? palette.slowArea : palette.spans[row % palette.spans.length]!,
            ...(isSelected ? { borderWidth: 1.5, borderColor: palette.text } : {}),
          }}
        >
          {label !== '' && (
            <Text style={{ ...TEXT, lineHeight: SPAN_HEIGHT, position: 'absolute', left: 5, top: 0, color: isSlow ? palette.onSlowBar : palette.text }}>
              {label}
            </Text>
          )}
        </Box>,
      );
    }
    return laneTop;
  });

  const ruler = trace.frames
    .filter(({ start, duration }) => start <= range.to && start + duration >= range.from && duration * scale >= MIN_FRAME_WIDTH)
    .map(({ start, duration }) => {
      const from = Math.max(0, (start - range.from) * scale);
      const to = Math.min(timeWidth, (start + duration - range.from) * scale);
      return [
        start >= range.from && <Box style={{ position: 'absolute', left: from, top: 0, width: 1, height, backgroundColor: palette.rule }} />,
        to - from > 60 && (
          <Row style={{ position: 'absolute', left: from, top: 2, width: to - from, height: ROW_HEIGHT, justifyContent: 'center' }}>
            <Text style={{ ...TEXT, color: duration > trace.budget ? palette.slow : palette.muted }}>{`${duration.toFixed(1)} ms`}</Text>
          </Row>
        ),
      ];
    });

  const selectAt = (localX: number, localY: number): void => {
    const y = localY - RULER_HEIGHT;
    const lane = laneTops.findIndex((laneTop, i) => y >= laneTop && y < laneTop + laneHeight(trace.lanes[i]!.rowCount));
    const row = lane < 0 ? -1 : Math.floor((y - laneTops[lane]! - LANE_PADDING) / ROW_HEIGHT);
    const box = lane < 0 || y < 0
      ? undefined
      : trace.listBoxes(lane, range, timeWidth).find((other) => other.row === row && localX >= other.x - 1 && localX <= other.x + other.width + 1);
    state.selectSpan(box ? { lane, index: box.index } : null);
  };

  return (
    <Row style={{ position: 'absolute', left: 0, top: OVERVIEW_HEIGHT, width, height }}>
      <Box style={{ width: NAMES_WIDTH, height, flexShrink: 0, overflow: 'hidden', backgroundColor: palette.bar }}>
        <Box style={{ position: 'absolute', left: 0, top: RULER_HEIGHT, width: NAMES_WIDTH, height: spansHeight }}>{names}</Box>
      </Box>
      <Box
        id="devtools.trace.threads"
        onPointerDown={({ localX, localY }) => {
          press.current = { x: localX, y: localY, from: range.from, to: range.to, scroll, isDrag: false };
        }}
        onPointerMove={({ localX, localY }) => {
          const start = press.current;
          if (!start) return;
          const [dx, dy] = [localX - start.x, localY - start.y];
          if (!start.isDrag && Math.hypot(dx, dy) < DRAG_DISTANCE) return;
          start.isDrag = true;
          state.scrollLanes(Math.max(0, Math.min(maxScroll, start.scroll - dy)));
          state.showRange({ from: start.from - dx / scale, to: start.to - dx / scale });
        }}
        onPointerUp={({ localX, localY }) => {
          if (press.current && !press.current.isDrag) selectAt(localX, localY);
          press.current = null;
        }}
        onWheel={(deltaY, { localX }) => state.zoomRange(ZOOM_PER_PIXEL ** deltaY, localX / timeWidth)}
        style={{ width: timeWidth, height, flexShrink: 0, overflow: 'hidden' }}
      >
        {ruler}
        <Box style={{ position: 'absolute', left: 0, top: RULER_HEIGHT, width: timeWidth, height: spansHeight, overflow: 'hidden' }}>{spans}</Box>
      </Box>
      <Box style={{ position: 'absolute', left: 0, top: 0, width, height: 1, backgroundColor: palette.rule }} />
      <Box style={{ position: 'absolute', left: NAMES_WIDTH, top: 0, width: 1, height, backgroundColor: palette.rule }} />
    </Row>
  );
}

function SlowFrames({ state, trace, height }: { readonly state: PanelState; readonly trace: RecordedTrace; readonly height: number }) {
  const { palette, range } = state;
  const { slowFrames } = trace;
  // The heading and the two lines with the file take the rest.
  const shown = slowFrames.slice(0, Math.max(1, Math.floor((height - 110) / ROW_HEIGHT)));
  const heading = slowFrames.length === 0 ? `No frame over ${trace.budget.toFixed(1)} ms` : 'Slow frames';
  const [name, folder] = trace.file.split(/[\\/]/).toReversed();
  return (
    <Aside state={state} height={height}>
      <Text style={{ ...TEXT, color: palette.heading, margin: { left: 14, bottom: 4 } }}>{heading}</Text>
      {shown.map((frame) => {
        const isShown = frame.start >= range.from && frame.start + frame.duration <= range.to;
        return (
          <ListRow id={`devtools.trace.frame.${frame.number}`} palette={palette} isSelected={isShown} onClick={() => state.showRange(trace.rangeOfFrame(frame))}>
            <Cell color={palette.muted}>{`${(frame.start / 1000).toFixed(2)} s`}</Cell>
            <Cell isRight color={palette.slow}>{`${frame.duration.toFixed(1)} ms`}</Cell>
          </ListRow>
        );
      })}
      <Box style={{ position: 'absolute', left: 14, bottom: 10, width: 212, height: ROW_HEIGHT * 2, direction: 'column' }}>
        {[`${folder}/`, name!.replace('.json', '')].map((line) => (
          <Row style={{ height: ROW_HEIGHT, flexShrink: 0 }}>
            <Cell color={palette.muted}>{line}</Cell>
          </Row>
        ))}
      </Box>
    </Aside>
  );
}

function SpanInfo({ state, trace, height }: { readonly state: PanelState; readonly trace: RecordedTrace; readonly height: number }) {
  const { palette, selectedSpan } = state;
  const { name, time, usual, start, parent, thread } = trace.describe(selectedSpan!.lane, selectedSpan!.index);
  const digits = time < 0.1 ? 3 : 1;
  const isSlow = usual !== null && isSlowerThanUsual(time, usual);
  const rows: (readonly [string, string])[] = [
    ...(usual === null
      ? []
      : ([
          ['Usual', `${usual.toFixed(digits)} ms`],
          ['Diff', `${time >= usual ? '+' : '−'}${Math.abs(time - usual).toFixed(digits)} ms`],
        ] as const)),
    ['Starts at', `${(start / 1000).toFixed(3)} s`],
    ...(parent === null ? [] : ([['Inside', parent]] as const)),
    ['Thread', thread],
  ];
  return (
    <Aside state={state} height={height}>
      <Text style={{ ...TEXT, color: palette.heading, margin: { left: 14 } }}>{shorten(name, 220)}</Text>
      <Text style={{ ...TEXT, fontSize: 20, lineHeight: 28, color: isSlow ? palette.slow : palette.text, margin: { left: 14, top: 4, bottom: 6 } }}>
        {`${time.toFixed(digits)} ms`}
      </Text>
      {rows.map(([label, value]) => (
        <Row style={{ height: ROW_HEIGHT, flexShrink: 0, padding: { left: 14, right: 14 } }}>
          <Cell width={66} color={palette.muted}>{label}</Cell>
          <Cell isRight color={palette.text}>{value}</Cell>
        </Row>
      ))}
    </Aside>
  );
}

/** The trace that was recorded last. The wheel zooms, and a drag moves through the time and the threads. */
export function TraceTab({ state, width, height }: TabProps) {
  const trace = state.trace!;
  const mainWidth = width - ASIDE_SPACE;
  return (
    <Row style={{ width, height }}>
      <Box style={{ width: mainWidth, height, flexShrink: 0 }}>
        <Overview state={state} trace={trace} width={mainWidth} />
        <Threads state={state} trace={trace} width={mainWidth} height={height - OVERVIEW_HEIGHT} />
      </Box>
      {state.selectedSpan ? <SpanInfo state={state} trace={trace} height={height} /> : <SlowFrames state={state} trace={trace} height={height} />}
    </Row>
  );
}
