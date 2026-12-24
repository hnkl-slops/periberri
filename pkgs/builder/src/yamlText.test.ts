import { describe, expect, it } from 'vitest';
import { parseYaml, setYamlValue } from './yamlText.ts';

describe('setYamlValue', () => {
  it('fills an empty file with the mappings a value needs', () => {
    expect(parseYaml(setYamlValue('', ['tokens', 'accentColor'], '#ff0000'))).toEqual({ tokens: { accentColor: '#ff0000' } });
  });

  it('removes a value with the mappings that only held it, and keeps the comments of the rest', () => {
    const source = '# Look\ntokens:\n  baseFontSize: 14 # small\nelements:\n  start:\n    hovered:\n      opacity: 0.5\n';
    expect(setYamlValue(source, ['elements', 'start', 'hovered', 'opacity'], undefined)).toBe(
      '# Look\ntokens:\n  baseFontSize: 14 # small\n',
    );
    expect(setYamlValue(source, ['elements', 'other'], undefined)).toBe(source);
    expect(setYamlValue('a:\n  b: 1\n', ['a', 'b'], undefined)).toBe('');
  });
});
