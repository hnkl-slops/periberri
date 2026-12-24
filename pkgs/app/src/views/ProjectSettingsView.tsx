import { resolveBuildSettings, SCREEN_ORIENTATIONS, TITLE_BAR_MODES, type ProjectManifest } from '@periberri/builder';
import { useSnapshot } from 'valtio';
import { chooseFolder, isTauriEnvironment } from '../bridge/tauriBridge.ts';
import { AppIconSelect } from '../components/AppIconSelect.tsx';
import { AspectRatioSelect } from '../components/AspectRatioSelect.tsx';
import { Button } from '../components/Button.tsx';
import { ColorInput } from '../components/ColorInput.tsx';
import { Field } from '../components/Field.tsx';
import { Input } from '../components/Input.tsx';
import { LanguageList } from '../components/LanguageList.tsx';
import { OptionCards } from '../components/OptionCards.tsx';
import { Panel, PanelHeader, Section } from '../components/Panel.tsx';
import { SearchSelect } from '../components/SearchSelect.tsx';
import { Select } from '../components/Select.tsx';
import { Switch } from '../components/Switch.tsx';
import { listSceneFiles } from '../data/studioProject.ts';
import { TitleBarPicture } from '../components/TitleBarPicture.tsx';
import { useTranslation } from '../locales/index.ts';
import { setAspectRatio, setManifestValue, studioStore } from '../state/studioStore.ts';

const ORIENTATION_LABELS = {
  any: 'projectSettings.orientationAny',
  portrait: 'projectSettings.orientationPortrait',
  landscape: 'projectSettings.orientationLandscape',
} as const;

const TITLE_BAR_LABELS = {
  immersive: { label: 'projectSettings.titleBarImmersive', description: 'projectSettings.titleBarImmersiveHint' },
  reserved: { label: 'projectSettings.titleBarReserved', description: 'projectSettings.titleBarReservedHint' },
} as const;

