# `@periberri/dialogue`

Prose-first `.pbtalk` dialogue script parser, inline rich-text markup tokenizer, `.pbc` bytecode compiler, multi-channel runner (`DialogueRunner`), and `.pbtalk` language service (`@periberri/dialogue/lsp`).

## Subpath Exports

- **`@periberri/dialogue`**: Runtime & build core (`parsePbtalk`, `parseInlineMarkup`, `compilePbtalk`, `decodePbc`, `DialogueRunner`). It contains no editor code.
- **`@periberri/dialogue/lsp`**: `PeriBerriLanguageService`, `ensureLineIds` and a JSON-RPC message handler, used by Monaco in PeriBerri Studio. There is no stdio server, so other editors cannot connect to it yet.

## `.pbtalk` Syntax Overview

- Plain lines (not starting with `@`, `>`, `!`, `---`, `//`) are unquoted prose/dialogue; blank lines separate utterances; `---` emits a page break (NVL clear).
- `@scene name, title="..."` marks a flat scene boundary (no body indentation).
- `@proc name(who, dy=12)` defines a local staging subroutine; parameters are referenced directly without `$` sigils.
- `@transition rule=..., duration=...` and `@parallel` accept indented directive blocks.
- Speaker headers support expression & display-name override: `アリス(shy) "？？？":`.
- Trailing metadata tags `#id:<key>` and `#voice:<name|none>` attach stable localization/voice keys.
- Indented `!cueName` blocks under an utterance execute when typewriter `visibleChars` crosses `[!cueName]`.
- Inline markup: `[wait]`, `[ruby=reading]base[/ruby]`, `[em]...[/em]`, `[tcy]...[/tcy]`, `[color=#rrggbb]...[/color]`, `[speed=0.5]...[/speed]`, `[!cueName]`.
- Tags of the game: `[~name]...[/~name]`, or with arguments `[~name strength=2, delay=0.5]...[/~name]`. The values are numbers, `"texts"`, `true` and `false`. They always have to be closed, and can go inside and around other tags.
- `\[` writes a bracket.

```pbtalk
@proc nod(who, dy=12)
  @move who, dy=dy, duration=0.12, ease=outQuad
  @move who, dy=0, duration=0.15, ease=inOutQuad

@scene ch01_rain, title="第一章：雨の放課後"

@transition rule=blind_wipe, duration=0.8
  @background classroom_evening
  @show alice, pose=uniform, face=shy, at=left

アリス(shy) "？？？":
「……ねえ、[wait][!avert]昨日の[ruby=やつ]例の件[/ruby]、[em]本気[/em]なの？」 #id:p01_002
  !avert
    @face alice, look_away
    @se cloth_rustle, volume=0.6
```

## Tags of the game

`parseInlineMarkup` gives the name, the arguments and the range of each `[~name]` in `textTags`. What the letters do is declared in the code of the game, with `defineTextTag` of `@periberri/core`. `Text` of `@periberri/gui` moves them.

`checkTextTags` compares the tags of a text with the declarations, and `checkScriptTextTags` does so for a whole script. The language service and builds of `@periberri/builder` use them. Pass the declarations as `textTags`. Without them nothing is checked. In the editor, a tag that no code declares is an error, and an argument that does not fit is a warning. In builds all of them are warnings, for translations as well.

## `.pbc` Bytecode & Runner

`.pbc` (`PLBC` v1) stores only technical symbols, scene/proc/import tables, line metadata, and opcodes referencing `StringId (uint32)` — the dialogue text itself is not in `.pbc`.

The runner reports directives such as `@move` with a duration, then applies the final state when the time is up. It does not interpolate in between. Calls such as `@route.commitTruth()` go to the `hostProcs` you pass in; a call with no handler does nothing.

```ts
import { DialogueRunner, compilePbtalk } from '@periberri/dialogue';

const compiled = compilePbtalk(pbtalkSource, { speakerAliases: { アリス: 'alice' } });
const runner = new DialogueRunner({
  pbc: compiled.bytecode,
  localeResolver: (stringId) => localeMap.get(stringId),
  hostProcs: { 'route.commitTruth': () => { /* mutate World Store */ } },
});

runner.startScene('main', 'ch01_rain');
const { events } = runner.step(1 / 60, { advanceChannels: ['main'], skipMode: 'none' });
const saveBytes = runner.serialize(); // pass to restore later, with the same .pbc
```

## Calling Procedures from a Script

`bindScriptCalls` makes the `hostProcs` from the procedures that are registered when you call it. Scripts then call a procedure by its name.

```ts
import { defineProcedure } from '@periberri/core';
import { DialogueRunner, bindScriptCalls } from '@periberri/dialogue';

app.procedures.register(
  defineProcedure<{ readonly item: string }, boolean>({
    name: 'quest.has',
    run: ({ store }, { item }) => hasItem(store, item),
  }),
);
const runner = new DialogueRunner({ pbc, hostProcs: bindScriptCalls(app.procedures, app.store) });
```

```pbtalk
@if quest.has(item="coin")
  「コインを持っているね」
```

Only named arguments reach the procedure. A boolean result can be the condition of `@if`; any other result becomes `null`.

## Languages

`LocaleTexts` reads the `lang-<locale>.pak` of every language, which `@periberri/builder` makes from the `.ftl` files.

```ts
import { LocaleTexts } from '@periberri/dialogue';

const texts = new LocaleTexts(['ja', 'en']);
await texts.open(hal.storage);
const runner = new DialogueRunner({ pbc, localeResolver: (stringId) => texts.find(stringId) });

texts.get('title_endings', { seen: 1, total: 3 }); // any text of the .ftl files
texts.locale = 'en';
runner.reloadTexts(); // the line on the screen changes its language as well
```

## Language Service (`@periberri/dialogue/lsp`)

```ts
import { PeriBerriLanguageService, ensureLineIds } from '@periberri/dialogue/lsp';

const lsp = new PeriBerriLanguageService({
  actors: { alice: { aliases: ['アリス'], poses: ['uniform'], faces: ['shy', 'look_away'] } },
  assets: { backgrounds: ['classroom_evening'], se: ['cloth_rustle'] },
  textTags: [{ name: 'crumble', args: [{ key: 'strength', defaultValue: 1 }] }],
});

lsp.openDocument('file:///ch01.pbtalk', pbtalkSource);
const diagnostics = lsp.getDiagnostics('file:///ch01.pbtalk');
const tagged = ensureLineIds(pbtalkSource, 'ch01');
```
