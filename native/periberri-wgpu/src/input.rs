//! Input event types and fixed-capacity ring buffer for `periberri-wgpu`.

use std::collections::{BTreeSet, VecDeque};

pub const INPUT_KIND_KEY: u32 = 1;
pub const INPUT_KIND_POINTER_MOVE: u32 = 2;
pub const INPUT_KIND_POINTER_BUTTON: u32 = 3;
pub const INPUT_KIND_GAMEPAD: u32 = 4;

/// Ergonomic Rust representation of platform input events.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum InputEvent {
    Key {
        code: u32,
        pressed: bool,
        repeat: bool,
        modifiers: u32,
    },
    PointerMove {
        x: f32,
        y: f32,
        dx: f32,
        dy: f32,
    },
    PointerButton {
        button: u8,
        pressed: bool,
        x: f32,
        y: f32,
    },
    Gamepad {
        pad_id: u32,
        control: u16,
        is_axis: bool,
        value: f32,
    },
}

/// Flat C-ABI layout for transferring input events across FFI boundaries.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct RawInputEvent {
    pub kind: u32,
    pub code: u32,
    pub flags: u32,
    pub modifiers: u32,
    pub f0: f32,
    pub f1: f32,
    pub f2: f32,
    pub f3: f32,
}

impl From<InputEvent> for RawInputEvent {
    fn from(ev: InputEvent) -> Self {
        match ev {
            InputEvent::Key {
                code,
                pressed,
                repeat,
                modifiers,
            } => Self {
                kind: INPUT_KIND_KEY,
                code,
                flags: (pressed as u32) | ((repeat as u32) << 1),
                modifiers,
                f0: 0.0,
                f1: 0.0,
                f2: 0.0,
                f3: 0.0,
            },
            InputEvent::PointerMove { x, y, dx, dy } => Self {
                kind: INPUT_KIND_POINTER_MOVE,
                code: 0,
                flags: 0,
                modifiers: 0,
                f0: x,
                f1: y,
                f2: dx,
                f3: dy,
            },
            InputEvent::PointerButton {
                button,
                pressed,
                x,
                y,
            } => Self {
                kind: INPUT_KIND_POINTER_BUTTON,
                code: button as u32,
                flags: pressed as u32,
                modifiers: 0,
                f0: x,
                f1: y,
                f2: 0.0,
                f3: 0.0,
            },
            InputEvent::Gamepad {
                pad_id,
                control,
                is_axis,
                value,
            } => Self {
                kind: INPUT_KIND_GAMEPAD,
                code: pad_id,
                flags: (control as u32) | ((is_axis as u32) << 16),
                modifiers: 0,
                f0: value,
                f1: 0.0,
                f2: 0.0,
                f3: 0.0,
            },
        }
    }
}

impl TryFrom<RawInputEvent> for InputEvent {
    type Error = &'static str;

    fn try_from(raw: RawInputEvent) -> Result<Self, Self::Error> {
        match raw.kind {
            INPUT_KIND_KEY => Ok(InputEvent::Key {
                code: raw.code,
                pressed: (raw.flags & 1) != 0,
                repeat: (raw.flags & 2) != 0,
                modifiers: raw.modifiers,
            }),
            INPUT_KIND_POINTER_MOVE => Ok(InputEvent::PointerMove {
                x: raw.f0,
                y: raw.f1,
                dx: raw.f2,
                dy: raw.f3,
            }),
            INPUT_KIND_POINTER_BUTTON => Ok(InputEvent::PointerButton {
                button: raw.code as u8,
                pressed: (raw.flags & 1) != 0,
                x: raw.f0,
                y: raw.f1,
            }),
            INPUT_KIND_GAMEPAD => Ok(InputEvent::Gamepad {
                pad_id: raw.code,
                control: (raw.flags & 0xFFFF) as u16,
                is_axis: (raw.flags & (1 << 16)) != 0,
                value: raw.f0,
            }),
            _ => Err("unknown RawInputEvent kind"),
        }
    }
}

/// Bounded ring buffer of input events that evicts the oldest event on overflow.
pub struct InputRingBuffer {
    capacity: usize,
    queue: VecDeque<InputEvent>,
    dropped_overflow: u64,
}

impl InputRingBuffer {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            queue: VecDeque::with_capacity(cap),
            dropped_overflow: 0,
        }
    }

    pub fn push(&mut self, event: InputEvent) {
        if self.queue.len() >= self.capacity {
            self.queue.pop_front();
            self.dropped_overflow += 1;
        }
        self.queue.push_back(event);
    }

    pub fn pop(&mut self) -> Option<InputEvent> {
        self.queue.pop_front()
    }

    pub fn drain_up_to(&mut self, max: usize) -> Vec<InputEvent> {
        let count = self.queue.len().min(max);
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            if let Some(ev) = self.queue.pop_front() {
                out.push(ev);
            }
        }
        out
    }

    pub fn len(&self) -> usize {
        self.queue.len()
    }

    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn dropped_overflow(&self) -> u64 {
        self.dropped_overflow
    }

    pub fn clear(&mut self) {
        self.queue.clear();
    }
}

