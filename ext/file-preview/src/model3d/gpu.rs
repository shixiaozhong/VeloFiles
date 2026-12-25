//! Native `wgpu 30` 3D model renderer registered via `nsh-gpu` (`"file-preview/model3d"`).
//!
//! Draws compact 12-byte quantized meshes directly from the in-process [`CachedMesh3d`] cache
//! on NSH's dedicated GPU render thread with 4x MSAA, depth buffering, 3-point + hemisphere
//! studio lighting, wireframe overlay, and an adaptive build-plate grid.

use std::sync::Arc;

use nsh_core::JsonValue;
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer, wgpu};

use super::{CachedMesh3d, get_cached_mesh};

const MSAA_SAMPLES: u32 = 4;
const MAX_WIREFRAME_TRIS: usize = 150_000;

const CLEAR_LIGHT: wgpu::Color = wgpu::Color {
    r: 0.955,
    g: 0.962,
    b: 0.975,
    a: 1.0,
};

const CLEAR_DARK: wgpu::Color = wgpu::Color {
    r: 0.145,
    g: 0.155,
    b: 0.175,
    a: 1.0,
};

// Theme colors arrive as packed sRGB. Only sRGB attachments perform the
// linear-to-sRGB conversion on write.
fn theme_clear(rgb: u32, srgb: bool) -> wgpu::Color {
    let channel = |shift: u32| {
        let c = f64::from((rgb >> shift) & 0xff) / 255.0;
        if !srgb {
            c
        } else if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    wgpu::Color {
        r: channel(16),
        g: channel(8),
        b: channel(0),
        a: 1.0,
    }
}

#[test]
fn theme_clear_matches_card_channels() {
    let raw = theme_clear(0x0080ff, false);
    assert_eq!([raw.r, raw.g, raw.b, raw.a], [0.0, 128.0 / 255.0, 1.0, 1.0]);
    let linear = theme_clear(0x0080ff, true);
    assert!((linear.g - 0.21586).abs() < 0.00001);
}

const MESH_SHADER_WGSL: &str = r#"
struct MeshUniforms {
    mvp: mat4x4<f32>,
    eye_and_scale: vec4<f32>, // xyz = eye position, w = quant_scale
    params: vec4<f32>,        // x = half_y, y = wireframe (0/1), z = dark (0/1), w = unused
    tint: vec4<f32>,          // xyz = default uncolored model RGB, w = 1.0
};

@group(0) @binding(0)
var<uniform> u: MeshUniforms;

struct VertexIn {
    @location(0) pos: vec4<f32>,
    @location(1) col: vec4<f32>,
};

struct VertexOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) col: vec4<f32>,
};

@vertex
fn vs_main(in: VertexIn) -> VertexOut {
    let world = in.pos.xyz * u.eye_and_scale.w + vec3<f32>(0.0, u.params.x, 0.0);
    var out: VertexOut;
    out.clip_pos = u.mvp * vec4<f32>(world, 1.0);
    out.world_pos = world;
    out.col = in.col;
    return out;
}

@fragment
fn fs_main(in: VertexOut, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
    if (u.params.y > 0.5) {
        let wc = select(vec3<f32>(0.15, 0.35, 0.65), vec3<f32>(0.70, 0.85, 1.0), u.params.z > 0.5);
        return vec4<f32>(wc, 1.0);
    }

    // In wgpu screen space, +X is right and +Y is down, so cross(dpdy, dpdx) points outward.
    let raw_n = cross(dpdy(in.world_pos), dpdx(in.world_pos));
    let n_len = length(raw_n);
    var n = select(vec3<f32>(0.0, 1.0, 0.0), raw_n / n_len, n_len > 1e-8);
    if (!front_facing) {
        n = -n;
    }

    let v = normalize(u.eye_and_scale.xyz - in.world_pos);

    let l1 = normalize(vec3<f32>(0.60, 0.85, 0.75));
    let l2 = normalize(vec3<f32>(-0.75, 0.45, -0.55));
    let l3 = normalize(vec3<f32>(0.10, -0.75, 0.35));

    let diff1 = max(dot(n, l1), 0.0);
    let diff2 = max(dot(n, l2), 0.0);
    let diff3 = max(dot(n, l3), 0.0);

    let h = normalize(l1 + v);
    let spec = pow(max(dot(n, h), 0.0), 40.0) * 0.20;

    let hemi = n.y * 0.5 + 0.5;
    let amb = mix(vec3<f32>(0.24, 0.25, 0.28), vec3<f32>(0.42, 0.44, 0.48), hemi);
    let base_col = select(u.tint.rgb, in.col.rgb, in.col.a > 0.5 || u.tint.w < 0.5);
    let lit = base_col * (amb + diff1 * 0.68 + diff2 * 0.26 + diff3 * 0.14) + vec3<f32>(spec);
    return vec4<f32>(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
"#;

const LINE_SHADER_WGSL: &str = r#"
struct LineUniforms {
    mvp: mat4x4<f32>,
};

@group(0) @binding(0)
var<uniform> u: LineUniforms;

struct VertexIn {
    @location(0) pos: vec3<f32>,
    @location(1) col: vec3<f32>,
};

struct VertexOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) col: vec3<f32>,
};

