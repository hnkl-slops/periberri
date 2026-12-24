//! WebGPU handle registry, resource descriptors, and command encoder batching.

use std::collections::HashMap;

use crate::WgpuError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(transparent)]
pub struct BufferHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(transparent)]
pub struct TextureHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(transparent)]
pub struct ShaderModuleHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(transparent)]
pub struct RenderPipelineHandle(pub u32);

/// Bitflags matching WebGPU `GPUBufferUsage`.
pub mod buffer_usage {
    pub const MAP_READ: u32 = 0x0001;
    pub const MAP_WRITE: u32 = 0x0002;
    pub const COPY_SRC: u32 = 0x0004;
    pub const COPY_DST: u32 = 0x0008;
    pub const INDEX: u32 = 0x0010;
    pub const VERTEX: u32 = 0x0020;
    pub const UNIFORM: u32 = 0x0040;
    pub const STORAGE: u32 = 0x0080;
    pub const INDIRECT: u32 = 0x0100;
}

/// Bitflags matching WebGPU `GPUTextureUsage`.
pub mod texture_usage {
    pub const COPY_SRC: u32 = 0x01;
    pub const COPY_DST: u32 = 0x02;
    pub const TEXTURE_BINDING: u32 = 0x04;
    pub const STORAGE_BINDING: u32 = 0x08;
    pub const RENDER_ATTACHMENT: u32 = 0x10;
}

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextureFormat {
    Rgba8Unorm = 0,
    Rgba8UnormSrgb = 1,
    Bgra8Unorm = 2,
    Bgra8UnormSrgb = 3,
    R8Unorm = 4,
    Depth24Plus = 5,
    Depth32Float = 6,
}

impl TextureFormat {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Rgba8Unorm),
            1 => Some(Self::Rgba8UnormSrgb),
            2 => Some(Self::Bgra8Unorm),
            3 => Some(Self::Bgra8UnormSrgb),
            4 => Some(Self::R8Unorm),
            5 => Some(Self::Depth24Plus),
            6 => Some(Self::Depth32Float),
            _ => None,
        }
    }

    pub fn bytes_per_pixel(self) -> usize {
        match self {
            Self::R8Unorm => 1,
            Self::Rgba8Unorm
            | Self::Rgba8UnormSrgb
            | Self::Bgra8Unorm
            | Self::Bgra8UnormSrgb
            | Self::Depth24Plus
            | Self::Depth32Float => 4,
        }
    }
}

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimitiveTopology {
    TriangleList = 0,
    TriangleStrip = 1,
    LineList = 2,
    PointList = 3,
}

