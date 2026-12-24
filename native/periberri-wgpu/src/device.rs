//! Real window, input, and wgpu rendering behind the C ABI that `@periberri/hal/native` calls.
//!
//! A process owns at most one window. Every function must be called from the main thread,
//! because the OS delivers its events there. Descriptors arrive as JSON bytes and
//! render commands as a little-endian `f64` stream, so the TypeScript side never holds a
//! borrowed wgpu object across the FFI boundary.

use std::{
    cell::RefCell,
    collections::HashMap,
    num::NonZeroU64,
    slice,
    sync::Arc,
    time::Duration,
};

use serde_json::Value;

use crate::{
    input::{TextField, encode_frame_input_events},
    letterbox_pass::{Letterbox, LetterboxPipeline},
    title_bar::WindowButton,
    window::{WindowHost, WindowMetrics},
};

#[cfg(target_os = "ios")]
pub use crate::window::run_ios_app;

/// Handle of the surface texture of the current frame. Resource handles start after it.
const SWAPCHAIN: u32 = 1;

/// Index order shared with `NATIVE_TEXTURE_FORMATS` in `@periberri/hal/native`.
const FORMATS: [(&str, wgpu::TextureFormat); 10] = [
    ("rgba8unorm", wgpu::TextureFormat::Rgba8Unorm),
    ("rgba8unorm-srgb", wgpu::TextureFormat::Rgba8UnormSrgb),
    ("bgra8unorm", wgpu::TextureFormat::Bgra8Unorm),
    ("bgra8unorm-srgb", wgpu::TextureFormat::Bgra8UnormSrgb),
    ("r8unorm", wgpu::TextureFormat::R8Unorm),
    ("rg8unorm", wgpu::TextureFormat::Rg8Unorm),
    ("rgba16float", wgpu::TextureFormat::Rgba16Float),
    ("depth24plus", wgpu::TextureFormat::Depth24Plus),
    ("depth24plus-stencil8", wgpu::TextureFormat::Depth24PlusStencil8),
    ("depth32float", wgpu::TextureFormat::Depth32Float),
];

// Opcodes of the command stream written by `NativeGpuDevice.createCommandEncoder`.
const OP_BEGIN_PASS: u32 = 1;
const OP_SET_PIPELINE: u32 = 2;
const OP_SET_BIND_GROUP: u32 = 3;
const OP_SET_VERTEX_BUFFER: u32 = 4;
const OP_SET_INDEX_BUFFER: u32 = 5;
const OP_SET_VIEWPORT: u32 = 6;
const OP_SET_SCISSOR: u32 = 7;
const OP_DRAW: u32 = 8;
const OP_DRAW_INDEXED: u32 = 9;
const OP_END_PASS: u32 = 10;
const OP_COPY_BUFFER: u32 = 11;

type Result<T> = std::result::Result<T, String>;

struct Texture {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
}

struct Gpu {
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    frame: Option<(wgpu::SurfaceTexture, wgpu::TextureView)>,
    /// `0xrrggbb` of the bars beside a game with a fixed aspect ratio.
    letterbox_color: u32,
    /// Made when the first bars are needed.
    letterbox_pipeline: Option<LetterboxPipeline>,
    /// Stands in for the surface while there are bars.
    letterbox: Option<Letterbox>,
    /// Whether the picture of the game is on the surface already, and what is drawn now goes over the whole window.
    is_over_window: bool,
    next_handle: u32,
    buffers: HashMap<u32, wgpu::Buffer>,
    textures: HashMap<u32, Texture>,
    samplers: HashMap<u32, wgpu::Sampler>,
    shaders: HashMap<u32, wgpu::ShaderModule>,
    layouts: HashMap<u32, wgpu::BindGroupLayout>,
    pipelines: HashMap<u32, wgpu::RenderPipeline>,
    bind_groups: HashMap<u32, wgpu::BindGroup>,
}

struct Runtime {
    window: WindowHost,
    /// What the game was last told about.
    reported_metrics: Option<WindowMetrics>,
    gpu: Gpu,
}

thread_local! {
    static RUNTIME: RefCell<Option<Runtime>> = const { RefCell::new(None) };
}

fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        return &[];
    }
    // SAFETY: Perry passes a live Uint8Array span that outlives the call.
    unsafe { slice::from_raw_parts(ptr, len) }
}

fn read_f64s(ptr: *const u8, len: usize) -> Vec<f64> {
    bytes(ptr, len).chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap_or([0; 8]))).collect()
}

fn bytes_mut<'a>(ptr: *mut u8, len: usize) -> &'a mut [u8] {
    if ptr.is_null() || len == 0 {
        return &mut [];
    }
    // SAFETY: Perry passes a live, writable Uint8Array span that outlives the call.
    unsafe { slice::from_raw_parts_mut(ptr, len) }
}

fn text(ptr: *const u8, len: usize) -> String {
    String::from_utf8_lossy(bytes(ptr, len)).into_owned()
}

fn write_f64s(out: &mut [u8], values: &[f64]) {
    for (chunk, value) in out.chunks_exact_mut(8).zip(values) {
        chunk.copy_from_slice(&value.to_le_bytes());
    }
}

fn json(ptr: *const u8, len: usize) -> Result<Value> {
    serde_json::from_slice(bytes(ptr, len)).map_err(|e| format!("invalid descriptor JSON: {e}"))
}