@vertex
fn vs_main(in: VertexIn) -> VertexOut {
    var out: VertexOut;
    out.clip_pos = u.mvp * vec4<f32>(in.pos, 1.0);
    out.col = in.col;
    return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
    return vec4<f32>(in.col, 1.0);
}
"#;

struct Pipelines {
    format: wgpu::TextureFormat,
    mesh_solid: wgpu::RenderPipeline,
    mesh_wire: wgpu::RenderPipeline,
    line: wgpu::RenderPipeline,
    mesh_uniform_buf: wgpu::Buffer,
    mesh_bind_group: wgpu::BindGroup,
    line_uniform_buf: wgpu::Buffer,
    line_bind_group: wgpu::BindGroup,
}

struct FrameAttachments {
    width: u32,
    height: u32,
    format: wgpu::TextureFormat,
    _msaa_tex: wgpu::Texture,
    msaa_view: wgpu::TextureView,
    _depth_tex: wgpu::Texture,
    depth_view: wgpu::TextureView,
}

struct UploadedMesh {
    id: u64,
    vbo: wgpu::Buffer,
    vertex_count: u32,
    wire_ibo: Option<wgpu::Buffer>,
    wire_index_count: u32,
    radius: f32,
    height_yup: f32,
    quant_scale: f32,
}

struct UploadedGrid {
    radius_bits: u32,
    dark: bool,
    vbo: wgpu::Buffer,
    vertex_count: u32,
}

/// Interactive 3D model viewport renderer driven by `nsh-gpu`.
pub struct Model3dGpuRenderer {
    // Camera & display props set from TSX
    mesh_id: u64,
    yaw: f32,
    pitch: f32,
    dist: f32,
    target: [f32; 3],
    wireframe: bool,
    show_grid: bool,
    dark: bool,
    theme_rgb: Option<u32>,
    ortho: bool,
    default_color: [f32; 3],

    // GPU resources (created lazily on render thread)
    pipelines: Option<Pipelines>,
    attachments: Option<FrameAttachments>,
    uploaded_mesh: Option<UploadedMesh>,
    uploaded_grid: Option<UploadedGrid>,
}

impl Model3dGpuRenderer {
    pub fn new() -> Self {
        Self {
            mesh_id: 0,
            yaw: 0.68,
            pitch: 0.40,
            dist: 150.0,
            target: [0.0, 25.0, 0.0],
            wireframe: false,
            show_grid: true,
            dark: false,
            theme_rgb: None,
            ortho: false,
            default_color: default_color_rgb("blue"),
            pipelines: None,
            attachments: None,
            uploaded_mesh: None,
            uploaded_grid: None,
        }
    }

