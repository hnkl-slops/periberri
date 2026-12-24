/** @jsxImportSource @periberri/gui */
import { Box, Row, Spacer, Text, VectorGraphic, useRef } from '@periberri/gui';
import { ASIDE_SPACE, Pinned } from './Aside.tsx';
import { Pill } from './controls.tsx';
import { FrameTab } from './FrameTab.tsx';
import { LogTab } from './LogTab.tsx';
import { TEXT } from './look.ts';
import { BAR_HEIGHT, type PanelState, type PanelTab } from './panelState.ts';
import { TraceTab } from './TraceTab.tsx';
import { WorldTab } from './WorldTab.tsx';

/** The bar leaves out the values of its tabs in a narrower window. */
const FULL_BAR_WIDTH = 860;
/** Room for this many digits keeps the next tabs in place while entities come and go. */
const ENTITY_DIGITS = 3;
const ENTITIES_WIDTH = 50;
const DIGIT_WIDTH = 7.5;
const RECORD_WIDTH = 104;
const CHEVRON = 10;
const GRIP_WIDTH = 32;

export interface DevtoolsPanelProps {
  readonly state: PanelState;
  readonly getWindow: () => { readonly width: number; readonly height: number };
  readonly onStep: () => void;
  /** How long a trace has been recorded, or null while none is. */
  readonly getRecordedSeconds: () => number | null;
  readonly onToggleRecording: () => void;
}

type BarProps = Pick<DevtoolsPanelProps, 'state' | 'onStep' | 'onToggleRecording'> & {
  readonly width: number;
  readonly recordedSeconds: number | null;
};

function Bar({ state, width, recordedSeconds, onStep, onToggleRecording }: BarProps) {
  const { game, palette, log, trace, isOpen } = state;
  const isFull = width >= FULL_BAR_WIDTH;
  const { entityCount } = game.store;

  const tab = (id: PanelTab, label: string, value = '', width?: number) => {
    const isShown = isOpen && state.tab === id;
    const isError = id === 'log';
    const valueColor = isError ? (isShown ? palette.tabError : palette.error) : isShown ? palette.tabValue : palette.muted;
    return (
      <Pill id={`devtools.tab.${id}`} background={isShown ? palette.tab : 'transparent'} hovered={palette.canvas} onClick={() => state.showTab(id)}>
        <Text style={{ ...TEXT, fontWeight: 500, color: isShown ? palette.onTab : palette.secondary }}>{label}</Text>
        {value !== '' && (isFull || isError) && (
          <Box style={{ direction: 'row', ...(width === undefined ? {} : { width }) }}>
            <Text style={{ ...TEXT, color: valueColor }}>{value}</Text>
          </Box>
        )}
      </Pill>
    );
  };
  const action = (id: string, label: string, onClick: () => void, look: 'plain' | 'on' | 'disabled' = 'plain', width?: number) => (
    <Pill
      id={`devtools.${id}`}
      background={look === 'on' ? palette.slowBar : 'transparent'}
      hovered={palette.canvas}
      isDisabled={look === 'disabled'}
      width={width}
      onClick={onClick}
    >
      <Text
        style={{
          ...TEXT,
          fontWeight: look === 'on' ? 500 : 400,
          color: { plain: palette.secondary, on: palette.onSlowBar, disabled: palette.disabled }[look],
        }}
      >
        {label}
      </Text>
    </Pill>
  );

  return (
    <Row style={{ width, height: BAR_HEIGHT, flexShrink: 0, alignItems: 'center', gap: 2, padding: { left: 10, right: 12 } }}>
      {tab('frame', 'Frame')}
      {tab('log', 'Log', log.errorCount === 0 ? '' : `${log.errorCount} ${log.errorCount === 1 ? 'error' : 'errors'}`)}
      {tab('world', 'World', `${entityCount} entities`, ENTITIES_WIDTH + Math.max(ENTITY_DIGITS, String(entityCount).length) * DIGIT_WIDTH)}
      {trace && tab('trace', 'Trace', `${(trace.duration / 1000).toFixed(1)} s`)}
      <Spacer />
      {action('pause', game.paused ? 'Resume' : 'Pause', () => void (game.paused = !game.paused), game.paused ? 'on' : 'plain')}
      {action('step', 'Step', onStep, game.paused ? 'plain' : 'disabled')}
      {action(
        'record',
        recordedSeconds === null ? 'Record trace' : `Stop ${recordedSeconds.toFixed(1)} s`,
        onToggleRecording,
        recordedSeconds === null ? 'plain' : 'on',
        RECORD_WIDTH,
      )}
      <Pill id="devtools.fold" hovered={palette.canvas} onClick={() => state.toggleBody()}>
        <VectorGraphic
          width={CHEVRON}
          height={CHEVRON}
          shapes={[1, 9].map((x) => ({
            kind: 'line', x1: x, y1: isOpen ? 3 : 7, x2: 5, y2: isOpen ? 7 : 3, strokeColor: palette.secondary, strokeWidth: 1.4, lineCap: 'round',
          }))}
        />
      </Pill>
    </Row>
  );
}

/** The top edge of the panel, which resizes it. */
function Grip({ state, width, bodyHeight }: { readonly state: PanelState; readonly width: number; readonly bodyHeight: number }) {
  const press = useRef<{ y: number; height: number } | null>(null);
  return (
    <Box
      id="devtools.grip"
      onPointerDown={({ y }) => {
        press.current = { y, height: bodyHeight };
      }}
      onPointerMove={({ y }) => {
        if (press.current) state.resizeBody(press.current.height + press.current.y - y);
      }}
      onPointerUp={() => {
        press.current = null;
      }}
      style={{ position: 'absolute', left: 0, top: 0, width, height: 8 }}
    >
      <Box
        style={{
          position: 'absolute', left: (width - GRIP_WIDTH) / 2, top: 2, width: GRIP_WIDTH, height: 2, borderRadius: 1,
          backgroundColor: state.palette.grip,
        }}
      />
    </Box>
  );
}

export function DevtoolsPanel({ state, getWindow, onStep, getRecordedSeconds, onToggleRecording }: DevtoolsPanelProps) {
  const { palette, isOpen, tab } = state;
  const { width, height: windowHeight } = getWindow();
  const bodyHeight = state.bodyHeightIn(windowHeight);
  const hasPinned = isOpen && tab !== 'trace' && state.pins.length > 0;
  const tabProps = { state, width: hasPinned ? width - ASIDE_SPACE : width, height: bodyHeight };
  return (
    <Box
      interactive
      style={{
        position: 'absolute',
        left: 0,
        top: windowHeight - BAR_HEIGHT - bodyHeight,
        width,
        height: BAR_HEIGHT + bodyHeight,
        direction: 'column',
        overflow: 'hidden',
        backgroundColor: palette.bar,
      }}
    >
      <Bar state={state} width={width} recordedSeconds={getRecordedSeconds()} onStep={onStep} onToggleRecording={onToggleRecording} />
      {isOpen && (
        <Row style={{ width, height: bodyHeight, flexShrink: 0, backgroundColor: palette.canvas }}>
          {tab === 'frame' && <FrameTab {...tabProps} />}
          {tab === 'log' && <LogTab {...tabProps} />}
          {tab === 'world' && <WorldTab {...tabProps} />}
          {tab === 'trace' && <TraceTab {...tabProps} />}
          {hasPinned && <Pinned state={state} height={bodyHeight} />}
        </Row>
      )}
      {isOpen && <Grip state={state} width={width} bodyHeight={bodyHeight} />}
    </Box>
  );
}
