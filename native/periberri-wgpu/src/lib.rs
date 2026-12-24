//! `periberri-wgpu`: Window + WebGPU lifecycle state machine (enforcing Steam Overlay
//! `pre_graphics_init` ordering, `force_continuous_present`, and `input_masked`),
//! handle-based GPU resource registry, command encoder batching, and input event ring buffer.

#[cfg(feature = "wgpu-native")]
pub mod device;
pub mod ffi;
pub mod gpu;
pub mod input;
pub mod letterbox;
#[cfg(feature = "wgpu-native")]
mod letterbox_pass;
#[cfg(all(feature = "wgpu-native", target_os = "macos"))]
mod macos_title_bar;
pub mod title_bar;
#[cfg(feature = "wgpu-native")]
mod window;

use std::fmt;

pub use gpu::{
    buffer_usage, texture_usage, BlendMode, BufferDesc, BufferHandle, BufferResource,
    CommandBatch, CommandEncoder, GpuCommand, GpuResourceRegistry, IndexFormat, LoadOp,
    PrimitiveTopology, RenderPassDesc, RenderPipelineDesc, RenderPipelineHandle, ShaderModuleDesc,
    ShaderModuleHandle, StoreOp, SubmissionStats, TextureDesc, TextureFormat, TextureHandle,
    TextureResource,
};
pub use input::{
    InputEvent, InputRingBuffer, RawInputEvent, INPUT_KIND_GAMEPAD, INPUT_KIND_KEY,
    INPUT_KIND_POINTER_BUTTON, INPUT_KIND_POINTER_MOVE,
};

