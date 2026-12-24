//! A queue of frames from one thread to another. Neither side ever waits, because the audio thread must not.

use std::cell::UnsafeCell;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::Frame;

struct Ring {
    slots: Box<[UnsafeCell<Frame>]>,
    /// Both count all frames ever, so `written - read` frames are queued. They wrap around together.
    written: AtomicUsize,
    read: AtomicUsize,
}

// SAFETY: the one `Producer` writes only slots that are not queued and the one `Consumer` reads only queued ones. The
// release and acquire of `written` and `read` hand the slots over.
unsafe impl Sync for Ring {}

impl Ring {
    fn slot(&self, index: usize) -> *mut Frame {
        self.slots[index & (self.slots.len() - 1)].get()
    }
}

pub struct Producer(Arc<Ring>);
pub struct Consumer(Arc<Ring>);

/// Makes a queue for at least `capacity` frames.
pub fn frame_queue(capacity: usize) -> (Producer, Consumer) {
    let ring = Arc::new(Ring {
        slots: (0..capacity.next_power_of_two()).map(|_| UnsafeCell::new([0.0; 2])).collect(),
        written: AtomicUsize::new(0),
        read: AtomicUsize::new(0),
    });
    (Producer(Arc::clone(&ring)), Consumer(ring))
}

impl Producer {
    pub fn queued(&self) -> usize {
        self.0.written.load(Ordering::Relaxed).wrapping_sub(self.0.read.load(Ordering::Acquire))
    }

    /// Queues the frames that there is room for, and drops the rest.
    pub fn push(&mut self, frames: impl Iterator<Item = Frame>) {
        let ring = &self.0;
        let written = ring.written.load(Ordering::Relaxed);
        let room = ring.slots.len() - self.queued();
        let mut count = 0;
        for frame in frames.take(room) {
            // SAFETY: see `Ring`. This slot is not queued, and only this producer writes.
            unsafe { *ring.slot(written.wrapping_add(count)) = frame };
            count += 1;
        }
        ring.written.store(written.wrapping_add(count), Ordering::Release);
    }
}

impl Consumer {
    pub fn queued(&self) -> usize {
        self.0.written.load(Ordering::Acquire).wrapping_sub(self.0.read.load(Ordering::Relaxed))
    }

    pub fn pop(&mut self) -> Option<Frame> {
        let ring = &self.0;
        let read = ring.read.load(Ordering::Relaxed);
        if read == ring.written.load(Ordering::Acquire) {
            return None;
        }
        // SAFETY: see `Ring`. This slot is queued, and only this consumer reads.
        let frame = unsafe { *ring.slot(read) };
        ring.read.store(read.wrapping_add(1), Ordering::Release);
        Some(frame)
    }
}

#[cfg(test)]
mod tests {
    use std::thread;

    use super::*;

    #[test]
    fn frames_arrive_in_order_on_another_thread() {
        const COUNT: usize = 20_000;
        let (mut producer, mut consumer) = frame_queue(100);
        let sender = thread::spawn(move || {
            let mut sent = 0;
            while sent < COUNT {
                let batch = (COUNT - sent).min(128 - producer.queued()).min(32);
                producer.push((sent..sent + batch).map(|i| [i as f32, -(i as f32)]));
                sent += batch;
                thread::yield_now();
            }
        });
        for i in 0..COUNT {
            let frame = loop {
                match consumer.pop() {
                    Some(frame) => break frame,
                    None => thread::yield_now(),
                }
            };
            assert_eq!(frame, [i as f32, -(i as f32)]);
        }
        sender.join().expect("sender");
        assert_eq!(consumer.pop(), None);
    }

    #[test]
    fn a_full_queue_keeps_what_it_has() {
        let (mut producer, mut consumer) = frame_queue(4);
        producer.push((0..6).map(|i| [i as f32; 2]));
        assert_eq!(producer.queued(), 4);
        assert_eq!(std::iter::from_fn(|| consumer.pop()).collect::<Vec<_>>(), [[0.0; 2], [1.0; 2], [2.0; 2], [3.0; 2]]);
        assert_eq!(producer.queued(), 0);
    }
}
