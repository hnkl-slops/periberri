import {
  BUILTIN_DIRECTIVES,
  forEachStatement,
  type ChoiceGroupNode,
  type CueBlockNode,
  type DirectiveArg,
  type DirectiveNode,
  type PbtalkDocument,
  type ProcDefNode,
  type SceneNode,
  type SourceSpan,
  type StatementNode,
  type UtteranceNode,
} from '../ast.ts';
import { parsePbtalk } from '../parser.ts';
import { checkScriptTextTags } from '../textTags.ts';
import { ensureLineIds } from './autoTag.ts';
import {
  CompletionItemKind,
  DiagnosticSeverity,
  SymbolKind,
  type CodeAction,
  type CompletionItem,
  type DocumentSymbol,
  type GameNameReference,
  type Hover,
  type JsonRpcHandleResult,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type Location,
  type LspDiagnostic,
  type PeriBerriProjectManifest,
  type Position,
  type Range,
} from './types.ts';

interface OpenDoc {
  uri: string;
  version: number;
  text: string;
  lines: string[];
  ast: PbtalkDocument;
}

const DIRECTIVE_DOCS: Record<string, { detail: string; doc: string }> = {
  scene: { detail: '@scene <id>, title="..."', doc: 'Declares a flat dialogue scene boundary.' },
  proc: { detail: '@proc <name>(param, opt=default)', doc: 'Defines a reusable local staging subroutine.' },
  transition: { detail: '@transition rule=<rule>, duration=<sec>', doc: 'Stages indented directives off-screen and transitions atomically.' },
  parallel: { detail: '@parallel', doc: 'Runs indented directives concurrently and waits until all complete.' },
  background: { detail: '@background <assetId>', doc: 'Changes the active background image.' },
  show: { detail: '@show <actor>, pose=<pose>, face=<face>, at=<pos>', doc: 'Shows or updates an actor on stage.' },
  hide: { detail: '@hide <actor>, duration=<sec>', doc: 'Hides an actor from the stage.' },
  move: { detail: '@move <actor>, x=<n>, y=<n>, dx=<n>, dy=<n>, duration=<sec>, ease=<curve>', doc: 'Moves or animates an actor.' },
  face: { detail: '@face <actor>, <expression>', doc: 'Changes an actor facial expression.' },
  pose: { detail: '@pose <actor>, <pose>', doc: 'Changes an actor pose/costume.' },
  camera: { detail: '@camera zoom=<n>, x=<n>, y=<n>, duration=<sec>', doc: 'Animates the stage camera.' },
  effect: { detail: '@effect <name>, duration=<sec>', doc: 'Applies a visual post-effect.' },
  shake: { detail: '@shake intensity=<n>, duration=<sec>', doc: 'Shakes the screen or target.' },
  bgm: { detail: '@bgm <assetId>, volume=<0..1>, fade=<sec>', doc: 'Plays or crossfades background music.' },
  bgs: { detail: '@bgs <assetId>, volume=<0..1>', doc: 'Plays looping background ambient sound.' },
  se: { detail: '@se <assetId>, volume=<0..1>', doc: 'Plays a one-shot sound effect.' },
  wait: { detail: '@wait <seconds>', doc: 'Waits for the specified duration.' },
  goto: { detail: '@goto <sceneId>', doc: 'Jumps execution to another @scene.' },
  if: { detail: '@if <condition>', doc: 'Conditionally executes the indented block.' },
  else: { detail: '@else', doc: 'Fallback block for a preceding @if.' },
};

function spanToRange(span: SourceSpan): Range {
  return {
    start: { line: Math.max(0, span.line - 1), character: Math.max(0, span.column - 1) },
    end: { line: Math.max(0, span.endLine - 1), character: Math.max(0, span.endColumn - 1) },
  };
}

function positionInRange(pos: Position, range: Range): boolean {
  if (pos.line < range.start.line || pos.line > range.end.line) return false;
  if (pos.line === range.start.line && pos.character < range.start.character) return false;
  if (pos.line === range.end.line && pos.character > range.end.character) return false;
  return true;
}

const ASSET_DIRECTIVES = new Set(['background', 'bgm', 'bgs', 'se']);
const ACTOR_DIRECTIVES = new Set(['show', 'hide', 'move', 'face', 'pose']);

function textOf(arg: DirectiveArg | undefined): string | undefined {
  return arg?.value.kind === 'ident' || arg?.value.kind === 'string' ? arg.value.value : undefined;
}

