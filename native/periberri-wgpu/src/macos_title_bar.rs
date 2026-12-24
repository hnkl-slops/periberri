//! The title bar of macOS, whose buttons stay on a window that draws the rest itself.

use objc2::{class, msg_send, runtime::AnyObject};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use winit::{
    raw_window_handle::{HasWindowHandle, RawWindowHandle},
    window::Window,
};

/// `NSWindowButton` of close, minimize and zoom.
const BUTTONS: [usize; 3] = [0, 1, 2];

/// `NSWindowStyleMaskTitled`
const TITLED: usize = 1;

/// Height of a title bar in points, which differs between versions of macOS. The buttons are in the middle of it.
pub fn height() -> f64 {
    let content = CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: 400.0, height: 400.0 } };
    // SAFETY: A class method that only computes, called with the types it is declared with.
    let frame: CGRect = unsafe { msg_send![class!(NSWindow), frameRectForContentRect: content, styleMask: TITLED] };
    frame.size.height - content.size.height
}

/// Shows or hides the buttons. A hidden one cannot be pressed.
pub fn show_buttons(window: &Window, is_shown: bool) {
    let Ok(handle) = window.window_handle() else { return };
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else { return };
    let view: *mut AnyObject = handle.ns_view.as_ptr().cast();
    // SAFETY: The handle holds the view of a window that is alive, and this runs on the thread of its event loop.
    // AppKit returns nil for a view without a window and for a button that a window does not have.
    unsafe {
        let ns_window: *mut AnyObject = msg_send![view, window];
        if ns_window.is_null() {
            return;
        }
        for kind in BUTTONS {
            let button: *mut AnyObject = msg_send![ns_window, standardWindowButton: kind];
            if !button.is_null() {
                let _: () = msg_send![button, setHidden: !is_shown];
            }
        }
    }
}
