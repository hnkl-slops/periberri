//! The speakers, which play what the mixer queues.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{BufferSize, ErrorKind, FromSample, SampleFormat, SizedSample, Stream, StreamConfig, SupportedBufferSize};

use crate::ring::{Producer, frame_queue};
use crate::steady::SteadyReader;

/// How long to wait before looking for a device again, after there was none or it went away.
const RETRY_AFTER: Duration = Duration::from_secs(1);

/// How many frames the device takes at once, if it lets one choose.
const SHORT_BUFFER: u32 = 256;
/// The most that the queue holds, which is far more than `SteadyReader` keeps.
const QUEUE_SECONDS: f64 = 0.5;

struct Playing {
    /// Set by the audio thread when the device is gone, for example an unplugged headset.
    lost: Arc<AtomicBool>,
    /// Plays until it is dropped.
    _stream: Stream,
}

/// The default output of the system, which is looked for again after it went away.
pub struct Speakers {
    sample_rate: u32,
    playing: Option<Playing>,
    last_attempt: Instant,
}

impl Speakers {
    /// Starts to play what is pushed into the returned queue. There is none without a device.
    pub fn open(sample_rate: u32) -> (Self, Option<Producer>) {
        let (playing, producer) =
            play(sample_rate).inspect_err(|reason| eprintln!("periberri-audio: {reason}")).ok().unzip();
        (Self { sample_rate, playing, last_attempt: Instant::now() }, producer)
    }

    pub fn works(&self) -> bool {
        self.playing.as_ref().is_some_and(|playing| !playing.lost.load(Ordering::Relaxed))
    }

    /// Looks for a device if there is none, at most once in `RETRY_AFTER`. Returns the queue of the one it found.
    pub fn reopen_if_lost(&mut self) -> Option<Producer> {
        if self.works() {
            return None;
        }
        self.playing = None;
        if self.last_attempt.elapsed() < RETRY_AFTER {
            return None;
        }
        self.last_attempt = Instant::now();
        let (playing, producer) = play(self.sample_rate).ok()?;
        self.playing = Some(playing);
        Some(producer)
    }
}

/// Fills the buffer of the device. The first two channels are left and right, and a single one gets both.
fn fill<T: SizedSample + FromSample<f32>>(buffer: &mut [T], channels: usize, reader: &mut SteadyReader) {
    reader.begin(buffer.len() / channels);
    for samples in buffer.chunks_exact_mut(channels) {
        let [left, right] = reader.next();
        samples.fill(T::EQUILIBRIUM);
        if let [single] = samples {
            *single = T::from_sample((left + right) * 0.5);
        } else {
            samples[0] = T::from_sample(left);
            samples[1] = T::from_sample(right);
        }
    }
}

fn play(sample_rate: u32) -> Result<(Playing, Producer), String> {
    let device = cpal::default_host().default_output_device().ok_or("there is no audio output")?;
    let supported = device.default_output_config().map_err(|e| e.to_string())?;
    let start = |buffer_size| -> Result<(Playing, Producer), String> {
        let config = StreamConfig { buffer_size, ..supported.config() };
        let (producer, queue) = frame_queue((QUEUE_SECONDS * f64::from(sample_rate)) as usize);
        let lost = Arc::new(AtomicBool::new(false));
        let reader = SteadyReader::new(queue, sample_rate, config.sample_rate);
        let stream = build_as(supported.sample_format(), &device, config, &lost, reader)?;
        stream.play().map_err(|e| e.to_string())?;
        Ok((Playing { lost, _stream: stream }, producer))
    };
    match supported.buffer_size() {
        // A device may offer this size and still refuse it.
        &SupportedBufferSize::Range { min, max } if min <= max => {
            start(BufferSize::Fixed(SHORT_BUFFER.clamp(min, max))).or_else(|_| start(BufferSize::Default))
        }
        _ => start(BufferSize::Default),
    }
}

fn build_as(
    format: SampleFormat,
    device: &cpal::Device,
    config: StreamConfig,
    lost: &Arc<AtomicBool>,
    reader: SteadyReader,
) -> Result<Stream, String> {
    match format {
        SampleFormat::F32 => build::<f32>(device, config, lost, reader),
        SampleFormat::I16 => build::<i16>(device, config, lost, reader),
        SampleFormat::I32 => build::<i32>(device, config, lost, reader),
        SampleFormat::U16 => build::<u16>(device, config, lost, reader),
        format => Err(format!("the audio output wants {format} samples")),
    }
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: StreamConfig,
    lost: &Arc<AtomicBool>,
    mut reader: SteadyReader,
) -> Result<Stream, String> {
    let channels = usize::from(config.channels);
    let lost = Arc::clone(lost);
    device
        .build_output_stream(
            config,
            move |buffer: &mut [T], _| fill(buffer, channels, &mut reader),
            move |error| {
                // After these the stream goes on.
                if !matches!(error.kind(), ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied | ErrorKind::Xrun) {
                    eprintln!("periberri-audio: {error}");
                    lost.store(true, Ordering::Relaxed);
                }
            },
            None,
        )
        .map_err(|e| e.to_string())
}
