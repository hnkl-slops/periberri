export const PBC_MAGIC = 0x43424c50; // "PLBC" in little-endian
export const PBC_VERSION = 1;

export const PbcOp = {
  Nop: 0,
  Say: 1,
  PageBreak: 2,
  ChoiceBegin: 3,
  ChoiceOption: 4,
  ChoiceWait: 5,
  Jump: 6,
  JumpIfFalse: 7,
  CallLocalProc: 8,
  Ret: 9,
  CallHostProc: 10,
  Directive: 11,
  TransitionBegin: 12,
  TransitionEnd: 13,
  ParallelBegin: 14,
  ParallelEnd: 15,
  GotoScene: 16,
  EndScene: 17,
  PushConst: 18,
  LoadParam: 19,
  UnaryOp: 20,
  BinaryOp: 21,
} as const;

export type PbcOp = (typeof PbcOp)[keyof typeof PbcOp];

export const PbcValTag = {
  None: 0,
  Bool: 1,
  Number: 2,
  Symbol: 3,
  ParamRef: 4,
} as const;

export type PbcValTag = (typeof PbcValTag)[keyof typeof PbcValTag];

export const PbcUnaryOp = {
  Not: 0,
  Neg: 1,
} as const;

export const PbcBinaryOp = {
  And: 0,
  Or: 1,
  Eq: 2,
  Neq: 3,
  Lt: 4,
  Le: 5,
  Gt: 6,
  Ge: 7,
} as const;

export type PbcConstValue =
  | { tag: typeof PbcValTag.None }
  | { tag: typeof PbcValTag.Bool; value: boolean }
  | { tag: typeof PbcValTag.Number; value: number }
  | { tag: typeof PbcValTag.Symbol; symId: number }
  | { tag: typeof PbcValTag.ParamRef; slot: number };

export interface PbcEncodedArg {
  /** 0xffffffff for positional argument */
  nameSym: number;
  value: PbcConstValue;
}

export interface PbcSceneEntry {
  nameSym: number;
  /** 0 if no title */
  titleStringId: number;
  pc: number;
}

export interface PbcProcParamEntry {
  nameSym: number;
  defaultValue: PbcConstValue;
}

export interface PbcProcEntry {
  nameSym: number;
  pc: number;
  params: PbcProcParamEntry[];
}

export interface PbcImportEntry {
  procId: number;
  nameSym: number;
}

export interface PbcCueEntry {
  nameSym: number;
  pc: number;
}

export interface PbcLineEntry {
  stringId: number;
  lineIdHash: number;
  /** 0xffffffff if narration */
  speakerSym: number;
  /** 0 if no displayName override */
  displayNameStringId: number;
  /** 0xffffffff if none */
  faceSym: number;
  /** 0xffffffff if auto/default */
  voiceSym: number;
  cues: PbcCueEntry[];
}

export interface DecodedPbc {
  version: number;
  flags: number;
  symbols: string[];
  scenes: PbcSceneEntry[];
  procs: PbcProcEntry[];
  imports: PbcImportEntry[];
  lines: PbcLineEntry[];
  code: Uint8Array;
}

