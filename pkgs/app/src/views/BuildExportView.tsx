import { resolveBuildSettings, type ProjectManifest } from '@periberri/builder';
import { useState } from 'react';
import { useSnapshot } from 'valtio';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { Input } from '../components/Input.tsx';
import { OptionCards } from '../components/OptionCards.tsx';
import { Panel, PanelHeader, Section } from '../components/Panel.tsx';
import { Switch } from '../components/Switch.tsx';
import { toast } from '../components/Toast.tsx';
import { isTauriEnvironment, runPerryCompile } from '../bridge/tauriBridge.ts';
import { HelpLinks } from '../components/HelpLinks.tsx';
import {
  appendLog,
  refreshDoctorDiagnostics,
  runProjectBuild,
  setManifestValue,
  studioStore,
  toggleBuildTarget,
  writeProjectBuild,
} from '../state/studioStore.ts';
import type { TargetPlatformId } from '../types/project.ts';
import { useTranslation } from '../locales/index.ts';

const TARGETS: ReadonlyArray<{ id: TargetPlatformId; label: string }> = [
  { id: 'macos', label: 'macOS' },
  { id: 'windows', label: 'Windows' },
  { id: 'linux', label: 'Linux' },
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'web', label: 'Web' },
];

const PACKAGING_MODES = [
  {
    id: 'embedded',
    labelKey: 'build.insideExecutable',
    descriptionKey: 'build.insideExecutableHint',
  },
  {
    id: 'external-mmap',
    labelKey: 'build.nextToExecutable',
    descriptionKey: 'build.nextToExecutableHint',
  },
] as const;

function createEncryptionKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export function BuildExportView() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const [building, setBuilding] = useState(false);
  const [buildFailed, setBuildFailed] = useState(false);
  const [buildLogs, setBuildLogs] = useState<string[]>([]);

  const manifest = snap.project.manifest;
  const canBuild = isTauriEnvironment();
  const settings = resolveBuildSettings(manifest as ProjectManifest, snap.project.rootPath.split(/[\\/]/).pop()!);

  const selectedTargets = TARGETS.filter((t) => manifest.targets[t.id]);

  const handleBuildAll = async () => {
    setBuilding(true);
    setBuildFailed(false);
    setBuildLogs([]);

    const built = runProjectBuild(studioStore);
    if (!built.ok) {
      setBuilding(false);
      setBuildFailed(true);
      toast({
        variant: 'error',
        title: t('build.aborted'),
        description: t('build.fixAssetsFirst'),
      });
      return;
    }

    const packed = await writeProjectBuild(studioStore);
    if (!packed.ok) {
      setBuildLogs(packed.logs);
      setBuilding(false);
      setBuildFailed(true);
      toast({
        variant: 'error',
        title: t('build.aborted'),
        description: t('build.seeOutput'),
      });
      return;
    }

    const rootPath = studioStore.project.rootPath;
    const combined: string[] = [`Output directory: ${rootPath}/dist`, ...packed.logs];

    let allOk = true;
    const builtArtifacts: string[] = [];

    for (const target of selectedTargets) {
      const res = await runPerryCompile(rootPath, target.id, settings);
      if (!res.ok) {
        allOk = false;
      } else if (res.bundlePath) {
        builtArtifacts.push(res.bundlePath);
      }
      combined.push(`$ ${res.command}`, ...res.logs);
      appendLog(
        studioStore,
        'Tauri',
        res.ok ? 'success' : 'error',
        `${res.command} -> ${res.ok ? res.bundlePath ?? 'OK' : 'FAILED'}`,
      );
    }

    setBuildLogs(combined);
    setBuildFailed(!allOk);
    setBuilding(false);
    if (!allOk) void refreshDoctorDiagnostics(studioStore);
    toast({
      variant: allOk ? 'success' : 'error',
      title: allOk
        ? t('build.built', { count: selectedTargets.length })
        : t('build.finishedWithErrors'),
      description: allOk
        ? builtArtifacts[0] ?? `${rootPath}/dist`
        : t('build.seeOutput'),
    });
  };

  const windowsSdk = manifest.targets.windows
    ? snap.doctorReport?.checks.find((check) => check.id === 'windows-sdk' && check.status === 'missing')
    : undefined;

  const unavailableReason = canBuild
    ? selectedTargets.length === 0
      ? t('build.selectPlatform')
      : null
    : t('build.needsDesktopApp');

  return (
    <Panel className="bg-studio-canvas">
      <PanelHeader
        title={t('build.title')}
        subtitle={unavailableReason ?? `${snap.project.rootPath}/dist`}
        actions={
          <Button
            size="xs"
            variant="primary"
            loading={building}
            disabled={unavailableReason !== null}
            onClick={() => void handleBuildAll()}
          >
            {t('build.build')}
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-6">
          <Section title={t('build.platforms')}>
            <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
              {TARGETS.map((target) => (
                <Switch
                  key={target.id}
                  label={target.label}
                  checked={manifest.targets[target.id]}
                  onCheckedChange={(checked) =>
                    toggleBuildTarget(studioStore, target.id, checked)
                  }
                />
              ))}
            </div>
            {windowsSdk && (
              <div role="alert" className="mt-4 text-xs leading-relaxed text-studio-secondary">
                {windowsSdk.detail}
                <HelpLinks links={windowsSdk.links ?? []} />
              </div>
            )}
          </Section>

          <Section title={t('build.signing')}>
            <Field label={t('build.signingIdentity')}>
              <Input
                value={manifest.bundle?.macosSignIdentity ?? ''}
                placeholder="- (ad-hoc)"
                onChange={(e) =>
                  setManifestValue(studioStore, ['bundle', 'macosSignIdentity'], e.target.value)
                }
              />
            </Field>
          </Section>

          <Section title={t('build.assetArchives')}>
            <OptionCards
              label={t('build.whereToPut')}
              value={manifest.packaging.nativeMode}
              options={PACKAGING_MODES.map((mode) => ({ value: mode.id, label: t(mode.labelKey), description: t(mode.descriptionKey) }))}
              onChange={(mode) => setManifestValue(studioStore, ['packaging', 'nativeMode'], mode)}
            />

            <Switch
              label={t('build.encrypt')}
              checked={manifest.encryption.enabled}
              onCheckedChange={(checked) => {
                if (checked && !manifest.encryption.keyHex) {
                  setManifestValue(studioStore, ['encryption', 'keyHex'], createEncryptionKey());
                }
                setManifestValue(studioStore, ['encryption', 'enabled'], checked);
                runProjectBuild(studioStore);
              }}
            />
            {manifest.encryption.enabled && (
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Field label={t('build.key')}>
                    <Input
                      value={manifest.encryption.keyHex}
                      onChange={(e) =>
                        setManifestValue(studioStore, ['encryption', 'keyHex'], e.target.value)
                      }
                    />
                  </Field>
                </div>
                <Button
                  onClick={() => {
                    setManifestValue(studioStore, ['encryption', 'keyHex'], createEncryptionKey());
                    runProjectBuild(studioStore);
                  }}
                >
                  {t('build.newKey')}
                </Button>
              </div>
            )}
          </Section>

          {buildLogs.length > 0 && (
            <Section title={t('build.output')} meta={buildFailed ? t('build.failed') : undefined}>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-studio-sidebar p-3 font-mono text-xs leading-relaxed text-studio-fg">
                {buildLogs.join('\n')}
              </pre>
            </Section>
          )}
        </div>
      </div>
    </Panel>
  );
}