/// Runs `f` against the open runtime, logging failures. Returns `fallback` when no window is open.
fn with_runtime<T>(fallback: T, f: impl FnOnce(&mut Runtime) -> Result<T>) -> T {
    RUNTIME.with(|cell| {
        let mut slot = cell.borrow_mut();
        let Some(runtime) = slot.as_mut() else {
            eprintln!("[periberri-wgpu] called before periberri_window_open");
            return fallback;
        };
        f(runtime).unwrap_or_else(|err| {
            eprintln!("[periberri-wgpu] {err}");
            fallback
        })
    })
}

fn with_gpu<T>(fallback: T, f: impl FnOnce(&mut Gpu) -> Result<T>) -> T {
    with_runtime(fallback, |runtime| f(&mut runtime.gpu))
}

fn texture_format(name: &str) -> Result<wgpu::TextureFormat> {
    FORMATS
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, f)| *f)
        .ok_or_else(|| format!("unsupported texture format {name}"))
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn u32_of(v: &Value, key: &str) -> Option<u32> {
    v.get(key).and_then(Value::as_f64).map(|n| n as u32)
}

fn f32_of(v: &Value, key: &str) -> Option<f32> {
    v.get(key).and_then(Value::as_f64).map(|n| n as f32)
}

fn array_of<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn compare(name: Option<&str>, default: wgpu::CompareFunction) -> Result<wgpu::CompareFunction> {
    use wgpu::CompareFunction as C;
    Ok(match name {
        None => default,
        Some("never") => C::Never,
        Some("less") => C::Less,
        Some("equal") => C::Equal,
        Some("less-equal") => C::LessEqual,
        Some("greater") => C::Greater,
        Some("not-equal") => C::NotEqual,
        Some("greater-equal") => C::GreaterEqual,
        Some("always") => C::Always,
        Some(other) => return Err(format!("unknown compare function {other}")),
    })
}

fn stencil_op(name: Option<&str>) -> Result<wgpu::StencilOperation> {
    use wgpu::StencilOperation as S;
    Ok(match name {
        None | Some("keep") => S::Keep,
        Some("zero") => S::Zero,
        Some("replace") => S::Replace,
        Some("invert") => S::Invert,
        Some("increment-clamp") => S::IncrementClamp,
        Some("decrement-clamp") => S::DecrementClamp,
        Some("increment-wrap") => S::IncrementWrap,
        Some("decrement-wrap") => S::DecrementWrap,
        Some(other) => return Err(format!("unknown stencil operation {other}")),
    })
}

fn blend_factor(name: Option<&str>, default: wgpu::BlendFactor) -> Result<wgpu::BlendFactor> {
    use wgpu::BlendFactor as B;
    Ok(match name {
        None => default,
        Some("zero") => B::Zero,
        Some("one") => B::One,
        Some("src") => B::Src,
        Some("one-minus-src") => B::OneMinusSrc,
        Some("src-alpha") => B::SrcAlpha,
        Some("one-minus-src-alpha") => B::OneMinusSrcAlpha,
        Some("dst") => B::Dst,
        Some("one-minus-dst") => B::OneMinusDst,
        Some("dst-alpha") => B::DstAlpha,
        Some("one-minus-dst-alpha") => B::OneMinusDstAlpha,
        Some(other) => return Err(format!("unknown blend factor {other}")),
    })
}

fn blend_component(v: &Value) -> Result<wgpu::BlendComponent> {
    use wgpu::BlendOperation as O;
    Ok(wgpu::BlendComponent {
        src_factor: blend_factor(str_of(v, "srcFactor"), wgpu::BlendFactor::One)?,
        dst_factor: blend_factor(str_of(v, "dstFactor"), wgpu::BlendFactor::Zero)?,
        operation: match str_of(v, "operation") {
            None | Some("add") => O::Add,
            Some("subtract") => O::Subtract,
            Some("reverse-subtract") => O::ReverseSubtract,
            Some("min") => O::Min,
            Some("max") => O::Max,
            Some(other) => return Err(format!("unknown blend operation {other}")),
        },
    })
}

fn vertex_format(name: &str) -> Result<wgpu::VertexFormat> {
    use wgpu::VertexFormat as V;
    Ok(match name {
        "float32" => V::Float32,
        "float32x2" => V::Float32x2,
        "float32x3" => V::Float32x3,
        "float32x4" => V::Float32x4,
        "uint32" => V::Uint32,
        "uint32x2" => V::Uint32x2,
        "uint32x3" => V::Uint32x3,
        "uint32x4" => V::Uint32x4,
        "sint32" => V::Sint32,
        "unorm8x4" => V::Unorm8x4,
        other => return Err(format!("unsupported vertex format {other}")),
    })
}

fn filter(name: Option<&str>) -> wgpu::FilterMode {
    if name == Some("nearest") { wgpu::FilterMode::Nearest } else { wgpu::FilterMode::Linear }
}

fn address_mode(name: Option<&str>) -> wgpu::AddressMode {
    match name {
        Some("repeat") => wgpu::AddressMode::Repeat,
        Some("mirror-repeat") => wgpu::AddressMode::MirrorRepeat,
        _ => wgpu::AddressMode::ClampToEdge,
    }
}

impl Gpu {
    fn alloc(&mut self) -> u32 {
        self.next_handle += 1;
        self.next_handle
    }

    fn view(&self, handle: u32) -> Result<&wgpu::TextureView> {
        if handle == SWAPCHAIN {
            let (_, surface_view) = self.frame.as_ref().ok_or("no surface texture acquired")?;
            let letterbox = self.letterbox.as_ref().filter(|_| !self.is_over_window);
            return Ok(letterbox.map_or(surface_view, |letterbox| &letterbox.game_view));
        }
        self.textures.get(&handle).map(|t| &t.view).ok_or_else(|| format!("unknown texture {handle}"))
    }

