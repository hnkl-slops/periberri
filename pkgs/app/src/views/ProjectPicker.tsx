import {
  CheckCircle2,
  FolderOpen,
  RefreshCw,
  TriangleAlert,
  XCircle,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useSnapshot } from 'valtio';
import { Button } from '../components/Button.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { Input } from '../components/Input.tsx';
import { Section } from '../components/Panel.tsx';
import { chooseFolder, isTauriEnvironment } from '../bridge/tauriBridge.ts';
import { HelpLinks } from '../components/HelpLinks.tsx';
import { PROJECT_TEMPLATE_IDS } from '../data/projectTemplates.ts';
import { slugifyProjectName } from '@periberri/builder';
import {
  listExamplePaths,
  openNewProjectFromTemplate,
  openProjectFolder,
  refreshDoctorDiagnostics,
  studioStore,
} from '../state/studioStore.ts';
import type { DoctorStatus, ProjectTemplateId } from '../types/project.ts';
import { useTranslation } from '../locales/index.ts';

const STATUS_ICONS: Record<DoctorStatus, ReactNode> = {
  ok: <CheckCircle2 className="size-3.5 text-studio-success" />,
  warning: <TriangleAlert className="size-3.5 text-studio-warm" />,
  missing: <XCircle className="size-3.5 text-studio-danger" />,
};

function FolderRow({ name, rootPath }: { name: string; rootPath: string }) {
  return (
    <button
      type="button"
      onClick={() => void openProjectFolder(studioStore, rootPath)}
      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-studio-fg transition-colors hover:bg-studio-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50"
      title={rootPath}
    >
      <FolderOpen className="size-3.5 shrink-0 text-studio-muted" />
      <span className="truncate">{name}</span>
    </button>
  );
}

function ErrorMessage({ children }: { children: string }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 text-xs leading-relaxed text-studio-danger [overflow-wrap:anywhere]"
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      {children}
    </p>
  );
}

