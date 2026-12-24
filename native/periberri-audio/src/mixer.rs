//! Builds the sounds of the game out of the nodes of the Web Audio API, which mix them on a thread of their own.
//!
//! ```text
//! stream -> fade -> pan -> (hall) -------------> bus --+
//! placed -> level -> obstacle --> panner ----> placed --+-> master -> limiter -> the end
//!              +--> send -> room ----------------^
//! ```

use std::collections::HashMap;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};

use web_audio_api::context::BaseAudioContext;
use web_audio_api::node::{
    AnalyserNode, AudioBufferSourceNode, AudioNode, AudioScheduledSourceNode, ChannelCountMode, ConvolverNode,
    DistanceModelType, GainNode, PannerNode, PanningModelType,
};
use web_audio_api::{AudioBuffer, AudioParam};

use crate::obstacle::Obstacle;
use crate::sides::{Ears, Falloff, SharedEars, Sides, dot};

/// Buses by number, as `PlatformMixer` in `pkgs/hal/src/audio.ts` counts them. Those from `FIRST_SPEAKER` on are the
/// speakers, which play into `VOICE`.
pub const EFFECTS: u32 = 2;
pub const VOICE: u32 = 3;
pub const FIRST_SPEAKER: u32 = 4;

/// Time constant that the changes to a placed sound glide by.
const GLIDE: f64 = 0.05;
/// Time constant that the volumes glide by.
const VOLUME_GLIDE: f64 = 0.015;
/// What air takes of the highs, in dB per metre.
const AIR_DB_PER_METRE: f32 = 0.2;
/// How many sounds go through the shape of a head, which takes about twenty times as long as going to both sides by
/// level. Those farther than `FAR` may take only some of them, so that there are some left for what comes close.
const MOST_WITH_HEAD: usize = 16;
const MOST_FAR_WITH_HEAD: usize = 8;
const FAR: f32 = 25.0;
/// How much of the last sound of a speaker its level is taken from.
const LEVEL_FRAMES: usize = 1024;

/// A piece of music, an ambience, a voice or an effect without a place.
pub struct Stream {
    pub bus: u32,
    pub gain: f32,
    /// From -1 on the left to 1 on the right.
    pub pan: f32,
    /// Where it goes round, in seconds.
    pub looping: Option<(f64, f64)>,
    /// Where it starts, in seconds.
    pub offset: f64,
    pub hall: Option<Hall>,
}

pub struct Hall {
    /// The clip with the impulse response.
    pub impulse: u32,
    pub dry: f32,
    pub wet: f32,
}

/// What can change about a sound in the world while it plays.
#[derive(Clone, Copy)]
pub struct Placed {
    pub at: Option<[f32; 3]>,
    pub gain: f32,
    pub rate: f32,
    /// Share that rings in the room.
    pub send: f32,
    pub cutoff: f32,
    /// Share that gets through the wall.
    pub through: f32,
}

pub struct PlacedStart {
    pub looping: Option<(f64, f64)>,
    pub delay: f64,
    pub fade_in: f64,
    /// The metres that an echo travelled beyond the distance to where it seems to come from.
    pub echo_detour: Option<f32>,
}

#[derive(Clone, Copy)]
pub struct DistanceModel {
    pub reference: f32,
    pub rolloff: f32,
    pub most: f32,
    /// Sounds within this distance have no direction.
    pub near: f32,
}

/// The line that the gain of a stream follows.
struct Fade {
    from: f32,
    to: f32,
    start: f64,
    end: f64,
}

impl Fade {
    fn at(&self, now: f64) -> f32 {
        if now >= self.end {
            return self.to;
        }
        self.from + (self.to - self.from) * ((now - self.start) / (self.end - self.start)).max(0.0) as f32
    }
}

/// What gives a placed sound its direction and its distance.
enum Direction {
    /// By the shape of a head.
    Head(PannerNode),
    Sides(Sides),
}

impl Direction {
    fn node(&self) -> &dyn AudioNode {
        match self {
            Self::Head(panner) => panner,
            Self::Sides(sides) => sides.node(),
        }
    }

    fn position(&self) -> [&AudioParam; 3] {
        match self {
            Self::Head(panner) => [panner.position_x(), panner.position_y(), panner.position_z()],
            Self::Sides(sides) => sides.position(),
        }
    }
}

