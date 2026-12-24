import { describe, expect, it } from 'vitest';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import { createStudioStore, loadProjectIntoStore, updateTextFile } from './studioStore.ts';
import { THEME_FILE } from '@periberri/builder';
import { getThemeValue, setThemeValue } from './uiTheme.ts';

function openBlankProject() {
  const store = createStudioStore();
  loadProjectIntoStore(store, createProjectFromTemplate('blank', 'Theme'));
  return store;
}

describe('the theme file', () => {
  it('is made by the first change, and holds only what was changed', () => {
    const store = openBlankProject();
    setThemeValue(store, ['tokens', 'accentColor'], '#ff0000');
    setThemeValue(store, ['elements', 'start', 'hovered', 'opacity'], 0.5);
    const text = () => store.project.files[THEME_FILE]!.content;
    expect(store.dirtyFiles).toContain(THEME_FILE);
    expect(getThemeValue(text(), ['tokens'])).toEqual({ accentColor: '#ff0000' });
    expect(getThemeValue(text(), ['elements', 'start', 'hovered', 'opacity'])).toBe(0.5);

    setThemeValue(store, ['elements', 'start', 'hovered', 'opacity'], undefined);
    expect(getThemeValue(text(), ['elements'])).toBeUndefined();
  });

  it('is left alone while someone is in the middle of typing in it', () => {
    const store = openBlankProject();
    setThemeValue(store, ['tokens', 'accentColor'], '#ff0000');
    updateTextFile(store, THEME_FILE, 'tokens: [');
    setThemeValue(store, ['tokens', 'accentColor'], '#00ff00');
    expect(store.project.files[THEME_FILE]!.content).toBe('tokens: [');
  });
});
