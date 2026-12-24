import { fnv1a32 } from '@periberri/asset';
import {
  BUILTIN_DIRECTIVES,
  type ArgValue,
  type DirectiveArg,
  type ExprNode,
  type PbtalkDiagnostic,
  type PbtalkDocument,
  type StatementNode,
} from './ast.ts';
import {
  BinaryWriter,
  NO_SYM,
  PBC_VERSION,
  PbcBinaryOp,
  PbcOp,
  PbcUnaryOp,
  PbcValTag,
  encodePbc,
  type PbcConstValue,
  type PbcCueEntry,
  type PbcEncodedArg,
  type PbcImportEntry,
  type PbcLineEntry,
  type PbcProcEntry,
  type PbcSceneEntry,
} from './bytecode.ts';
import { parsePbtalk } from './parser.ts';

export interface ExtractedLine {
  id: string;
  stringId: number;
  kind: 'utterance' | 'choice' | 'scene_title' | 'display_name';
  speaker?: string;
  displayName?: string;
  text: string;
  plainText: string;
  cues: string[];
  voice?: string;
  scene: string;
  file?: string;
  line: number;
}

export interface ProcImport {
  procId: number;
  name: string;
}

export interface CompilePbtalkOptions {
  file?: string;
  /** Optional explicit ProcId mapping for host TS procedures */
  procIds?: ReadonlyMap<string, number> | Record<string, number>;
  /** Optional speaker alias map (e.g. `{ 'アリス': 'alice' }`) */
  speakerAliases?: Record<string, string>;
}

export interface CompilePbtalkResult {
  bytecode: Uint8Array;
  lines: ExtractedLine[];
  scenes: string[];
  procs: string[];
  imports: ProcImport[];
  /** Default locale string table keyed by uint32 StringId */
  stringTable: Map<number, string>;
  diagnostics: PbtalkDiagnostic[];
}

export function computeStringId(lineId: string): number {
  const hash = fnv1a32(lineId);
  // Reserve 0 as "no string"
  return hash === 0 ? 1 : hash;
}

class PbtalkCompiler {
  private readonly symbols: string[] = [];
  private readonly symMap = new Map<string, number>();
  private readonly scenes: PbcSceneEntry[] = [];
  private readonly procs: PbcProcEntry[] = [];
  private readonly localProcIndex = new Map<string, number>();
  private readonly imports: PbcImportEntry[] = [];
  private readonly importList: ProcImport[] = [];
  private readonly importMap = new Map<string, number>();
  private readonly presetProcIds = new Map<string, number>();
  private readonly lineEntries: PbcLineEntry[] = [];
  private readonly extractedLines: ExtractedLine[] = [];
  private readonly stringTable = new Map<number, string>();
  private readonly code = new BinaryWriter(512);
  private readonly diagnostics: PbtalkDiagnostic[] = [];
  private readonly file?: string;
  private readonly speakerAliases: Record<string, string>;
  private nextAutoProcId = 1;
  private syntheticCounter = 0;

  constructor(options?: CompilePbtalkOptions) {
    this.file = options?.file;
    this.speakerAliases = options?.speakerAliases ?? {};
    if (options?.procIds) {
      const entries =
        options.procIds instanceof Map
          ? Array.from(options.procIds.entries())
          : Object.entries(options.procIds);
      for (const [name, id] of entries) {
        this.presetProcIds.set(name, id);
        if (id >= this.nextAutoProcId) this.nextAutoProcId = id + 1;
      }
    }
  }

  private internSym(name: string): number {
    const existing = this.symMap.get(name);
    if (existing !== undefined) return existing;
    const id = this.symbols.length;
    this.symbols.push(name);
    this.symMap.set(name, id);
    return id;
  }

  private getOrImportHostProc(name: string): number {
    const existing = this.importMap.get(name);
    if (existing !== undefined) return existing;
    const procId = this.presetProcIds.get(name) ?? this.nextAutoProcId++;
    const nameSym = this.internSym(name);
    this.importMap.set(name, procId);
    this.imports.push({ procId, nameSym });
    this.importList.push({ procId, name });
    return procId;
  }

  private encodeValue(val: ArgValue, paramSlots: ReadonlyMap<string, number> | null): PbcConstValue {
    if (val.kind === 'boolean') return { tag: PbcValTag.Bool, value: val.value };
    if (val.kind === 'number') return { tag: PbcValTag.Number, value: val.value };
    if (val.kind === 'ident') {
      const slot = paramSlots?.get(val.value);
      if (slot !== undefined) {
        return { tag: PbcValTag.ParamRef, slot };
      }
      return { tag: PbcValTag.Symbol, symId: this.internSym(val.value) };
    }
    // Non-dialogue string arg (e.g. ease="outQuad", rule="blind_wipe")
    return { tag: PbcValTag.Symbol, symId: this.internSym(val.value) };
  }

