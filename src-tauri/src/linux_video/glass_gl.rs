//! Нативный OpenGL-рендерер Liquid Glass и Ambient / AmbiLight для Linux (`GtkGLArea`).
//!
//! Выполняется непосредственно в OpenGL-контексте `GtkGLArea` поверх кадра `vo=libmpv`:
//! 1. Опциональный GPU-проход Ambient / AmbiLight для чёрных полос (двухкаскадное
//!    гауссово размытие видеообласти + аналитический расчёт кривой затухания C²,
//!    направлений, HDR-приглушения и IGN-дизеринга — без CPU Canvas и перекомпиляции mpv).
//! 2. Полнооконный 4-проходный конвейер Liquid Glass (downscale -> H blur -> V blur ->
//!    composite) с точной оптикой `floating_glass.glsl` без швов на границах чёрных полос.

use std::ffi::{c_char, c_int, c_uint, c_void, CString};
use std::sync::Mutex;

pub const MAX_SLOTS: usize = 24;

#[derive(Clone, Copy, PartialEq)]
pub struct LinuxVideoMetrics {
    pub valid: bool,
    pub rotate_ok: bool,
    pub w: f64,
    pub h: f64,
    pub ml: f64,
    pub mr: f64,
    pub mt: f64,
    pub mb: f64,
    pub is_hdr: bool,
}

impl Default for LinuxVideoMetrics {
    fn default() -> Self {
        Self {
            valid: false,
            rotate_ok: true,
            w: 0.0,
            h: 0.0,
            ml: 0.0,
            mr: 0.0,
            mt: 0.0,
            mb: 0.0,
            is_hdr: false,
        }
    }
}

impl LinuxVideoMetrics {
    pub fn has_bars(&self) -> bool {
        self.valid
            && self.w > 0.0
            && self.h > 0.0
            && (self.w - self.ml - self.mr) > 1.0
            && (self.h - self.mt - self.mb) > 1.0
            && (self.mt >= 2.0 || self.mb >= 2.0 || self.ml >= 2.0 || self.mr >= 2.0)
    }

    pub fn normalized_video_rect(&self) -> [f32; 4] {
        if !self.valid || self.w <= 0.0 || self.h <= 0.0 {
            return [0.0, 0.0, 1.0, 1.0];
        }
        let l = (self.ml / self.w).clamp(0.0, 1.0) as f32;
        let t = (self.mt / self.h).clamp(0.0, 1.0) as f32;
        let r = ((self.w - self.mr) / self.w).clamp(0.0, 1.0) as f32;
        let b = ((self.h - self.mb) / self.h).clamp(0.0, 1.0) as f32;
        if r <= l || b <= t {
            [0.0, 0.0, 1.0, 1.0]
        } else {
            [l, t, r - l, b - t]
        }
    }
}

static VIDEO_METRICS: Mutex<LinuxVideoMetrics> = Mutex::new(LinuxVideoMetrics {
    valid: false,
    rotate_ok: true,
    w: 0.0,
    h: 0.0,
    ml: 0.0,
    mr: 0.0,
    mt: 0.0,
    mb: 0.0,
    is_hdr: false,
});

pub fn set_video_metrics(metrics: LinuxVideoMetrics) {
    if let Ok(mut guard) = VIDEO_METRICS.lock() {
        *guard = metrics;
    }
}

pub fn current_video_metrics() -> LinuxVideoMetrics {
    VIDEO_METRICS.lock().map(|g| *g).unwrap_or_default()
}

#[derive(Clone, PartialEq)]
pub struct LinuxGlassUniforms {
    pub active: bool,
    pub blur: f32,
    pub refraction: f32,
    pub dispersion: f32,
    pub unit: f32,
    pub top_y: f32,
    pub top_h: f32,
    pub top_a: f32,
    pub tint: [f32; 4],
    pub slot_count: usize,
    pub slot_rect: [[f32; 4]; MAX_SLOTS],
    pub slot_meta: [[f32; 4]; MAX_SLOTS],
}

impl Default for LinuxGlassUniforms {
    fn default() -> Self {
        Self {
            active: false,
            blur: 0.9,
            refraction: 1.0,
            dispersion: 1.0,
            unit: 1.0 / 720.0,
            top_y: 0.0,
            top_h: 0.0,
            top_a: 0.0,
            tint: [0.0; 4],
            slot_count: 0,
            slot_rect: [[0.0; 4]; MAX_SLOTS],
            slot_meta: [[0.0; 4]; MAX_SLOTS],
        }
    }
}

static GLASS_UNIFORMS: Mutex<Option<LinuxGlassUniforms>> = Mutex::new(None);

pub fn update_glass_uniforms(next: LinuxGlassUniforms) -> bool {
    let Ok(mut guard) = GLASS_UNIFORMS.lock() else {
        return false;
    };
    let changed = guard.as_ref() != Some(&next);
    if changed {
        *guard = Some(next);
    }
    changed
}

pub fn current_glass_uniforms() -> LinuxGlassUniforms {
    GLASS_UNIFORMS
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default()
}

/// Режим подсветки полос в OpenGL: 0 = Off, 1 = Blur, 2 = Ambilight.
#[derive(Clone, Copy, PartialEq)]
pub struct LinuxAmbientUniforms {
    pub mode: u8,
    pub blur_norm: f32,
    pub fade_norm: f32,
    pub dither_amp: f32,
    pub dirs: [f32; 4], // top, bottom, left, right
    pub hdr_dim: bool,
}

impl Default for LinuxAmbientUniforms {
    fn default() -> Self {
        Self {
            mode: 0,
            blur_norm: 0.65,
            fade_norm: 1.0,
            dither_amp: 1.92,
            dirs: [1.0; 4],
            hdr_dim: true,
        }
    }
}

static AMBIENT_UNIFORMS: Mutex<Option<LinuxAmbientUniforms>> = Mutex::new(None);

pub fn update_ambient_uniforms(next: LinuxAmbientUniforms) -> bool {
    let Ok(mut guard) = AMBIENT_UNIFORMS.lock() else {
        return false;
    };
    let changed = guard.as_ref() != Some(&next);
    if changed {
        *guard = Some(next);
    }
    changed
}

pub fn current_ambient_uniforms() -> LinuxAmbientUniforms {
    AMBIENT_UNIFORMS
        .lock()
        .ok()
        .and_then(|g| *g)
        .unwrap_or_default()
}

type GlEnum = c_uint;
type GlInt = c_int;
type GlUint = c_uint;
type GlSizei = c_int;
type GlFloat = f32;

const GL_TEXTURE_2D: GlEnum = 0x0DE1;
const GL_TEXTURE0: GlEnum = 0x84C0;
const GL_TEXTURE1: GlEnum = 0x84C1;
const GL_TEXTURE2: GlEnum = 0x84C2;
const GL_RGBA8: GlInt = 0x8058;
const GL_RGBA: GlEnum = 0x1908;
const GL_UNSIGNED_BYTE: GlEnum = 0x1401;
const GL_TEXTURE_MIN_FILTER: GlEnum = 0x2801;
const GL_TEXTURE_MAG_FILTER: GlEnum = 0x2800;
const GL_LINEAR: GlInt = 0x2601;
const GL_TEXTURE_WRAP_S: GlEnum = 0x2802;
const GL_TEXTURE_WRAP_T: GlEnum = 0x2803;
const GL_CLAMP_TO_EDGE: GlInt = 0x812F;
const GL_FRAMEBUFFER: GlEnum = 0x8D40;
const GL_COLOR_ATTACHMENT0: GlEnum = 0x8CE0;
const GL_FRAMEBUFFER_COMPLETE: GlEnum = 0x8CD5;
const GL_VERTEX_SHADER: GlEnum = 0x8B31;
const GL_FRAGMENT_SHADER: GlEnum = 0x8B30;
const GL_COMPILE_STATUS: GlEnum = 0x8B81;
const GL_LINK_STATUS: GlEnum = 0x8B82;
const GL_TRIANGLES: GlEnum = 0x0004;
const GL_SCISSOR_TEST: GlEnum = 0x0C11;
const GL_BLEND: GlEnum = 0x0BE2;
const GL_DEPTH_TEST: GlEnum = 0x0B71;

