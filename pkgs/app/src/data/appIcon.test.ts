import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { searchOptions } from '../utils/searchOptions.ts';
import { findAppIconNotices, listAppIconPaths, NO_APP_ICON } from './appIcon.ts';

const FILES = ['art/App.icns', 'icon.png'].map((file) => ({ path: file, url: `/${file}?icon` }));

describe('listAppIconPaths', () => {
  it('offers no icon first, then the files', () => {
    expect(listAppIconPaths(FILES, NO_APP_ICON)).toEqual([NO_APP_ICON, 'art/App.icns', 'icon.png']);
    expect(listAppIconPaths(FILES, 'icon.png')).toEqual([NO_APP_ICON, 'art/App.icns', 'icon.png']);
  });

  it('keeps an icon that is not among the files', () => {
    expect(listAppIconPaths(FILES, 'old.png')).toEqual([NO_APP_ICON, 'old.png', 'art/App.icns', 'icon.png']);
    expect(listAppIconPaths([], 'old.png')).toEqual([NO_APP_ICON, 'old.png']);
  });

  it('can be searched by a part of the path', () => {
    const options = listAppIconPaths(FILES, NO_APP_ICON).map((file) => ({ value: file, label: file || 'Not set' }));
    expect(searchOptions(options, 'ICNS').map((option) => option.value)).toEqual(['art/App.icns']);
  });
});

describe('findAppIconNotices', () => {
  it('tells a missing icon from files that cannot be read or are not listed yet', () => {
    expect(findAppIconNotices(undefined, 'old.png')).toEqual([]);
    expect(findAppIconNotices(null, 'old.png')).toEqual(['unreadable']);
    expect(findAppIconNotices({ files: FILES, missingPath: 'old.png' }, 'old.png')).toEqual(['missing']);
    expect(findAppIconNotices({ files: FILES, missingPath: 'old.png' }, 'icon.png')).toEqual([]);
    expect(findAppIconNotices({ files: FILES, missingPath: null }, '/elsewhere/icon.png')).toEqual([]);
  });

  it('says so when there is nothing to choose', () => {
    expect(findAppIconNotices({ files: [], missingPath: null }, NO_APP_ICON)).toEqual(['noCandidates']);
    expect(findAppIconNotices({ files: [], missingPath: 'old.png' }, 'old.png')).toEqual(['missing', 'noCandidates']);
  });
});

describe('listProjectIcons of the Studio server', () => {
  let projectDir = '';
  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), 'periberri-icons-'));
  });
  afterEach(() => rmSync(projectDir, { recursive: true }));

  it('finds icons anywhere in the project, except in the folders that tools fill', async () => {
    const files = [
      'icon.png', 'art/App.ICNS', 'assets/logo.PNG', 'art/._App.png', 'art/photo.jpg', 'periberri.yaml',
      'node_modules/dep/icon.png', 'dist/icon.png', '.periberri/icon.png', 'art/target/icon.png',
    ];
    for (const file of files) {
      mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
      writeFileSync(path.join(projectDir, file), '');
    }
    const iconsUrl = new URL('../../scripts/projectIcons.mjs', import.meta.url).href;
    const { listProjectIcons } = (await import(iconsUrl)) as {
      listProjectIcons: (dir: string, current: string) => { files: string[]; current_exists: boolean } | null;
    };

    expect(listProjectIcons(projectDir, 'dist/icon.png')).toEqual({
      files: ['art/App.ICNS', 'assets/logo.PNG', 'icon.png'],
      current_exists: true,
    });
    expect(listProjectIcons(projectDir, 'old.png')?.current_exists).toBe(false);
    expect(listProjectIcons(path.join(projectDir, 'missing'), '')).toBeNull();
  });
});
