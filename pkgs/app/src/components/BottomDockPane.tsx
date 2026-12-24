import {
  Database,
  FolderOpen,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSnapshot } from 'valtio';
import { Badge } from './Badge.tsx';
import { Button } from './Button.tsx';
import { Panel } from './Panel.tsx';
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from './Tabs.tsx';
import { openFileInScriptEditor, studioStore } from '../state/studioStore.ts';
import { ProjectSplitBrowser } from './ProjectFileTree.tsx';
import { useTreeFiles } from './useTreeFiles.ts';
import { WorldStatePanel } from './WorldStatePanel.tsx';
import { useTranslation } from '../locales/index.ts';

export function BottomDockPane() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const files = useTreeFiles();
  const [activeTab, setActiveTab] = useState('assets');
  const [selectedFile, setSelectedFile] = useState(snap.activeScriptPath);

  const logToShowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (snap.logToShow === null) return;
    if (activeTab !== 'console') {
      // The entries are in the page only once the tab is shown.
      setActiveTab('console');
      return;
    }
    logToShowRef.current?.scrollIntoView({ block: 'start' });
    studioStore.logToShow = null;
  }, [snap.logToShow, activeTab]);

  return (
    <Panel className="bg-studio-canvas">
      <TabsRoot
        value={activeTab}
        onValueChange={setActiveTab}
        variant="chrome"
        size="xs"
        className="h-full"
      >
        <div className="flex items-center justify-between border-b border-studio-border bg-studio-sidebar pr-2">
          <TabsList aria-label={t('dock.title')}>
            <TabsTrigger
              value="assets"
              icon={<FolderOpen className="size-3" />}
              badge={files.length}
            >
              {t('dock.projectFiles')}
            </TabsTrigger>
            <TabsTrigger
              value="console"
              icon={<Terminal className="size-3" />}
              badge={snap.logs.length}
            >
              {t('dock.console')}
            </TabsTrigger>
            <TabsTrigger value="store" icon={<Database className="size-3" />}>
              {t('dock.worldState')}
            </TabsTrigger>
          </TabsList>

          {activeTab === 'console' && (
            <Button
              size="xs"
              variant="ghost"
              leftIcon={<Trash2 className="size-3" />}
              onClick={() => {
                studioStore.logs = [];
              }}
            >
              {t('dock.clear')}
            </Button>
          )}
        </div>

        <TabsContent value="store" className="flex-1 min-h-0 overflow-y-auto bg-studio-canvas">
          <WorldStatePanel />
        </TabsContent>

        <TabsContent value="assets" forceMount className="flex-1 min-h-0 overflow-hidden bg-studio-canvas">
          <ProjectSplitBrowser
            key={snap.project.id}
            rootLabel={snap.project.manifest.name}
            files={files}
            dirtyFiles={snap.dirtyFiles}
            selectedPath={selectedFile}
            onSelectFile={(path) => {
              setSelectedFile(path);
              studioStore.previewedFile = path;
            }}
            onOpenFile={(path) => {
              studioStore.previewedFile = null;
              openFileInScriptEditor(studioStore, path);
            }}
          />
        </TabsContent>

        <TabsContent value="console" className="flex-1 min-h-0 overflow-y-auto p-2 font-mono text-xs bg-studio-canvas">
          {snap.logs.length === 0 ? (
            <div className="py-4 text-center text-studio-muted">{t('dock.consoleEmpty')}</div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {snap.logs.map((entry) => (
                <div
                  key={entry.id}
                  ref={entry.id === snap.logToShow ? logToShowRef : undefined}
                  className="flex items-start gap-2 rounded px-2 py-0.5 hover:bg-studio-subtle"
                >
                  <span className="text-studio-muted shrink-0">{entry.timestamp}</span>
                  <Badge
                    size="xs"
                    variant={
                      entry.level === 'error'
                        ? 'rose'
                        : entry.level === 'warning'
                          ? 'amber'
                          : entry.level === 'success'
                            ? 'emerald'
                            : 'cyan'
                    }
                  >
                    {entry.source}
                  </Badge>
                  <span className="text-studio-fg break-all whitespace-pre-wrap">{entry.message}</span>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
      </TabsRoot>
    </Panel>
  );
}
