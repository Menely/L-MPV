//! Dedicated libmpv client event loop capturing live filter logs and `vf` changes
//! without interfering with synchronous property/command calls on the main handle.

use super::{video_pipeline::parse_aji_filter_state, AjiFilterState, MpvApi, MpvFormat, MpvHandle};
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_double, c_int, c_void};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_LOG_MESSAGE: c_int = 2;
const MPV_EVENT_PROPERTY_CHANGE: c_int = 22;

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventLogMessage {
    prefix: *const c_char,
    level: *const c_char,
    text: *const c_char,
    log_level: c_int,
}

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

type CreateClientFn = unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut MpvHandle;
type RequestLogMessagesFn = unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> c_int;
type ObservePropertyFn = unsafe extern "C" fn(*mut MpvHandle, u64, *const c_char, MpvFormat) -> c_int;
type WaitEventFn = unsafe extern "C" fn(*mut MpvHandle, c_double) -> *const MpvEvent;
type WakeupFn = unsafe extern "C" fn(*mut MpvHandle);
type DestroyFn = unsafe extern "C" fn(*mut MpvHandle);

/// Send wrapper for a dedicated libmpv client handle owned by `EventMonitor`.
#[derive(Clone, Copy)]
struct SendClientHandle(*mut MpvHandle);

// SAFETY: libmpv explicitly allows calling `mpv_wait_event` on a client handle
// from a dedicated thread while another thread calls `mpv_wakeup` on it.
// Destruction runs strictly after the monitor thread has been joined.
unsafe impl Send for SendClientHandle {}

/// Callback invoked for each libmpv log line (`prefix`, `level`, `text`).
pub type LogCallback = Box<dyn Fn(&str, &str, &str) + Send + Sync>;

/// Callback invoked whenever the observed `vf` property changes `@aji` state.
pub type VfStateCallback = Box<dyn Fn(AjiFilterState) + Send + Sync>;

/// Callback hooks for live mpv diagnostics.
pub struct MonitorCallbacks {
    pub on_log: LogCallback,
    pub on_vf_state: VfStateCallback,
}

/// Background listener attached to a secondary `mpv_create_client` handle.
pub struct EventMonitor {
    stop: Arc<AtomicBool>,
    client: SendClientHandle,
    wakeup: WakeupFn,
    destroy: DestroyFn,
    thread: Option<JoinHandle<()>>,
}

// SAFETY: All fields are synchronized by ownership (`EventMonitor::shutdown`
// signals stop, wakes the client, joins the thread, and only then destroys it).
unsafe impl Send for EventMonitor {}