struct PlacedNodes {
    level: GainNode,
    send: GainNode,
    obstacle: Obstacle,
    direction: Direction,
    detour: f32,
    /// Whether it goes through `direction`, instead of straight to both sides.
    has_direction: bool,
}

impl PlacedNodes {
    fn has_head(&self) -> bool {
        matches!(self.direction, Direction::Head(_))
    }
}

enum Nodes {
    Stream { gain: GainNode, fade: Fade },
    Placed(Box<PlacedNodes>),
}

struct Voice {
    source: AudioBufferSourceNode,
    nodes: Nodes,
}

struct Bus {
    input: GainNode,
    /// Hears what a speaker says before its volume.
    level: Option<AnalyserNode>,
}

pub struct Mixer<C: BaseAudioContext> {
    context: C,
    clips: HashMap<u32, AudioBuffer>,
    buses: HashMap<u32, Bus>,
    master: GainNode,
    /// Where the placed sounds and their room come together, on their way to `EFFECTS`.
    placed: GainNode,
    room_send: GainNode,
    room: Option<ConvolverNode>,
    halls: HashMap<u32, ConvolverNode>,
    voices: HashMap<u32, Voice>,
    ended: (Sender<u32>, Receiver<u32>),
    last_clip: u32,
    last_voice: u32,
    ears: SharedEars,
    model: DistanceModel,
}

impl<C: BaseAudioContext> Mixer<C> {
    /// The mix goes to `end`.
    pub fn new(context: C, end: &dyn AudioNode) -> Self {
        let master = context.create_gain();
        // Only catches a pile of loud sounds. More of it would flatten a crack into its own tail.
        let limiter = context.create_dynamics_compressor();
        limiter.threshold().set_value(-1.0);
        limiter.knee().set_value(0.0);
        limiter.ratio().set_value(20.0);
        limiter.attack().set_value(0.001);
        limiter.release().set_value(0.1);
        master.connect(&limiter);
        limiter.connect(end);
        let buses: HashMap<u32, Bus> = (0..FIRST_SPEAKER)
            .map(|bus| {
                let input = context.create_gain();
                input.connect(&master);
                (bus, Bus { input, level: None })
            })
            .collect();
        let placed = context.create_gain();
        placed.connect(&buses[&EFFECTS].input);
        Self {
            room_send: context.create_gain(),
            context,
            clips: HashMap::new(),
            buses,
            master,
            placed,
            room: None,
            halls: HashMap::new(),
            voices: HashMap::new(),
            ended: channel(),
            last_clip: 0,
            last_voice: 0,
            ears: Arc::new(Mutex::new(Ears { position: [0.0; 3], forward: [0.0, 0.0, -1.0], right: [1.0, 0.0, 0.0] })),
            model: DistanceModel { reference: 1.0, rolloff: 1.0, most: 10_000.0, near: 0.0 },
        }
    }

    pub fn context(&self) -> &C {
        &self.context
    }

    /// Takes the samples of each channel, and returns the number of the clip.
    pub fn add_clip(&mut self, channels: Vec<Vec<f32>>, sample_rate: f32) -> u32 {
        self.last_clip += 1;
        self.clips.insert(self.last_clip, AudioBuffer::from(channels, sample_rate));
        self.last_clip
    }

    /// Lets go of a clip. What plays of it goes on.
    pub fn remove_clip(&mut self, clip: u32) {
        self.clips.remove(&clip);
        if let Some(hall) = self.halls.remove(&clip) {
            hall.disconnect();
        }
    }

    pub fn set_master_gain(&self, gain: f32) {
        self.glide_volume(&self.master, gain);
    }

    pub fn set_bus_gain(&mut self, bus: u32, gain: f32) {
        self.open_bus(bus);
        self.glide_volume(&self.buses[&bus].input, gain);
    }

    fn glide_volume(&self, node: &GainNode, gain: f32) {
        node.gain().set_target_at_time(gain, self.context.current_time(), VOLUME_GLIDE);
    }

    fn open_bus(&mut self, bus: u32) {
        if self.buses.contains_key(&bus) {
            return;
        }
        let input = self.context.create_gain();
        input.connect(&self.buses[&VOICE].input);
        let mut level = self.context.create_analyser();
        level.set_fft_size(LEVEL_FRAMES);
        self.buses.insert(bus, Bus { input, level: Some(level) });
    }

