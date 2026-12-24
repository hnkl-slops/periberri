import { describe, expect, it } from 'vitest';
import {
  AssetKind,
  AssetManager,
  PAK_ALIGNMENT,
  PakReader,
  setPakKey,
  assetIdToHex,
  assetIdToU32Pair,
  buildPak,
  chacha20Crypt,
  deriveBuildKey,
  deriveEntryNonce,
  hashAssetId,
  hexToAssetId,
  u32PairToAssetId,
} from './index.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

describe('@periberri/asset: AssetId & hashing', () => {
  it('computes deterministic normalized 64-bit hashes and roundtrips hex/u32 pairs', () => {
    const a = hashAssetId('assets/images/bg/classroom.png');
    const b = hashAssetId('./assets\\images//bg/classroom.png');
    const c = hashAssetId('/assets/images/bg/classroom.png');
    const d = hashAssetId('assets/images/bg/other.png');

    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(a).not.toBe(d);

    const hex = assetIdToHex(a);
    expect(hex.length).toBe(16);
    expect(hexToAssetId(hex)).toBe(a);
    expect(hexToAssetId(`0x${hex}`)).toBe(a);

    const [lo, hi] = assetIdToU32Pair(a);
    expect(u32PairToAssetId(lo, hi)).toBe(a);
  });
});

describe('@periberri/asset: ChaCha20 RFC 8439 compliance', () => {
  it('matches RFC 8439 Section 2.4.2 test vector exactly', () => {
    const key = new Uint8Array(32);
    for (let i = 0; i < 32; i++) key[i] = i;
    const nonce = hexToBytes('000000000000004a00000000');
    const plaintext = enc.encode(
      "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
    );

    const expected = hexToBytes(
      '6e2e359a2568f98041ba0728dd0d6981' +
        'e97e7aec1d4360c20a27afccfd9fae0b' +
        'f91b65c5524733ab8f593dabcd62b357' +
        '1639d624e65152ab8f530c359f0861d8' +
        '07ca0dbf500d6a6156a38e088a22b65e' +
        '52bc514d16ccf806818ce91ab7793736' +
        '5af90bbf74a35be6b40b8eedf2785e42' +
        '874d',
    );

    const ciphertext = chacha20Crypt(key, nonce, 1, plaintext);
    expect(ciphertext).toEqual(expected);

    const decrypted = chacha20Crypt(key, nonce, 1, ciphertext);
    expect(decrypted).toEqual(plaintext);
  });

  it('derives distinct nonces per AssetId and build key', () => {
    const k1 = deriveBuildKey('periberri-project-alpha');
    const k2 = deriveBuildKey('periberri-project-beta');
    const id1 = hashAssetId('bg/classroom');
    const id2 = hashAssetId('bg/hallway');

    expect(deriveEntryNonce(k1, id1)).not.toEqual(deriveEntryNonce(k1, id2));
    expect(deriveEntryNonce(k1, id1)).not.toEqual(deriveEntryNonce(k2, id1));
    expect(deriveEntryNonce(k1, id1, 0)).not.toEqual(deriveEntryNonce(k1, id1, 1));
  });
});

