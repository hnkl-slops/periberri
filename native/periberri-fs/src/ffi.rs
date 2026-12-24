//! C-ABI exports for PerryTS `perry.nativeLibrary` integration.

use std::collections::HashMap;
use std::slice;
use std::sync::{Mutex, OnceLock};

use crate::atomic::{atomic_write_file, read_save_file};
use crate::chacha20::chacha20_xor;
use crate::pak::{hash_asset_id_bytes, PakError, PakReader};

pub const FS_ERR_INVALID_ARG: i64 = -1;
pub const FS_ERR_NOT_FOUND: i64 = -2;
pub const FS_ERR_BUFFER_TOO_SMALL: i64 = -3;
pub const FS_ERR_IO_OR_CRYPTO: i64 = -4;

struct Registry {
    next_id: u32,
    readers: HashMap<u32, PakReader>,
}

impl Registry {
    fn new() -> Self {
        Self {
            next_id: 1,
            readers: HashMap::new(),
        }
    }

    fn insert(&mut self, reader: PakReader) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.readers.insert(id, reader);
        id
    }
}

fn registry() -> &'static Mutex<Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Registry::new()))
}

unsafe fn read_key(key_ptr: *const u8) -> Option<[u8; 32]> {
    if key_ptr.is_null() {
        None
    } else {
        let slice = unsafe { slice::from_raw_parts(key_ptr, 32) };
        let mut key = [0u8; 32];
        key.copy_from_slice(slice);
        Some(key)
    }
}

unsafe fn read_utf8_path<'a>(path_ptr: *const u8, path_len: usize) -> Option<&'a str> {
    if path_ptr.is_null() || path_len == 0 {
        return None;
    }
    let bytes = unsafe { slice::from_raw_parts(path_ptr, path_len) };
    std::str::from_utf8(bytes).ok()
}

/// Mounts an embedded `.pak` byte slice and returns a non-zero handle (`0` on error).
/// If `key_ptr` is non-null, 32 bytes are read as the ChaCha20 key.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_mount_embedded(
    ptr: *const u8,
    len: usize,
    key_ptr: *const u8,
) -> u32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(ptr, len) }.to_vec();
    let key = unsafe { read_key(key_ptr) };
    let reader = match PakReader::from_owned_bytes(bytes, key) {
        Ok(r) => r,
        Err(_) => return 0,
    };
    match registry().lock() {
        Ok(mut guard) => guard.insert(reader),
        Err(_) => 0,
    }
}

/// Opens a file-backed `.pak` archive at the UTF-8 path and returns a non-zero handle (`0` on error).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_open_pak(
    path_ptr: *const u8,
    path_len: usize,
    key_ptr: *const u8,
) -> u32 {
    let Some(path) = (unsafe { read_utf8_path(path_ptr, path_len) }) else {
        return 0;
    };
    let key = unsafe { read_key(key_ptr) };
    let reader = match PakReader::open_file(path, key) {
        Ok(r) => r,
        Err(_) => return 0,
    };
    match registry().lock() {
        Ok(mut guard) => guard.insert(reader),
        Err(_) => 0,
    }
}

/// Unmounts a mounted `.pak` handle. Returns `0` on success, `-1` if invalid.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_fs_unmount(handle: u32) -> i32 {
    match registry().lock() {
        Ok(mut guard) => {
            if guard.readers.remove(&handle).is_some() {
                0
            } else {
                -1
            }
        }
        Err(_) => -1,
    }
}

/// Returns the byte size of an asset in a mounted `.pak`, or a negative error code.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_fs_asset_size(handle: u32, asset_id: u64) -> i64 {
    let Ok(guard) = registry().lock() else {
        return FS_ERR_IO_OR_CRYPTO;
    };
    let Some(reader) = guard.readers.get(&handle) else {
        return FS_ERR_INVALID_ARG;
    };
    match reader.find_entry(asset_id) {
        Some(entry) => entry.size as i64,
        None => FS_ERR_NOT_FOUND,
    }
}

