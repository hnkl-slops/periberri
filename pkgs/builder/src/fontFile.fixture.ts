/** Makes a font file that has a name and no glyphs, for tests. */
export function buildFontFile({
  names,
  weight = 400,
  italic = false,
  embedding = 0,
  weights,
}: {
  names: Readonly<Record<number, string>>;
  weight?: number;
  italic?: boolean;
  /** The embedding rights in `fsType`. */
  embedding?: number;
  /** The ends of the weight axis of a variable font. */
  weights?: readonly [number, number];
}): Uint8Array {
  const entries = Object.entries(names);
  const name = new DataView(new ArrayBuffer(6 + entries.length * 12 + entries.reduce((sum, [, text]) => sum + text.length * 2, 0)));
  const storage = 6 + entries.length * 12;
  name.setUint16(2, entries.length);
  name.setUint16(4, storage);
  let offset = 0;
  entries.forEach(([id, text], i) => {
    [3, 1, 0x409, Number(id), text.length * 2, offset].forEach((value, field) => name.setUint16(6 + i * 12 + field * 2, value));
    [...text].forEach((char, at) => name.setUint16(storage + offset + at * 2, char.charCodeAt(0)));
    offset += text.length * 2;
  });

  const os2 = new DataView(new ArrayBuffer(96));
  os2.setUint16(4, weight);
  os2.setUint16(8, embedding);
  os2.setUint16(62, italic ? 1 : 0);

  const tables: [tag: string, table: DataView][] = [['OS/2', os2], ['name', name]];
  if (weights) {
    const fvar = new DataView(new ArrayBuffer(36));
    fvar.setUint16(4, 16);
    fvar.setUint16(8, 1);
    fvar.setUint16(10, 20);
    [...'wght'].forEach((char, i) => fvar.setUint8(16 + i, char.charCodeAt(0)));
    fvar.setInt32(20, weights[0] * 65536);
    fvar.setInt32(28, weights[1] * 65536);
    tables.push(['fvar', fvar]);
  }

  const header = 12 + tables.length * 16;
  const file = new Uint8Array(header + tables.reduce((sum, [, table]) => sum + table.byteLength, 0));
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables.length);
  let at = header;
  tables.forEach(([tag, table], i) => {
    const record = 12 + i * 16;
    [...tag].forEach((char, c) => view.setUint8(record + c, char.charCodeAt(0)));
    view.setUint32(record + 8, at);
    view.setUint32(record + 12, table.byteLength);
    file.set(new Uint8Array(table.buffer), at);
    at += table.byteLength;
  });
  return file;
}
