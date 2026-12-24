type Texts = { readonly [key: string]: string | Texts };

/** The keys of a dictionary as dotted paths, such as `common.cancel`. */
export type TranslationKeys<T extends Texts> = {
  [K in keyof T & string]: T[K] extends Texts ? `${K}.${TranslationKeys<T[K]>}` : K;
}[keyof T & string];

/** A dictionary in another language: the same keys as `T`, with any text. */
export type Translated<T extends Texts> = {
  readonly [K in keyof T]: T[K] extends Texts ? Translated<T[K]> : string;
};

export type TranslationParams = Readonly<Record<string, string | number>>;

/** Looks up `key` in `texts` and puts `params` in the place of `{{name}}`. */
export function translateText(texts: Texts, key: string, params: TranslationParams = {}): string {
  let found: string | Texts | undefined = texts;
  for (const part of key.split('.')) {
    found = typeof found === 'object' ? found[part] : undefined;
  }
  if (typeof found !== 'string') {
    console.warn(`Missing translation key: ${key}`);
    return key;
  }
  return found.replace(/\{\{(.+?)\}\}/g, (placeholder, name: string) => String(params[name] ?? placeholder));
}