/// Key, mouse button or finger change of the native window, as `InputDeviceEvent` of `@periberri/hal` carries it.
/// `code` is the W3C `KeyboardEvent.code` and `button` the `MouseEvent.button`.
#[derive(Debug, Clone, PartialEq)]
pub enum FrameInputEvent {
    KeyDown { code: String, repeat: bool },
    KeyUp { code: String },
    /// Typed text, or what an IME made of it.
    Text { text: String },
    /// What an IME is composing, and empty once that is over.
    Composition { text: String },
    MouseDown { button: u32, x: f64, y: f64 },
    MouseUp { button: u32, x: f64, y: f64 },
    TouchStart { id: u32, x: f64, y: f64 },
    TouchEnd { id: u32, x: f64, y: f64 },
    TouchCancel { id: u32, x: f64, y: f64 },
}

/// Writes events one per line for `NativeInputDevice` to split, because Perry passes only byte spans.
/// Lines are `kd <code>`, `kr <code>` for an auto-repeat, `ku <code>`, `tx <text>`, `cp <text>` for a composition,
/// `md <button> <x> <y>`, `mu <button> <x> <y>`, and `ts`, `te` and `tc` with `<id> <x> <y>` for a finger that starts, ends or is cancelled.
pub fn encode_frame_input_events(events: &[FrameInputEvent]) -> String {
    events
        .iter()
        .map(|event| match event {
            FrameInputEvent::KeyDown { code, repeat: false } => format!("kd {code}"),
            FrameInputEvent::KeyDown { code, repeat: true } => format!("kr {code}"),
            FrameInputEvent::KeyUp { code } => format!("ku {code}"),
            FrameInputEvent::Text { text } => format!("tx {}", one_line(text)),
            FrameInputEvent::Composition { text } => format!("cp {}", one_line(text)),
            FrameInputEvent::MouseDown { button, x, y } => format!("md {button} {x} {y}"),
            FrameInputEvent::MouseUp { button, x, y } => format!("mu {button} {x} {y}"),
            FrameInputEvent::TouchStart { id, x, y } => format!("ts {id} {x} {y}"),
            FrameInputEvent::TouchEnd { id, x, y } => format!("te {id} {x} {y}"),
            FrameInputEvent::TouchCancel { id, x, y } => format!("tc {id} {x} {y}"),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn one_line(text: &str) -> String {
    text.replace(['\n', '\r'], " ")
}

/// Whether a text field is open, and what for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextField {
    #[default]
    None,
    Text,
    /// Takes no IME.
    Number,
}

/// The part of the text of a key press that is typed: not the control characters, nor the codes that macOS gives keys
/// such as the arrows.
pub fn typed_text(text: &str) -> String {
    text.chars().filter(|c| !c.is_control() && !('\u{f700}'..='\u{f8ff}').contains(c)).collect()
}

/// Whether the held keys make a shortcut of a key press. AltGr, which types characters, counts as Ctrl and Alt on Windows.
pub fn is_shortcut(keys: &BTreeSet<String>) -> bool {
    let held = |code: &str| keys.contains(code);
    held("MetaLeft") || held("MetaRight") || ((held("ControlLeft") || held("ControlRight")) && !held("AltRight"))
}

/// One finger on the screen. `x` and `y` are in the same space as the mouse, and `pressure` goes from 0 to 1.
#[derive(Debug, Clone, PartialEq)]
pub struct Touch {
    pub id: u32,
    pub x: f64,
    pub y: f64,
    pub pressure: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchPhase {
    Began,
    Moved,
    Ended,
    /// The system took the touch over.
    Cancelled,
}

/// Input state of the native window, and what changed since the game last read it.
#[derive(Debug, Default)]
pub struct WindowInput {
    pub keys: BTreeSet<String>,
    /// Position in the window, which is not that in the game when there are bars.
    pub mouse: (f64, f64),
    pub delta: (f64, f64),
    pub wheel: (f64, f64),
    pub buttons: u32,
    pub pointer_locked: bool,
    /// Fingers on the screen, the one that came first in front.
    pub touches: Vec<Touch>,
    pub text_field: TextField,
    /// Presses and releases since `periberri_input_events` last handed them over.
    pub events: Vec<FrameInputEvent>,
}

impl WindowInput {
    /// Follows one finger.
    pub fn change_touch(&mut self, id: u32, phase: TouchPhase, (x, y): (f64, f64), pressure: f64) {
        self.touches.retain(|touch| phase == TouchPhase::Moved || touch.id != id);
        match phase {
            TouchPhase::Began => {
                self.touches.push(Touch { id, x, y, pressure });
                self.events.push(FrameInputEvent::TouchStart { id, x, y });
            }
            TouchPhase::Moved => {
                if let Some(touch) = self.touches.iter_mut().find(|touch| touch.id == id) {
                    *touch = Touch { id, x, y, pressure };
                }
            }
            TouchPhase::Ended => self.events.push(FrameInputEvent::TouchEnd { id, x, y }),
            TouchPhase::Cancelled => self.events.push(FrameInputEvent::TouchCancel { id, x, y }),
        }
    }
}

/// Keys whose release macOS still reports while Cmd is held.
pub fn is_modifier_key_code(code: &str) -> bool {
    matches!(
        code,
        "ShiftLeft" | "ShiftRight" | "ControlLeft" | "ControlRight" | "AltLeft" | "AltRight" | "MetaLeft" | "MetaRight" | "CapsLock"
    )
}

/// Releases the held keys that `should_release` picks and records a `KeyUp` for each,
/// for releases the OS never reported.
pub fn release_held_keys(keys: &mut BTreeSet<String>, events: &mut Vec<FrameInputEvent>, should_release: impl Fn(&str) -> bool) {
    keys.retain(|code| {
        if !should_release(code) {
            return true;
        }
        events.push(FrameInputEvent::KeyUp { code: code.clone() });
        false
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn releases_held_keys_except_modifiers() {
        let mut keys: BTreeSet<String> = ["KeyF", "ShiftLeft", "KeyW"].into_iter().map(String::from).collect();
        let mut events = Vec::new();
        release_held_keys(&mut keys, &mut events, |code| !is_modifier_key_code(code));
        assert_eq!(keys.into_iter().collect::<Vec<_>>(), ["ShiftLeft"]);
        assert_eq!(
            events,
            [FrameInputEvent::KeyUp { code: "KeyF".into() }, FrameInputEvent::KeyUp { code: "KeyW".into() }]
        );
    }

    #[test]
    fn follows_each_finger() {
        let mut input = WindowInput::default();
        input.change_touch(4, TouchPhase::Began, (10.0, 20.0), 1.0);
        input.change_touch(5, TouchPhase::Began, (50.0, 60.0), 0.5);
        input.change_touch(4, TouchPhase::Moved, (11.0, 21.0), 1.0);
        assert_eq!(
            input.touches,
            [Touch { id: 4, x: 11.0, y: 21.0, pressure: 1.0 }, Touch { id: 5, x: 50.0, y: 60.0, pressure: 0.5 }]
        );

        input.change_touch(4, TouchPhase::Ended, (12.0, 22.0), 0.0);
        input.change_touch(5, TouchPhase::Moved, (51.0, 61.0), 0.5);
        assert_eq!(input.touches, [Touch { id: 5, x: 51.0, y: 61.0, pressure: 0.5 }]);
        assert_eq!(
            input.events,
            [
                FrameInputEvent::TouchStart { id: 4, x: 10.0, y: 20.0 },
                FrameInputEvent::TouchStart { id: 5, x: 50.0, y: 60.0 },
                FrameInputEvent::TouchEnd { id: 4, x: 12.0, y: 22.0 },
            ]
        );

        input.events.clear();
        input.change_touch(5, TouchPhase::Cancelled, (52.0, 62.0), 0.0);
        assert_eq!(input.touches, []);
        assert_eq!(encode_frame_input_events(&input.events), "tc 5 52 62");
    }

    #[test]
    fn keeps_only_what_is_typed() {
        assert_eq!(typed_text("a"), "a");
        assert_eq!(typed_text("\r"), "");
        assert_eq!(typed_text("\u{8}"), "");
        assert_eq!(typed_text("\u{f702}"), "");
        let keys = |codes: &[&str]| codes.iter().map(|code| code.to_string()).collect::<BTreeSet<_>>();
        assert!(is_shortcut(&keys(&["MetaLeft", "KeyV"])));
        assert!(is_shortcut(&keys(&["ControlLeft", "KeyV"])));
        assert!(!is_shortcut(&keys(&["ControlLeft", "AltRight", "KeyQ"])));
        assert!(!is_shortcut(&keys(&["ShiftLeft", "KeyA"])));
    }

    #[test]
    fn encodes_text_in_one_line() {
        let events = [
            FrameInputEvent::Composition { text: "かんじ".into() },
            FrameInputEvent::Composition { text: String::new() },
            FrameInputEvent::Text { text: "漢字 a\nb".into() },
        ];
        assert_eq!(encode_frame_input_events(&events), "cp かんじ\ncp \ntx 漢字 a b");
    }

    #[test]
    fn encodes_frame_input_events_in_order() {
        let events = [
            FrameInputEvent::KeyDown { code: "KeyW".into(), repeat: false },
            FrameInputEvent::KeyDown { code: "KeyW".into(), repeat: true },
            FrameInputEvent::KeyUp { code: "KeyW".into() },
            FrameInputEvent::MouseDown { button: 0, x: 12.5, y: 30.0 },
            FrameInputEvent::MouseUp { button: 2, x: 1.0, y: 2.25 },
        ];
        assert_eq!(encode_frame_input_events(&events), "kd KeyW\nkr KeyW\nku KeyW\nmd 0 12.5 30\nmu 2 1 2.25");
        assert_eq!(encode_frame_input_events(&[]), "");
    }
}
