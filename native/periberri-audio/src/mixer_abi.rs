//! The C ABI of the mixer, which `NativeMixer` calls on the thread of the game.

use std::cell::RefCell;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex};

use audio_thread_priority::promote_current_thread_to_real_time;
use web_audio_api::context::{AudioContext, AudioContextOptions, BaseAudioContext};
use web_audio_api::node::{AudioNode, ChannelCountMode, ChannelInterpretation};
use web_audio_api::worklet::{
    AudioParamValues, AudioWorkletGlobalScope, AudioWorkletNode, AudioWorkletNodeOptions, AudioWorkletProcessor,
};

use crate::mixer::{DistanceModel, Hall, Mixer, Placed, PlacedStart, Stream};
use crate::obstacle::OPEN_HZ;
use crate::output::Speakers;
use crate::ring::Producer;

/// How many frames `web-audio-api` mixes at once.
const BLOCK_FRAMES: u32 = 128;

/// The queue of the speakers that work at the moment.
type Queue = Arc<Mutex<Option<Producer>>>;

/// The end of the graph, which hands the mix to the speakers.
struct ToSpeakers {
    queue: Queue,
    is_urgent: bool,
}

impl AudioWorkletProcessor for ToSpeakers {
    type ProcessorOptions = Queue;

    fn constructor(queue: Queue) -> Self {
        Self { queue, is_urgent: false }
    }

    fn process<'a, 'b>(
        &mut self,
        inputs: &'b [&'a [&'a [f32]]],
        outputs: &'b mut [&'a mut [&'a mut [f32]]],
        _params: AudioParamValues<'b>,
        scope: &'b AudioWorkletGlobalScope,
    ) -> bool {
        if !self.is_urgent {
            self.is_urgent = true;
            make_thread_urgent(scope.sample_rate);
        }
        let Ok(mut queue) = self.queue.lock() else { return false };
        let Some(queue) = queue.as_mut() else { return true };
        match inputs[0] {
            [left, right, ..] => {
                queue.push(left.iter().zip(*right).map(|(&left, &right)| [left, right].map(|x| x.clamp(-1.0, 1.0))));
            }
            // Nothing plays.
            _ => queue.push(outputs[0][0].iter().map(|_| [0.0; 2])),
        }
        true
    }
}

/// Has the system run this thread in time, as it does those that fill the buffers of the speakers. A busy machine would
/// hold up any other thread for longer than the queue lasts.
fn make_thread_urgent(sample_rate: f32) {
    // Without the right to it, `SteadyReader` keeps more queued instead.
    if let Err(reason) = promote_current_thread_to_real_time(BLOCK_FRAMES, sample_rate as u32) {
        eprintln!("periberri-audio: the mixer runs without priority: {reason}");
    }
}

struct Open {
    mixer: Mixer<AudioContext>,
    speakers: Speakers,
    queue: Queue,
}

thread_local! {
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
}

fn open(sample_rate: u32) -> Result<Open, String> {
    let options = AudioContextOptions {
        sample_rate: Some(sample_rate as f32),
        // Mixes at the pace of a clock. `Speakers` plays it, and looks for another device when one goes away.
        sink_id: "none".into(),
        ..Default::default()
    };
    let context = AudioContext::try_new(options).map_err(|e| e.to_string())?;
    let (speakers, producer) = Speakers::open(sample_rate);
    let queue: Queue = Arc::new(Mutex::new(producer));
    let end = AudioWorkletNode::new::<ToSpeakers>(
        &context,
        AudioWorkletNodeOptions {
            number_of_inputs: 1,
            number_of_outputs: 1,
            output_channel_count: vec![1],
            parameter_data: Default::default(),
            processor_options: Arc::clone(&queue),
            audio_node_options: Default::default(),
        },
    );
    end.set_channel_count(2);
    end.set_channel_count_mode(ChannelCountMode::Explicit);
    end.set_channel_interpretation(ChannelInterpretation::Speakers);
    // Only what leads to the destination is sure to run.
    end.connect(&context.destination());
    Ok(Open { mixer: Mixer::new(context, &end), speakers, queue })
}

/// Runs `act` on the open mixer. A panic must not leave a function of the C ABI, so the sound is lost instead of the game.
fn with_open<T>(otherwise: T, act: impl FnOnce(&mut Open) -> T) -> T {
    OPEN.with_borrow_mut(|open| {
        let Some(open) = open else { return otherwise };
        catch_unwind(AssertUnwindSafe(|| act(open))).unwrap_or(otherwise)
    })
}

/// Reads numbers in the order the game wrote them. What is missing or not a number is 0.
struct Values<'a>(std::slice::ChunksExact<'a, u8>);

impl Values<'_> {
    /// # Safety
    /// `values` must be null or point to `len` bytes, which outlive the reader.
    unsafe fn new(values: *const u8, len: usize) -> Self {
        let bytes = if values.is_null() { &[] } else { unsafe { std::slice::from_raw_parts(values, len) } };
        Self(bytes.chunks_exact(8))
    }

