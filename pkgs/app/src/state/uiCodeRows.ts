/** The rows of the scene tree for elements that only code makes, which are named by the rows above and their place. */

const PREFIX = 'code:';
const SEPARATOR = ' > ';

/** The ID of the row under `parentId` for what is written at `place`, as `file:line:column`. */
export function codeTreeId(parentId: string, place: string): string {
  return `${parentId.startsWith(PREFIX) ? parentId : `${PREFIX}${parentId}`}${SEPARATOR}${place}`;
}

/** Where the code of a row is, or `null` for the ID of another row. */
export function parseCodeTreeId(treeId: string): { path: string; line: number; column: number } | null {
  if (!treeId.startsWith(PREFIX)) return null;
  const [, path, line, column] = /^(.*):(\d+):(\d+)$/.exec(treeId.split(SEPARATOR).at(-1)!)!;
  return { path: path!, line: Number(line), column: Number(column) };
}