/** Opens an existing project folder or creates one from a template. */
export function ProjectPicker() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const canUseDisk = isTauriEnvironment();
  const [template, setTemplate] = useState<ProjectTemplateId>('blank');
  const [name, setName] = useState('');
  const [parentFolder, setParentFolder] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState('');
  const [checking, setChecking] = useState(false);

  const refreshEnvironment = () => {
    setChecking(true);
    void refreshDoctorDiagnostics(studioStore).finally(() => setChecking(false));
  };

  useEffect(() => {
    if (!studioStore.doctorReport) refreshEnvironment();
  }, []);

  const newProjectPath = `${(parentFolder.trim() || snap.projectsRoot).replace(/\/$/, '')}/${slugifyProjectName(name)}`;
  const examplePaths = listExamplePaths(snap.examplesRoot);

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-6">
        <Section title={t('picker.openProject')} ruled={false}>
          {snap.openError && <ErrorMessage>{snap.openError}</ErrorMessage>}

          {canUseDisk ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void openProjectFolder(studioStore, folderPath.trim());
              }}
            >
              <Input
                wrapperClassName="flex-1"
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
                placeholder="/path/to/project"
                aria-label={t('picker.folderPath')}
              />
              <Button type="submit" disabled={!folderPath.trim()}>
                {t('common.open')}
              </Button>
              <Button
                onClick={async () => {
                  const chosen = await chooseFolder(folderPath.trim() || snap.projectsRoot);
                  if (chosen !== null) void openProjectFolder(studioStore, chosen);
                }}
              >
                {t('picker.chooseFolder')}
              </Button>
            </form>
          ) : (
            <p className="text-xs leading-relaxed text-studio-secondary">
              {t('picker.browserLimit')}
            </p>
          )}

          {snap.sessionProjects.length > 0 && (
            <div>
              <h4 className="mb-1 px-2 text-xs text-studio-muted">{t('picker.thisSession')}</h4>
              {snap.sessionProjects.map((p) => (
                <FolderRow key={p.rootPath} {...p} />
              ))}
            </div>
          )}

          {snap.browserProjects.length > 0 && (
            <div>
              <h4 className="mb-1 px-2 text-xs text-studio-muted">{t('picker.inThisBrowser')}</h4>
              {snap.browserProjects.map((p) => (
                <FolderRow key={p.rootPath} {...p} />
              ))}
            </div>
          )}

          <div>
            <h4 className="mb-1 px-2 text-xs text-studio-muted">{t('picker.examples')}</h4>
            {examplePaths.length > 0 ? (
              examplePaths.map((path) => (
                <FolderRow key={path} name={path.split('/').pop()!} rootPath={path} />
              ))
            ) : (
              <p className="px-2 text-xs text-studio-secondary">{t('picker.noExamples')}</p>
            )}
          </div>
        </Section>

        <Section
          title={t('picker.environment')}
          ruled={false}
          meta={
            snap.doctorReport &&
            `${snap.doctorReport.hostOs} / ${snap.doctorReport.hostArch}`
          }
          actions={
            <IconButton
              size="xs"
              label={t('picker.checkAgain')}
              disabled={checking}
              onClick={refreshEnvironment}
            >
              <RefreshCw className={checking ? 'animate-spin' : undefined} />
            </IconButton>
          }
        >
          <ul className="flex flex-col gap-2.5">
            {snap.doctorReport?.checks.map((check) => (
              <li key={check.id} className="flex items-start gap-2 text-xs">
                <span className="mt-0.5 shrink-0">{STATUS_ICONS[check.status]}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium text-studio-fg">{check.label}</span>
                  {check.version && (
                    <span className="ml-2 text-studio-muted">{check.version}</span>
                  )}
                  <span className="block leading-relaxed text-studio-secondary">{check.detail}</span>
                  <HelpLinks links={check.links ?? []} />
                </span>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      <Section title={t('picker.createProject')} ruled={false}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void openNewProjectFromTemplate(studioStore, template, name, parentFolder).then(setCreateError);
          }}
        >
          <label className="flex flex-col gap-1.5 text-xs text-studio-secondary">
            {t('common.name')}
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('picker.namePlaceholder')} />
          </label>

          <fieldset>
            <legend className="mb-1.5 text-xs text-studio-secondary">{t('picker.template')}</legend>
            <div className="flex flex-col gap-1">
              {PROJECT_TEMPLATE_IDS.map((id) => (
                <label
                  key={id}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-studio-subtle/60 has-checked:bg-studio-subtle"
                >
                  <input
                    type="radio"
                    name="project-template"
                    className="mt-0.5 accent-studio-accent-ink"
                    checked={id === template}
                    onChange={() => setTemplate(id)}
                  />
                  <span>
                    <span className="block text-xs font-medium text-studio-fg">{t(`templates.${id}.title`)}</span>
                    <span className="block text-xs leading-relaxed text-studio-secondary">
                      {t(`templates.${id}.description`)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {canUseDisk && (
            <div className="flex flex-col gap-1.5 text-xs text-studio-secondary">
              {t('picker.saveIn')}
              <div className="flex items-center gap-2">
                <Input
                  wrapperClassName="flex-1"
                  value={parentFolder}
                  onChange={(e) => setParentFolder(e.target.value)}
                  placeholder={snap.projectsRoot}
                  aria-label={t('picker.saveIn')}
                />
                <Button
                  onClick={async () => {
                    const chosen = await chooseFolder(parentFolder.trim() || snap.projectsRoot);
                    if (chosen !== null) setParentFolder(chosen);
                  }}
                >
                  {t('picker.chooseFolder')}
                </Button>
              </div>
              <span className="text-studio-muted [overflow-wrap:anywhere]">{newProjectPath}</span>
            </div>
          )}

          {createError && <ErrorMessage>{createError}</ErrorMessage>}

          <Button type="submit" variant="primary" disabled={!name.trim()} className="self-start">
            {t('picker.create')}
          </Button>
        </form>
      </Section>
    </div>
  );
}
