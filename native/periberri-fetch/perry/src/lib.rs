//! Re-exports the C ABI of `periberri_fetch` so the static library carries its symbols.

pub use periberri_fetch::{http::*, web_socket::*};