/** The names of assets, actors, faces and poses that one statement holds, without the statements inside it. */
function gameNamesIn(stmt: StatementNode): GameNameReference[] {
  if (stmt.kind === 'Utterance') {
    const { speaker, speakerSpan, face, faceSpan } = stmt;
    return [
      ...(speaker !== undefined && speakerSpan ? [{ name: speaker, range: spanToRange(speakerSpan) }] : []),
      ...(speaker !== undefined && face !== undefined && faceSpan
        ? [{ name: face, actor: speaker, range: spanToRange(faceSpan) }]
        : []),
    ];
  }
  if (stmt.kind === 'Transition') {
    return stmt.args.flatMap((arg) => {
      const name = arg.name === 'rule' ? textOf(arg) : undefined;
      return name === undefined ? [] : [{ name, range: spanToRange(arg.span) }];
    });
  }
  if (stmt.kind !== 'Directive') return [];

  const isActorDirective = ACTOR_DIRECTIVES.has(stmt.name);
  if (!isActorDirective && !ASSET_DIRECTIVES.has(stmt.name)) return [];
  const first = textOf(stmt.args[0]);
  if (first === undefined) return [];
  const names: GameNameReference[] = [{ name: first, range: spanToRange(stmt.args[0]!.span) }];
  if (!isActorDirective) return names;
  stmt.args.slice(1).forEach((arg, index) => {
    // `@face alice, smile` and `@pose alice, uniform` give the look without a name.
    const isLook =
      arg.name === 'face' ||
      arg.name === 'pose' ||
      (index === 0 && arg.name === undefined && (stmt.name === 'face' || stmt.name === 'pose'));
    const name = isLook ? textOf(arg) : undefined;
    if (name !== undefined) names.push({ name, actor: first, range: spanToRange(arg.span) });
  });
  return names;
}

/**
 * In-memory and JSON-RPC Language Service for `.pbtalk` dialogue scripts.
 * Usable directly in Monaco (PeriBerri Studio) or over stdio JSON-RPC for external editors.
 */
export class PeriBerriLanguageService {
  private readonly docs = new Map<string, OpenDoc>();
  private manifest: PeriBerriProjectManifest;
  private aliasToActor = new Map<string, string>();

  constructor(manifest?: PeriBerriProjectManifest) {
    this.manifest = manifest ?? {};
    this.rebuildAliasMap();
  }

  setManifest(manifest: PeriBerriProjectManifest): void {
    this.manifest = manifest;
    this.rebuildAliasMap();
  }

  private rebuildAliasMap(): void {
    this.aliasToActor.clear();
    if (!this.manifest.actors) return;
    for (const [actorId, entry] of Object.entries(this.manifest.actors)) {
      this.aliasToActor.set(actorId, actorId);
      if (entry.aliases) {
        for (const alias of entry.aliases) {
          this.aliasToActor.set(alias, actorId);
        }
      }
    }
  }

  private resolveActorId(name: string): string | undefined {
    if (!this.manifest.actors) return name;
    return this.aliasToActor.get(name);
  }

  openDocument(uri: string, text: string, version = 1): void {
    this.docs.set(uri, {
      uri,
      version,
      text,
      lines: text.replace(/\r\n/g, '\n').split('\n'),
      ast: parsePbtalk(text),
    });
  }

  updateDocument(uri: string, text: string, version?: number): void {
    const prev = this.docs.get(uri);
    this.docs.set(uri, {
      uri,
      version: version ?? (prev ? prev.version + 1 : 1),
      text,
      lines: text.replace(/\r\n/g, '\n').split('\n'),
      ast: parsePbtalk(text),
    });
  }

  closeDocument(uri: string): boolean {
    return this.docs.delete(uri);
  }

  getDocument(uri: string): OpenDoc | undefined {
    return this.docs.get(uri);
  }

  private collectAllScenes(): Map<string, { uri: string; range: Range; title?: string }> {
    const map = new Map<string, { uri: string; range: Range; title?: string }>();
    if (this.manifest.scenes) {
      for (const [name, info] of Object.entries(this.manifest.scenes)) {
        map.set(name, {
          uri: info.uri,
          range: {
            start: { line: Math.max(0, info.line - 1), character: 0 },
            end: { line: Math.max(0, info.line - 1), character: name.length },
          },
          ...(info.title !== undefined ? { title: info.title } : {}),
        });
      }
    }
    for (const doc of this.docs.values()) {
      for (const scene of doc.ast.scenes) {
        if (scene.name) {
          map.set(scene.name, {
            uri: doc.uri,
            range: spanToRange(scene.nameSpan),
            ...(scene.title !== undefined ? { title: scene.title } : {}),
          });
        }
      }
    }
    return map;
  }

  private collectAllLocalProcs(): Map<string, { uri: string; node: ProcDefNode }> {
    const map = new Map<string, { uri: string; node: ProcDefNode }>();
    for (const doc of this.docs.values()) {
      for (const proc of doc.ast.procs) {
        if (proc.name) {
          map.set(proc.name, { uri: doc.uri, node: proc });
        }
      }
    }
    return map;
  }