    fn buffer(&self, handle: u32) -> Result<&wgpu::Buffer> {
        self.buffers.get(&handle).ok_or_else(|| format!("unknown buffer {handle}"))
    }

    fn layout(&self, handle: u32) -> Result<&wgpu::BindGroupLayout> {
        self.layouts.get(&handle).ok_or_else(|| format!("unknown bind group layout {handle}"))
    }

    fn create_pipeline(&self, desc: &Value) -> Result<wgpu::RenderPipeline> {
        let shader_handle = u32_of(desc, "shader").ok_or("pipeline has no shader")?;
        let module = self.shaders.get(&shader_handle).ok_or_else(|| format!("unknown shader {shader_handle}"))?;

        let explicit_layouts = desc.get("bindGroupLayouts").and_then(Value::as_array);
        let pipeline_layout = match explicit_layouts {
            Some(handles) => {
                let layouts = handles
                    .iter()
                    .map(|h| self.layout(h.as_f64().unwrap_or(0.0) as u32).map(Some))
                    .collect::<Result<Vec<_>>>()?;
                Some(self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                    label: None,
                    bind_group_layouts: &layouts,
                    immediate_size: 0,
                }))
            }
            None => None,
        };

        let mut attribute_lists = Vec::new();
        for vb in array_of(desc, "vertexBuffers") {
            let attributes = array_of(vb, "attributes")
                .iter()
                .map(|a| {
                    Ok(wgpu::VertexAttribute {
                        format: vertex_format(str_of(a, "format").unwrap_or(""))?,
                        offset: u64::from(u32_of(a, "offset").unwrap_or(0)),
                        shader_location: u32_of(a, "shaderLocation").unwrap_or(0),
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            attribute_lists.push(attributes);
        }
        let vertex_buffers: Vec<Option<wgpu::VertexBufferLayout>> = array_of(desc, "vertexBuffers")
            .iter()
            .zip(&attribute_lists)
            .map(|(vb, attributes)| {
                Some(wgpu::VertexBufferLayout {
                array_stride: u64::from(u32_of(vb, "arrayStride").unwrap_or(0)),
                step_mode: if str_of(vb, "stepMode") == Some("instance") {
                    wgpu::VertexStepMode::Instance
                } else {
                    wgpu::VertexStepMode::Vertex
                },
                    attributes,
                })
            })
            .collect();

        let color_format = match str_of(desc, "colorFormat") {
            Some(name) => texture_format(name)?,
            None => self.config.format,
        };
        let blend = match desc.get("blend") {
            Some(b) if !b.is_null() => Some(wgpu::BlendState {
                color: blend_component(b.get("color").unwrap_or(&Value::Null))?,
                alpha: blend_component(b.get("alpha").unwrap_or(&Value::Null))?,
            }),
            _ => None,
        };
        let targets = [Some(wgpu::ColorTargetState {
            format: color_format,
            blend,
            write_mask: wgpu::ColorWrites::from_bits_truncate(u32_of(desc, "colorWriteMask").unwrap_or(0xf)),
        })];

        let depth_stencil = match str_of(desc, "depthFormat") {
            Some(name) => {
                let face = match desc.get("stencil") {
                    Some(s) if !s.is_null() => wgpu::StencilFaceState {
                        compare: compare(str_of(s, "compare"), wgpu::CompareFunction::Always)?,
                        fail_op: stencil_op(str_of(s, "failOp"))?,
                        depth_fail_op: stencil_op(str_of(s, "depthFailOp"))?,
                        pass_op: stencil_op(str_of(s, "passOp"))?,
                    },
                    _ => wgpu::StencilFaceState::IGNORE,
                };
                Some(wgpu::DepthStencilState {
                    format: texture_format(name)?,
                    depth_write_enabled: Some(desc.get("depthWriteEnabled").and_then(Value::as_bool).unwrap_or(true)),
                    depth_compare: Some(compare(str_of(desc, "depthCompare"), wgpu::CompareFunction::Less)?),
                    stencil: wgpu::StencilState { front: face, back: face, read_mask: !0, write_mask: !0 },
                    bias: wgpu::DepthBiasState {
                        constant: desc.get("depthBias").and_then(Value::as_f64).unwrap_or(0.0) as i32,
                        slope_scale: f32_of(desc, "depthBiasSlopeScale").unwrap_or(0.0),
                        clamp: 0.0,
                    },
                })
            }
            None => None,
        };

        let topology = match str_of(desc, "topology") {
            None | Some("triangle-list") => wgpu::PrimitiveTopology::TriangleList,
            Some("triangle-strip") => wgpu::PrimitiveTopology::TriangleStrip,
            Some("line-list") => wgpu::PrimitiveTopology::LineList,
            Some("point-list") => wgpu::PrimitiveTopology::PointList,
            Some(other) => return Err(format!("unknown topology {other}")),
        };
        let cull_mode = match str_of(desc, "cullMode") {
            Some("front") => Some(wgpu::Face::Front),
            Some("back") => Some(wgpu::Face::Back),
            _ => None,
        };

        Ok(self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: str_of(desc, "label"),
            layout: pipeline_layout.as_ref(),
            vertex: wgpu::VertexState {
                module,
                entry_point: Some(str_of(desc, "vertexEntryPoint").unwrap_or("vs_main")),
                compilation_options: Default::default(),
                buffers: &vertex_buffers,
            },
            fragment: Some(wgpu::FragmentState {
                module,
                entry_point: Some(str_of(desc, "fragmentEntryPoint").unwrap_or("fs_main")),
                compilation_options: Default::default(),
                targets: &targets,
            }),
            primitive: wgpu::PrimitiveState { topology, cull_mode, ..Default::default() },
            depth_stencil,
            multisample: wgpu::MultisampleState { count: u32_of(desc, "sampleCount").unwrap_or(1), ..Default::default() },
            multiview_mask: None,
            cache: None,
        }))
    }

    fn create_bind_group(&self, desc: &Value) -> Result<wgpu::BindGroup> {
        let inferred;
        let layout = match u32_of(desc, "layout") {
            Some(handle) => self.layout(handle)?,
            None => {
                let handle = u32_of(desc, "pipeline").ok_or("bind group has neither layout nor pipeline")?;
                let pipeline = self.pipelines.get(&handle).ok_or_else(|| format!("unknown pipeline {handle}"))?;
                inferred = pipeline.get_bind_group_layout(u32_of(desc, "groupIndex").unwrap_or(0));
                &inferred
            }
        };
        let entries = array_of(desc, "entries")
            .iter()
            .map(|entry| {
                let binding = u32_of(entry, "binding").unwrap_or(0);
                let res = entry.get("resource").unwrap_or(&Value::Null);
                let resource = match str_of(res, "type") {
                    Some("buffer") => wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                        buffer: self.buffer(u32_of(res, "buffer").unwrap_or(0))?,
                        offset: res.get("offset").and_then(Value::as_f64).unwrap_or(0.0) as u64,
                        size: res.get("size").and_then(Value::as_f64).and_then(|s| NonZeroU64::new(s as u64)),
                    }),
                    Some("texture") => wgpu::BindingResource::TextureView(self.view(u32_of(res, "texture").unwrap_or(0))?),
                    Some("sampler") => {
                        let handle = u32_of(res, "sampler").unwrap_or(0);
                        wgpu::BindingResource::Sampler(self.samplers.get(&handle).ok_or_else(|| format!("unknown sampler {handle}"))?)
                    }
                    other => return Err(format!("unknown bind group resource {other:?}")),
                };
                Ok(wgpu::BindGroupEntry { binding, resource })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(self.device.create_bind_group(&wgpu::BindGroupDescriptor { label: str_of(desc, "label"), layout, entries: &entries }))
    }

    fn submit(&self, stream: &[f64]) -> Result<()> {
        let mut r = Reader { stream, at: 0 };
        let mut encoder = self.device.create_command_encoder(&Default::default());
        while !r.done() {
            match r.u32()? {
                OP_BEGIN_PASS => self.encode_pass(&mut encoder, &mut r)?,
                OP_COPY_BUFFER => {
                    let src = self.buffer(r.u32()?)?;
                    let src_offset = r.u64()?;
                    let dst = self.buffer(r.u32()?)?;
                    let dst_offset = r.u64()?;
                    let size = r.u64()?;
                    encoder.copy_buffer_to_buffer(src, src_offset, dst, dst_offset, size);
                }
                op => return Err(format!("unexpected command {op} outside a render pass")),
            }
        }
        self.queue.submit([encoder.finish()]);
        Ok(())
    }

    fn encode_pass(&self, encoder: &mut wgpu::CommandEncoder, r: &mut Reader) -> Result<()> {
        let color_count = r.u32()?;
        let mut colors = Vec::new();
        for _ in 0..color_count {
            let view = self.view(r.u32()?)?;
            let clear = r.u32()? == 1;
            let store = r.u32()? == 1;
            let color = wgpu::Color { r: r.f64()?, g: r.f64()?, b: r.f64()?, a: r.f64()? };
            let resolve = r.u32()?;
            colors.push(Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: if resolve == 0 { None } else { Some(self.view(resolve)?) },
                ops: wgpu::Operations {
                    load: if clear { wgpu::LoadOp::Clear(color) } else { wgpu::LoadOp::Load },
                    store: if store { wgpu::StoreOp::Store } else { wgpu::StoreOp::Discard },
                },
            }));
        }
        let depth = if r.u32()? == 1 {
            let handle = r.u32()?;
            let texture = self.textures.get(&handle).ok_or_else(|| format!("unknown depth texture {handle}"))?;
            let depth_clear = r.u32()? == 1;
            let depth_store = r.u32()? == 1;
            let depth_value = r.f64()? as f32;
            let stencil_clear = r.u32()? == 1;
            let stencil_store = r.u32()? == 1;
            let stencil_value = r.u32()?;
            let format = texture.texture.format();
            Some(wgpu::RenderPassDepthStencilAttachment {
                view: &texture.view,
                depth_ops: format.has_depth_aspect().then_some(wgpu::Operations {
                    load: if depth_clear { wgpu::LoadOp::Clear(depth_value) } else { wgpu::LoadOp::Load },
                    store: if depth_store { wgpu::StoreOp::Store } else { wgpu::StoreOp::Discard },
                }),
                stencil_ops: format.has_stencil_aspect().then_some(wgpu::Operations {
                    load: if stencil_clear { wgpu::LoadOp::Clear(stencil_value) } else { wgpu::LoadOp::Load },
                    store: if stencil_store { wgpu::StoreOp::Store } else { wgpu::StoreOp::Discard },
                }),
            })
        } else {
            None
        };

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            color_attachments: &colors,
            depth_stencil_attachment: depth,
            ..Default::default()
        });
        loop {
            match r.u32()? {
                OP_END_PASS => return Ok(()),
                OP_SET_PIPELINE => {
                    let handle = r.u32()?;
                    pass.set_pipeline(self.pipelines.get(&handle).ok_or_else(|| format!("unknown pipeline {handle}"))?);
                }
                OP_SET_BIND_GROUP => {
                    let index = r.u32()?;
                    let handle = r.u32()?;
                    let count = r.u32()?;
                    let offsets = (0..count).map(|_| r.u32()).collect::<Result<Vec<_>>>()?;
                    let group = self.bind_groups.get(&handle).ok_or_else(|| format!("unknown bind group {handle}"))?;
                    pass.set_bind_group(index, group, &offsets);
                }
                OP_SET_VERTEX_BUFFER => {
                    let slot = r.u32()?;
                    let buffer = self.buffer(r.u32()?)?;
                    pass.set_vertex_buffer(slot, buffer.slice(r.u64()?..));
                }
                OP_SET_INDEX_BUFFER => {
                    let buffer = self.buffer(r.u32()?)?;
                    let format = if r.u32()? == 1 { wgpu::IndexFormat::Uint32 } else { wgpu::IndexFormat::Uint16 };
                    pass.set_index_buffer(buffer.slice(r.u64()?..), format);
                }
                OP_SET_VIEWPORT => {
                    let v = [r.f64()?, r.f64()?, r.f64()?, r.f64()?, r.f64()?, r.f64()?].map(|n| n as f32);
                    pass.set_viewport(v[0], v[1], v[2], v[3], v[4], v[5]);
                }
                OP_SET_SCISSOR => pass.set_scissor_rect(r.u32()?, r.u32()?, r.u32()?, r.u32()?),
                OP_DRAW => {
                    let (count, instances, first, first_instance) = (r.u32()?, r.u32()?, r.u32()?, r.u32()?);
                    pass.draw(first..first + count, first_instance..first_instance + instances);
                }
                OP_DRAW_INDEXED => {
                    let (count, instances, first) = (r.u32()?, r.u32()?, r.u32()?);
                    let base_vertex = r.f64()? as i32;
                    let first_instance = r.u32()?;
                    pass.draw_indexed(first..first + count, base_vertex, first_instance..first_instance + instances);
                }
                op => return Err(format!("unexpected command {op} inside a render pass")),
            }
        }
    }

    /// Lets the game draw at `width` x `height`: on the surface itself, or on a texture when `window` needs bars.
    fn configure(&mut self, width: u32, height: u32, window: WindowMetrics) {
        self.frame = None;
        self.is_over_window = false;
        let (width, height) = (width.max(1), height.max(1));
        let has_bars = window.has_bars();
        (self.config.width, self.config.height) =
            if has_bars { (window.width.max(1), window.height.max(1)) } else { (width, height) };
        self.surface.configure(&self.device, &self.config);
        self.letterbox = has_bars.then(|| {
            let pipeline = self
                .letterbox_pipeline
                .get_or_insert_with(|| LetterboxPipeline::new(&self.device, self.config.format, self.letterbox_color));
            Letterbox::new(&self.device, pipeline, width, height, window.content)
        });
    }
}

