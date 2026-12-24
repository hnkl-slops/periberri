/** Running the project's tests, and what the last run of each test file told. */

import { runProjectTestsOnDisk, type ProjectTestResult } from '../bridge/tauriBridge.ts';
import { appendLog, describeSaveResult, saveAllDirtyFiles, type StudioState } from './studioStore.ts';

/** `untested` also stands for a test file that was edited since it ran. */
export type TestStatus = 'running' | 'failed' | 'untested' | 'passed';

export interface TestFileResult {
  readonly status: 'passed' | 'failed';
  /** The Console entry that holds the output of the run. */
  readonly logId: string;
}

/** The status a folder takes from the tests in it is the first of these that one of them has. */
const STATUS_ORDER: readonly TestStatus[] = ['running', 'failed', 'untested', 'passed'];

/** The test files at `path`, which is a file, a folder, or `''` for the whole project. */
function testFilesAt(filePaths: readonly string[], path: string): string[] {
  return filePaths.filter(
    (file) => /\.test\.tsx?$/.test(file) && (path === '' || file === path || file.startsWith(`${path}/`)),
  );
}

/** The status of each test file and of every folder above one. The project's root is `''`. */
export function collectTestStatuses(
  filePaths: readonly string[],
  results: Readonly<Record<string, TestFileResult>>,
  running: readonly string[],
): Map<string, TestStatus> {
  const statuses = new Map<string, TestStatus>();
  for (const file of testFilesAt(filePaths, '')) {
    const status = running.includes(file) ? 'running' : (results[file]?.status ?? 'untested');
    const segments = file.split('/');
    for (let depth = 0; depth <= segments.length; depth++) {
      const path = segments.slice(0, depth).join('/');
      const known = statuses.get(path);
      if (!known || STATUS_ORDER.indexOf(status) < STATUS_ORDER.indexOf(known)) statuses.set(path, status);
    }
  }
  return statuses;
}

/**
 * Saves the project, runs the tests at `path`, and puts what they printed into the Console as one entry. `path` is a
 * file, a folder, or `''` for the whole project. Returns `null` when tests are running already.
 */
export async function runProjectTests(state: StudioState, path = ''): Promise<ProjectTestResult | null> {
  if (state.runningTests !== null) return null;
  const { id, rootPath, files } = state.project;
  const running = testFilesAt(Object.keys(files), path);
  state.runningTests = running;
  try {
    const saved = await saveAllDirtyFiles(state);
    const sources = new Map(running.map((file) => [file, files[file]?.content]));
    const result =
      saved.failed > 0
        ? { ok: false, output: describeSaveResult(saved), files: [] }
        : await runProjectTestsOnDisk(rootPath, path);
    const logId = appendLog(state, 'Test', result.ok ? 'success' : 'error', result.output.trim());
    if (state.project.id !== id) return result;
    // A file the run did not report, as when Vitest could not start, has no result any more.
    for (const file of running) delete state.testResults[file];
    for (const { path: file, passed } of result.files) {
      // Edited while the tests ran, so the result is about an older text.
      if (sources.has(file) && sources.get(file) !== state.project.files[file]?.content) continue;
      state.testResults[file] = { status: passed ? 'passed' : 'failed', logId };
    }
    return result;
  } finally {
    state.runningTests = null;
  }
}

/** Shows the output of the run in which a test at `path`, a file or a folder, failed. */
export function showFailedTestOutput(state: StudioState, path: string): void {
  const failed = testFilesAt(Object.keys(state.project.files), path).find(
    (file) => state.testResults[file]?.status === 'failed',
  );
  if (!failed) return;
  state.logToShow = state.testResults[failed]!.logId;
  state.activeMode = 'workspace';
}
