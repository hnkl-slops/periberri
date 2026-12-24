import type { Monaco } from '@monaco-editor/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InspectorPane } from './components/InspectorPane.tsx';
import { LivePreviewCanvas } from './components/LivePreviewCanvas.tsx';
import {
  ProjectFileTree,
  ProjectSplitBrowser,
  ancestorDirectoryIds,
  buildProjectDirectoryTreeNodes,
  buildProjectFileTreeNodes,
  listEntriesInDirectory,
} from './components/ProjectFileTree.tsx';
import { NO_APP_ICON } from './data/appIcon.ts';
import { createProjectFromTemplate } from './data/projectTemplates.ts';
import { createFixtureProject } from './data/studioProject.fixture.ts';
import {
  PERIBERRI_WORKSPACE_EXTRA_LIBS,
  setupMonacoTypeScript,
  syncProjectFilesToMonaco,
  toProjectFileUri,
} from './monaco/setupMonacoTypeScript.ts';
import { PeriBerriStudioEmbed } from './embed.tsx';
import {
  loadProjectIntoStore,
  openFileInScriptEditor,
  requestPlayFromCursorLine,
  setManifestValue,
  setStudioTheme,
  studioStore,
  updateTextFile,
} from './state/studioStore.ts';
import { setUiLayerProp } from './state/sceneEditing.ts';
import { setThemeValue } from './state/uiTheme.ts';
import { AssetsView } from './views/AssetsView.tsx';
import { BuildExportView } from './views/BuildExportView.tsx';
import { ProjectSettingsView } from './views/ProjectSettingsView.tsx';
import { MainWorkspace } from './views/MainWorkspace.tsx';

describe('file lists', () => {
  it('show files that do not open, and name the folder that dropped files go into', () => {
    const files = [
      { path: 'art/hero.png', kind: 'other' as const },
      { path: 'art/hero.ts', kind: 'ts' as const },
    ];
    const tree = renderToStaticMarkup(<ProjectFileTree files={files} selectedPath="art/hero.ts" onSelectFile={() => {}} />);
    expect(tree.match(/data-drop-folder="art"/g)).toHaveLength(3);
    const browser = renderToStaticMarkup(<ProjectSplitBrowser files={files} selectedPath="art/hero.ts" onSelectFile={() => {}} />);
    expect(browser).toMatch(/disabled=""[^>]*>(?:(?!<\/button>).)*hero\.png/);
    expect(browser).toContain('data-drop-folder=""');
  });

  it('put the field for a new file into the folder of the selected file, after the folders in it', () => {
    const files = [
      { path: 'src/hud/Hud.tsx', kind: 'tsx' as const },
      { path: 'src/main.ts', kind: 'ts' as const },
    ];
    const tree = renderToStaticMarkup(<ProjectFileTree files={files} selectedPath="src/main.ts" onSelectFile={() => {}} isCreating />);
    expect(tree).toMatch(/title="src".*title="hud".*aria-level="2".*<input.*title="main\.ts"/);
  });
});

