/**
 * Packs what PeriBerri Studio runs outside its own binary into one archive, so that the installed app
 * works without this repository, Node.js, Perry or Rust on the machine.
 *
 * Writes to `src-tauri/engine/`:
 * - `engine.tar.gz`: `bin/node`, the Studio's scripts, the engine packages, `examples/` and the npm
 *   packages the scripts load, laid out like this repository. On macOS and Windows also `perry/`, the
 *   compiler of native builds, and the libraries it links into games
 * - `engine.sha256`: the hash of the archive, which the app names its unpacked copy after
 *
 * - `THIRD_PARTY_LICENSES.txt`: the notices that have to go along with all of it, which is in the archive too
 *
 * `bin/node` is the Node.js that runs this script, so it matches the OS and CPU of the build machine.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { collectCrateNotices } from './collectCrateNotices.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const outDir = path.join(appDir, 'src-tauri/engine');

/** Packages of the Studio and the website, which no game imports. */
const REACT_PACKAGES = ['app', 'ui', 'website'];

/** The npm packages the scripts and the engine load, and the workspace package that depends on each. */
const NPM_ROOTS = [
  ['vite', 'app'],
  ['@jridgewell/trace-mapping', 'app'],
  ['yoga-layout', 'gui'],
  // Runs the tests of projects, which load the sources of the engine packages and with them these two.
  ['vitest', 'app'],
  ['yaml', 'builder'],
  ['@babel/parser', 'builder'],
];

/** What the app and other scripts start with Node.js. They find files by their own location, so each stays in its place. */
const SCRIPTS = [
  'pkgs/app/scripts/bundleProjectPreview.mjs',
  'pkgs/app/scripts/bundleUiLayers.mjs',
  'pkgs/app/scripts/stageNativeProject.mjs',
  'pkgs/builder/scripts/buildProject.mjs',
];

const ARCH = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
/** What Perry calls the systems that native builds run on. */
const NATIVE_HOSTS = {
  darwin: { target: 'macos', triple: `${ARCH}-apple-darwin` },
  win32: { target: 'windows', triple: `${ARCH}-pc-windows-msvc` },
};

const EXE = process.platform === 'win32' ? '.exe' : '';
// Git for Windows brings a tar of its own, which takes `C:` for the name of another computer.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32/tar.exe') : 'tar';

/** The crates that games link, which `stageNativeProject.mjs` hands to Perry. */
const NATIVE_PACKAGES = ['periberri-wgpu', 'periberri-gui', 'periberri-audio', 'periberri-fetch'];

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

/** Copies the files under `dirs` that Git does not ignore. */
function copySources(stage, dirs) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...dirs], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  for (const file of listed.split('\0').filter(Boolean)) {
    const source = path.join(repoRoot, file);
    if (fs.existsSync(source)) copyFile(source, path.join(stage, file));
  }
}

/** Folder of the package `name` as `fromDir` would load it, or `undefined` when it is not installed. */
function findPackage(name, fromDir) {
  for (let dir = fromDir; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  }
  return undefined;
}

/** Copies npm packages with everything they depend on into one flat `node_modules/`. */
function copyNpmPackages(stage) {
  const copied = new Map();
  const visit = (name, fromDir, optional) => {
    const source = findPackage(name, fromDir);
    if (!source) {
      if (optional) return;
      throw new Error(`${name}, needed by ${fromDir}, is not installed`);
    }
    const known = copied.get(name);
    if (known === source) return;
    if (known) throw new Error(`Two versions of ${name} are needed: ${known} and ${source}`);
    copied.set(name, source);
    fs.cpSync(source, path.join(stage, 'node_modules', name), { recursive: true });
    const { dependencies, optionalDependencies } = JSON.parse(
      fs.readFileSync(path.join(source, 'package.json'), 'utf8'),
    );
    const optionalNames = Object.keys(optionalDependencies ?? {});
    for (const dep of Object.keys(dependencies ?? {})) {
      if (!optionalNames.includes(dep)) visit(dep, source, false);
    }
    for (const dep of optionalNames) visit(dep, source, true);
  };
  for (const [name, pkg] of NPM_ROOTS) visit(name, path.join(repoRoot, 'pkgs', pkg), false);
}

/**
 * Replaces the scripts by copies that hold the `@periberri/*` sources they import. Node.js does not run TypeScript
 * from inside `node_modules/`, and links out of there cannot be unpacked on every Windows machine.
 */
async function bundleScripts(stage) {
  for (const script of SCRIPTS) {
    await build({
      configFile: false,
      root: repoRoot,
      logLevel: 'warn',
      resolve: {
        alias: [{ find: /^@periberri\/([a-z0-9-]+)$/, replacement: path.join(repoRoot, 'pkgs/$1/src/index.ts') }],
      },
      ssr: { noExternal: true },
      build: {
        ssr: path.join(repoRoot, script),
        outDir: path.join(stage, path.dirname(script)),
        emptyOutDir: false,
        target: 'es2024',
        rollupOptions: { output: { entryFileNames: path.basename(script), codeSplitting: false } },
      },
    });
  }
}