impl PrimitiveTopology {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::TriangleList),
            1 => Some(Self::TriangleStrip),
            2 => Some(Self::LineList),
            3 => Some(Self::PointList),
            _ => None,
        }
    }
}

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlendMode {
    Opaque = 0,
    Alpha = 1,
    Additive = 2,
    Multiplicative = 3,
}

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexFormat {
    Uint16 = 0,
    Uint32 = 1,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LoadOp {
    Load,
    Clear([f32; 4]),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreOp {
    Store,
    Discard,
}

#[derive(Debug, Clone)]
pub struct BufferDesc {
    pub label: String,
    pub size: u64,
    pub usage: u32,
}

#[derive(Debug, Clone)]
pub struct BufferResource {
    pub desc: BufferDesc,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct TextureDesc {
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub depth_or_array_layers: u32,
    pub mip_level_count: u32,
    pub format: TextureFormat,
    pub usage: u32,
}

#[derive(Debug, Clone)]
pub struct TextureResource {
    pub desc: TextureDesc,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct ShaderModuleDesc {
    pub label: String,
    pub wgsl_source: String,
}

#[derive(Debug, Clone)]
pub struct RenderPipelineDesc {
    pub label: String,
    pub vertex_shader: ShaderModuleHandle,
    pub vertex_entry: String,
    pub fragment_shader: Option<ShaderModuleHandle>,
    pub fragment_entry: Option<String>,
    pub target_format: TextureFormat,
    pub topology: PrimitiveTopology,
    pub blend_mode: BlendMode,
    pub depth_write: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RenderPassDesc {
    pub label: String,
    pub target_texture: Option<TextureHandle>,
    pub load_op: LoadOp,
    pub store_op: StoreOp,
}

/// Recorded GPU commands submitted in a single command batch.
#[derive(Debug, Clone, PartialEq)]
pub enum GpuCommand {
    BeginRenderPass(RenderPassDesc),
    SetPipeline(RenderPipelineHandle),
    SetVertexBuffer {
        slot: u32,
        buffer: BufferHandle,
        offset: u64,
        size: u64,
    },
    SetIndexBuffer {
        buffer: BufferHandle,
        format: IndexFormat,
        offset: u64,
        size: u64,
    },
    SetViewport {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        min_depth: f32,
        max_depth: f32,
    },
    SetScissorRect {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
    Draw {
        vertex_count: u32,
        instance_count: u32,
        first_vertex: u32,
        first_instance: u32,
    },
    DrawIndexed {
        index_count: u32,
        instance_count: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    },
    CopyBufferToBuffer {
        src: BufferHandle,
        src_offset: u64,
        dst: BufferHandle,
        dst_offset: u64,
        size: u64,
    },
    EndRenderPass,
}

/// Immutable batch of commands produced by [`CommandEncoder::finish`].
#[derive(Debug, Clone, Default)]
pub struct CommandBatch {
    pub commands: Vec<GpuCommand>,
}

/// Encodes render passes and transfer commands for batched submission.
#[derive(Debug, Default)]
pub struct CommandEncoder {
    commands: Vec<GpuCommand>,
    in_render_pass: bool,
}

impl CommandEncoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn begin_render_pass(&mut self, desc: RenderPassDesc) -> Result<(), WgpuError> {
        if self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "nested render pass is not allowed",
            ));
        }
        self.in_render_pass = true;
        self.commands.push(GpuCommand::BeginRenderPass(desc));
        Ok(())
    }

    pub fn set_pipeline(&mut self, pipeline: RenderPipelineHandle) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "set_pipeline requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::SetPipeline(pipeline));
        Ok(())
    }

    pub fn set_vertex_buffer(
        &mut self,
        slot: u32,
        buffer: BufferHandle,
        offset: u64,
        size: u64,
    ) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "set_vertex_buffer requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::SetVertexBuffer {
            slot,
            buffer,
            offset,
            size,
        });
        Ok(())
    }

    pub fn set_index_buffer(
        &mut self,
        buffer: BufferHandle,
        format: IndexFormat,
        offset: u64,
        size: u64,
    ) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "set_index_buffer requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::SetIndexBuffer {
            buffer,
            format,
            offset,
            size,
        });
        Ok(())
    }

    pub fn set_viewport(
        &mut self,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        min_depth: f32,
        max_depth: f32,
    ) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "set_viewport requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::SetViewport {
            x,
            y,
            width,
            height,
            min_depth,
            max_depth,
        });
        Ok(())
    }

    pub fn set_scissor_rect(
        &mut self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "set_scissor_rect requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::SetScissorRect {
            x,
            y,
            width,
            height,
        });
        Ok(())
    }

    pub fn draw(
        &mut self,
        vertex_count: u32,
        instance_count: u32,
        first_vertex: u32,
        first_instance: u32,
    ) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "draw requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::Draw {
            vertex_count,
            instance_count,
            first_vertex,
            first_instance,
        });
        Ok(())
    }

    pub fn draw_indexed(
        &mut self,
        index_count: u32,
        instance_count: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    ) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "draw_indexed requires an active render pass",
            ));
        }
        self.commands.push(GpuCommand::DrawIndexed {
            index_count,
            instance_count,
            first_index,
            base_vertex,
            first_instance,
        });
        Ok(())
    }

    pub fn copy_buffer_to_buffer(
        &mut self,
        src: BufferHandle,
        src_offset: u64,
        dst: BufferHandle,
        dst_offset: u64,
        size: u64,
    ) -> Result<(), WgpuError> {
        if self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "copy_buffer_to_buffer must be encoded outside a render pass",
            ));
        }
        self.commands.push(GpuCommand::CopyBufferToBuffer {
            src,
            src_offset,
            dst,
            dst_offset,
            size,
        });
        Ok(())
    }

    pub fn end_render_pass(&mut self) -> Result<(), WgpuError> {
        if !self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "end_render_pass called without active render pass",
            ));
        }
        self.in_render_pass = false;
        self.commands.push(GpuCommand::EndRenderPass);
        Ok(())
    }

    pub fn finish(self) -> Result<CommandBatch, WgpuError> {
        if self.in_render_pass {
            return Err(WgpuError::CommandValidation(
                "cannot finish encoder with unclosed render pass",
            ));
        }
        Ok(CommandBatch {
            commands: self.commands,
        })
    }
}