export const NO_SYM = 0xffffffff;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class BinaryWriter {
  private buf: Uint8Array;
  private view: DataView;
  private len = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  get length(): number {
    return this.len;
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len), 0);
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  writeU8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  writeU16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.len, v & 0xffff, true);
    this.len += 2;
  }

  writeU32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }

  patchU32(offset: number, v: number): void {
    this.view.setUint32(offset, v >>> 0, true);
  }

  writeF64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.len, v, true);
    this.len += 8;
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.byteLength);
    this.buf.set(bytes, this.len);
    this.len += bytes.byteLength;
  }

  writeString(str: string): void {
    const encoded = textEncoder.encode(str);
    this.writeU32(encoded.byteLength);
    this.writeBytes(encoded);
  }

  writeConstValue(val: PbcConstValue): void {
    this.writeU8(val.tag);
    if (val.tag === PbcValTag.Bool) {
      this.writeU8(val.value ? 1 : 0);
    } else if (val.tag === PbcValTag.Number) {
      this.writeF64(val.value);
    } else if (val.tag === PbcValTag.Symbol) {
      this.writeU32(val.symId);
    } else if (val.tag === PbcValTag.ParamRef) {
      this.writeU16(val.slot);
    }
  }

  writeArgs(args: readonly PbcEncodedArg[]): void {
    this.writeU8(args.length);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      this.writeU32(arg.nameSym);
      this.writeConstValue(arg.value);
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

export class BinaryReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  offset: number;

  constructor(bytes: Uint8Array, offset = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = offset;
  }

  get remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  readU8(): number {
    const v = this.bytes[this.offset]!;
    this.offset += 1;
    return v;
  }

  readU16(): number {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readU32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readF64(): number {
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  readBytes(len: number): Uint8Array {
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readString(): string {
    const len = this.readU32();
    return textDecoder.decode(this.readBytes(len));
  }

  readConstValue(): PbcConstValue {
    const tag = this.readU8();
    if (tag === PbcValTag.Bool) {
      return { tag: PbcValTag.Bool, value: this.readU8() !== 0 };
    }
    if (tag === PbcValTag.Number) {
      return { tag: PbcValTag.Number, value: this.readF64() };
    }
    if (tag === PbcValTag.Symbol) {
      return { tag: PbcValTag.Symbol, symId: this.readU32() };
    }
    if (tag === PbcValTag.ParamRef) {
      return { tag: PbcValTag.ParamRef, slot: this.readU16() };
    }
    return { tag: PbcValTag.None };
  }

  readArgs(): PbcEncodedArg[] {
    const count = this.readU8();
    const args: PbcEncodedArg[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const nameSym = this.readU32();
      const value = this.readConstValue();
      args[i] = { nameSym, value };
    }
    return args;
  }
}

export function encodePbc(data: DecodedPbc): Uint8Array {
  const w = new BinaryWriter(512);
  // 28-byte header
  w.writeU8(0x50); // 'P'
  w.writeU8(0x4c); // 'L'
  w.writeU8(0x42); // 'B'
  w.writeU8(0x43); // 'C'
  w.writeU16(data.version);
  w.writeU16(data.flags);
  w.writeU32(data.symbols.length);
  w.writeU32(data.scenes.length);
  w.writeU32(data.procs.length);
  w.writeU32(data.imports.length);
  w.writeU32(data.lines.length);

  // Symbol table (technical identifiers ONLY — never dialogue prose)
  for (const sym of data.symbols) {
    w.writeString(sym);
  }

  for (const scene of data.scenes) {
    w.writeU32(scene.nameSym);
    w.writeU32(scene.titleStringId);
    w.writeU32(scene.pc);
  }

  for (const proc of data.procs) {
    w.writeU32(proc.nameSym);
    w.writeU32(proc.pc);
    w.writeU16(proc.params.length);
    for (const p of proc.params) {
      w.writeU32(p.nameSym);
      w.writeConstValue(p.defaultValue);
    }
  }

  for (const imp of data.imports) {
    w.writeU16(imp.procId);
    w.writeU32(imp.nameSym);
  }

  // Line metadata table (references StringId u32, zero prose strings)
  for (const line of data.lines) {
    w.writeU32(line.stringId);
    w.writeU32(line.lineIdHash);
    w.writeU32(line.speakerSym);
    w.writeU32(line.displayNameStringId);
    w.writeU32(line.faceSym);
    w.writeU32(line.voiceSym);
    w.writeU16(line.cues.length);
    for (const cue of line.cues) {
      w.writeU32(cue.nameSym);
      w.writeU32(cue.pc);
    }
  }

  w.writeU32(data.code.byteLength);
  w.writeBytes(data.code);

  return w.toUint8Array();
}

export function decodePbc(bytes: Uint8Array): DecodedPbc {
  if (bytes.byteLength < 28) {
    throw new Error(`Invalid .pbc: truncated header (${bytes.byteLength} bytes)`);
  }
  const r = new BinaryReader(bytes);
  const magic = r.readU32();
  if (magic !== PBC_MAGIC) {
    throw new Error(`Invalid .pbc magic: expected "PLBC", got 0x${magic.toString(16)}`);
  }
  const version = r.readU16();
  if (version !== PBC_VERSION) {
    throw new Error(`Unsupported .pbc version: ${version}`);
  }
  const flags = r.readU16();
  const symCount = r.readU32();
  const sceneCount = r.readU32();
  const procCount = r.readU32();
  const importCount = r.readU32();
  const lineCount = r.readU32();

  const symbols: string[] = new Array(symCount);
  for (let i = 0; i < symCount; i++) {
    symbols[i] = r.readString();
  }

  const scenes: PbcSceneEntry[] = new Array(sceneCount);
  for (let i = 0; i < sceneCount; i++) {
    scenes[i] = {
      nameSym: r.readU32(),
      titleStringId: r.readU32(),
      pc: r.readU32(),
    };
  }

  const procs: PbcProcEntry[] = new Array(procCount);
  for (let i = 0; i < procCount; i++) {
    const nameSym = r.readU32();
    const pc = r.readU32();
    const paramCount = r.readU16();
    const params: PbcProcParamEntry[] = new Array(paramCount);
    for (let j = 0; j < paramCount; j++) {
      params[j] = {
        nameSym: r.readU32(),
        defaultValue: r.readConstValue(),
      };
    }
    procs[i] = { nameSym, pc, params };
  }

  const imports: PbcImportEntry[] = new Array(importCount);
  for (let i = 0; i < importCount; i++) {
    imports[i] = {
      procId: r.readU16(),
      nameSym: r.readU32(),
    };
  }

  const lines: PbcLineEntry[] = new Array(lineCount);
  for (let i = 0; i < lineCount; i++) {
    const stringId = r.readU32();
    const lineIdHash = r.readU32();
    const speakerSym = r.readU32();
    const displayNameStringId = r.readU32();
    const faceSym = r.readU32();
    const voiceSym = r.readU32();
    const cueCount = r.readU16();
    const cues: PbcCueEntry[] = new Array(cueCount);
    for (let j = 0; j < cueCount; j++) {
      cues[j] = { nameSym: r.readU32(), pc: r.readU32() };
    }
    lines[i] = {
      stringId,
      lineIdHash,
      speakerSym,
      displayNameStringId,
      faceSym,
      voiceSym,
      cues,
    };
  }

  const codeLen = r.readU32();
  const code = r.readBytes(codeLen).slice();

  return {
    version,
    flags,
    symbols,
    scenes,
    procs,
    imports,
    lines,
    code,
  };
}
