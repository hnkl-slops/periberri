//! C ABI called by `@periberri/gui` in a PerryTS build. Byte spans arrive as `(pointer, length)`.

use std::cell::RefCell;
use std::slice;

use serde_json::Value;

use crate::layout::{self, Solved};
use crate::text::{self, TextRequest};

thread_local! {
    /// The bitmap of the last `periberri_gui_text_rasterize`, kept until `periberri_gui_text_bitmap` copies it out.
    static BITMAP: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        return &[];
    }
    // SAFETY: Perry passes a live Uint8Array span that outlives the call.
    unsafe { slice::from_raw_parts(ptr, len) }
}

fn bytes_mut<'a>(ptr: *mut u8, len: usize) -> &'a mut [u8] {
    if ptr.is_null() || len == 0 {
        return &mut [];
    }
    // SAFETY: Perry passes a live, writable Uint8Array span that outlives the call.
    unsafe { slice::from_raw_parts_mut(ptr, len) }
}

fn read_f32s(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])).collect()
}

/// Writes as many of `values` as fit and returns how many were written.
fn write_f32s(out: &mut [u8], values: &[f32]) -> usize {
    out.chunks_exact_mut(4).zip(values).map(|(chunk, value)| chunk.copy_from_slice(&value.to_le_bytes())).count()
}

fn text_request(ptr: *const u8, len: usize) -> Option<(TextRequest, Value)> {
    let json: Value = serde_json::from_slice(bytes(ptr, len)).ok()?;
    Some((TextRequest::parse(&json)?, json))
}

/// Solves a layout spec of little-endian `f32` values. Returns 0 after writing the boxes to `out`.
/// Otherwise returns how many unmeasured text sizes it wrote to `out`, three floats each, and the
/// caller solves again with those sizes added to `measures`.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gui_layout(
    spec: *const u8,
    spec_len: usize,
    node_count: u32,
    viewport_width: f64,
    viewport_height: f64,
    measures: *const u8,
    measures_len: usize,
    out: *mut u8,
    out_len: usize,
) -> u32 {
    let solved = layout::solve(
        &read_f32s(bytes(spec, spec_len)),
        node_count as usize,
        viewport_width as f32,
        viewport_height as f32,
        &read_f32s(bytes(measures, measures_len)),
    );
    let out = bytes_mut(out, out_len);
    match solved {
        Solved::Boxes(boxes) => {
            write_f32s(out, &boxes);
            0
        }
        Solved::Missing(missing) => (write_f32s(out, &missing) / layout::MISS_FLOATS) as u32,
    }
}

/// Returns the advance of one line of text. The request is the JSON written by `NativeTextRasterizer`.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gui_text_measure(request: *const u8, request_len: usize) -> f64 {
    text_request(request, request_len).map_or(0.0, |(request, _)| f64::from(text::measure(&request)))
}

/// The `fill` of a request, as `[r, g, b]` from 0 to 1. Missing when only the glyph shapes are wanted.
fn fill_color(json: &Value) -> Option<[f32; 3]> {
    let fill = json.get("fill")?;
    let channel = |i: usize| fill.get(i).and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0) as f32;
    Some([channel(0), channel(1), channel(2)])
}

/// Rasterizes one line of text and returns the byte length of its bitmap, or 0 when there is
/// nothing to draw. Writes width, height, left, top, advance and bytes per pixel to `info` as
/// little-endian `f32`.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gui_text_rasterize(request: *const u8, request_len: usize, info: *mut u8, info_len: usize) -> u32 {
    let number = |json: &Value, key: &str| json.get(key).and_then(Value::as_f64).unwrap_or(0.0) as f32;
    let bitmap = text_request(request, request_len).and_then(|(request, json)| {
        text::rasterize(
            &request,
            number(&json, "scale"),
            number(&json, "strokeWidth"),
            number(&json, "blur"),
            fill_color(&json),
        )
    });
    let Some(bitmap) = bitmap else {
        return 0;
    };
    write_f32s(
        bytes_mut(info, info_len),
        &[
            bitmap.width as f32,
            bitmap.height as f32,
            bitmap.left,
            bitmap.top,
            bitmap.advance,
            bitmap.format.bytes_per_pixel() as f32,
        ],
    );
    let len = bitmap.data.len() as u32;
    BITMAP.set(bitmap.data);
    len
}

/// Copies the bitmap of the last `periberri_gui_text_rasterize` into `out`.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gui_text_bitmap(out: *mut u8, out_len: usize) {
    let out = bytes_mut(out, out_len);
    BITMAP.with_borrow(|bitmap| {
        let len = out.len().min(bitmap.len());
        out[..len].copy_from_slice(&bitmap[..len]);
    });
}

/// Adds the fonts of a font file to those of the system. Returns how many the file had.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gui_add_font(file: *const u8, file_len: usize) -> u32 {
    text::add_font(bytes(file, file_len)) as u32
}