    /// How loud a speaker has been in the last moment, as the root of the mean square.
    pub fn speaker_level(&mut self, bus: u32) -> f32 {
        let Some(level) = self.buses.get_mut(&bus).and_then(|bus| bus.level.as_mut()) else { return 0.0 };
        let mut samples = [0.0; LEVEL_FRAMES];
        level.get_float_time_domain_data(&mut samples);
        (samples.iter().map(|sample| sample * sample).sum::<f32>() / LEVEL_FRAMES as f32).sqrt()
    }

    /// The impulse response of the room that the placed sounds ring in, or `None` for none.
    pub fn set_room(&mut self, impulse: Option<u32>) {
        if let Some(room) = self.room.take() {
            self.room_send.disconnect();
            room.disconnect();
        }
        let Some(room) = impulse.and_then(|clip| self.reverb(clip)) else { return };
        self.room_send.connect(&room);
        room.connect(&self.placed);
        self.room = Some(room);
    }

    fn reverb(&self, impulse: u32) -> Option<ConvolverNode> {
        let clip = self.clips.get(&impulse)?.clone();
        // The node takes only what has the rate of the context.
        if clip.sample_rate() != self.context.sample_rate() {
            eprintln!("periberri-audio: an impulse response must have {} samples a second", self.context.sample_rate());
            return None;
        }
        let mut reverb = self.context.create_convolver();
        reverb.set_buffer(clip);
        Some(reverb)
    }

    pub fn set_distance_model(&mut self, model: DistanceModel) {
        self.model = model;
    }

    pub fn set_ears(&mut self, position: [f32; 3], forward: [f32; 3], up: [f32; 3]) {
        let ears = Ears { position, forward: unit(forward), right: unit(cross(forward, up)) };
        *self.ears.lock().unwrap_or_else(PoisonError::into_inner) = ears;
        let listener = self.context.listener();
        let values = [position, forward, up].concat();
        let params = [
            listener.position_x(),
            listener.position_y(),
            listener.position_z(),
            listener.forward_x(),
            listener.forward_y(),
            listener.forward_z(),
            listener.up_x(),
            listener.up_y(),
            listener.up_z(),
        ];
        for (param, value) in params.into_iter().zip(values) {
            param.set_value(value);
        }
    }

    fn start_source(&mut self, clip: u32, looping: Option<(f64, f64)>) -> Option<(u32, AudioBufferSourceNode)> {
        let buffer = self.clips.get(&clip)?.clone();
        let mut source = self.context.create_buffer_source();
        if let Some((start, end)) = looping {
            source.set_loop(true);
            source.set_loop_start(start);
            source.set_loop_end(end);
        }
        source.set_buffer(buffer);
        self.last_voice += 1;
        let voice = self.last_voice;
        let ended = self.ended.0.clone();
        source.set_onended(move |_| {
            // Nobody listens any more once the mixer is gone.
            let _ = ended.send(voice);
        });
        Some((voice, source))
    }

    /// Returns the number of the voice, or `None` without such a clip.
    pub fn play_stream(&mut self, clip: u32, stream: &Stream) -> Option<u32> {
        self.open_bus(stream.bus);
        let (voice, mut source) = self.start_source(clip, stream.looping)?;
        let now = self.context.current_time();
        let gain = self.context.create_gain();
        let fade = Fade { from: stream.gain, to: stream.gain, start: now, end: now };
        run_fade(&gain, &fade);
        source.connect(&gain);

        let bus = &self.buses[&stream.bus];
        if let Some(level) = &bus.level {
            gain.connect(level);
        }
        if stream.pan != 0.0 {
            let pan = self.context.create_stereo_panner();
            pan.pan().set_value(stream.pan.clamp(-1.0, 1.0));
            gain.connect(&pan);
            pan.connect(&bus.input);
        } else if let Some(hall) = &stream.hall {
            let dry = self.context.create_gain();
            dry.gain().set_value(hall.dry);
            gain.connect(&dry);
            dry.connect(&bus.input);
            if !self.halls.contains_key(&hall.impulse)
                && let Some(reverb) = self.reverb(hall.impulse)
            {
                reverb.connect(&bus.input);
                self.halls.insert(hall.impulse, reverb);
            }
            if let Some(reverb) = self.halls.get(&hall.impulse) {
                let wet = self.context.create_gain();
                wet.gain().set_value(hall.wet);
                gain.connect(&wet);
                wet.connect(reverb);
            }
        } else {
            gain.connect(&bus.input);
        }
        source.start_at_with_offset(now, stream.offset);
        self.voices.insert(voice, Voice { source, nodes: Nodes::Stream { gain, fade } });
        Some(voice)
    }

