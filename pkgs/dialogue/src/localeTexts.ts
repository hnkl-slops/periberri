import { AssetManager } from '@periberri/asset';
import { computeStringId } from './compiler.ts';
import { decodeLocaleTable } from './localeTable.ts';

/** A text of `locales/*.ftl`, with the values for its `{ $name }`. A value may be a text itself. */
export interface LocaleMessage {
  readonly id: string;
  readonly vars?: Readonly<Record<string, string | number | LocaleMessage>>;
}

/** The part of the `AssetStorage` of `@periberri/hal` that holds the packs. */
interface PakSource {
  readPak(name: string): Promise<Uint8Array>;
}

/** The words of a game in all its languages, from the `lang-<locale>.pak` that `@periberri/builder` makes. */
export class LocaleTexts<Locale extends string> {
  /** The language the texts are given in. */
  locale: Locale;
  private readonly locales: readonly Locale[];
  private readonly tables = new Map<Locale, ReadonlyMap<number, string>>();

  /** The texts are given in the first of `locales` until `locale` is set. Without any, no text is found. */
  constructor(locales: readonly Locale[]) {
    this.locales = locales;
    this.locale = locales[0]!;
  }

  /** Whether `open` has read every language. */
  get ready(): boolean {
    return this.tables.size === this.locales.length;
  }

  async open(storage: PakSource): Promise<void> {
    const assets = new AssetManager();
    for (const locale of this.locales) {
      assets.mountLocalePak(locale, await storage.readPak(`lang-${locale}.pak`));
      assets.setActiveLocale(locale);
      this.tables.set(locale, decodeLocaleTable(assets.getSlice('locale/strings.pllt')!));
    }
  }

  supports(locale: string): locale is Locale {
    return (this.locales as readonly string[]).includes(locale);
  }

  /** The text for an id of the compiled script, or undefined for an id that has none. */
  find(stringId: number): string | undefined {
    return this.tables.get(this.locale)?.get(stringId);
  }

  get(id: string, vars: LocaleMessage['vars'] = {}): string {
    const text = this.find(computeStringId(id));
    if (text === undefined) throw new Error(`No text "${id}" in "${this.locale}"`);
    return text.replace(/\{\s*\$(\w+)\s*\}/g, (_whole, name: string) => {
      const value = vars[name];
      if (value === undefined) throw new Error(`"${id}" needs a value for "${name}"`);
      return typeof value === 'object' ? this.say(value) : String(value);
    });
  }

  say({ id, vars }: LocaleMessage): string {
    return this.get(id, vars);
  }
}