pub struct GlFuncs {
    create_shader: unsafe extern "C" fn(GlEnum) -> GlUint,
    shader_source: unsafe extern "C" fn(GlUint, GlSizei, *const *const c_char, *const GlInt),
    compile_shader: unsafe extern "C" fn(GlUint),
    get_shaderiv: unsafe extern "C" fn(GlUint, GlEnum, *mut GlInt),
    get_shader_info_log: unsafe extern "C" fn(GlUint, GlSizei, *mut GlSizei, *mut c_char),
    create_program: unsafe extern "C" fn() -> GlUint,
    attach_shader: unsafe extern "C" fn(GlUint, GlUint),
    link_program: unsafe extern "C" fn(GlUint),
    get_programiv: unsafe extern "C" fn(GlUint, GlEnum, *mut GlInt),
    get_program_info_log: unsafe extern "C" fn(GlUint, GlSizei, *mut GlSizei, *mut c_char),
    delete_shader: unsafe extern "C" fn(GlUint),
    delete_program: unsafe extern "C" fn(GlUint),
    use_program: unsafe extern "C" fn(GlUint),
    get_uniform_location: unsafe extern "C" fn(GlUint, *const c_char) -> GlInt,
    uniform_1i: unsafe extern "C" fn(GlInt, GlInt),
    uniform_1f: unsafe extern "C" fn(GlInt, GlFloat),
    uniform_2f: unsafe extern "C" fn(GlInt, GlFloat, GlFloat),
    uniform_4f: unsafe extern "C" fn(GlInt, GlFloat, GlFloat, GlFloat, GlFloat),
    uniform_4fv: unsafe extern "C" fn(GlInt, GlSizei, *const GlFloat),
    gen_textures: unsafe extern "C" fn(GlSizei, *mut GlUint),
    delete_textures: unsafe extern "C" fn(GlSizei, *const GlUint),
    bind_texture: unsafe extern "C" fn(GlEnum, GlUint),
    tex_image_2d: unsafe extern "C" fn(
        GlEnum,
        GlInt,
        GlInt,
        GlSizei,
        GlSizei,
        GlInt,
        GlEnum,
        GlEnum,
        *const c_void,
    ),
    tex_parameteri: unsafe extern "C" fn(GlEnum, GlEnum, GlInt),
    active_texture: unsafe extern "C" fn(GlEnum),
    gen_framebuffers: unsafe extern "C" fn(GlSizei, *mut GlUint),
    delete_framebuffers: unsafe extern "C" fn(GlSizei, *const GlUint),
    bind_framebuffer: unsafe extern "C" fn(GlEnum, GlUint),
    framebuffer_texture_2d: unsafe extern "C" fn(GlEnum, GlEnum, GlEnum, GlUint, GlInt),
    check_framebuffer_status: unsafe extern "C" fn(GlEnum) -> GlEnum,
    gen_vertex_arrays: unsafe extern "C" fn(GlSizei, *mut GlUint),
    delete_vertex_arrays: unsafe extern "C" fn(GlSizei, *const GlUint),
    bind_vertex_array: unsafe extern "C" fn(GlUint),
    viewport: unsafe extern "C" fn(GlInt, GlInt, GlSizei, GlSizei),
    disable: unsafe extern "C" fn(GlEnum),
    draw_arrays: unsafe extern "C" fn(GlEnum, GlInt, GlSizei),
}

