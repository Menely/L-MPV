//! Вывод видео в Linux: libmpv render API (OpenGL) в `GtkGLArea` под прозрачным WebView.
//!
//! В Windows mpv рисует прямо в HWND окна (`wid`), а WebView2 композитится поверх.
//! В Wayland встраивание чужого окна невозможно, поэтому главный `GtkBox` окна Tauri
//! перестраивается в `GtkOverlay`: снизу `GtkGLArea`, в которую mpv рендерит кадры
//! через `mpv_render_context_render`, сверху прозрачный WebKitWebView с интерфейсом.
//! Работает одинаково в Wayland (EGL) и X11 (GLX), включая нативный OpenGL-шейдер
//! Liquid Glass и аппаратную подсветку чёрных полос Ambient / AmbiLight.

pub mod glass_gl;

use std::cell::RefCell;
use std::ffi::{c_char, c_int, c_void, CString};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use gtk::glib;
use gtk::prelude::*;
use libloading::Library;

use self::glass_gl::{
    current_ambient_uniforms, current_glass_uniforms, current_video_metrics, set_video_metrics,
    GlFuncs, GlassPipeline, LinuxVideoMetrics,
};
use crate::mpv_manager::MpvManager;

const MPV_RENDER_PARAM_INVALID: c_int = 0;
const MPV_RENDER_PARAM_API_TYPE: c_int = 1;
const MPV_RENDER_PARAM_OPENGL_INIT_PARAMS: c_int = 2;
const MPV_RENDER_PARAM_OPENGL_FBO: c_int = 3;
const MPV_RENDER_PARAM_FLIP_Y: c_int = 4;
const MPV_RENDER_PARAM_X11_DISPLAY: c_int = 8;
const MPV_RENDER_PARAM_WL_DISPLAY: c_int = 9;
const MPV_RENDER_UPDATE_FRAME: u64 = 1;
const GL_FRAMEBUFFER_BINDING: u32 = 0x8CA6;

static GLASS_PIPELINE_READY: AtomicBool = AtomicBool::new(false);
static METRICS_DIRTY: AtomicBool = AtomicBool::new(true);

pub fn is_glass_pipeline_ready() -> bool {
    GLASS_PIPELINE_READY.load(Ordering::Acquire)
}

pub fn notify_video_layout_changed() {
    METRICS_DIRTY.store(true, Ordering::Release);
    request_redraw();
}