describe('UI inspectors', () => {
  beforeEach(() => {
    loadProjectIntoStore(studioStore, createFixtureProject());
    studioStore.selectedTreeIds = ['ui:window'];
  });

  it('offers a layer only the props the running game reads', () => {
    expect(renderToStaticMarkup(<InspectorPane />)).toContain('Layer enabled');
    expect(renderToStaticMarkup(<InspectorPane />)).not.toContain('rows');

    studioStore.previewUi = { presets: [], theme: [], layers: [{ id: 'window', fields: [{ name: 'rows', value: 5 }] }] };
    expect(renderToStaticMarkup(<InspectorPane />)).toContain('rows');
    setUiLayerProp(studioStore, 'window', 'rows', 8);
    expect(studioStore.project.scene!.definition.ui).toEqual([{ id: 'window', zOrder: 10, props: { rows: 8 } }]);
  });

  it('lets a theme value that names a file be chosen, and offers its cut once there is a file', () => {
    studioStore.selectedTreeIds = ['group-ui'];
    const theme = [
      { path: 'novel.window.frameTexture', value: '', formats: ['.png'] },
      { path: 'novel.window.frameSlices', value: [16, 16, 16, 16] },
    ];
    studioStore.previewUi = { presets: [], theme, layers: [] };
    const empty = renderToStaticMarkup(<InspectorPane />);
    expect(empty).toMatch(/role="combobox"[^>]*aria-label="Frame image"|aria-label="Frame image"[^>]*role="combobox"/);
    expect(empty).not.toContain('Edge widths');

    setThemeValue(studioStore, ['novel', 'window', 'frameTexture'], 'content/main/assets/images/frame.png');
    const chosen = renderToStaticMarkup(<InspectorPane />);
    expect(chosen).toContain('frame.png');
    expect(chosen).toContain('Edge widths of the frame image Left');
  });

  it('offers only the theme values the running game uses', () => {
    studioStore.selectedTreeIds = ['group-ui'];
    expect(renderToStaticMarkup(<InspectorPane />)).toContain('No theme values in use');

    const theme = [
      { path: 'tokens.accentColor', value: '#111111' },
      { path: 'tokens.buttonHoverColor', value: '#222222' },
      { path: 'novel.window.height', value: 200 },
    ];
    studioStore.previewUi = { presets: ['midnight-slate'], theme, layers: [] };
    const html = renderToStaticMarkup(<InspectorPane />);
    for (const text of ['Accent color', 'Hover color', 'Message window', '#f04a12', 'Give Accent color back']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Nameplate');
  });

  it('restyles an element that has an id, and only explains one that has none', () => {
    const element = { type: 'box', text: '', interactive: true, style: { borderRadius: 7 }, ancestors: ['hud'], location: null, part: null };
    studioStore.pickedElement = { ...element, id: 'start' };
    const html = renderToStaticMarkup(<InspectorPane />);
    for (const text of ['start', 'Corner radius', 'While hovered', 'Select hud around it']) expect(html).toContain(text);

    studioStore.pickedElement = { ...element, id: null };
    expect(renderToStaticMarkup(<InspectorPane />)).toContain('no id in the code');
    expect(renderToStaticMarkup(<InspectorPane />)).not.toContain('Corner radius');
  });

  it('opens a file of the project in the script editor', () => {
    openFileInScriptEditor(studioStore, 'src/ui/Hud.tsx');
    expect(studioStore.activeMode).toBe('script');
    expect(studioStore.activeScriptPath).toBe('src/ui/Hud.tsx');
  });
});

describe('PeriBerri Studio — Hierarchical File Tree & Monaco TS/TSX Setup', () => {
  it('builds a nested collapsible folder hierarchy with file basenames', () => {
    const project = createFixtureProject();
    const nodes = buildProjectFileTreeNodes(project.files, ['content/main/ui/theme.yaml']);

    // Top-level directories sorted alphabetically before root files
    const topLabels = nodes.map((n) => n.label);
    expect(topLabels).toEqual(['content', 'src', 'periberri.yaml']);

    // Nested src -> ui -> Hud.tsx (basename only, not full path!)
    const sourceDir = nodes.find((n) => n.id === 'dir:src');
    expect(sourceDir?.data?.isDir).toBe(true);
    expect(sourceDir?.children?.map((c) => c.label)).toEqual([
      'ui',
      'helper.ts',
      'main.ts',
    ]);

    const sourceUiDir = sourceDir?.children?.find((c) => c.id === 'dir:src/ui');
    expect(sourceUiDir?.data?.isDir).toBe(true);
    const hudLeaf = sourceUiDir?.children?.[0];
    expect(hudLeaf?.id).toBe('src/ui/Hud.tsx');
    expect(hudLeaf?.label).toBe('Hud.tsx');
    expect(hudLeaf?.data?.isDir).toBe(false);

    // Dirty badge reflected on ui/theme.yaml leaf
    const mainDir = nodes.find((n) => n.id === 'dir:content')?.children?.find((c) => c.id === 'dir:content/main');
    const uiDir = mainDir?.children?.find((c) => c.id === 'dir:content/main/ui');
    const themeLeaf = uiDir?.children?.find((c) => c.id === 'content/main/ui/theme.yaml');
    expect(themeLeaf?.label).toBe('theme.yaml');
    expect(themeLeaf?.badge).toBe('●');

    expect(ancestorDirectoryIds('src/ui/Hud.tsx')).toEqual(['dir:src', 'dir:src/ui']);
    expect(ancestorDirectoryIds('periberri.yaml')).toEqual([]);

    // Only the folders leading to the selected file start open
    const treeHtml = renderToStaticMarkup(
      <ProjectFileTree
        files={project.files}
        dirtyFiles={['content/main/ui/theme.yaml']}
        selectedPath="src/ui/Hud.tsx"
        onSelectFile={() => {}}
      />,
    );
    expect(treeHtml).toContain('Hud.tsx');
    expect(treeHtml).not.toContain('theme.yaml');
    expect(treeHtml).not.toContain('>src/ui/Hud.tsx<');
  });

  it('configures Monaco TypeScript for @periberri/gui JSX, .ts imports, JSON modules, and real workspace libs', () => {
    const libPaths = PERIBERRI_WORKSPACE_EXTRA_LIBS.map((l) => l.filePath);
    expect(libPaths).toContain('file:///pkgs/gui/src/index.ts');
    expect(libPaths).toContain('file:///pkgs/gui/src/jsx-runtime.ts');
    expect(libPaths).toContain('file:///pkgs/core/src/index.ts');
    expect(libPaths).toContain('file:///pkgs/novel/src/index.ts');
    // Must not bundle app/website or test files
    expect(libPaths.some((p) => p.includes('/pkgs/app/'))).toBe(false);
    expect(libPaths.some((p) => p.includes('.test.'))).toBe(false);

    const addedLibs = new Map<string, string>();
    let capturedOptions: Record<string, unknown> | null = null;
    let eagerSync = false;
    const models = new Map<
      string,
      { value: string; language: string; uri: { toString: () => string }; getValue: () => string; setValue: (v: string) => void; dispose: () => void }
    >();

    const mockMonaco = {
      Uri: {
        parse: (str: string) => ({ toString: () => str }),
      },
      editor: {
        getModel: (uri: { toString: () => string }) => models.get(uri.toString()) ?? null,
        getModels: () => [...models.values()],
        createModel: (value: string, language: string, uri: { toString: () => string }) => {
          const model = {
            value,
            language,
            uri,
            getValue() {
              return this.value;
            },
            setValue(v: string) {
              this.value = v;
            },
            dispose() {
              models.delete(uri.toString());
            },
          };
          models.set(uri.toString(), model);
          return model;
        },
      },
      languages: {
        typescript: {
          ScriptTarget: { ESNext: 99 },
          ModuleKind: { ESNext: 99 },
          ModuleResolutionKind: { NodeJs: 2 },
          JsxEmit: { ReactJSX: 4 },
          typescriptDefaults: {
            setEagerModelSync: vi.fn((enabled: boolean) => {
              eagerSync = enabled;
            }),
            setCompilerOptions: vi.fn((opts: Record<string, unknown>) => {
              capturedOptions = opts;
            }),
            addExtraLib: vi.fn((content: string, filePath: string) => {
              addedLibs.set(filePath, content);
              return { dispose: vi.fn() };
            }),
          },
        },
      },
    } as unknown as Monaco;

    setupMonacoTypeScript(mockMonaco);

    expect(eagerSync).toBe(true);
    expect(capturedOptions).toMatchObject({
      jsx: 4,
      jsxImportSource: '@periberri/gui',
      allowImportingTsExtensions: true,
      resolveJsonModule: true,
      allowNonTsExtensions: true,
      esModuleInterop: true,
      strict: true,
      baseUrl: 'file:///',
    });
    expect(addedLibs.has('file:///pkgs/gui/src/jsx-runtime.ts')).toBe(true);
    expect(addedLibs.has('file:///pkgs/core/src/index.ts')).toBe(true);

    // Sync all project files into Monaco models + JSON extra libs
    const project = createFixtureProject();
    project.files['content/main/ui/data.json'] = { path: 'content/main/ui/data.json', kind: 'json', content: '{}' };
    syncProjectFilesToMonaco(
      mockMonaco,
      project.files,
      'export const Scenes = { ch01_rain: "ch01_rain" } as const;',
    );

    expect(models.has(toProjectFileUri('src/ui/Hud.tsx'))).toBe(true);
    expect(models.has(toProjectFileUri('src/main.ts'))).toBe(true);
    expect(models.has(toProjectFileUri('content/main/ui/theme.yaml'))).toBe(true);
    expect(addedLibs.has('file:///content/main/ui/data.json')).toBe(true);
    expect(addedLibs.has('file:///.periberri/assets.gen.ts')).toBe(true);

    // A file that left the project, by a rename or a delete, leaves no model behind.
    const remaining = Object.fromEntries(Object.entries(project.files).filter(([path]) => path !== 'src/main.ts'));
    syncProjectFilesToMonaco(mockMonaco, remaining);
    expect(models.has(toProjectFileUri('src/main.ts'))).toBe(false);
    expect(models.has(toProjectFileUri('src/ui/Hud.tsx'))).toBe(true);
  });

  it('splits BottomDock Project Files into left directory tree and right files pane', () => {
    const project = createFixtureProject();
    const dirTree = buildProjectDirectoryTreeNodes(project.files, 'Root');

    // Left tree has root directory containing ONLY subdirectories (no leaf files in left tree!)
    expect(dirTree).toHaveLength(1);
    const rootNode = dirTree[0]!;
    expect(rootNode.id).toBe('dir:');
    expect(rootNode.label).toBe('Root');
    expect(rootNode.children?.map((c) => c.label)).toEqual([
      'content',
      'src',
    ]);
    const scriptsNode = rootNode.children?.find((c) => c.id === 'dir:src');
    expect(scriptsNode?.children?.map((c) => c.label)).toEqual(['ui']);

    // Right pane lists immediate subdirs + files for selected directory
    const rootEntries = listEntriesInDirectory(project.files, '');
    expect(rootEntries.subdirs.map((d) => d.name)).toEqual([
      'content',
      'src',
    ]);
    expect(rootEntries.files.map((f) => f.basename)).toEqual(['periberri.yaml']);

    const sourceEntries = listEntriesInDirectory(project.files, 'src');
    expect(sourceEntries.subdirs.map((d) => d.name)).toEqual(['ui']);
    expect(sourceEntries.files.map((f) => f.basename)).toEqual([
      'helper.ts',
      'main.ts',
    ]);

    const html = renderToStaticMarkup(
      <ProjectSplitBrowser
        rootLabel="Root"
        files={project.files}
        dirtyFiles={['src/main.ts']}
        selectedPath="src/main.ts"
        onSelectFile={() => {}}
      />,
    );
    expect(html).toContain('Project Directories');
    expect(html).toContain('Directory Contents');
    expect(html).toContain('main.ts');
    expect(html).toContain('helper.ts');
  });
});

describe('workspace', () => {
  beforeEach(() => {
    loadProjectIntoStore(studioStore, createFixtureProject());
    studioStore.activeMode = 'workspace';
    setStudioTheme(studioStore, 'light');
  });

  it('asks for a project when none is open', () => {
    studioStore.projectOpen = false;
    const html = renderToStaticMarkup(<MainWorkspace />);
    expect(html).toContain('Open a project');
    expect(html).toContain('Create a project');
    expect(html).not.toContain('Scene Tree');
  });

  it('renders the embed in both themes', () => {
    const light = renderToStaticMarkup(<PeriBerriStudioEmbed heightClass="h-[640px]" />);
    expect(light).toContain('data-theme="light"');
    expect(light).toContain('h-[640px]');
    expect(light).toContain(studioStore.project.manifest.name);

    setStudioTheme(studioStore, 'dark');
    expect(renderToStaticMarkup(<PeriBerriStudioEmbed />)).toContain('data-theme="dark"');
  });

  it('shows sizes of packed text data and says what is not covered', () => {
    const html = renderToStaticMarkup(<AssetsView />);
    expect(html).toContain('Archive Size');
    expect(html).toContain('dist/lang-en.pak');
    expect(html).toContain('Studio reads text files only');
  });

  it('cannot start a build outside the desktop app', () => {
    const html = renderToStaticMarkup(<BuildExportView />);
    expect(html).toContain('Building needs the desktop app');
  });

  it('edits what describes the project in a tab of its own', () => {
    const html = renderToStaticMarkup(<ProjectSettingsView />);
    expect(html).toContain('Fixture');
    expect(html).toContain('1.2.3');
    expect(html).toContain('first.scene.yaml');
  });

  it('shows the icon that the project names, and the one of PeriBerri without it', () => {
    setManifestValue(studioStore, ['bundle', 'icon'], 'art/icon.png');
    expect(studioStore.project.manifest.bundle?.icon).toBe('art/icon.png');
    expect(studioStore.project.files['periberri.yaml']!.content).toContain('icon: art/icon.png');
    expect(renderToStaticMarkup(<ProjectSettingsView />)).toContain('art/icon.png');

    setManifestValue(studioStore, ['bundle', 'icon'], NO_APP_ICON);
    expect(studioStore.project.manifest.bundle?.icon).toBe('');
    expect(renderToStaticMarkup(<ProjectSettingsView />)).toContain('Not set (uses the PeriBerri icon)');
  });

  it('offers a color for the bars only with an aspect ratio', () => {
    expect(renderToStaticMarkup(<ProjectSettingsView />)).not.toContain('Color around the game');
    setManifestValue(studioStore, ['display', 'desktop', 'aspectRatio'], '3:2');
    const html = renderToStaticMarkup(<ProjectSettingsView />);
    expect(html).toContain('3:2');
    expect(html).toContain('Color around the game');
  });

  it('sets the icon of a project whose manifest has no bundle settings yet', () => {
    const project = createProjectFromTemplate('3d-arena', 'Sample');
    project.files['periberri.yaml']!.content = 'name: Sample\nentryScript: scripts/main.ts\n';
    loadProjectIntoStore(studioStore, project);
    setManifestValue(studioStore, ['bundle', 'icon'], 'icon.png');
    expect(studioStore.project.files['periberri.yaml']!.content).toContain('bundle:\n  icon: icon.png');
    expect(studioStore.project.manifest.bundle?.icon).toBe('icon.png');
  });

  it('says where to get the Windows SDK when a Windows build needs it', () => {
    const links = [{ label: 'Download from Microsoft', url: 'https://visualstudio.microsoft.com/visual-cpp-build-tools/' }];
    const check = { id: 'windows-sdk', label: 'Windows SDK', status: 'missing' as const, detail: 'Needs Visual Studio.', links };
    studioStore.doctorReport = {
      hostOs: 'windows',
      hostArch: 'x86_64',
      webGpuAvailable: true,
      tauriRuntime: true,
      checkedAt: '',
      checks: [check],
    };
    studioStore.project.manifest.targets.windows = false;
    expect(renderToStaticMarkup(<BuildExportView />)).not.toContain('Needs Visual Studio.');
    studioStore.project.manifest.targets.windows = true;
    const html = renderToStaticMarkup(<BuildExportView />);
    expect(html).toContain('Needs Visual Studio.');
    expect(html).toContain('Download from Microsoft');
    studioStore.doctorReport = null;
  });

  it('names the missing scene file instead of showing made-up entities', () => {
    studioStore.project.scene = null;
    studioStore.project.manifest.entryScene = 'content/main/scenes/missing.scene.yaml';
    const html = renderToStaticMarkup(<MainWorkspace />);
    expect(html).toContain('No scene file');
    expect(html).toContain('content/main/scenes/missing.scene.yaml');
  });

  it('runs the game of a project with dialogue, and shows the text when asked to', () => {
    loadProjectIntoStore(studioStore, createFixtureProject());
    const pressedView = () =>
      renderToStaticMarkup(<LivePreviewCanvas />).match(/<button[^>]*aria-pressed="true"[^>]*>(Game|Dialogue)</)?.[1];
    expect(pressedView()).toBe('Game');

    requestPlayFromCursorLine(studioStore, 1);
    expect(pressedView()).toBe('Dialogue');
  });

  it('runs the entry script for projects without dialogue', () => {
    loadProjectIntoStore(studioStore, createProjectFromTemplate('3d-arena', 'Sample'));
    const html = renderToStaticMarkup(<LivePreviewCanvas />);
    expect(html).toContain('src/main.ts');
    expect(html).not.toContain('FPS');
    expect(html).not.toContain('Preview view');
  });
});
