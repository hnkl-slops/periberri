import fs from 'node:fs';
import path from 'node:path';
import type { TraceTrack } from '@periberri/hal';

/** Events that are written to the file at once. A long trace has too many for one string. */
const EVENTS_PER_WRITE = 4096;
/** The trace is of one process, and any number does. */
const PROCESS_ID = 1;
const MICROSECONDS_PER_MS = 1000;

/** Writes `tracks` as Trace Event Format, which Perfetto and `chrome://tracing` open, with a row for each thread. */
export function formatTrace(tracks: readonly TraceTrack[], write: (text: string) => void): void {
  let events = tracks.map(({ thread }, i) =>
    JSON.stringify({ name: 'thread_name', ph: 'M', pid: PROCESS_ID, tid: i + 1, args: { name: thread } }),
  );
  write('{"displayTimeUnit":"ms","traceEvents":[\n');
  let separator = '';
  const flush = (): void => {
    if (events.length === 0) return;
    write(separator + events.join(',\n'));
    separator = ',\n';
    events = [];
  };
  for (const [i, { names, ids, starts, durations }] of tracks.entries()) {
    const quotedNames = names.map((name) => JSON.stringify(name));
    for (let span = 0; span < ids.length; span++) {
      const start = (starts[span]! * MICROSECONDS_PER_MS).toFixed(3);
      const duration = (durations[span]! * MICROSECONDS_PER_MS).toFixed(3);
      events.push(
        `{"name":${quotedNames[ids[span]!]},"ph":"X","pid":${PROCESS_ID},"tid":${i + 1},"ts":${start},"dur":${duration}}`,
      );
      if (events.length >= EVENTS_PER_WRITE) flush();
    }
  }
  flush();
  write('\n]}\n');
}

/** Saves `tracks` in a new file in `dir`, and returns its path. */
export function saveTrace(dir: string, tracks: readonly TraceTrack[]): string {
  fs.mkdirSync(dir, { recursive: true });
  // Windows takes no colons in the name of a file.
  const file = path.join(dir, `trace-${new Date().toISOString().replaceAll(':', '-')}.json`);
  const descriptor = fs.openSync(file, 'w');
  try {
    formatTrace(tracks, (text) => fs.writeSync(descriptor, text));
  } finally {
    fs.closeSync(descriptor);
  }
  return file;
}
