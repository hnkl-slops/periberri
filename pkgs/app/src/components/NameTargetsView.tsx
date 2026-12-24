import { useTranslation } from '../locales/index.ts';
import type { NamePlace, NameTargets } from '../feats/symbol-indexing/index.ts';
import { Section } from './Panel.tsx';

const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|avif|svg)$/i;
const AUDIO_FILE = /\.(?:wav|ogg|m4a|mp3|flac)$/i;

export interface NameTargetsViewProps {
  targets: NameTargets;
  onOpenPlace: (place: NamePlace) => void;
}

/** What a name of a script may stand for: its pictures and sounds, and the places in the project that write it. */
export function NameTargetsView({ targets: { assets, places }, onOpenPlace }: NameTargetsViewProps) {
  const t = useTranslation();
  const images = assets.filter(({ path }) => IMAGE_FILE.test(path));
  const others = assets.filter(({ path }) => !IMAGE_FILE.test(path));

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-4">
      {assets.length > 0 && (
        <Section title={t('script.nameAssets')} meta={assets.length}>
          {images.length > 0 && (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
              {images.map(({ path, url }) => (
                <li key={path} className="flex min-w-0 flex-col gap-1">
                  <img
                    src={url}
                    alt={path}
                    loading="lazy"
                    className="h-32 w-full rounded-md border border-studio-border bg-studio-subtle object-contain"
                  />
                  <span className="font-mono text-[11px] text-studio-secondary [overflow-wrap:anywhere]">{path}</span>
                </li>
              ))}
            </ul>
          )}
          {others.map(({ path, url }) => (
            <div key={path} className="flex flex-col gap-1">
              <span className="font-mono text-[11px] text-studio-secondary [overflow-wrap:anywhere]">{path}</span>
              {AUDIO_FILE.test(path) && <audio controls preload="none" src={url} aria-label={path} className="h-9 w-full" />}
            </div>
          ))}
        </Section>
      )}
      {places.length > 0 && (
        <Section title={t('script.namePlaces')} meta={places.length}>
          <ul className="flex flex-col gap-1">
            {places.map((place) => (
              <li key={place.kind === 'line' ? `${place.path}:${place.line}` : place.entityId}>
                <button
                  type="button"
                  onClick={() => onOpenPlace(place)}
                  className="flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-studio-subtle"
                >
                  <span className="text-xs text-studio-secondary">
                    {place.path}
                    {place.kind === 'line' && `:${place.line}`}
                  </span>
                  <span className="w-full truncate font-mono text-xs text-studio-fg">
                    {place.kind === 'line' ? place.text : t('script.entityInScene', { name: place.text })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