    fn ensure_pipelines(&mut self, device: &wgpu::Device, format: wgpu::TextureFormat) {
        if self.pipelines.as_ref().is_some_and(|p| p.format == format) {
            return;
        }

        let mesh_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("model3d-mesh-bgl"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let line_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("model3d-line-bgl"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let mesh_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("model3d-mesh-uniforms"),
            size: 112,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mesh_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("model3d-mesh-bg"),
            layout: &mesh_bgl,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: mesh_uniform_buf.as_entire_binding(),
            }],
        });

        let line_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("model3d-line-uniforms"),
            size: 64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let line_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("model3d-line-bg"),
            layout: &line_bgl,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: line_uniform_buf.as_entire_binding(),
            }],
        });

        let mesh_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("model3d-mesh-shader"),
            source: wgpu::ShaderSource::Wgsl(MESH_SHADER_WGSL.into()),
        });
        let line_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("model3d-line-shader"),
            source: wgpu::ShaderSource::Wgsl(LINE_SHADER_WGSL.into()),
        });

        let mesh_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("model3d-mesh-layout"),
            bind_group_layouts: &[Some(&mesh_bgl)],
            immediate_size: 0,
        });
        let line_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("model3d-line-layout"),
            bind_group_layouts: &[Some(&line_bgl)],
            immediate_size: 0,
        });

        // 12-byte compact vertex: [ix:i16, iy:i16, iz:i16, pad:i16, r:u8, g:u8, b:u8, a:u8]
        const MESH_ATTRS: [wgpu::VertexAttribute; 2] = [
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Snorm16x4,
                offset: 0,
                shader_location: 0,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Unorm8x4,
                offset: 8,
                shader_location: 1,
            },
        ];
        let mesh_vbl = wgpu::VertexBufferLayout {
            array_stride: 12,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &MESH_ATTRS,
        };

        const LINE_ATTRS: [wgpu::VertexAttribute; 2] = [
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x3,
                offset: 0,
                shader_location: 0,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x3,
                offset: 12,
                shader_location: 1,
            },
        ];
        let line_vbl = wgpu::VertexBufferLayout {
            array_stride: 24,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &LINE_ATTRS,
        };

        let depth_stencil = Some(wgpu::DepthStencilState {
            format: wgpu::TextureFormat::Depth32Float,
            depth_write_enabled: Some(true),
            depth_compare: Some(wgpu::CompareFunction::LessEqual),
            stencil: wgpu::StencilState::default(),
            bias: wgpu::DepthBiasState::default(),
        });

        let multisample = wgpu::MultisampleState {
            count: MSAA_SAMPLES,
            mask: !0,
            alpha_to_coverage_enabled: false,
        };

        let targets = [Some(wgpu::ColorTargetState {
            format,
            blend: None,
            write_mask: wgpu::ColorWrites::ALL,
        })];

        let mesh_solid = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("model3d-mesh-solid"),
            layout: Some(&mesh_layout),
            vertex: wgpu::VertexState {
                module: &mesh_shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(mesh_vbl.clone())],
            },
            fragment: Some(wgpu::FragmentState {
                module: &mesh_shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &targets,
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                polygon_mode: wgpu::PolygonMode::Fill,
                unclipped_depth: false,
                conservative: false,
            },
            depth_stencil: depth_stencil.clone(),
            multisample,
            multiview_mask: None,
            cache: None,
        });

        let mesh_wire = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("model3d-mesh-wire"),
            layout: Some(&mesh_layout),
            vertex: wgpu::VertexState {
                module: &mesh_shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(mesh_vbl)],
            },
            fragment: Some(wgpu::FragmentState {
                module: &mesh_shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &targets,
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::LineList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                polygon_mode: wgpu::PolygonMode::Fill,
                unclipped_depth: false,
                conservative: false,
            },
            depth_stencil: depth_stencil.clone(),
            multisample,
            multiview_mask: None,
            cache: None,
        });

        let line = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("model3d-line-grid"),
            layout: Some(&line_layout),
            vertex: wgpu::VertexState {
                module: &line_shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(line_vbl)],
            },
            fragment: Some(wgpu::FragmentState {
                module: &line_shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &targets,
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::LineList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                polygon_mode: wgpu::PolygonMode::Fill,
                unclipped_depth: false,
                conservative: false,
            },
            depth_stencil,
            multisample,
            multiview_mask: None,
            cache: None,
        });

        self.pipelines = Some(Pipelines {
            format,
            mesh_solid,
            mesh_wire,
            line,
            mesh_uniform_buf,
            mesh_bind_group,
            line_uniform_buf,
            line_bind_group,
        });
    }

    fn ensure_attachments(
        &mut self,
        device: &wgpu::Device,
        width: u32,
        height: u32,
        format: wgpu::TextureFormat,
    ) {
        if self
            .attachments
            .as_ref()
            .is_some_and(|a| a.width == width && a.height == height && a.format == format)
        {
            return;
        }

        let extent = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };

        let msaa_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("model3d-msaa-color"),
            size: extent,
            mip_level_count: 1,
            sample_count: MSAA_SAMPLES,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let msaa_view = msaa_tex.create_view(&wgpu::TextureViewDescriptor::default());

        let depth_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("model3d-msaa-depth"),
            size: extent,
            mip_level_count: 1,
            sample_count: MSAA_SAMPLES,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Depth32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let depth_view = depth_tex.create_view(&wgpu::TextureViewDescriptor::default());

        self.attachments = Some(FrameAttachments {
            width,
            height,
            format,
            _msaa_tex: msaa_tex,
            msaa_view,
            _depth_tex: depth_tex,
            depth_view,
        });
    }

    fn ensure_mesh(&mut self, device: &wgpu::Device, queue: &wgpu::Queue) {
        if self.mesh_id == 0 {
            self.uploaded_mesh = None;
            return;
        }

        let needs_upload = self
            .uploaded_mesh
            .as_ref()
            .is_none_or(|m| m.id != self.mesh_id);

        if needs_upload {
            let cached: Option<Arc<CachedMesh3d>> = get_cached_mesh(self.mesh_id);
            match cached {
                Some(mesh) if !mesh.vertex_bytes.is_empty() && mesh.vertex_count > 0 => {
                    let padded_len = align_up_4(mesh.vertex_bytes.len());
                    let vbo = device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("model3d-mesh-vbo"),
                        size: padded_len as u64,
                        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
                        mapped_at_creation: false,
                    });
                    queue.write_buffer(&vbo, 0, &mesh.vertex_bytes);
                    self.uploaded_mesh = Some(UploadedMesh {
                        id: mesh.id,
                        vbo,
                        vertex_count: mesh.vertex_count,
                        wire_ibo: None,
                        wire_index_count: 0,
                        radius: mesh.radius,
                        height_yup: mesh.height_yup,
                        quant_scale: mesh.quant_scale,
                    });
                }
                _ => {
                    self.uploaded_mesh = None;
                }
            }
        }

        if self.wireframe
            && let Some(mesh) = self.uploaded_mesh.as_mut()
            && mesh.wire_ibo.is_none()
            && mesh.vertex_count >= 3
        {
            let tri_count = ((mesh.vertex_count / 3) as usize).min(MAX_WIREFRAME_TRIS);
            let mut idx_bytes = Vec::with_capacity(tri_count * 6 * 4);
            for t in 0..tri_count {
                let v = (t * 3) as u32;
                for i in [v, v + 1, v + 1, v + 2, v + 2, v] {
                    idx_bytes.extend_from_slice(&i.to_ne_bytes());
                }
            }
            let ibo = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("model3d-wire-ibo"),
                size: idx_bytes.len() as u64,
                usage: wgpu::BufferUsages::INDEX | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            queue.write_buffer(&ibo, 0, &idx_bytes);
            mesh.wire_ibo = Some(ibo);
            mesh.wire_index_count = (tri_count * 6) as u32;
        }
    }

    fn ensure_grid(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, radius: f32) {
        if !self.show_grid {
            return;
        }
        let radius_bits = radius.to_bits();
        if self
            .uploaded_grid
            .as_ref()
            .is_some_and(|g| g.radius_bits == radius_bits && g.dark == self.dark)
        {
            return;
        }

        let verts = build_grid_vertices(radius, self.dark);
        if verts.is_empty() {
            self.uploaded_grid = None;
            return;
        }
        let mut bytes = Vec::with_capacity(verts.len() * 4);
        for f in &verts {
            bytes.extend_from_slice(&f.to_ne_bytes());
        }
        let vbo = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("model3d-grid-vbo"),
            size: bytes.len() as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(&vbo, 0, &bytes);
        self.uploaded_grid = Some(UploadedGrid {
            radius_bits,
            dark: self.dark,
            vbo,
            vertex_count: (verts.len() / 6) as u32,
        });
    }
}