struct Reader<'a> {
    stream: &'a [f64],
    at: usize,
}

impl Reader<'_> {
    fn done(&self) -> bool {
        self.at >= self.stream.len()
    }

    fn f64(&mut self) -> Result<f64> {
        let value = *self.stream.get(self.at).ok_or("command stream ended early")?;
        self.at += 1;
        Ok(value)
    }

    fn u32(&mut self) -> Result<u32> {
        Ok(self.f64()? as u32)
    }

    fn u64(&mut self) -> Result<u64> {
        Ok(self.f64()? as u64)
    }
}

fn open(
    width: u32,
    height: u32,
    aspect_ratio: Option<f64>,
    letterbox_color: u32,
    title_bar_inset: f64,
    title: String,
) -> Result<Runtime> {
    let window = WindowHost::open(width, height, aspect_ratio, title_bar_inset, title)?;

    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let surface = window.create_surface(&instance)?;
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
        power_preference: wgpu::PowerPreference::HighPerformance,
        compatible_surface: Some(&surface),
        ..Default::default()
    }))
    .map_err(|e| format!("adapter: {e}"))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        // The simulator of iOS offers a little less than the defaults of WebGPU.
        required_limits: wgpu::Limits::default().or_worse_values_from(&adapter.limits()),
        ..Default::default()
    }))
        .map_err(|e| format!("device: {e}"))?;
    // Matches WebGpuDevice, which reports validation errors instead of drawing nothing silently.
    device.on_uncaptured_error(Arc::new(|error: wgpu::Error| eprintln!("[periberri-wgpu] {error}")));

    let caps = surface.get_capabilities(&adapter);
    // A non-sRGB format keeps colors identical to the browser canvas, which is not sRGB either.
    let format = [wgpu::TextureFormat::Bgra8Unorm, wgpu::TextureFormat::Rgba8Unorm]
        .into_iter()
        .find(|f| caps.formats.contains(f))
        .or_else(|| caps.formats.first().copied())
        .ok_or("surface reports no formats")?;
    let metrics = window.metrics();
    let mut config = surface
        .get_default_config(&adapter, metrics.width.max(1), metrics.height.max(1))
        .ok_or("surface is not supported by the adapter")?;
    config.format = format;
    config.present_mode = wgpu::PresentMode::Fifo;
    // The title bar blurs what is under it.
    config.usage |= wgpu::TextureUsages::COPY_SRC & caps.usages;
    let mut gpu = Gpu {
        surface,
        device,
        queue,
        config,
        frame: None,
        letterbox_color,
        letterbox_pipeline: None,
        letterbox: None,
        is_over_window: false,
        next_handle: SWAPCHAIN,
        buffers: HashMap::new(),
        textures: HashMap::new(),
        samplers: HashMap::new(),
        shaders: HashMap::new(),
        layouts: HashMap::new(),
        pipelines: HashMap::new(),
        bind_groups: HashMap::new(),
    };
    gpu.configure(metrics.content.width, metrics.content.height, metrics);

    Ok(Runtime { window, reported_metrics: None, gpu })
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

