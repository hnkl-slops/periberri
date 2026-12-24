import { Database } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { Badge } from './Badge.tsx';
import { EmptyState } from './EmptyState.tsx';
import { studioStore } from '../state/studioStore.ts';
import { useTranslation } from '../locales/index.ts';
import { formatValue } from '../../scripts/nativeDevtools/formatValue.ts';

function FieldList({ values }: { values: Readonly<Record<string, unknown>> }) {
  const t = useTranslation();
  const entries = Object.entries(values);
  if (entries.length === 0) return <span className="text-studio-muted">{t('worldState.noFields')}</span>;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
      {entries.map(([key, value]) => (
        <span key={key} className="whitespace-nowrap">
          <span className="text-studio-secondary">{key}</span>{' '}
          <span className="text-studio-fg">{formatValue(value)}</span>
        </span>
      ))}
    </span>
  );
}

/** Shows the resources and tables of the running game's `app.store`, as the preview page last posted them. */
export function WorldStatePanel() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const world = snap.previewWorld;

  if (!world) {
    return (
      <EmptyState
        icon={<Database />}
        title={t('worldState.unavailable')}
        description={t('worldState.unavailableHint')}
      />
    );
  }

  if (world.resources.length === 0 && world.tables.length === 0) {
    return (
      <EmptyState
        icon={<Database />}
        title={t('worldState.empty')}
        description={t('worldState.emptyHint')}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3 p-2 font-mono text-xs">
      <div className="text-studio-muted">
        {t('worldState.storeTick', { tick: world.tick })} · {t('worldState.entities', { count: world.entityCount })}
      </div>

      {world.resources.length > 0 && (
        <section className="flex flex-col gap-0.5">
          <div className="font-sans font-medium text-studio-secondary">{t('worldState.resources')}</div>
          {world.resources.map((res) => (
            <div key={res.name} className="flex items-start gap-2 rounded px-2 py-0.5 hover:bg-studio-subtle">
              <Badge size="xs" variant="cyan">
                {res.name}
              </Badge>
              <FieldList values={res.values} />
            </div>
          ))}
        </section>
      )}

      {world.tables.length > 0 && (
        <section className="flex flex-col gap-1">
          <div className="font-sans font-medium text-studio-secondary">{t('worldState.tables')}</div>
          {world.tables.map((table) => (
            <div key={table.name} className="flex flex-col gap-0.5 rounded px-2 py-0.5">
              <div className="flex items-center gap-2">
                <Badge size="xs" variant="emerald">
                  {table.name}
                </Badge>
                <span className="text-studio-muted">{t('worldState.rows', { count: table.count })}</span>
              </div>
              {table.rows.map((row) => (
                <div key={row.entity} className="flex items-start gap-2 pl-4">
                  <span className="shrink-0 text-studio-muted">#{row.entity}</span>
                  <FieldList values={row.values} />
                </div>
              ))}
              {table.count > table.rows.length && (
                <div className="pl-4 text-studio-muted">{t('worldState.moreRows', { count: table.count - table.rows.length })}</div>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
