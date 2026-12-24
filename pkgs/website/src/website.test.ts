import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compilePbtalk } from '@periberri/dialogue';
import { describe, expect, it } from 'vitest';
import {
  DOC_CHAPTERS,
  DOC_GROUPS,
  extractChapterHeadings,
  getDocChapter,
  searchDocs,
} from './data/docsContent.ts';
import { LANDING_CODE_TABS } from './data/landingSamples.ts';
import {
  DEMO_STORY_PBTALK,
  createArenaDemoRuntime,
  createSoundDemoRuntime,
  createStoryDemoRuntime,
  createTextDemoRuntime,
} from './lib/liveEngineDemo.ts';
import { DEFAULT_DOC_SLUG, formatHashRoute, parseHashRoute } from './lib/router.ts';
import { tokenizeCode } from './lib/tokenizer.ts';

describe('@periberri/website documentation integrity', () => {
  const EXPECTED_SLUGS = [
    'getting-started',
    'first-game',
    'studio',
    'scenes',
    'input',
    'scripting',
    'dialogue',
    'ui-and-skins',
    'languages-and-fonts',
    'rendering',
    'levels',
    'audio',
    'ai-and-npcs',
    'saving',
    'networking',
    'portable-code',
    'assets',
    'testing',
    'exporting',
    'build-automation',
    'internals-architecture',
    'internals-pak-format',
    'internals-dialogue-vm',
    'internals-render-graph',
    'internals-platform-hal',
  ] as const;

  it('includes every English chapter, guide before internals, with unique slugs and heading IDs', () => {
    expect(DOC_CHAPTERS.map((c) => c.slug)).toEqual([...EXPECTED_SLUGS]);
    expect(DOC_CHAPTERS.map((c) => c.order)).toEqual(
      Array.from({ length: EXPECTED_SLUGS.length }, (_, i) => i + 1),
    );

    for (const chapter of DOC_CHAPTERS) {
      expect(chapter.part, chapter.slug).toBe(chapter.slug.startsWith('internals-') ? 'internals' : 'guide');
    }

    for (const chapter of DOC_CHAPTERS) {
      expect(chapter.title.length).toBeGreaterThan(0);
      expect(chapter.summary.length).toBeGreaterThan(20);
      expect(chapter.blocks.length).toBeGreaterThanOrEqual(4);

      const headings = extractChapterHeadings(chapter);
      expect(headings.length).toBeGreaterThanOrEqual(2);
      const uniqueIds = new Set(headings.map((h) => h.id));
      expect(uniqueIds.size).toBe(headings.length);
    }

    const groupedCount = DOC_GROUPS.reduce((sum, g) => sum + g.chapters.length, 0);
    expect(groupedCount).toBe(DOC_CHAPTERS.length);
    expect(getDocChapter(DEFAULT_DOC_SLUG)).toBeDefined();
  });

  it('verifies every code block across all chapters preserves exact text when tokenized', () => {
    for (const chapter of DOC_CHAPTERS) {
      for (const block of chapter.blocks) {
        if (block.type !== 'code') continue;
        const lines = tokenizeCode(block.code, block.language);
        const reconstructed = lines.map((line) => line.map((t) => t.text).join('')).join('\n');
        expect(reconstructed).toBe(block.code);
      }
    }
  });
});

describe('@periberri/website code samples and commands', () => {
  it('compiles every .pbtalk snippet across LandingPage, Docs, and Live Demo with 0 errors', () => {
    const pbtalkSnippets: { label: string; source: string }[] = [
      { label: 'liveEngineDemo:DEMO_STORY_PBTALK', source: DEMO_STORY_PBTALK },
    ];

    for (const tab of LANDING_CODE_TABS) {
      if (tab.language === 'pbtalk') {
        pbtalkSnippets.push({ label: `landing:${tab.filename}`, source: tab.code });
      }
    }

    for (const chapter of DOC_CHAPTERS) {
      for (const block of chapter.blocks) {
        if (block.type === 'code' && block.language === 'pbtalk') {
          pbtalkSnippets.push({
            label: `docs:${chapter.slug}:${block.filename ?? 'inline'}`,
            source: block.code,
          });
        }
      }
    }

    expect(pbtalkSnippets.length).toBeGreaterThanOrEqual(4);

    for (const item of pbtalkSnippets) {
      const compiled = compilePbtalk(item.source, { file: item.label });
      const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
      expect(errors, `Expected 0 .pbtalk compile errors in ${item.label}`).toEqual([]);
      expect(compiled.bytecode.byteLength).toBeGreaterThan(16);
    }
  });

  it('contains zero nonexistent CLI commands across LandingPage, samples, and all chapters', () => {
    const forbidden = ['create-periberri', 'periberri build', 'periberri build'] as const;

    const landingSource = readFileSync(
      resolve(__dirname, './components/LandingPage.tsx'),
      'utf8',
    );
    const allTexts: { where: string; text: string }[] = [
      { where: 'LandingPage.tsx', text: landingSource },
      ...LANDING_CODE_TABS.map((t) => ({ where: `landing:${t.filename}`, text: t.code })),
      ...DOC_CHAPTERS.map((c) => ({
        where: `docs:${c.slug}`,
        text: JSON.stringify(c),
      })),
    ];

    for (const entry of allTexts) {
      const lower = entry.text.toLowerCase();
      for (const bad of forbidden) {
        expect(lower, `Found forbidden fake CLI "${bad}" in ${entry.where}`).not.toContain(bad);
      }
    }
  });
});

