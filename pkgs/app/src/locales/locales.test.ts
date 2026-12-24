import { describe, expect, it } from 'vitest';
import { en } from './en.ts';
import { ja } from './ja.ts';

/** Every key with the names of the values its text takes. The types check that both have the same keys. */
function collectParams(texts: object, prefix = ''): Record<string, string[]> {
  return Object.assign(
    {},
    ...Object.entries(texts).map(([key, value]: [string, unknown]) =>
      typeof value === 'string'
        ? { [prefix + key]: [...value.matchAll(/\{\{(.+?)\}\}/g)].map((match) => match[1]!).toSorted() }
        : collectParams(value as object, `${prefix}${key}.`),
    ),
  );
}

describe('texts of the screens', () => {
  it('take the same values in every language', () => {
    expect(collectParams(ja)).toEqual(collectParams(en));
  });
});