impl Default for Model3dGpuRenderer {
    fn default() -> Self {
        Self::new()
    }
}

impl GpuRenderer for Model3dGpuRenderer {
    fn prepare(&mut self, _cx: &GpuContext<'_>) {
        // Pipelines depend on `frame.format()` and are built lazily on first render.
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let as_f32 = |v: Option<&JsonValue>| -> Option<f32> {
            v.and_then(|j| j.as_f64())
                .filter(|x| x.is_finite())
                .map(|x| x as f32)
        };
        match name {
            "meshId" => {
                self.mesh_id = value
                    .and_then(|j| j.as_u64().or_else(|| j.as_f64().map(|x| x.max(0.0) as u64)))
                    .unwrap_or(0);
            }
            "yaw" => {
                if let Some(v) = as_f32(value) {
                    self.yaw = v;
                }
            }
            "pitch" => {
                if let Some(v) = as_f32(value) {
                    self.pitch = v.clamp(-1.52, 1.52);
                }
            }
            "dist" => {
                if let Some(v) = as_f32(value) {
                    self.dist = v.max(1e-3);
                }
            }
            "targetX" => {
                if let Some(v) = as_f32(value) {
                    self.target[0] = v;
                }
            }
            "targetY" => {
                if let Some(v) = as_f32(value) {
                    self.target[1] = v;
                }
            }
            "targetZ" => {
                if let Some(v) = as_f32(value) {
                    self.target[2] = v;
                }
            }
            "wireframe" => {
                self.wireframe = value.and_then(|j| j.as_bool()).unwrap_or(false);
            }
            "grid" => {
                self.show_grid = value.and_then(|j| j.as_bool()).unwrap_or(true);
            }
            "dark" => {
                self.dark = value.and_then(|j| j.as_bool()).unwrap_or(false);
            }
            "themeRgb" => {
                self.theme_rgb = value
                    .and_then(|v| v.as_f64())
                    .filter(|v| (0.0..=16777215.0).contains(v))
                    .map(|v| v as u32);
            }
            "ortho" => {
                self.ortho = value.and_then(|j| j.as_bool()).unwrap_or(false);
            }
            "color" => {
                let preset = value.and_then(|j| j.as_str()).unwrap_or("blue");
                self.default_color = default_color_rgb(preset);
            }
            _ => {}
        }
    }

    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let width = frame.width();
        let height = frame.height();
        if width == 0 || height == 0 {
            return;
        }
        let format = frame.format();