    /// Brings a stream to `gain`, and ends it there if `stops`.
    pub fn fade(&mut self, voice: u32, gain: f32, seconds: f64, stops: bool) {
        let now = self.context.current_time();
        let Some(Voice { source, nodes: Nodes::Stream { gain: node, fade } }) = self.voices.get_mut(&voice) else { return };
        *fade = Fade { from: fade.at(now), to: gain, start: now, end: now + seconds };
        run_fade(node, fade);
        if stops {
            source.stop_at(now + seconds);
        }
    }

    /// How far a place is, and whether a sound there has a direction.
    fn hear(&self, at: Option<[f32; 3]>) -> (f32, bool) {
        let Some(at) = at else { return (0.0, false) };
        let ears = self.ears.lock().unwrap_or_else(PoisonError::into_inner).position;
        let away = [at[0] - ears[0], at[1] - ears[1], at[2] - ears[2]];
        let distance = dot(away, away).sqrt();
        (distance, distance > self.model.near.max(1e-6))
    }

    /// The share of the level that is left at a distance.
    fn gain_at(&self, distance: f32) -> f32 {
        let DistanceModel { reference, rolloff, most, .. } = self.model;
        (distance.min(most).max(reference) / reference).powf(-rolloff)
    }

    fn may_have_head(&self, distance: f32) -> bool {
        let count = self.voices.values().filter(|voice| matches!(&voice.nodes, Nodes::Placed(nodes) if nodes.has_head())).count();
        count < if distance > FAR { MOST_FAR_WITH_HEAD } else { MOST_WITH_HEAD }
    }

    fn head_panner(&self) -> PannerNode {
        let mut panner = self.context.create_panner();
        panner.set_panning_model(PanningModelType::HRTF);
        panner.set_distance_model(DistanceModelType::Exponential);
        panner.set_ref_distance(f64::from(self.model.reference));
        panner.set_rolloff_factor(f64::from(self.model.rolloff));
        // Both sides in one, since a direction is lost in the sides that a stereo clip has of its own.
        panner.set_channel_count(1);
        panner.set_channel_count_mode(ChannelCountMode::Explicit);
        panner
    }

    /// Returns the number of the voice, or `None` without such a clip.
    pub fn play_placed(&mut self, clip: u32, sound: &Placed, start: &PlacedStart) -> Option<u32> {
        let (voice, mut source) = self.start_source(clip, start.looping)?;
        let now = self.context.current_time();
        let (distance, has_direction) = self.hear(sound.at);
        let has_head = start.echo_detour.is_none() && sound.at.is_some() && self.may_have_head(distance);
        let detour = start.echo_detour.unwrap_or(0.0);
        source.playback_rate().set_value(sound.rate);

        let level = self.context.create_gain();
        let begins = now + start.delay;
        if start.fade_in > 0.0 {
            run_fade(&level, &Fade { from: 0.0, to: sound.gain, start: begins, end: begins + start.fade_in });
        } else {
            level.gain().set_value(sound.gain);
        }
        let send = self.context.create_gain();
        send.gain().set_value(sound.send * self.gain_at(distance));
        let obstacle = Obstacle::new(&self.context);
        obstacle.cutoff().set_value(sound.cutoff);
        obstacle.through().set_value(sound.through);
        obstacle.highs().set_value(highs_after(distance + detour));
        let direction = if has_head {
            Direction::Head(self.head_panner())
        } else {
            Direction::Sides(Sides::new(
                &self.context,
                &self.ears,
                Falloff { reference: self.model.reference, rolloff: self.model.rolloff },
            ))
        };
        for (param, value) in direction.position().into_iter().zip(sound.at.unwrap_or_default()) {
            param.set_value(value);
        }

        source.connect(&level);
        level.connect(&send);
        send.connect(&self.room_send);
        level.connect(obstacle.node());
        direction.node().connect(&self.placed);
        let nodes = PlacedNodes { level, send, obstacle, direction, detour, has_direction };
        self.direct(&nodes);
        source.start_at(begins);
        self.voices.insert(voice, Voice { source, nodes: Nodes::Placed(Box::new(nodes)) });
        Some(voice)
    }

