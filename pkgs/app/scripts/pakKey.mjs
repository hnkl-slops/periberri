/** Lets a released game open the encrypted `.pak` files it ships with. Only releases encrypt, so games know nothing of it. */

import fs from 'node:fs';
import path from 'node:path';
import { PAK_FLAG_ENCRYPTED, PakReader, deriveBuildKey } from '../../asset/src/index.ts';
import { PAK_KEY_ENV } from '../../builder/src/buildProjectDir.ts';
import { MANIFEST_FILE, parseManifestYaml } from '../../builder/src/manifest.ts';

/**
 * Source that sets the key of the `.pak` files in `dist/` before the game starts. Both parts are empty when they are not
 * encrypted. Throws when they were packed with another key than the environment or `periberri.yaml` has now.
 */
export function pakKeyStatements(projectDir) {
  const pakFile = path.join(projectDir, 'dist/boot.pak');
  const none = { imports: '', apply: '' };
  if (!fs.existsSync(pakFile)) return none;
  const pak = fs.readFileSync(pakFile);
  if ((pak.readUInt16LE(6) & PAK_FLAG_ENCRYPTED) === 0) return none;

  const manifest = parseManifestYaml(fs.readFileSync(path.join(projectDir, MANIFEST_FILE), 'utf8'));
  const passphrase = process.env[PAK_KEY_ENV] || manifest.encryption?.keyHex;
  if (!passphrase) throw new Error(`dist/boot.pak is encrypted, but no key was given. Set ${PAK_KEY_ENV}.`);
  const key = deriveBuildKey(passphrase);
  try {
    new PakReader(pak, { key });
  } catch {
    throw new Error('dist/boot.pak was encrypted with another key. Pack the assets again.');
  }
  return {
    imports: "import { setPakKey } from '@periberri/asset';\n",
    apply: `setPakKey(new Uint8Array(${JSON.stringify([...key])}));\n`,
  };
}
