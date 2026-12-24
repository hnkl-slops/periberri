import { DIALOGUE_SCENES_FILE, generateDialogueScenesDts } from '@periberri/builder';
import type { Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';
import type { ProjectTextFile } from '../types/project.ts';

export interface MonacoExtraLibEntry {
  readonly filePath: string;
  readonly content: string;
}

const EXCLUDED_WORKSPACE_PKGS = new Set(['app', 'ui', 'website']);

const RAW_WORKSPACE_SOURCES = import.meta.glob('../../../*/src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const AMBIENT_WEBGPU_DTS = `// Minimal ambient fallbacks for Monaco TS worker (browser WebGPU + Node/Native HAL types)
declare global {
  interface GPUDevice {
    readonly queue: any;
    createBuffer(descriptor: any): any;
    createTexture(descriptor: any): any;
    createShaderModule(descriptor: any): any;
    createRenderPipeline(descriptor: any): any;
    createComputePipeline(descriptor: any): any;
    createBindGroupLayout(descriptor: any): any;
    createBindGroup(descriptor: any): any;
    createPipelineLayout(descriptor: any): any;
    createSampler(descriptor?: any): any;
    createCommandEncoder(descriptor?: any): any;
    destroy(): void;
  }
  interface GPUTexture {
    readonly width: number;
    readonly height: number;
    createView(descriptor?: any): any;
    destroy(): void;
  }
  interface GPUBuffer {
    readonly size: number;
    destroy(): void;
  }
  interface GPUCanvasContext {
    configure(config: any): void;
    getCurrentTexture(): GPUTexture;
  }
  interface GPUAdapter {
    requestDevice(descriptor?: any): Promise<GPUDevice>;
  }
  interface GPU {
    requestAdapter(options?: any): Promise<GPUAdapter | null>;
    getPreferredCanvasFormat(): string;
  }
  interface Navigator {
    readonly gpu?: GPU;
  }
}
export {};
`;

function stripTripleSlashReferences(source: string): string {
  return source.replace(/^\s*\/\/\/\s*<reference\s+types=.*\r?\n?/gm, '');
}

function buildWorkspaceExtraLibs(): MonacoExtraLibEntry[] {
  const libs: MonacoExtraLibEntry[] = [
    {
      filePath: 'file:///pkgs/ambient-webgpu.d.ts',
      content: AMBIENT_WEBGPU_DTS,
    },
  ];

  const entries = Object.entries(RAW_WORKSPACE_SOURCES).sort(([a], [b]) =>
    a.localeCompare(b),
  );

  for (const [relPath, rawSource] of entries) {
    // Expect paths like "../../../core/src/index.ts"
    const match = /^\.\.\/\.\.\/\.\.\/([^/]+)\/(src\/.+)$/.exec(relPath);
    if (!match) continue;
    const pkgName = match[1]!;
    const subPath = match[2]!;
    if (EXCLUDED_WORKSPACE_PKGS.has(pkgName)) continue;
    if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(subPath)) continue;

    libs.push({
      filePath: `file:///pkgs/${pkgName}/${subPath}`,
      content: stripTripleSlashReferences(rawSource),
    });
  }

  return libs;
}

/**
 * Real `@periberri/*` workspace TypeScript/TSX sources bundled for Monaco's TS worker.
 */
export const PERIBERRI_WORKSPACE_EXTRA_LIBS: readonly MonacoExtraLibEntry[] =
  buildWorkspaceExtraLibs();

export const PERIBERRI_MONACO_PATHS: Record<string, string[]> = {
  '@periberri/gui/jsx-runtime': ['pkgs/gui/src/jsx-runtime.ts'],
  '@periberri/gui/jsx-dev-runtime': ['pkgs/gui/src/jsx-runtime.ts'],
  '@periberri/gui': ['pkgs/gui/src/index.ts'],
  '@periberri/core': ['pkgs/core/src/index.ts'],
  '@periberri/core/*': ['pkgs/core/src/*.ts'],
  '@periberri/fetch': ['pkgs/fetch/src/index.ts'],
  '@periberri/hal': ['pkgs/hal/src/index.ts'],
  '@periberri/hal/*': ['pkgs/hal/src/*/index.ts'],
  '@periberri/net': ['pkgs/net/src/index.ts'],
  '@periberri/asset': ['pkgs/asset/src/index.ts'],
  '@periberri/dialogue': ['pkgs/dialogue/src/index.ts'],
  '@periberri/dialogue/lsp': ['pkgs/dialogue/src/lsp/index.ts'],
  '@periberri/builder': ['pkgs/builder/src/index.ts'],
  '@periberri/builder/*': ['pkgs/builder/src/*.ts'],
  '@periberri/render': ['pkgs/render/src/index.ts'],
  '@periberri/audio': ['pkgs/audio/src/index.ts'],
  '@periberri/novel': ['pkgs/novel/src/index.ts'],
  '@periberri/level': ['pkgs/level/src/index.ts'],
  '@periberri/ai': ['pkgs/ai/src/index.ts'],
  '@periberri/platform': ['pkgs/platform/src/index.ts'],
  '@periberri/addons-gltf': ['pkgs/addons-gltf/src/index.ts'],
  '@periberri/addons-vrm': ['pkgs/addons-vrm/src/index.ts'],
  '@periberri/testing': ['pkgs/testing/src/index.ts'],
  vitest: ['node_modules/vitest/dist/index.d.ts'],
  '@vitest/*': ['node_modules/@vitest/*/dist/index.d.ts'],
  chai: ['node_modules/@types/chai/index.d.ts'],
  'expect-type': ['node_modules/expect-type/dist/index.d.ts'],
};

