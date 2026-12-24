# PeriBerri Engine — Native Rust Workspace (`native/`)

Rust crates that connect games compiled ahead of time with PerryTS (`perry.nativeLibrary`) to the OS and drivers.

## Status

These crates are in use.

- `periberri-wgpu` opens the window, reads the keyboard, mouse and touches, and draws through `wgpu` in native games.
- `periberri-gui` lays out and rasterizes text for `@periberri/gui` in native games.
- `periberri-audio` plays the sound of native games.
- `periberri-fetch` makes HTTP requests and WebSocket connections for native games.
- `periberri-fs` is used by the PeriBerri Studio backend. Games do not use it.

Builds of the first four are set up for macOS, Windows, Linux and iOS. `perry-ios-stdlib` is not a crate but one C file that iOS games link in place of a library of Perry.

The others are not connected to games. The function names and signatures that `@periberri/hal/native` and `@periberri/platform` expect from them do not match what they export.

All crates target **Rust 2024 edition**, have **zero required crates.io dependencies**, and build as `rlib` + `staticlib` + `cdylib`.

## Crates

| Crate | Role | Optional Features |
| :-- | :-- | :-- |
| [`periberri-fs`](./periberri-fs/README.md) | RFC 8439 ChaCha20 cipher, `PLPK` v1 `.pak` builder/reader (static embedded & file-backed), FNV-1a 64-bit `AssetId`, atomic save I/O | — |
| [`periberri-wgpu`](./periberri-wgpu/README.md) | Window, input and `wgpu` rendering for native games, plus startup ordering for the Steam overlay that is not in use yet | `wgpu-native` |
| [`periberri-gui`](./periberri-gui/README.md) | Yoga layout and system-font text rasterization for `@periberri/gui` in native games | `gui-native` |
| [`periberri-fetch`](./periberri-fetch/README.md) | HTTP requests and WebSocket connections for native games, and why Perry's own are not used | `fetch-native` |
| [`periberri-audio`](./periberri-audio/README.md) | Sound output for native games: a ring buffer from the game to the audio thread of the system | `audio-native` |
| [`periberri-net`](./periberri-net/README.md) | Dual-channel (`ReliableOrdered` + `UnreliableUnordered`) packet session, `PLNT` framing, loopback pair & non-blocking UDP | — |
| [`periberri-steam`](./periberri-steam/README.md) | Steamworks startup and callbacks; in-memory stand-ins for achievements, cloud saves and auth tickets | `steamworks-sdk` |

## Rust 2024 FFI Conventions

- All C-ABI exports use `#[unsafe(no_mangle)] pub [unsafe] extern "C" fn ...`.
- External C SDK declarations (behind opt-in features) use `unsafe extern "C" { ... }`.
- Shared registries use `OnceLock<Mutex<...>>` and atomics (no `static mut`).

## Build & Test

```bash
cargo test --workspace
cargo check --workspace --all-features
```