  private encodeArgs(
    args: readonly DirectiveArg[],
    paramSlots: ReadonlyMap<string, number> | null,
  ): PbcEncodedArg[] {
    return args.map((arg) => ({
      nameSym: arg.name !== undefined ? this.internSym(arg.name) : NO_SYM,
      value: this.encodeValue(arg.value, paramSlots),
    }));
  }

  private registerString(
    id: string,
    text: string,
    meta: Omit<ExtractedLine, 'id' | 'stringId' | 'text'>,
  ): number {
    const stringId = computeStringId(id);
    this.stringTable.set(stringId, text);
    this.extractedLines.push({
      id,
      stringId,
      text,
      ...meta,
    });
    return stringId;
  }

  compile(doc: PbtalkDocument): CompilePbtalkResult {
    this.diagnostics.push(...doc.diagnostics);

    // Pre-register local @proc indices so procs and scenes can call them in any order
    for (let i = 0; i < doc.procs.length; i++) {
      const proc = doc.procs[i]!;
      this.localProcIndex.set(proc.name, i);
    }

    // Emit local @proc bodies first
    for (let i = 0; i < doc.procs.length; i++) {
      const proc = doc.procs[i]!;
      const pc = this.code.length;
      const paramSlots = new Map<string, number>();
      const encodedParams = proc.params.map((p, slot) => {
        paramSlots.set(p.name, slot);
        return {
          nameSym: this.internSym(p.name),
          defaultValue:
            p.defaultValue !== undefined
              ? this.encodeValue(p.defaultValue, null)
              : ({ tag: PbcValTag.None } as PbcConstValue),
        };
      });

      this.procs.push({
        nameSym: this.internSym(proc.name),
        pc,
        params: encodedParams,
      });

      for (const stmt of proc.body) {
        this.emitStatement(stmt, `@proc:${proc.name}`, paramSlots);
      }
      this.code.writeU8(PbcOp.Ret);
    }

    // Emit each @scene
    for (const scene of doc.scenes) {
      const nameSym = this.internSym(scene.name);
      let titleStringId = 0;
      if (scene.title !== undefined) {
        const titleId = `__scene_${scene.name}_title`;
        titleStringId = this.registerString(titleId, scene.title, {
          kind: 'scene_title',
          plainText: scene.title,
          cues: [],
          scene: scene.name,
          ...(this.file !== undefined ? { file: this.file } : {}),
          line: scene.span.line,
        });
      }

      const pc = this.code.length;
      this.scenes.push({ nameSym, titleStringId, pc });

      for (const stmt of scene.body) {
        this.emitStatement(stmt, scene.name, null);
      }
      this.code.writeU8(PbcOp.EndScene);
    }

    const bytecode = encodePbc({
      version: PBC_VERSION,
      flags: 0,
      symbols: this.symbols,
      scenes: this.scenes,
      procs: this.procs,
      imports: this.imports,
      lines: this.lineEntries,
      code: this.code.toUint8Array(),
    });

    return {
      bytecode,
      lines: this.extractedLines,
      scenes: doc.scenes.map((s) => s.name),
      procs: doc.procs.map((p) => p.name),
      imports: this.importList,
      stringTable: this.stringTable,
      diagnostics: this.diagnostics,
    };
  }

