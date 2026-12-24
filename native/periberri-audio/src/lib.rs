//! Mixes and plays the sound of `NativeAudioSink` in `pkgs/hal/src/native/index.ts`, on the default output of the system.
//!
//! `mixer.rs` mixes on a thread of its own, and the audio thread of the system takes the frames from a ring buffer.

#[cfg(feature = "audio-native")]
pub mod decode;
#[cfg(feature = "audio-native")]
pub mod mixer;
#[cfg(feature = "audio-native")]
pub mod mixer_abi;
#[cfg(feature = "audio-native")]
pub mod obstacle;
#[cfg(feature = "audio-native")]
pub mod output;
pub mod resampler;
pub mod ring;
#[cfg(feature = "audio-native")]
pub mod sides;
pub mod steady;

/// One moment of sound: the left and the right sample.
pub type Frame = [f32; 2];
