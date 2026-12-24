//! Reads a queue that a thread fills at the pace of its own clock, which never matches the one of the device exactly.

use crate::Frame;
use crate::resampler::Resampler;
use crate::ring::Consumer;

/// How much is queued beyond what the device takes at once. The sound is late by as long, and a thread that is held up for
/// less is not heard.
const LEAST_SPARE_SECONDS: f64 = 0.004;
/// The spare after the queue ran out again and again.
const MOST_SPARE_SECONDS: f64 = 0.04;
/// The queue is cut down to what is kept once it holds this many times as much, as after the device paused.
const TOO_MUCH: usize = 4;
/// The most that the speed changes to keep the queue level, which is too little to hear.
const MOST_SPEED_CHANGE: f64 = 0.002;
/// The queue goes up and down by a block all the time, which the speed must not follow.
const SMOOTHING: f64 = 0.05;

pub struct SteadyReader {
    queue: Consumer,
    resampler: Resampler,
    /// Frames of the game per frame of the device.
    ratio: f64,
    spare: usize,
    most_spare: usize,
    /// How much is queued when the device takes the next frames, as far as all goes well.
    kept: usize,
    /// How much more than `kept` is queued on average, as a share of `spare`.
    excess: f64,
    /// Silent until the queue holds enough, at the start and after it ran out.
    is_filling: bool,
}

impl SteadyReader {
    pub fn new(queue: Consumer, sample_rate: u32, device_rate: u32) -> Self {
        let frames = |seconds: f64| (seconds * f64::from(sample_rate)) as usize;
        Self {
            queue,
            resampler: Resampler::new(sample_rate, device_rate),
            ratio: f64::from(sample_rate) / f64::from(device_rate),
            spare: frames(LEAST_SPARE_SECONDS),
            most_spare: frames(MOST_SPARE_SECONDS),
            kept: 0,
            excess: 0.0,
            is_filling: true,
        }
    }

    /// Called before the device takes `frames` of its frames.
    pub fn begin(&mut self, frames: usize) {
        self.kept = (frames as f64 * self.ratio).ceil() as usize + self.spare;
        let queued = self.queue.queued();
        if queued > self.kept * TOO_MUCH {
            for _ in self.kept..queued {
                self.queue.pop();
            }
        }
        if queued >= self.kept {
            self.is_filling = false;
        }
        let excess = ((queued as f64 - self.kept as f64) / self.spare as f64).clamp(-1.0, 1.0);
        self.excess += (excess - self.excess) * SMOOTHING;
        self.resampler.set_speed(1.0 + self.excess * MOST_SPEED_CHANGE);
    }

    pub fn next(&mut self) -> Frame {
        if !self.is_filling && self.queue.queued() == 0 {
            self.is_filling = true;
            self.spare = (self.spare * 2).min(self.most_spare);
        }
        let queue = &mut self.queue;
        self.resampler.next(|| if self.is_filling { None } else { queue.pop() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ring::{Producer, frame_queue};

    const RATE: u32 = 48_000;
    const TAKEN: usize = 256;
    const KEPT: usize = TAKEN + 192;

    fn reader() -> (Producer, SteadyReader) {
        let (producer, consumer) = frame_queue(KEPT * 8);
        (producer, SteadyReader::new(consumer, RATE, RATE))
    }

    fn push(producer: &mut Producer, count: usize) {
        producer.push(std::iter::repeat_n([0.5; 2], count));
    }

    /// How many frames of a turn of the device are heard.
    fn take(reader: &mut SteadyReader) -> usize {
        reader.begin(TAKEN);
        (0..TAKEN).filter(|_| reader.next() == [0.5; 2]).count()
    }

    #[test]
    fn waits_until_enough_is_queued() {
        let (mut producer, mut reader) = reader();
        push(&mut producer, KEPT - 1);
        assert_eq!(take(&mut reader), 0);
        push(&mut producer, 1);
        assert!(take(&mut reader) > TAKEN - 3);
    }

    #[test]
    fn keeps_more_after_it_ran_out() {
        let (mut producer, mut reader) = reader();
        push(&mut producer, KEPT);
        for _ in 0..3 {
            take(&mut reader);
        }
        push(&mut producer, KEPT);
        assert_eq!(take(&mut reader), 0);
        push(&mut producer, 192);
        assert!(take(&mut reader) > TAKEN - 3);
    }

    #[test]
    fn follows_a_clock_that_is_a_little_faster_or_slower() {
        for drift in [-0.001, 0.001] {
            let (mut producer, mut reader) = reader();
            push(&mut producer, KEPT);
            take(&mut reader);
            let mut due: f64 = 0.0;
            for _ in 0..48_000 * 60 / TAKEN {
                due += TAKEN as f64 * (1.0 + drift);
                push(&mut producer, due as usize);
                due -= due.floor();
                assert!(take(&mut reader) > TAKEN - 3);
                assert!(producer.queued() < KEPT * 2, "{}", producer.queued());
            }
        }
    }

    #[test]
    fn drops_what_piled_up() {
        let (mut producer, mut reader) = reader();
        push(&mut producer, KEPT * 6);
        reader.begin(TAKEN);
        assert!(producer.queued() <= KEPT);
    }
}
