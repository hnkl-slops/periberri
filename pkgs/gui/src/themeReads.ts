/**
 * Records which values of a theme the components on the screen read, so that Studio offers only those that change
 * something in the running game.
 */

let recording = false;
/** The value that a component read, and the endings of the files it may name when it is the path of a file. */
interface ThemeRead {
  readonly value: unknown;
  readonly formats?: readonly string[];
}

const reads = new Map<string, ThemeRead>();

export function startRecordingThemeReads(): void {
  recording = true;
}

/** The values read so far, by their path in `ui/theme.yaml`, such as `tokens.accentColor`. */
export function listThemeReads(): ({ readonly path: string } & ThemeRead)[] {
  return [...reads].map(([path, read]) => ({ path, ...read }));
}

/**
 * Returns `theme`, or a copy that records each value it is asked for under `path` while Studio is watching. `files` gives
 * the endings of the files that a value may name, by the path of the value. Studio lets the user choose among those.
 */
export function recordThemeReads<T extends object>(
  path: string,
  theme: T,
  files: Readonly<Record<string, readonly string[]>> = {},
): T {
  if (!recording) return theme;
  const watched = {};
  for (const [key, value] of Object.entries(theme)) {
    const at = `${path}.${key}`;
    const isGroup = typeof value === 'object' && value !== null && !Array.isArray(value);
    const group = isGroup ? recordThemeReads(at, value, files) : undefined;
    Object.defineProperty(watched, key, {
      enumerable: true,
      get: () => {
        if (group) return group;
        reads.set(at, { value, formats: files[at] });
        return value;
      },
    });
  }
  return watched as T;
}