  getDiagnostics(uri: string): LspDiagnostic[] {
    const doc = this.docs.get(uri);
    if (!doc) return [];

    const diags: LspDiagnostic[] = [];
    for (const d of doc.ast.diagnostics) {
      diags.push({
        range: {
          start: { line: Math.max(0, d.line - 1), character: Math.max(0, d.column - 1) },
          end: { line: Math.max(0, d.endLine - 1), character: Math.max(0, d.endColumn - 1) },
        },
        severity: d.severity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
        code: d.code,
        source: 'periberri-lsp',
        message: d.message,
      });
    }

    const allScenes = this.collectAllScenes();
    const allLocalProcs = this.collectAllLocalProcs();
    const hostProcNames = new Set((this.manifest.hostProcs ?? []).map((p) => p.name));
    const hasActorManifest = this.manifest.actors !== undefined;
    const hasHostProcManifest = this.manifest.hostProcs !== undefined;
    const seenLineIds = new Set<string>();

    // Track local @proc parameter names so references like `who`, `dy` inside @proc aren't flagged as unknown actors
    const validateStatements = (
      stmts: readonly StatementNode[],
      procParams: ReadonlySet<string>,
    ): void => {
      for (const stmt of stmts) {
        if (stmt.kind === 'Utterance') {
          this.validateUtterance(stmt, seenLineIds, hasActorManifest, procParams, diags);
          for (const cue of stmt.cues) {
            validateStatements(cue.body, procParams);
          }
        } else if (stmt.kind === 'ChoiceGroup') {
          this.validateChoiceGroup(stmt, seenLineIds, diags);
          for (const ch of stmt.choices) {
            validateStatements(ch.body, procParams);
          }
        } else if (stmt.kind === 'Directive') {
          this.validateDirective(
            stmt,
            allScenes,
            allLocalProcs,
            hostProcNames,
            hasActorManifest,
            hasHostProcManifest,
            procParams,
            diags,
          );
        } else if (stmt.kind === 'Transition') {
          this.validateTransition(stmt.args, diags);
          validateStatements(stmt.body, procParams);
        } else if (stmt.kind === 'Parallel') {
          validateStatements(stmt.body, procParams);
        } else if (stmt.kind === 'If') {
          validateStatements(stmt.thenBody, procParams);
          validateStatements(stmt.elseBody, procParams);
        }
      }
    };

    const emptyParams = new Set<string>();
    validateStatements(doc.ast.preamble, emptyParams);
    for (const proc of doc.ast.procs) {
      const pSet = new Set(proc.params.map((p) => p.name));
      validateStatements(proc.body, pSet);
    }
    for (const scene of doc.ast.scenes) {
      validateStatements(scene.body, emptyParams);
    }

    if (this.manifest.textTags) {
      for (const { span, code, message } of checkScriptTextTags(doc.ast, this.manifest.textTags)) {
        diags.push({
          range: spanToRange(span),
          severity: code === 'unknown-text-tag' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
          code,
          source: 'periberri-lsp',
          message,
        });
      }
    }

    return diags;
  }