impl EventMonitor {
    /// Creates a dedicated client handle on `main_handle` and spawns the monitor thread.
    ///
    /// # Safety
    /// `main_handle` must be a valid initialized libmpv handle whose DLL (`api._lib`)
    /// remains loaded until after `EventMonitor::shutdown` completes.
    pub unsafe fn start(
        api: &MpvApi,
        main_handle: *mut MpvHandle,
        callbacks: MonitorCallbacks,
    ) -> Result<Self, String> {
        let create_client: CreateClientFn = *api
            ._lib
            .get::<CreateClientFn>(b"mpv_create_client\0")
            .map_err(|e| format!("Failed to resolve mpv_create_client: {e}"))?;
        let request_logs: RequestLogMessagesFn = *api
            ._lib
            .get::<RequestLogMessagesFn>(b"mpv_request_log_messages\0")
            .map_err(|e| format!("Failed to resolve mpv_request_log_messages: {e}"))?;
        let observe_property: ObservePropertyFn = *api
            ._lib
            .get::<ObservePropertyFn>(b"mpv_observe_property\0")
            .map_err(|e| format!("Failed to resolve mpv_observe_property: {e}"))?;
        let wait_event: WaitEventFn = *api
            ._lib
            .get::<WaitEventFn>(b"mpv_wait_event\0")
            .map_err(|e| format!("Failed to resolve mpv_wait_event: {e}"))?;
        let wakeup: WakeupFn = *api
            ._lib
            .get::<WakeupFn>(b"mpv_wakeup\0")
            .map_err(|e| format!("Failed to resolve mpv_wakeup: {e}"))?;
        let destroy: DestroyFn = *api
            ._lib
            .get::<DestroyFn>(b"mpv_destroy\0")
            .map_err(|e| format!("Failed to resolve mpv_destroy: {e}"))?;

        let client_name = CString::new("lmpv-upscale-monitor")
            .map_err(|e| format!("Invalid client name: {e}"))?;
        let client = create_client(main_handle, client_name.as_ptr());
        if client.is_null() {
            return Err("mpv_create_client returned null".to_string());
        }

        let min_level = CString::new("v").map_err(|e| e.to_string())?;
        let log_rc = request_logs(client, min_level.as_ptr());
        if log_rc < 0 {
            crate::logging::log_warn(
                "upscale/monitor",
                &format!("mpv_request_log_messages returned {log_rc}"),
            );
        }

        let vf_prop = CString::new("vf").map_err(|e| e.to_string())?;
        let obs_rc = observe_property(client, 1, vf_prop.as_ptr(), MpvFormat::String);
        if obs_rc < 0 {
            crate::logging::log_warn(
                "upscale/monitor",
                &format!("mpv_observe_property(vf) returned {obs_rc}"),
            );
        }

        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let send_client = SendClientHandle(client);

        let spawn_res = std::thread::Builder::new()
            .name("lmpv-mpv-monitor".into())
            .spawn(move || {
                let client_guard = send_client;
                let raw_client = client_guard.0;
                while !stop_flag.load(Ordering::Acquire) {
                    // SAFETY: `raw_client` is exclusively polled by this thread until `shutdown`
                    // joins this thread and destroys the handle.
                    let event_ptr = unsafe { wait_event(raw_client, 0.5) };
                    if event_ptr.is_null() {
                        continue;
                    }
                    // SAFETY: `event_ptr` is non-null and valid until the next `wait_event` call.
                    let event = unsafe { &*event_ptr };
                    match event.event_id {
                        MPV_EVENT_SHUTDOWN => break,
                        MPV_EVENT_LOG_MESSAGE if !event.data.is_null() => {
                            // SAFETY: libmpv guarantees `event.data` points to `mpv_event_log_message`
                            // for `MPV_EVENT_LOG_MESSAGE` and its C strings remain valid until next wait.
                            unsafe {
                                let msg = &*(event.data as *const MpvEventLogMessage);
                                if !msg.prefix.is_null()
                                    && !msg.level.is_null()
                                    && !msg.text.is_null()
                                {
                                    let prefix = CStr::from_ptr(msg.prefix).to_string_lossy();
                                    let level = CStr::from_ptr(msg.level).to_string_lossy();
                                    let text = CStr::from_ptr(msg.text).to_string_lossy();
                                    (callbacks.on_log)(&prefix, &level, &text);
                                }
                            }
                        }
                        MPV_EVENT_PROPERTY_CHANGE if !event.data.is_null() => {
                            // SAFETY: libmpv guarantees `event.data` points to `mpv_event_property`
                            // and `prop.data` points to `const char*` when `format == MPV_FORMAT_STRING`.
                            unsafe {
                                let prop = &*(event.data as *const MpvEventProperty);
                                if !prop.name.is_null()
                                    && !prop.data.is_null()
                                    && prop.format == MpvFormat::String as c_int
                                {
                                    let name = CStr::from_ptr(prop.name).to_string_lossy();
                                    if name == "vf" {
                                        let val_ptr = *(prop.data as *const *const c_char);
                                        if !val_ptr.is_null() {
                                            let vf_str = CStr::from_ptr(val_ptr).to_string_lossy();
                                            (callbacks.on_vf_state)(parse_aji_filter_state(&vf_str));
                                        }
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            });

        let thread = match spawn_res {
            Ok(handle) => handle,
            Err(err) => {
                destroy(client);
                return Err(format!("Failed to spawn mpv monitor thread: {err}"));
            }
        };

        Ok(Self {
            stop,
            client: send_client,
            wakeup,
            destroy,
            thread: Some(thread),
        })
    }

    /// Stops the monitor thread and destroys its dedicated libmpv client handle.
    /// Must be called before destroying the main libmpv handle.
    pub fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Release);
        if !self.client.0.is_null() {
            // SAFETY: thread has not destroyed `self.client.0`, and `mpv_wakeup` is thread-safe.
            unsafe {
                (self.wakeup)(self.client.0);
            }
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        if !self.client.0.is_null() {
            // SAFETY: monitor thread has exited; no other reference can access `self.client.0`.
            unsafe {
                (self.destroy)(self.client.0);
            }
            self.client.0 = std::ptr::null_mut();
        }
    }
}

impl Drop for EventMonitor {
    fn drop(&mut self) {
        self.shutdown();
    }
}
