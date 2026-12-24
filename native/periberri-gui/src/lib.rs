//! Native support for `@periberri/gui`: Yoga layout and text rasterization.
//!
//! Everything is behind the `gui-native` feature, because Yoga is built from C++ and the text
//! stack loads the system fonts.

#[cfg(feature = "gui-native")]
pub mod ffi;
#[cfg(all(feature = "gui-native", target_os = "ios"))]
mod ios_fonts;
#[cfg(feature = "gui-native")]
mod layout;
#[cfg(feature = "gui-native")]
mod text;