/// Opens the window and the GPU device. Returns 1 on success.
/// The game keeps `aspect_ratio`, which is width over height, with bars of `letterbox_color` as `0xrrggbb` beside it.
/// It fills the window when `aspect_ratio` is 0, and always on iOS. The system draws no title bar. The top
/// `title_bar_inset` layout units of the window are kept free for the one that the game draws.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_open(
    width: u32,
    height: u32,
    aspect_ratio: f64,
    letterbox_color: u32,
    title_bar_inset: f64,
    title: *const u8,
    title_len: usize,
) -> u32 {
    let title = text(title, title_len);
    let aspect_ratio = (aspect_ratio > 0.0).then_some(aspect_ratio);
    RUNTIME.with(|cell| match open(width, height, aspect_ratio, letterbox_color, title_bar_inset, title) {
        Ok(runtime) => {
            *cell.borrow_mut() = Some(runtime);
            1
        }
        Err(err) => {
            eprintln!("[periberri-wgpu] {err}");
            0
        }
    })
}

/// Processes window events, waiting up to `wait_ms` for one. Bit 0: still open. Bit 1: resized.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_pump(wait_ms: f64) -> u32 {
    with_runtime(0, |rt| {
        let open = rt.window.pump(Duration::from_secs_f64(wait_ms.max(0.0) / 1000.0));
        // Compared here instead of taken from resize events, because winit drops events that
        // macOS delivers outside `pump_app_events`, as it does for `set_fullscreen`.
        let metrics = Some(rt.window.metrics());
        let resized = metrics != rt.reported_metrics;
        rt.reported_metrics = metrics;
        Ok(u32::from(open) | (u32::from(resized) << 1))
    })
}

