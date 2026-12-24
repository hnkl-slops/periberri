//! Re-exports the C ABI of `periberri_wgpu::device` so the static library carries its symbols.

pub use periberri_wgpu::device::*;

/// Entry point of the executable on iOS, in place of the `main` of the game.
/// `perry_compile` in `pkgs/app/src-tauri/src/engine.rs` names it to the linker.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub extern "C" fn periberri_ios_main(argc: std::ffi::c_int, argv: *const *const std::ffi::c_char) -> std::ffi::c_int {
    unsafe extern "C" {
        fn main(argc: std::ffi::c_int, argv: *const *const std::ffi::c_char) -> std::ffi::c_int;
    }
    extern "C" fn game_main(argc: std::ffi::c_int, argv: *const *const std::ffi::c_char) -> std::ffi::c_int {
        // SAFETY: These are the arguments the system started the program with.
        unsafe { main(argc, argv) }
    }
    run_ios_app(game_main, argc, argv)
}