  private emitExpr(expr: ExprNode, paramSlots: ReadonlyMap<string, number> | null): void {
    if (expr.kind === 'Literal') {
      this.code.writeU8(PbcOp.PushConst);
      if (typeof expr.value === 'boolean') {
        this.code.writeConstValue({ tag: PbcValTag.Bool, value: expr.value });
      } else if (typeof expr.value === 'number') {
        this.code.writeConstValue({ tag: PbcValTag.Number, value: expr.value });
      } else {
        this.code.writeConstValue({ tag: PbcValTag.Symbol, symId: this.internSym(expr.value) });
      }
      return;
    }

    if (expr.kind === 'Ident') {
      const slot = paramSlots?.get(expr.name);
      if (slot !== undefined) {
        this.code.writeU8(PbcOp.LoadParam);
        this.code.writeU16(slot);
      } else {
        // Treat bare dotted/identifier query as zero-arg host proc or symbol
        const procId = this.getOrImportHostProc(expr.name);
        this.code.writeU8(PbcOp.CallHostProc);
        this.code.writeU16(procId);
        this.code.writeArgs([]);
        this.code.writeU8(1); // push result onto eval stack
      }
      return;
    }

    if (expr.kind === 'Call') {
      const procId = this.getOrImportHostProc(expr.target);
      this.code.writeU8(PbcOp.CallHostProc);
      this.code.writeU16(procId);
      this.code.writeArgs(this.encodeArgs(expr.args, paramSlots));
      this.code.writeU8(1); // push result
      return;
    }

    if (expr.kind === 'Unary') {
      this.emitExpr(expr.operand, paramSlots);
      this.code.writeU8(PbcOp.UnaryOp);
      this.code.writeU8(expr.op === '!' ? PbcUnaryOp.Not : PbcUnaryOp.Neg);
      return;
    }

    // Binary
    this.emitExpr(expr.left, paramSlots);
    this.emitExpr(expr.right, paramSlots);
    this.code.writeU8(PbcOp.BinaryOp);
    const opMap: Record<typeof expr.op, number> = {
      '&&': PbcBinaryOp.And,
      '||': PbcBinaryOp.Or,
      '==': PbcBinaryOp.Eq,
      '!=': PbcBinaryOp.Neq,
      '<': PbcBinaryOp.Lt,
      '<=': PbcBinaryOp.Le,
      '>': PbcBinaryOp.Gt,
      '>=': PbcBinaryOp.Ge,
    };
    this.code.writeU8(opMap[expr.op]);
  }

