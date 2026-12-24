# `@periberri/asset`

Binary `.pak` archive container, deterministic 64-bit `AssetId` hashing, pure-TypeScript RFC 8439 ChaCha20 encryption, and runtime `AssetManager` for PeriBerri.

## Features

- **Filename-free 64-bit `AssetId`**: `hashAssetId(logicalPath)` normalizes paths and computes a deterministic 64-bit hash. File names are not written to the `.pak` directory. An unencrypted `.pak` can still contain readable names inside its payloads, such as scene and actor names in compiled scripts.
- **Pure-TS RFC 8439 ChaCha20**: `chacha20Crypt` + per-entry 12-byte nonce derivation (`deriveEntryNonce`) from the project build key and `AssetId`, encrypting both directory tables and entry payloads. Nonces are deterministic, so use a new key for each release. The key has to ship with the game, so encryption deters casual copying and nothing more. There is no integrity check.
- **`.pak` Archive (`PLPK` v1)**: 16-byte header, 32-byte directory entries sorted by `id`, and 16-byte aligned payloads. The compression fields are reserved and unused.
- **`AssetManager`**: Mounts `boot.pak`, priority-ordered DLC packs, switchable language chunks (`lang-ja.pak`, `lang-en.pak`), and dynamically registered runtime assets (mods, user VRM avatars).

## Binary Format (`PLPK` v1)

The Rust crate `native/periberri-fs` uses a different 32-byte header and cannot read these files.

| Section | Offset / Size | Layout (Little-Endian) |
| :--- | :--- | :--- |
| **Header** | `0..16` (16 bytes) | `magic: "PLPK"` (4B), `version: u16` (`1`), `flags: u16` (bit 0 = encrypted), `entryCount: u32`, `reserved: u32` |
| **Directory** | `16..16 + N*32` | `N` entries of 32B: `{ id: u64, offset: u32, size: u32, kind: u16, flags: u16, uncompressedSize: u32, reserved: u64 }` (encrypted as a whole when `flags & 1`) |
| **Payloads** | 16-byte aligned | Raw or per-entry ChaCha20 encrypted byte slices |

## Usage

```ts
import {
  AssetKind,
  AssetManager,
  buildPak,
  deriveBuildKey,
  hashAssetId,
} from '@periberri/asset';

const key = deriveBuildKey('my-game-release-key');
const bootPak = buildPak(
  [{ logicalPath: 'bg/classroom.tex', kind: AssetKind.Texture, data: texBytes }],
  { key },
);

const assets = new AssetManager();
assets.mountPak('boot.pak', bootPak, { key });
assets.mountLocalePak('ja', jaPakBytes, { key });
assets.mountLocalePak('en', enPakBytes, { key });
assets.setActiveLocale('en');

const slice = assets.getSlice(hashAssetId('bg/classroom.tex'));
```
