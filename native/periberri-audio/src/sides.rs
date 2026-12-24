//! Gives a sound its direction by the level on each side, and its distance.
//!
//! `PannerNode` of `web-audio-api` 1.8 does the same, but turns a sound right beside the ears into NaN, because rounding
//! takes a cosine past 1. The limiter never recovers from that, so nothing would be heard any more.

use std::f32::consts::FRAC_PI_2;
use std::sync::{Arc, Mutex};

use web_audio_api::context::BaseAudioContext;
use web_audio_api::node::{AudioNode, ChannelCountMode};
use web_audio_api::worklet::{
    AudioParamValues, AudioWorkletGlobalScope, AudioWorkletNode, AudioWorkletNodeOptions, AudioWorkletProcessor,
};
use web_audio_api::{AudioParam, AudioParamDescriptor, AutomationRate};

const AXES: [&str; 3] = ["x", "y", "z"];

/// Where the ears are and which way they point. `right` and `forward` are unit vectors.
#[derive(Clone, Copy)]
pub struct Ears {
    pub position: [f32; 3],
    pub forward: [f32; 3],
    pub right: [f32; 3],
}

pub type SharedEars = Arc<Mutex<Ears>>;

/// The level of the left and of the right side, for a sound that is `ahead` metres before the ears and `aside` to the right.
fn side_levels(ahead: f32, aside: f32) -> [f32; 2] {
    let angle = if ahead == 0.0 && aside == 0.0 { 0.0 } else { aside.atan2(ahead.abs()) };
    let share = (angle + FRAC_PI_2) * 0.5;
    [share.cos(), share.sin()]
}

pub fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// How the level falls with the distance.
#[derive(Clone, Copy)]
pub struct Falloff {
    pub reference: f32,
    pub rolloff: f32,
}

pub struct Sides(AudioWorkletNode);

impl Sides {
    pub fn new(context: &impl BaseAudioContext, ears: &SharedEars, falloff: Falloff) -> Self {
        let node = AudioWorkletNode::new::<Processor>(
            context,
            AudioWorkletNodeOptions {
                number_of_inputs: 1,
                number_of_outputs: 1,
                output_channel_count: vec![2],
                parameter_data: Default::default(),
                processor_options: (Arc::clone(ears), falloff),
                audio_node_options: Default::default(),
            },
        );
        // Both sides in one, since a direction is lost in the sides that a stereo clip has of its own.
        node.set_channel_count(1);
        node.set_channel_count_mode(ChannelCountMode::Explicit);
        Self(node)
    }

    pub fn node(&self) -> &AudioWorkletNode {
        &self.0
    }

    pub fn position(&self) -> [&AudioParam; 3] {
        AXES.map(|axis| &self.0.parameters()[axis])
    }
}

struct Processor {
    shared: SharedEars,
    ears: Option<Ears>,
    falloff: Falloff,
    /// The levels at the end of the last block.
    levels: Option<[f32; 2]>,
}

impl AudioWorkletProcessor for Processor {
    type ProcessorOptions = (SharedEars, Falloff);

    fn constructor((shared, falloff): Self::ProcessorOptions) -> Self {
        Self { shared, ears: None, falloff, levels: None }
    }

    fn parameter_descriptors() -> Vec<AudioParamDescriptor> {
        AXES.map(|name| AudioParamDescriptor {
            name: name.into(),
            default_value: 0.0,
            min_value: f32::MIN,
            max_value: f32::MAX,
            automation_rate: AutomationRate::K,
        })
        .into()
    }

    fn process<'a, 'b>(
        &mut self,
        inputs: &'b [&'a [&'a [f32]]],
        outputs: &'b mut [&'a mut [&'a mut [f32]]],
        params: AudioParamValues<'b>,
        _scope: &'b AudioWorkletGlobalScope,
    ) -> bool {
        // The game may be moving the ears right now. Then the last place does for this block.
        if let Ok(ears) = self.shared.try_lock() {
            self.ears = Some(*ears);
        }
        let (Some(ears), Some(input)) = (self.ears, inputs[0].first()) else { return false };
        let mut away = [0.0; 3];
        for (away, (axis, ear)) in away.iter_mut().zip(AXES.iter().zip(ears.position)) {
            *away = params.get(axis)[0] - ear;
        }
        let Falloff { reference, rolloff } = self.falloff;
        let level = (dot(away, away).sqrt().max(reference) / reference).powf(-rolloff);
        let to = side_levels(dot(away, ears.forward), dot(away, ears.right)).map(|side| side * level);
        let from = self.levels.replace(to).unwrap_or(to);
        for ((output, from), to) in outputs[0].iter_mut().zip(from).zip(to) {
            let step = (to - from) / input.len() as f32;
            let mut gain = from;
            for (&x, y) in input.iter().zip(output.iter_mut()) {
                gain += step;
                *y = x * gain;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use std::f32::consts::FRAC_PI_4;

    use super::*;

    #[test]
    fn a_sound_ahead_and_behind_is_even_and_one_beside_is_on_its_side() {
        for ahead in [3.0, -3.0, 0.0] {
            let [left, right] = side_levels(ahead, 0.0);
            assert!((left - right).abs() < 1e-6 && (left - FRAC_PI_4.cos()).abs() < 1e-6);
        }
        let [left, right] = side_levels(0.0, 2.0);
        assert!(left.abs() < 1e-6 && (right - 1.0).abs() < 1e-6);
        let [left, right] = side_levels(1e-20, -2.0);
        assert!((left - 1.0).abs() < 1e-6 && right.abs() < 1e-6);
    }
}