describe('@periberri/asset: .pak container & AssetManager', () => {
  it('builds and reads unencrypted .pak with 16-byte aligned payloads and zero raw filenames', () => {
    const secretPath = 'assets/sprites/secret_heroine_smile.png';
    const payload1 = enc.encode('PNG_BUILT_BYTES_0123456789');
    const payload2 = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);

    const pakBytes = buildPak([
      { logicalPath: secretPath, kind: AssetKind.Texture, data: payload1 },
      { logicalPath: 'scenarios/ch01.pbc', kind: AssetKind.DialoguePbc, data: payload2 },
    ]);

    const asLatin1 = new TextDecoder('latin1').decode(pakBytes);
    expect(asLatin1.includes('secret_heroine')).toBe(false);
    expect(asLatin1.includes('ch01.pbc')).toBe(false);

    const reader = new PakReader(pakBytes);
    expect(reader.header.version).toBe(1);
    expect(reader.header.encrypted).toBe(false);
    expect(reader.header.entryCount).toBe(2);

    for (const entry of reader.listEntries()) {
      expect(entry.offset % PAK_ALIGNMENT).toBe(0);
    }

    const id1 = hashAssetId(secretPath);
    const id2 = hashAssetId('scenarios/ch01.pbc');
    expect(reader.getSlice(id1)).toEqual(payload1);
    expect(reader.getSlice(id2)).toEqual(payload2);

    const view = reader.getView(id2);
    expect(view).toBeDefined();
    expect(view!.getUint8(0)).toBe(1);
    expect(view!.getUint8(6)).toBe(7);
  });

  it('encrypts directory & payloads and rejects missing or wrong keys', () => {
    const key = deriveBuildKey('release-secret-key-2026');
    const wrongKey = deriveBuildKey('wrong-key');
    const plaintext = enc.encode('VERY_SECRET_SCENARIO_BYTECODE_AND_ART');

    const pakBytes = buildPak(
      [
        { logicalPath: 'scenarios/main.pbc', kind: AssetKind.DialoguePbc, data: plaintext },
        {
          logicalPath: 'audio/bgm_rain.qoa',
          kind: AssetKind.Audio,
          data: new Uint8Array(129).fill(0x5a),
        },
      ],
      { key },
    );

    expect(new TextDecoder('latin1').decode(pakBytes).includes('VERY_SECRET')).toBe(false);

    expect(() => new PakReader(pakBytes)).toThrow(/requires a 32-byte decryption key/);
    expect(() => new PakReader(pakBytes, { key: wrongKey })).toThrow(/Invalid \.pak directory entry/);

    setPakKey(key);
    expect(new PakReader(pakBytes).getSlice(hashAssetId('scenarios/main.pbc'))).toEqual(plaintext);
    setPakKey(undefined);

    const reader = new PakReader(pakBytes, { key });
    expect(reader.header.encrypted).toBe(true);
    expect(reader.getSlice(hashAssetId('scenarios/main.pbc'))).toEqual(plaintext);
    expect(reader.getSlice(hashAssetId('audio/bgm_rain.qoa'))).toEqual(
      new Uint8Array(129).fill(0x5a),
    );
  });

  it('mounts boot.pak, locale chunks (lang-ja / lang-en), and dynamic runtime assets', () => {
    const key = deriveBuildKey('game-key');
    const bootPak = buildPak(
      [
        { logicalPath: 'bg/classroom', kind: AssetKind.Texture, data: enc.encode('BG_TEX') },
        { logicalPath: 'locale/strings', kind: AssetKind.LocaleTable, data: enc.encode('FALLBACK') },
      ],
      { key },
    );
    const jaPak = buildPak(
      [{ logicalPath: 'locale/strings', kind: AssetKind.LocaleTable, data: enc.encode('JA_STRINGS') }],
      { key },
    );
    const enPak = buildPak(
      [{ logicalPath: 'locale/strings', kind: AssetKind.LocaleTable, data: enc.encode('EN_STRINGS') }],
      { key },
    );

    const manager = new AssetManager();
    manager.mountPak('boot.pak', bootPak, { key });
    manager.mountLocalePak('ja', jaPak, { key });
    manager.mountLocalePak('en', enPak, { key });

    expect(dec.decode(manager.getSlice('bg/classroom')!)).toBe('BG_TEX');
    expect(dec.decode(manager.getSlice('locale/strings')!)).toBe('JA_STRINGS');

    manager.setActiveLocale('en');
    expect(dec.decode(manager.getSlice('locale/strings')!)).toBe('EN_STRINGS');

    manager.registerDynamic('bg/classroom', AssetKind.Texture, enc.encode('MOD_BG_TEX'));
    expect(dec.decode(manager.getSlice('bg/classroom')!)).toBe('MOD_BG_TEX');
    expect(manager.getMeta('bg/classroom')?.source).toBe('dynamic');

    manager.unregisterDynamic('bg/classroom');
    expect(dec.decode(manager.getSlice('bg/classroom')!)).toBe('BG_TEX');
  });
});
