# `periberri-fs`

Native filesystem, asset packaging (`PLPK` v1 `.pak`), pure-Rust RFC 8439 ChaCha20 stream cipher, and crash-safe atomic save persistence.

## Features & Invariants

- **RFC 8439 ChaCha20**: `chacha20_block`, `chacha20_xor`, and per-entry nonce derivation (`derive_entry_nonce`).
- **Binary `.pak` (`PLPK` v1)**. Not compatible with `@periberri/asset`: the header size, nonce derivation, kind numbers and directory encryption all differ, so neither side can read the other's files.
  - 32-byte header (`PLPK` magic, version `1`, archive flags, entry count, directory offset, 12-byte base nonce).
  - Exact 32-byte `PakEntry` directory records (`id: u64, offset: u32, size: u32, kind: u16, flags: u16, uncompressed_size: u32, reserved: u64`), sorted by FNV-1a 64-bit `AssetId` for O(log N) binary search.
  - Reads from static bytes without copying them (`PakReader::from_static_bytes`), from owned buffers, or from a file (`PakReader::open_file`).
- **Atomic Persistence (`atomic_write_file`)**: writes to a unique `.tmp` sibling, calls `File::sync_all()`, and atomically replaces the target via `std::fs::rename` so `.psav` saves and Studio project files are never half-written.

## Rust 2024 C-ABI Exports

- `periberri_fs_mount_embedded(ptr, len, key_ptr) -> u32`
- `periberri_fs_open_pak(path_ptr, path_len, key_ptr) -> u32`
- `periberri_fs_unmount(handle) -> i32`
- `periberri_fs_asset_size(handle, asset_id) -> i64`
- `periberri_fs_read_asset(handle, asset_id, out_buf, out_cap) -> i64`
- `periberri_fs_save_write(path_ptr, path_len, data_ptr, data_len) -> i32`
- `periberri_fs_save_read(path_ptr, path_len, out_buf, out_cap) -> i64`
- `periberri_fs_hash_asset_id(path_ptr, path_len) -> u64`
- `periberri_fs_chacha20_xor(key_ptr, nonce_ptr, counter, data_ptr, data_len) -> i32`