/** Edits what `periberri.yaml` says about the project as a whole. How it is built is in the Release tab. */
export function ProjectSettingsView() {
  const t = useTranslation();
  const { project } = useSnapshot(studioStore);
  const { manifest, scene, files, rootPath } = project;
  const { mobile, desktop } = manifest.display;
  const { bundle } = resolveBuildSettings(manifest as ProjectManifest, rootPath.split(/[\\/]/).pop()!);

  return (
    <Panel className="bg-studio-canvas">
      <PanelHeader title={t('projectSettings.title')} subtitle="periberri.yaml" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-6">
          <Section title={t('projectSettings.general')}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t('projectSettings.name')}>
                <Input value={manifest.name} onChange={(e) => setManifestValue(studioStore, ['name'], e.target.value)} />
              </Field>
              <Field label={t('projectSettings.version')}>
                <Input
                  value={manifest.version}
                  placeholder="0.1.0"
                  onChange={(e) => setManifestValue(studioStore, ['version'], e.target.value)}
                />
              </Field>
              <Field label={t('projectSettings.bundleIdentifier')}>
                <Input
                  value={manifest.bundle?.identifier ?? ''}
                  placeholder={bundle.bundleId}
                  onChange={(e) => setManifestValue(studioStore, ['bundle', 'identifier'], e.target.value)}
                />
              </Field>
              <div className="flex flex-col gap-1.5 text-xs text-studio-secondary">
                {t('projectSettings.entryScene')}
                <SearchSelect
                  aria-label={t('projectSettings.entryScene')}
                  placeholder={manifest.entryScene}
                  value={manifest.entryScene}
                  options={listSceneFiles([...Object.keys(files), ...(scene ? [scene.path] : [])]).map((path) => ({
                    value: path,
                    label: path.split('/').at(-1)!,
                  }))}
                  onChange={(path) => setManifestValue(studioStore, ['entryScene'], path)}
                />
              </div>
              <div className="flex flex-col gap-1.5 text-xs text-studio-secondary">
                {t('projectSettings.iconFile')}
                <AppIconSelect
                  rootPath={rootPath}
                  aria-label={t('projectSettings.iconFile')}
                  value={manifest.bundle?.icon ?? ''}
                  onChange={(path) => setManifestValue(studioStore, ['bundle', 'icon'], path)}
                />
              </div>
            </div>
          </Section>

          <Section title={t('projectSettings.display')}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 text-xs text-studio-secondary">
                {t('projectSettings.orientation')}
                <Select
                  aria-label={t('projectSettings.orientation')}
                  value={mobile.orientation}
                  options={SCREEN_ORIENTATIONS.map((orientation) => ({
                    value: orientation,
                    label: t(ORIENTATION_LABELS[orientation]),
                  }))}
                  onChange={(orientation) => setManifestValue(studioStore, ['display', 'mobile', 'orientation'], orientation)}
                />
              </div>
              <div className="flex flex-col gap-1.5 text-xs text-studio-secondary">
                {t('projectSettings.aspectRatio')}
                <AspectRatioSelect
                  aria-label={t('projectSettings.aspectRatio')}
                  value={desktop.aspectRatio}
                  onChange={(aspectRatio) => setAspectRatio(studioStore, aspectRatio)}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5 text-xs text-studio-secondary">
              {t('projectSettings.titleBar')}
              <OptionCards
                label={t('projectSettings.titleBar')}
                value={desktop.titleBar}
                options={TITLE_BAR_MODES.map((mode) => ({
                  value: mode,
                  label: t(TITLE_BAR_LABELS[mode].label),
                  description: t(TITLE_BAR_LABELS[mode].description),
                  picture: <TitleBarPicture mode={mode} />,
                }))}
                onChange={(mode) => setManifestValue(studioStore, ['display', 'desktop', 'titleBar'], mode === 'immersive' ? undefined : mode)}
              />
            </div>
            {desktop.aspectRatio !== '' && (
              <ColorInput
                className="gap-1.5"
                label={t('projectSettings.letterboxColor')}
                isOpaque
                value={desktop.letterboxColor}
                onChange={(color) => setManifestValue(studioStore, ['display', 'desktop', 'letterboxColor'], color)}
              />
            )}
          </Section>

          <Section title={t('languages.title')}>
            <LanguageList />
          </Section>

          <Section title={t('projectSettings.compiler')}>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field label={t('projectSettings.perryDir')}>
                  <Input
                    value={manifest.build.perryDir}
                    placeholder={t('projectSettings.perryDirDefault')}
                    onChange={(e) => setManifestValue(studioStore, ['build', 'perryDir'], e.target.value || undefined)}
                  />
                </Field>
              </div>
              {isTauriEnvironment() && (
                <Button
                  onClick={async () => {
                    const chosen = await chooseFolder(manifest.build.perryDir || rootPath);
                    if (chosen !== null) setManifestValue(studioStore, ['build', 'perryDir'], chosen);
                  }}
                >
                  {t('picker.chooseFolder')}
                </Button>
              )}
            </div>
            <p className="text-xs leading-relaxed text-studio-muted">{t('projectSettings.perryDirHint')}</p>
          </Section>

          <Section title={t('projectSettings.integrations')}>
            <Switch
              label="Steamworks"
              checked={manifest.extensions.steamworks.enabled}
              onCheckedChange={(checked) => setManifestValue(studioStore, ['extensions', 'steamworks', 'enabled'], checked)}
            />
            {manifest.extensions.steamworks.enabled && (
              <Field label={t('projectSettings.steamAppId')}>
                <Input
                  value={manifest.extensions.steamworks.appId}
                  onChange={(e) => setManifestValue(studioStore, ['extensions', 'steamworks', 'appId'], e.target.value)}
                />
              </Field>
            )}
          </Section>
        </div>
      </div>
    </Panel>
  );
}