const configuredMonacos = new WeakSet<object>();
const projectExtraLibDisposables = new WeakMap<
  object,
  Map<string, MonacoEditor.IDisposable>
>();

/**
 * Configures Monaco's TypeScript language service for PeriBerri game scripts:
 * - Automatic `@periberri/gui` JSX runtime (`JsxEmit.ReactJSX`, `jsxImportSource: '@periberri/gui'`)
 * - `.ts`/`.tsx` explicit extension imports + `resolveJsonModule`
 * - `@periberri/*` path aliases mapped to real workspace sources via `addExtraLib`
 */
export function setupMonacoTypeScript(monaco: Monaco): void {
  if (configuredMonacos.has(monaco)) return;
  configuredMonacos.add(monaco);

  const ts = monaco.languages.typescript;
  const defaults = ts.typescriptDefaults;

  defaults.setEagerModelSync(true);
  defaults.setCompilerOptions({
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    allowNonTsExtensions: true,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    strict: true,
    noEmit: true,
    jsx: ts.JsxEmit.ReactJSX,
    jsxImportSource: '@periberri/gui',
    baseUrl: 'file:///',
    paths: PERIBERRI_MONACO_PATHS,
  });

  for (const entry of PERIBERRI_WORKSPACE_EXTRA_LIBS) {
    defaults.addExtraLib(entry.content, entry.filePath);
  }

  // Not a static import, because Vitest cannot load files of its own package as text when it tests the Studio.
  void import('./vitestTypes.ts').then(({ VITEST_TYPES }) => {
    for (const entry of VITEST_TYPES) defaults.addExtraLib(entry.content, entry.filePath);
  });
}

const dialogueScenes = new WeakMap<object, { readonly text: string; readonly lib: MonacoEditor.IDisposable }>();

/** Tells the editors the scenes of the `.pbtalk` scripts, as `.periberri/` holds them for `tsc` after a build. */
export function setDialogueScenes(monaco: Monaco, scenes: readonly string[]): void {
  const text = generateDialogueScenesDts(scenes);
  const shown = dialogueScenes.get(monaco);
  if (shown?.text === text) return;
  shown?.lib.dispose();
  const lib = monaco.languages.typescript.typescriptDefaults.addExtraLib(text, `file:///.periberri/${DIALOGUE_SCENES_FILE}`);
  dialogueScenes.set(monaco, { text, lib });
}

export function monacoLanguageForFile(kind?: ProjectTextFile['kind']): string {
  if (kind === 'pbtalk') return 'periberri-pbtalk';
  if (kind === 'ts' || kind === 'tsx') return 'typescript';
  if (kind === 'json' || kind === 'yaml') return kind;
  return 'plaintext';
}

export function toProjectFileUri(path: string): string {
  const clean = path.replace(/^\/+/, '');
  return `file:///${clean}`;
}

/** The project path that `toProjectFileUri` made the URI of a model from. */
export function toProjectPath(uri: MonacoEditor.Uri): string {
  return uri.path.replace(/^\/+/, '');
}

/**
 * Synchronizes all project text files (`.ts`, `.tsx`, `.json`, `.pbtalk`, `.ftl`) and
 * generated `.periberri/assets.gen.ts` into Monaco models & TS extra libs so relative
 * imports (`../main.ts`, `../../data/items.json`) resolve across files.
 */
export function syncProjectFilesToMonaco(
  monaco: Monaco,
  files: Readonly<Record<string, ProjectTextFile>>,
  assetsGenTs?: string,
): void {
  let disposables = projectExtraLibDisposables.get(monaco);
  if (!disposables) {
    disposables = new Map();
    projectExtraLibDisposables.set(monaco, disposables);
  }

  const tsDefaults = monaco.languages.typescript.typescriptDefaults;
  const activeExtraKeys = new Set<string>();

  for (const file of Object.values(files)) {
    const uriStr = toProjectFileUri(file.path);
    const uri = monaco.Uri.parse(uriStr);
    const lang = monacoLanguageForFile(file.kind);
    const existing = monaco.editor.getModel(uri);
    if (!existing) {
      monaco.editor.createModel(file.content, lang, uri);
    } else if (existing.getValue() !== file.content) {
      existing.setValue(file.content);
    }

    // Monaco's TS worker only auto-syncs TS/JS models, so register JSON project files
    // (such as data/items.json) as extra libs to power `resolveJsonModule`.
    if (file.kind === 'json') {
      activeExtraKeys.add(uriStr);
      disposables.get(uriStr)?.dispose();
      disposables.set(uriStr, tsDefaults.addExtraLib(file.content, uriStr));
    }
  }

  // A renamed or deleted file must not stay as a model, or imports would still find it.
  const projectUris = new Set(
    Object.values(files).map((file) => monaco.Uri.parse(toProjectFileUri(file.path)).toString()),
  );
  for (const model of monaco.editor.getModels()) {
    const uri = model.uri.toString();
    if (uri.startsWith('file:///') && !projectUris.has(uri)) model.dispose();
  }

  if (assetsGenTs) {
    const assetsUri = 'file:///.periberri/assets.gen.ts';
    activeExtraKeys.add(assetsUri);
    disposables.get(assetsUri)?.dispose();
    disposables.set(assetsUri, tsDefaults.addExtraLib(assetsGenTs, assetsUri));
  }

  for (const [key, disp] of disposables.entries()) {
    if (!activeExtraKeys.has(key)) {
      disp.dispose();
      disposables.delete(key);
    }
  }
}
