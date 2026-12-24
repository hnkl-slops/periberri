import type { TextTagDeclaration } from '../textTags.ts';

export interface Position {
  /** 0-based line number */
  line: number;
  /** 0-based character offset */
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Location {
  uri: string;
  range: Range;
}

export const DiagnosticSeverity = {
  Error: 1,
  Warning: 2,
  Information: 3,
  Hint: 4,
} as const;

export type DiagnosticSeverity = (typeof DiagnosticSeverity)[keyof typeof DiagnosticSeverity];

export interface LspDiagnostic {
  range: Range;
  severity: DiagnosticSeverity;
  code?: string;
  source?: string;
  message: string;
}

export const CompletionItemKind = {
  Text: 1,
  Method: 2,
  Function: 3,
  Field: 5,
  Variable: 6,
  Class: 7,
  Module: 9,
  Property: 10,
  Value: 12,
  Enum: 13,
  Keyword: 14,
  Snippet: 15,
  File: 17,
  Reference: 18,
  Event: 23,
} as const;

export type CompletionItemKind = (typeof CompletionItemKind)[keyof typeof CompletionItemKind];

export interface CompletionItem {
  label: string;
  kind: CompletionItemKind;
  detail?: string;
  documentation?: string;
  insertText?: string;
}

export interface Hover {
  contents: {
    kind: 'markdown' | 'plaintext';
    value: string;
  };
  range?: Range;
}

export const SymbolKind = {
  Module: 2,
  Namespace: 3,
  Method: 6,
  Function: 12,
  Event: 24,
} as const;

export type SymbolKind = (typeof SymbolKind)[keyof typeof SymbolKind];

export interface DocumentSymbol {
  name: string;
  detail?: string;
  kind: SymbolKind;
  range: Range;
  selectionRange: Range;
  children?: DocumentSymbol[];
}

/** A name in a script that the game gives a meaning to, such as an asset, an actor or a face. */
export interface GameNameReference {
  name: string;
  /** The actor that a face or a pose belongs to, as the script writes it. */
  actor?: string;
  range: Range;
}

export interface TextEdit {
  range: Range;
  newText: string;
}

export interface CodeAction {
  title: string;
  kind?: string;
  diagnostics?: LspDiagnostic[];
  edit?: {
    changes: Record<string, TextEdit[]>;
  };
}

export interface ActorManifestEntry {
  aliases?: string[];
  poses?: string[];
  faces?: string[];
  description?: string;
}

export interface HostProcManifestEntry {
  name: string;
  params?: string[];
  doc?: string;
}

export interface PeriBerriProjectManifest {
  actors?: Record<string, ActorManifestEntry>;
  assets?: {
    backgrounds?: string[];
    bgm?: string[];
    bgs?: string[];
    se?: string[];
    voices?: string[];
    rules?: string[];
  };
  hostProcs?: HostProcManifestEntry[];
  /** The tags that `[~name]` may name. Without the list, they are not checked. */
  textTags?: readonly TextTagDeclaration[];
  scenes?: Record<string, { uri: string; line: number; title?: string }>;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification;

export interface JsonRpcHandleResult {
  response?: JsonRpcResponse;
  notifications: JsonRpcNotification[];
}