/// Writes `[logicalWidth, logicalHeight, devicePixelRatio, pixelWidth, pixelHeight]` as f64, without the bars.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_metrics(out: *mut u8, out_len: usize) {
    with_runtime((), |rt| {
        let WindowMetrics { scale, content, .. } = rt.window.metrics();
        let (width, height) = (f64::from(content.width), f64::from(content.height));
        let values = [width / scale, height / scale, scale, width, height];
        write_f64s(bytes_mut(out, out_len), &values);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_set_title(title: *const u8, title_len: usize) {
    let title = text(title, title_len);
    with_runtime((), |rt| {
        rt.window.set_title(&title);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_set_fullscreen(fullscreen: u32) {
    with_runtime((), |rt| {
        rt.window.set_fullscreen(fullscreen != 0);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_is_fullscreen() -> u32 {
    with_runtime(0, |rt| Ok(u32::from(rt.window.is_fullscreen())))
}

/// Tells where the title bar is that the game draws, as the f64 values `[height, left and right edge of minimize, of
/// maximize, of close]`. Its buttons work and it moves the window while it is shown.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_set_title_bar(is_shown: u32, area: *const u8, area_len: usize) {
    let area = read_f64s(area, area_len);
    with_runtime((), |rt| {
        let [height, x0, x1, x2, x3, x4, x5] = area[..] else { return Err("a title bar takes 7 values".into()) };
        rt.window.set_title_bar(is_shown != 0, height, [(x0, x1), (x2, x3), (x4, x5)]);
        Ok(())
    });
}

/// Writes `[logicalWidth, logicalHeight, hovered, maximized, fullscreen, systemHeight]` of the whole window as f64. `hovered` is 0
/// for nothing, 1 for minimize, 2 for maximize and 3 for close. `systemHeight` is the height
/// of the title bar where the system draws a part of it, or 0.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_title_bar(out: *mut u8, out_len: usize) {
    with_runtime((), |rt| {
        let WindowMetrics { width, height, scale, .. } = rt.window.metrics();
        let state = rt.window.title_bar_state();
        let hovered = match state.hovered {
            None => 0.0,
            Some(WindowButton::Minimize) => 1.0,
            Some(WindowButton::Maximize) => 2.0,
            Some(WindowButton::Close) => 3.0,
        };
        let flag = |value: bool| f64::from(u8::from(value));
        let values = [
            f64::from(width) / scale,
            f64::from(height) / scale,
            hovered,
            flag(state.is_maximized),
            flag(state.is_fullscreen),
            state.system_height.unwrap_or(0.0),
        ];
        write_f64s(bytes_mut(out, out_len), &values);
        Ok(())
    });
}

/// Closes the window and releases every GPU resource.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_window_close() {
    RUNTIME.with(|cell| drop(cell.borrow_mut().take()));
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/// Writes `[mouseX, mouseY, deltaX, deltaY, wheelX, wheelY, buttonBits, pointerLocked]` as f64
/// and resets the deltas, which accumulate between calls.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_input_snapshot(out: *mut u8, out_len: usize) {
    with_runtime((), |rt| {
        let WindowMetrics { scale, content, .. } = rt.window.metrics();
        let input = rt.window.input();
        let (mouse_x, mouse_y) = content.to_inside(input.mouse, scale);
        let delta = std::mem::take(&mut input.delta);
        let wheel = std::mem::take(&mut input.wheel);
        let values = [
            mouse_x,
            mouse_y,
            delta.0,
            delta.1,
            wheel.0,
            wheel.1,
            f64::from(input.buttons),
            f64::from(u8::from(input.pointer_locked)),
        ];
        write_f64s(bytes_mut(out, out_len), &values);
        Ok(())
    });
}

/// Writes the pressed key codes joined by commas and returns the byte length, or the
/// required length when `out` is too small.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_input_keys(out: *mut u8, out_len: usize) -> u32 {
    with_runtime(0, |rt| {
        let joined = rt.window.input().keys.iter().map(String::as_str).collect::<Vec<_>>().join(",");
        let out = bytes_mut(out, out_len);
        if joined.len() <= out.len() {
            out[..joined.len()].copy_from_slice(joined.as_bytes());
        }
        Ok(joined.len() as u32)
    })
}

/// Writes the presses and releases since the last call, encoded by `encode_frame_input_events`, and
/// returns the byte length. When `out` is too small it returns the required length and keeps the events.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_input_events(out: *mut u8, out_len: usize) -> u32 {
    with_runtime(0, |rt| {
        let encoded = encode_frame_input_events(&rt.window.input().events);
        let out = bytes_mut(out, out_len);
        if encoded.len() <= out.len() {
            out[..encoded.len()].copy_from_slice(encoded.as_bytes());
            rt.window.input().events.clear();
        }
        Ok(encoded.len() as u32)
    })
}

/// Writes `[id, x, y, pressure]` as f64 for each finger on the screen, as many as fit, and returns how many there are.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_input_touches(out: *mut u8, out_len: usize) -> u32 {
    with_runtime(0, |rt| {
        let touches = &rt.window.input().touches;
        let values: Vec<f64> = touches.iter().flat_map(|t| [f64::from(t.id), t.x, t.y, t.pressure]).collect();
        write_f64s(bytes_mut(out, out_len), &values);
        Ok(touches.len() as u32)
    })
}

/// Opens a text field whose caret is at `(x, y)` of the game. `kind` is 1 for text, 2 for a number and 0 to close it.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_input_set_text_input(kind: u32, x: f64, y: f64, width: f64, height: f64) {
    with_runtime((), |rt| {
        let field = match kind {
            1 => TextField::Text,
            2 => TextField::Number,
            _ => TextField::None,
        };
        rt.window.set_text_input(field, (x, y), (width, height));
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_input_set_pointer_lock(locked: u32) {
    with_runtime((), |rt| {
        rt.window.set_pointer_lock(locked != 0)
    });
}

// ---------------------------------------------------------------------------
// GPU
// ---------------------------------------------------------------------------

/// Index of the surface format in `FORMATS`.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_preferred_format() -> u32 {
    with_gpu(0, |gpu| {
        FORMATS
            .iter()
            .position(|(_, f)| *f == gpu.config.format)
            .map(|i| i as u32)
            .ok_or_else(|| format!("surface format {:?} has no PeriBerri name", gpu.config.format))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_buffer(size: f64, usage: u32) -> u32 {
    with_gpu(0, |gpu| {
        let buffer = gpu.device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: size as u64,
            usage: wgpu::BufferUsages::from_bits_truncate(usage),
            mapped_at_creation: false,
        });
        let handle = gpu.alloc();
        gpu.buffers.insert(handle, buffer);
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_write_buffer(handle: u32, offset: f64, data: *const u8, data_len: usize) {
    with_gpu((), |gpu| {
        gpu.queue.write_buffer(gpu.buffer(handle)?, offset as u64, bytes(data, data_len));
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_destroy_buffer(handle: u32) {
    with_gpu((), |gpu| {
        if let Some(buffer) = gpu.buffers.remove(&handle) {
            buffer.destroy();
        }
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_texture(desc: *const u8, desc_len: usize) -> u32 {
    with_gpu(0, |gpu| {
        let desc = json(desc, desc_len)?;
        let texture = gpu.device.create_texture(&wgpu::TextureDescriptor {
            label: str_of(&desc, "label"),
            size: wgpu::Extent3d {
                width: u32_of(&desc, "width").unwrap_or(1).max(1),
                height: u32_of(&desc, "height").unwrap_or(1).max(1),
                depth_or_array_layers: u32_of(&desc, "depthOrArrayLayers").unwrap_or(1),
            },
            mip_level_count: u32_of(&desc, "mipLevelCount").unwrap_or(1),
            sample_count: u32_of(&desc, "sampleCount").unwrap_or(1),
            dimension: wgpu::TextureDimension::D2,
            format: texture_format(str_of(&desc, "format").unwrap_or(""))?,
            usage: wgpu::TextureUsages::from_bits_truncate(u32_of(&desc, "usage").unwrap_or(0)),
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        let handle = gpu.alloc();
        gpu.textures.insert(handle, Texture { texture, view });
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_write_texture(
    handle: u32,
    data: *const u8,
    data_len: usize,
    width: u32,
    height: u32,
    bytes_per_row: u32,
    mip_level: u32,
) {
    with_gpu((), |gpu| {
        let texture = gpu.textures.get(&handle).ok_or_else(|| format!("unknown texture {handle}"))?;
        gpu.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture.texture,
                mip_level,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytes(data, data_len),
            wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(bytes_per_row), rows_per_image: Some(height) },
            wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
        );
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_destroy_texture(handle: u32) {
    with_gpu((), |gpu| {
        if let Some(texture) = gpu.textures.remove(&handle) {
            texture.texture.destroy();
        }
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_sampler(desc: *const u8, desc_len: usize) -> u32 {
    with_gpu(0, |gpu| {
        let desc = json(desc, desc_len)?;
        let sampler = gpu.device.create_sampler(&wgpu::SamplerDescriptor {
            label: str_of(&desc, "label"),
            address_mode_u: address_mode(str_of(&desc, "addressModeU")),
            address_mode_v: address_mode(str_of(&desc, "addressModeV")),
            mag_filter: filter(str_of(&desc, "magFilter")),
            min_filter: filter(str_of(&desc, "minFilter")),
            mipmap_filter: if str_of(&desc, "mipmapFilter") == Some("nearest") {
                wgpu::MipmapFilterMode::Nearest
            } else {
                wgpu::MipmapFilterMode::Linear
            },
            ..Default::default()
        });
        let handle = gpu.alloc();
        gpu.samplers.insert(handle, sampler);
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_destroy_sampler(handle: u32) {
    with_gpu((), |gpu| {
        gpu.samplers.remove(&handle);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_shader(code: *const u8, code_len: usize) -> u32 {
    let code = text(code, code_len);
    with_gpu(0, |gpu| {
        let module = gpu.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: None,
            source: wgpu::ShaderSource::Wgsl(code.into()),
        });
        let handle = gpu.alloc();
        gpu.shaders.insert(handle, module);
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_bind_group_layout(desc: *const u8, desc_len: usize) -> u32 {
    with_gpu(0, |gpu| {
        let desc = json(desc, desc_len)?;
        let entries = array_of(&desc, "entries")
            .iter()
            .map(|entry| {
                let has_dynamic_offset = entry.get("hasDynamicOffset").and_then(Value::as_bool).unwrap_or(false);
                let ty = match str_of(entry, "type") {
                    Some("uniform") => wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset,
                        min_binding_size: None,
                    },
                    Some("read-only-storage") => wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset,
                        min_binding_size: None,
                    },
                    Some("texture") => wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    Some("sampler") => wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    other => return Err(format!("unknown bind group layout entry type {other:?}")),
                };
                Ok(wgpu::BindGroupLayoutEntry {
                    binding: u32_of(entry, "binding").unwrap_or(0),
                    visibility: wgpu::ShaderStages::from_bits_truncate(u32_of(entry, "visibility").unwrap_or(0)),
                    ty,
                    count: None,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let layout = gpu.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: str_of(&desc, "label"),
            entries: &entries,
        });
        let handle = gpu.alloc();
        gpu.layouts.insert(handle, layout);
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_pipeline(desc: *const u8, desc_len: usize) -> u32 {
    with_gpu(0, |gpu| {
        let pipeline = gpu.create_pipeline(&json(desc, desc_len)?)?;
        let handle = gpu.alloc();
        gpu.pipelines.insert(handle, pipeline);
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_create_bind_group(desc: *const u8, desc_len: usize) -> u32 {
    with_gpu(0, |gpu| {
        let group = gpu.create_bind_group(&json(desc, desc_len)?)?;
        let handle = gpu.alloc();
        gpu.bind_groups.insert(handle, group);
        Ok(handle)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_destroy_bind_group(handle: u32) {
    with_gpu((), |gpu| {
        gpu.bind_groups.remove(&handle);
        Ok(())
    });
}

/// Acquires the surface texture for this frame if it is not held yet. Returns 1 when one is held.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_acquire() -> u32 {
    with_gpu(0, |gpu| {
        if gpu.frame.is_some() {
            return Ok(1);
        }
        let texture = match gpu.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(t) | wgpu::CurrentSurfaceTexture::Suboptimal(t) => t,
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                gpu.surface.configure(&gpu.device, &gpu.config);
                return Ok(0);
            }
            _ => return Ok(0),
        };
        let view = texture.texture.create_view(&Default::default());
        gpu.frame = Some((texture, view));
        Ok(1)
    })
}

/// Executes a command stream of little-endian f64 values. Returns 1 on success.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_submit(stream: *const u8, stream_len: usize) -> u32 {
    let stream = read_f64s(stream, stream_len);
    with_gpu(0, |gpu| gpu.submit(&stream).map(|()| 1))
}

/// Ends the picture of the game. What is drawn to the surface until it is presented goes over the whole window, bars
/// included. `backdrop` is a texture as large as the window, which gets a copy of it as it is now. Returns 0 when the
/// game drew nothing in this frame.
#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_draw_over_window(backdrop: u32) -> u32 {
    with_gpu(0, |gpu| {
        let Some((surface, surface_view)) = &gpu.frame else { return Ok(0) };
        let target = &gpu.textures.get(&backdrop).ok_or_else(|| format!("unknown texture {backdrop}"))?.texture;
        let mut encoder = gpu.device.create_command_encoder(&Default::default());
        if let (Some(letterbox), Some(pipeline)) = (&gpu.letterbox, &gpu.letterbox_pipeline) {
            letterbox.draw(pipeline, &mut encoder, surface_view);
        }
        if gpu.config.usage.contains(wgpu::TextureUsages::COPY_SRC) {
            let size = wgpu::Extent3d {
                width: surface.texture.width().min(target.width()),
                height: surface.texture.height().min(target.height()),
                depth_or_array_layers: 1,
            };
            encoder.copy_texture_to_texture(surface.texture.as_image_copy(), target.as_image_copy(), size);
        }
        gpu.queue.submit([encoder.finish()]);
        gpu.is_over_window = true;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_present() {
    with_gpu((), |gpu| {
        let Some((texture, surface_view)) = gpu.frame.take() else { return Ok(()) };
        if !std::mem::take(&mut gpu.is_over_window)
            && let (Some(letterbox), Some(pipeline)) = (&gpu.letterbox, &gpu.letterbox_pipeline)
        {
            let mut encoder = gpu.device.create_command_encoder(&Default::default());
            letterbox.draw(pipeline, &mut encoder, &surface_view);
            gpu.queue.submit([encoder.finish()]);
        }
        gpu.queue.present(texture);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn periberri_gpu_resize(width: u32, height: u32) {
    with_runtime((), |rt| {
        rt.gpu.configure(width, height, rt.window.metrics());
        Ok(())
    });
}
