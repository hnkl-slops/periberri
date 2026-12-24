/**
 * Which files of a folder Studio reads as a project outside the desktop app. `is_skipped_folder` and
 * `read_project_text` in the desktop backend decide the same there.
 */

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'target', '.git', '.periberri', '.periberri-studio']);
/** Files that tools write, and that are too long to be edited. */
const SKIPPED_FILES = new Set(['package-lock.json', 'tsconfig.tsbuildinfo']);
/** The names a save and a copy write a file under first. */
const UNFINISHED_FILES = /^\..*\.(?:tmp|copying)$/;
/** Formats that a project is made of. One of these that cannot be read is a problem to tell. */
const PROJECT_FORMATS = /\.(?:json|yaml|pbtalk|ts|tsx|ftl)$/;
/** Formats that are never text, so that large files are not read to find out. */
const BINARY_FORMATS =
  /\.(?:png|jpe?g|webp|gif|icns|ico|psd|ptex|wav|mp3|ogg|m4a|flac|mp4|mov|webm|glb|vrm|vrma|fbx|blend|ttf|otf|ttc|woff2?|wasm|pak|zip|gz|pdf)$/i;
/** The length in bytes from which a file of another format is not read as text. */
const MAX_TEXT_BYTES = 1024 * 1024;

/** Whether a project leaves out the folder called `name`: tools and builds fill it. */
export function isSkippedFolder(name: string): boolean {
  return SKIPPED_FOLDERS.has(name);
}

/**
 * The text in the file called `name`, or `null` for a file that is not edited as text. Throws when a file of the
 * project's own formats is not text. `readBytes` is not called for a file that its name or its `size` rules out.
 */
export function readProjectText(name: string, size: number, readBytes: () => Uint8Array): string | null {
  if (SKIPPED_FILES.has(name) || UNFINISHED_FILES.test(name) || BINARY_FORMATS.test(name)) return null;
  const mustBeText = PROJECT_FORMATS.test(name);
  if (!mustBeText && size > MAX_TEXT_BYTES) return null;
  const bytes = readBytes();
  if (!mustBeText && bytes.includes(0)) return null;
  try {
    // A byte order mark stays, so that the text is what the file holds.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (mustBeText) throw error;
    return null;
  }
}