/// Statistics produced by submitting one or more [`CommandBatch`]es.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SubmissionStats {
    pub render_passes: u64,
    pub draw_calls: u64,
    pub instances_drawn: u64,
    pub buffer_copies: u64,
    pub commands_executed: u64,
}

/// Handle-based GPU resource registry backing buffers, textures, shaders, and pipelines.
#[derive(Debug, Default)]
pub struct GpuResourceRegistry {
    next_id: u32,
    buffers: HashMap<u32, BufferResource>,
    textures: HashMap<u32, TextureResource>,
    shaders: HashMap<u32, ShaderModuleDesc>,
    pipelines: HashMap<u32, RenderPipelineDesc>,
}

impl GpuResourceRegistry {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            buffers: HashMap::new(),
            textures: HashMap::new(),
            shaders: HashMap::new(),
            pipelines: HashMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    pub fn create_buffer(&mut self, desc: BufferDesc) -> BufferHandle {
        let id = self.alloc_id();
        let data = vec![0u8; desc.size as usize];
        self.buffers.insert(id, BufferResource { desc, data });
        BufferHandle(id)
    }

    pub fn write_buffer(
        &mut self,
        handle: BufferHandle,
        offset: u64,
        bytes: &[u8],
    ) -> Result<(), WgpuError> {
        let buf = self
            .buffers
            .get_mut(&handle.0)
            .ok_or(WgpuError::InvalidHandle("buffer"))?;
        let start = offset as usize;
        let end = start.checked_add(bytes.len()).ok_or(WgpuError::OutOfBounds)?;
        if end > buf.data.len() {
            return Err(WgpuError::OutOfBounds);
        }
        buf.data[start..end].copy_from_slice(bytes);
        Ok(())
    }

    pub fn buffer(&self, handle: BufferHandle) -> Option<&BufferResource> {
        self.buffers.get(&handle.0)
    }

    pub fn destroy_buffer(&mut self, handle: BufferHandle) -> bool {
        self.buffers.remove(&handle.0).is_some()
    }

    pub fn create_texture(&mut self, desc: TextureDesc) -> TextureHandle {
        let id = self.alloc_id();
        let byte_len = (desc.width as usize)
            .saturating_mul(desc.height as usize)
            .saturating_mul(desc.depth_or_array_layers.max(1) as usize)
            .saturating_mul(desc.format.bytes_per_pixel());
        self.textures.insert(
            id,
            TextureResource {
                desc,
                data: vec![0u8; byte_len],
            },
        );
        TextureHandle(id)
    }

    pub fn write_texture(
        &mut self,
        handle: TextureHandle,
        bytes: &[u8],
    ) -> Result<(), WgpuError> {
        let tex = self
            .textures
            .get_mut(&handle.0)
            .ok_or(WgpuError::InvalidHandle("texture"))?;
        if bytes.len() > tex.data.len() {
            return Err(WgpuError::OutOfBounds);
        }
        tex.data[..bytes.len()].copy_from_slice(bytes);
        Ok(())
    }

    pub fn texture(&self, handle: TextureHandle) -> Option<&TextureResource> {
        self.textures.get(&handle.0)
    }

    pub fn destroy_texture(&mut self, handle: TextureHandle) -> bool {
        self.textures.remove(&handle.0).is_some()
    }

    pub fn create_shader_module(
        &mut self,
        desc: ShaderModuleDesc,
    ) -> Result<ShaderModuleHandle, WgpuError> {
        let src = desc.wgsl_source.trim();
        if src.is_empty()
            || (!src.contains("@vertex")
                && !src.contains("@fragment")
                && !src.contains("@compute"))
        {
            return Err(WgpuError::InvalidShader(
                "WGSL module must declare at least one @vertex, @fragment, or @compute entry point",
            ));
        }
        let id = self.alloc_id();
        self.shaders.insert(id, desc);
        Ok(ShaderModuleHandle(id))
    }

    pub fn shader(&self, handle: ShaderModuleHandle) -> Option<&ShaderModuleDesc> {
        self.shaders.get(&handle.0)
    }

