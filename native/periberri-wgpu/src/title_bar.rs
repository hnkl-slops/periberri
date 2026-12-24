//! The part of a window that the title bar of the game takes: what is under the pointer there, and what a press does.
//! The game draws it. Positions are in layout units from the top left corner of the window.

use std::time::{Duration, Instant};

/// The buttons in the order of `TitleBar::buttons`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowButton {
    Minimize,
    Maximize,
    Close,
}

const BUTTONS: [WindowButton; 3] = [WindowButton::Minimize, WindowButton::Maximize, WindowButton::Close];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TitleBarAction {
    /// Moves the window with the pointer.
    Drag,
    ToggleMaximize,
    Press(WindowButton),
}

/// Two presses within this time are a double click.
const DOUBLE_CLICK_TIME: Duration = Duration::from_millis(500);
/// How far the pointer may move and still be in the place of the press.
const CLICK_DISTANCE: f64 = 4.0;

fn is_near((x0, y0): (f64, f64), (x1, y1): (f64, f64)) -> bool {
    (x0 - x1).abs() <= CLICK_DISTANCE && (y0 - y1).abs() <= CLICK_DISTANCE
}

#[derive(Debug, Default)]
pub struct TitleBar {
    pub is_shown: bool,
    pub height: f64,
    /// Left and right edge of each button. Equal for one that the title bar does not have.
    pub buttons: [(f64, f64); 3],
    held: Option<WindowButton>,
    /// Where a press began that moves the window once the pointer moves on.
    drag_from: Option<(f64, f64)>,
    last_press: Option<(Instant, (f64, f64))>,
}

impl TitleBar {
    pub fn contains(&self, (_, y): (f64, f64)) -> bool {
        self.is_shown && (0.0..self.height).contains(&y)
    }

    pub fn button_at(&self, position: (f64, f64)) -> Option<WindowButton> {
        if !self.contains(position) {
            return None;
        }
        let index = self.buttons.iter().position(|(left, right)| (*left..*right).contains(&position.0))?;
        Some(BUTTONS[index])
    }

    /// Takes a press in the title bar. A button acts when it is let go over, and a drag begins when the pointer moves,
    /// because the system takes over the pointer then and the game would not hear of a second press.
    pub fn press(&mut self, position: (f64, f64), now: Instant) -> Option<TitleBarAction> {
        self.held = self.button_at(position);
        if self.held.is_some() {
            self.last_press = None;
            return None;
        }
        let is_double = self
            .last_press
            .take()
            .is_some_and(|(then, there)| now.duration_since(then) <= DOUBLE_CLICK_TIME && is_near(position, there));
        if is_double {
            return Some(TitleBarAction::ToggleMaximize);
        }
        self.last_press = Some((now, position));
        self.drag_from = Some(position);
        None
    }

    /// Takes a movement of the pointer.
    pub fn move_to(&mut self, position: (f64, f64)) -> Option<TitleBarAction> {
        self.drag_from.take_if(|from| !is_near(position, *from)).map(|_| TitleBarAction::Drag)
    }

    /// Takes the end of a press. Returns the button that it was pressed and let go over.
    pub fn release(&mut self, position: (f64, f64)) -> Option<TitleBarAction> {
        self.drag_from = None;
        let held = self.held.take()?;
        (self.button_at(position) == Some(held)).then_some(TitleBarAction::Press(held))
    }

    /// Whether a press in the title bar goes on, so that the release belongs to it.
    pub fn is_held(&self) -> bool {
        self.held.is_some() || self.drag_from.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn title_bar() -> TitleBar {
        TitleBar { is_shown: true, height: 32.0, buttons: [(0.0, 0.0), (900.0, 950.0), (950.0, 1000.0)], ..Default::default() }
    }

    #[test]
    fn finds_the_button_under_the_pointer() {
        let mut bar = title_bar();
        assert_eq!(bar.button_at((950.0, 0.0)), Some(WindowButton::Close));
        assert_eq!(bar.button_at((949.0, 31.0)), Some(WindowButton::Maximize));
        assert_eq!(bar.button_at((0.0, 10.0)), None);
        assert_eq!(bar.button_at((960.0, 32.0)), None);
        bar.is_shown = false;
        assert!(!bar.contains((960.0, 10.0)));
        assert_eq!(bar.button_at((960.0, 10.0)), None);
    }

    #[test]
    fn a_button_acts_only_when_it_is_let_go_over() {
        let (mut bar, now) = (title_bar(), Instant::now());
        assert_eq!(bar.press((960.0, 10.0), now), None);
        assert!(bar.is_held());
        assert_eq!(bar.release((910.0, 10.0)), None);
        assert_eq!(bar.press((960.0, 10.0), now), None);
        assert_eq!(bar.release((990.0, 10.0)), Some(TitleBarAction::Press(WindowButton::Close)));
        assert_eq!(bar.release((990.0, 10.0)), None);
    }

    #[test]
    fn drags_the_window_and_maximizes_it_on_a_double_click() {
        let (mut bar, now) = (title_bar(), Instant::now());
        let soon = now + Duration::from_millis(200);
        assert_eq!(bar.press((400.0, 10.0), now), None);
        assert_eq!(bar.move_to((402.0, 10.0)), None);
        assert_eq!(bar.release((402.0, 10.0)), None);
        assert_eq!(bar.move_to((450.0, 10.0)), None);
        assert_eq!(bar.press((402.0, 10.0), soon), Some(TitleBarAction::ToggleMaximize));
        assert_eq!(bar.press((402.0, 10.0), soon), None);
        assert_eq!(bar.press((500.0, 10.0), soon), None);
        assert_eq!(bar.press((500.0, 10.0), soon + Duration::from_secs(1)), None);
        assert_eq!(bar.move_to((506.0, 10.0)), Some(TitleBarAction::Drag));
        assert_eq!(bar.move_to((520.0, 10.0)), None);
    }
}
