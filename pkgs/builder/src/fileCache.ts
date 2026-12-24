/** Keeps what was read from each file of a project for the next run, so that a run reads only the files that changed. */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface CacheFile<Result> {
  /** Digest of the code that made the results. */
  readonly code: string;
  readonly entries: Readonly<Record<string, { readonly hash: string; readonly result: Result }>>;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Digest of the modules at `files`. In the engine that a Studio carries they are all in one, which is always listed. */
export function hashCode(files: readonly string[]): string {
  return sha256(files.map((file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')).join('\0'));
}

/** Writes a file in one step, so that a reader never sees half of it. */
export function writeWhole(file: string, data: Uint8Array | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, data);
  fs.renameSync(temporary, file);
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    // There is none yet, or something else wrote into the folder. It is made again.
    return null;
  }
}

/** Results have to be plain JSON. */
export class FileCache<Result> {
  private readonly file: string;
  private readonly code: string;
  private readonly before: CacheFile<Result>['entries'];
  private readonly entries: Record<string, { hash: string; result: Result }> = {};
  private isChanged = false;

  /** `codeFiles` are the modules that make the results. Those of another version of them are not used. */
  constructor(file: string, codeFiles: readonly string[]) {
    this.file = file;
    this.code = hashCode(codeFiles);
    const saved = readJson<CacheFile<Result>>(file);
    this.before = saved?.code === this.code ? saved.entries : {};
  }

  /** What `read` returns for `content`, from the last run when the file at `key` had the same content then. */
  get(key: string, content: string, read: () => Result): Result {
    const hash = sha256(content);
    const known = this.entries[key] ?? this.before[key];
    if (known?.hash === hash) {
      this.entries[key] = known;
      return known.result;
    }
    this.isChanged = true;
    const result = read();
    this.entries[key] = { hash, result };
    return result;
  }

  /** Keeps the results that this run asked for. */
  save(): void {
    if (!this.isChanged && Object.keys(this.before).length === Object.keys(this.entries).length) return;
    writeWhole(this.file, JSON.stringify({ code: this.code, entries: this.entries } satisfies CacheFile<Result>));
  }
}