/// Strict initialization state machine enforcing Steam Overlay hook ordering.
///
/// Steam Overlay hooks DX12/Vulkan/Metal swapchain creation; therefore all
/// `pre_graphics_init` hooks (e.g. `SteamAPI_Init`) MUST complete before
/// window, `wgpu::Instance`, or `wgpu::Surface` creation.
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleState {
    Uninitialized = 0,
    PreGraphicsHooksRun = 1,
    GraphicsInitialized = 2,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SurfaceConfig {
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub vsync: bool,
    pub title: String,
}

impl Default for SurfaceConfig {
    fn default() -> Self {
        Self {
            width: 1280,
            height: 720,
            scale_factor: 1.0,
            vsync: true,
            title: "PeriBerri Engine".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WgpuError {
    PreGraphicsHooksNotRun,
    InvalidLifecycleTransition {
        current: LifecycleState,
        attempted: &'static str,
    },
    HookFailed {
        hook_name: String,
        message: String,
    },
    NotInitialized,
    InvalidHandle(&'static str),
    OutOfBounds,
    InvalidShader(&'static str),
    CommandValidation(&'static str),
}

impl fmt::Display for WgpuError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WgpuError::PreGraphicsHooksNotRun => write!(
                f,
                "cannot initialize graphics before run_pre_graphics_hooks() succeeds"
            ),
            WgpuError::InvalidLifecycleTransition { current, attempted } => write!(
                f,
                "invalid lifecycle transition {:?} -> {}",
                current, attempted
            ),
            WgpuError::HookFailed { hook_name, message } => {
                write!(f, "pre-graphics hook '{}' failed: {}", hook_name, message)
            }
            WgpuError::NotInitialized => write!(f, "graphics context is not initialized"),
            WgpuError::InvalidHandle(kind) => write!(f, "invalid {} handle", kind),
            WgpuError::OutOfBounds => write!(f, "buffer or texture write out of bounds"),
            WgpuError::InvalidShader(msg) => write!(f, "invalid WGSL shader: {}", msg),
            WgpuError::CommandValidation(msg) => write!(f, "command validation error: {}", msg),
        }
    }
}

impl std::error::Error for WgpuError {}

type PreGraphicsHookFn = Box<dyn FnMut() -> Result<(), String> + Send>;
type FrameStartHookFn = Box<dyn FnMut(u64) + Send>;

struct NamedHook {
    name: String,
    func: PreGraphicsHookFn,
}

/// Core native WebGPU + window + input context.
pub struct WgpuContext {
    state: LifecycleState,
    pre_graphics_hooks: Vec<NamedHook>,
    executed_hooks: Vec<String>,
    frame_start_hooks: Vec<FrameStartHookFn>,
    surface_config: Option<SurfaceConfig>,
    /// Forces every frame to present even when the scene is not dirty (prevents Steam Overlay freeze).
    pub force_continuous_present: bool,
    /// Masks gameplay input events (e.g. while Steam Overlay is active).
    pub input_masked: bool,
    overlay_active: bool,
    frame_counter: u64,
    presented_frames: u64,
    skipped_presents: u64,
    masked_input_drops: u64,
    registry: GpuResourceRegistry,
    pending_batches: Vec<CommandBatch>,
    total_stats: SubmissionStats,
    input_ring: InputRingBuffer,
}

impl Default for WgpuContext {
    fn default() -> Self {
        Self::new()
    }
}

impl WgpuContext {
    pub fn new() -> Self {
        Self::with_input_capacity(256)
    }

    pub fn with_input_capacity(input_capacity: usize) -> Self {
        Self {
            state: LifecycleState::Uninitialized,
            pre_graphics_hooks: Vec::new(),
            executed_hooks: Vec::new(),
            frame_start_hooks: Vec::new(),
            surface_config: None,
            force_continuous_present: false,
            input_masked: false,
            overlay_active: false,
            frame_counter: 0,
            presented_frames: 0,
            skipped_presents: 0,
            masked_input_drops: 0,
            registry: GpuResourceRegistry::new(),
            pending_batches: Vec::new(),
            total_stats: SubmissionStats::default(),
            input_ring: InputRingBuffer::new(input_capacity),
        }
    }

    pub fn lifecycle_state(&self) -> LifecycleState {
        self.state
    }

    pub fn executed_pre_graphics_hooks(&self) -> &[String] {
        &self.executed_hooks
    }

    /// Registers a hook that MUST run before window/WebGPU initialization (e.g. `SteamAPI_Init`).
    pub fn register_pre_graphics_hook<F>(
        &mut self,
        name: impl Into<String>,
        hook: F,
    ) -> Result<(), WgpuError>
    where
        F: FnMut() -> Result<(), String> + Send + 'static,
    {
        if self.state != LifecycleState::Uninitialized {
            return Err(WgpuError::InvalidLifecycleTransition {
                current: self.state,
                attempted: "register_pre_graphics_hook",
            });
        }
        self.pre_graphics_hooks.push(NamedHook {
            name: name.into(),
            func: Box::new(hook),
        });
        Ok(())
    }

    /// Executes all registered pre-graphics hooks in FIFO order and transitions
    /// `Uninitialized -> PreGraphicsHooksRun`.
    pub fn run_pre_graphics_hooks(&mut self) -> Result<(), WgpuError> {
        if self.state != LifecycleState::Uninitialized {
            return Err(WgpuError::InvalidLifecycleTransition {
                current: self.state,
                attempted: "run_pre_graphics_hooks",
            });
        }
        for hook in &mut self.pre_graphics_hooks {
            if let Err(message) = (hook.func)() {
                return Err(WgpuError::HookFailed {
                    hook_name: hook.name.clone(),
                    message,
                });
            }
            self.executed_hooks.push(hook.name.clone());
        }
        self.state = LifecycleState::PreGraphicsHooksRun;
        Ok(())
    }

    /// Initializes the window & WebGPU surface/device.
    /// Fails with [`WgpuError::PreGraphicsHooksNotRun`] unless `run_pre_graphics_hooks()` has run.
    pub fn init_graphics(&mut self, config: SurfaceConfig) -> Result<(), WgpuError> {
        match self.state {
            LifecycleState::Uninitialized => return Err(WgpuError::PreGraphicsHooksNotRun),
            LifecycleState::GraphicsInitialized => {
                return Err(WgpuError::InvalidLifecycleTransition {
                    current: self.state,
                    attempted: "init_graphics",
                });
            }
            LifecycleState::PreGraphicsHooksRun => {}
        }
        self.surface_config = Some(config);
        self.state = LifecycleState::GraphicsInitialized;
        Ok(())
    }

    pub fn surface_config(&self) -> Option<&SurfaceConfig> {
        self.surface_config.as_ref()
    }

    pub fn resize(&mut self, width: u32, height: u32, scale_factor: f32) -> Result<(), WgpuError> {
        let cfg = self
            .surface_config
            .as_mut()
            .ok_or(WgpuError::NotInitialized)?;
        cfg.width = width.max(1);
        cfg.height = height.max(1);
        if scale_factor > 0.0 {
            cfg.scale_factor = scale_factor;
        }
        Ok(())
    }

    /// Registers a per-frame start hook (e.g. to pump `SteamAPI_RunCallbacks()`).
    pub fn register_frame_start_hook<F>(&mut self, hook: F)
    where
        F: FnMut(u64) + Send + 'static,
    {
        self.frame_start_hooks.push(Box::new(hook));
    }

    pub fn set_force_continuous_present(&mut self, enabled: bool) {
        self.force_continuous_present = enabled;
    }

    pub fn set_input_masked(&mut self, masked: bool) {
        self.input_masked = masked;
        if masked {
            self.input_ring.clear();
        }
    }

    /// Synchronizes platform overlay state (such as Steam `GameOverlayActivated`):
    /// activates continuous Present and masks gameplay input while active.
    pub fn set_overlay_active(&mut self, active: bool) {
        self.overlay_active = active;
        self.input_masked = active;
        if active {
            self.input_ring.clear();
        }
    }

    pub fn is_overlay_active(&self) -> bool {
        self.overlay_active
    }

    /// Returns true if the swapchain MUST present this frame.
    /// Prevents dirty-only frame skipping from freezing overlays.
    #[inline]
    pub fn should_present(&self, frame_dirty: bool) -> bool {
        frame_dirty || self.force_continuous_present || self.overlay_active
    }

    /// Runs frame-start hooks and advances the frame counter.
    pub fn begin_frame(&mut self) -> Result<u64, WgpuError> {
        self.ensure_initialized()?;
        self.frame_counter += 1;
        let frame_idx = self.frame_counter;
        for hook in &mut self.frame_start_hooks {
            hook(frame_idx);
        }
        Ok(frame_idx)
    }

    /// Queues a recorded [`CommandBatch`] to execute on the next present.
    pub fn submit_commands(&mut self, batch: CommandBatch) -> Result<SubmissionStats, WgpuError> {
        self.ensure_initialized()?;
        let stats = self.registry.execute_batch(&batch)?;
        self.total_stats.render_passes += stats.render_passes;
        self.total_stats.draw_calls += stats.draw_calls;
        self.total_stats.instances_drawn += stats.instances_drawn;
        self.total_stats.buffer_copies += stats.buffer_copies;
        self.total_stats.commands_executed += stats.commands_executed;
        self.pending_batches.push(batch);
        Ok(stats)
    }

    /// Presents the current frame if `should_present(frame_dirty)` is true.
    /// Returns `Ok(Some(presented_frame_count))` if presented, or `Ok(None)` if skipped.
    pub fn present_frame(&mut self, frame_dirty: bool) -> Result<Option<u64>, WgpuError> {
        self.ensure_initialized()?;
        let has_work = !self.pending_batches.is_empty();
        self.pending_batches.clear();
        if self.should_present(frame_dirty || has_work) {
            self.presented_frames += 1;
            Ok(Some(self.presented_frames))
        } else {
            self.skipped_presents += 1;
            Ok(None)
        }
    }

    pub fn presented_frames(&self) -> u64 {
        self.presented_frames
    }

    pub fn skipped_presents(&self) -> u64 {
        self.skipped_presents
    }

    pub fn total_submission_stats(&self) -> SubmissionStats {
        self.total_stats
    }

    /// Pushes an input event into the ring buffer unless `input_masked` is true.
    /// Returns `true` if queued, `false` if dropped due to input masking.
    pub fn push_input_event(&mut self, event: InputEvent) -> bool {
        if self.input_masked {
            self.masked_input_drops += 1;
            return false;
        }
        self.input_ring.push(event);
        true
    }

    /// Drains up to `max_events` from the input ring buffer (returns empty while masked).
    pub fn poll_input_events(&mut self, max_events: usize) -> Vec<InputEvent> {
        if self.input_masked {
            return Vec::new();
        }
        self.input_ring.drain_up_to(max_events)
    }

    pub fn masked_input_drops(&self) -> u64 {
        self.masked_input_drops
    }

    // --- Resource registry delegates ---

    fn ensure_initialized(&self) -> Result<(), WgpuError> {
        if self.state != LifecycleState::GraphicsInitialized {
            Err(WgpuError::NotInitialized)
        } else {
            Ok(())
        }
    }

    pub fn create_buffer(&mut self, desc: BufferDesc) -> Result<BufferHandle, WgpuError> {
        self.ensure_initialized()?;
        Ok(self.registry.create_buffer(desc))
    }

    pub fn write_buffer(
        &mut self,
        handle: BufferHandle,
        offset: u64,
        bytes: &[u8],
    ) -> Result<(), WgpuError> {
        self.ensure_initialized()?;
        self.registry.write_buffer(handle, offset, bytes)
    }

    pub fn buffer(&self, handle: BufferHandle) -> Option<&BufferResource> {
        self.registry.buffer(handle)
    }

    pub fn create_texture(&mut self, desc: TextureDesc) -> Result<TextureHandle, WgpuError> {
        self.ensure_initialized()?;
        Ok(self.registry.create_texture(desc))
    }

    pub fn write_texture(
        &mut self,
        handle: TextureHandle,
        bytes: &[u8],
    ) -> Result<(), WgpuError> {
        self.ensure_initialized()?;
        self.registry.write_texture(handle, bytes)
    }

    pub fn texture(&self, handle: TextureHandle) -> Option<&TextureResource> {
        self.registry.texture(handle)
    }

    pub fn create_shader_module(
        &mut self,
        desc: ShaderModuleDesc,
    ) -> Result<ShaderModuleHandle, WgpuError> {
        self.ensure_initialized()?;
        self.registry.create_shader_module(desc)
    }

    pub fn create_render_pipeline(
        &mut self,
        desc: RenderPipelineDesc,
    ) -> Result<RenderPipelineHandle, WgpuError> {
        self.ensure_initialized()?;
        self.registry.create_render_pipeline(desc)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffi::*;
    use std::sync::{
        atomic::{AtomicU32, Ordering},
        Arc,
    };

    #[test]
    fn steam_overlay_pre_graphics_lifecycle_invariant_is_enforced() {
        let mut ctx = WgpuContext::new();
        assert_eq!(ctx.lifecycle_state(), LifecycleState::Uninitialized);

        // Must reject graphics init before pre-graphics hooks run!
        assert_eq!(
            ctx.init_graphics(SurfaceConfig::default()),
            Err(WgpuError::PreGraphicsHooksNotRun)
        );

        let order = Arc::new(AtomicU32::new(0));
        let order_clone = Arc::clone(&order);
        ctx.register_pre_graphics_hook("steam_api_init", move || {
            order_clone.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();

        ctx.run_pre_graphics_hooks().unwrap();
        assert_eq!(ctx.lifecycle_state(), LifecycleState::PreGraphicsHooksRun);
        assert_eq!(order.load(Ordering::SeqCst), 1);
        assert_eq!(ctx.executed_pre_graphics_hooks(), &["steam_api_init"]);

        // Registering late hook after transition must fail
        assert!(ctx.register_pre_graphics_hook("too_late", || Ok(())).is_err());

        // Now graphics init succeeds
        ctx.init_graphics(SurfaceConfig::default()).unwrap();
        assert_eq!(ctx.lifecycle_state(), LifecycleState::GraphicsInitialized);
    }

    #[test]
    fn continuous_present_and_overlay_input_masking() {
        let mut ctx = WgpuContext::new();
        ctx.run_pre_graphics_hooks().unwrap();
        ctx.init_graphics(SurfaceConfig::default()).unwrap();

        // Dirty-only skip works when overlay & force_continuous_present are false
        assert!(!ctx.should_present(false));
        assert_eq!(ctx.present_frame(false).unwrap(), None);
        assert_eq!(ctx.skipped_presents(), 1);

        // Enabling force_continuous_present forces Present even when dirty=false
        ctx.set_force_continuous_present(true);
        assert!(ctx.should_present(false));
        assert_eq!(ctx.present_frame(false).unwrap(), Some(1));

        ctx.set_force_continuous_present(false);
        // Activating overlay enforces continuous present AND masks gameplay input
        ctx.push_input_event(InputEvent::Key {
            code: 65,
            pressed: true,
            repeat: false,
            modifiers: 0,
        });
        ctx.set_overlay_active(true);
        assert!(ctx.should_present(false));
        assert_eq!(ctx.present_frame(false).unwrap(), Some(2));
        assert!(ctx.input_masked);
        // Existing buffered input cleared and new input dropped while overlay active
        assert!(!ctx.push_input_event(InputEvent::PointerButton {
            button: 0,
            pressed: true,
            x: 10.0,
            y: 20.0,
        }));
        assert_eq!(ctx.masked_input_drops(), 1);
        assert!(ctx.poll_input_events(16).is_empty());

        // Closing overlay restores gameplay input
        ctx.set_overlay_active(false);
        assert!(ctx.push_input_event(InputEvent::Gamepad {
            pad_id: 0,
            control: 1,
            is_axis: true,
            value: 0.75,
        }));
        let polled = ctx.poll_input_events(16);
        assert_eq!(polled.len(), 1);
    }

    #[test]
    fn gpu_resource_registry_and_command_batching() {
        let mut ctx = WgpuContext::new();
        ctx.run_pre_graphics_hooks().unwrap();
        ctx.init_graphics(SurfaceConfig::default()).unwrap();

        let src_buf = ctx
            .create_buffer(BufferDesc {
                label: "staging".into(),
                size: 16,
                usage: buffer_usage::COPY_SRC | buffer_usage::COPY_DST,
            })
            .unwrap();
        let dst_buf = ctx
            .create_buffer(BufferDesc {
                label: "vertex".into(),
                size: 16,
                usage: buffer_usage::VERTEX | buffer_usage::COPY_DST,
            })
            .unwrap();
        ctx.write_buffer(src_buf, 0, &[1, 2, 3, 4, 5, 6, 7, 8])
            .unwrap();

        let shader = ctx
            .create_shader_module(ShaderModuleDesc {
                label: "sprite_wgsl".into(),
                wgsl_source: "@vertex fn vs_main() {} @fragment fn fs_main() {}".into(),
            })
            .unwrap();
        let pipeline = ctx
            .create_render_pipeline(RenderPipelineDesc {
                label: "sprite_pipe".into(),
                vertex_shader: shader,
                vertex_entry: "vs_main".into(),
                fragment_shader: Some(shader),
                fragment_entry: Some("fs_main".into()),
                target_format: TextureFormat::Bgra8UnormSrgb,
                topology: PrimitiveTopology::TriangleList,
                blend_mode: BlendMode::Alpha,
                depth_write: false,
            })
            .unwrap();

        let mut enc = CommandEncoder::new();
        enc.copy_buffer_to_buffer(src_buf, 0, dst_buf, 4, 8).unwrap();
        enc.begin_render_pass(RenderPassDesc {
            label: "main".into(),
            target_texture: None,
            load_op: LoadOp::Clear([0.0, 0.0, 0.0, 1.0]),
            store_op: StoreOp::Store,
        })
        .unwrap();
        enc.set_pipeline(pipeline).unwrap();
        enc.set_vertex_buffer(0, dst_buf, 0, 16).unwrap();
        enc.draw(6, 128, 0, 0).unwrap();
        enc.end_render_pass().unwrap();

        let batch = enc.finish().unwrap();
        let stats = ctx.submit_commands(batch).unwrap();
        assert_eq!(stats.buffer_copies, 1);
        assert_eq!(stats.render_passes, 1);
        assert_eq!(stats.draw_calls, 1);
        assert_eq!(stats.instances_drawn, 128);
        assert_eq!(
            &ctx.buffer(dst_buf).unwrap().data[4..12],
            &[1, 2, 3, 4, 5, 6, 7, 8]
        );
    }

    #[test]
    fn ffi_lifecycle_and_input_roundtrip() {
        extern "C" fn test_hook(user: *mut std::ffi::c_void) -> i32 {
            let counter = unsafe { &*(user as *const AtomicU32) };
            counter.fetch_add(1, Ordering::SeqCst);
            0
        }

        let called = AtomicU32::new(0);
        let ctx = periberri_wgpu_create_context();
        assert_ne!(ctx, 0);
        assert_eq!(periberri_wgpu_lifecycle_state(ctx), 0);
        assert_ne!(periberri_wgpu_init_graphics(ctx, 1280, 720, 2.0, 1), 0);

        assert_eq!(
            periberri_wgpu_register_pre_graphics_hook(
                ctx,
                test_hook,
                (&called as *const AtomicU32) as *mut std::ffi::c_void,
            ),
            0
        );
        assert_eq!(periberri_wgpu_run_pre_graphics_hooks(ctx), 0);
        assert_eq!(called.load(Ordering::SeqCst), 1);
        assert_eq!(periberri_wgpu_init_graphics(ctx, 1280, 720, 2.0, 1), 0);
        assert_eq!(periberri_wgpu_lifecycle_state(ctx), 2);

        let raw_ev = RawInputEvent::from(InputEvent::PointerMove {
            x: 100.0,
            y: 200.0,
            dx: 2.5,
            dy: -1.5,
        });
        unsafe {
            assert_eq!(periberri_wgpu_push_input(ctx, &raw_ev), 1);
            let mut out = [RawInputEvent::default(); 4];
            let count = periberri_wgpu_poll_input(ctx, out.as_mut_ptr(), out.len());
            assert_eq!(count, 1);
            assert_eq!(out[0], raw_ev);
        }

        assert_eq!(periberri_wgpu_destroy_context(ctx), 0);
    }
}
