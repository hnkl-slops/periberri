/** @jsxImportSource @periberri/gui */
import { Box, ScrollView, useState, type GuiChild } from '@periberri/gui';
import { ROW_HEIGHT } from './look.ts';

export interface RowListProps {
  readonly rowCount: number;
  readonly height: number;
  readonly scrollbarColor: string;
  /** Starts at the last row and stays there as rows are added, until it is scrolled up. */
  readonly followsEnd?: boolean;
  /** Renders `count` rows from `first` on. Each is `ROW_HEIGHT` high. */
  readonly renderRows: (first: number, count: number) => GuiChild;
}

/** A scrolling list that lays out only the rows in view, because a table can hold thousands. */
export function RowList({ rowCount, height, scrollbarColor, followsEnd = false, renderRows }: RowListProps) {
  // null is the end of the list, wherever that is.
  const [scrolledTo, setScrolledTo] = useState<number | null>(followsEnd ? null : 0);
  const maxScroll = Math.max(0, rowCount * ROW_HEIGHT - height);
  const scrollY = scrolledTo === null ? maxScroll : Math.min(scrolledTo, maxScroll);
  const first = Math.floor(scrollY / ROW_HEIGHT);
  const count = Math.min(rowCount - first, Math.ceil(height / ROW_HEIGHT) + 1);
  return (
    <ScrollView
      scrollY={scrollY}
      onWheel={(deltaY) => {
        const next = scrollY + deltaY;
        setScrolledTo(followsEnd && next >= maxScroll ? null : Math.max(0, Math.min(maxScroll, next)));
      }}
      style={{ width: '100%', height, scrollbarColor }}
    >
      <Box style={{ height: first * ROW_HEIGHT, flexShrink: 0 }} />
      {renderRows(first, count)}
      <Box style={{ height: (rowCount - first - count) * ROW_HEIGHT, flexShrink: 0 }} />
    </ScrollView>
  );
}
