import {
  AlertCircle,
  AlertTriangle,
  Download,
  Hash,
  Languages,
  Play,
  Upload,
} from 'lucide-react';
import type * as MonacoEditor from 'monaco-editor';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSnapshot } from 'valtio';
import type { ImportCsvResult } from '@periberri/builder';
import { parsePbtalk, type StatementNode } from '@periberri/dialogue';
import { DiagnosticSeverity } from '@periberri/dialogue/lsp';
import { Badge } from '../components/Badge.tsx';
import { Button } from '../components/Button.tsx';
import { CodeEditor } from '../components/CodeEditor.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { EditorLayerStack } from '../components/EditorLayerStack.tsx';
import { Panel, PanelHeader } from '../components/Panel.tsx';
import { ScriptTabs } from '../components/ScriptTabs.tsx';
import { Select } from '../components/Select.tsx';
import { SplitViewContainer } from '../components/SplitViewContainer.tsx';
import { Switch } from '../components/Switch.tsx';
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '../components/Tabs.tsx';
import { toast } from '../components/Toast.tsx';
import {
  autoAssignPbtalkLineIds,
  exportProjectTranslationCsv,
  openFileInScriptEditor,
  requestPlayFromCursorLine,
  showScriptFile,
  studioStore,
  validateAndImportTranslationCsv,
} from '../state/studioStore.ts';
import { ProjectFilesPanel } from '../components/ProjectFilesPanel.tsx';
import { useProjectModels } from '../monaco/useProjectModels.ts';
import { useTranslation } from '../locales/index.ts';

interface FlowNode {
  name: string;
  title?: string;
  line: number;
  targets: Array<{ target: string; label?: string }>;
}

function extractSceneFlowGraph(pbtalkSource: string): FlowNode[] {
  const ast = parsePbtalk(pbtalkSource);
  const collectGotos = (
    stmts: readonly StatementNode[],
    out: Array<{ target: string; label?: string }>,
    currentLabel?: string,
  ) => {
    for (const st of stmts) {
      if (st.kind === 'Directive' && st.name === 'goto') {
        const arg = st.args[0];
        if (arg && (arg.value.kind === 'ident' || arg.value.kind === 'string')) {
          out.push({ target: arg.value.value, label: currentLabel });
        }
      } else if (st.kind === 'ChoiceGroup') {
        for (const ch of st.choices) {
          collectGotos(ch.body, out, ch.rawText.slice(0, 14));
        }
      } else if (st.kind === 'If') {
        collectGotos(st.thenBody, out, currentLabel);
        collectGotos(st.elseBody, out, currentLabel);
      } else if (st.kind === 'Transition' || st.kind === 'Parallel') {
        collectGotos(st.body, out, currentLabel);
      }
    }
  };

  return ast.scenes.map((sc) => {
    const targets: Array<{ target: string; label?: string }> = [];
    collectGotos(sc.body, targets);
    return {
      name: sc.name,
      title: sc.title,
      line: sc.span.line,
      targets,
    };
  });
}

