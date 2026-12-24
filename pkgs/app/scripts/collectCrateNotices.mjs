/**
 * Gathers the licence texts of Rust crates, which have to go along with the binaries they are compiled into.
 *
 * CLI: `node collectCrateNotices.mjs <Cargo.toml> <crate>...` prints the texts of the named crates of that workspace and
 * of everything they link. `licenses/perry-<version>.txt` is its output for the source of that Perry release:
 * `perry perry-runtime perry-stdlib perry-ext-ws perry-wasm-host perry-ui-macos perry-ui-windows`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOTICE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicen[cs]e)/i;

function noticeTexts(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && NOTICE_FILE.test(entry.name))
    .map((entry) => fs.readFileSync(path.join(dir, entry.name), 'utf8').replace(/\r\n/g, '\n').trim());
}

/** Returns the texts for `crates` of the workspace of `manifestPath`, or for its root package without them. */
export function collectCrateNotices(manifestPath, crates) {
  const metadata = JSON.parse(
    execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifestPath], {
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    }),
  );
  const packages = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const pending = crates
    ? crates.map((name) => {
        const found = metadata.packages.find((pkg) => pkg.name === name && metadata.workspace_members.includes(pkg.id));
        if (!found) throw new Error(`${manifestPath} has no crate ${name}`);
        return found.id;
      })
    : [metadata.resolve.root];

  const linked = new Set();
  for (let id = pending.pop(); id; id = pending.pop()) {
    if (linked.has(id)) continue;
    linked.add(id);
    for (const { pkg, dep_kinds: kinds } of nodes.get(id).deps) {
      if (kinds.some(({ kind }) => kind === null)) pending.push(pkg);
    }
  }

  /** Crates by the text they share, because hundreds of them have the same one. */
  const cratesByText = new Map();
  for (const id of linked) {
    const pkg = packages.get(id);
    if (!pkg.source) continue;
    const label = `${pkg.name} ${pkg.version} (${pkg.license ?? pkg.license_file})${pkg.repository ? ` ${pkg.repository}` : ''}`;
    const texts = noticeTexts(path.dirname(pkg.manifest_path));
    for (const text of texts.length > 0 ? texts : ['The crate has no licence file of its own.']) {
      cratesByText.set(text, [...(cratesByText.get(text) ?? []), label]);
    }
  }
  return [...cratesByText].map(([text, labels]) => `${labels.sort().join('\n')}\n\n${text}`).join(`\n\n${'-'.repeat(80)}\n\n`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [manifestPath, ...crates] = process.argv.slice(2);
  process.stdout.write(`${collectCrateNotices(manifestPath, crates.length > 0 ? crates : undefined)}\n`);
}
