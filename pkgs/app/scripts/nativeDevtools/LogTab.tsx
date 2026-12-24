/** @jsxImportSource @periberri/gui */
import { Box, Row, Text, estimateTextWidth, useMemo, wrapTextLines } from '@periberri/gui';
import { Cell, ListRow, Pill } from './controls.tsx';
import type { TabProps } from './FrameTab.tsx';
import type { LogEntry } from './logHistory.ts';
import { FONT_SIZE, PADDING, TEXT } from './look.ts';
import { isSameEntry } from './panelState.ts';
import { RowList } from './RowList.tsx';

const TOOLS_HEIGHT = 36;
const TIME_WIDTH = 56;
const COUNT_WIDTH = 80;
/** Some characters are wider than the estimate. */
const WIDTH_RATIO = 1.05;

interface TextRow {
  readonly entry: LogEntry;
  readonly text: string;
  readonly isFirst: boolean;
}

/** The output of the game, with the newest line at the bottom. */
export function LogTab({ state, width, height }: TabProps) {
  const { log: { entries, errorCount }, palette, showsErrorsOnly, selectedEntry } = state;
  const textWidth = width - PADDING * 2 - TIME_WIDTH - COUNT_WIDTH - 12;
  const rows = useMemo(
    () =>
      entries
        .filter(({ isError }) => isError || !showsErrorsOnly)
        .flatMap((entry): TextRow[] =>
          wrapTextLines(entry.text, textWidth, (part) => estimateTextWidth(part, FONT_SIZE) * WIDTH_RATIO).map((text, i) => ({
            entry,
            text,
            isFirst: i === 0,
          })),
        ),
    [entries, showsErrorsOnly, textWidth],
  );
  const filter = (id: string, label: string, isOn: boolean, onClick: () => void) => (
    <Pill id={id} background={isOn ? palette.filter : 'transparent'} hovered={palette.bar} onClick={onClick}>
      <Text style={{ ...TEXT, color: isOn ? palette.onFilter : palette.secondary }}>{label}</Text>
    </Pill>
  );
  return (
    <Box style={{ width, height }}>
      <Row style={{ height: TOOLS_HEIGHT, flexShrink: 0, alignItems: 'center', gap: 4, padding: { left: 6 } }}>
        {filter('devtools.log.all', `All ${entries.length}`, !showsErrorsOnly, () => state.showErrorsOnly(false))}
        {filter('devtools.log.errors', `Errors ${errorCount}`, showsErrorsOnly, () => state.showErrorsOnly(true))}
      </Row>
      <RowList
        rowCount={rows.length}
        height={height - TOOLS_HEIGHT}
        followsEnd
        scrollbarColor={palette.disabled}
        renderRows={(first, count) =>
          rows.slice(first, first + count).map(({ entry, text, isFirst }, i) => {
            const isSelected = isSameEntry(entry, selectedEntry);
            const repeats = entry.count > 1 ? `${entry.count} times` : '';
            return (
              <ListRow id={`devtools.log.${first + i}`} palette={palette} isSelected={isSelected} onClick={() => state.selectEntry(entry)}>
                <Cell width={TIME_WIDTH} color={palette.muted}>{isFirst ? `${entry.seconds.toFixed(1)} s` : ''}</Cell>
                <Cell color={entry.isError ? palette.error : palette.text}>{text}</Cell>
                <Cell width={COUNT_WIDTH} isRight color={palette.muted}>
                  {isFirst ? (isSelected && state.hasJustCopied ? 'Copied' : repeats) : ''}
                </Cell>
              </ListRow>
            );
          })
        }
      />
    </Box>
  );
}
