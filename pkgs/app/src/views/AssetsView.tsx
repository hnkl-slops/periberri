import { AlertCircle, AlertTriangle, Package } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { Button } from '../components/Button.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { Panel, PanelHeader, Section } from '../components/Panel.tsx';
import { toast } from '../components/Toast.tsx';
import {
  runProjectBuild,
  studioStore,
  writeProjectBuild,
} from '../state/studioStore.ts';
import { useTranslation } from '../locales/index.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AssetsView() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const buildOut = studioStore.buildOutput;
  const totalBytes = snap.buildBreakdown.reduce((sum, s) => sum + s.bytes, 0);

  const handlePack = async () => {
    const res = runProjectBuild(studioStore);
    if (!res.ok) {
      toast({ variant: 'error', title: t('assets.packingFailed'), description: t('assets.seeDiagnostics') });
      return;
    }
    const { ok } = await writeProjectBuild(studioStore);
    toast(
      ok
        ? {
            variant: 'success',
            title: t('assets.packed'),
            description: `${studioStore.project.rootPath}/dist`,
          }
        : {
            variant: 'warning',
            title: t('assets.memoryOnly'),
            description: t('assets.memoryOnlyHint'),
          },
    );
  };

  return (
    <Panel className="bg-studio-canvas">
      <PanelHeader
        title={t('assets.title')}
        subtitle={snap.lastBuiltAt ? t('assets.packedAt', { time: snap.lastBuiltAt }) : undefined}
        actions={
          <Button size="xs" variant="primary" onClick={() => void handlePack()}>
            {t('assets.pack')}
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-6">
          <Section title={t('assets.archiveSize')} meta={t('assets.uncompressed')}>
            {totalBytes > 0 ? (
              <>
                <div className="flex h-2.5 w-full gap-px overflow-hidden rounded-full bg-studio-subtle">
                  {snap.buildBreakdown.map((seg) => (
                    <div
                      key={seg.id}
                      style={{ flexGrow: seg.bytes }}
                      className={`${seg.colorClass} min-w-1`}
                    />
                  ))}
                </div>
                <dl className="flex flex-wrap gap-x-8 gap-y-2 text-xs">
                  {snap.buildBreakdown.map((seg) => (
                    <div key={seg.id} className="flex items-center gap-2">
                      <span className={`size-2 rounded-full ${seg.colorClass}`} />
                      <dt className="text-studio-secondary">{t(`assets.${seg.id}`)}</dt>
                      <dd className="tabular-nums text-studio-fg">{formatBytes(seg.bytes)}</dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : (
              <EmptyState
                icon={<Package />}
                title={t('assets.nothingToPack')}
                description={t('assets.nothingToPackHint')}
              />
            )}
            <p className="text-xs leading-relaxed text-studio-secondary">
              {t('assets.textOnly')}
            </p>
          </Section>

          {buildOut && totalBytes > 0 && (
            <Section title={t('assets.outputFiles')}>
              <table className="w-full text-left text-xs">
                <tbody>
                  {[
                    ['dist/boot.pak', buildOut.bootPak.byteLength] as const,
                    ...Object.entries(buildOut.localePaks).map(
                      ([loc, pak]) => [`dist/lang-${loc}.pak`, pak.byteLength] as const,
                    ),
                  ].map(([path, bytes]) => (
                    <tr key={path}>
                      <td className="py-1 font-mono text-studio-fg">{path}</td>
                      <td className="py-1 text-right tabular-nums text-studio-secondary">
                        {formatBytes(bytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          <Section title={t('assets.diagnostics')} meta={buildOut?.diagnostics.length ?? 0}>
            {buildOut && buildOut.diagnostics.length > 0 ? (
              <ul className="flex flex-col gap-2 text-xs">
                {buildOut.diagnostics.map((d, idx) => (
                  <li key={`${d.code}_${idx}`} className="flex items-start gap-2">
                    {d.severity === 'error' ? (
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-studio-danger" />
                    ) : (
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-studio-warm" />
                    )}
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {d.file && <span className="mr-2 text-studio-muted">{d.file}</span>}
                      <span className="text-studio-fg">{d.message}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-studio-secondary">
                {t('assets.noProblems')}
              </p>
            )}
          </Section>

          {buildOut && (
            <Section
              title=".periberri/assets.gen.ts"
              meta={t('assets.sceneAndLineCount', { scenes: buildOut.scenes.length, lines: buildOut.extractedLines.length })}
            >
              <pre className="max-h-72 overflow-auto rounded-md bg-studio-sidebar p-3 font-mono text-xs leading-relaxed text-studio-fg">
                {buildOut.assetsGenTs}
              </pre>
            </Section>
          )}
        </div>
      </div>
    </Panel>
  );
}
