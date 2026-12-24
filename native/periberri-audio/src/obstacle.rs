//! What a wall and the air take of a sound, in one node of the graph.
//!
//! `BiquadFilterNode` of `web-audio-api` 1.8 would do it too, but most of those are never freed after their sound ended
//! (https://github.com/orottier/web-audio-api-rs/issues/674).

use std::f32::consts::TAU;

use web_audio_api::context::BaseAudioContext;
use web_audio_api::node::AudioNode;
use web_audio_api::worklet::{
    AudioParamValues, AudioWorkletGlobalScope, AudioWorkletNode, AudioWorkletNodeOptions, AudioWorkletProcessor,
};
use web_audio_api::{AudioParam, AudioParamDescriptor, AutomationRate};

/// A wall that lets everything through.
pub const OPEN_HZ: f32 = 20_000.0;
/// Above this the air takes of the sound.
const AIR_HZ: f32 = 10_000.0;

const CUTOFF: &str = "cutoff";
const THROUGH: &str = "through";
const HIGHS: &str = "highs";

pub struct Obstacle(AudioWorkletNode);

impl Obstacle {
    pub fn new(context: &impl BaseAudioContext) -> Self {
        Self(AudioWorkletNode::new::<Processor>(context, AudioWorkletNodeOptions::default()))
    }

    pub fn node(&self) -> &dyn AudioNode {
        &self.0
    }

    /// The frequency above which the wall lets little through.
    pub fn cutoff(&self) -> &AudioParam {
        &self.0.parameters()[CUTOFF]
    }

    /// The share of the level that gets through the wall.
    pub fn through(&self) -> &AudioParam {
        &self.0.parameters()[THROUGH]
    }

    /// The share of the highs that the air leaves.
    pub fn highs(&self) -> &AudioParam {
        &self.0.parameters()[HIGHS]
    }
}

/// The one-pole lowpasses of one channel: two for the wall, and one that parts the highs from the rest for the air.
#[derive(Clone, Copy, Default)]
struct Held {
    wall: [f32; 2],
    lows: f32,
}

struct Processor {
    held: [Held; 2],
    through: f32,
}

/// The share of the way that a one-pole lowpass goes to its input in one frame.
fn pace(hz: f32, sample_rate: f32) -> f32 {
    1.0 - (-TAU * hz / sample_rate).exp()
}

impl AudioWorkletProcessor for Processor {
    type ProcessorOptions = ();

    fn constructor((): ()) -> Self {
        Self { held: Default::default(), through: f32::NAN }
    }

    fn parameter_descriptors() -> Vec<AudioParamDescriptor> {
        [(CUTOFF, OPEN_HZ, OPEN_HZ), (THROUGH, 1.0, f32::MAX), (HIGHS, 1.0, 1.0)]
            .map(|(name, default_value, max_value)| AudioParamDescriptor {
                name: name.into(),
                default_value,
                min_value: 0.0,
                max_value,
                automation_rate: AutomationRate::K,
            })
            .into()
    }

    fn process<'a, 'b>(
        &mut self,
        inputs: &'b [&'a [&'a [f32]]],
        outputs: &'b mut [&'a mut [&'a mut [f32]]],
        params: AudioParamValues<'b>,
        scope: &'b AudioWorkletGlobalScope,
    ) -> bool {
        let cutoff = params.get(CUTOFF)[0];
        let through = params.get(THROUGH)[0];
        let highs = params.get(HIGHS)[0];
        let from = if self.through.is_nan() { through } else { self.through };
        self.through = through;
        let wall_pace = if cutoff < OPEN_HZ * 0.9 { pace(cutoff, scope.sample_rate) } else { 1.0 };
        let air_pace = pace(AIR_HZ, scope.sample_rate);
        for ((input, output), held) in inputs[0].iter().zip(outputs[0].iter_mut()).zip(&mut self.held) {
            let step = (through - from) / input.len() as f32;
            let mut gain = from;
            for (&x, y) in input.iter().zip(output.iter_mut()) {
                held.wall[0] += (x - held.wall[0]) * wall_pace;
                held.wall[1] += (held.wall[0] - held.wall[1]) * wall_pace;
                let x = held.wall[1];
                held.lows += (x - held.lows) * air_pace;
                gain += step;
                *y = (held.lows + (x - held.lows) * highs) * gain;
            }
        }
        // What is still held when the sound ends is over within a millisecond.
        false
    }
}