    fn next(&mut self) -> f64 {
        let value = self.0.next().map_or(0.0, |bytes| f64::from_ne_bytes(bytes.try_into().expect("8 bytes")));
        if value.is_finite() { value } else { 0.0 }
    }

    fn positive(&mut self) -> f64 {
        self.next().max(0.0)
    }

    fn single(&mut self) -> f32 {
        self.next() as f32
    }

    fn flag(&mut self) -> bool {
        self.next() != 0.0
    }

    fn place(&mut self) -> [f32; 3] {
        [self.single(), self.single(), self.single()]
    }

    /// Whether it loops, and from where to where.
    fn looping(&mut self) -> Option<(f64, f64)> {
        let (loops, start, end) = (self.flag(), self.positive(), self.positive());
        loops.then_some((start, end))
    }

    fn placed(&mut self) -> Placed {
        let (has_place, at) = (self.flag(), self.place());
        Placed {
            at: has_place.then_some(at),
            gain: self.single(),
            rate: self.single(),
            send: self.single(),
            cutoff: self.single().clamp(10.0, OPEN_HZ),
            through: self.single(),
        }
    }
}

/// Starts to mix and to play on the default output, at `sample_rate` frames a second. Returns whether it can.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_open(sample_rate: u32) -> u32 {
    let opened = catch_unwind(|| open(sample_rate)).unwrap_or_else(|_| Err("the mixer could not start".into()));
    let mixer = opened.inspect_err(|reason| eprintln!("periberri-audio: {reason}")).ok();
    let works = mixer.is_some();
    OPEN.set(mixer);
    works.into()
}

/// Stops every sound at once.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_close() {
    if let Some(open) = OPEN.take() {
        let _ = catch_unwind(AssertUnwindSafe(|| open.mixer.context().close_sync()));
    }
}

/// Looks for another output if the one before went away. The game calls it once a frame.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_check_output() {
    with_open((), |open| {
        if let Some(producer) = open.speakers.reopen_if_lost()
            && let Ok(mut queue) = open.queue.lock()
        {
            *queue = Some(producer);
        }
    });
}

/// Takes the samples of both sides in `f32`, and returns the number of the clip. A clip of one channel has no `right`.
///
/// # Safety
/// `left` and `right` must point to `left_len` and `right_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_mixer_add_clip(
    left: *const u8,
    left_len: usize,
    right: *const u8,
    right_len: usize,
    sample_rate: u32,
) -> u32 {
    let read = |samples: *const u8, len: usize| -> Vec<f32> {
        let bytes = if samples.is_null() { &[] } else { unsafe { std::slice::from_raw_parts(samples, len) } };
        bytes.chunks_exact(4).map(|b| f32::from_ne_bytes([b[0], b[1], b[2], b[3]])).collect()
    };
    let mut channels = vec![read(left, left_len), read(right, right_len)];
    if channels[1].is_empty() {
        channels.pop();
    }
    let frames = channels.iter().map(Vec::len).min().unwrap_or(0);
    if frames == 0 {
        return 0;
    }
    for channel in &mut channels {
        channel.truncate(frames);
    }
    with_open(0, |open| open.mixer.add_clip(channels, sample_rate as f32))
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_remove_clip(clip: u32) {
    with_open((), |open| open.mixer.remove_clip(clip));
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_set_master_gain(gain: f64) {
    with_open((), |open| open.mixer.set_master_gain(gain as f32));
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_set_bus_gain(bus: u32, gain: f64) {
    with_open((), |open| open.mixer.set_bus_gain(bus, gain as f32));
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_speaker_level(bus: u32) -> f64 {
    with_open(0.0, |open| open.mixer.speaker_level(bus).into())
}

/// Has the placed sounds ring with the impulse response in `clip`, or not at all with 0.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_set_room(clip: u32) {
    with_open((), |open| open.mixer.set_room((clip != 0).then_some(clip)));
}

/// Values: the reference distance, the rolloff, the most and the near distance.
///
/// # Safety
/// `values` must point to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_mixer_set_distance_model(values: *const u8, len: usize) {
    let mut values = unsafe { Values::new(values, len) };
    let reference = values.single().max(1e-3);
    let model = DistanceModel {
        reference,
        rolloff: values.positive() as f32,
        most: values.single().max(reference),
        near: values.positive() as f32,
    };
    with_open((), |open| open.mixer.set_distance_model(model));
}

/// Values: where the ears are, where they point, and what is up, each as x, y and z.
///
/// # Safety
/// `values` must point to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_mixer_set_ears(values: *const u8, len: usize) {
    let mut values = unsafe { Values::new(values, len) };
    let [position, forward, up] = [values.place(), values.place(), values.place()];
    with_open((), |open| open.mixer.set_ears(position, forward, up));
}

/// Values: the bus, the gain, the pan, whether it loops, from and to where, where it starts, the clip of its hall or 0,
/// and the dry and the wet share. Returns the number of the voice, or 0 if it does not play.
///
/// # Safety
/// `values` must point to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_mixer_play_stream(clip: u32, values: *const u8, len: usize) -> u32 {
    let mut values = unsafe { Values::new(values, len) };
    let mut stream = Stream {
        bus: values.positive() as u32,
        gain: values.single(),
        pan: values.single(),
        looping: values.looping(),
        offset: values.positive(),
        hall: None,
    };
    let impulse = values.positive() as u32;
    stream.hall = (impulse != 0).then(|| Hall { impulse, dry: values.single(), wet: values.single() });
    with_open(0, |open| open.mixer.play_stream(clip, &stream).unwrap_or(0))
}

