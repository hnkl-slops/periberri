/**
 * The web view's origin private file system, which outlives a reload. Projects made in the browser live there as
 * folders and files, and so do copies of unsaved edits.
 */

import { createOPFS, type OPFSFacade } from 'opfs-worker/sync';
import { isSkippedFolder } from '../data/projectFileRules.ts';

let privateFiles: OPFSFacade | null = null;

/**
 * The browser's origin private file system, or `null` where there is none, as in tests. opfs-worker reaches it from
 * a dedicated worker, where files are written through sync access handles. That works in browsers whose main
 * thread cannot write to it.
 */
function privateFileSystem(): OPFSFacade | null {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory || typeof Worker === 'undefined') return null;
  privateFiles ??= createOPFS({ hashAlgorithm: null });
  return privateFiles;
}

/** The OPFS path of `path` inside the project at `rootPath`. */
function pathIn(rootPath: string, path = ''): string {
  return `/${[...rootPath.split('/'), ...path.split('/')].filter(Boolean).join('/')}`;
}

async function writeTextFile(fs: OPFSFacade, path: string, content: string): Promise<void> {
  await fs.mkdir(path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true });
  await fs.writeFile(path, content, { encoding: 'utf-8' });
}

async function collectTextFiles(
  fs: OPFSFacade,
  folder: string,
  prefix: string,
  out: { path: string; content: string }[],
): Promise<void> {
  for (const entry of await fs.readDir(folder)) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory) {
      if (!isSkippedFolder(entry.name)) await collectTextFiles(fs, `${folder}/${entry.name}`, `${path}/`, out);
      continue;
    }
    out.push({ path, content: await fs.readFile(`${folder}/${entry.name}`, 'utf-8') });
  }
}

/** The text of the file at `path` in the private file system, or `null` when there is none. */
export async function readPrivateFile(path: string): Promise<string | null> {
  const fs = privateFileSystem();
  if (!fs || !(await fs.exists(path))) return null;
  return fs.readFile(path, 'utf-8');
}

/** Writes the file at `path` in the private file system, making its folders. Does nothing where there is none. */
export async function writePrivateFile(path: string, content: string): Promise<void> {
  const fs = privateFileSystem();
  if (fs) await writeTextFile(fs, path, content);
}

/** Removes the file at `path` from the private file system, if it is there. */
export async function removePrivateFile(path: string): Promise<void> {
  await privateFileSystem()?.remove(path, { force: true });
}

/** The root paths of the projects this browser keeps under `projectsRoot`. Each is a folder with a `periberri.yaml`. */
export async function listBrowserProjects(projectsRoot: string): Promise<string[]> {
  const fs = privateFileSystem();
  if (!fs || !(await fs.exists(pathIn(projectsRoot)))) return [];
  const rootPaths: string[] = [];
  for (const entry of await fs.readDir(pathIn(projectsRoot))) {
    const rootPath = `${projectsRoot.replace(/\/$/, '')}/${entry.name}`;
    if (entry.isDirectory && (await fs.exists(pathIn(rootPath, 'periberri.yaml')))) rootPaths.push(rootPath);
  }
  return rootPaths.toSorted();
}

/**
 * Writes a new project's files into this browser at `rootPath`, as folders and files. Returns `false` when the
 * browser has no private file system to keep them in.
 */
export async function writeBrowserProject(
  rootPath: string,
  files: readonly { path: string; content: string }[],
): Promise<boolean> {
  const fs = privateFileSystem();
  if (!fs) return false;
  await fs.mkdir(pathIn(rootPath), { recursive: true });
  for (const file of files) await writeTextFile(fs, pathIn(rootPath, file.path), file.content);
  return true;
}

/** Whether this browser keeps a project at `rootPath`. */
export async function hasBrowserProject(rootPath: string): Promise<boolean> {
  const fs = privateFileSystem();
  return fs !== null && (await fs.exists(pathIn(rootPath)));
}

/** The text files of the project this browser keeps at `rootPath`, or `null` when it keeps none there. */
export async function readBrowserProject(rootPath: string): Promise<{ path: string; content: string }[] | null> {
  const fs = privateFileSystem();
  if (!fs || !(await fs.exists(pathIn(rootPath)))) return null;
  const files: { path: string; content: string }[] = [];
  await collectTextFiles(fs, pathIn(rootPath), '', files);
  return files.toSorted((a, b) => a.path.localeCompare(b.path));
}

/** Writes one file of a project kept in this browser. Returns `false` when this browser keeps no project there. */
export async function writeBrowserProjectFile(rootPath: string, path: string, content: string): Promise<boolean> {
  const fs = privateFileSystem();
  if (!fs || !(await fs.exists(pathIn(rootPath)))) return false;
  await writeTextFile(fs, pathIn(rootPath, path), content);
  return true;
}

/** Removes the folders above `path` that are left empty, up to the project folder at `rootPath`. */
async function removeEmptyFoldersAbove(fs: OPFSFacade, rootPath: string, path: string): Promise<void> {
  const root = pathIn(rootPath);
  for (let folder = path.slice(0, path.lastIndexOf('/')); folder.length > root.length; ) {
    if ((await fs.readDir(folder)).length > 0) return;
    await fs.remove(folder);
    folder = folder.slice(0, folder.lastIndexOf('/'));
  }
}

/**
 * Moves a file or folder of a project kept in this browser. A source that is not stored is left alone: it exists only
 * in the editor until it is saved.
 */
export async function renameBrowserProjectPath(rootPath: string, from: string, to: string): Promise<void> {
  const fs = privateFileSystem();
  const source = pathIn(rootPath, from);
  if (!fs || !(await fs.exists(source))) return;
  const target = pathIn(rootPath, to);
  await fs.mkdir(target.slice(0, target.lastIndexOf('/')), { recursive: true });
  await fs.rename(source, target);
  await removeEmptyFoldersAbove(fs, rootPath, source);
}

/** Removes one file of a project kept in this browser, and the folders it leaves empty. */
export async function deleteBrowserProjectFile(rootPath: string, path: string): Promise<void> {
  const fs = privateFileSystem();
  const file = pathIn(rootPath, path);
  if (!fs || !(await fs.exists(file))) return;
  await fs.remove(file);
  await removeEmptyFoldersAbove(fs, rootPath, file);
}
