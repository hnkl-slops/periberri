/** Keeps the parts of a page on disk with the files each was made from, so that a build bundles only the parts that changed. */

import { createHash } from 'node:crypto';
import { readJson, writeWhole } from '../../builder/src/fileCache.ts';

/** `null` stands for a file that does not exist. */
const hashContent = (content) => (content === undefined ? null : createHash('sha256').update(content).digest('hex'));

/**
 * Collects the files that a bundle is made from. Note a file before it is read: when it changes in between, the noted
 * hash is the older one, and the next build bundles again.
 */
export class BundleInputs {
  hashes = {};
  /** False when the bundle also depends on something that cannot be noted. */
  isComplete = true;

  /** `readFile` returns the content of an absolute path, or undefined for a file that does not exist. */
  constructor(readFile) {
    this.readFile = readFile;
  }

  note(file) {
    this.hashes[file] ??= hashContent(this.readFile(file));
  }

  /** Takes over the inputs of a bundle that this one contains. */
  include({ hashes, isComplete }) {
    Object.assign(this.hashes, hashes);
    this.isComplete &&= isComplete;
  }
}

/**
 * Returns what `bundle` made the last time, while `key` and the files it was made from are the same, and calls it
 * otherwise. It gets the `BundleInputs` to fill, and returns plain JSON. `file` is where the result is kept, or null to
 * keep nothing.
 */
export async function reuseBundle({ file, key, readFile }, bundle) {
  const saved = file === null ? null : readJson(file);
  if (saved?.key === key && Object.entries(saved.hashes).every(([input, hash]) => hashContent(readFile(input)) === hash)) {
    return { result: saved.result, inputs: { hashes: saved.hashes, isComplete: true } };
  }
  const inputs = new BundleInputs(readFile);
  const result = await bundle(inputs);
  if (file !== null && inputs.isComplete) writeWhole(file, JSON.stringify({ key, hashes: inputs.hashes, result }));
  return { result, inputs };
}