/// Brings a stream to `gain` over `seconds`, and ends it there if `stops` is not 0.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_fade_stream(voice: u32, gain: f64, seconds: f64, stops: u32) {
    with_open((), |open| open.mixer.fade(voice, gain as f32, seconds.max(0.0), stops != 0));
}

/// Values: whether it has a place, x, y, z, the gain, the rate, the share that rings in the room, the cutoff of the wall,
/// the share that gets through it, whether it loops, from and to where, the delay, how long it fades in, and the detour
/// of an echo or -1. Returns the number of the voice, or 0 if it does not play.
///
/// # Safety
/// `values` must point to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_mixer_play_placed(clip: u32, values: *const u8, len: usize) -> u32 {
    let mut values = unsafe { Values::new(values, len) };
    let sound = values.placed();
    let mut start =
        PlacedStart { looping: values.looping(), delay: values.positive(), fade_in: values.positive(), echo_detour: None };
    let detour = values.single();
    start.echo_detour = (detour >= 0.0).then_some(detour);
    with_open(0, |open| open.mixer.play_placed(clip, &sound, &start).unwrap_or(0))
}

/// Values: the first nine of `periberri_audio_mixer_play_placed`.
///
/// # Safety
/// `values` must point to `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_audio_mixer_update_placed(voice: u32, values: *const u8, len: usize) {
    let sound = unsafe { Values::new(values, len) }.placed();
    with_open((), |open| open.mixer.update_placed(voice, &sound));
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_stop_placed(voice: u32, seconds: f64) {
    with_open((), |open| open.mixer.stop_placed(voice, seconds.max(0.0)));
}

/// The number of a voice that ended since the last call, and 0 once there is none.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_audio_mixer_take_ended() -> u32 {
    with_open(0, |open| open.mixer.take_ended().unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use std::thread::sleep;
    use std::time::Duration;

    use super::*;

    fn bytes(values: &[f64]) -> Vec<u8> {
        values.iter().flat_map(|value| value.to_ne_bytes()).collect()
    }

    #[test]
    fn mixes_on_its_own_and_tells_what_ended_even_without_an_output() {
        assert_eq!(periberri_audio_mixer_open(48_000), 1);
        let silence = vec![0u8; 480 * 4];
        let clip = unsafe { periberri_audio_mixer_add_clip(silence.as_ptr(), silence.len(), std::ptr::null(), 0, 48_000) };
        let stream = bytes(&[0.0, 1.0]);
        let ends = unsafe { periberri_audio_mixer_play_stream(clip, stream.as_ptr(), stream.len()) };
        let placed = bytes(&[1.0, 2.0, f64::NAN, 0.0, 1.0, 1.0, 0.0, 900.0, 1.0, 1.0, 0.0, 0.01, 0.0, 0.0, -1.0]);
        let loops = unsafe { periberri_audio_mixer_play_placed(clip, placed.as_ptr(), placed.len()) };
        let wait_for_end = || {
            (0..100).find_map(|_| {
                sleep(Duration::from_millis(20));
                Some(periberri_audio_mixer_take_ended()).filter(|&voice| voice != 0)
            })
        };
        assert_eq!(wait_for_end(), Some(ends));
        periberri_audio_mixer_stop_placed(loops, 0.05);
        assert_eq!(wait_for_end(), Some(loops));
        periberri_audio_mixer_close();
        assert_eq!(unsafe { periberri_audio_mixer_play_stream(clip, stream.as_ptr(), stream.len()) }, 0);
    }

    #[test]
    fn tells_how_loud_a_speaker_is_until_it_is_silent() {
        assert_eq!(periberri_audio_mixer_open(48_000), 1);
        let voice: Vec<u8> = [0.2f32; 9600].iter().flat_map(|sample| sample.to_ne_bytes()).collect();
        let clip = unsafe { periberri_audio_mixer_add_clip(voice.as_ptr(), voice.len(), std::ptr::null(), 0, 48_000) };
        let stream = bytes(&[4.0, 1.0]);
        unsafe { periberri_audio_mixer_play_stream(clip, stream.as_ptr(), stream.len()) };
        let wait_for = |level: f64| {
            (0..200).any(|_| {
                sleep(Duration::from_millis(10));
                (periberri_audio_mixer_speaker_level(4) - level).abs() < 0.01
            })
        };
        assert!(wait_for(0.2));
        assert!(wait_for(0.0));
        periberri_audio_mixer_close();
    }
}
