//! `periberri-fetch`: HTTP and WebSocket for `network.native.ts` of `@periberri/hal`, the same on every system.
//!
//! One thread runs all requests, and each connection has a thread of its own. The game asks for what happened.
//!
//! Everything is behind the `fetch-native` feature, because of the TLS library it builds.

#![cfg(feature = "fetch-native")]

use std::slice;

pub mod http;
pub mod web_socket;

fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        return &[];
    }
    // SAFETY: Perry passes a live Uint8Array span that outlives the call.
    unsafe { slice::from_raw_parts(ptr, len) }
}

/// Copies `data` when it fits, and returns its length either way.
fn write_out(out: *mut u8, out_len: usize, data: &[u8]) -> u32 {
    if !out.is_null() && data.len() <= out_len {
        // SAFETY: Perry passes a live, writable Uint8Array span of `out_len` bytes.
        unsafe { slice::from_raw_parts_mut(out, data.len()) }.copy_from_slice(data);
    }
    data.len() as u32
}