  private validateUtterance(
    u: UtteranceNode,
    seenLineIds: Set<string>,
    hasActorManifest: boolean,
    _procParams: ReadonlySet<string>,
    diags: LspDiagnostic[],
  ): void {
    if (u.rawText.trim().length > 0 && u.lineId === undefined) {
      diags.push({
        range: spanToRange(u.span),
        severity: DiagnosticSeverity.Warning,
        code: 'missing-line-id',
        source: 'periberri-lsp',
        message: 'Utterance is missing a stable #id:<key> localization tag',
      });
    } else if (u.lineId !== undefined) {
      if (seenLineIds.has(u.lineId)) {
        diags.push({
          range: spanToRange(u.lineIdSpan ?? u.span),
          severity: DiagnosticSeverity.Error,
          code: 'duplicate-line-id',
          source: 'periberri-lsp',
          message: `Duplicate line ID "#id:${u.lineId}"`,
        });
      } else {
        seenLineIds.add(u.lineId);
      }
    }

    if (hasActorManifest && u.speaker !== undefined) {
      const canonical = this.resolveActorId(u.speaker);
      if (!canonical) {
        diags.push({
          range: spanToRange(u.speakerSpan ?? u.span),
          severity: DiagnosticSeverity.Error,
          code: 'unknown-actor',
          source: 'periberri-lsp',
          message: `Unknown speaker/actor "${u.speaker}"`,
        });
      } else if (u.face !== undefined) {
        const actorInfo = this.manifest.actors?.[canonical];
        if (actorInfo?.faces && !actorInfo.faces.includes(u.face)) {
          diags.push({
            range: spanToRange(u.faceSpan ?? u.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-face',
            source: 'periberri-lsp',
            message: `Unknown face "${u.face}" for actor "${canonical}"`,
          });
        }
      }
    }

    // Cross-check `[!cue]` references vs `!cue` block definitions
    const definedCues = new Map<string, CueBlockNode>();
    for (const cue of u.cues) {
      definedCues.set(cue.name, cue);
    }
    const referencedCues = new Set<string>();
    for (const trigger of u.markup.cues) {
      referencedCues.add(trigger.name);
      if (!definedCues.has(trigger.name)) {
        diags.push({
          range: spanToRange(u.span),
          severity: DiagnosticSeverity.Error,
          code: 'undefined-cue',
          source: 'periberri-lsp',
          message: `Inline cue "[!${trigger.name}]" has no matching "!${trigger.name}" block under this utterance`,
        });
      }
    }
    for (const cue of u.cues) {
      if (!referencedCues.has(cue.name)) {
        diags.push({
          range: spanToRange(cue.nameSpan),
          severity: DiagnosticSeverity.Warning,
          code: 'unused-cue',
          source: 'periberri-lsp',
          message: `Cue block "!${cue.name}" is never referenced via "[!${cue.name}]" in this utterance`,
        });
      }
    }
  }

  private validateChoiceGroup(
    group: ChoiceGroupNode,
    seenLineIds: Set<string>,
    diags: LspDiagnostic[],
  ): void {
    for (const ch of group.choices) {
      if (ch.lineId === undefined) {
        diags.push({
          range: {
            start: { line: Math.max(0, ch.headerLine - 1), character: 0 },
            end: { line: Math.max(0, ch.headerLine - 1), character: Math.max(1, ch.rawText.length + 2) },
          },
          severity: DiagnosticSeverity.Warning,
          code: 'missing-line-id',
          source: 'periberri-lsp',
          message: 'Choice option is missing a stable #id:<key> localization tag',
        });
      } else if (seenLineIds.has(ch.lineId)) {
        diags.push({
          range: spanToRange(ch.lineIdSpan ?? ch.span),
          severity: DiagnosticSeverity.Error,
          code: 'duplicate-line-id',
          source: 'periberri-lsp',
          message: `Duplicate line ID "#id:${ch.lineId}"`,
        });
      } else {
        seenLineIds.add(ch.lineId);
      }
    }
  }

  private validateTransition(args: DirectiveNode['args'], diags: LspDiagnostic[]): void {
    const rules = this.manifest.assets?.rules;
    if (!rules) return;
    for (const arg of args) {
      if (arg.name === 'rule' && (arg.value.kind === 'ident' || arg.value.kind === 'string')) {
        if (!rules.includes(arg.value.value)) {
          diags.push({
            range: spanToRange(arg.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-asset',
            source: 'periberri-lsp',
            message: `Unknown transition rule "${arg.value.value}"`,
          });
        }
      }
    }
  }

  private validateDirective(
    dir: DirectiveNode,
    allScenes: Map<string, { uri: string; range: Range; title?: string }>,
    allLocalProcs: Map<string, { uri: string; node: ProcDefNode }>,
    hostProcNames: Set<string>,
    hasActorManifest: boolean,
    hasHostProcManifest: boolean,
    procParams: ReadonlySet<string>,
    diags: LspDiagnostic[],
  ): void {
    if (dir.name === 'goto') {
      const target = dir.args[0];
      if (!target || (target.value.kind !== 'ident' && target.value.kind !== 'string')) {
        diags.push({
          range: spanToRange(dir.span),
          severity: DiagnosticSeverity.Error,
          code: 'missing-goto-target',
          source: 'periberri-lsp',
          message: '@goto requires a target @scene name',
        });
      } else if (!allScenes.has(target.value.value)) {
        diags.push({
          range: spanToRange(target.span),
          severity: DiagnosticSeverity.Error,
          code: 'undefined-scene',
          source: 'periberri-lsp',
          message: `Undefined target scene "${target.value.value}"`,
        });
      }
      return;
    }

    if (BUILTIN_DIRECTIVES.has(dir.name)) {
      // Asset ID checks
      const assets = this.manifest.assets;
      const firstVal = dir.args[0];
      const firstStr =
        firstVal && (firstVal.value.kind === 'ident' || firstVal.value.kind === 'string')
          ? firstVal.value.value
          : undefined;

      if (dir.name === 'background' && assets?.backgrounds && firstStr && !procParams.has(firstStr)) {
        if (!assets.backgrounds.includes(firstStr)) {
          diags.push({
            range: spanToRange(firstVal!.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-asset',
            source: 'periberri-lsp',
            message: `Unknown background asset "${firstStr}"`,
          });
        }
      } else if (dir.name === 'bgm' && assets?.bgm && firstStr && !procParams.has(firstStr)) {
        if (!assets.bgm.includes(firstStr)) {
          diags.push({
            range: spanToRange(firstVal!.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-asset',
            source: 'periberri-lsp',
            message: `Unknown BGM asset "${firstStr}"`,
          });
        }
      } else if (dir.name === 'bgs' && assets?.bgs && firstStr && !procParams.has(firstStr)) {
        if (!assets.bgs.includes(firstStr)) {
          diags.push({
            range: spanToRange(firstVal!.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-asset',
            source: 'periberri-lsp',
            message: `Unknown BGS asset "${firstStr}"`,
          });
        }
      } else if (dir.name === 'se' && assets?.se && firstStr && !procParams.has(firstStr)) {
        if (!assets.se.includes(firstStr)) {
          diags.push({
            range: spanToRange(firstVal!.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-asset',
            source: 'periberri-lsp',
            message: `Unknown SE asset "${firstStr}"`,
          });
        }
      }

      // Actor / face / pose checks
      if (
        hasActorManifest &&
        (dir.name === 'show' ||
          dir.name === 'hide' ||
          dir.name === 'move' ||
          dir.name === 'face' ||
          dir.name === 'pose') &&
        firstStr &&
        !procParams.has(firstStr)
      ) {
        const canonical = this.resolveActorId(firstStr);
        if (!canonical) {
          diags.push({
            range: spanToRange(firstVal!.span),
            severity: DiagnosticSeverity.Error,
            code: 'unknown-actor',
            source: 'periberri-lsp',
            message: `Unknown actor "${firstStr}"`,
          });
        } else {
          const actorInfo = this.manifest.actors?.[canonical];
          if (dir.name === 'face') {
            const second = dir.args[1];
            const faceVal =
              second && (second.value.kind === 'ident' || second.value.kind === 'string')
                ? second.value.value
                : undefined;
            if (faceVal && !procParams.has(faceVal) && actorInfo?.faces && !actorInfo.faces.includes(faceVal)) {
              diags.push({
                range: spanToRange(second!.span),
                severity: DiagnosticSeverity.Error,
                code: 'unknown-face',
                source: 'periberri-lsp',
                message: `Unknown face "${faceVal}" for actor "${canonical}"`,
              });
            }
          } else if (dir.name === 'pose') {
            const second = dir.args[1];
            const poseVal =
              second && (second.value.kind === 'ident' || second.value.kind === 'string')
                ? second.value.value
                : undefined;
            if (poseVal && !procParams.has(poseVal) && actorInfo?.poses && !actorInfo.poses.includes(poseVal)) {
              diags.push({
                range: spanToRange(second!.span),
                severity: DiagnosticSeverity.Error,
                code: 'unknown-pose',
                source: 'periberri-lsp',
                message: `Unknown pose "${poseVal}" for actor "${canonical}"`,
              });
            }
          } else if (dir.name === 'show') {
            for (const arg of dir.args) {
              if (
                arg.name === 'face' &&
                (arg.value.kind === 'ident' || arg.value.kind === 'string') &&
                !procParams.has(arg.value.value) &&
                actorInfo?.faces &&
                !actorInfo.faces.includes(arg.value.value)
              ) {
                diags.push({
                  range: spanToRange(arg.span),
                  severity: DiagnosticSeverity.Error,
                  code: 'unknown-face',
                  source: 'periberri-lsp',
                  message: `Unknown face "${arg.value.value}" for actor "${canonical}"`,
                });
              }
              if (
                arg.name === 'pose' &&
                (arg.value.kind === 'ident' || arg.value.kind === 'string') &&
                !procParams.has(arg.value.value) &&
                actorInfo?.poses &&
                !actorInfo.poses.includes(arg.value.value)
              ) {
                diags.push({
                  range: spanToRange(arg.span),
                  severity: DiagnosticSeverity.Error,
                  code: 'unknown-pose',
                  source: 'periberri-lsp',
                  message: `Unknown pose "${arg.value.value}" for actor "${canonical}"`,
                });
              }
            }
          }
        }
      }
      return;
    }

    // Not a built-in directive: must be a local @proc or a manifest host proc
    if (!allLocalProcs.has(dir.name) && hasHostProcManifest && !hostProcNames.has(dir.name)) {
      diags.push({
        range: spanToRange(dir.nameSpan),
        severity: DiagnosticSeverity.Error,
        code: 'unknown-proc',
        source: 'periberri-lsp',
        message: `Unknown procedure "@${dir.name}"`,
      });
    }
  }

  getCompletions(uri: string, position: Position): CompletionItem[] {
    const doc = this.docs.get(uri);
    if (!doc) return [];

    const line = doc.lines[position.line] ?? '';
    const prefix = line.slice(0, position.character);
    const trimmedPrefix = prefix.trimStart();

    // 1. After `@goto ` -> scene names
    if (/^@goto\s+[\w.-]*$/.test(trimmedPrefix)) {
      const items: CompletionItem[] = [];
      for (const [name, info] of this.collectAllScenes().entries()) {
        items.push({
          label: name,
          kind: CompletionItemKind.Reference,
          ...(info.title !== undefined ? { detail: info.title } : { detail: 'scene' }),
        });
      }
      return items;
    }

    // 2. Asset completions for @background, @bgm, @bgs, @se
    const assetDirMatch = /^@(background|bgm|bgs|se)\s+[\w.-]*$/.exec(trimmedPrefix);
    if (assetDirMatch) {
      const kind = assetDirMatch[1]!;
      const pool =
        kind === 'background'
          ? this.manifest.assets?.backgrounds
          : kind === 'bgm'
            ? this.manifest.assets?.bgm
            : kind === 'bgs'
              ? this.manifest.assets?.bgs
              : this.manifest.assets?.se;
      return (pool ?? []).map((id) => ({
        label: id,
        kind: CompletionItemKind.File,
        detail: `${kind} asset`,
      }));
    }

    // 3. Actor completions after @show/@hide/@move/@face/@pose <actor>
    const actorFirstArg = /^@(show|hide|move|face|pose)\s+[\p{L}\p{N}_-]*$/u.exec(trimmedPrefix);
    if (actorFirstArg && this.manifest.actors) {
      return Object.entries(this.manifest.actors).map(([id, entry]) => ({
        label: id,
        kind: CompletionItemKind.Variable,
        detail: entry.aliases ? `actor (${entry.aliases.join(', ')})` : 'actor',
      }));
    }

    // 4. Face completion after `@face <actor>, ` or `face=`
    const faceKwMatch = /^@(?:show|face)\s+([\p{L}\p{N}_-]+).*?(?:face=|,\s*)([\p{L}\p{N}_-]*)$/u.exec(
      trimmedPrefix,
    );
    if (faceKwMatch && this.manifest.actors) {
      const actorRaw = faceKwMatch[1]!;
      const canonical = this.resolveActorId(actorRaw);
      const actorInfo = canonical ? this.manifest.actors[canonical] : undefined;
      if (trimmedPrefix.includes('pose=')) {
        return (actorInfo?.poses ?? []).map((p) => ({
          label: p,
          kind: CompletionItemKind.Enum,
          detail: `${canonical} pose`,
        }));
      }
      if (trimmedPrefix.includes('face=') || trimmedPrefix.startsWith('@face')) {
        return (actorInfo?.faces ?? []).map((f) => ({
          label: f,
          kind: CompletionItemKind.Enum,
          detail: `${canonical} face`,
        }));
      }
    }

    // 5. Speaker header face completion `アリス(` or `alice(`
    const speakerFaceMatch = /^([\p{L}_][\p{L}\p{N}_-]*)\([\p{L}\p{N}_-]*$/u.exec(trimmedPrefix);
    if (speakerFaceMatch && this.manifest.actors) {
      const canonical = this.resolveActorId(speakerFaceMatch[1]!);
      const actorInfo = canonical ? this.manifest.actors[canonical] : undefined;
      return (actorInfo?.faces ?? []).map((f) => ({
        label: f,
        kind: CompletionItemKind.Enum,
        detail: `${canonical} face`,
      }));
    }

    // 6. Inline `[!` cue completion
    if (/\[![\p{L}\p{N}_-]*$/u.test(prefix)) {
      const utt = this.findUtteranceAtLine(doc.ast, position.line + 1);
      if (utt) {
        return utt.cues.map((c) => ({
          label: c.name,
          kind: CompletionItemKind.Event,
          detail: 'local inline cue',
        }));
      }
    }

    // 7. Text tags after `[~` and `[/~`, and their arguments
    if (/\[\/?~[\p{L}\p{N}_-]*$/u.test(prefix)) {
      return (this.manifest.textTags ?? []).map(({ name, args }) => ({
        label: name,
        kind: CompletionItemKind.Function,
        detail: `[~${[name, args.map(({ key, defaultValue }) => `${key}=${JSON.stringify(defaultValue)}`).join(', ')].filter(Boolean).join(' ')}]`,
      }));
    }
    const tagArgs = /\[~([\p{L}_][\p{L}\p{N}_-]*)((?:[^\]"']|"[^"]*"|'[^']*')*[\s,])[\p{L}\p{N}_-]*$/u.exec(prefix);
    if (tagArgs) {
      const [, name, written] = tagArgs;
      const given = new Set(Array.from(written!.matchAll(/([\p{L}\p{N}_-]+)=/gu), ([, key]) => key));
      const tag = this.manifest.textTags?.find((candidate) => candidate.name === name);
      return (tag?.args ?? [])
        .filter(({ key }) => !given.has(key))
        .map(({ key, defaultValue }) => ({
          label: key,
          kind: CompletionItemKind.Variable,
          detail: `${typeof defaultValue}, ${JSON.stringify(defaultValue)} if left out`,
          insertText: `${key}=`,
        }));
    }

    // 8. Directive / @proc / hostProc completions after `@`
    if (/^@[\w.-]*$/.test(trimmedPrefix)) {
      const items: CompletionItem[] = [];
      for (const [name, info] of Object.entries(DIRECTIVE_DOCS)) {
        items.push({
          label: `@${name}`,
          kind: CompletionItemKind.Keyword,
          detail: info.detail,
          documentation: info.doc,
          insertText: name,
        });
      }
      for (const [name, { node }] of this.collectAllLocalProcs().entries()) {
        const sig = node.params
          .map((p) => (p.defaultValue ? `${p.name}=${String(p.defaultValue.value)}` : p.name))
          .join(', ');
        items.push({
          label: `@${name}`,
          kind: CompletionItemKind.Function,
          detail: `@proc ${name}(${sig})`,
          insertText: name,
        });
      }
      for (const hp of this.manifest.hostProcs ?? []) {
        items.push({
          label: `@${hp.name}`,
          kind: CompletionItemKind.Method,
          detail: `host proc (${(hp.params ?? []).join(', ')})`,
          ...(hp.doc !== undefined ? { documentation: hp.doc } : {}),
          insertText: `${hp.name}()`,
        });
      }
      return items;
    }

    return [];
  }

  getHover(uri: string, position: Position): Hover | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;

    const allScenes = this.collectAllScenes();
    const allLocalProcs = this.collectAllLocalProcs();
    const hostProcMap = new Map((this.manifest.hostProcs ?? []).map((p) => [p.name, p]));

    // Check statements across scenes, procs, preamble
    let found: Hover | null = null;
    const inspect = (stmts: readonly StatementNode[]): void => {
      forEachStatement(stmts, (stmt) => {
        if (found) return;
        if (stmt.kind === 'Directive') {
          const nameRange = spanToRange(stmt.nameSpan);
          if (positionInRange(position, nameRange)) {
            const builtin = DIRECTIVE_DOCS[stmt.name];
            if (builtin) {
              found = {
                contents: { kind: 'markdown', value: `\`${builtin.detail}\`\n\n${builtin.doc}` },
                range: nameRange,
              };
              return;
            }
            const localProc = allLocalProcs.get(stmt.name);
            if (localProc) {
              const sig = localProc.node.params
                .map((p) => (p.defaultValue ? `${p.name}=${String(p.defaultValue.value)}` : p.name))
                .join(', ');
              found = {
                contents: { kind: 'markdown', value: `\`@proc ${stmt.name}(${sig})\`` },
                range: nameRange,
              };
              return;
            }
            const hostProc = hostProcMap.get(stmt.name);
            if (hostProc) {
              found = {
                contents: {
                  kind: 'markdown',
                  value: `\`@${hostProc.name}(${(hostProc.params ?? []).join(', ')})\`${hostProc.doc ? `\n\n${hostProc.doc}` : ''}`,
                },
                range: nameRange,
              };
              return;
            }
          }

          if (stmt.name === 'goto' && stmt.args[0]) {
            const targetRange = spanToRange(stmt.args[0].span);
            if (positionInRange(position, targetRange)) {
              const targetName = String(stmt.args[0].value.value);
              const sceneInfo = allScenes.get(targetName);
              if (sceneInfo) {
                found = {
                  contents: {
                    kind: 'markdown',
                    value: `Scene \`${targetName}\`${sceneInfo.title ? ` — ${sceneInfo.title}` : ''}`,
                  },
                  range: targetRange,
                };
              }
            }
          }
        } else if (stmt.kind === 'Utterance') {
          if (stmt.speaker && stmt.speakerSpan && positionInRange(position, spanToRange(stmt.speakerSpan))) {
            const canonical = this.resolveActorId(stmt.speaker);
            const info = canonical ? this.manifest.actors?.[canonical] : undefined;
            if (canonical) {
              const details = info?.faces ? `Faces: ${info.faces.join(', ')}` : 'Actor';
              found = {
                contents: { kind: 'markdown', value: `Actor \`${canonical}\`\n\n${details}` },
                range: spanToRange(stmt.speakerSpan),
              };
            }
          }
        }
      });
    };

    inspect(doc.ast.preamble);
    for (const proc of doc.ast.procs) inspect(proc.body);
    for (const scene of doc.ast.scenes) inspect(scene.body);

    return found;
  }

  getDefinition(uri: string, position: Position): Location | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;

    const allScenes = this.collectAllScenes();
    const allLocalProcs = this.collectAllLocalProcs();
    let result: Location | null = null;

    const search = (stmts: readonly StatementNode[]): void => {
      forEachStatement(stmts, (stmt) => {
        if (result) return;
        if (stmt.kind === 'Directive') {
          if (stmt.name === 'goto' && stmt.args[0]) {
            const argRange = spanToRange(stmt.args[0].span);
            if (positionInRange(position, argRange)) {
              const scene = allScenes.get(String(stmt.args[0].value.value));
              if (scene) {
                result = { uri: scene.uri, range: scene.range };
              }
              return;
            }
          }

          const nameRange = spanToRange(stmt.nameSpan);
          if (positionInRange(position, nameRange)) {
            const localProc = allLocalProcs.get(stmt.name);
            if (localProc) {
              result = { uri: localProc.uri, range: spanToRange(localProc.node.nameSpan) };
              return;
            }
          }
        } else if (stmt.kind === 'Utterance') {
          // Check if cursor is on an inline `[!cueName]` trigger in this utterance
          const line = doc.lines[position.line] ?? '';
          const cueRe = /\[!([\p{L}_][\p{L}\p{N}_-]*)\]/gu;
          let m: RegExpExecArray | null;
          while ((m = cueRe.exec(line)) !== null) {
            const start = m.index;
            const end = m.index + m[0].length;
            if (position.character >= start && position.character <= end) {
              const cueName = m[1]!;
              const cueDef = stmt.cues.find((c) => c.name === cueName);
              if (cueDef) {
                result = { uri, range: spanToRange(cueDef.nameSpan) };
                return;
              }
            }
          }
        }
      });
    };

    search(doc.ast.preamble);
    for (const proc of doc.ast.procs) search(proc.body);
    for (const scene of doc.ast.scenes) search(scene.body);

    return result;
  }

  /**
   * The name of an asset, an actor, a face or a pose at `position`. The language does not know what the game shows for
   * it, so `getDefinition` has no answer for these.
   */
  getGameNameAt(uri: string, position: Position): GameNameReference | null {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const names: GameNameReference[] = [];
    const { preamble, procs, scenes } = doc.ast;
    for (const body of [preamble, ...procs.map((proc) => proc.body), ...scenes.map((scene) => scene.body)]) {
      forEachStatement(body, (stmt) => names.push(...gameNamesIn(stmt)));
    }
    return names.find(({ range }) => positionInRange(position, range)) ?? null;
  }

  getDocumentSymbols(uri: string): DocumentSymbol[] {
    const doc = this.docs.get(uri);
    if (!doc) return [];

    const symbols: DocumentSymbol[] = [];
    for (const proc of doc.ast.procs) {
      symbols.push({
        name: proc.name,
        detail: `@proc(${proc.params.map((p) => p.name).join(', ')})`,
        kind: SymbolKind.Function,
        range: spanToRange(proc.span),
        selectionRange: spanToRange(proc.nameSpan),
      });
    }

    for (const scene of doc.ast.scenes) {
      const children: DocumentSymbol[] = [];
      forEachStatement(scene.body, (stmt) => {
        if (stmt.kind === 'Utterance') {
          for (const cue of stmt.cues) {
            children.push({
              name: `!${cue.name}`,
              kind: SymbolKind.Event,
              range: spanToRange(cue.span),
              selectionRange: spanToRange(cue.nameSpan),
            });
          }
        }
      });

      symbols.push({
        name: scene.name,
        ...(scene.title !== undefined ? { detail: scene.title } : {}),
        kind: SymbolKind.Module,
        range: spanToRange(scene.span),
        selectionRange: spanToRange(scene.nameSpan),
        ...(children.length > 0 ? { children } : {}),
      });
    }

    return symbols;
  }

  getCodeActions(uri: string, _range: Range, prefix = 'line'): CodeAction[] {
    const doc = this.docs.get(uri);
    if (!doc) return [];
    const { edits, addedIds } = ensureLineIds(doc.text, prefix);
    if (edits.length === 0) return [];
    return [
      {
        title: `Insert missing #id: tags (${addedIds.length} line${addedIds.length === 1 ? '' : 's'})`,
        kind: 'quickfix',
        edit: {
          changes: { [uri]: edits },
        },
      },
    ];
  }

  private findUtteranceAtLine(ast: PbtalkDocument, oneBasedLine: number): UtteranceNode | null {
    let match: UtteranceNode | null = null;
    const visit = (stmts: readonly StatementNode[]): void => {
      forEachStatement(stmts, (stmt) => {
        if (
          stmt.kind === 'Utterance' &&
          oneBasedLine >= stmt.span.line &&
          oneBasedLine <= stmt.span.endLine
        ) {
          match = stmt;
        }
      });
    };
    visit(ast.preamble);
    for (const s of ast.scenes) visit(s.body);
    return match;
  }

  /**
   * Standard LSP JSON-RPC 2.0 message handler for stdio editors and Tauri/Monaco bridges.
   */
  handleJsonRpcMessage(message: JsonRpcMessage): JsonRpcHandleResult {
    const notifications: JsonRpcNotification[] = [];
    const isRequest = 'id' in message;
    const id = isRequest ? message.id : null;
    const params = (message.params ?? {}) as Record<string, unknown>;

    const respond = (result: unknown): JsonRpcHandleResult => ({
      ...(isRequest ? { response: { jsonrpc: '2.0', id, result } } : {}),
      notifications,
    });

    switch (message.method) {
      case 'initialize':
        return respond({
          capabilities: {
            textDocumentSync: 1,
            completionProvider: { triggerCharacters: ['@', ' ', ',', '=', '(', '!', '~'] },
            hoverProvider: true,
            definitionProvider: true,
            documentSymbolProvider: true,
            codeActionProvider: true,
          },
          serverInfo: { name: 'periberri-pbtalk-lsp', version: '0.1.0' },
        });

      case 'initialized':
      case 'exit':
        return { notifications };

      case 'shutdown':
        return respond(null);

      case 'textDocument/didOpen': {
        const td = params['textDocument'] as { uri: string; text: string; version?: number };
        this.openDocument(td.uri, td.text, td.version ?? 1);
        notifications.push({
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri: td.uri, diagnostics: this.getDiagnostics(td.uri) },
        });
        return { notifications };
      }

      case 'textDocument/didChange': {
        const td = params['textDocument'] as { uri: string; version?: number };
        const changes = params['contentChanges'] as Array<{ text: string }>;
        const latest = changes[changes.length - 1];
        if (latest) {
          this.updateDocument(td.uri, latest.text, td.version);
          notifications.push({
            jsonrpc: '2.0',
            method: 'textDocument/publishDiagnostics',
            params: { uri: td.uri, diagnostics: this.getDiagnostics(td.uri) },
          });
        }
        return { notifications };
      }

      case 'textDocument/didClose': {
        const td = params['textDocument'] as { uri: string };
        this.closeDocument(td.uri);
        notifications.push({
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri: td.uri, diagnostics: [] },
        });
        return { notifications };
      }

      case 'textDocument/completion': {
        const td = params['textDocument'] as { uri: string };
        const pos = params['position'] as Position;
        return respond(this.getCompletions(td.uri, pos));
      }

      case 'textDocument/hover': {
        const td = params['textDocument'] as { uri: string };
        const pos = params['position'] as Position;
        return respond(this.getHover(td.uri, pos));
      }

      case 'textDocument/definition': {
        const td = params['textDocument'] as { uri: string };
        const pos = params['position'] as Position;
        return respond(this.getDefinition(td.uri, pos));
      }

      case 'textDocument/documentSymbol': {
        const td = params['textDocument'] as { uri: string };
        return respond(this.getDocumentSymbols(td.uri));
      }

      case 'textDocument/codeAction': {
        const td = params['textDocument'] as { uri: string };
        const range = params['range'] as Range;
        return respond(this.getCodeActions(td.uri, range));
      }

      case 'periberri/ensureLineIds': {
        const uri = params['uri'] as string;
        const prefix = (params['prefix'] as string | undefined) ?? 'line';
        const doc = this.docs.get(uri);
        if (!doc) return respond({ text: '', edits: [], addedIds: [] });
        return respond(ensureLineIds(doc.text, prefix));
      }

      default:
        return isRequest
          ? {
              response: {
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: `Method not found: ${message.method}` },
              },
              notifications,
            }
          : { notifications };
    }
  }
}
