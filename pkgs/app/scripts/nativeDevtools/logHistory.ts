import { LogFile } from './logFile.ts';

const MAX_ENTRIES = 1000;

export interface LogEntry {
  readonly text: string;
  readonly isError: boolean;
  /** When it was first read, in seconds since the game started. */
  readonly seconds: number;
  /** How many times in a row the game wrote it. */
  readonly count: number;
}

/** The files that the output of the game goes to. */
export interface LogPaths {
  readonly stdout: string;
  readonly stderr: string;
}

/** The newest output of the game. The order of the two files is only as exact as `update` is called often. */
export class LogHistory {
  /** Another array after each `update` that found lines. */
  entries: readonly LogEntry[] = [];
  errorCount = 0;
  private readonly stdout: LogFile;
  private readonly stderr: LogFile;

  constructor({ stdout, stderr }: LogPaths) {
    this.stdout = new LogFile(stdout);
    this.stderr = new LogFile(stderr);
  }

  update(): void {
    const stdout = this.stdout.readNewLines();
    const stderr = this.stderr.readNewLines();
    if (stdout.length === 0 && stderr.length === 0) return;
    const seconds = performance.now() / 1000;
    const entries = [...this.entries];
    const add = (text: string, isError: boolean): void => {
      const last = entries.at(-1);
      if (last && last.text === text && last.isError === isError) {
        entries[entries.length - 1] = { text, isError, seconds: last.seconds, count: last.count + 1 };
      } else {
        entries.push({ text, isError, seconds, count: 1 });
      }
    };
    for (const text of stdout) add(text, false);
    for (const text of stderr) add(text, true);
    this.entries = entries.slice(-MAX_ENTRIES);
    this.errorCount = this.entries.filter(({ isError }) => isError).length;
  }
}
