//! Draws a game with a fixed aspect ratio into the middle of the surface, with bars beside it.

use crate::letterbox::{Rect, clear_color};

/// A triangle over the whole viewport that shows the picture of the game.
const SHADER: &str = "
@group(0) @binding(0) var game: texture_2d<f32>;
@group(0) @binding(1) var game_sampler: sampler;

struct Corner {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex fn vs(@builtin(vertex_index) index: u32) -> Corner {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return Corner(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}

@fragment fn fs(corner: Corner) -> @location(0) vec4f {
    return textureSample(game, game_sampler, corner.uv);
}
";

/// The parts that stay the same when the window changes its size.
pub struct LetterboxPipeline {
    pipeline: wgpu::RenderPipeline,
    sampler: wgpu::Sampler,
    format: wgpu::TextureFormat,
    bar_color: wgpu::Color,
}

impl LetterboxPipeline {
    /// `format` is that of the surface, and `bar_color` is `0xrrggbb`.
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat, bar_color: u32) -> Self {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("letterbox"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("letterbox"),
            layout: None,
            vertex: wgpu::VertexState { module: &module, entry_point: Some("vs"), compilation_options: Default::default(), buffers: &[] },
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(format.into())],
            }),
            multiview_mask: None,
            cache: None,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("letterbox"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let [r, g, b] = clear_color(bar_color, format.is_srgb());
        Self { pipeline, sampler, format, bar_color: wgpu::Color { r, g, b, a: 1.0 } }
    }
}

/// The texture that the game draws to in place of the surface, and where it goes on the surface.
pub struct Letterbox {
    pub game_view: wgpu::TextureView,
    bind_group: wgpu::BindGroup,
    content: Rect,
}

impl Letterbox {
    /// `width` and `height` are the size that the game draws at. It is scaled to `content` when it differs.
    pub fn new(device: &wgpu::Device, shared: &LetterboxPipeline, width: u32, height: u32, content: Rect) -> Self {
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("letterbox"),
            size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: shared.format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let game_view = texture.create_view(&Default::default());
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("letterbox"),
            layout: &shared.pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&game_view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&shared.sampler) },
            ],
        });
        Self { game_view, bind_group, content }
    }

    /// Fills `surface` with the bars and the picture of the game.
    pub fn draw(&self, shared: &LetterboxPipeline, encoder: &mut wgpu::CommandEncoder, surface: &wgpu::TextureView) {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("letterbox"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: surface,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Clear(shared.bar_color), store: wgpu::StoreOp::Store },
            })],
            ..Default::default()
        });
        let Rect { x, y, width, height } = self.content;
        pass.set_viewport(x as f32, y as f32, width as f32, height as f32, 0.0, 1.0);
        pass.set_pipeline(&shared.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.draw(0..3, 0..1);
    }
}