        self.ensure_pipelines(frame.device(), format);
        self.ensure_attachments(frame.device(), width, height, format);
        self.ensure_mesh(frame.device(), frame.queue());

        let radius = self
            .uploaded_mesh
            .as_ref()
            .map_or(50.0, |m| m.radius.max(0.01));
        self.ensure_grid(frame.device(), frame.queue(), radius);

        let aspect = (width as f32) / (height as f32).max(1.0);
        let fovy = 42.0_f32.to_radians();
        let proj = if self.ortho {
            let half_h = (self.dist * (fovy * 0.5).tan()).max(1e-3);
            let half_w = half_h * aspect;
            let ortho_near = -(radius * 20.0 + self.dist).max(500.0);
            let ortho_far = (radius * 40.0 + self.dist).max(2000.0);
            orthographic_rh_zo(-half_w, half_w, -half_h, half_h, ortho_near, ortho_far)
        } else {
            let near = (radius * 0.005).max(0.005);
            let far = (radius * 40.0).max(2000.0);
            perspective_rh_zo(fovy, aspect, near, far)
        };

        let cp = self.pitch.cos();
        let eye = [
            self.target[0] + self.dist * cp * self.yaw.sin(),
            self.target[1] + self.dist * self.pitch.sin(),
            self.target[2] + self.dist * cp * self.yaw.cos(),
        ];
        let view = look_at_rh(eye, self.target, [0.0, 1.0, 0.0]);
        let mvp = mul_mat4(proj, view);

        let Some(pipelines) = self.pipelines.as_ref() else {
            return;
        };
        let Some(attachments) = self.attachments.as_ref() else {
            return;
        };

        // Write line uniforms (64 bytes: mvp)
        let line_bytes = pack_mat4(&mvp);
        frame
            .queue()
            .write_buffer(&pipelines.line_uniform_buf, 0, &line_bytes);

        // Write mesh uniforms (112 bytes: mvp + eye_and_scale + params + tint)
        if let Some(mesh) = self.uploaded_mesh.as_ref() {
            let mesh_bytes = pack_mesh_uniforms(
                &mvp,
                eye,
                mesh.quant_scale,
                mesh.height_yup * 0.5,
                self.wireframe,
                self.dark,
                self.default_color,
            );
            frame
                .queue()
                .write_buffer(&pipelines.mesh_uniform_buf, 0, &mesh_bytes);
        }