  private emitStatement(
    stmt: StatementNode,
    sceneName: string,
    paramSlots: ReadonlyMap<string, number> | null,
  ): void {
    switch (stmt.kind) {
      case 'PageBreak': {
        this.code.writeU8(PbcOp.PageBreak);
        return;
      }

      case 'Directive': {
        if (stmt.name === 'goto') {
          const targetArg = stmt.args[0];
          const targetName =
            targetArg && (targetArg.value.kind === 'ident' || targetArg.value.kind === 'string')
              ? targetArg.value.value
              : '';
          this.code.writeU8(PbcOp.GotoScene);
          this.code.writeU32(this.internSym(targetName));
          return;
        }

        const localProcIdx = this.localProcIndex.get(stmt.name);
        if (localProcIdx !== undefined) {
          this.code.writeU8(PbcOp.CallLocalProc);
          this.code.writeU16(localProcIdx);
          this.code.writeArgs(this.encodeArgs(stmt.args, paramSlots));
          return;
        }

        if (BUILTIN_DIRECTIVES.has(stmt.name)) {
          this.code.writeU8(PbcOp.Directive);
          this.code.writeU32(this.internSym(stmt.name));
          this.code.writeArgs(this.encodeArgs(stmt.args, paramSlots));
          return;
        }

        // Host TS procedure (e.g. @route.commitTruth())
        const procId = this.getOrImportHostProc(stmt.name);
        this.code.writeU8(PbcOp.CallHostProc);
        this.code.writeU16(procId);
        this.code.writeArgs(this.encodeArgs(stmt.args, paramSlots));
        this.code.writeU8(0); // discard return value
        return;
      }

      case 'Transition': {
        this.code.writeU8(PbcOp.TransitionBegin);
        this.code.writeArgs(this.encodeArgs(stmt.args, paramSlots));
        for (const inner of stmt.body) {
          this.emitStatement(inner, sceneName, paramSlots);
        }
        this.code.writeU8(PbcOp.TransitionEnd);
        return;
      }

      case 'Parallel': {
        this.code.writeU8(PbcOp.ParallelBegin);
        for (const inner of stmt.body) {
          this.emitStatement(inner, sceneName, paramSlots);
        }
        this.code.writeU8(PbcOp.ParallelEnd);
        return;
      }

      case 'If': {
        this.emitExpr(stmt.condition, paramSlots);
        this.code.writeU8(PbcOp.JumpIfFalse);
        const falsePatch = this.code.length;
        this.code.writeU32(0);

        for (const inner of stmt.thenBody) {
          this.emitStatement(inner, sceneName, paramSlots);
        }

        if (stmt.elseBody.length > 0) {
          this.code.writeU8(PbcOp.Jump);
          const endPatch = this.code.length;
          this.code.writeU32(0);

          this.code.patchU32(falsePatch, this.code.length);
          for (const inner of stmt.elseBody) {
            this.emitStatement(inner, sceneName, paramSlots);
          }
          this.code.patchU32(endPatch, this.code.length);
        } else {
          this.code.patchU32(falsePatch, this.code.length);
        }
        return;
      }

      case 'ChoiceGroup': {
        this.code.writeU8(PbcOp.ChoiceBegin);
        this.code.writeU16(stmt.choices.length);

        const optionPatchOffsets: number[] = [];
        for (const choice of stmt.choices) {
          const lineId = choice.lineId ?? `__auto_${sceneName}_${++this.syntheticCounter}`;
          const stringId = this.registerString(lineId, choice.rawText, {
            kind: 'choice',
            plainText: choice.markup.plainText,
            cues: choice.markup.cues.map((c) => c.name),
            scene: sceneName,
            ...(this.file !== undefined ? { file: this.file } : {}),
            line: choice.headerLine,
          });
          const lineIdHash = computeStringId(lineId);

          this.code.writeU8(PbcOp.ChoiceOption);
          this.code.writeU32(stringId);
          this.code.writeU32(lineIdHash);
          optionPatchOffsets.push(this.code.length);
          this.code.writeU32(0);
        }

        this.code.writeU8(PbcOp.ChoiceWait);

        const endPatches: number[] = [];
        for (let i = 0; i < stmt.choices.length; i++) {
          const choice = stmt.choices[i]!;
          this.code.patchU32(optionPatchOffsets[i]!, this.code.length);
          for (const inner of choice.body) {
            this.emitStatement(inner, sceneName, paramSlots);
          }
          this.code.writeU8(PbcOp.Jump);
          endPatches.push(this.code.length);
          this.code.writeU32(0);
        }

        const afterChoicesPc = this.code.length;
        for (const patch of endPatches) {
          this.code.patchU32(patch, afterChoicesPc);
        }
        return;
      }

      case 'Utterance': {
        const lineId = stmt.lineId ?? `__auto_${sceneName}_${++this.syntheticCounter}`;
        const canonicalSpeaker =
          stmt.speaker !== undefined
            ? (this.speakerAliases[stmt.speaker] ?? stmt.speaker)
            : undefined;

        const stringId = this.registerString(lineId, stmt.rawText, {
          kind: 'utterance',
          ...(canonicalSpeaker !== undefined ? { speaker: canonicalSpeaker } : {}),
          ...(stmt.displayName !== undefined ? { displayName: stmt.displayName } : {}),
          plainText: stmt.markup.plainText,
          cues: stmt.markup.cues.map((c) => c.name),
          ...(stmt.voice !== undefined ? { voice: stmt.voice } : {}),
          scene: sceneName,
          ...(this.file !== undefined ? { file: this.file } : {}),
          line: stmt.span.line,
        });
        const lineIdHash = computeStringId(lineId);

        let displayNameStringId = 0;
        if (stmt.displayName !== undefined) {
          const dnId = `${lineId}__display`;
          displayNameStringId = this.registerString(dnId, stmt.displayName, {
            kind: 'display_name',
            ...(canonicalSpeaker !== undefined ? { speaker: canonicalSpeaker } : {}),
            displayName: stmt.displayName,
            plainText: stmt.displayName,
            cues: [],
            scene: sceneName,
            ...(this.file !== undefined ? { file: this.file } : {}),
            line: stmt.span.line,
          });
        }

        // Emit inline cue subroutines right after jumping over them
        const cueEntries: PbcCueEntry[] = [];
        if (stmt.cues.length > 0) {
          this.code.writeU8(PbcOp.Jump);
          const skipCuesPatch = this.code.length;
          this.code.writeU32(0);

          for (const cue of stmt.cues) {
            const cuePc = this.code.length;
            cueEntries.push({
              nameSym: this.internSym(cue.name),
              pc: cuePc,
            });
            for (const inner of cue.body) {
              this.emitStatement(inner, sceneName, paramSlots);
            }
            this.code.writeU8(PbcOp.Ret);
          }

          this.code.patchU32(skipCuesPatch, this.code.length);
        }

        const lineIndex = this.lineEntries.length;
        this.lineEntries.push({
          stringId,
          lineIdHash,
          speakerSym:
            canonicalSpeaker !== undefined ? this.internSym(canonicalSpeaker) : NO_SYM,
          displayNameStringId,
          faceSym: stmt.face !== undefined ? this.internSym(stmt.face) : NO_SYM,
          voiceSym: stmt.voice !== undefined ? this.internSym(stmt.voice) : NO_SYM,
          cues: cueEntries,
        });

        this.code.writeU8(PbcOp.Say);
        this.code.writeU32(lineIndex);
        return;
      }
    }
  }
}

/**
 * Compiles a `.pbtalk` AST or source string into binary `.pbc` bytecode (zero raw dialogue strings)
 * plus extracted localization lines and host ProcId imports.
 */
export function compilePbtalk(
  docOrSource: PbtalkDocument | string,
  options?: CompilePbtalkOptions,
): CompilePbtalkResult {
  const doc = typeof docOrSource === 'string' ? parsePbtalk(docOrSource) : docOrSource;
  return new PbtalkCompiler(options).compile(doc);
}