    fn direct(&self, nodes: &PlacedNodes) {
        let obstacle = nodes.obstacle.node();
        obstacle.disconnect();
        if nodes.has_direction {
            obstacle.connect(nodes.direction.node());
        } else {
            obstacle.connect(&self.placed);
        }
    }

    /// Moves a placed sound and changes how it plays, gliding there.
    pub fn update_placed(&mut self, voice: u32, sound: &Placed) {
        let now = self.context.current_time();
        let (distance, has_direction) = self.hear(sound.at);
        let send = sound.send * self.gain_at(distance);
        let Some(Voice { source, nodes: Nodes::Placed(nodes) }) = self.voices.get_mut(&voice) else { return };
        let is_turned = nodes.has_direction != has_direction;
        nodes.has_direction = has_direction;
        for (param, value) in [
            (source.playback_rate(), sound.rate),
            (nodes.level.gain(), sound.gain),
            (nodes.send.gain(), send),
            (nodes.obstacle.cutoff(), sound.cutoff),
            (nodes.obstacle.through(), sound.through),
            (nodes.obstacle.highs(), highs_after(distance + nodes.detour)),
        ] {
            param.set_target_at_time(value, now, GLIDE);
        }
        if let Some(at) = sound.at {
            for (param, value) in nodes.direction.position().into_iter().zip(at) {
                param.set_target_at_time(value, now, GLIDE);
            }
        }
        if is_turned
            && let Some(Voice { nodes: Nodes::Placed(nodes), .. }) = self.voices.get(&voice)
        {
            self.direct(nodes);
        }
    }

    /// Fades a placed sound out and ends it.
    pub fn stop_placed(&mut self, voice: u32, seconds: f64) {
        let now = self.context.current_time();
        let Some(Voice { source, nodes: Nodes::Placed(nodes) }) = self.voices.get_mut(&voice) else { return };
        if seconds > 0.0 {
            nodes.level.gain().set_target_at_time(0.0, now, seconds / 3.0);
        }
        source.stop_at(now + seconds);
    }

    /// The number of a voice that ended since the last call, until there is none.
    pub fn take_ended(&mut self) -> Option<u32> {
        let voice = self.ended.1.try_recv().ok()?;
        self.voices.remove(&voice);
        Some(voice)
    }
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// `vector` at a length of 1, or nothing for one without a direction.
fn unit(vector: [f32; 3]) -> [f32; 3] {
    let length = dot(vector, vector).sqrt();
    if length > 0.0 { vector.map(|value| value / length) } else { [0.0; 3] }
}

/// The share of the highs that is left after so many metres of air.
fn highs_after(distance: f32) -> f32 {
    10f32.powf(-AIR_DB_PER_METRE * distance / 20.0)
}

fn run_fade(node: &GainNode, fade: &Fade) {
    let gain = node.gain();
    gain.cancel_scheduled_values(fade.start);
    gain.set_value_at_time(fade.from, fade.start);
    if fade.end > fade.start {
        gain.linear_ramp_to_value_at_time(fade.to, fade.end);
    } else {
        gain.set_value_at_time(fade.to, fade.start);
    }
}

#[cfg(test)]
mod tests {
    use std::f32::consts::TAU;

    use super::*;
    use crate::obstacle::OPEN_HZ;
    use web_audio_api::context::OfflineAudioContext;

    const RATE: usize = 48_000;
    const CENTRED: Placed = Placed { at: None, gain: 1.0, rate: 1.0, send: 0.0, cutoff: OPEN_HZ, through: 1.0 };
    const ONCE: PlacedStart = PlacedStart { looping: None, delay: 0.0, fade_in: 0.0, echo_detour: None };

    fn stream(bus: u32) -> Stream {
        Stream { bus, gain: 1.0, pan: 0.0, looping: None, offset: 0.0, hall: None }
    }

