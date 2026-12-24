//! C-ABI exports for `periberri-wgpu` (PerryTS `perry.nativeLibrary`).

use std::collections::HashMap;
use std::ffi::c_void;
use std::slice;
use std::sync::{Mutex, OnceLock};

use crate::gpu::{
    BlendMode, BufferDesc, PrimitiveTopology, RenderPipelineDesc, RenderPipelineHandle,
    ShaderModuleDesc, ShaderModuleHandle, TextureDesc, TextureFormat,
};
use crate::input::{InputEvent, RawInputEvent};
use crate::{SurfaceConfig, WgpuContext};

struct ContextRegistry {
    next_id: u32,
    contexts: HashMap<u32, WgpuContext>,
}

impl ContextRegistry {
    fn new() -> Self {
        Self {
            next_id: 1,
            contexts: HashMap::new(),
        }
    }

    fn insert(&mut self, ctx: WgpuContext) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.contexts.insert(id, ctx);
        id
    }
}

fn registry() -> &'static Mutex<ContextRegistry> {
    static REGISTRY: OnceLock<Mutex<ContextRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(ContextRegistry::new()))
}

struct SendPtr(*mut c_void);
unsafe impl Send for SendPtr {}

impl SendPtr {
    #[inline]
    fn as_ptr(&self) -> *mut c_void {
        self.0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_create_context() -> u32 {
    match registry().lock() {
        Ok(mut guard) => guard.insert(WgpuContext::new()),
        Err(_) => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_destroy_context(ctx: u32) -> i32 {
    match registry().lock() {
        Ok(mut guard) => {
            if guard.contexts.remove(&ctx).is_some() {
                0
            } else {
                -1
            }
        }
        Err(_) => -1,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_lifecycle_state(ctx: u32) -> u32 {
    let Ok(guard) = registry().lock() else {
        return u32::MAX;
    };
    guard
        .contexts
        .get(&ctx)
        .map(|c| c.lifecycle_state() as u32)
        .unwrap_or(u32::MAX)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_register_pre_graphics_hook(
    ctx: u32,
    cb: extern "C" fn(*mut c_void) -> i32,
    user_data: *mut c_void,
) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    let ptr = SendPtr(user_data);
    match context.register_pre_graphics_hook("c_pre_graphics_hook", move || {
        let rc = cb(ptr.as_ptr());
        if rc == 0 {
            Ok(())
        } else {
            Err(format!("C pre_graphics hook failed with code {}", rc))
        }
    }) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_run_pre_graphics_hooks(ctx: u32) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    match context.run_pre_graphics_hooks() {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_init_graphics(
    ctx: u32,
    width: u32,
    height: u32,
    scale_factor: f32,
    vsync: u32,
) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    let cfg = SurfaceConfig {
        width: width.max(1),
        height: height.max(1),
        scale_factor: if scale_factor > 0.0 { scale_factor } else { 1.0 },
        vsync: vsync != 0,
        title: "PeriBerri".to_string(),
    };
    match context.init_graphics(cfg) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_resize(
    ctx: u32,
    width: u32,
    height: u32,
    scale_factor: f32,
) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    match context.resize(width, height, scale_factor) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_set_force_continuous_present(ctx: u32, enabled: u32) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    context.set_force_continuous_present(enabled != 0);
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_set_input_masked(ctx: u32, masked: u32) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    context.set_input_masked(masked != 0);
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_set_overlay_active(ctx: u32, active: u32) -> i32 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    context.set_overlay_active(active != 0);
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_should_present(ctx: u32, dirty: u32) -> u32 {
    let Ok(guard) = registry().lock() else {
        return 0;
    };
    guard
        .contexts
        .get(&ctx)
        .map(|c| c.should_present(dirty != 0) as u32)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_present(ctx: u32, dirty: u32) -> i64 {
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    match context.present_frame(dirty != 0) {
        Ok(Some(frame_no)) => frame_no as i64,
        Ok(None) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_create_buffer(ctx: u32, size: u64, usage: u32) -> u32 {
    let Ok(mut guard) = registry().lock() else {
        return 0;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return 0;
    };
    context
        .create_buffer(BufferDesc {
            label: String::new(),
            size,
            usage,
        })
        .map(|h| h.0)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_wgpu_write_buffer(
    ctx: u32,
    buffer: u32,
    offset: u64,
    data: *const u8,
    len: usize,
) -> i32 {
    if len > 0 && data.is_null() {
        return -1;
    }
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    let slice = if len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(data, len) }
    };
    match context.write_buffer(crate::gpu::BufferHandle(buffer), offset, slice) {
        Ok(()) => 0,
        Err(_) => -2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_create_texture(
    ctx: u32,
    width: u32,
    height: u32,
    format: u32,
    usage: u32,
) -> u32 {
    let Some(fmt) = TextureFormat::from_u32(format) else {
        return 0;
    };
    let Ok(mut guard) = registry().lock() else {
        return 0;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return 0;
    };
    context
        .create_texture(TextureDesc {
            label: String::new(),
            width,
            height,
            depth_or_array_layers: 1,
            mip_level_count: 1,
            format: fmt,
            usage,
        })
        .map(|h| h.0)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_wgpu_create_shader_module(
    ctx: u32,
    wgsl_ptr: *const u8,
    wgsl_len: usize,
) -> u32 {
    if wgsl_ptr.is_null() || wgsl_len == 0 {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(wgsl_ptr, wgsl_len) };
    let Ok(src) = std::str::from_utf8(bytes) else {
        return 0;
    };
    let Ok(mut guard) = registry().lock() else {
        return 0;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return 0;
    };
    context
        .create_shader_module(ShaderModuleDesc {
            label: String::new(),
            wgsl_source: src.to_string(),
        })
        .map(|h| h.0)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_wgpu_create_render_pipeline(
    ctx: u32,
    vs: u32,
    fs: u32,
    target_format: u32,
    topology: u32,
) -> u32 {
    let Some(fmt) = TextureFormat::from_u32(target_format) else {
        return 0;
    };
    let Some(topo) = PrimitiveTopology::from_u32(topology) else {
        return 0;
    };
    let Ok(mut guard) = registry().lock() else {
        return 0;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return 0;
    };
    context
        .create_render_pipeline(RenderPipelineDesc {
            label: String::new(),
            vertex_shader: ShaderModuleHandle(vs),
            vertex_entry: "vs_main".to_string(),
            fragment_shader: if fs != 0 {
                Some(ShaderModuleHandle(fs))
            } else {
                None
            },
            fragment_entry: if fs != 0 {
                Some("fs_main".to_string())
            } else {
                None
            },
            target_format: fmt,
            topology: topo,
            blend_mode: BlendMode::Alpha,
            depth_write: false,
        })
        .map(|h: RenderPipelineHandle| h.0)
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_wgpu_push_input(ctx: u32, event: *const RawInputEvent) -> i32 {
    if event.is_null() {
        return -1;
    }
    let raw = unsafe { *event };
    let Ok(ev) = InputEvent::try_from(raw) else {
        return -2;
    };
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    if context.push_input_event(ev) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn periberri_wgpu_poll_input(
    ctx: u32,
    out_events: *mut RawInputEvent,
    max_events: usize,
) -> i32 {
    if max_events == 0 || out_events.is_null() {
        return 0;
    }
    let Ok(mut guard) = registry().lock() else {
        return -1;
    };
    let Some(context) = guard.contexts.get_mut(&ctx) else {
        return -1;
    };
    let drained = context.poll_input_events(max_events);
    let out = unsafe { slice::from_raw_parts_mut(out_events, drained.len()) };
    for (slot, ev) in out.iter_mut().zip(drained.into_iter()) {
        *slot = RawInputEvent::from(ev);
    }
    out.len() as i32
}
