//! Fits the rate of the game's sound to the rate of the device.

use crate::Frame;

/// Draws a straight line between the frames of the game, which is exact when both rates are the same.
pub struct Resampler {
    /// Frames of the game per frame of the device, at the speed it goes and at the normal one.
    step: f64,
    normal_step: f64,
    /// How far the device is from `previous` to `next`.
    position: f64,
    previous: Frame,
    next: Frame,
}

impl Resampler {
    pub fn new(source_rate: u32, device_rate: u32) -> Self {
        let step = f64::from(source_rate) / f64::from(device_rate);
        Self { step, normal_step: step, position: 1.0, previous: [0.0; 2], next: [0.0; 2] }
    }

    /// Goes through the frames of the game `speed` times as fast from now on.
    pub fn set_speed(&mut self, speed: f64) {
        self.step = self.normal_step * speed;
    }

    /// The next frame for the device. Without frames from `source` it is silent.
    pub fn next(&mut self, mut source: impl FnMut() -> Option<Frame>) -> Frame {
        while self.position >= 1.0 {
            self.position -= 1.0;
            self.previous = self.next;
            self.next = source().unwrap_or([0.0; 2]);
        }
        let along = self.position as f32;
        self.position += self.step;
        [0, 1].map(|side| self.previous[side] + (self.next[side] - self.previous[side]) * along)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resample(source_rate: u32, device_rate: u32, frames: &[f32], count: usize) -> Vec<f32> {
        let mut resampler = Resampler::new(source_rate, device_rate);
        let mut source = frames.iter().map(|&value| [value, -value]);
        (0..count)
            .map(|_| {
                let [left, right] = resampler.next(|| source.next());
                assert_eq!(left, -right);
                left
            })
            .collect()
    }

    #[test]
    fn the_same_rate_passes_through_one_frame_late() {
        assert_eq!(resample(48_000, 48_000, &[0.1, 0.2, 0.3], 5), [0.0, 0.1, 0.2, 0.3, 0.0]);
    }

    #[test]
    fn a_faster_device_gets_frames_in_between() {
        assert_eq!(resample(24_000, 48_000, &[1.0, 2.0], 5), [0.0, 0.5, 1.0, 1.5, 2.0]);
    }

    #[test]
    fn a_slower_device_uses_up_the_frames_at_its_rate() {
        assert_eq!(resample(96_000, 48_000, &[1.0, 2.0, 3.0, 4.0], 3), [0.0, 2.0, 4.0]);
    }
}
