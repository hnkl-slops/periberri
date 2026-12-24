//! The one window of the game. Each system has its own `WindowHost` with the same methods.

#[cfg(target_os = "ios")]
#[path = "ios_window.rs"]
mod host;
#[cfg(not(target_os = "ios"))]
#[path = "desktop_window.rs"]
mod host;

use crate::{letterbox::Rect, title_bar::WindowButton};

pub use host::WindowHost;
#[cfg(target_os = "ios")]
pub use host::run_ios_app;

/// Size of the drawable area in physical pixels, how many of them make up a layout unit, and the part the game is shown in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WindowMetrics {
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub content: Rect,
}

/// What the title bar that the game draws has to show.
#[derive(Clone, Copy, Debug, Default)]
pub struct TitleBarState {
    pub hovered: Option<WindowButton>,
    pub is_maximized: bool,
    pub is_fullscreen: bool,
    /// Height of the title bar where the system draws a part of it, in layout units.
    pub system_height: Option<f64>,
}

impl WindowMetrics {
    pub fn has_bars(&self) -> bool {
        (self.content.width, self.content.height) != (self.width, self.height)
    }
}
