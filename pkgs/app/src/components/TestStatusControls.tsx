import { Circle, CircleCheck, CircleX, LoaderCircle, Play } from 'lucide-react';
import { useMemo } from 'react';
import { useSnapshot } from 'valtio';
import { IconButton } from './IconButton.tsx';
import { toast } from './Toast.tsx';
import {
  collectTestStatuses,
  runProjectTests,
  showFailedTestOutput,
  type TestStatus,
} from '../state/projectTests.ts';
import { studioStore } from '../state/studioStore.ts';
import { translateStatic, useTranslation } from '../locales/index.ts';

/** The test status of the open project by path, for the files and folders that have one. */
export function useTestStatuses(): ReadonlyMap<string, TestStatus> {
  const { project, testResults, runningTests } = useSnapshot(studioStore);
  return useMemo(
    () => collectTestStatuses(Object.keys(project.files), testResults, runningTests ?? []),
    [project.files, testResults, runningTests],
  );
}

/** Runs the tests at `path`, a file, a folder, or `''` for the whole project, and tells how it went. */
export async function runTestsAndNotify(path = ''): Promise<void> {
  const result = await runProjectTests(studioStore, path);
  if (!result) return;
  toast({
    variant: result.ok ? 'success' : 'error',
    title: translateStatic(result.ok ? 'workspace.testsPassed' : 'workspace.testsFailed'),
    description: translateStatic('workspace.testOutputInConsole'),
  });
}

/** The mark of a test file or a folder with tests. A failure is a button that shows the output of the run. */
export function TestStatusMark({ path, status }: { path: string; status: TestStatus | undefined }) {
  const t = useTranslation();
  if (!status) return null;
  if (status === 'failed') {
    return (
      <button
        type="button"
        aria-label={t('tests.showFailure')}
        title={t('tests.showFailure')}
        onClick={(e) => {
          e.stopPropagation();
          showFailedTestOutput(studioStore, path);
        }}
        className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-studio-danger hover:bg-studio-danger/12"
      >
        <CircleX className="size-3.5" />
      </button>
    );
  }
  const label = t(`tests.${status}`);
  return (
    <span role="img" aria-label={label} title={label} className="flex size-5 shrink-0 items-center justify-center">
      {status === 'running' && <LoaderCircle className="size-3.5 animate-spin text-studio-muted" />}
      {status === 'passed' && <CircleCheck className="size-3.5 text-studio-success" />}
      {status === 'untested' && <Circle className="size-3.5 text-studio-muted" />}
    </span>
  );
}

/** Runs the tests of a file or folder. Nothing for a path without tests. */
export function RunTestsButton({ path, status }: { path: string; status: TestStatus | undefined }) {
  const t = useTranslation();
  const { runningTests } = useSnapshot(studioStore);
  if (!status) return null;
  return (
    <IconButton
      size="xs"
      label={t('workspace.runTests')}
      disabled={runningTests !== null}
      onClick={() => void runTestsAndNotify(path)}
    >
      <Play />
    </IconButton>
  );
}