    pub fn create_render_pipeline(
        &mut self,
        desc: RenderPipelineDesc,
    ) -> Result<RenderPipelineHandle, WgpuError> {
        if !self.shaders.contains_key(&desc.vertex_shader.0) {
            return Err(WgpuError::InvalidHandle("vertex_shader"));
        }
        if let Some(fs) = desc.fragment_shader {
            if !self.shaders.contains_key(&fs.0) {
                return Err(WgpuError::InvalidHandle("fragment_shader"));
            }
        }
        let id = self.alloc_id();
        self.pipelines.insert(id, desc);
        Ok(RenderPipelineHandle(id))
    }

    pub fn pipeline(&self, handle: RenderPipelineHandle) -> Option<&RenderPipelineDesc> {
        self.pipelines.get(&handle.0)
    }

    /// Validates and executes a [`CommandBatch`], updating shadow buffer state and draw stats.
    pub fn execute_batch(&mut self, batch: &CommandBatch) -> Result<SubmissionStats, WgpuError> {
        let mut stats = SubmissionStats::default();
        let mut active_pipeline: Option<RenderPipelineHandle> = None;

        for cmd in &batch.commands {
            stats.commands_executed += 1;
            match cmd {
                GpuCommand::BeginRenderPass(desc) => {
                    if let Some(tex) = desc.target_texture {
                        if !self.textures.contains_key(&tex.0) {
                            return Err(WgpuError::InvalidHandle("render pass target texture"));
                        }
                    }
                    stats.render_passes += 1;
                }
                GpuCommand::SetPipeline(p) => {
                    if !self.pipelines.contains_key(&p.0) {
                        return Err(WgpuError::InvalidHandle("render pipeline"));
                    }
                    active_pipeline = Some(*p);
                }
                GpuCommand::SetVertexBuffer {
                    buffer,
                    offset,
                    size,
                    ..
                } => {
                    let b = self
                        .buffers
                        .get(&buffer.0)
                        .ok_or(WgpuError::InvalidHandle("vertex buffer"))?;
                    if offset.saturating_add(*size) > b.data.len() as u64 {
                        return Err(WgpuError::OutOfBounds);
                    }
                }
                GpuCommand::SetIndexBuffer {
                    buffer,
                    offset,
                    size,
                    ..
                } => {
                    let b = self
                        .buffers
                        .get(&buffer.0)
                        .ok_or(WgpuError::InvalidHandle("index buffer"))?;
                    if offset.saturating_add(*size) > b.data.len() as u64 {
                        return Err(WgpuError::OutOfBounds);
                    }
                }
                GpuCommand::SetViewport { .. } | GpuCommand::SetScissorRect { .. } => {}
                GpuCommand::Draw { instance_count, .. }
                | GpuCommand::DrawIndexed { instance_count, .. } => {
                    if active_pipeline.is_none() {
                        return Err(WgpuError::CommandValidation(
                            "draw called without bound render pipeline",
                        ));
                    }
                    stats.draw_calls += 1;
                    stats.instances_drawn += *instance_count as u64;
                }
                GpuCommand::CopyBufferToBuffer {
                    src,
                    src_offset,
                    dst,
                    dst_offset,
                    size,
                } => {
                    let src_slice = {
                        let s = self
                            .buffers
                            .get(&src.0)
                            .ok_or(WgpuError::InvalidHandle("copy src buffer"))?;
                        let start = *src_offset as usize;
                        let end = start
                            .checked_add(*size as usize)
                            .ok_or(WgpuError::OutOfBounds)?;
                        if end > s.data.len() {
                            return Err(WgpuError::OutOfBounds);
                        }
                        s.data[start..end].to_vec()
                    };
                    let d = self
                        .buffers
                        .get_mut(&dst.0)
                        .ok_or(WgpuError::InvalidHandle("copy dst buffer"))?;
                    let dst_start = *dst_offset as usize;
                    let dst_end = dst_start
                        .checked_add(*size as usize)
                        .ok_or(WgpuError::OutOfBounds)?;
                    if dst_end > d.data.len() {
                        return Err(WgpuError::OutOfBounds);
                    }
                    d.data[dst_start..dst_end].copy_from_slice(&src_slice);
                    stats.buffer_copies += 1;
                }
                GpuCommand::EndRenderPass => {
                    active_pipeline = None;
                }
            }
        }

        Ok(stats)
    }
}
