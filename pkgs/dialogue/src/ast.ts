import type { ParsedMarkup } from './markup.ts';

export interface SourceSpan {
  /** 1-based start line */
  line: number;
  /** 1-based start column */
  column: number;
  /** 1-based end line */
  endLine: number;
  /** 1-based end column */
  endColumn: number;
}

export interface PbtalkDiagnostic {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export type TextPosition = Pick<SourceSpan, 'line' | 'column'>;

export type ArgValue =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'ident'; value: string };

export interface DirectiveArg {
  name?: string;
  value: ArgValue;
  span: SourceSpan;
}

export type ExprNode =
  | { kind: 'Literal'; value: string | number | boolean; span: SourceSpan }
  | { kind: 'Ident'; name: string; span: SourceSpan }
  | { kind: 'Call'; target: string; args: DirectiveArg[]; span: SourceSpan }
  | { kind: 'Unary'; op: '!' | '-'; operand: ExprNode; span: SourceSpan }
  | {
      kind: 'Binary';
      op: '&&' | '||' | '==' | '!=' | '<' | '<=' | '>' | '>=';
      left: ExprNode;
      right: ExprNode;
      span: SourceSpan;
    };

export interface ProcParam {
  name: string;
  defaultValue?: ArgValue;
  span: SourceSpan;
}

export interface ProcDefNode {
  kind: 'ProcDef';
  name: string;
  nameSpan: SourceSpan;
  params: ProcParam[];
  body: StatementNode[];
  span: SourceSpan;
}

export interface SceneNode {
  kind: 'Scene';
  name: string;
  nameSpan: SourceSpan;
  title?: string;
  args: DirectiveArg[];
  body: StatementNode[];
  span: SourceSpan;
}

export interface DirectiveNode {
  kind: 'Directive';
  name: string;
  nameSpan: SourceSpan;
  args: DirectiveArg[];
  isCallSyntax: boolean;
  span: SourceSpan;
}

export interface TransitionNode {
  kind: 'Transition';
  args: DirectiveArg[];
  body: StatementNode[];
  span: SourceSpan;
}

export interface ParallelNode {
  kind: 'Parallel';
  args: DirectiveArg[];
  body: StatementNode[];
  span: SourceSpan;
}

export interface IfNode {
  kind: 'If';
  condition: ExprNode;
  thenBody: StatementNode[];
  elseBody: StatementNode[];
  span: SourceSpan;
}

export interface PageBreakNode {
  kind: 'PageBreak';
  span: SourceSpan;
}

export interface CueBlockNode {
  kind: 'CueBlock';
  name: string;
  nameSpan: SourceSpan;
  body: StatementNode[];
  span: SourceSpan;
}

export interface UtteranceNode {
  kind: 'Utterance';
  speaker?: string;
  speakerSpan?: SourceSpan;
  face?: string;
  faceSpan?: SourceSpan;
  displayName?: string;
  rawText: string;
  /** Where each line of `rawText` starts in the script. */
  lineStarts: TextPosition[];
  markup: ParsedMarkup;
  lineId?: string;
  lineIdSpan?: SourceSpan;
  voice?: string;
  voiceSpan?: SourceSpan;
  cues: CueBlockNode[];
  lastTextLine: number;
  span: SourceSpan;
}

export interface ChoiceItemNode {
  kind: 'ChoiceItem';
  rawText: string;
  /** Where each line of `rawText` starts in the script. */
  lineStarts: TextPosition[];
  markup: ParsedMarkup;
  lineId?: string;
  lineIdSpan?: SourceSpan;
  body: StatementNode[];
  headerLine: number;
  span: SourceSpan;
}

export interface ChoiceGroupNode {
  kind: 'ChoiceGroup';
  choices: ChoiceItemNode[];
  span: SourceSpan;
}

export type StatementNode =
  | DirectiveNode
  | TransitionNode
  | ParallelNode
  | IfNode
  | PageBreakNode
  | ChoiceGroupNode
  | UtteranceNode;

export interface PbtalkDocument {
  procs: ProcDefNode[];
  scenes: SceneNode[];
  preamble: StatementNode[];
  diagnostics: PbtalkDiagnostic[];
}

export const BUILTIN_DIRECTIVES = new Set<string>([
  'background',
  'show',
  'hide',
  'move',
  'face',
  'pose',
  'camera',
  'effect',
  'shake',
  'bgm',
  'bgs',
  'se',
  'wait',
  'goto',
]);

/** Visits the statements and those inside them. */
export function forEachStatement(stmts: readonly StatementNode[], fn: (stmt: StatementNode) => void): void {
  for (const stmt of stmts) {
    fn(stmt);
    if (stmt.kind === 'Transition' || stmt.kind === 'Parallel') {
      forEachStatement(stmt.body, fn);
    } else if (stmt.kind === 'If') {
      forEachStatement(stmt.thenBody, fn);
      forEachStatement(stmt.elseBody, fn);
    } else if (stmt.kind === 'ChoiceGroup') {
      for (const ch of stmt.choices) {
        forEachStatement(ch.body, fn);
      }
    } else if (stmt.kind === 'Utterance') {
      for (const cue of stmt.cues) {
        forEachStatement(cue.body, fn);
      }
    }
  }
}