/// Reads an asset from a mounted `.pak` into `out_buf`.
/// - If `out_buf` is null, returns the required asset size in bytes (without copying).
/// - Otherwise returns the number of bytes written, or a negative `FS_ERR_*` code.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_read_asset(
    handle: u32,
    asset_id: u64,
    out_buf: *mut u8,
    out_cap: usize,
) -> i64 {
    let Ok(guard) = registry().lock() else {
        return FS_ERR_IO_OR_CRYPTO;
    };
    let Some(reader) = guard.readers.get(&handle) else {
        return FS_ERR_INVALID_ARG;
    };

    if out_buf.is_null() {
        return match reader.find_entry(asset_id) {
            Some(entry) => entry.size as i64,
            None => FS_ERR_NOT_FOUND,
        };
    }

    match reader.read_asset(asset_id) {
        Ok(data) => {
            if data.len() > out_cap {
                return FS_ERR_BUFFER_TOO_SMALL;
            }
            let dst = unsafe { slice::from_raw_parts_mut(out_buf, data.len()) };
            dst.copy_from_slice(&data);
            data.len() as i64
        }
        Err(PakError::AssetNotFound(_)) => FS_ERR_NOT_FOUND,
        Err(_) => FS_ERR_IO_OR_CRYPTO,
    }
}

/// Atomically writes save bytes to `path`. Returns `0` on success, negative on error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_save_write(
    path_ptr: *const u8,
    path_len: usize,
    data_ptr: *const u8,
    data_len: usize,
) -> i32 {
    let Some(path) = (unsafe { read_utf8_path(path_ptr, path_len) }) else {
        return FS_ERR_INVALID_ARG as i32;
    };
    let data = if data_len == 0 {
        &[]
    } else if data_ptr.is_null() {
        return FS_ERR_INVALID_ARG as i32;
    } else {
        unsafe { slice::from_raw_parts(data_ptr, data_len) }
    };
    match atomic_write_file(path, data) {
        Ok(()) => 0,
        Err(_) => FS_ERR_IO_OR_CRYPTO as i32,
    }
}

/// Reads a save file into `out_buf`.
/// - If `out_buf` is null, returns the file size in bytes.
/// - Otherwise returns bytes read or a negative error code.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_save_read(
    path_ptr: *const u8,
    path_len: usize,
    out_buf: *mut u8,
    out_cap: usize,
) -> i64 {
    let Some(path) = (unsafe { read_utf8_path(path_ptr, path_len) }) else {
        return FS_ERR_INVALID_ARG;
    };
    let data = match read_save_file(path) {
        Ok(d) => d,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return FS_ERR_NOT_FOUND,
        Err(_) => return FS_ERR_IO_OR_CRYPTO,
    };
    if out_buf.is_null() {
        return data.len() as i64;
    }
    if data.len() > out_cap {
        return FS_ERR_BUFFER_TOO_SMALL;
    }
    let dst = unsafe { slice::from_raw_parts_mut(out_buf, data.len()) };
    dst.copy_from_slice(&data);
    data.len() as i64
}

/// Computes the FNV-1a 64-bit `AssetId` hash of a path string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_hash_asset_id(path_ptr: *const u8, path_len: usize) -> u64 {
    if path_ptr.is_null() || path_len == 0 {
        return hash_asset_id_bytes(&[]);
    }
    let bytes = unsafe { slice::from_raw_parts(path_ptr, path_len) };
    hash_asset_id_bytes(bytes)
}

/// Applies RFC 8439 ChaCha20 XOR in place. Returns `0` on success, `-1` on null pointers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_fs_chacha20_xor(
    key_ptr: *const u8,
    nonce_ptr: *const u8,
    counter: u32,
    data_ptr: *mut u8,
    data_len: usize,
) -> i32 {
    if key_ptr.is_null() || nonce_ptr.is_null() || (data_len > 0 && data_ptr.is_null()) {
        return -1;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(unsafe { slice::from_raw_parts(key_ptr, 32) });
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(unsafe { slice::from_raw_parts(nonce_ptr, 12) });
    if data_len > 0 {
        let data = unsafe { slice::from_raw_parts_mut(data_ptr, data_len) };
        chacha20_xor(&key, &nonce, counter, data);
    }
    0
}