        let clear_color = match self.theme_rgb {
            Some(rgb) => theme_clear(rgb, format.is_srgb()),
            None if self.dark => CLEAR_DARK,
            None => CLEAR_LIGHT,
        };
        let resolve_target = frame.target().clone();
        let mut pass = frame
            .encoder()
            .begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("model3d-main-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &attachments.msaa_view,
                    depth_slice: None,
                    resolve_target: Some(&resolve_target),
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(clear_color),
                        store: wgpu::StoreOp::Discard,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &attachments.depth_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Discard,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });

        if self.show_grid
            && let Some(grid) = self.uploaded_grid.as_ref()
            && grid.vertex_count > 0
        {
            pass.set_pipeline(&pipelines.line);
            pass.set_bind_group(0, &pipelines.line_bind_group, &[]);
            pass.set_vertex_buffer(0, grid.vbo.slice(..));
            pass.draw(0..grid.vertex_count, 0..1);
        }

        if let Some(mesh) = self.uploaded_mesh.as_ref()
            && mesh.vertex_count > 0
        {
            if self.wireframe
                && let Some(wire_ibo) = mesh.wire_ibo.as_ref()
                && mesh.wire_index_count > 0
            {
                pass.set_pipeline(&pipelines.mesh_wire);
                pass.set_bind_group(0, &pipelines.mesh_bind_group, &[]);
                pass.set_vertex_buffer(0, mesh.vbo.slice(..));
                pass.set_index_buffer(wire_ibo.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..mesh.wire_index_count, 0, 0..1);
            } else {
                pass.set_pipeline(&pipelines.mesh_solid);
                pass.set_bind_group(0, &pipelines.mesh_bind_group, &[]);
                pass.set_vertex_buffer(0, mesh.vbo.slice(..));
                pass.draw(0..mesh.vertex_count, 0..1);
            }
        }
    }
}

fn align_up_4(n: usize) -> usize {
    (n + 3) & !3
}

/// Maps a user-facing 3D default material color preset to linear-ish studio RGB.
pub(crate) fn default_color_rgb(preset: &str) -> [f32; 3] {
    match preset {
        "clay" => [0.76, 0.74, 0.71],
        "amber" => [0.91, 0.55, 0.24],
        "teal" => [0.24, 0.72, 0.56],
        "silver" => [0.55, 0.60, 0.68],
        _ => [0.29, 0.56, 0.89], // "blue"
    }
}

/// Right-handed perspective projection for wgpu `[0, 1]` NDC depth (column-major).
pub(crate) fn perspective_rh_zo(fovy: f32, aspect: f32, near: f32, far: f32) -> [f32; 16] {
    let f = 1.0 / (fovy * 0.5).tan();
    let nf = 1.0 / (near - far);
    [
        f / aspect,
        0.0,
        0.0,
        0.0,
        0.0,
        f,
        0.0,
        0.0,
        0.0,
        0.0,
        far * nf,
        -1.0,
        0.0,
        0.0,
        far * near * nf,
        0.0,
    ]
}

/// Right-handed orthographic projection for wgpu `[0, 1]` NDC depth (column-major).
pub(crate) fn orthographic_rh_zo(
    left: f32,
    right: f32,
    bottom: f32,
    top: f32,
    near: f32,
    far: f32,
) -> [f32; 16] {
    let rl = 1.0 / (right - left);
    let tb = 1.0 / (top - bottom);
    let nf = 1.0 / (near - far);
    [
        2.0 * rl,
        0.0,
        0.0,
        0.0,
        0.0,
        2.0 * tb,
        0.0,
        0.0,
        0.0,
        0.0,
        nf,
        0.0,
        -(right + left) * rl,
        -(top + bottom) * tb,
        near * nf,
        1.0,
    ]
}