#[repr(C)]
struct RenderParam {
    kind: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct OpenglInitParams {
    get_proc_address: unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_void,
    get_proc_address_ctx: *mut c_void,
}

#[repr(C)]
struct OpenglFbo {
    fbo: c_int,
    w: c_int,
    h: c_int,
    internal_format: c_int,
}

#[repr(C)]
struct RenderContext {
    _private: [u8; 0],
}

type GetProcAddress = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GlGetIntegerv = unsafe extern "C" fn(u32, *mut c_int);

struct RenderApi {
    create: unsafe extern "C" fn(*mut *mut RenderContext, *mut c_void, *mut RenderParam) -> c_int,
    set_update_callback:
        unsafe extern "C" fn(*mut RenderContext, Option<unsafe extern "C" fn(*mut c_void)>, *mut c_void),
    update: unsafe extern "C" fn(*mut RenderContext) -> u64,
    render: unsafe extern "C" fn(*mut RenderContext, *mut RenderParam) -> c_int,
    report_swap: unsafe extern "C" fn(*mut RenderContext),
    free: unsafe extern "C" fn(*mut RenderContext),
}

struct Renderer {
    api: RenderApi,
    ctx: *mut RenderContext,
    mpv: Arc<MpvManager>,
    area: gtk::GLArea,
    gl_get_integerv: GlGetIntegerv,
    glass: Option<GlassPipeline>,
    last_wh: (i32, i32),
    last_metrics_at: Option<Instant>,
    _gl_lib: Library,
}

thread_local! {
    static RENDERER: RefCell<Option<Renderer>> = const { RefCell::new(None) };
}

static mut GET_PROC_ADDRESS: Option<GetProcAddress> = None;

unsafe extern "C" fn get_proc_address(_ctx: *mut c_void, name: *const c_char) -> *mut c_void {
    match GET_PROC_ADDRESS {
        Some(lookup) => lookup(name),
        None => std::ptr::null_mut(),
    }
}

/// Запрашивает перерисовку `GtkGLArea` из любого потока (без опроса свойств mpv).
pub fn request_redraw() {
    glib::MainContext::default().invoke(|| {
        RENDERER.with(|cell| {
            if let Some(renderer) = cell.borrow().as_ref() {
                renderer.area.queue_render();
            }
        });
    });
}

/// Колбэк mpv вызывается из его потока: здесь нельзя трогать mpv и GTK,
/// поэтому перерисовка передаётся в главный цикл GLib.
unsafe extern "C" fn on_mpv_update(_ctx: *mut c_void) {
    glib::MainContext::default().invoke(|| {
        RENDERER.with(|cell| {
            if let Some(renderer) = cell.borrow().as_ref() {
                let flags = unsafe { (renderer.api.update)(renderer.ctx) };
                if flags & MPV_RENDER_UPDATE_FRAME != 0 {
                    METRICS_DIRTY.store(true, Ordering::Release);
                    renderer.area.queue_render();
                }
            }
        });
    });
}

fn query_mpv_metrics(mpv: &MpvManager) -> LinuxVideoMetrics {
    let idle = mpv
        .get_property_string("idle-active")
        .map(|v| v == "yes")
        .unwrap_or(true);
    if idle {
        return LinuxVideoMetrics::default();
    }
    let has_video = mpv
        .get_property_double("video-out-params/w")
        .map(|v| v > 0.0)
        .unwrap_or(false);
    if !has_video {
        return LinuxVideoMetrics::default();
    }
    let rotate = mpv
        .get_property_double("video-out-params/rotate")
        .unwrap_or(0.0)
        .round() as i64;
    let w = mpv.get_property_double("osd-dimensions/w").unwrap_or(0.0);
    let h = mpv.get_property_double("osd-dimensions/h").unwrap_or(0.0);
    let ml = mpv.get_property_double("osd-dimensions/ml").unwrap_or(0.0);
    let mr = mpv.get_property_double("osd-dimensions/mr").unwrap_or(0.0);
    let mt = mpv.get_property_double("osd-dimensions/mt").unwrap_or(0.0);
    let mb = mpv.get_property_double("osd-dimensions/mb").unwrap_or(0.0);
    let gamma = mpv.get_property_string("video-params/gamma").unwrap_or_default();
    let is_hdr = matches!(
        gamma.trim().to_ascii_lowercase().as_str(),
        "pq" | "smpte2084" | "hlg" | "arib-std-b67"
    );
    let valid = w > 0.0 && h > 0.0 && (w - ml - mr) > 0.0 && (h - mt - mb) > 0.0;
    LinuxVideoMetrics {
        valid,
        rotate_ok: rotate.rem_euclid(360) == 0,
        w,
        h,
        ml,
        mr,
        mt,
        mb,
        is_hdr,
    }
}

fn is_wayland() -> bool {
    gtk::gdk::Display::default()
        .map(|display| display.type_().name() == "GdkWaylandDisplay")
        .unwrap_or(false)
}

/// GTK3 в Wayland создаёт GL-контексты через EGL, в X11 — через GLX.
unsafe fn load_gl_loader(wayland: bool) -> Result<(Library, GetProcAddress), String> {
    let (libs, symbol): (&[&str], &[u8]) = if wayland {
        (&["libEGL.so.1", "libEGL.so"], b"eglGetProcAddress\0")
    } else {
        (&["libGL.so.1", "libGL.so"], b"glXGetProcAddressARB\0")
    };
    let mut last_error = String::new();
    for &name in libs {
        match Library::new(name) {
            Ok(lib) => {
                let lookup = *lib
                    .get::<GetProcAddress>(symbol)
                    .map_err(|e| format!("{name}: {e}"))?;
                return Ok((lib, lookup));
            }
            Err(err) => last_error = format!("{name}: {err}"),
        }
    }
    Err(format!("Не найдена библиотека OpenGL-загрузчика ({last_error})"))
}

/// Нативный дисплей для аппаратного декодирования (VA-API interop) в mpv.
unsafe fn native_display_param(wayland: bool) -> Option<RenderParam> {
    let display = gtk::gdk::Display::default()?;
    let raw = display.as_ptr() as *mut c_void;
    let lib = Library::new("libgdk-3.so.0").ok()?;
    let (symbol, kind): (&[u8], c_int) = if wayland {
        (b"gdk_wayland_display_get_wl_display\0", MPV_RENDER_PARAM_WL_DISPLAY)
    } else {
        (b"gdk_x11_display_get_xdisplay\0", MPV_RENDER_PARAM_X11_DISPLAY)
    };
    let getter = *lib
        .get::<unsafe extern "C" fn(*mut c_void) -> *mut c_void>(symbol)
        .ok()?;
    let native = getter(raw);
    (!native.is_null()).then_some(RenderParam { kind, data: native })
}

unsafe fn load_render_api(mpv: &MpvManager) -> Result<RenderApi, String> {
    Ok(RenderApi {
        create: mpv.symbol(b"mpv_render_context_create\0")?,
        set_update_callback: mpv.symbol(b"mpv_render_context_set_update_callback\0")?,
        update: mpv.symbol(b"mpv_render_context_update\0")?,
        render: mpv.symbol(b"mpv_render_context_render\0")?,
        report_swap: mpv.symbol(b"mpv_render_context_report_swap\0")?,
        free: mpv.symbol(b"mpv_render_context_free\0")?,
    })
}

unsafe fn create_renderer(mpv: &Arc<MpvManager>, area: &gtk::GLArea) -> Result<Renderer, String> {
    let wayland = is_wayland();
    let (gl_lib, lookup) = load_gl_loader(wayland)?;
    GET_PROC_ADDRESS = Some(lookup);
    let get_integerv = lookup(c"glGetIntegerv".as_ptr());
    if get_integerv.is_null() {
        return Err("OpenGL не предоставляет glGetIntegerv".to_string());
    }
    let gl_get_integerv: GlGetIntegerv = std::mem::transmute(get_integerv);

    let glass = match GlFuncs::load(lookup).and_then(|gl| GlassPipeline::new(gl)) {
        Ok(pipeline) => {
            GLASS_PIPELINE_READY.store(true, Ordering::Release);
            Some(pipeline)
        }
        Err(err) => {
            GLASS_PIPELINE_READY.store(false, Ordering::Release);
            crate::log_error("Linux LiquidGlass (GLSL)", &err);
            None
        }
    };

    let api = load_render_api(mpv)?;
    let api_type = CString::new("opengl").expect("static string");
    let mut init = OpenglInitParams {
        get_proc_address,
        get_proc_address_ctx: std::ptr::null_mut(),
    };
    let mut params = vec![
        RenderParam { kind: MPV_RENDER_PARAM_API_TYPE, data: api_type.as_ptr() as *mut c_void },
        RenderParam {
            kind: MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
            data: &mut init as *mut OpenglInitParams as *mut c_void,
        },
    ];
    if let Some(display) = native_display_param(wayland) {
        params.push(display);
    }
    params.push(RenderParam { kind: MPV_RENDER_PARAM_INVALID, data: std::ptr::null_mut() });

    let mut ctx: *mut RenderContext = std::ptr::null_mut();
    let code = (api.create)(&mut ctx, mpv.raw_handle(), params.as_mut_ptr());
    if code < 0 || ctx.is_null() {
        return Err(format!("mpv_render_context_create вернул {code}"));
    }
    (api.set_update_callback)(ctx, Some(on_mpv_update), std::ptr::null_mut());
    Ok(Renderer {
        api,
        ctx,
        mpv: Arc::clone(mpv),
        area: area.clone(),
        gl_get_integerv,
        glass,
        last_wh: (0, 0),
        last_metrics_at: None,
        _gl_lib: gl_lib,
    })
}

fn render_frame(area: &gtk::GLArea) -> glib::Propagation {
    RENDERER.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let Some(renderer) = borrow.as_mut() else {
            return;
        };
        let scale = area.scale_factor();
        let w = (area.allocated_width() * scale).max(1);
        let h = (area.allocated_height() * scale).max(1);
        let size_changed = renderer.last_wh != (w, h);
        renderer.last_wh = (w, h);

        let mut metrics = current_video_metrics();
        let dirty = METRICS_DIRTY.load(Ordering::Acquire);
        let cooldown_elapsed = renderer
            .last_metrics_at
            .map(|t| t.elapsed() >= Duration::from_millis(180))
            .unwrap_or(true);
        if size_changed || (!metrics.valid && dirty) || (dirty && cooldown_elapsed) {
            METRICS_DIRTY.store(false, Ordering::Release);
            metrics = query_mpv_metrics(&renderer.mpv);
            set_video_metrics(metrics);
            renderer.last_metrics_at = Some(Instant::now());
        }

        let mut out_fbo: c_int = 0;
        unsafe { (renderer.gl_get_integerv)(GL_FRAMEBUFFER_BINDING, &mut out_fbo) };

        let glass_params = current_glass_uniforms();
        let ambient_params = current_ambient_uniforms();
        let want_post = glass_params.active || (ambient_params.mode > 0 && metrics.valid);
        let use_offscreen = want_post && renderer.glass.is_some();

        let render_fbo = if use_offscreen {
            if let Some(pipeline) = renderer.glass.as_mut() {
                match unsafe { pipeline.prepare_raw_fbo(w, h) } {
                    Ok(fbo) => fbo,
                    Err(_) => out_fbo,
                }
            } else {
                out_fbo
            }
        } else {
            out_fbo
        };

        let mut target = OpenglFbo {
            fbo: render_fbo,
            w,
            h,
            internal_format: 0,
        };
        let mut flip_y: c_int = 1;
        let mut params = [
            RenderParam { kind: MPV_RENDER_PARAM_OPENGL_FBO, data: &mut target as *mut OpenglFbo as *mut c_void },
            RenderParam { kind: MPV_RENDER_PARAM_FLIP_Y, data: &mut flip_y as *mut c_int as *mut c_void },
            RenderParam { kind: MPV_RENDER_PARAM_INVALID, data: std::ptr::null_mut() },
        ];
        unsafe {
            (renderer.api.render)(renderer.ctx, params.as_mut_ptr());
        }

        // На первом кадре нового видео osd-dimensions появляются только после render().
        if !metrics.valid || size_changed {
            let refreshed = query_mpv_metrics(&renderer.mpv);
            if refreshed != metrics {
                metrics = refreshed;
                set_video_metrics(metrics);
                renderer.last_metrics_at = Some(Instant::now());
            }
        }

        if use_offscreen && render_fbo != out_fbo {
            if let Some(pipeline) = renderer.glass.as_mut() {
                unsafe {
                    pipeline.render_postprocess(out_fbo, w, h, &glass_params, &ambient_params, &metrics);
                }
            }
        }

        unsafe {
            (renderer.api.report_swap)(renderer.ctx);
        }
    });
    glib::Propagation::Stop
}

