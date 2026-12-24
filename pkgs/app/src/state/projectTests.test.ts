import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectTestResult } from '../bridge/tauriBridge.ts';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import { addProjectTextFile } from './projectFiles.ts';
import { collectTestStatuses, runProjectTests, showFailedTestOutput } from './projectTests.ts';
import { createStudioStore, loadProjectIntoStore, updateTextFile } from './studioStore.ts';

function openedStore() {
  const store = createStudioStore();
  loadProjectIntoStore(store, createProjectFromTemplate('blank', 'Tests'));
  for (const path of ['src/a.test.ts', 'src/ui/b.test.tsx']) addProjectTextFile(store, path, '');
  return store;
}

/** Stands in for the desktop app, whose run of the tests ends with `result`. */
function stubDesktop(result: () => ProjectTestResult) {
  const invoke = vi.fn(async (cmd: string, _args?: Record<string, unknown>) =>
    cmd === 'run_project_tests' ? result() : 1,
  );
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  return invoke;
}

afterEach(() => vi.unstubAllGlobals());

describe('test status', () => {
  const passed = { status: 'passed', logId: 'log' } as const;
  const failed = { status: 'failed', logId: 'log' } as const;
  const paths = ['src/main.ts', 'src/a.test.ts', 'src/ui/b.test.tsx', 'docs/note.json'];

  it('of a folder is the worst of the tests in it', () => {
    const statuses = collectTestStatuses(paths, { 'src/a.test.ts': failed, 'src/ui/b.test.tsx': passed }, []);
    expect(Object.fromEntries(statuses)).toEqual({
      '': 'failed',
      src: 'failed',
      'src/a.test.ts': 'failed',
      'src/ui': 'passed',
      'src/ui/b.test.tsx': 'passed',
    });
    expect(collectTestStatuses(paths, { 'src/a.test.ts': passed }, []).get('src')).toBe('untested');
    expect(collectTestStatuses(paths, { 'src/a.test.ts': failed }, ['src/ui/b.test.tsx']).get('src')).toBe('running');
  });
});

describe('running tests', () => {
  it('keeps the result of each file until it is edited, and leads from a failed folder to the output', async () => {
    const store = openedStore();
    const invoke = stubDesktop(() => ({
      ok: false,
      output: 'one failed',
      files: [
        { path: 'src/a.test.ts', passed: true },
        { path: 'src/ui/b.test.tsx', passed: false },
      ],
    }));
    const run = runProjectTests(store, 'src');
    expect(store.runningTests).toEqual(['src/a.test.ts', 'src/ui/b.test.tsx']);
    expect(await runProjectTests(store)).toBeNull();
    await run;
    expect(invoke).toHaveBeenLastCalledWith('run_project_tests', { projectDir: store.project.rootPath, path: 'src' });
    expect(store.runningTests).toBeNull();
    expect(store.testResults['src/a.test.ts']?.status).toBe('passed');

    showFailedTestOutput(store, 'src/ui');
    expect(store.logs.find((entry) => entry.id === store.logToShow)?.message).toBe('one failed');

    updateTextFile(store, 'src/a.test.ts', '// edited');
    expect(Object.keys(store.testResults)).toEqual(['src/ui/b.test.tsx']);
  });

  it('drops the result of a file that was edited while it ran', async () => {
    const store = openedStore();
    stubDesktop(() => {
      updateTextFile(store, 'src/a.test.ts', '// edited');
      return { ok: true, output: '', files: [{ path: 'src/a.test.ts', passed: true }] };
    });
    await runProjectTests(store, 'src/a.test.ts');
    expect(store.testResults).toEqual({});
  });
});