/// Right-handed `lookAt` view matrix (column-major).
pub(crate) fn look_at_rh(eye: [f32; 3], target: [f32; 3], up: [f32; 3]) -> [f32; 16] {
    let mut zx = eye[0] - target[0];
    let mut zy = eye[1] - target[1];
    let mut zz = eye[2] - target[2];
    let zl = (zx * zx + zy * zy + zz * zz).sqrt().max(1e-6);
    zx /= zl;
    zy /= zl;
    zz /= zl;

    let mut xx = up[1] * zz - up[2] * zy;
    let mut xy = up[2] * zx - up[0] * zz;
    let mut xz = up[0] * zy - up[1] * zx;
    let xl = (xx * xx + xy * xy + xz * xz).sqrt().max(1e-6);
    xx /= xl;
    xy /= xl;
    xz /= xl;

    let yx = zy * xz - zz * xy;
    let yy = zz * xx - zx * xz;
    let yz = zx * xy - zy * xx;

    [
        xx,
        yx,
        zx,
        0.0,
        xy,
        yy,
        zy,
        0.0,
        xz,
        yz,
        zz,
        0.0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
        -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
        -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
        1.0,
    ]
}

/// Column-major 4x4 matrix multiplication `a * b`.
pub(crate) fn mul_mat4(a: [f32; 16], b: [f32; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    for c in 0..4 {
        for r in 0..4 {
            out[c * 4 + r] = a[r] * b[c * 4]
                + a[4 + r] * b[c * 4 + 1]
                + a[8 + r] * b[c * 4 + 2]
                + a[12 + r] * b[c * 4 + 3];
        }
    }
    out
}

fn pack_mat4(m: &[f32; 16]) -> [u8; 64] {
    let mut out = [0u8; 64];
    for (i, v) in m.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&v.to_ne_bytes());
    }
    out
}

fn pack_mesh_uniforms(
    mvp: &[f32; 16],
    eye: [f32; 3],
    quant_scale: f32,
    half_y: f32,
    wireframe: bool,
    dark: bool,
    default_color: [f32; 3],
) -> [u8; 112] {
    let mut out = [0u8; 112];
    out[0..64].copy_from_slice(&pack_mat4(mvp));
    let tail = [
        eye[0],
        eye[1],
        eye[2],
        quant_scale,
        half_y,
        if wireframe { 1.0 } else { 0.0 },
        if dark { 1.0 } else { 0.0 },
        0.0,
        default_color[0],
        default_color[1],
        default_color[2],
        1.0,
    ];
    for (i, v) in tail.iter().enumerate() {
        let off = 64 + i * 4;
        out[off..off + 4].copy_from_slice(&v.to_ne_bytes());
    }
    out
}

/// Generates interleaved `[x, y, z, r, g, b]` line vertices for the studio build-plate grid and axes.
pub(crate) fn build_grid_vertices(radius: f32, dark: bool) -> Vec<f32> {
    let span = (radius * 2.2).max(5.0);
    let raw_step = span / 12.0;
    let pow10 = 10.0_f32.powf(raw_step.max(1e-4).log10().floor());
    let norm = raw_step / pow10;
    let step = if norm < 2.0 {
        1.0
    } else if norm < 5.0 {
        2.0
    } else {
        5.0
    } * pow10;
    let half_count = ((span / step).ceil() as i32).clamp(6, 20);
    let extent = (half_count as f32) * step;

    let minor: [f32; 3] = if dark {
        [0.24, 0.26, 0.29]
    } else {
        [0.84, 0.86, 0.89]
    };
    let major: [f32; 3] = if dark {
        [0.33, 0.36, 0.40]
    } else {
        [0.74, 0.77, 0.82]
    };
    let axis_x: [f32; 3] = if dark {
        [0.75, 0.32, 0.32]
    } else {
        [0.82, 0.30, 0.30]
    };
    let axis_z: [f32; 3] = if dark {
        [0.32, 0.56, 0.88]
    } else {
        [0.22, 0.48, 0.84]
    };

    let mut data = Vec::with_capacity(((half_count * 2 + 1) as usize) * 24);
    let mut push_line = |x1: f32, y1: f32, z1: f32, x2: f32, y2: f32, z2: f32, c: [f32; 3]| {
        data.extend_from_slice(&[x1, y1, z1, c[0], c[1], c[2], x2, y2, z2, c[0], c[1], c[2]]);
    };

    let y = -0.001 * radius;
    for i in -half_count..=half_count {
        let p = (i as f32) * step;
        if i == 0 {
            push_line(-extent, y, 0.0, extent, y, 0.0, axis_x);
            push_line(0.0, y, -extent, 0.0, y, extent, axis_z);
        } else {
            let c = if i % 5 == 0 { major } else { minor };
            push_line(-extent, y, p, extent, y, p, c);
            push_line(p, y, -extent, p, y, extent, c);
        }
    }
    data
}