    fn at(x: f32, z: f32) -> Placed {
        Placed { at: Some([x, 0.0, z]), ..CENTRED }
    }

    /// A sound that has lows as well as highs.
    fn noise(seconds: f32) -> Vec<f32> {
        let mut seed = 1u32;
        (0..(seconds * RATE as f32) as usize)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed as f32 / u32::MAX as f32 - 0.5) * 0.4
            })
            .collect()
    }

    fn mixer(seconds: f32) -> Mixer<OfflineAudioContext> {
        let context = OfflineAudioContext::new(2, (seconds * RATE as f32) as usize, RATE as f32);
        let end = context.destination();
        Mixer::new(context, &end)
    }

    /// The energy of each side between two moments of what `play` starts.
    fn hear(seconds: f32, span: (f32, f32), play: impl FnOnce(&mut Mixer<OfflineAudioContext>)) -> [f32; 2] {
        let mut mixer = mixer(seconds);
        play(&mut mixer);
        let mix = mixer.context.start_rendering_sync();
        let [from, to] = [span.0, span.1].map(|at| (at * RATE as f32) as usize);
        [0, 1].map(|side| mix.get_channel_data(side)[from..to].iter().map(|x| x * x).sum::<f32>().sqrt())
    }

    fn hear_placed(sound: Placed) -> [f32; 2] {
        hear(0.2, (0.0, 0.2), |mixer| {
            let clip = mixer.add_clip(vec![noise(0.1)], RATE as f32);
            mixer.play_placed(clip, &sound, &ONCE);
        })
    }

    #[test]
    fn a_placed_sound_is_louder_on_its_side_and_quieter_from_far_and_behind_a_wall() {
        let [left, right] = hear_placed(at(3.0, 0.0));
        assert!(right > left * 1.3, "{left} {right}");
        let [far_left, far_right] = hear_placed(at(30.0, 0.0));
        assert!(far_left + far_right < (left + right) * 0.5);
        let [walled_left, walled_right] = hear_placed(Placed { cutoff: 900.0, through: 0.4, ..at(3.0, 0.0) });
        assert!(walled_left + walled_right < (left + right) * 0.4);
        let [centre_left, centre_right] = hear_placed(CENTRED);
        assert_eq!(centre_left, centre_right);
    }

    #[test]
    fn a_placed_sound_waits_for_its_delay_and_a_loop_goes_on_until_it_is_stopped() {
        let play = |looping, stops| {
            move |mixer: &mut Mixer<OfflineAudioContext>| {
                let clip = mixer.add_clip(vec![noise(0.1)], RATE as f32);
                let start = PlacedStart { looping, delay: 0.1, ..ONCE };
                let voice = mixer.play_placed(clip, &CENTRED, &start).expect("a clip");
                if stops {
                    mixer.stop_placed(voice, 0.3);
                }
            }
        };
        let round = Some((0.0, 0.1));
        assert_eq!(hear(1.0, (0.0, 0.09), play(None, false)), [0.0; 2]);
        assert!(hear(1.0, (0.1, 0.2), play(None, false))[0] > 0.1);
        assert!(hear(1.0, (0.3, 1.0), play(None, false))[0] < 1e-3);
        assert!(hear(1.0, (0.8, 1.0), play(round, false))[0] > 0.1);
        assert!(hear(1.0, (0.4, 1.0), play(round, true))[0] < 1e-3);
    }

    #[test]
    fn only_so_many_sounds_go_through_the_head_and_fewer_of_the_far_ones() {
        let mut mixer = mixer(0.1);
        let clip = mixer.add_clip(vec![noise(0.1)], RATE as f32);
        let count = |mixer: &Mixer<OfflineAudioContext>| {
            mixer.voices.values().filter(|voice| matches!(&voice.nodes, Nodes::Placed(nodes) if nodes.has_head())).count()
        };
        for _ in 0..20 {
            mixer.play_placed(clip, &at(40.0, 0.0), &ONCE);
        }
        assert_eq!(count(&mixer), MOST_FAR_WITH_HEAD);
        for _ in 0..20 {
            mixer.play_placed(clip, &at(4.0, 0.0), &ONCE);
        }
        assert_eq!(count(&mixer), MOST_WITH_HEAD);
    }

    #[test]
    fn the_room_and_the_hall_ring_on_after_the_sound() {
        let impulse = || noise(0.5);
        let after = |has_room: bool| {
            hear(0.5, (0.2, 0.5), move |mixer| {
                let clip = mixer.add_clip(vec![noise(0.1)], RATE as f32);
                let room = mixer.add_clip(vec![impulse(), impulse()], RATE as f32);
                mixer.set_room(has_room.then_some(room));
                mixer.play_placed(clip, &Placed { send: 1.0, ..CENTRED }, &ONCE);
            })[0]
        };
        assert!(after(false) < 1e-3);
        assert!(after(true) > 1e-2);
        let [hall, _] = hear(0.5, (0.2, 0.5), |mixer| {
            let clip = mixer.add_clip(vec![noise(0.1)], RATE as f32);
            let impulse = mixer.add_clip(vec![impulse()], RATE as f32);
            let hall = Some(Hall { impulse, dry: 0.5, wet: 0.5 });
            mixer.play_stream(clip, &Stream { hall, ..stream(0) });
        });
        assert!(hall > 1e-2);
    }

    #[test]
    fn a_stream_fades_and_follows_the_volumes_and_the_pan() {
        let play = |change: fn(&mut Mixer<OfflineAudioContext>, u32), pan| {
            hear(0.5, (0.3, 0.5), move |mixer| {
                let clip = mixer.add_clip(vec![noise(0.5)], RATE as f32);
                let voice = mixer.play_stream(clip, &Stream { pan, ..stream(FIRST_SPEAKER) }).expect("a clip");
                change(mixer, voice);
            })
        };
        let [loud, _] = play(|_, _| {}, 0.0);
        let near = |[left, _]: [f32; 2], share: f32| assert!((left / loud - share).abs() < 0.02, "{left} of {loud}");
        near(play(|mixer, voice| mixer.fade(voice, 0.5, 0.1, false), 0.0), 0.5);
        near(play(|mixer, voice| mixer.fade(voice, 0.0, 0.1, true), 0.0), 0.0);
        near(play(|mixer, _| mixer.set_bus_gain(VOICE, 0.5), 0.0), 0.5);
        near(play(|mixer, _| mixer.set_bus_gain(FIRST_SPEAKER, 0.5), 0.0), 0.5);
        near(play(|mixer, _| mixer.set_master_gain(0.0), 0.0), 0.0);
        near(play(|_, _| {}, 1.0), 0.0);
    }

    #[test]
    fn a_missing_clip_plays_nothing() {
        let mut mixer = mixer(0.1);
        assert_eq!(mixer.play_stream(9, &stream(0)), None);
        assert_eq!(mixer.play_placed(9, &CENTRED, &ONCE), None);
        mixer.set_room(Some(9));
        mixer.update_placed(9, &CENTRED);
        mixer.fade(9, 0.0, 0.0, true);
    }

    #[test]
    fn a_sound_from_any_side_leaves_the_later_ones_to_be_heard() {
        let ears = [5.3, 1.6, -7.1];
        for turn in 0..64 {
            let yaw = turn as f32 * TAU / 64.0;
            let forward = [-yaw.sin(), 0.0, -yaw.cos()];
            let sides = [[yaw.cos(), 0.0, -yaw.sin()], [0.0, 1.0, 0.0], forward];
            for (direction, side) in sides.into_iter().enumerate() {
                for (away, echo_detour) in [(6.0, None), (-6.0, None), (6.0, Some(3.0)), (-6.0, Some(3.0))] {
                    let [left, right] = hear(0.3, (0.2, 0.28), |mixer| {
                        mixer.set_ears(ears, forward, [0.0, 1.0, 0.0]);
                        let first = mixer.add_clip(vec![noise(0.02)], RATE as f32);
                        let later = mixer.add_clip(vec![noise(0.2)], RATE as f32);
                        let at = [0, 1, 2].map(|axis| ears[axis] + side[axis] * away);
                        mixer.play_placed(first, &Placed { at: Some(at), ..CENTRED }, &PlacedStart { echo_detour, ..ONCE });
                        mixer.play_placed(later, &CENTRED, &PlacedStart { delay: 0.1, ..ONCE });
                    });
                    assert!(left > 0.1 && right > 0.1, "turn {turn} direction {direction} {away} {echo_detour:?}: {left}");
                }
            }
        }
    }
}
