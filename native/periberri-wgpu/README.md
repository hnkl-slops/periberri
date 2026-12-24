# `periberri-wgpu`

The window, input and `wgpu` rendering for games compiled with PerryTS. `@periberri/hal/native` calls it.

## Window, input and drawing (`device.rs`)

Built only with the `wgpu-native` feature, which adds `wgpu`, `pollster` and `serde_json`, and `winit` or on iOS the bindings of UIKit.

- One window per process, and every call comes from the main thread.
- Descriptors arrive as JSON. Render commands arrive as a stream of little-endian `f64` values.
- Errors are printed to stderr.
- Gamepads are not reported. Touches are reported on iOS only.

`package.json` declares the exported functions and the supported targets under `perry.nativeLibrary`. The targets are macOS, iOS, Windows and Linux. `perry/` is a small wrapper crate that Perry builds as a static library. On Linux it links no system library: `ash` opens Vulkan and `winit` opens the libraries of X11 or Wayland when the game starts.

### The window (`window.rs`)

`desktop_window.rs` opens it through `winit`, and `ios_window.rs` through UIKit. Both have the same methods.

UIKit only runs inside `UIApplicationMain`, which never returns. On iOS the executable therefore starts at `periberri_ios_main` in `perry/`, which starts UIKit. UIKit then calls the `main` that Perry made from the game, and each `periberri_window_pump` runs the loop of UIKit for a moment. In the background that call waits until the player comes back.

### Aspect ratio

A game with a fixed aspect ratio is shown in the middle of the window, with bars beside it when the window has another shape. `letterbox.rs` computes the area. While there are bars, the game draws to a texture of its own, and `periberri_gpu_present` puts it on the surface. Sizes and positions that the game sees leave the bars out, and a press on a bar is not reported. iOS ignores the aspect ratio.

The window has no title bar of the system. The game draws one after `periberri_gpu_draw_over_window`, over the whole window, and tells where its buttons are with `periberri_window_set_title_bar`. `title_bar.rs` finds what a press there means. On macOS the system keeps its buttons and moves the window. On the other systems the crate moves the window, changes its size at the edges, and does what the buttons say.

## State tracking without a GPU

The rest of the crate works without `wgpu`. It keeps state and checks commands, and it does not draw. Native games do not go through it yet, so the Steam overlay ordering below is not applied to them.

### Steam Overlay Ordering

1. **Pre-Graphics Hook Ordering (`LifecycleState`)**:
   - Transitions strictly through `Uninitialized -> PreGraphicsHooksRun -> GraphicsInitialized`.
   - `init_graphics()` returns `WgpuError::PreGraphicsHooksNotRun` unless `run_pre_graphics_hooks()` has already run. That stage also passes when no hook is registered.
2. **Continuous Present (`force_continuous_present`)**:
   - `should_present(frame_dirty)` returns `true` whenever `frame_dirty || force_continuous_present || overlay_active`, preventing dirty-only frame skipping from freezing Steam Overlay.
3. **Input Masking (`input_masked`)**:
   - Activating overlay (`set_overlay_active(true)`) clears buffered gameplay events and drops new `Key` / `PointerMove` / `PointerButton` / `Gamepad` events until deactivated.

### GPU Registry & Command Batching

- Typed handles: `BufferHandle`, `TextureHandle`, `ShaderModuleHandle`, `RenderPipelineHandle`.
- `CommandEncoder` validates render-pass nesting and produces immutable `CommandBatch`es executed via `WgpuContext::submit_commands`.

### C-ABI Exports (`ffi.rs`)

- `periberri_wgpu_create_context` / `periberri_wgpu_destroy_context`
- `periberri_wgpu_lifecycle_state` / `periberri_wgpu_register_pre_graphics_hook` / `periberri_wgpu_run_pre_graphics_hooks` / `periberri_wgpu_init_graphics` / `periberri_wgpu_resize`
- `periberri_wgpu_set_force_continuous_present` / `periberri_wgpu_set_input_masked` / `periberri_wgpu_set_overlay_active` / `periberri_wgpu_should_present` / `periberri_wgpu_present`
- `periberri_wgpu_create_buffer` / `periberri_wgpu_write_buffer` / `periberri_wgpu_create_texture` / `periberri_wgpu_create_shader_module` / `periberri_wgpu_create_render_pipeline`
- `periberri_wgpu_push_input` / `periberri_wgpu_poll_input`