/// Освобождение render-контекста. Обязано выполниться до уничтожения ядра mpv,
/// иначе `mpv_destroy` блокируется в ожидании видеовыхода.
pub fn shutdown() {
    GLASS_PIPELINE_READY.store(false, Ordering::Release);
    RENDERER.with(|cell| {
        if let Some(mut renderer) = cell.borrow_mut().take() {
            renderer.area.make_current();
            unsafe {
                if let Some(mut pipeline) = renderer.glass.take() {
                    pipeline.destroy();
                }
                (renderer.api.set_update_callback)(renderer.ctx, None, std::ptr::null_mut());
                (renderer.api.free)(renderer.ctx);
            }
        }
    });
}

pub fn attach(window: &tauri::WebviewWindow, mpv: Arc<MpvManager>) -> Result<(), String> {
    let vbox = window.default_vbox().map_err(|e| e.to_string())?;
    let webview = vbox
        .children()
        .into_iter()
        .last()
        .ok_or("В окне нет WebView для наложения на видео")?;
    vbox.remove(&webview);

    let area = gtk::GLArea::new();
    area.set_auto_render(false);
    area.set_has_alpha(false);
    area.set_hexpand(true);
    area.set_vexpand(true);

    area.connect_realize(move |area| {
        area.make_current();
        if let Some(err) = area.error() {
            crate::log_error("Linux video (GLArea)", &err.to_string());
            return;
        }
        match unsafe { create_renderer(&mpv, area) } {
            Ok(renderer) => RENDERER.with(|cell| *cell.borrow_mut() = Some(renderer)),
            Err(err) => crate::log_error("Linux video (mpv render)", &err),
        }
    });
    area.connect_unrealize(|_| shutdown());
    area.connect_render(|area, _| render_frame(area));

    let overlay = gtk::Overlay::new();
    overlay.add(&area);
    overlay.add_overlay(&webview);
    vbox.pack_start(&overlay, true, true, 0);
    overlay.show_all();

    // Окно показывается лишь после первого кадра интерфейса, а файл из командной строки
    // открывается раньше: без render-контекста `vo=libmpv` отключил бы видео файла.
    // Поэтому GL-контекст создаётся сразу, до показа окна.
    window.gtk_window().map_err(|e| e.to_string())?.realize();
    area.realize();
    Ok(())
}
