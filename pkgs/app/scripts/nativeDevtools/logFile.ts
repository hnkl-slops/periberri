import fs from 'node:fs';

/** The most of a log that is read at once. A longer one loses its beginning. */
const MAX_READ_BYTES = 256 * 1024;
const NEWLINE = 10;

/** Follows a log file that another part of the process, or the process that started it, appends to. */
export class LogFile {
  private offset = 0;

  constructor(private readonly path: string) {}

  /** The lines that were completed since the last call. A file that does not exist has none. */
  readNewLines(): string[] {
    if (!fs.existsSync(this.path)) return [];
    const { size } = fs.statSync(this.path);
    if (size <= this.offset) return [];
    this.offset = Math.max(this.offset, size - MAX_READ_BYTES);
    const bytes = new Uint8Array(size - this.offset);
    const file = fs.openSync(this.path, 'r');
    try {
      fs.readSync(file, bytes, 0, bytes.length, this.offset);
    } finally {
      fs.closeSync(file);
    }
    // The rest of an unfinished line may still hold a part of a character, so it waits for the next call.
    const end = bytes.lastIndexOf(NEWLINE);
    if (end < 0) return [];
    this.offset += end + 1;
    return new TextDecoder().decode(bytes.subarray(0, end)).split('\n');
  }
}
