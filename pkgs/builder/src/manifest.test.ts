import { describe, expect, it } from 'vitest';
import { decodeProjectManifest, parseManifestYaml, setManifestYamlValue, setLocalesStatement } from './manifest.ts';

describe('periberri.yaml', () => {
  it('rejects text that is not a mapping', () => {
    expect(() => parseManifestYaml('- a\n- b\n')).toThrow('mapping');
    expect(() => parseManifestYaml('')).toThrow('mapping');
    expect(() => parseManifestYaml('name: [')).toThrow();
  });

  it('changes one value and keeps the comments around it', () => {
    const source = '# My game\nname: Demo # shown in the title bar\ntargets:\n  web: true\n';
    expect(setManifestYamlValue(source, ['targets', 'macos'], true)).toBe(
      '# My game\nname: Demo # shown in the title bar\ntargets:\n  web: true\n  macos: true\n',
    );
  });

  it('adds the mappings a new value needs', () => {
    const changed = setManifestYamlValue('name: Demo\nextensions:\n', ['extensions', 'steamworks', 'enabled'], true);
    expect(parseManifestYaml(changed)).toEqual({ name: 'Demo', extensions: { steamworks: { enabled: true } } });
  });
});

describe('decodeProjectManifest', () => {
  it('treats absent options as disabled', () => {
    const manifest = decodeProjectManifest({ name: 'demo' });
    expect(manifest.encryption.enabled).toBe(false);
    expect(manifest.targets.web).toBe(false);
    expect(manifest.extensions.steamworks.enabled).toBe(false);
    expect(manifest.bundle).toBeUndefined();
  });

  it('gives a project without locales only its default locale', () => {
    expect(decodeProjectManifest({ defaultLocale: 'ja' }).locales).toEqual(['ja']);
    expect(decodeProjectManifest({}).locales).toEqual(['en']);
  });

  it('takes the first declared locale as the default when none is named', () => {
    expect(decodeProjectManifest({ locales: ['ja', 'en'] }).defaultLocale).toBe('ja');
  });

  it('ignores a template it does not know', () => {
    expect(decodeProjectManifest({ template: 'rpg' }).template).toBeUndefined();
    expect(decodeProjectManifest({ template: 'blank' }).template).toBe('blank');
  });

  it('throws when the file is not a JSON object', () => {
    expect(() => decodeProjectManifest([])).toThrow(/mapping/);
  });
});

it('tells a game its languages with the default one first, also when the list leaves it out', () => {
  expect(setLocalesStatement({ defaultLocale: 'en', locales: ['ja', 'en'] })).toBe('game.setLocales(["en","ja"]);');
  expect(setLocalesStatement({ defaultLocale: 'fr', locales: ['ja'] })).toBe('game.setLocales(["fr","ja"]);');
});
