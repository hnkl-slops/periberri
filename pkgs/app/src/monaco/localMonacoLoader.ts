import { loader } from '@monaco-editor/react';
import * as monacoNamespace from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import yamlWorker from './yaml.worker.ts?worker';

let initialized = false;

/**
 * Binds `@monaco-editor/react` to the bundled local `monaco-editor` package
 * and Vite Web Workers so PeriBerri Studio works offline inside Tauri v2
 * without CDN fetches or CSP blocks.
 */
export function ensureLocalMonacoLoader(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const globalScope = self as unknown as {
    MonacoEnvironment?: {
      getWorker(_workerId: string, label: string): Worker;
    };
  };

  if (!globalScope.MonacoEnvironment) {
    globalScope.MonacoEnvironment = {
      getWorker(_workerId: string, label: string) {
        if (label === 'json') {
          return new jsonWorker();
        }
        if (label === 'typescript' || label === 'javascript') {
          return new tsWorker();
        }
        if (label === 'yaml') {
          return new yamlWorker();
        }
        return new editorWorker();
      },
    };
  }

  loader.config({ monaco: monacoNamespace });
}
