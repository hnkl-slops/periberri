//! The window of a desktop game, through winit.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use winit::{
    application::ApplicationHandler,
    dpi::{LogicalPosition, LogicalSize},
    event::{DeviceEvent, DeviceId, ElementState, Ime, MouseButton, MouseScrollDelta, WindowEvent},
    event_loop::{ActiveEventLoop, DeviceEvents, EventLoop},
    keyboard::PhysicalKey,
    platform::pump_events::{EventLoopExtPumpEvents, PumpStatus},
    window::{CursorGrabMode, CursorIcon, Fullscreen, ResizeDirection, Window, WindowAttributes, WindowId},
};

use crate::{
    input::{FrameInputEvent, TextField, WindowInput, is_modifier_key_code, is_shortcut, release_held_keys, typed_text},
    letterbox::{fit_aspect_ratio, fit_below},
    title_bar::{TitleBar, TitleBarAction, WindowButton},
    window::{TitleBarState, WindowMetrics},
};

pub struct WindowHost {
    event_loop: EventLoop<()>,
    window: Arc<Window>,
    app: App,
}

impl WindowHost {
    /// Opens a window for a game of the largest size within `width` x `height` that has `aspect_ratio`, or of that size
    /// without one. The game draws the title bar itself. The top `title_bar_inset` layout units are kept free for it,
    /// or as many as `system_title_bar_height` says unless it is 0.
    pub fn open(width: u32, height: u32, aspect_ratio: Option<f64>, title_bar_inset: f64, title: String) -> Result<Self, String> {
        let mut event_loop = EventLoop::new().map_err(|e| format!("event loop: {e}"))?;
        let size = fit_aspect_ratio(width, height, 1.0, aspect_ratio);
        let title_bar_inset = if title_bar_inset > 0.0 { system_title_bar_height().unwrap_or(title_bar_inset) } else { 0.0 };
        let mut app = App {
            size: (f64::from(size.width), f64::from(size.height) + title_bar_inset),
            aspect_ratio,
            title_bar_inset,
            title,
            ..App::default()
        };
        event_loop.pump_app_events(Some(Duration::ZERO), &mut app);
        let window = app.window.clone().ok_or("window was not created")?;
        Ok(Self { event_loop, window, app })
    }

    pub fn create_surface(&self, instance: &wgpu::Instance) -> Result<wgpu::Surface<'static>, String> {
        instance.create_surface(self.window.clone()).map_err(|e| format!("surface: {e}"))
    }

    /// Processes events, waiting up to `wait` for one. Returns whether the window is still open.
    pub fn pump(&mut self, wait: Duration) -> bool {
        let status = self.event_loop.pump_app_events(Some(wait), &mut self.app);
        !self.app.closed && matches!(status, PumpStatus::Continue)
    }

    pub fn metrics(&self) -> WindowMetrics {
        self.app.measure(&self.window)
    }

    pub fn input(&mut self) -> &mut WindowInput {
        &mut self.app.input
    }

    pub fn set_title(&self, title: &str) {
        self.window.set_title(title);
    }

    pub fn set_fullscreen(&self, fullscreen: bool) {
        self.window.set_fullscreen(fullscreen.then_some(Fullscreen::Borderless(None)));
    }

    pub fn is_fullscreen(&self) -> bool {
        self.window.fullscreen().is_some()
    }

    /// Tells where the title bar is that the game draws, or that it draws none now. `buttons` are the left and right edges
    /// of minimize, maximize and close.
    pub fn set_title_bar(&mut self, is_shown: bool, height: f64, buttons: [(f64, f64); 3]) {
        let bar = &mut self.app.title_bar;
        #[cfg(target_os = "macos")]
        if bar.is_shown != is_shown {
            crate::macos_title_bar::show_buttons(&self.window, is_shown);
        }
        (bar.is_shown, bar.height, bar.buttons) = (is_shown, height, buttons);
    }

    pub fn title_bar_state(&self) -> TitleBarState {
        let App { title_bar, input, .. } = &self.app;
        TitleBarState {
            hovered: if input.pointer_locked { None } else { title_bar.button_at(input.mouse) },
            is_maximized: self.window.is_maximized(),
            is_fullscreen: self.is_fullscreen(),
            system_height: system_title_bar_height(),
        }
    }

    pub fn set_pointer_lock(&mut self, locked: bool) -> Result<(), String> {
        let grab = if locked {
            self.window
                .set_cursor_grab(CursorGrabMode::Locked)
                .or_else(|_| self.window.set_cursor_grab(CursorGrabMode::Confined))
        } else {
            self.window.set_cursor_grab(CursorGrabMode::None)
        };
        grab.map_err(|e| format!("pointer lock: {e}"))?;
        self.window.set_cursor_visible(!locked);
        self.app.input.pointer_locked = locked;
        Ok(())
    }

    /// Opens a text field with its caret at `(x, y)` of the game, where an IME shows its candidates, or closes it.
    pub fn set_text_input(&mut self, field: TextField, (x, y): (f64, f64), (width, height): (f64, f64)) {
        if self.app.input.text_field != field {
            self.app.input.text_field = field;
            self.window.set_ime_allowed(field == TextField::Text);
        }
        if field == TextField::Text {
            let metrics = self.metrics();
            let (left, top) = metrics.content.to_window((x, y), metrics.scale);
            self.window.set_ime_cursor_area(LogicalPosition::new(left, top), LogicalSize::new(width, height));
        }
    }
}