export function ScriptEditorView() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const connectMonaco = useProjectModels();
  const editorRef = useRef<MonacoEditor.editor.IStandaloneCodeEditor | null>(null);

  const [csvDialogOpen, setCsvDialogOpen] = useState(false);
  const [csvTab, setCsvTab] = useState('export');
  const [csvLocale, setCsvLocale] = useState(
    () =>
      studioStore.project.manifest.locales.find(
        (l) => l !== studioStore.project.manifest.defaultLocale,
      ) ?? studioStore.project.manifest.defaultLocale,
  );
  const [csvMode, setCsvMode] = useState<'all' | 'diff'>('diff');
  const [csvImportDraft, setCsvImportDraft] = useState('');
  const [rejectErrorRows, setRejectErrorRows] = useState(true);
  const [importPreview, setImportPreview] = useState<ImportCsvResult | null>(null);

  const activeFile = snap.project.files[snap.activeScriptPath];
  const isPbtalk = activeFile?.kind === 'pbtalk';
  const diagnostics = isPbtalk ? snap.lspDiagnostics[snap.activeScriptPath] ?? [] : [];

  const flowFile = isPbtalk
    ? activeFile
    : Object.values(snap.project.files).find((f) => f.kind === 'pbtalk');
  const pbtalkSourceForGraph = flowFile?.content ?? '';
  const flowNodes = useMemo(
    () => extractSceneFlowGraph(pbtalkSourceForGraph),
    [pbtalkSourceForGraph],
  );

  const jumpToLine = (line: number, column = 1) => {
    const ed = editorRef.current;
    if (!ed) return;
    // A new editor does not know its height yet, and would put the line at the top, under the sticky lines.
    ed.layout();
    ed.revealLineInCenter(line);
    ed.setPosition({ lineNumber: line, column });
    ed.focus();
  };

  /** Moves the cursor where another part of Studio asked, once the editor shows that file. */
  const applyJumpRequest = () => {
    const request = studioStore.editorJumpRequest;
    if (!request || !editorRef.current || request.path !== studioStore.activeScriptPath) return;
    studioStore.editorJumpRequest = null;
    jumpToLine(request.line, request.column);
  };

  useEffect(applyJumpRequest, [snap.editorJumpRequest, snap.activeScriptPath]);

  const handleAutoAssignIds = () => {
    if (!activeFile || !isPbtalk) return;
    const res = autoAssignPbtalkLineIds(studioStore, activeFile.path);
    toast({
      variant: res && res.addedIds.length > 0 ? 'success' : 'info',
      title:
        res && res.addedIds.length > 0
          ? t('script.assigned', { count: res.addedIds.length })
          : t('script.allTagged'),
      description:
        res && res.addedIds.length > 0
          ? res.addedIds.map((a) => `#id:${a.id} (L${a.line})`).join(', ')
          : t('script.allTaggedHint'),
    });
  };

  const csvExportResult = useMemo(() => {
    if (!csvDialogOpen) return null;
    return exportProjectTranslationCsv(studioStore, csvLocale, csvMode);
  }, [csvDialogOpen, csvLocale, csvMode, snap.project.files]);

  const handleValidateCsv = (applyToFtl: boolean) => {
    try {
      const res = validateAndImportTranslationCsv(
        studioStore,
        csvLocale,
        csvImportDraft,
        {
          applyToFtl,
          maxLength: 140,
          rejectErrorRows,
        },
      );
      setImportPreview(res);
      if (applyToFtl) {
        toast({
          variant: res.hasErrors ? 'warning' : 'success',
          title: t('csv.imported', { locale: csvLocale }),
          description: t('csv.importSummary', { updated: res.updatedCount, preserved: res.preservedCount, issues: res.issues.length }),
        });
      }
    } catch (err) {
      toast({
        variant: 'error',
        title: t('csv.parseError'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="flex h-full w-full min-h-0 flex-col">
      <SplitViewContainer
        direction="horizontal"
        defaultRatio={0.22}
        minRatio={0.15}
        maxRatio={0.35}
        first={
          <Panel className="bg-studio-sidebar">
            <ProjectFilesPanel />

            {flowFile && (
              <>
                <PanelHeader
                  className="border-t border-studio-border"
                  title={t('script.sceneFlow')}
                  subtitle={flowFile.path}
                />
                <div className="max-h-[48%] shrink-0 overflow-y-auto p-2">
                  <div className="flex flex-col gap-2">
                    {flowNodes.map((node) => (
                      <div
                        key={node.name}
                        className="rounded-md px-2 py-1.5 hover:bg-studio-subtle"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (!flowFile) return;
                            openFileInScriptEditor(studioStore, flowFile.path, { line: node.line, column: 1 });
                          }}
                          className="flex w-full items-center justify-between text-left cursor-pointer group"
                        >
                          <span className="font-mono text-xs font-semibold text-studio-accent-ink group-hover:underline">
                            @scene {node.name}
                          </span>
                          <span className="shrink-0 text-xs text-studio-muted">L{node.line}</span>
                        </button>
                        {node.title && (
                          <div className="mt-0.5 text-xs text-studio-secondary">
                            {node.title}
                          </div>
                        )}
                        {node.targets.length > 0 && (
                          <div className="mt-2 flex flex-col gap-1 border-l-2 border-studio-border-strong pl-2">
                            {node.targets.map((edge, idx) => (
                              <div
                                key={`${edge.target}_${idx}`}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="text-studio-secondary truncate">
                                  {edge.label ? `> ${edge.label}` : '@goto'}
                                </span>
                                <span className="shrink-0 text-studio-fg">{edge.target}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </Panel>
        }
        second={
          <Panel className="bg-studio-canvas">
            <TabsRoot
              variant="chrome"
              className="shrink-0"
              value={snap.activeScriptPath}
              onValueChange={(path) => showScriptFile(studioStore, path)}
            >
              <ScriptTabs />
            </TabsRoot>
            {/* Editor Toolbar */}
            <PanelHeader
              title={activeFile?.path ?? t('script.noFile')}
              subtitle={t('script.line', { line: snap.editorCursorLine })}
              actions={
                <div className="flex items-center gap-1.5">
                  {isPbtalk && (
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        leftIcon={<Hash className="size-3" />}
                        onClick={handleAutoAssignIds}
                      >
                        {t('script.assignLineIds')}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        leftIcon={<Play className="size-3" />}
                        onClick={() =>
                          requestPlayFromCursorLine(
                            studioStore,
                            studioStore.editorCursorLine,
                          )
                        }
                      >
                        {t('script.playFromCursor')}
                      </Button>
                    </>
                  )}
                  {flowFile && snap.project.manifest.locales.length > 0 && (
                    <Button
                      size="xs"
                      variant="ghost"
                      leftIcon={<Languages className="size-3" />}
                      onClick={() => {
                        const exported = exportProjectTranslationCsv(
                          studioStore,
                          csvLocale,
                          'all',
                        );
                        setCsvImportDraft(exported.csv.replace(/^\uFEFF/, ''));
                        setImportPreview(null);
                        setCsvDialogOpen(true);
                      }}
                    >
                      {t('csv.title')}
                    </Button>
                  )}
                </div>
              }
            />

            <div className="relative min-h-0 flex-1 overflow-hidden">
              <CodeEditor
                path={snap.activeScriptPath}
                onMount={(editor, monaco) => {
                  editorRef.current = editor;
                  connectMonaco(monaco);
                  editor.onDidChangeCursorPosition((ev) => {
                    studioStore.editorCursorLine = ev.position.lineNumber;
                  });
                  applyJumpRequest();
                  // Monaco tells no cursor movement while it is still mounting.
                  studioStore.editorCursorLine = editor.getPosition()?.lineNumber ?? 1;
                }}
              />
              <EditorLayerStack onEmpty={() => editorRef.current?.focus()} />
            </div>

            {/* Problems Footer Strip */}
            <div className="h-24 shrink-0 overflow-y-auto border-t border-studio-border bg-studio-sidebar px-3 py-1.5">
              <div className="mb-1 flex items-center justify-between text-xs font-medium text-studio-secondary">
                <span>{t('script.problems')}</span>
                {isPbtalk && <span>{diagnostics.length}</span>}
              </div>
              {diagnostics.length === 0 ? (
                <p className="py-1 text-xs text-studio-secondary">
                  {isPbtalk
                    ? t('script.noProblems')
                    : t('script.pbtalkOnly')}
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {diagnostics.map((d, idx) => (
                    <button
                      key={`${d.code ?? 'diag'}_${idx}`}
                      type="button"
                      onClick={() => jumpToLine(d.range.start.line + 1)}
                      className="flex items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-studio-subtle cursor-pointer"
                    >
                      {d.severity === DiagnosticSeverity.Error ? (
                        <AlertCircle className="size-3.5 shrink-0 text-studio-danger" />
                      ) : (
                        <AlertTriangle className="size-3.5 shrink-0 text-studio-warm" />
                      )}
                      <span className="font-mono text-[11px] text-studio-muted">
                        L{d.range.start.line + 1}:{d.range.start.character + 1}
                      </span>
                      <span className="text-studio-fg">{d.message}</span>
                      {d.code && (
                        <Badge variant="zinc" size="xs" className="ml-auto">
                          {d.code}
                        </Badge>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Panel>
        }
      />

      {/* Translation CSV Export & Validated Import Modal */}
      <Dialog
        open={csvDialogOpen}
        onOpenChange={setCsvDialogOpen}
        size="xl"
        title={t('csv.title')}
      >
        <TabsRoot value={csvTab} onValueChange={setCsvTab} variant="pills" size="sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="export" icon={<Download className="size-3.5" />}>
                {t('csv.export')}
              </TabsTrigger>
              <TabsTrigger value="import" icon={<Upload className="size-3.5" />}>
                {t('csv.import')}
              </TabsTrigger>
            </TabsList>

            <div className="flex items-center gap-2">
              <span className="text-xs text-studio-secondary">{t('csv.locale')}</span>
              <Select
                size="xs"
                className="w-24"
                value={csvLocale}
                options={snap.project.manifest.locales.map((l) => ({
                  value: l,
                  label: l.toUpperCase(),
                }))}
                onChange={setCsvLocale}
              />
            </div>
          </div>

          <TabsContent value="export" className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant={csvMode === 'diff' ? 'primary' : 'secondary'}
                  onClick={() => setCsvMode('diff')}
                >
                  {t('csv.newAndChanged')}
                </Button>
                <Button
                  size="xs"
                  variant={csvMode === 'all' ? 'primary' : 'secondary'}
                  onClick={() => setCsvMode('all')}
                >
                  {t('csv.allLines')}
                </Button>
              </div>
              {csvExportResult && (
                <Badge variant="cyan" size="sm">
                  {t('csv.rows', { count: csvExportResult.rowCount })}
                </Badge>
              )}
            </div>

            <textarea
              readOnly
              value={csvExportResult?.csv.replace(/^\uFEFF/, '') ?? ''}
              className="h-60 w-full rounded border border-studio-border bg-studio-input p-2.5 font-mono text-xs text-studio-fg outline-none"
            />

            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (!csvExportResult) return;
                  setCsvImportDraft(csvExportResult.csv.replace(/^\uFEFF/, ''));
                  setCsvTab('import');
                }}
              >
                {t('csv.useInImport')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                leftIcon={<Download className="size-3.5" />}
                onClick={() => {
                  if (!csvExportResult) return;
                  const blob = new Blob([csvExportResult.csv], {
                    type: 'text/csv;charset=utf-8',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${snap.project.manifest.name.toLowerCase().replace(/\s+/g, '_')}_${csvLocale}_${csvMode}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                {t('csv.download')}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="import" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Switch
                label={t('csv.skipErrors')}
                checked={rejectErrorRows}
                onCheckedChange={setRejectErrorRows}
              />
            </div>

            <textarea
              value={csvImportDraft}
              onChange={(e) => setCsvImportDraft(e.target.value)}
              placeholder={t('csv.paste')}
              className="h-44 w-full rounded border border-studio-border bg-studio-input p-2.5 font-mono text-xs text-studio-fg outline-none focus:border-studio-accent"
            />

            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => handleValidateCsv(false)}
              >
                {t('csv.checkOnly')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                leftIcon={<Upload className="size-3.5" />}
                onClick={() => handleValidateCsv(true)}
              >
                {t('csv.importInto', { locale: csvLocale })}
              </Button>
            </div>

            {importPreview && (
              <div className="rounded-md border border-studio-border bg-studio-sidebar p-2.5">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-studio-fg">
                    {t('csv.result')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="emerald">
                      {t('csv.accepted', { count: importPreview.updatedCount })}
                    </Badge>
                    <Badge variant="zinc">
                      {t('csv.preserved', { count: importPreview.preservedCount })}
                    </Badge>
                    <Badge
                      variant={importPreview.hasErrors ? 'rose' : 'emerald'}
                    >
                      {t('csv.issues', { count: importPreview.issues.length })}
                    </Badge>
                  </div>
                </div>
                {importPreview.issues.length === 0 ? (
                  <div className="text-xs text-studio-success">
                    {t('csv.noProblems')}
                  </div>
                ) : (
                  <div className="flex max-h-32 flex-col gap-1 overflow-y-auto">
                    {importPreview.issues.map((iss, idx) => (
                      <div
                        key={`${iss.id}_${idx}`}
                        className="flex items-center gap-2 rounded border border-studio-border bg-studio-canvas px-2 py-1 text-xs"
                      >
                        <Badge
                          variant={iss.severity === 'error' ? 'rose' : 'amber'}
                          size="xs"
                        >
                          {iss.code}
                        </Badge>
                        <span className="font-mono text-studio-muted">
                          {t('csv.row', { row: iss.row, id: iss.id })}
                        </span>
                        <span className="text-studio-fg">{iss.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </TabsContent>
        </TabsRoot>
      </Dialog>
    </div>
  );
}