struct CStrLike(&'static [u8]);
impl CStrLike {
    const fn new(bytes: &'static [u8]) -> Self {
        Self(bytes)
    }
    fn as_ptr(&self) -> *const c_char {
        self.0.as_ptr() as *const c_char
    }
    fn as_str(&self) -> &str {
        std::str::from_utf8(&self.0[..self.0.len().saturating_sub(1)]).unwrap_or("")
    }
}

unsafe fn proc_ptr<T>(
    lookup: unsafe extern "C" fn(*const c_char) -> *mut c_void,
    name: &CStrLike,
) -> Result<T, String> {
    let ptr = lookup(name.as_ptr());
    if ptr.is_null() {
        return Err(format!("OpenGL не предоставляет {:?}", name.as_str()));
    }
    Ok(std::mem::transmute_copy(&ptr))
}

impl GlFuncs {
    pub unsafe fn load(lookup: unsafe extern "C" fn(*const c_char) -> *mut c_void) -> Result<Self, String> {
        Ok(Self {
            create_shader: proc_ptr(lookup, &CStrLike::new(b"glCreateShader\0"))?,
            shader_source: proc_ptr(lookup, &CStrLike::new(b"glShaderSource\0"))?,
            compile_shader: proc_ptr(lookup, &CStrLike::new(b"glCompileShader\0"))?,
            get_shaderiv: proc_ptr(lookup, &CStrLike::new(b"glGetShaderiv\0"))?,
            get_shader_info_log: proc_ptr(lookup, &CStrLike::new(b"glGetShaderInfoLog\0"))?,
            create_program: proc_ptr(lookup, &CStrLike::new(b"glCreateProgram\0"))?,
            attach_shader: proc_ptr(lookup, &CStrLike::new(b"glAttachShader\0"))?,
            link_program: proc_ptr(lookup, &CStrLike::new(b"glLinkProgram\0"))?,
            get_programiv: proc_ptr(lookup, &CStrLike::new(b"glGetProgramiv\0"))?,
            get_program_info_log: proc_ptr(lookup, &CStrLike::new(b"glGetProgramInfoLog\0"))?,
            delete_shader: proc_ptr(lookup, &CStrLike::new(b"glDeleteShader\0"))?,
            delete_program: proc_ptr(lookup, &CStrLike::new(b"glDeleteProgram\0"))?,
            use_program: proc_ptr(lookup, &CStrLike::new(b"glUseProgram\0"))?,
            get_uniform_location: proc_ptr(lookup, &CStrLike::new(b"glGetUniformLocation\0"))?,
            uniform_1i: proc_ptr(lookup, &CStrLike::new(b"glUniform1i\0"))?,
            uniform_1f: proc_ptr(lookup, &CStrLike::new(b"glUniform1f\0"))?,
            uniform_2f: proc_ptr(lookup, &CStrLike::new(b"glUniform2f\0"))?,
            uniform_4f: proc_ptr(lookup, &CStrLike::new(b"glUniform4f\0"))?,
            uniform_4fv: proc_ptr(lookup, &CStrLike::new(b"glUniform4fv\0"))?,
            gen_textures: proc_ptr(lookup, &CStrLike::new(b"glGenTextures\0"))?,
            delete_textures: proc_ptr(lookup, &CStrLike::new(b"glDeleteTextures\0"))?,
            bind_texture: proc_ptr(lookup, &CStrLike::new(b"glBindTexture\0"))?,
            tex_image_2d: proc_ptr(lookup, &CStrLike::new(b"glTexImage2D\0"))?,
            tex_parameteri: proc_ptr(lookup, &CStrLike::new(b"glTexParameteri\0"))?,
            active_texture: proc_ptr(lookup, &CStrLike::new(b"glActiveTexture\0"))?,
            gen_framebuffers: proc_ptr(lookup, &CStrLike::new(b"glGenFramebuffers\0"))?,
            delete_framebuffers: proc_ptr(lookup, &CStrLike::new(b"glDeleteFramebuffers\0"))?,
            bind_framebuffer: proc_ptr(lookup, &CStrLike::new(b"glBindFramebuffer\0"))?,
            framebuffer_texture_2d: proc_ptr(lookup, &CStrLike::new(b"glFramebufferTexture2D\0"))?,
            check_framebuffer_status: proc_ptr(lookup, &CStrLike::new(b"glCheckFramebufferStatus\0"))?,
            gen_vertex_arrays: proc_ptr(lookup, &CStrLike::new(b"glGenVertexArrays\0"))?,
            delete_vertex_arrays: proc_ptr(lookup, &CStrLike::new(b"glDeleteVertexArrays\0"))?,
            bind_vertex_array: proc_ptr(lookup, &CStrLike::new(b"glBindVertexArray\0"))?,
            viewport: proc_ptr(lookup, &CStrLike::new(b"glViewport\0"))?,
            disable: proc_ptr(lookup, &CStrLike::new(b"glDisable\0"))?,
            draw_arrays: proc_ptr(lookup, &CStrLike::new(b"glDrawArrays\0"))?,
        })
    }
}

pub const VS_QUAD: &str = r#"#version 150
out vec2 v_uv;
void main() {
    vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    v_uv = pos;
    gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
"#;

/// Универсальный проход уменьшения (поддерживает и полнооконную сцену, и подпрямоугольник видео для Ambient).
pub const FS_DOWNSCALE: &str = r#"#version 150
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_tex;
uniform vec4 u_bounds;     // left, top, width, height in [0..1] top-left space
uniform vec2 u_src_size;   // source rect size in pixels

vec4 sample_subrect(vec2 uv_bl) {
    vec2 local_tl = vec2(uv_bl.x, 1.0 - uv_bl.y);
    vec2 win_tl = clamp(u_bounds.xy + local_tl * u_bounds.zw, u_bounds.xy, u_bounds.xy + u_bounds.zw);
    vec2 tex_uv = vec2(win_tl.x, 1.0 - win_tl.y);
    return texture(u_tex, clamp(tex_uv, vec2(0.0), vec2(1.0)));
}

void main() {
    vec2 pt = 1.0 / max(u_src_size, vec2(1.0));
    int n = clamp(int(ceil(u_src_size.y / 540.0)), 2, 4);
    vec4 sum = vec4(0.0);
    for (int y = 0; y < n; y++) {
        for (int x = 0; x < n; x++) {
            vec2 o = (vec2(float(x), float(y)) - 0.5 * float(n - 1)) * 2.0;
            sum += sample_subrect(v_uv + o * pt);
        }
    }
    fragColor = sum / float(n * n);
}
"#;

pub const FS_BLUR_H: &str = r#"#version 150
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_tex;
uniform vec2 u_pt;
uniform float u_step_scale;
void main() {
    const float w[6] = float[](0.13304, 0.23238, 0.13539, 0.05118, 0.01254, 0.00199);
    const float o[6] = float[](0.0, 1.4584, 3.4040, 5.3518, 7.3029, 9.2582);
    float step_x = u_pt.x * u_step_scale;
    vec4 c = texture(u_tex, v_uv) * w[0];
    for (int i = 1; i < 6; i++) {
        vec2 d = vec2(o[i] * step_x, 0.0);
        c += (texture(u_tex, v_uv + d) + texture(u_tex, v_uv - d)) * w[i];
    }
    fragColor = c;
}
"#;

pub const FS_BLUR_V: &str = r#"#version 150
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_tex;
uniform vec2 u_pt;
uniform float u_step_scale;
void main() {
    const float w[6] = float[](0.13304, 0.23238, 0.13539, 0.05118, 0.01254, 0.00199);
    const float o[6] = float[](0.0, 1.4584, 3.4040, 5.3518, 7.3029, 9.2582);
    float step_y = u_pt.y * u_step_scale;
    vec4 c = texture(u_tex, v_uv) * w[0];
    for (int i = 1; i < 6; i++) {
        vec2 d = vec2(0.0, o[i] * step_y);
        c += (texture(u_tex, v_uv + d) + texture(u_tex, v_uv - d)) * w[i];
    }
    fragColor = c;
}
"#;

/// GPU-шейдер подсветки чёрных полос (режимы Blur и AmbiLight из `origin/Ambient`).
pub const FS_AMBIENT: &str = r#"#version 150
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_raw;
uniform sampler2D u_amb;
uniform vec2 u_win_size;    // full window size in px
uniform vec4 u_margins;     // ml, mt, mr, mb in px
uniform float u_mode;       // 1.0 = Blur, 2.0 = Ambilight
uniform float u_fade;       // [0..1]
uniform float u_dither;     // dither amplitude in [0..3]
uniform vec4 u_dirs;        // top, bottom, left, right (0 or 1)
uniform float u_hdr_dim;    // 0 or 1

float smootherstep01(float x) {
    float t = clamp(x, 0.0, 1.0);
    return t * t * t * (t * (6.0 * t - 15.0) + 10.0);
}

float smoothstep_range(float e0, float e1, float x) {
    float span = max(e1 - e0, 1e-5);
    float t = clamp((x - e0) / span, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

float compute_dir_weight(float dx, float dy, bool h_on, bool v_on) {
    if (!h_on && !v_on) return 0.0;
    if (dx <= 0.0) return v_on ? 1.0 : 0.0;
    if (dy <= 0.0) return h_on ? 1.0 : 0.0;
    if (h_on && v_on) return 1.0;
    float ratio = dy / max(dx + dy, 1e-5);
    float b = smoothstep_range(0.25, 0.75, ratio);
    return v_on ? b : (1.0 - b);
}

void main() {
    vec4 raw = texture(u_raw, v_uv);
    vec2 tl = vec2(v_uv.x, 1.0 - v_uv.y);
    vec2 p = tl * u_win_size;

    float ml = u_margins.x >= 2.0 ? u_margins.x : 0.0;
    float mt = u_margins.y >= 2.0 ? u_margins.y : 0.0;
    float mr = u_margins.z >= 2.0 ? u_margins.z : 0.0;
    float mb = u_margins.w >= 2.0 ? u_margins.w : 0.0;

    float x1 = ml;
    float x2 = max(x1, u_win_size.x - mr);
    float y1 = mt;
    float y2 = max(y1, u_win_size.y - mb);

    float dx_left = p.x < x1 ? (x1 - p.x) : 0.0;
    float dx_right = p.x > x2 ? (p.x - x2) : 0.0;
    float dy_top = p.y < y1 ? (y1 - p.y) : 0.0;
    float dy_bottom = p.y > y2 ? (p.y - y2) : 0.0;
    float dx = dx_left + dx_right;
    float dy = dy_top + dy_bottom;

    if (dx <= 0.0 && dy <= 0.0) {
        fragColor = raw;
        return;
    }

    float bw = clamp((x2 - x1) / max(u_win_size.x, 1.0), 1e-4, 1.0);
    float bh = clamp((y2 - y1) / max(u_win_size.y, 1.0), 1e-4, 1.0);
    vec2 cover_tl = vec2(
        0.5 + (tl.x - 0.5) * bh,
        0.5 + (tl.y - 0.5) * bw
    );
    vec2 amb_uv = clamp(vec2(cover_tl.x, 1.0 - cover_tl.y), vec2(0.002), vec2(0.998));
    vec3 amb_rgb = texture(u_amb, amb_uv).rgb;

    if (u_mode < 1.5) {
        if (u_hdr_dim > 0.5) {
            amb_rgb *= 0.80;
        }
        float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        amb_rgb = clamp(amb_rgb + (ign - 0.5) * 1.5 / 255.0, 0.0, 1.0);
        fragColor = vec4(amb_rgb, 1.0);
        return;
    }

    bool h_on = dx_left > 0.0 ? (u_dirs.z > 0.5) : (dx_right > 0.0 ? (u_dirs.w > 0.5) : true);
    bool v_on = dy_top > 0.0 ? (u_dirs.x > 0.5) : (dy_bottom > 0.0 ? (u_dirs.y > 0.5) : true);
    float dir_weight = compute_dir_weight(dx, dy, h_on, v_on);
    if (dir_weight <= 0.0) {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    float ux = dx_left > 0.0 ? (ml > 0.0 ? dx_left / ml : 1.0) : (dx_right > 0.0 ? (mr > 0.0 ? dx_right / mr : 1.0) : 0.0);
    float uy = dy_top > 0.0 ? (mt > 0.0 ? dy_top / mt : 1.0) : (dy_bottom > 0.0 ? (mb > 0.0 ? dy_bottom / mb : 1.0) : 0.0);

    float vw = max(x2 - x1, 1.0);
    float vh = max(y2 - y1, 1.0);
    if (ml == 0.0 && mr == 0.0 && dy > 0.0) {
        float nx = abs(p.x - (x1 + vw * 0.5)) / (vw * 0.5);
        if (nx > 0.55) {
            float edge = (nx - 0.55) / 0.45;
            ux = 0.15 * edge * edge * min(1.0, uy * 1.1);
        }
    } else if (mt == 0.0 && mb == 0.0 && dx > 0.0) {
        float ny = abs(p.y - (y1 + vh * 0.5)) / (vh * 0.5);
        if (ny > 0.55) {
            float edge = (ny - 0.55) / 0.45;
            uy = 0.15 * edge * edge * min(1.0, ux * 1.1);
        }
    }

    float dist = length(vec2(ux, uy));
    float d_clamped = clamp(dist, 0.0, 1.0);
    float base_decay = 0.85 + pow(1.0 - clamp(u_fade, 0.0, 1.0), 1.35) * 4.2;
    float decay_k = u_hdr_dim > 0.5 ? (base_decay + 0.9) : base_decay;
    float min_floor = u_hdr_dim > 0.5 ? 0.08 : 0.10;

    float sm = smootherstep01(d_clamped);
    float perceived = (1.0 - sm) * exp(-decay_k * pow(max(d_clamped, 1e-5), 1.75));
    if (u_hdr_dim > 0.5) {
        perceived *= (1.0 - 0.2 * sm);
    }
    float base_trans = perceived > 0.0 ? pow(perceived, 1.0 / 2.2) : 0.0;
    float transmittance = dist >= 1.0 ? min_floor : (min_floor + (1.0 - min_floor) * base_trans);
    if (dir_weight < 1.0) {
        transmittance *= pow(dir_weight, 1.0 / 2.2);
    }

    vec3 lit = amb_rgb * transmittance;
    if (u_dither > 0.0) {
        float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        lit = clamp(lit + (ign - 0.5) * u_dither / 255.0, 0.0, 1.0);
    }
    fragColor = vec4(lit, 1.0);
}
"#;

/// Полнооконный шейдер композитинга Liquid Glass (порт `floating_glass.glsl`).
pub const FS_COMPOSITE: &str = r#"#version 150
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_scene;
uniform sampler2D u_a;
uniform sampler2D u_c;

uniform vec2 u_scene_size;
uniform vec2 u_blur_pt;
uniform float u_blur;
uniform float u_refraction;
uniform float u_disp;
uniform float u_unit;
uniform vec4 u_top;         // y, h, a, 0
uniform vec4 u_tint;        // r, g, b, a
uniform int u_slot_count;
uniform vec4 u_slot_rect[24];
uniform vec4 u_slot_meta[24];

vec4 HOOKED_tex(vec2 hp) {
    vec2 tex_uv = clamp(vec2(hp.x, 1.0 - hp.y), vec2(0.0), vec2(1.0));
    return texture(u_scene, tex_uv);
}

vec4 MZG_A_tex(vec2 hp) {
    vec2 tex_uv = clamp(vec2(hp.x, 1.0 - hp.y), vec2(0.0), vec2(1.0));
    return texture(u_a, tex_uv);
}

vec4 MZG_C_tex(vec2 hp) {
    vec2 tex_uv = clamp(vec2(hp.x, 1.0 - hp.y), vec2(0.0), vec2(1.0));
    return texture(u_c, tex_uv);
}

float mzg_box_n(vec2 p, float x, float y, float w, float h, float r, out float mh, out float d_bevel, out vec2 bn) {
    vec2 half_size = 0.5 * vec2(w, h) * u_scene_size;
    vec2 rel = p - (vec2(x, y) * u_scene_size + half_size);
    vec2 abs_rel = abs(rel);
    if (abs_rel.x >= half_size.x + 3.0 || abs_rel.y >= half_size.y + 3.0) {
        mh = 32.0;
        d_bevel = 1e6;
        bn = vec2(0.0, -1.0);
        return 1e6;
    }
    mh = min(half_size.x, half_size.y);
    float rad = min(r * u_scene_size.y, mh);
    vec2 inner = max(half_size - rad, vec2(0.0));
    vec2 q = abs_rel - inner;
    vec2 w_out = max(q, 0.0);
    float out_len = length(w_out);
    float qm = max(q.x, q.y);
    float d = out_len + min(qm, 0.0) - rad;
    if (d >= 2.0) {
        d_bevel = 1e6;
        bn = vec2(0.0, -1.0);
        return d;
    }

    vec2 neg_q = max(-q, 0.0);
    float neg_r = (neg_q.x * neg_q.y) / max(length(neg_q), 1e-4);
    float ridge = mix(min(neg_q.x, neg_q.y), neg_r, 0.85);
    d_bevel = out_len - ridge - rad;

    vec2 k_ax = max(vec2(6.0), 0.36 * half_size);
    vec2 s_smooth = rel / sqrt(rel * rel + k_ax * k_ax);
    float k_n = clamp(max(4.5, 0.25 * mh), 4.5, 11.0);
    vec2 soft_q = w_out + k_n * log(1.0 + exp(-abs(q) / k_n));
    vec2 raw_bn = s_smooth * soft_q;
    bn = raw_bn / sqrt(dot(raw_bn, raw_bn) + 0.25);
    return d;
}

void mzg_sdf_full(
    vec2 p,
    out float d, out float d_bevel, out float a, out float f, out float mh, out vec2 n,
    out float d_sub, out float d_bev_sub, out float a_sub, out float mh_sub, out vec2 n_sub
) {
    float k, kmh, kd_bev;
    vec2 kn;
    d = 1e6;
    d_bevel = 1e6;
    a = 1.0;
    f = 0.0;
    mh = 32.0;
    n = vec2(0.0, -1.0);
    d_sub = 1e6;
    d_bev_sub = 1e6;
    a_sub = 1.0;
    mh_sub = 32.0;
    n_sub = vec2(0.0, -1.0);
    for (int i = 0; i < u_slot_count; i++) {
        vec4 sr = u_slot_rect[i];
        if (sr.z > 0.0) {
            vec4 sm = u_slot_meta[i];
            k = mzg_box_n(p, sr.x, sr.y, sr.z, sr.w, sm.x, kmh, kd_bev, kn);
            if (sm.z < 1.5) {
                if (k < d) { d = k; d_bevel = kd_bev; a = sm.y; f = sm.z; mh = kmh; n = kn; }
            } else {
                if (k < d_sub) { d_sub = k; d_bev_sub = kd_bev; a_sub = sm.y; mh_sub = kmh; n_sub = kn; }
            }
        }
    }
}

vec3 mzg_sample_glass(
    vec2 p,
    float d_val,
    float d_bev,
    float frost_val,
    float mh,
    vec2 n,
    float u,
    float user_blur,
    vec3 tint_rgb,
    float tint_a,
    float is_nested
) {
    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    float max_thick = mix(28.0, 16.0, is_nested);
    float half_ratio = mix(0.72, 0.58, is_nested);
    float thickness = min(mh * half_ratio, max_thick * u);
    float rim_t = clamp(1.0 + d_bev / max(thickness, 1.0), 0.0, 1.0);
    float bevel_smooth = rim_t * rim_t * (3.0 - 2.0 * rim_t);
    float n_cos = bevel_smooth * (0.88 + 0.12 * rim_t);
    float n_cos2 = n_cos * n_cos;
    float n_sin = sqrt(max(1.0 - n_cos2 * 0.82, 0.06));
    vec3 normal = normalize(vec3(n * n_cos, n_sin));

    vec3 refract_vec = refract(vec3(0.0, 0.0, -1.0), normal, 1.0 / 1.52);
    float dome_h = thickness * sqrt(max(1.0 - bevel_smooth * bevel_smooth, 0.0));
    float length_mul = mix(7.5, 6.0, is_nested);
    float refract_length = (dome_h + length_mul * thickness) / max(-refract_vec.z, 0.20);
    float blur_lens_boost = 1.0 + 0.35 * user_blur * bevel_smooth;
    float disp_gain = mix(0.55, 0.52, is_nested);
    float refract_scale = clamp(u_refraction, 0.0, 2.5);
    float refract_factor = clamp(refract_scale, 0.0, 1.0);
    vec2 disp_vec = refract_vec.xy * refract_length * (disp_gain * refract_scale * blur_lens_boost);

    vec2 q = clamp((p + disp_vec) / u_scene_size, vec2(0.0), vec2(1.0));
    float disp_scale = clamp(u_disp, 0.0, 2.5);
    float chroma_damp = 1.0 / max(1.0, sqrt(refract_scale));
    vec2 chroma_vec = disp_vec * (mix(0.095, 0.082, is_nested) * bevel_smooth * chroma_damp * disp_scale);
    vec2 qR = clamp((p + disp_vec - chroma_vec) / u_scene_size, vec2(0.0), vec2(1.0));
    vec2 qB = clamp((p + disp_vec + chroma_vec) / u_scene_size, vec2(0.0), vec2(1.0));

    float frost_blend = clamp(frost_val, 0.0, 1.0);
    float raw_bevel_atten = mix(1.0 - 0.88 * bevel_smooth, 1.0 - 0.72 * bevel_smooth, frost_blend);
    float bevel_atten = mix(1.0, raw_bevel_atten, refract_factor);
    float spread = user_blur * (1.28 + 0.95 * frost_blend) * bevel_atten;
    vec2 s1 = vec2(1.0, 0.0) * spread * u_blur_pt;
    vec2 s2 = vec2(0.0, 1.0) * spread * u_blur_pt;
    vec2 s3 = vec2(0.7071, 0.7071) * spread * u_blur_pt;
    vec2 s4 = vec2(-0.7071, 0.7071) * spread * u_blur_pt;

    vec2 rim_streak = n * (bevel_smooth * 0.90 * user_blur * refract_factor) * u_blur_pt;
    vec3 blur_center = vec3(MZG_C_tex(qR).r, MZG_C_tex(q).g, MZG_C_tex(qB).b);
    vec3 blur_edge = 0.5 * (
        vec3(MZG_C_tex(qR + rim_streak).r, MZG_C_tex(q + rim_streak).g, MZG_C_tex(qB + rim_streak).b) +
        vec3(MZG_C_tex(qR - rim_streak).r, MZG_C_tex(q - rim_streak).g, MZG_C_tex(qB - rim_streak).b)
    );
    vec3 inner_ring = (
        vec3(MZG_C_tex(qR + s1 * 0.5).r, MZG_C_tex(q + s1 * 0.5).g, MZG_C_tex(qB + s1 * 0.5).b) +
        vec3(MZG_C_tex(qR - s1 * 0.5).r, MZG_C_tex(q - s1 * 0.5).g, MZG_C_tex(qB - s1 * 0.5).b) +
        vec3(MZG_C_tex(qR + s2 * 0.5).r, MZG_C_tex(q + s2 * 0.5).g, MZG_C_tex(qB + s2 * 0.5).b) +
        vec3(MZG_C_tex(qR - s2 * 0.5).r, MZG_C_tex(q - s2 * 0.5).g, MZG_C_tex(qB - s2 * 0.5).b)
    ) * 0.25;
    vec3 outer_ring = (
        MZG_C_tex(q + s1).rgb + MZG_C_tex(q - s1).rgb +
        MZG_C_tex(q + s2).rgb + MZG_C_tex(q - s2).rgb +
        MZG_C_tex(q + s3).rgb + MZG_C_tex(q - s3).rgb +
        MZG_C_tex(q + s4).rgb + MZG_C_tex(q - s4).rgb
    ) * 0.125;
    vec3 ring_g = mix(inner_ring, outer_ring, 0.58);

    float ring_weight = clamp(user_blur * (0.74 + 0.22 * frost_blend) * bevel_atten, 0.0, 0.92);
    vec3 base_glass = mix(blur_center, blur_edge, 0.38 * bevel_smooth);
    vec3 blur_g = mix(base_glass, ring_g, ring_weight);

    vec3 lens_col = vec3(MZG_A_tex(qR).r, MZG_A_tex(q).g, MZG_A_tex(qB).b);
    float edge_clarity = (bevel_smooth * bevel_smooth) * 0.22 * refract_factor * mix(1.0, 0.65, is_nested);
    vec3 g = mix(blur_g, lens_col, edge_clarity);
    if (user_blur < 0.15) {
        vec3 sharp_col = vec3(HOOKED_tex(qR).r, HOOKED_tex(q).g, HOOKED_tex(qB).b);
        g = mix(sharp_col, g, smoothstep(0.0, 0.15, user_blur));
    }

    float l = dot(g, luma);
    g = clamp(mix(vec3(l), g, 1.36), 0.0, 1.0);

    float under = dot(blur_g, luma);
    float bright_norm = smoothstep(0.34, 0.96, under);
    float bright_damp = mix(0.22, 0.30, frost_blend) * bright_norm;
    // Мягкий подъём глубоких теней (включая абсолютно чёрные полосы кадра без резких швов)
    float deep_black = (1.0 - smoothstep(0.0, 0.035, under)) * mix(0.22, 0.12, is_nested);
    float dark_boost = max(
        (1.0 - smoothstep(0.04, 0.45, under)) * mix(0.045, 0.02, tint_a) * mix(1.0, 0.65, is_nested),
        deep_black
    );
    g = g * (1.0 - bright_damp);
    g = mix(g, max(g * 1.6, vec3(0.11, 0.13, 0.17)), dark_boost);
    if (is_nested > 0.5) {
        g *= mix(0.96, 0.87, bright_norm);
    }

    if (tint_a > 0.005) {
        vec3 tint_filter_target = clamp(tint_rgb * 1.62 + vec3(0.16), 0.0, 1.0);
        float filter_strength = clamp(
            mix(0.56, 0.70, bright_norm) * tint_a * mix(1.0, 1.06, is_nested),
            0.0,
            0.80
        );
        vec3 glass_filter = mix(vec3(1.0), tint_filter_target, filter_strength);
        g *= glass_filter;
        float pigment_base = mix(0.13, 0.095, smoothstep(0.05, 0.75, under)) * mix(1.0, 1.14, is_nested);
        float bevel_protect = 1.0 - 0.50 * bevel_smooth;
        float crystal_scatter = tint_a * pigment_base * bevel_protect;
        g = mix(g, tint_rgb, crystal_scatter);
    } else {
        float neutral_smoke = (
            0.10 * bright_norm * (0.40 + 0.60 * frost_blend) +
            0.06 * is_nested * mix(0.25, 1.0, bright_norm)
        ) * (1.0 - 0.50 * bevel_smooth);
        g = mix(g, vec3(0.12, 0.14, 0.17), clamp(neutral_smoke, 0.0, 0.16));
    }

    float light_dir = dot(n, normalize(vec2(-0.55, -0.83)));
    float fp = max(light_dir, 0.0);
    float fn = max(-light_dir, 0.0);
    float d_u = d_val / max(u, 0.5);
    float rim_line = exp(-2.2 * (d_u + 0.75) * (d_u + 0.75));
    float spec_top = pow(fp, 1.9) * 0.46;
    float spec_bot = pow(fn, 2.2) * 0.22;
    float rim_highlight = rim_line * (0.08 + spec_top + spec_bot);
    float inner_glow = pow(rim_t, 2.4) * 0.032 * (0.45 + 0.55 * abs(light_dir));
    float sheen = 0.032 * clamp(refract_scale, 0.0, 1.4) * (n_cos2 * bevel_smooth);
    float scene_light_gain = mix(0.34, 1.0, smoothstep(0.03, 0.44, under));
    float bright_guard = mix(1.0, 0.62, smoothstep(0.45, 0.95, under));
    vec3 scene_edge_tint = mix(clamp(g * 1.45 + vec3(0.16), 0.0, 1.0), vec3(1.0), 0.28);
    vec3 rim_tint = tint_a > 0.005
        ? mix(scene_edge_tint, clamp(tint_rgb * 1.50 + vec3(0.28), 0.0, 1.0), 0.42 * tint_a)
        : scene_edge_tint;
    float layer_gain = mix(1.0, 0.62, is_nested);
    g += layer_gain * scene_light_gain * bright_guard * rim_tint * (rim_highlight * 0.55 + inner_glow + sheen);

    return g;
}

void main() {
    vec4 raw = texture(u_scene, v_uv);
    vec2 hp = vec2(v_uv.x, 1.0 - v_uv.y);

    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    vec2 p = hp * u_scene_size;
    float u = max(u_unit * u_scene_size.y, 0.25);

    float d, d_bevel, alpha, frost, min_half;
    vec2 n;
    float d_sub, d_bev_sub, a_sub, mh_sub;
    vec2 n_sub;
    mzg_sdf_full(p, d, d_bevel, alpha, frost, min_half, n, d_sub, d_bev_sub, a_sub, mh_sub, n_sub);

    float aa_base = max(length(vec2(dFdx(d), dFdy(d))), 0.75);
    float aa_sub = max(length(vec2(dFdx(d_sub), dFdy(d_sub))), 0.75);

    float user_blur = clamp(u_blur, 0.0, 1.0);
    bool in_top = (u_top.y > 0.0 && u_top.z > 0.005 && hp.y >= u_top.x && hp.y <= u_top.x + u_top.y);

    if (d >= 0.5 && d_sub >= 0.5 && !in_top) {
        fragColor = raw;
        return;
    }

    vec3 out_rgb = raw.rgb;
    if (in_top && user_blur > 0.005) {
        float rt = clamp((hp.y - u_top.x) / max(u_top.y, 1e-5), 0.0, 1.0);
        float top_band = 1.0 - smoothstep(0.70, 1.0, rt);
        if (top_band > 0.001) {
            vec3 tc_center = MZG_C_tex(hp).rgb;
            vec3 top_g = tc_center;
            float top_spread = user_blur * 1.30;
            if (top_spread > 0.08) {
                vec2 ts1 = vec2(1.0, 0.0) * top_spread * u_blur_pt;
                vec2 ts2 = vec2(0.0, 1.0) * top_spread * u_blur_pt;
                vec2 ts3 = vec2(0.7071, 0.7071) * top_spread * u_blur_pt;
                vec2 ts4 = vec2(-0.7071, 0.7071) * top_spread * u_blur_pt;
                vec3 tc_ring = (
                    MZG_C_tex(hp + ts1).rgb + MZG_C_tex(hp - ts1).rgb +
                    MZG_C_tex(hp + ts2).rgb + MZG_C_tex(hp - ts2).rgb +
                    MZG_C_tex(hp + ts3).rgb + MZG_C_tex(hp - ts3).rgb +
                    MZG_C_tex(hp + ts4).rgb + MZG_C_tex(hp - ts4).rgb
                ) * 0.125;
                top_g = mix(tc_center, tc_ring, clamp(0.70 * user_blur, 0.0, 0.70));
            }
            float top_under = dot(top_g, luma);
            float top_scrim = 0.05 + 0.16 * smoothstep(0.35, 0.95, top_under);
            top_g *= (1.0 - top_scrim);
            if (u_tint.a > 0.005) {
                vec3 top_tint = u_tint.rgb;
                vec3 top_filter = mix(vec3(1.0), clamp(top_tint * 1.50 + vec3(0.24), 0.0, 1.0), 0.38 * u_tint.a);
                top_g *= top_filter;
                float top_scatter = u_tint.a * 0.05 * (1.0 - 0.55 * smoothstep(0.10, 0.65, top_under));
                top_g = mix(top_g, top_tint, top_scatter);
            }
            float edge_alpha = top_band * smoothstep(0.0, 0.10, user_blur) * (u_top.z * 0.92);
            out_rgb = mix(out_rgb, top_g, edge_alpha);
        }
    }

    vec3 tint_rgb = u_tint.rgb;
    float tint_a = clamp(u_tint.a, 0.0, 1.0);

    if (d < 0.5) {
        vec3 g_base = mzg_sample_glass(p, d, d_bevel, frost, min_half, n, u, user_blur, tint_rgb, tint_a, 0.0);
        float m = clamp(0.5 - d / aa_base, 0.0, 1.0) * alpha;
        out_rgb = mix(out_rgb, g_base, m);
    }

    if (d_sub < 0.5) {
        vec3 g_sub = mzg_sample_glass(p, d_sub, d_bev_sub, 1.0, mh_sub, n_sub, u, user_blur, tint_rgb, tint_a, 1.0);
        float m_sub = clamp(0.5 - d_sub / aa_sub, 0.0, 1.0) * a_sub;
        out_rgb = mix(out_rgb, g_sub, m_sub);
    }

    float ign = fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    out_rgb = clamp(out_rgb + (ign - 0.5) / 255.0, 0.0, 1.0);
    fragColor = vec4(out_rgb, raw.a);
}
"#;

struct FboTarget {
    fbo: GlUint,
    tex: GlUint,
    w: i32,
    h: i32,
}

impl FboTarget {
    fn empty() -> Self {
        Self { fbo: 0, tex: 0, w: 0, h: 0 }
    }

    unsafe fn ensure(&mut self, gl: &GlFuncs, w: i32, h: i32) -> Result<(), String> {
        let w = w.max(1);
        let h = h.max(1);
        if self.fbo != 0 && self.w == w && self.h == h {
            return Ok(());
        }
        self.destroy(gl);
        let mut tex = 0;
        let mut fbo = 0;
        (gl.gen_textures)(1, &mut tex);
        (gl.bind_texture)(GL_TEXTURE_2D, tex);
        (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        (gl.tex_image_2d)(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, std::ptr::null());

        (gl.gen_framebuffers)(1, &mut fbo);
        (gl.bind_framebuffer)(GL_FRAMEBUFFER, fbo);
        (gl.framebuffer_texture_2d)(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
        let status = (gl.check_framebuffer_status)(GL_FRAMEBUFFER);
        (gl.bind_framebuffer)(GL_FRAMEBUFFER, 0);
        if status != GL_FRAMEBUFFER_COMPLETE {
            (gl.delete_framebuffers)(1, &fbo);
            (gl.delete_textures)(1, &tex);
            return Err(format!("FBO не завершён: 0x{status:x}"));
        }
        self.fbo = fbo;
        self.tex = tex;
        self.w = w;
        self.h = h;
        Ok(())
    }

    unsafe fn destroy(&mut self, gl: &GlFuncs) {
        if self.fbo != 0 {
            (gl.delete_framebuffers)(1, &self.fbo);
            self.fbo = 0;
        }
        if self.tex != 0 {
            (gl.delete_textures)(1, &self.tex);
            self.tex = 0;
        }
        self.w = 0;
        self.h = 0;
    }
}

unsafe fn compile_shader(gl: &GlFuncs, kind: GlEnum, label: &str, source: &str) -> Result<GlUint, String> {
    let shader = (gl.create_shader)(kind);
    let c_src = CString::new(source).map_err(|e| e.to_string())?;
    let ptr = c_src.as_ptr();
    (gl.shader_source)(shader, 1, &ptr, std::ptr::null());
    (gl.compile_shader)(shader);
    let mut ok = 0;
    (gl.get_shaderiv)(shader, GL_COMPILE_STATUS, &mut ok);
    if ok == 0 {
        let mut len = 0;
        let mut buf = vec![0u8; 2048];
        (gl.get_shader_info_log)(shader, buf.len() as GlSizei, &mut len, buf.as_mut_ptr() as *mut c_char);
        (gl.delete_shader)(shader);
        let msg = String::from_utf8_lossy(&buf[..len.max(0) as usize]).to_string();
        return Err(format!("Ошибка компиляции шейдера {label}: {msg}"));
    }
    Ok(shader)
}

unsafe fn link_program(gl: &GlFuncs, label: &str, vs_src: &str, fs_src: &str) -> Result<GlUint, String> {
    let vs = compile_shader(gl, GL_VERTEX_SHADER, &format!("{label}:VS"), vs_src)?;
    let fs = match compile_shader(gl, GL_FRAGMENT_SHADER, &format!("{label}:FS"), fs_src) {
        Ok(s) => s,
        Err(err) => {
            (gl.delete_shader)(vs);
            return Err(err);
        }
    };
    let prog = (gl.create_program)();
    (gl.attach_shader)(prog, vs);
    (gl.attach_shader)(prog, fs);
    (gl.link_program)(prog);
    (gl.delete_shader)(vs);
    (gl.delete_shader)(fs);
    let mut ok = 0;
    (gl.get_programiv)(prog, GL_LINK_STATUS, &mut ok);
    if ok == 0 {
        let mut len = 0;
        let mut buf = vec![0u8; 2048];
        (gl.get_program_info_log)(prog, buf.len() as GlSizei, &mut len, buf.as_mut_ptr() as *mut c_char);
        (gl.delete_program)(prog);
        let msg = String::from_utf8_lossy(&buf[..len.max(0) as usize]).to_string();
        return Err(format!("Ошибка линковки программы {label}: {msg}"));
    }
    Ok(prog)
}

pub struct GlassPipeline {
    gl: GlFuncs,
    vao: GlUint,
    prog_down: GlUint,
    prog_blur_h: GlUint,
    prog_blur_v: GlUint,
    prog_ambient: GlUint,
    prog_comp: GlUint,
    raw_target: FboTarget,
    scene_target: FboTarget,
    amb_a_target: FboTarget,
    amb_b_target: FboTarget,
    a_target: FboTarget,
    b_target: FboTarget,
    c_target: FboTarget,
    // Downscale uniforms
    u_down_tex: GlInt,
    u_down_bounds: GlInt,
    u_down_src_size: GlInt,
    // Blur H/V uniforms
    u_bh_tex: GlInt,
    u_bh_pt: GlInt,
    u_bh_step_scale: GlInt,
    u_bv_tex: GlInt,
    u_bv_pt: GlInt,
    u_bv_step_scale: GlInt,
    // Ambient uniforms
    u_amb_raw: GlInt,
    u_amb_tex: GlInt,
    u_amb_win_size: GlInt,
    u_amb_margins: GlInt,
    u_amb_mode: GlInt,
    u_amb_fade: GlInt,
    u_amb_dither: GlInt,
    u_amb_dirs: GlInt,
    u_amb_hdr_dim: GlInt,
    // Composite uniforms
    u_comp_scene: GlInt,
    u_comp_a: GlInt,
    u_comp_c: GlInt,
    u_comp_scene_size: GlInt,
    u_comp_blur_pt: GlInt,
    u_comp_blur: GlInt,
    u_comp_refraction: GlInt,
    u_comp_disp: GlInt,
    u_comp_unit: GlInt,
    u_comp_top: GlInt,
    u_comp_tint: GlInt,
    u_comp_slot_count: GlInt,
    u_comp_slot_rect: GlInt,
    u_comp_slot_meta: GlInt,
}

impl GlassPipeline {
    pub unsafe fn new(gl: GlFuncs) -> Result<Self, String> {
        let prog_down = link_program(&gl, "downscale", VS_QUAD, FS_DOWNSCALE)?;
        let prog_blur_h = link_program(&gl, "blur_h", VS_QUAD, FS_BLUR_H)?;
        let prog_blur_v = link_program(&gl, "blur_v", VS_QUAD, FS_BLUR_V)?;
        let prog_ambient = link_program(&gl, "ambient", VS_QUAD, FS_AMBIENT)?;
        let prog_comp = link_program(&gl, "composite", VS_QUAD, FS_COMPOSITE)?;

        let mut vao = 0;
        (gl.gen_vertex_arrays)(1, &mut vao);

        let loc = |prog: GlUint, name: &[u8]| (gl.get_uniform_location)(prog, name.as_ptr() as *const c_char);

        Ok(Self {
            vao,
            u_down_tex: loc(prog_down, b"u_tex\0"),
            u_down_bounds: loc(prog_down, b"u_bounds\0"),
            u_down_src_size: loc(prog_down, b"u_src_size\0"),
            u_bh_tex: loc(prog_blur_h, b"u_tex\0"),
            u_bh_pt: loc(prog_blur_h, b"u_pt\0"),
            u_bh_step_scale: loc(prog_blur_h, b"u_step_scale\0"),
            u_bv_tex: loc(prog_blur_v, b"u_tex\0"),
            u_bv_pt: loc(prog_blur_v, b"u_pt\0"),
            u_bv_step_scale: loc(prog_blur_v, b"u_step_scale\0"),
            u_amb_raw: loc(prog_ambient, b"u_raw\0"),
            u_amb_tex: loc(prog_ambient, b"u_amb\0"),
            u_amb_win_size: loc(prog_ambient, b"u_win_size\0"),
            u_amb_margins: loc(prog_ambient, b"u_margins\0"),
            u_amb_mode: loc(prog_ambient, b"u_mode\0"),
            u_amb_fade: loc(prog_ambient, b"u_fade\0"),
            u_amb_dither: loc(prog_ambient, b"u_dither\0"),
            u_amb_dirs: loc(prog_ambient, b"u_dirs\0"),
            u_amb_hdr_dim: loc(prog_ambient, b"u_hdr_dim\0"),
            u_comp_scene: loc(prog_comp, b"u_scene\0"),
            u_comp_a: loc(prog_comp, b"u_a\0"),
            u_comp_c: loc(prog_comp, b"u_c\0"),
            u_comp_scene_size: loc(prog_comp, b"u_scene_size\0"),
            u_comp_blur_pt: loc(prog_comp, b"u_blur_pt\0"),
            u_comp_blur: loc(prog_comp, b"u_blur\0"),
            u_comp_refraction: loc(prog_comp, b"u_refraction\0"),
            u_comp_disp: loc(prog_comp, b"u_disp\0"),
            u_comp_unit: loc(prog_comp, b"u_unit\0"),
            u_comp_top: loc(prog_comp, b"u_top\0"),
            u_comp_tint: loc(prog_comp, b"u_tint\0"),
            u_comp_slot_count: loc(prog_comp, b"u_slot_count\0"),
            u_comp_slot_rect: loc(prog_comp, b"u_slot_rect[0]\0"),
            u_comp_slot_meta: loc(prog_comp, b"u_slot_meta[0]\0"),
            prog_down,
            prog_blur_h,
            prog_blur_v,
            prog_ambient,
            prog_comp,
            raw_target: FboTarget::empty(),
            scene_target: FboTarget::empty(),
            amb_a_target: FboTarget::empty(),
            amb_b_target: FboTarget::empty(),
            a_target: FboTarget::empty(),
            b_target: FboTarget::empty(),
            c_target: FboTarget::empty(),
            gl,
        })
    }

    pub unsafe fn prepare_raw_fbo(&mut self, w: i32, h: i32) -> Result<GlInt, String> {
        self.raw_target.ensure(&self.gl, w, h)?;
        Ok(self.raw_target.fbo as GlInt)
    }

    pub unsafe fn render_postprocess(
        &mut self,
        out_fbo: GlInt,
        full_w: i32,
        full_h: i32,
        glass: &LinuxGlassUniforms,
        ambient: &LinuxAmbientUniforms,
        metrics: &LinuxVideoMetrics,
    ) {
        let full_w = full_w.max(1);
        let full_h = full_h.max(1);
        let run_ambient = ambient.mode > 0 && metrics.has_bars();
        let run_glass = glass.active;

        if !run_ambient && !run_glass {
            return;
        }

        // Предварительно создаём нужные FBO до изменения привязок.
        let vid_rect = metrics.normalized_video_rect();
        let vid_w = (full_w as f32 * vid_rect[2]).max(1.0);
        let vid_h = (full_h as f32 * vid_rect[3]).max(1.0);
        let amb_h = 144i32;
        let amb_w = ((vid_w * amb_h as f32 / vid_h).round() as i32).clamp(32, 768);
        if run_ambient {
            if self.amb_a_target.ensure(&self.gl, amb_w, amb_h).is_err()
                || self.amb_b_target.ensure(&self.gl, amb_w, amb_h).is_err()
            {
                return;
            }
            if run_glass && self.scene_target.ensure(&self.gl, full_w, full_h).is_err() {
                return;
            }
        }

        let blur_h = 220i32;
        let blur_w = ((full_w as f32 * blur_h as f32 / full_h as f32).round() as i32).clamp(32, 1024);
        if run_glass {
            if self.a_target.ensure(&self.gl, blur_w, blur_h).is_err()
                || self.b_target.ensure(&self.gl, blur_w, blur_h).is_err()
                || self.c_target.ensure(&self.gl, blur_w, blur_h).is_err()
            {
                return;
            }
        }

        let gl = &self.gl;
        (gl.disable)(GL_SCISSOR_TEST);
        (gl.disable)(GL_BLEND);
        (gl.disable)(GL_DEPTH_TEST);
        (gl.bind_vertex_array)(self.vao);

        // ─── Этап 1: Ambient / AmbiLight в чёрных полосах ─────────────────
        let scene_tex = if run_ambient {
            // 1a. Downscale активной области видео -> amb_a
            (gl.bind_framebuffer)(GL_FRAMEBUFFER, self.amb_a_target.fbo);
            (gl.viewport)(0, 0, amb_w, amb_h);
            (gl.use_program)(self.prog_down);
            (gl.active_texture)(GL_TEXTURE0);
            (gl.bind_texture)(GL_TEXTURE_2D, self.raw_target.tex);
            (gl.uniform_1i)(self.u_down_tex, 0);
            (gl.uniform_4f)(self.u_down_bounds, vid_rect[0], vid_rect[1], vid_rect[2], vid_rect[3]);
            (gl.uniform_2f)(self.u_down_src_size, vid_w, vid_h);
            (gl.draw_arrays)(GL_TRIANGLES, 0, 3);

            let apt_x = 1.0 / amb_w as f32;
            let apt_y = 1.0 / amb_h as f32;
            let b_norm = ambient.blur_norm.clamp(0.0, 1.0);
            let scale_pass_1 = 0.16 + b_norm * 1.18;
            let scale_pass_2 = 0.08 + b_norm * 1.72;

            // 1b. Двухкаскадный разделяемый Gaussian blur (amb_a <-> amb_b)
            for &step_scale in &[scale_pass_1, scale_pass_2] {
                (gl.bind_framebuffer)(GL_FRAMEBUFFER, self.amb_b_target.fbo);
                (gl.use_program)(self.prog_blur_h);
                (gl.active_texture)(GL_TEXTURE0);
                (gl.bind_texture)(GL_TEXTURE_2D, self.amb_a_target.tex);
                (gl.uniform_1i)(self.u_bh_tex, 0);
                (gl.uniform_2f)(self.u_bh_pt, apt_x, apt_y);
                (gl.uniform_1f)(self.u_bh_step_scale, step_scale);
                (gl.draw_arrays)(GL_TRIANGLES, 0, 3);

                (gl.bind_framebuffer)(GL_FRAMEBUFFER, self.amb_a_target.fbo);
                (gl.use_program)(self.prog_blur_v);
                (gl.active_texture)(GL_TEXTURE0);
                (gl.bind_texture)(GL_TEXTURE_2D, self.amb_b_target.tex);
                (gl.uniform_1i)(self.u_bv_tex, 0);
                (gl.uniform_2f)(self.u_bv_pt, apt_x, apt_y);
                (gl.uniform_1f)(self.u_bv_step_scale, step_scale);
                (gl.draw_arrays)(GL_TRIANGLES, 0, 3);
            }

            // 1c. Сборка кадра с подсветкой полос -> scene_target (или сразу в out_fbo)
            let amb_out_fbo = if run_glass { self.scene_target.fbo } else { out_fbo as GlUint };
            (gl.bind_framebuffer)(GL_FRAMEBUFFER, amb_out_fbo);
            (gl.viewport)(0, 0, full_w, full_h);
            (gl.use_program)(self.prog_ambient);
            (gl.active_texture)(GL_TEXTURE0);
            (gl.bind_texture)(GL_TEXTURE_2D, self.raw_target.tex);
            (gl.uniform_1i)(self.u_amb_raw, 0);
            (gl.active_texture)(GL_TEXTURE1);
            (gl.bind_texture)(GL_TEXTURE_2D, self.amb_a_target.tex);
            (gl.uniform_1i)(self.u_amb_tex, 1);

            let sx = if metrics.w > 0.0 { full_w as f64 / metrics.w } else { 1.0 };
            let sy = if metrics.h > 0.0 { full_h as f64 / metrics.h } else { 1.0 };
            (gl.uniform_2f)(self.u_amb_win_size, full_w as f32, full_h as f32);
            (gl.uniform_4f)(
                self.u_amb_margins,
                (metrics.ml * sx) as f32,
                (metrics.mt * sy) as f32,
                (metrics.mr * sx) as f32,
                (metrics.mb * sy) as f32,
            );
            (gl.uniform_1f)(self.u_amb_mode, ambient.mode as f32);
            (gl.uniform_1f)(self.u_amb_fade, ambient.fade_norm);
            (gl.uniform_1f)(self.u_amb_dither, ambient.dither_amp);
            (gl.uniform_4f)(
                self.u_amb_dirs,
                ambient.dirs[0],
                ambient.dirs[1],
                ambient.dirs[2],
                ambient.dirs[3],
            );
            (gl.uniform_1f)(
                self.u_amb_hdr_dim,
                if metrics.is_hdr && ambient.hdr_dim { 1.0 } else { 0.0 },
            );
            (gl.draw_arrays)(GL_TRIANGLES, 0, 3);

            self.scene_target.tex
        } else {
            self.raw_target.tex
        };

        // ─── Этап 2: Полнооконный Liquid Glass ───────────────────────────
        if run_glass {
            let blur_scale = 0.05 + glass.blur.clamp(0.0, 1.0) * 1.27;
            let pt_x = 1.0 / blur_w as f32;
            let pt_y = 1.0 / blur_h as f32;

            // 2a. Downscale всей сцены -> A
            (gl.bind_framebuffer)(GL_FRAMEBUFFER, self.a_target.fbo);
            (gl.viewport)(0, 0, blur_w, blur_h);
            (gl.use_program)(self.prog_down);
            (gl.active_texture)(GL_TEXTURE0);
            (gl.bind_texture)(GL_TEXTURE_2D, scene_tex);
            (gl.uniform_1i)(self.u_down_tex, 0);
            (gl.uniform_4f)(self.u_down_bounds, 0.0, 0.0, 1.0, 1.0);
            (gl.uniform_2f)(self.u_down_src_size, full_w as f32, full_h as f32);
            (gl.draw_arrays)(GL_TRIANGLES, 0, 3);

            // 2b. Horizontal Gaussian blur A -> B
            (gl.bind_framebuffer)(GL_FRAMEBUFFER, self.b_target.fbo);
            (gl.use_program)(self.prog_blur_h);
            (gl.active_texture)(GL_TEXTURE0);
            (gl.bind_texture)(GL_TEXTURE_2D, self.a_target.tex);
            (gl.uniform_1i)(self.u_bh_tex, 0);
            (gl.uniform_2f)(self.u_bh_pt, pt_x, pt_y);
            (gl.uniform_1f)(self.u_bh_step_scale, blur_scale);
            (gl.draw_arrays)(GL_TRIANGLES, 0, 3);

            // 2c. Vertical Gaussian blur B -> C
            (gl.bind_framebuffer)(GL_FRAMEBUFFER, self.c_target.fbo);
            (gl.use_program)(self.prog_blur_v);
            (gl.active_texture)(GL_TEXTURE0);
            (gl.bind_texture)(GL_TEXTURE_2D, self.b_target.tex);
            (gl.uniform_1i)(self.u_bv_tex, 0);
            (gl.uniform_2f)(self.u_bv_pt, pt_x, pt_y);
            (gl.uniform_1f)(self.u_bv_step_scale, blur_scale);
            (gl.draw_arrays)(GL_TRIANGLES, 0, 3);

            // 2d. Composite scene + A + C -> out_fbo
            (gl.bind_framebuffer)(GL_FRAMEBUFFER, out_fbo as GlUint);
            (gl.viewport)(0, 0, full_w, full_h);
            (gl.use_program)(self.prog_comp);
            (gl.active_texture)(GL_TEXTURE0);
            (gl.bind_texture)(GL_TEXTURE_2D, scene_tex);
            (gl.uniform_1i)(self.u_comp_scene, 0);
            (gl.active_texture)(GL_TEXTURE1);
            (gl.bind_texture)(GL_TEXTURE_2D, self.a_target.tex);
            (gl.uniform_1i)(self.u_comp_a, 1);
            (gl.active_texture)(GL_TEXTURE2);
            (gl.bind_texture)(GL_TEXTURE_2D, self.c_target.tex);
            (gl.uniform_1i)(self.u_comp_c, 2);

            (gl.uniform_2f)(self.u_comp_scene_size, full_w as f32, full_h as f32);
            (gl.uniform_2f)(self.u_comp_blur_pt, pt_x, pt_y);
            (gl.uniform_1f)(self.u_comp_blur, glass.blur);
            (gl.uniform_1f)(self.u_comp_refraction, glass.refraction);
            (gl.uniform_1f)(self.u_comp_disp, glass.dispersion);
            (gl.uniform_1f)(self.u_comp_unit, glass.unit);
            (gl.uniform_4f)(self.u_comp_top, glass.top_y, glass.top_h, glass.top_a, 0.0);
            (gl.uniform_4f)(
                self.u_comp_tint,
                glass.tint[0],
                glass.tint[1],
                glass.tint[2],
                glass.tint[3],
            );
            let count = glass.slot_count.min(MAX_SLOTS);
            (gl.uniform_1i)(self.u_comp_slot_count, count as GlInt);
            if count > 0 {
                (gl.uniform_4fv)(
                    self.u_comp_slot_rect,
                    count as GlSizei,
                    glass.slot_rect.as_ptr() as *const GlFloat,
                );
                (gl.uniform_4fv)(
                    self.u_comp_slot_meta,
                    count as GlSizei,
                    glass.slot_meta.as_ptr() as *const GlFloat,
                );
            }
            (gl.draw_arrays)(GL_TRIANGLES, 0, 3);
        }

        (gl.active_texture)(GL_TEXTURE0);
        (gl.use_program)(0);
        (gl.bind_vertex_array)(0);
    }

    pub unsafe fn destroy(&mut self) {
        self.raw_target.destroy(&self.gl);
        self.scene_target.destroy(&self.gl);
        self.amb_a_target.destroy(&self.gl);
        self.amb_b_target.destroy(&self.gl);
        self.a_target.destroy(&self.gl);
        self.b_target.destroy(&self.gl);
        self.c_target.destroy(&self.gl);
        (self.gl.delete_vertex_arrays)(1, &self.vao);
        (self.gl.delete_program)(self.prog_down);
        (self.gl.delete_program)(self.prog_blur_h);
        (self.gl.delete_program)(self.prog_blur_v);
        (self.gl.delete_program)(self.prog_ambient);
        (self.gl.delete_program)(self.prog_comp);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use libloading::Library;

    #[test]
    fn no_reserved_gl_identifiers_in_shaders() {
        for (name, src) in [
            ("VS_QUAD", VS_QUAD),
            ("FS_DOWNSCALE", FS_DOWNSCALE),
            ("FS_BLUR_H", FS_BLUR_H),
            ("FS_BLUR_V", FS_BLUR_V),
            ("FS_AMBIENT", FS_AMBIENT),
            ("FS_COMPOSITE", FS_COMPOSITE),
        ] {
            for token in src.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
                if token.starts_with("gl_") {
                    assert!(
                        matches!(token, "gl_VertexID" | "gl_Position" | "gl_FragCoord"),
                        "Reserved gl_ identifier '{token}' found in {name}"
                    );
                }
            }
        }
    }

    #[test]
    fn egl_compiles_and_executes_full_glass_and_ambient_pipeline() {
        unsafe {
            let Ok(egl) = Library::new("libEGL.so.1").or_else(|_| Library::new("libEGL.so")) else {
                return;
            };
            type EglGetDisplay = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
            type EglInitialize = unsafe extern "C" fn(*mut c_void, *mut c_int, *mut c_int) -> u32;
            type EglBindApi = unsafe extern "C" fn(u32) -> u32;
            type EglChooseConfig = unsafe extern "C" fn(
                *mut c_void,
                *const c_int,
                *mut *mut c_void,
                c_int,
                *mut c_int,
            ) -> u32;
            type EglCreateContext = unsafe extern "C" fn(
                *mut c_void,
                *mut c_void,
                *mut c_void,
                *const c_int,
            ) -> *mut c_void;
            type EglMakeCurrent =
                unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> u32;
            type EglDestroyContext = unsafe extern "C" fn(*mut c_void, *mut c_void) -> u32;
            type EglTerminate = unsafe extern "C" fn(*mut c_void) -> u32;
            type EglGetProcAddress = unsafe extern "C" fn(*const c_char) -> *mut c_void;

            let get_display = *egl.get::<EglGetDisplay>(b"eglGetDisplay\0").unwrap();
            let initialize = *egl.get::<EglInitialize>(b"eglInitialize\0").unwrap();
            let bind_api = *egl.get::<EglBindApi>(b"eglBindAPI\0").unwrap();
            let choose_config = *egl.get::<EglChooseConfig>(b"eglChooseConfig\0").unwrap();
            let create_context = *egl.get::<EglCreateContext>(b"eglCreateContext\0").unwrap();
            let make_current = *egl.get::<EglMakeCurrent>(b"eglMakeCurrent\0").unwrap();
            let destroy_context = *egl.get::<EglDestroyContext>(b"eglDestroyContext\0").unwrap();
            let terminate = *egl.get::<EglTerminate>(b"eglTerminate\0").unwrap();
            let get_proc = *egl.get::<EglGetProcAddress>(b"eglGetProcAddress\0").unwrap();

            let dpy = get_display(std::ptr::null_mut());
            if dpy.is_null() || initialize(dpy, std::ptr::null_mut(), std::ptr::null_mut()) == 0 {
                return;
            }
            assert_ne!(bind_api(0x30A2), 0); // EGL_OPENGL_API

            let cfg_attribs = [
                0x3040, 0x0008, // EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT
                0x3038, // EGL_NONE
            ];
            let mut cfg = std::ptr::null_mut();
            let mut num_cfg = 0;
            if choose_config(dpy, cfg_attribs.as_ptr(), &mut cfg, 1, &mut num_cfg) == 0 || num_cfg == 0 {
                terminate(dpy);
                return;
            }

            // Точно такой же профиль OpenGL 3.2 Core, как у GtkGLArea!
            let ctx_attribs = [
                0x3098, 3, // EGL_CONTEXT_MAJOR_VERSION
                0x30FB, 2, // EGL_CONTEXT_MINOR_VERSION
                0x30FD, 1, // EGL_CONTEXT_OPENGL_PROFILE_MASK, CORE
                0x3038, // EGL_NONE
            ];
            let ctx = create_context(dpy, cfg, std::ptr::null_mut(), ctx_attribs.as_ptr());
            if ctx.is_null() {
                terminate(dpy);
                return;
            }
            if make_current(dpy, std::ptr::null_mut(), std::ptr::null_mut(), ctx) == 0 {
                destroy_context(dpy, ctx);
                terminate(dpy);
                return;
            }

            let gl = GlFuncs::load(get_proc).expect("GlFuncs::load must succeed on EGL OpenGL 3.2 Core");
            let mut pipeline =
                GlassPipeline::new(gl).expect("All GLSL shaders must compile & link on OpenGL 3.2 Core!");

            let raw_fbo = pipeline.prepare_raw_fbo(640, 480).expect("raw_target FBO must be complete");
            assert!(raw_fbo > 0);

            let mut out = FboTarget::empty();
            out.ensure(&pipeline.gl, 640, 480).expect("out FBO must be complete");

            let mut glass = LinuxGlassUniforms::default();
            glass.active = true;
            glass.slot_count = 1;
            glass.slot_rect[0] = [0.1, 0.1, 0.8, 0.8];
            glass.slot_meta[0] = [0.04, 1.0, 0.0, 0.0];

            let mut amb = LinuxAmbientUniforms::default();
            amb.mode = 2;

            let metrics = LinuxVideoMetrics {
                valid: true,
                rotate_ok: true,
                w: 640.0,
                h: 480.0,
                ml: 0.0,
                mr: 0.0,
                mt: 60.0,
                mb: 60.0,
                is_hdr: false,
            };

            pipeline.render_postprocess(out.fbo as GlInt, 640, 480, &glass, &amb, &metrics);

            out.destroy(&pipeline.gl);
            pipeline.destroy();
            make_current(dpy, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
            destroy_context(dpy, ctx);
            terminate(dpy);
        }
    }
}