/** Compiles the libraries games link, and makes the staged manifests name them instead of the crates. */
function addNativeLibraries(stage, target) {
  for (const name of NATIVE_PACKAGES) {
    const manifestPath = path.join(stage, 'native', name, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const { crate, lib, cargo_features: features, ...linking } = manifest.perry.nativeLibrary.targets[target];
    const crateDir = path.join(repoRoot, 'native', name, crate);
    const args = ['build', '--release', '--manifest-path', path.join(crateDir, 'Cargo.toml')];
    if (features.length > 0) args.push('--features', features.join(','));
    execFileSync('cargo', args, { stdio: 'inherit' });
    fs.copyFileSync(path.join(crateDir, 'target/release', lib), path.join(stage, 'native', name, lib));
    // The other systems go, because their libraries would have to be compiled first.
    manifest.perry.nativeLibrary.targets = { [target]: { prebuilt: `./${lib}`, ...linking } };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }
}

/**
 * Copies the compiler, with the archive behind the global `WebSocket`. Perry otherwise downloads it during the first
 * build of a game that uses it.
 */
function copyPerry(stage, triple) {
  const perry = findPackage('@perryts/perry', appDir);
  const name = `@perryts/perry-${process.platform}-${process.arch}`;
  const compiler = perry && findPackage(name, perry);
  if (!compiler) throw new Error(`${name} is not installed`);
  const target = path.join(stage, 'perry');
  fs.cpSync(compiler, target, { recursive: true });

  execFileSync(path.join(target, `bin/perry${EXE}`), ['target', 'add', '--ext', triple], { stdio: 'inherit' });
  const { version } = JSON.parse(fs.readFileSync(path.join(perry, 'package.json'), 'utf8'));
  // Where Perry keeps the archives it downloads. On Windows no environment variable moves this folder.
  const lib = path.join(os.homedir(), '.perry/ext', version, triple, 'lib');
  const archive = fs.readdirSync(lib).find((file) => file.includes('perry_ext_ws'));
  if (!archive) throw new Error(`Perry ${version} has no archive for WebSocket`);
  copyFile(path.join(lib, archive), path.join(target, 'lib', archive));
}

/** The npm packages and Node.js keep their own licence files. This gathers those of the compiled Rust code. */
function thirdPartyNotices(withNativeBuilds) {
  const parts = [collectCrateNotices(path.join(appDir, 'src-tauri/Cargo.toml'))];
  if (withNativeBuilds) {
    for (const name of NATIVE_PACKAGES) {
      parts.push(collectCrateNotices(path.join(repoRoot, 'native', name, 'perry/Cargo.toml')));
    }
    const { version } = JSON.parse(fs.readFileSync(path.join(findPackage('@perryts/perry', appDir), 'package.json'), 'utf8'));
    const perryNotices = path.join(appDir, `licenses/perry-${version}.txt`);
    if (!fs.existsSync(perryNotices)) {
      throw new Error(`${path.relative(repoRoot, perryNotices)} is missing. See collectCrateNotices.mjs for how to make it.`);
    }
    parts.push(fs.readFileSync(perryNotices, 'utf8'));
    // The licence file of `web-audio-api` leaves out the data in it.
    parts.push(fs.readFileSync(path.join(appDir, 'licenses/ircam-listen-hrtf.txt'), 'utf8'));
  }
  return parts.join(`\n\n${'='.repeat(80)}\n\n`);
}

const sharedLibs = Object.entries(process.config.variables).filter(
  ([name, value]) => name.startsWith('node_shared') && value === true,
);
if (sharedLibs.length > 0) {
  throw new Error(
    `${process.execPath} needs shared libraries that other machines may not have. Use a Node.js build from nodejs.org.`,
  );
}

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'periberri-engine-'));
try {
  const enginePackages = fs
    .readdirSync(path.join(repoRoot, 'pkgs'))
    .filter((name) => !REACT_PACKAGES.includes(name) && fs.existsSync(path.join(repoRoot, 'pkgs', name, 'package.json')));
  copySources(stage, [
    'pkgs/app/package.json',
    'pkgs/app/scripts',
    ...enginePackages.map((name) => `pkgs/${name}`),
    ...NATIVE_PACKAGES.map((name) => `native/${name}`),
    'examples',
  ]);
  copyNpmPackages(stage);
  await bundleScripts(stage);
  copyFile(process.execPath, path.join(stage, `bin/node${EXE}`));
  // Beside `bin/` in most archives of nodejs.org, and beside `node.exe` in those for Windows.
  const nodeLicense = ['../../LICENSE', '../LICENSE']
    .map((file) => path.resolve(process.execPath, file))
    .find((file) => fs.existsSync(file));
  if (!nodeLicense) throw new Error(`${process.execPath} comes without its LICENSE. Use a Node.js build from nodejs.org.`);
  copyFile(nodeLicense, path.join(stage, 'bin/LICENSE.node'));

  const nativeHost = NATIVE_HOSTS[process.platform];
  if (nativeHost) {
    addNativeLibraries(stage, nativeHost.target);
    copyPerry(stage, nativeHost.triple);
  }
  const notices = thirdPartyNotices(nativeHost !== undefined);
  fs.writeFileSync(path.join(stage, 'THIRD_PARTY_LICENSES.txt'), notices);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const archive = path.join(outDir, 'engine.tar.gz');
  // Without COPYFILE_DISABLE, the tar of macOS adds a `._` file for each extended attribute.
  execFileSync(TAR, ['-czf', archive, '-C', stage, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  fs.writeFileSync(path.join(outDir, 'THIRD_PARTY_LICENSES.txt'), notices);
  fs.writeFileSync(
    path.join(outDir, 'engine.sha256'),
    createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
  );
  console.log(`[engine] Wrote ${path.relative(repoRoot, archive)} (${fs.statSync(archive).size} bytes)`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
