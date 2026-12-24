import { describe, expect, it } from 'vitest';
import { checkScriptTextTags, parseInlineMarkup, parsePbtalk, type TextTagDeclaration } from './index.ts';
import { PeriBerriLanguageService } from './lsp/index.ts';

const DECLARED: readonly TextTagDeclaration[] = [
  { name: 'crumble', args: [{ key: 'strength', defaultValue: 1 }, { key: 'delay', defaultValue: 0 }] },
  { name: 'glow', args: [{ key: 'color', defaultValue: 'red' }, { key: 'soft', defaultValue: false }] },
];

/** The spans without their places in the source. */
const spansOf = (raw: string) =>
  parseInlineMarkup(raw).textTags.map(({ name, args, start, end }) => ({
    name,
    args: Object.fromEntries(args.map((arg) => [arg.name, arg.value])),
    start,
    end,
  }));
const problemsOf = (raw: string) => parseInlineMarkup(raw).diagnostics.map(({ code }) => code);

describe('text tags in the markup', () => {
  it('gives the name, the arguments and the range, and leaves only the text', () => {
    const raw = 'もう[~crumble strength=-2.5, delay=0.5]むり[/~crumble]。';
    const { plainText, diagnostics, textTags } = parseInlineMarkup(raw);
    expect(plainText).toBe('もうむり。');
    expect(diagnostics).toEqual([]);
    expect(spansOf(raw)).toEqual([{ name: 'crumble', args: { strength: -2.5, delay: 0.5 }, start: 2, end: 4 }]);
    const { sourceOffset, sourceLength } = textTags[0]!.args[1]!;
    expect(raw.slice(sourceOffset, sourceOffset + sourceLength)).toBe('delay=0.5');
  });

  it('takes strings, also with a bracket inside, and switches', () => {
    expect(spansOf('[~glow color="a]b", soft=true]x[/~glow]')).toEqual([{ name: 'glow', args: { color: 'a]b', soft: true }, start: 0, end: 1 }]);
  });

  it('goes inside and around other tags, and over lines', () => {
    const raw = '[~wave][em]a[~crumble]b\n[/~crumble][/em][wait]c[/~wave]';
    expect(problemsOf(raw)).toEqual([]);
    expect(parseInlineMarkup(raw)).toMatchObject({ plainText: 'ab\nc', emphases: [{ start: 0, end: 3 }], waits: [3] });
    expect(spansOf(raw)).toMatchObject([{ name: 'crumble', start: 1, end: 3 }, { name: 'wave', start: 0, end: 4 }]);
  });

  it('reports crossing, unclosed and unopened tags as those of the engine', () => {
    expect(problemsOf('[~wave][em]a[/~wave][/em]')).toEqual(problemsOf('[color=red][em]a[/color][/em]'));
    expect(problemsOf('[~wave]a')).toEqual(['unclosed-tag']);
    expect(problemsOf('a[/~wave]')).toEqual(['mismatched-tag']);
  });

  it('reports a name and arguments that are not written as they should', () => {
    for (const raw of ['[~]a', '[~wave strength=strong]a[/~wave]', '[~wave 2]a[/~wave]', '[~wave color="red]a[/~wave]']) {
      expect(problemsOf(raw), raw).toEqual(['invalid-tag']);
      expect(parseInlineMarkup(raw).plainText, raw).toBe('a');
    }
  });

  it('is text after a backslash', () => {
    expect(parseInlineMarkup('\\[~wave]')).toMatchObject({ plainText: '[~wave]', textTags: [], diagnostics: [] });
  });
});

const SCRIPT = `@scene a

アリス:
「だめ。
　もう[~crumbel]むり[/~crumbel]」 #id:a_1

> [~crumble power=1, delay="long"]はい[/~crumble] #id:a_2
  「[~glow soft=true]うん[/~glow]」 #id:a_3
`;

describe('the check of text tags', () => {
  it('finds unknown names, unknown arguments and values of another type, with their places', () => {
    const problems = checkScriptTextTags(parsePbtalk(SCRIPT), DECLARED);
    expect(problems.map(({ code, span }) => [code, span.line, span.column, span.endColumn])).toEqual([
      ['unknown-text-tag', 5, 4, 14],
      ['unknown-text-tag-arg', 7, 13, 20],
      ['text-tag-arg-type', 7, 22, 34],
    ]);
  });

  it('is an error in the editor for a name that no code declares, and a warning for the rest', () => {
    const lsp = new PeriBerriLanguageService({ textTags: DECLARED });
    lsp.openDocument('a', SCRIPT);
    expect(lsp.getDiagnostics('a').map(({ code, severity }) => [code, severity])).toEqual([
      ['unknown-text-tag', 1],
      ['unknown-text-tag-arg', 2],
      ['text-tag-arg-type', 2],
    ]);
  });

  it('does not run without the list, and runs with an empty one', () => {
    const lsp = new PeriBerriLanguageService({});
    lsp.openDocument('a', SCRIPT);
    expect(lsp.getDiagnostics('a')).toEqual([]);
    lsp.setManifest({ textTags: [] });
    expect(lsp.getDiagnostics('a')).toHaveLength(3);
  });
});

describe('the completion of text tags', () => {
  const complete = (line: string) => {
    const lsp = new PeriBerriLanguageService({ textTags: DECLARED });
    lsp.openDocument('a', line);
    return lsp.getCompletions('a', { line: 0, character: line.length }).map(({ label, insertText = label }) => insertText);
  };

  it('offers the names in both tags', () => {
    expect(complete('これは[~')).toEqual(['crumble', 'glow']);
    expect(complete('[~crumble]やばい[/~cr')).toEqual(['crumble', 'glow']);
  });

  it('offers the arguments that are not given yet, up to the end of the tag', () => {
    expect(complete('[~crumble ')).toEqual(['strength=', 'delay=']);
    expect(complete('[~crumble strength=2, de')).toEqual(['delay=']);
    expect(complete('[~glow color="a, b", ')).toEqual(['soft=']);
    expect(complete('[~crumble] ')).toEqual([]);
    expect(complete('[~nope ')).toEqual([]);
  });
});
