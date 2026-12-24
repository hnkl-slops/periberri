/** @jsxImportSource @periberri/gui */
import { Box, Row, VectorGraphic, type GuiChild } from '@periberri/gui';
import { Cell, ListRow } from './controls.tsx';
import { formatValue } from './formatValue.ts';
import type { TabProps } from './FrameTab.tsx';
import type { Palette } from './look.ts';
import type { PanelState } from './panelState.ts';
import { RowList } from './RowList.tsx';
import { findTable, listWorldParts, readField, readValues, type FieldPath } from './worldModel.ts';

const PART_WIDTH = 216;
const ENTITY_WIDTH = 216;
const HEADING_HEIGHT = 28;
const LIST_TOP = HEADING_HEIGHT + 5;
const MIN_FIELD_WIDTH = 230;
const STAR = 12;
const STAR_POINTS: readonly (readonly [number, number])[] = Array.from({ length: 10 }, (_, i) => {
  const angle = (i * Math.PI) / 5 - Math.PI / 2;
  const reach = i % 2 === 0 ? 5.5 : 2.4;
  return [6 + Math.cos(angle) * reach, 6.3 + Math.sin(angle) * reach] as const;
});

interface LevelProps {
  readonly palette: Palette;
  readonly width: number;
  readonly height: number;
  readonly background: string;
  readonly heading: string;
  readonly detail: string;
  readonly isLast?: boolean;
  readonly children: GuiChild;
}

/** One of the levels from a table over its rows to the fields of a row, side by side. */
function Level({ palette, width, height, background, heading, detail, isLast = false, children }: LevelProps) {
  return (
    <Box style={{ width, height, flexShrink: 0, direction: 'column', backgroundColor: background }}>
      <Row style={{ height: HEADING_HEIGHT, flexShrink: 0, alignItems: 'center', padding: { left: 16, right: 16 } }}>
        <Cell color={palette.heading} weight={500}>{heading}</Cell>
        <Cell width={70} isRight color={palette.muted}>{detail}</Cell>
      </Row>
      <Box style={{ width, height: 1, flexShrink: 0, margin: { bottom: 4 }, backgroundColor: palette.rule }} />
      {children}
      {!isLast && <Box style={{ position: 'absolute', right: 0, top: 0, width: 1, height, backgroundColor: palette.rule }} />}
    </Box>
  );
}

function FieldCell({ state, path, value }: { readonly state: PanelState; readonly path: FieldPath; readonly value: unknown }) {
  const { palette } = state;
  const text = formatValue(value);
  const isPinned = state.isPinned(path);
  const id = `devtools.field.${path.field}`;
  return (
    <ListRow id={id} palette={palette} isSelected={state.field === path.field} onClick={() => state.selectField(path.field)}>
      <Cell color={palette.muted}>{path.field}</Cell>
      <Cell isRight color={state.changes.isRecent(path, text, performance.now()) ? palette.changed : palette.text}>{text}</Cell>
      <Box id={`${id}.pin`} onClick={() => state.togglePin(path)} style={{ width: STAR, height: STAR, flexShrink: 0, margin: { left: 8 } }}>
        <VectorGraphic
          width={STAR}
          height={STAR}
          shapes={[
            {
              kind: 'polygon',
              points: STAR_POINTS,
              closed: true,
              strokeColor: isPinned ? palette.star : palette.disabled,
              strokeWidth: 1,
              ...(isPinned ? { fillColor: palette.star } : {}),
            },
          ]}
        />
      </Box>
    </ListRow>
  );
}

function Fields({ state, width, height }: TabProps) {
  const { game, palette, part, entity } = state;
  const table = part === null ? undefined : findTable(game.store, part);
  const values = part === null || (table && entity === null) ? null : readValues(game.store, part, entity);
  const names = values ? Object.keys(values) : [];
  const columns = Math.max(1, Math.min(Math.floor(width / MIN_FIELD_WIDTH), Math.ceil((names.length * 20) / (height - LIST_TOP))));
  const rowCount = Math.ceil(names.length / columns);
  const describe = (): string => {
    if (part === null) return 'Choose a table';
    if (!table) return part;
    if (entity === null) return 'Choose a row';
    return values ? `${part} #${entity}` : `${part} #${entity} is gone`;
  };
  return (
    <Level
      palette={palette}
      width={width}
      height={height}
      background={palette.canvas}
      heading={describe()}
      detail={values ? `${names.length} ${names.length === 1 ? 'field' : 'fields'}` : ''}
      isLast
    >
      <RowList
        key={`${part} ${entity}`}
        rowCount={rowCount}
        height={height - LIST_TOP}
        scrollbarColor={palette.disabled}
        renderRows={(first, count) =>
          Array.from({ length: count }, (_, i) => (
            <Row style={{ height: 20, flexShrink: 0 }}>
              {Array.from({ length: columns }, (_, column) => {
                const field = names[first + i + column * rowCount];
                return (
                  <Box style={{ width: width / columns, flexShrink: 0, direction: 'column' }}>
                    {field !== undefined && <FieldCell state={state} path={{ part: part!, entity, field }} value={values![field]} />}
                  </Box>
                );
              })}
            </Row>
          ))
        }
      />
    </Level>
  );
}

/** The state of the game: its tables, the rows of one, and the fields of one row. */
export function WorldTab({ state, width, height }: TabProps) {
  const { game, palette, part, entity, field } = state;
  const parts = listWorldParts(game.store);
  const table = part === null ? undefined : findTable(game.store, part);
  const listHeight = height - LIST_TOP;
  return (
    <Row style={{ width, height }}>
      <Level palette={palette} width={PART_WIDTH} height={height} background={palette.bar} heading="Tables" detail="">
        <RowList
          rowCount={parts.length}
          height={listHeight}
          scrollbarColor={palette.disabled}
          renderRows={(first, count) =>
            parts.slice(first, first + count).map(({ name, rowCount }) => (
              <ListRow id={`devtools.part.${name}`} palette={palette} isSelected={name === part} onClick={() => state.selectPart(name)}>
                <Cell color={palette.text}>{name}</Cell>
                <Cell width={48} isRight color={palette.muted}>{rowCount === null ? '' : String(rowCount)}</Cell>
              </ListRow>
            ))
          }
        />
      </Level>
      {table && (
        <Level
          palette={palette}
          width={ENTITY_WIDTH}
          height={height}
          background={palette.middle}
          heading={table.def.name}
          detail={`${table.count} ${table.count === 1 ? 'row' : 'rows'}`}
        >
          <RowList
            key={table.def.name}
            rowCount={table.count}
            height={listHeight}
            scrollbarColor={palette.disabled}
            renderRows={(first, count) =>
              Array.from({ length: count }, (_, i) => {
                const row = table.entities[first + i]!;
                return (
                  <ListRow id={`devtools.row.${row}`} palette={palette} isSelected={row === entity} onClick={() => state.selectEntity(row)}>
                    <Cell width={56} color={palette.text}>{`#${row}`}</Cell>
                    <Cell isRight color={palette.muted}>
                      {field === null ? '' : `${field} ${readField(game.store, { part: table.def.name, entity: row, field }) ?? ''}`}
                    </Cell>
                  </ListRow>
                );
              })
            }
          />
        </Level>
      )}
      <Fields state={state} width={width - PART_WIDTH - (table ? ENTITY_WIDTH : 0)} height={height} />
    </Row>
  );
}
