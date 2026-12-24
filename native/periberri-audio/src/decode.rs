//! Decodes Ogg Vorbis on a thread of its own, since a piece of music takes longer than a frame has.

use std::cell::RefCell;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::mpsc::{Receiver, TryRecvError, channel};
use std::thread;

use lewton::inside_ogg::OggStreamReader;

use crate::Frame;
use crate::resampler::Resampler;

enum Decoding {
    Running(Receiver<Result<Vec<Frame>, String>>),
    Done(Vec<Frame>),
}

thread_local! {
    static DECODING: RefCell<(u32, HashMap<u32, Decoding>)> = RefCell::new((0, HashMap::new()));
}

/// The whole file at `sample_rate`. The first two channels are left and right, and a single one is both.
fn decode(file: Vec<u8>, sample_rate: u32) -> Result<Vec<Frame>, String> {
    let mut reader = OggStreamReader::new(Cursor::new(file)).map_err(|e| e.to_string())?;
    let channels = usize::from(reader.ident_hdr.audio_channels);
    let source_rate = reader.ident_hdr.audio_sample_rate;
    if channels == 0 || source_rate == 0 {
        return Err("the file has no sound".into());
    }
    let mut frames = Vec::new();
    while let Some(packet) = reader.read_dec_packet_itl().map_err(|e| e.to_string())? {
        frames.extend(packet.chunks_exact(channels).map(|samples| -> Frame {
            let at = |channel: usize| f32::from(samples[channel.min(channels - 1)]) / 32768.0;
            [at(0), at(1)]
        }));
    }
    if source_rate == sample_rate {
        return Ok(frames);
    }
    let length = (frames.len() as u64 * u64::from(sample_rate) / u64::from(source_rate)) as usize;
    let mut source = frames.into_iter();
    let mut resampler = Resampler::new(source_rate, sample_rate);
    // The first frame comes out after the silence that the resampler starts from.
    resampler.next(|| source.next());
    Ok((0..length).map(|_| resampler.next(|| source.next())).collect())
}

/// Starts to decode a file, and returns a handle for the other two functions.
///
/// # Safety
/// `file` must point to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_decode(file: *const u8, len: usize, sample_rate: u32) -> u32 {
    let file = if file.is_null() { Vec::new() } else { unsafe { std::slice::from_raw_parts(file, len) }.to_vec() };
    let (sender, receiver) = channel();
    thread::spawn(move || sender.send(decode(file, sample_rate)));
    DECODING.with_borrow_mut(|(last, all)| {
        *last += 1;
        all.insert(*last, Decoding::Running(receiver));
        *last
    })
}

/// The number of frames once the file is decoded, -1 until then, and -2 for a file that cannot be read.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_decoded_frames(handle: u32) -> f64 {
    DECODING.with_borrow_mut(|(_, all)| {
        let result = match all.get(&handle) {
            Some(Decoding::Done(frames)) => return frames.len() as f64,
            Some(Decoding::Running(receiver)) => receiver.try_recv(),
            None => return -2.0,
        };
        match result {
            Ok(Ok(frames)) => {
                let count = frames.len() as f64;
                all.insert(handle, Decoding::Done(frames));
                count
            }
            Err(TryRecvError::Empty) => -1.0,
            Ok(Err(reason)) => {
                eprintln!("periberri-audio: {reason}");
                all.remove(&handle);
                -2.0
            }
            Err(TryRecvError::Disconnected) => {
                all.remove(&handle);
                -2.0
            }
        }
    })
}

/// Writes the samples as `f32`, all of the left side and then all of the right one, and lets go of the handle.
///
/// # Safety
/// `out` must point to `len` bytes that can be written.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_take_decoded(handle: u32, out: *mut u8, len: usize) {
    let Some(Decoding::Done(frames)) = DECODING.with_borrow_mut(|(_, all)| all.remove(&handle)) else { return };
    if out.is_null() || len < frames.len() * 8 {
        return;
    }
    let out = unsafe { std::slice::from_raw_parts_mut(out, len) };
    let samples = frames.iter().map(|frame| frame[0]).chain(frames.iter().map(|frame| frame[1]));
    for (bytes, sample) in out.chunks_exact_mut(4).zip(samples) {
        bytes.copy_from_slice(&sample.to_ne_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_of_another_kind_is_an_error() {
        assert!(decode(b"RIFF....WAVE".to_vec(), 48000).is_err());
    }
}