/// Leaves out the title bar of the system. macOS keeps its buttons, and moves the window by its top.
#[cfg(target_os = "macos")]
fn without_title_bar(attributes: WindowAttributes) -> WindowAttributes {
    use winit::platform::macos::WindowAttributesExtMacOS;
    attributes.with_titlebar_transparent(true).with_title_hidden(true).with_fullsize_content_view(true)
}

#[cfg(target_os = "windows")]
fn without_title_bar(attributes: WindowAttributes) -> WindowAttributes {
    use winit::platform::windows::{CornerPreference, WindowAttributesExtWindows};
    attributes.with_decorations(false).with_undecorated_shadow(true).with_corner_preference(CornerPreference::Round)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn without_title_bar(attributes: WindowAttributes) -> WindowAttributes {
    attributes.with_decorations(false)
}

/// Height of the title bar where the system draws a part of it, in layout units.
fn system_title_bar_height() -> Option<f64> {
    #[cfg(target_os = "macos")]
    return Some(crate::macos_title_bar::height());
    #[cfg(not(target_os = "macos"))]
    None
}

/// How near to the edge of a window without a frame a press changes its size, in layout units.
const RESIZE_BORDER: f64 = 5.0;

/// The edge or corner of a window of `width` x `height` that a press at the position pulls.
fn find_resize_edge((x, y): (f64, f64), width: f64, height: f64) -> Option<ResizeDirection> {
    let (west, east) = (x < RESIZE_BORDER, x >= width - RESIZE_BORDER);
    let (north, south) = (y < RESIZE_BORDER, y >= height - RESIZE_BORDER);
    match (north, south, west, east) {
        (true, _, true, _) => Some(ResizeDirection::NorthWest),
        (true, _, _, true) => Some(ResizeDirection::NorthEast),
        (_, true, true, _) => Some(ResizeDirection::SouthWest),
        (_, true, _, true) => Some(ResizeDirection::SouthEast),
        (true, ..) => Some(ResizeDirection::North),
        (_, true, ..) => Some(ResizeDirection::South),
        (_, _, true, _) => Some(ResizeDirection::West),
        (_, _, _, true) => Some(ResizeDirection::East),
        _ => None,
    }
}

#[derive(Default)]
struct App {
    /// Of the window, in layout units.
    size: (f64, f64),
    aspect_ratio: Option<f64>,
    title_bar_inset: f64,
    title_bar: TitleBar,
    /// The edge that the pointer is shown to pull.
    resize_edge: Option<ResizeDirection>,
    title: String,
    window: Option<Arc<Window>>,
    closed: bool,
    input: WindowInput,
}

impl App {
    fn measure(&self, window: &Window) -> WindowMetrics {
        let size = window.inner_size();
        let scale = window.scale_factor();
        let inset = if window.fullscreen().is_some() { 0 } else { (self.title_bar_inset * scale).round() as u32 };
        WindowMetrics {
            width: size.width,
            height: size.height,
            scale,
            content: fit_below(size.width, size.height, scale, self.aspect_ratio, inset),
        }
    }

    /// The edge under the pointer that changes the size of the window. On macOS the system takes care of that.
    fn find_edge(&self, window: &Window) -> Option<ResizeDirection> {
        if cfg!(target_os = "macos") || self.input.pointer_locked || window.is_maximized() || window.fullscreen().is_some() {
            return None;
        }
        let size = window.inner_size().to_logical::<f64>(window.scale_factor());
        find_resize_edge(self.input.mouse, size.width, size.height)
    }

    /// Does what a press of the left button outside the game asks for. Returns whether the press was one.
    fn press_frame(&mut self, window: &Window) -> bool {
        // A window whose system ends the drag at once needs nothing else.
        if let Some(edge) = self.find_edge(window) {
            let _ = window.drag_resize_window(edge);
            return true;
        }
        if self.input.pointer_locked || !self.title_bar.contains(self.input.mouse) {
            return false;
        }
        if self.title_bar.press(self.input.mouse, Instant::now()) == Some(TitleBarAction::ToggleMaximize) {
            window.set_maximized(!window.is_maximized());
        }
        true
    }
}

/// Web `KeyboardEvent.code` for a winit key. winit names keys after the same W3C list.
fn web_key_code(code: winit::keyboard::KeyCode) -> String {
    match format!("{code:?}").as_str() {
        "SuperLeft" => "MetaLeft".into(),
        "SuperRight" => "MetaRight".into(),
        name => name.into(),
    }
}

/// Web `MouseEvent.button` numbering.
fn web_mouse_button(button: MouseButton) -> Option<u32> {
    match button {
        MouseButton::Left => Some(0),
        MouseButton::Middle => Some(1),
        MouseButton::Right => Some(2),
        MouseButton::Back => Some(3),
        MouseButton::Forward => Some(4),
        MouseButton::Other(_) => None,
    }
}

impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        let attributes = without_title_bar(
            Window::default_attributes().with_title(&self.title).with_inner_size(LogicalSize::new(self.size.0, self.size.1)),
        );
        match event_loop.create_window(attributes) {
            Ok(window) => self.window = Some(Arc::new(window)),
            Err(err) => eprintln!("[periberri-wgpu] failed to create window: {err}"),
        }
        event_loop.listen_device_events(DeviceEvents::WhenFocused);
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        let Some(window) = self.window.clone() else { return };
        let metrics = self.measure(&window);
        let scale = metrics.scale;
        if let WindowEvent::MouseInput { state, button: MouseButton::Left, .. } = event {
            if state == ElementState::Pressed {
                if self.press_frame(&window) {
                    return;
                }
            } else if self.title_bar.is_held() {
                match self.title_bar.release(self.input.mouse) {
                    Some(TitleBarAction::Press(WindowButton::Minimize)) => window.set_minimized(true),
                    Some(TitleBarAction::Press(WindowButton::Maximize)) => window.set_maximized(!window.is_maximized()),
                    Some(TitleBarAction::Press(WindowButton::Close)) => {
                        self.closed = true;
                        event_loop.exit();
                    }
                    _ => {}
                }
                return;
            }
        }
        if let WindowEvent::CursorMoved { position, .. } = event {
            self.input.mouse = (position.x / scale, position.y / scale);
            if self.title_bar.move_to(self.input.mouse) == Some(TitleBarAction::Drag) {
                let _ = window.drag_window();
            }
            let edge = self.find_edge(&window);
            if edge != self.resize_edge {
                self.resize_edge = edge;
                window.set_cursor(edge.map_or(CursorIcon::Default, CursorIcon::from));
            }
            return;
        }
        let input = &mut self.input;
        match event {
            WindowEvent::CloseRequested => {
                self.closed = true;
                event_loop.exit();
            }
            // The window gets no release for keys and buttons let go while another window has focus.
            WindowEvent::Focused(false) => {
                release_held_keys(&mut input.keys, &mut input.events, |_| true);
                let (x, y) = metrics.content.to_inside(input.mouse, scale);
                for button in (0..u32::BITS).filter(|bit| input.buttons & (1 << bit) != 0) {
                    input.events.push(FrameInputEvent::MouseUp { button, x, y });
                }
                input.buttons = 0;
            }
            WindowEvent::KeyboardInput { event, .. } => {
                let PhysicalKey::Code(code) = event.physical_key else { return };
                let code = web_key_code(code);
                if event.state == ElementState::Pressed {
                    input.keys.insert(code.clone());
                    input.events.push(FrameInputEvent::KeyDown { code, repeat: event.repeat });
                    let text = typed_text(event.text.as_deref().unwrap_or_default());
                    if input.text_field != TextField::None && !text.is_empty() && !is_shortcut(&input.keys) {
                        input.events.push(FrameInputEvent::Text { text });
                    }
                } else {
                    // A key pressed while another window had focus, or released already with Cmd, has no press to end.
                    if !input.keys.remove(&code) {
                        return;
                    }
                    // macOS reports no release for a key let go while Cmd is held, so those keys end with Cmd.
                    let cmd_released = cfg!(target_os = "macos") && (code == "MetaLeft" || code == "MetaRight");
                    input.events.push(FrameInputEvent::KeyUp { code });
                    if cmd_released {
                        release_held_keys(&mut input.keys, &mut input.events, |held| !is_modifier_key_code(held));
                    }
                }
            }
            WindowEvent::Ime(Ime::Preedit(text, _)) if input.text_field != TextField::None => {
                input.events.push(FrameInputEvent::Composition { text });
            }
            WindowEvent::Ime(Ime::Commit(text)) if input.text_field != TextField::None => {
                input.events.push(FrameInputEvent::Composition { text: String::new() });
                input.events.push(FrameInputEvent::Text { text });
            }
            WindowEvent::MouseInput { state, button, .. } => {
                let Some(bit) = web_mouse_button(button) else { return };
                let (x, y) = metrics.content.to_inside(input.mouse, scale);
                if state == ElementState::Pressed {
                    // A browser reports no press beside the canvas either. A locked pointer has no position.
                    if !input.pointer_locked && !metrics.content.contains(input.mouse, scale) {
                        return;
                    }
                    input.buttons |= 1 << bit;
                    input.events.push(FrameInputEvent::MouseDown { button: bit, x, y });
                } else if input.buttons & (1 << bit) != 0 {
                    input.buttons &= !(1 << bit);
                    input.events.push(FrameInputEvent::MouseUp { button: bit, x, y });
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                // Web wheel deltas are pixels and positive when scrolling down; winit's are the opposite.
                let (dx, dy) = match delta {
                    MouseScrollDelta::LineDelta(x, y) => (f64::from(x) * 40.0, f64::from(y) * 40.0),
                    MouseScrollDelta::PixelDelta(p) => (p.x / scale, p.y / scale),
                };
                input.wheel.0 -= dx;
                input.wheel.1 -= dy;
            }
            _ => {}
        }
    }

    fn device_event(&mut self, _: &ActiveEventLoop, _: DeviceId, event: DeviceEvent) {
        if let DeviceEvent::MouseMotion { delta } = event {
            self.input.delta.0 += delta.0;
            self.input.delta.1 += delta.1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_edges_and_corners_of_a_window() {
        let edge = |x, y| find_resize_edge((x, y), 800.0, 600.0);
        assert_eq!(edge(0.0, 0.0), Some(ResizeDirection::NorthWest));
        assert_eq!(edge(799.0, 300.0), Some(ResizeDirection::East));
        assert_eq!(edge(400.0, 599.0), Some(ResizeDirection::South));
        assert_eq!(edge(797.0, 598.0), Some(ResizeDirection::SouthEast));
        assert_eq!(edge(400.0, 5.0), None);
    }
}
