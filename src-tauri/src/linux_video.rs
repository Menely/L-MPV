//! Вывод видео в Linux: libmpv render API (OpenGL) в `GtkGLArea` под прозрачным WebView.
//!
//! В Windows mpv рисует прямо в HWND окна (`wid`), а WebView2 композитится поверх.
//! В Wayland встраивание чужого окна невозможно, поэтому главный `GtkBox` окна Tauri
//! перестраивается в `GtkOverlay`: снизу `GtkGLArea`, в которую mpv рендерит кадры
//! через `mpv_render_context_render`, сверху прозрачный WebKitWebView с интерфейсом.
//! Работает одинаково в Wayland (EGL) и X11 (GLX).

use std::cell::RefCell;
use std::ffi::{c_char, c_int, c_void, CString};
use std::sync::Arc;

use gtk::glib;
use gtk::prelude::*;
use libloading::Library;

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
    area: gtk::GLArea,
    gl_get_integerv: GlGetIntegerv,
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

/// Колбэк mpv вызывается из его потока: здесь нельзя трогать mpv и GTK,
/// поэтому перерисовка передаётся в главный цикл GLib.
unsafe extern "C" fn on_mpv_update(_ctx: *mut c_void) {
    glib::MainContext::default().invoke(|| {
        RENDERER.with(|cell| {
            if let Some(renderer) = cell.borrow().as_ref() {
                let flags = unsafe { (renderer.api.update)(renderer.ctx) };
                if flags & MPV_RENDER_UPDATE_FRAME != 0 {
                    renderer.area.queue_render();
                }
            }
        });
    });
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

unsafe fn create_renderer(mpv: &MpvManager, area: &gtk::GLArea) -> Result<Renderer, String> {
    let wayland = is_wayland();
    let (gl_lib, lookup) = load_gl_loader(wayland)?;
    GET_PROC_ADDRESS = Some(lookup);
    let get_integerv = lookup(c"glGetIntegerv".as_ptr());
    if get_integerv.is_null() {
        return Err("OpenGL не предоставляет glGetIntegerv".to_string());
    }
    let gl_get_integerv: GlGetIntegerv = std::mem::transmute(get_integerv);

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
    Ok(Renderer { api, ctx, area: area.clone(), gl_get_integerv, _gl_lib: gl_lib })
}

fn render_frame(area: &gtk::GLArea) -> glib::Propagation {
    RENDERER.with(|cell| {
        let Some(renderer) = cell.borrow().as_ref().map(|r| (r.ctx, r.gl_get_integerv, r.api.render, r.api.report_swap)) else {
            return;
        };
        let (ctx, gl_get_integerv, render, report_swap) = renderer;
        let scale = area.scale_factor();
        let mut fbo: c_int = 0;
        unsafe { gl_get_integerv(GL_FRAMEBUFFER_BINDING, &mut fbo) };
        let mut target = OpenglFbo {
            fbo,
            w: area.allocated_width() * scale,
            h: area.allocated_height() * scale,
            internal_format: 0,
        };
        let mut flip_y: c_int = 1;
        let mut params = [
            RenderParam { kind: MPV_RENDER_PARAM_OPENGL_FBO, data: &mut target as *mut OpenglFbo as *mut c_void },
            RenderParam { kind: MPV_RENDER_PARAM_FLIP_Y, data: &mut flip_y as *mut c_int as *mut c_void },
            RenderParam { kind: MPV_RENDER_PARAM_INVALID, data: std::ptr::null_mut() },
        ];
        unsafe {
            render(ctx, params.as_mut_ptr());
            report_swap(ctx);
        }
    });
    glib::Propagation::Stop
}

/// Освобождение render-контекста. Обязано выполниться до уничтожения ядра mpv,
/// иначе `mpv_destroy` блокируется в ожидании видеовыхода.
pub fn shutdown() {
    RENDERER.with(|cell| {
        if let Some(renderer) = cell.borrow_mut().take() {
            renderer.area.make_current();
            unsafe {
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