describe('@periberri/website live demos', () => {
  it('moves the scouts through the arena and reroutes one on request', () => {
    const arena = createArenaDemoRuntime();
    const initialStats = arena.getStats();
    expect(initialStats.solidCount).toBeGreaterThan(5);
    expect(initialStats.navNodeCount).toBeGreaterThan(20);
    expect(initialStats.coverSpotCount).toBeGreaterThan(0);

    const beforeA = arena.getAgents()[0]!;
    for (let i = 0; i < 40; i++) {
      arena.step(1 / 30);
    }
    const afterA = arena.getAgents()[0]!;
    const moved = Math.hypot(afterA.x - beforeA.x, afterA.z - beforeA.z);
    expect(moved).toBeGreaterThan(0.2);
    expect(afterA.contactAo).toBeGreaterThanOrEqual(0);
    expect(afterA.contactAo).toBeLessThanOrEqual(1);

    const newTarget = arena.routeLeadToNextSpot();
    expect(newTarget).toHaveLength(3);
  });

  it('plays the story, shrinks the window on the cue, and restores it on a choice', () => {
    const story = createStoryDemoRuntime();
    expect(story.compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(story.getState().hudMode).toBe('adv');

    // Step through first utterance and advance to second utterance containing [!breach]
    for (let i = 0; i < 60; i++) story.step(0.05);
    story.advance();
    for (let i = 0; i < 80; i++) story.step(0.05);

    const afterBreach = story.getState();
    expect(afterBreach.hudMode).toBe('comms');
    expect(afterBreach.breachCount).toBeGreaterThanOrEqual(1);

    // Advance into the choice prompt
    story.advance();
    story.step(0.05);
    const atChoice = story.getState();
    expect(atChoice.choices).not.toBeNull();
    expect(atChoice.choices!.length).toBe(2);

    // Choose option 1 ("Go back to the full window.") which triggers @combat.standDown()
    story.selectChoice(1);
    for (let i = 0; i < 10; i++) story.step(0.05);
    expect(story.getState().hudMode).toBe('adv');
  });

  it('lays out ruby and emphasis without moving glyphs during reveal', () => {
    const rt = createTextDemoRuntime(440);
    expect(rt.layout.totalChars).toBeGreaterThan(20);
    expect(rt.layout.glyphs.some((g) => g.kind === 'ruby')).toBe(true);
    expect(rt.layout.glyphs.some((g) => g.kind === 'emphasis-dot')).toBe(true);

    const partial = rt.getVisibleGlyphs(8);
    const full = rt.getVisibleGlyphs(rt.layout.totalChars);
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThan(full.length);
    // Coordinates of earlier glyphs never shift as reveal progresses
    expect(partial[0]!.x).toBe(full[0]!.x);
    expect(partial[0]!.y).toBe(full[0]!.y);
  });

  it('synthesizes an audible preset at 48 kHz', () => {
    const glassBuf = createSoundDemoRuntime().synthesizePreset('glass-ping');
    expect(glassBuf.sampleRate).toBe(48000);
    expect(glassBuf.left.length).toBeGreaterThan(10000);
    let maxAbs = 0;
    for (let i = 0; i < glassBuf.left.length; i++) {
      const a = Math.abs(glassBuf.left[i]!);
      if (a > maxAbs) maxAbs = a;
    }
    expect(maxAbs).toBeGreaterThan(0.1);
  });
});

describe('@periberri/website search index', () => {
  it('returns all chapters when query is empty and filters accurately by topic', () => {
    expect(searchDocs('')).toHaveLength(DOC_CHAPTERS.length);

    expect(searchDocs('pnpm studio:tauri').some((r) => r.slug === 'getting-started')).toBe(true);
    expect(searchDocs('mountScene').some((r) => r.slug === 'scenes')).toBe(true);
    expect(searchDocs('ActionMapStack').some((r) => r.slug === 'input')).toBe(true);
    expect(searchDocs('defineBehavior').some((r) => r.slug === 'scripting')).toBe(true);
    expect(searchDocs('exportTranslationCsv').some((r) => r.slug === 'dialogue')).toBe(true);
    expect(searchDocs('DialoguePresenterView').some((r) => r.slug === 'ui-and-skins')).toBe(true);
    expect(searchDocs('SkinnedMeshPass').some((r) => r.slug === 'rendering')).toBe(true);
    expect(searchDocs('bakeTacticalNav').some((r) => r.slug === 'levels')).toBe(true);
    expect(searchDocs('syncVoiceToActors').some((r) => r.slug === 'audio')).toBe(true);
    expect(searchDocs('interruptEntity').some((r) => r.slug === 'ai-and-npcs')).toBe(true);
    expect(searchDocs('saveLifetime').some((r) => r.slug === 'saving')).toBe(true);
    expect(searchDocs('joinRoom').some((r) => r.slug === 'networking')).toBe(true);
    expect(searchDocs('startGame').some((r) => r.slug === 'testing')).toBe(true);
    expect(searchDocs('PERIBERRI_PAK_KEY').some((r) => r.slug === 'build-automation')).toBe(true);
    expect(searchDocs('buildProject').some((r) => r.slug === 'exporting')).toBe(true);
    expect(searchDocs('SceneArena').some((r) => r.slug === 'internals-architecture')).toBe(true);
    expect(searchDocs('ChaCha20').some((r) => r.slug === 'internals-pak-format')).toBe(true);
    expect(searchDocs('DialogueRunner').some((r) => r.slug === 'internals-dialogue-vm')).toBe(true);
    expect(searchDocs('HybridAoPass').some((r) => r.slug === 'internals-render-graph')).toBe(true);
    expect(searchDocs('WorkerPool').some((r) => r.slug === 'internals-platform-hal')).toBe(true);

    expect(searchDocs('zzzz-nonexistent-periberri-query')).toHaveLength(0);
  });
});

describe('@periberri/website deterministic code tokenizer', () => {
  it('preserves exact source text across all landing page code preview tabs', () => {
    expect(LANDING_CODE_TABS).toHaveLength(3);

    for (const tab of LANDING_CODE_TABS) {
      const tokenized = tokenizeCode(tab.code, tab.language);
      const reconstructed = tokenized.map((line) => line.map((t) => t.text).join('')).join('\n');
      expect(reconstructed).toBe(tab.code);
    }
  });

  it('classifies .pbtalk directives, inline tags, local cues, and #id metadata', () => {
    const pbtalkSnippet = [
      '@scene harbor_intro, title="Arrival"',
      'maya(shy) "???":',
      'Wait a second[wait][!avert] — check this out! #id:p01_002',
      '  !avert',
      '    @face maya, look_away',
    ].join('\n');

    const lines = tokenizeCode(pbtalkSnippet, 'pbtalk');
    expect(lines[0]!.some((t) => t.kind === 'directive' && t.text === '@scene')).toBe(true);
    expect(lines[0]!.some((t) => t.kind === 'attr' && t.text === 'title')).toBe(true);
    expect(lines[1]!.some((t) => t.kind === 'type' && t.text === 'maya')).toBe(true);
    expect(lines[2]!.some((t) => t.kind === 'tag' && t.text === '[wait]')).toBe(true);
    expect(lines[2]!.some((t) => t.kind === 'directive' && t.text === '[!avert]')).toBe(true);
    expect(lines[2]!.some((t) => t.kind === 'meta' && t.text.includes('#id:p01_002'))).toBe(true);
    expect(lines[3]!.some((t) => t.kind === 'directive' && t.text === '!avert')).toBe(true);
  });

  it('classifies TSX tags and TypeScript keywords cleanly', () => {
    const tsxSnippet = `export function Hud() {\n  return <Box style={{ width: 320 }} />;\n}`;
    const lines = tokenizeCode(tsxSnippet, 'tsx');
    expect(lines[0]!.some((t) => t.kind === 'keyword' && t.text === 'export')).toBe(true);
    expect(lines[1]!.some((t) => t.kind === 'tag' && t.text === 'Box')).toBe(true);
    expect(lines[1]!.some((t) => t.kind === 'number' && t.text === '320')).toBe(true);
  });
});

describe('@periberri/website hash router', () => {
  it('parses and formats LP and Docs hash routes cleanly', () => {
    expect(parseHashRoute('')).toEqual({ view: 'lp' });
    expect(parseHashRoute('#/')).toEqual({ view: 'lp' });
    expect(parseHashRoute('#/features')).toEqual({ view: 'lp', section: 'features' });
    expect(parseHashRoute('#/studio')).toEqual({ view: 'lp', section: 'studio' });
    expect(parseHashRoute('#/docs')).toEqual({ view: 'docs', slug: 'getting-started' });
    expect(parseHashRoute('#/docs/dialogue')).toEqual({ view: 'docs', slug: 'dialogue' });
    expect(parseHashRoute('#/docs/dialogue#inline-cues')).toEqual({
      view: 'docs',
      slug: 'dialogue',
      heading: 'inline-cues',
    });

    expect(formatHashRoute({ view: 'lp' })).toBe('#/');
    expect(formatHashRoute({ view: 'lp', section: 'studio' })).toBe('#/studio');
    expect(formatHashRoute({ view: 'docs', slug: 'exporting' })).toBe('#/docs/exporting');
    expect(formatHashRoute({ view: 'docs', slug: 'exporting', heading: 'build-targets' })).toBe(
      '#/docs/exporting#build-targets',
    );
  });
});
