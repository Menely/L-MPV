//! Module for background manual precompilation of TensorRT engines and ONNX model preparation.

use super::config::{
    get_inference_dir, get_logs_dir, get_models_dir, get_upscale_conf_path,
    write_upscale_conf_locked,
};
use super::hardware::detect_system_gpu;
use super::types::UpscaleCompileProgress;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use tauri::{Emitter, Manager};

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
static ACTIVE_CHILD_PIDS: OnceLock<Mutex<Vec<u32>>> = OnceLock::new();

fn active_pids() -> &'static Mutex<Vec<u32>> {
    ACTIVE_CHILD_PIDS.get_or_init(|| Mutex::new(Vec::new()))
}

#[cfg(windows)]
use crate::process_job as win_job;

/// RAII registrar for a compiler/converter child process.
struct ChildProcessRegistration {
    pid: u32,
}

impl ChildProcessRegistration {
    fn register(child: &std::process::Child) -> Self {
        #[cfg(windows)]
        win_job::assign_child_to_job(child);

        let pid = child.id();
        if let Ok(mut list) = active_pids().lock() {
            if !list.contains(&pid) {
                list.push(pid);
            }
        }
        Self { pid }
    }
}

impl Drop for ChildProcessRegistration {
    fn drop(&mut self) {
        if let Ok(mut list) = active_pids().lock() {
            list.retain(|&p| p != self.pid);
        }
    }
}

/// Forcefully terminates all active TensorRT compilation and ONNX conversion child processes on player exit.
pub fn shutdown_active_processes() {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    let pids = active_pids()
        .lock()
        .map(|mut list| std::mem::take(&mut *list))
        .unwrap_or_default();
    #[cfg(windows)]
    for pid in pids {
        win_job::terminate_pid(pid);
    }
}

/// Launch configuration parameters for the TensorRT compiler (trtexec)
struct TrtBuildOptions<'a> {
    trtexec_path: &'a std::path::Path,
    inf_dir: &'a std::path::Path,
    onnx_path: &'a std::path::Path,
    save_engine_path: &'a std::path::Path,
    tcache_path: &'a std::path::Path,
    build_log_path: &'a std::path::Path,
    opt_level: u32,
    workspace_mem: &'a str,
}

/// RAII guard guaranteeing background monitor stop when leaving scope
struct MonitorGuard {
    is_running: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl Drop for MonitorGuard {
    fn drop(&mut self) {
        self.is_running
            .store(false, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Determines target backend and slot to restore after compiling a 1080p TensorRT engine.
///
/// If the user was running on `DirectML`, their active backend and slot remain unchanged.
fn resolve_post_compile_restore_target(
    prev_backend: &str,
    prev_slot: u32,
    compiled_slot: u32,
    compile_succeeded: bool,
) -> (String, u32) {
    if prev_backend.eq_ignore_ascii_case("DirectML") {
        ("DirectML".to_string(), prev_slot)
    } else if compile_succeeded {
        ("TensorRT".to_string(), compiled_slot)
    } else {
        ("TensorRT".to_string(), prev_slot)
    }
}

fn compiles_active_model(
    previous_filename: Option<&str>, previous_slot: u32, filename: &str, compiled_slot: u32,
) -> bool {
    match previous_filename {
        Some(previous) => previous.eq_ignore_ascii_case(filename),
        None => previous_slot == compiled_slot,
    }
}

/// RAII guard guaranteeing restoration of the AnimeJaNai filter and mpv pause state after compilation
struct VramGuard {
    app: tauri::AppHandle,
    had_active_ai: AtomicBool,
    was_playing: bool,
    prev_backend: String,
    prev_slot: u32,
    compiled_slot: u32,
    compile_succeeded: AtomicBool,
    prev_filename: Option<String>,
    compiled_filename: String,
    bg_suspend: Option<crate::commands::background_io::BackgroundSuspendGuard>,
    operation: std::sync::Arc<super::operation::OperationGuard>,
}

impl VramGuard {
    fn restore_filter(&self) -> Result<(), String> {
        let (backend, fallback_slot) = resolve_post_compile_restore_target(
            &self.prev_backend, self.prev_slot, self.compiled_slot, self.compile_succeeded.load(Ordering::Acquire),
        );
        let filename = if backend.eq_ignore_ascii_case("TensorRT") && self.compile_succeeded.load(Ordering::Acquire) {
            Some(self.compiled_filename.as_str())
        } else {
            self.prev_filename.as_deref()
        };
        let models = super::config::scan_onnx_models_internal();
        let target_slot = super::config::resolve_model_slot(&models, filename, fallback_slot)?;
        let conf_path = if backend.eq_ignore_ascii_case("DirectML") || self.compile_succeeded.load(Ordering::Acquire) || self.had_active_ai.load(Ordering::Acquire) {
            Some(write_upscale_conf_locked(&self.operation, &backend, target_slot)?)
        } else {
            None
        };
        if self.had_active_ai.load(Ordering::Acquire) {
            if let Some(state) = self.app.try_state::<crate::commands::PlayerState>() {
                super::controller::prepare_activation(&backend, target_slot)?;
                let conf = conf_path.unwrap_or_else(get_upscale_conf_path);
                let target_model_name = models
                    .iter()
                    .find(|model| model.slot == target_slot)
                    .map(|model| model.filename.clone());
                super::controller::activate_ai_upscale(
                    &state.mpv,
                    &backend,
                    target_slot,
                    &conf,
                    true,
                    target_model_name,
                )?;
            }
        }
        Ok(())
    }
}
impl Drop for VramGuard {
    fn drop(&mut self) {
        // operation is still owned here; restore never reacquires it recursively.
        if let Err(error) = self.restore_filter() {
            let reason = super::runtime_state::current_failure_reason()
                .unwrap_or_else(|| super::runtime_state::classify_controller_error(&error));
            let already_failed = super::runtime_state::is_failed();
            let (backend_opt, slot_opt, filename_opt) = if already_failed {
                (None, None, None)
            } else {
                let compile_succeeded = self.compile_succeeded.load(Ordering::Acquire);
                let (target_backend, target_slot) = resolve_post_compile_restore_target(
                    &self.prev_backend,
                    self.prev_slot,
                    self.compiled_slot,
                    compile_succeeded,
                );
                let target_filename = if target_backend.eq_ignore_ascii_case("TensorRT")
                    && compile_succeeded
                {
                    Some(self.compiled_filename.clone())
                } else {
                    self.prev_filename.clone()
                };
                (Some(target_backend), Some(target_slot), target_filename)
            };
            super::runtime_state::record_background_failure(
                reason,
                &format!("Failed to restore filter after compilation: {error}"),
                backend_opt.as_deref(),
                slot_opt,
                filename_opt,
            );
        }
        if self.was_playing {
            if let Some(state) = self.app.try_state::<crate::commands::PlayerState>() {
                let _ = state.mpv.set_property_string("pause", "no");
            }
        }
        // Release background worker suspension strictly after restoring @aji and playback state.
        drop(self.bg_suspend.take());
        if let Some(thumbs) = self.app.try_state::<crate::commands::ThumbnailService>() {
            thumbs.resume_after_compile();
        }
    }
}

// Retain restoration as well as ownership if the async IPC future is cancelled
// while a compiler/converter continues in spawn_blocking.
fn spawn_build_task<T: Send + 'static>(
    operation: &std::sync::Arc<super::operation::OperationGuard>,
    restore: &std::sync::Arc<VramGuard>,
    work: impl FnOnce() -> T + Send + 'static,
) -> tokio::task::JoinHandle<T> {
    let restore = restore.clone();
    super::operation::spawn_blocking(operation, move || {
        let _restore = restore;
        work()
    })
}

/// Reads current backend, active slot, and raw text from upscale.conf
fn read_current_upscale_state() -> (Option<String>, Option<u32>, Option<String>) {
    let conf_path = get_upscale_conf_path();
    let Ok(content) = std::fs::read_to_string(conf_path) else {
        return (None, None, None);
    };
    let mut backend = None;
    let mut slot = None;
    for line in content.lines() {
        let trim = line.trim();
        if let Some(val) = trim.strip_prefix("backend=") {
            let b = val.trim();
            if !b.is_empty() {
                backend = Some(b.to_string());
            }
        } else if let Some(val) = trim.strip_prefix("default_slot=") {
            if let Ok(slot_num) = val.trim().parse::<u32>() {
                slot = Some(slot_num);
            }
        }
    }
    (backend, slot, Some(content))
}

/// The applied config records the old slot mapping, even if order changed
/// before compilation. Keep that identity rather than reading its new occupant.
fn configured_model_identity(raw: Option<&str>, slot: u32) -> Option<String> {
    let section = format!("[slot_{slot}]");
    let mut selected = false;
    for line in raw?.lines().map(str::trim) {
        if line.starts_with('[') {
            selected = line == section;
        } else if selected {
            if let Some(stem) = line.strip_prefix("chain_1_model_1_name=") {
                let stem = stem.trim();
                if !stem.is_empty() { return Some(format!("{stem}.onnx")); }
            }
        }
    }
    None
}

const MIN_COMMIT_TO_COMPILE_MB: u64 = 2560;
const LOW_COMMIT_LEAN_MB: u64 = 6144;
const LOW_PHYS_LEAN_MB: u64 = 4096;
const FULL_WORKSPACE_COMMIT_MB: u64 = 10240;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SystemMemorySnapshot {
    avail_phys_mb: u64,
    total_phys_mb: u64,
    avail_commit_mb: u64,
    total_commit_mb: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompileMemoryPlan {
    Full {
        primary_workspace_mb: u32,
        fallback_workspace_mb: u32,
    },
    Lean {
        workspace_mb: u32,
    },
    Insufficient {
        avail_commit_mb: u64,
        avail_phys_mb: u64,
    },
}

/// Queries physical RAM and remaining Windows commit charge (`RAM + page file`).
fn query_system_memory() -> Option<SystemMemorySnapshot> {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        }
        let mut status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        // SAFETY: `status` is properly initialized with `dw_length == sizeof(MEMORYSTATUSEX)`
        // and lives for the duration of the Win32 call.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 {
            return None;
        }
        let mib = 1024 * 1024;
        Some(SystemMemorySnapshot {
            avail_phys_mb: status.ull_avail_phys / mib,
            total_phys_mb: status.ull_total_phys / mib,
            avail_commit_mb: status.ull_avail_page_file / mib,
            total_commit_mb: status.ull_total_page_file / mib,
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Chooses safe TensorRT build intensity from GPU VRAM and remaining Windows memory.
fn choose_compile_memory_plan(
    vram_gb: f64,
    memory: Option<SystemMemorySnapshot>,
) -> CompileMemoryPlan {
    let (mut primary_ws, mut fallback_ws) = if vram_gb <= 6.5 {
        (1024u32, 768u32)
    } else if vram_gb <= 8.5 {
        (2048u32, 1024u32)
    } else if vram_gb <= 12.5 {
        (3072u32, 1536u32)
    } else {
        (4096u32, 2048u32)
    };

    if let Some(mem) = memory {
        if mem.avail_commit_mb < MIN_COMMIT_TO_COMPILE_MB {
            return CompileMemoryPlan::Insufficient {
                avail_commit_mb: mem.avail_commit_mb,
                avail_phys_mb: mem.avail_phys_mb,
            };
        }
        if mem.avail_commit_mb < LOW_COMMIT_LEAN_MB || mem.avail_phys_mb < LOW_PHYS_LEAN_MB {
            return CompileMemoryPlan::Lean { workspace_mb: 1024 };
        }
        if mem.avail_commit_mb < FULL_WORKSPACE_COMMIT_MB {
            primary_ws = primary_ws.min(2048);
            fallback_ws = fallback_ws.min(1024);
        }
    }

    CompileMemoryPlan::Full {
        primary_workspace_mb: primary_ws,
        fallback_workspace_mb: fallback_ws,
    }
}

fn is_commit_limit_error(log_content: &str) -> bool {
    let lower = log_content.to_lowercase();
    lower.contains("0x5af")
        || lower.contains("error 1455")
        || lower.contains("error code 1455")
        || lower.contains("commitment limit")
        || lower.contains("paging file")
        || lower.contains("page file")
        || lower.contains("файл подкачки")
}

/// Checks whether the error log indicates out-of-VRAM (CUDA Out of Memory)
/// or Windows commit charge / page file exhaustion.
fn is_oom_error(log_content: &str) -> bool {
    let lower = log_content.to_lowercase();
    is_commit_limit_error(&lower)
        || lower.contains("out of memory")
        || lower.contains("cudaerror 2")
        || lower.contains("cuda error 2")
        || lower.contains("could not be allocated")
        || lower.contains("defaultallocator::allocate")
        || lower.contains("error code 1: cuda runtime")
}

/// Extracts exact fatal error lines from trtexec log without noisy messages
fn extract_trtexec_errors(log_txt: &str, exit_code: Option<i32>) -> String {
    let err_lines: Vec<&str> = log_txt
        .lines()
        .filter(|line| {
            let trim = line.trim();
            // Exclude informational [I] and warning [W] lines
            let is_info = trim.starts_with("[I]") || trim.contains("] [I] ");
            let is_warn = (trim.starts_with("[W]") || trim.contains("] [W] "))
                && !trim.to_lowercase().contains("could not be allocated");
            if is_info || is_warn {
                return false;
            }
            let lower = trim.to_lowercase();
            lower.contains("[e]")
                || lower.contains("error[")
                || lower.contains("cuda runtime")
                || lower.contains("out of memory")
                || lower.contains("cudaerror")
                || lower.contains("could not be allocated")
                || (lower.contains("failed") && !lower.contains("disabled"))
        })
        .collect();

    let detail = if !err_lines.is_empty() {
        err_lines
            .iter()
            .rev()
            .take(6)
            .rev()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        let last_lines: Vec<&str> = log_txt
            .lines()
            .filter(|l| {
                let t = l.trim();
                !t.is_empty()
                    && !t.starts_with("[I]")
                    && !t.contains("] [I] ")
            })
            .rev()
            .take(8)
            .collect();
        let mut rev_lines = last_lines;
        rev_lines.reverse();
        let joined = rev_lines.join("\n");
        if joined.is_empty() {
            format!("Процесс trtexec завершился с кодом ошибки {:?}", exit_code)
        } else {
            joined
        }
    };

    if is_commit_limit_error(log_txt) {
        format!(
            "Недостаточно памяти Windows (лимит ОЗУ + файл подкачки, 0x5AF). Закройте тяжёлые приложения или увеличьте файл подкачки Windows.\n{detail}"
        )
    } else {
        detail
    }
}

/// Invokes trtexec compiler with isolated I/O streams and workspace memory control
fn run_trtexec_build(
    opts: &TrtBuildOptions<'_>,
) -> Result<std::process::ExitStatus, String> {
    let mut cmd = std::process::Command::new(opts.trtexec_path);
    cmd.args([
        format!("--onnx={}", opts.onnx_path.display()),
        format!("--saveEngine={}", opts.save_engine_path.display()),
        format!("--builderOptimizationLevel={}", opts.opt_level),
        "--optShapes=input:1x3x1080x1920".to_string(),
        "--skipInference".to_string(),
        format!("--memPoolSize=workspace:{}", opts.workspace_mem),
        format!("--timingCacheFile={}", opts.tcache_path.display()),
    ]);

    let log_file = std::fs::File::create(opts.build_log_path)
        .map_err(|e| format!("Не удалось создать файл журнала компиляции: {}", e))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| format!("Не удалось дублировать дескриптор файла журнала: {}", e))?;

    cmd.stdout(log_file);
    cmd.stderr(log_err);

    cmd.current_dir(opts.inf_dir);
    if let Some(path) = std::env::var_os("PATH") {
        let mut paths = std::env::split_paths(&path).collect::<Vec<_>>();
        if !paths.contains(&opts.inf_dir.to_path_buf()) {
            paths.insert(0, opts.inf_dir.to_path_buf());
        }
        if let Ok(new_path) = std::env::join_paths(paths) {
            cmd.env("PATH", new_path);
        }
    }
    cmd.env("CUDA_MODULE_LOADING", "LAZY");

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW: prevents console window flicker
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Ошибка запуска процесса trtexec: {}", e))?;
    let _child_reg = ChildProcessRegistration::register(&child);

    let start = std::time::Instant::now();
    let timeout = std::time::Duration::from_secs(15 * 60); // 15-minute maximum time budget
    loop {
        if SHUTTING_DOWN.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Компиляция TensorRT прервана в связи с завершением работы плеера.".to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {
                if start.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(
                        "Компиляция TensorRT движка превысила лимит 15 минут и была принудительно остановлена."
                            .to_string(),
                    );
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Ошибка ожидания процесса trtexec: {}", e));
            }
        }
    }
}

/// Background real-time monitoring of engine build stages from the log file
fn spawn_build_monitor(
    app: tauri::AppHandle,
    slot: u32,
    filename: String,
    build_log_path: std::path::PathBuf,
    is_running: std::sync::Arc<std::sync::atomic::AtomicBool>,
    initial_percent: f64,
    stage_prefix: Option<&'static str>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut current_percent: f64 = initial_percent;
        while is_running.load(std::sync::atomic::Ordering::Relaxed) {
            tokio::time::sleep(tokio::time::Duration::from_millis(250)).await;
            if !is_running.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }

            let mut base_stage = "Подготовка графа нейросети...".to_string();
            let mut detected_target: f64 = current_percent;

            if let Ok(log_content) = std::fs::read_to_string(&build_log_path) {
                if log_content.contains("Total Activation Memory")
                    || log_content.contains("Detected")
                    || log_content.contains("Serializing to")
                    || log_content.contains("Engine built")
                    || log_content.contains("Loaded engine size")
                {
                    base_stage =
                        "Сериализация исполняемого .engine файла...".to_string();
                    detected_target = detected_target.max(90.0);
                } else if log_content.contains("Compiler backend is used")
                    || log_content.contains("Building engine")
                    || log_content.contains("Starting Build Engine")
                {
                    base_stage =
                        "Глубокая оптимизация графа TensorRT...".to_string();
                    detected_target = detected_target.max(68.0);
                } else if log_content.contains("Init builder kernel library")
                    || log_content.contains("Selected tactic")
                    || log_content.contains("optimization level")
                    || log_content.contains("tactics")
                {
                    base_stage = "Подбор тактик и ядер CUDA...".to_string();
                    detected_target = detected_target.max(48.0);
                } else if log_content.contains("Finished parsing network model")
                    || log_content.contains("Parsed ONNX model")
                    || log_content.contains("Finish parsing")
                {
                    base_stage = "Построение профилей 1080p -> 4K...".to_string();
                    detected_target = detected_target.max(28.0);
                } else if log_content.contains("Start parsing network model")
                    || log_content.contains("Parsing model")
                    || log_content.contains("Input filename")
                    || log_content.contains("ONNX IR")
                {
                    base_stage = "Разбор структуры ONNX графа...".to_string();
                    detected_target = detected_target.max(15.0);
                }
            }

            // Smooth percentage ramp toward the estimated target milestone
            if current_percent < detected_target {
                current_percent = (current_percent + 2.5).min(detected_target);
            } else if current_percent < 98.5 {
                let remaining = 98.5 - current_percent;
                let step = (remaining * 0.04).max(0.05);
                current_percent = (current_percent + step).min(98.5);
            }

            let rounded_percent = (current_percent * 10.0).round() / 10.0;
            let final_stage = match stage_prefix {
                Some(prefix) => format!("{}: {}", prefix, base_stage),
                None => base_stage,
            };

            let _ = app.emit(
                "upscale-compile-progress",
                UpscaleCompileProgress {
                    slot,
                    filename: filename.clone(),
                    stage: final_stage,
                    percent: rounded_percent,
                    is_finished: false,
                    error: None,
                },
            );
        }
    })
}

static COMPILATION_ACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

struct CompilationGuard;
impl Drop for CompilationGuard {
    fn drop(&mut self) {
        COMPILATION_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Background precompilation of TensorRT .engine for a specific model at 1080p resolution
pub async fn precompile_model_engine_1080p_impl(
    app: tauri::AppHandle,
    slot: u32,
    filename: String,
) -> Result<String, String> {
    let operation = super::operation::try_acquire(&super::config::get_app_root_dir())?;
    super::operation::spawn_blocking(&operation, || super::compatibility::ensure_runtime("TensorRT"))
        .await
        .map_err(|e| format!("Runtime verification failed: {e}"))??;
    if std::path::Path::new(&filename).file_name().and_then(|s| s.to_str()) != Some(filename.as_str())
        || !filename.to_lowercase().ends_with(".onnx") {
        return Err("Invalid ONNX model filename".into());
    }
    if COMPILATION_ACTIVE
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        return Err(
            "Компиляция TensorRT (.engine) уже выполняется в другом потоке. Дождитесь завершения текущей сборки."
                .to_string(),
        );
    }
    let _comp_guard = CompilationGuard;

    let gpu = detect_system_gpu();
    if !gpu.supports_tensorrt {
        return Err("Предварительная компиляция TensorRT (.engine) доступна только для видеокарт NVIDIA RTX/GTX.".to_string());
    }

    let inf_dir = get_inference_dir();
    let trtexec_path = inf_dir.join("trtexec.exe");
    let trt_dll_path = inf_dir.join("aji_trt.dll");

    if !trtexec_path.exists() || !trt_dll_path.exists() {
        return Err("Библиотеки TensorRT (trtexec.exe, aji_trt.dll) не найдены в inference/. Нажмите «Скачать движок» перед оптимизацией.".to_string());
    }

    super::config::ensure_inference_environment();

    // Read current running backend and slot without overwriting upscale.conf to TensorRT
    let (conf_backend, conf_slot, prev_conf_raw) = read_current_upscale_state();
    let applied = super::controller::get_last_applied_state();
    let prev_backend = applied.as_ref().map(|state| state.backend.clone())
        .or(conf_backend).unwrap_or_else(|| "TensorRT".to_string());
    let prev_slot = applied.as_ref().map(|state| state.slot).or(conf_slot).unwrap_or(slot);
    let models = super::config::scan_onnx_models_internal();
    let slot = super::config::resolve_model_slot(&models, Some(&filename), slot)?;
    let prev_filename = match applied {
        Some(state) => state.filename,
        None => configured_model_identity(prev_conf_raw.as_deref(), prev_slot)
            .or_else(|| models.iter().find(|model| model.slot == prev_slot)
                .map(|model| model.filename.clone())),
    };

    let models_dir = get_models_dir();
    let logs_dir = get_logs_dir();

    // Clean up temporary cache locks and corrupted empty caches
    if let Ok(entries) = std::fs::read_dir(&models_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            if name.ends_with(".timing.cache.lock") {
                let _ = std::fs::remove_file(&path);
            } else if name.ends_with(".timing.cache") {
                if let Ok(meta) = entry.metadata() {
                    if meta.len() == 0 {
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
        }
    }

    // Temporarily unload VRAM and GPU resources:
    // 1. If video is currently playing, pause it (as in mpv-AnimeJaNai)
    //    to stop hardware decoding (NVDEC/D3D11) and frame rendering.
    // 2. If AnimeJaNai AI filter is active, disable it to free the inference context.
    let (had_active_ai, was_playing) = if let Some(player_state) =
        app.try_state::<crate::commands::PlayerState>()
    {
        let is_playing = player_state
            .mpv
            .get_property_string("pause")
            .map(|p| p.trim() == "no")
            .unwrap_or(false);

        if is_playing {
            println!(
                "[L-MPV][Upscale] Приостановка воспроизведения в mpv на время компиляции (разгрузка GPU)..."
            );
            let _ = player_state.mpv.set_property_string("pause", "yes");
        }

        let had_ai = if player_state.mpv.aji_filter_state() == crate::mpv_manager::AjiFilterState::Enabled {
            println!(
                "[L-MPV][Upscale] Временное отключение фильтра AnimeJaNai в mpv для высвобождения VRAM..."
            );
            let _ = player_state.mpv.disable_ai_upscale();
            true
        } else {
            false
        };

        (had_ai, is_playing)
    } else {
        (false, false)
    };

    // RAII guard guaranteeing restoration of filter, pause state, and background workers on exit
    let bg_suspend = crate::commands::background_io::BackgroundSuspendGuard::acquire();
    let vram_guard = std::sync::Arc::new(VramGuard {
        app: app.clone(),
        had_active_ai: AtomicBool::new(had_active_ai),
        was_playing,
        prev_backend: prev_backend.clone(),
        prev_slot,
        compiled_slot: slot,
        compile_succeeded: AtomicBool::new(false),
        prev_filename,
        compiled_filename: filename.clone(),
        bg_suspend: Some(bg_suspend),
        operation: operation.clone(),
    });

    // Suspend heavy background media workers before probing free memory or launching trtexec.
    if let Some(heatmap) = app.try_state::<crate::commands::HeatmapTaskManager>() {
        heatmap.abort_current().await;
    }
    if let Some(bitrate) = app.try_state::<crate::commands::LiveVideoBitrateService>() {
        bitrate.abort_active_preserving_cache();
    }
    if let Some(thumbs) = app.try_state::<crate::commands::ThumbnailService>() {
        let thumbs = thumbs.inner().clone();
        let _ = spawn_build_task(&operation, &vram_guard, move || {
            thumbs.suspend_for_compile();
        })
        .await;
    }

    // Check remaining RAM and Windows commit charge BEFORE archiving the working engine
    // or spawning fp16 converter / trtexec.
    let vram_gb = gpu.vram_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    let mem_snapshot = query_system_memory();
    let mem_plan = choose_compile_memory_plan(vram_gb, mem_snapshot);
    if let Some(mem) = mem_snapshot {
        crate::logging::log_info(
            "upscale/compile",
            &format!(
                "Memory check before compiling {filename}: avail_phys={}MB/{}MB, avail_commit={}MB/{}MB, plan={mem_plan:?}",
                mem.avail_phys_mb, mem.total_phys_mb, mem.avail_commit_mb, mem.total_commit_mb
            ),
        );
    }

    let (initial_opt_level, initial_workspace_pool, fallback_workspace_pool, initial_stage_prefix) =
        match mem_plan {
            CompileMemoryPlan::Insufficient {
                avail_commit_mb,
                avail_phys_mb,
            } => {
                let err_detail = format!(
                    "Недостаточно свободной памяти для компиляции (доступно {avail_commit_mb} МБ из лимита ОЗУ + файл подкачки, свободной ОЗУ {avail_phys_mb} МБ, нужно минимум {MIN_COMMIT_TO_COMPILE_MB} МБ). Закройте тяжёлые приложения или увеличьте файл подкачки Windows. Текущий движок не затронут."
                );
                crate::logging::log_error("upscale/compile", &err_detail);
                let _ = app.emit(
                    "upscale-compile-progress",
                    UpscaleCompileProgress {
                        slot,
                        filename: filename.clone(),
                        stage: "Недостаточно памяти".to_string(),
                        percent: 100.0,
                        is_finished: true,
                        error: Some(err_detail.clone()),
                    },
                );
                return Err(err_detail);
            }
            CompileMemoryPlan::Lean { workspace_mb } => {
                let _ = app.emit(
                    "upscale-compile-progress",
                    UpscaleCompileProgress {
                        slot,
                        filename: filename.clone(),
                        stage: "Мало свободной памяти — сборка в экономном профиле (Level 3)...".to_string(),
                        percent: 6.0,
                        is_finished: false,
                        error: None,
                    },
                );
                (
                    3u32,
                    format!("{workspace_mb}M"),
                    format!("{workspace_mb}M"),
                    Some("Экономный профиль"),
                )
            }
            CompileMemoryPlan::Full {
                primary_workspace_mb,
                fallback_workspace_mb,
            } => (
                5u32,
                format!("{primary_workspace_mb}M"),
                format!("{fallback_workspace_mb}M"),
                None,
            ),
        };

    // Emit initial compilation start event when running normal profile
    if initial_stage_prefix.is_none() {
        let _ = app.emit(
            "upscale-compile-progress",
            UpscaleCompileProgress {
                slot,
                filename: filename.clone(),
                stage: "Инициализация параметров сборщика...".to_string(),
                percent: 5.0,
                is_finished: false,
                error: None,
            },
        );
    }

    println!(
        "[L-MPV][Upscale] Запуск предварительной компиляции 1080p для модели: {} (слот {})",
        filename, slot
    );

    let onnx_path = models_dir.join(&filename);

    // Check ONNX model tensor format (FP16 vs FP32) in the blocking task pool
    // so we don't block the main Tokio async executor
    let onnx_path_fp16 = onnx_path.clone();
    let inf_dir_fp16 = inf_dir.clone();
    spawn_build_task(&operation, &vram_guard, move || {
        ensure_onnx_model_fp16(&onnx_path_fp16, &inf_dir_fp16);
    })
    .await
    .map_err(|e| format!("Ошибка задачи проверки FP16: {}", e))?;

    // Prepare TensorRT engine build command
    let model_stem = filename
        .strip_suffix(".onnx")
        .or_else(|| filename.strip_suffix(".ONNX"))
        .unwrap_or(&filename)
        .to_string();
    let crc = super::config::crc32_ieee(model_stem.as_bytes());

    // Sanitize GPU name strictly per libaji rules (sanitize_token)
    let gpu_clean = super::hardware::sanitize_gpu_token(&gpu.name);
    // Determine architecture generation for engine filename suffix (-sm12, -sm8, -sm7, -sm6)
    let sm_suffix =
        super::hardware::determine_nvidia_sm_major(&gpu.name, &gpu.sm_architecture);

    // IMPORTANT: Hash 780037328 matches aji.dll's setting:
    // "--builderOptimizationLevel=5 --optShapes=input:1x3x1080x1920 --skipInference"
    // aji.dll loads the engine with this exact hash for 1080p.
    let engine_filename = format!(
        "aji-{:08x}.780037328.trt-{}.gpu-{}-{}.engine",
        crc, super::config::TRT_CACHE_VERSION, gpu_clean, sm_suffix
    );
    let save_engine_path = models_dir.join(&engine_filename);

    // Save build logs to persistent logs/ folder so users can send them on errors
    let build_log_path = logs_dir.join(format!("compile_{}.log", engine_filename));
    let attempt1_log_path = logs_dir.join(format!("compile_{}_attempt1.log", engine_filename));

    // Pre-remove old logs if left over from previous runs
    let _ = std::fs::remove_file(&build_log_path);
    let _ = std::fs::remove_file(&attempt1_log_path);

    let tcache = models_dir.join(format!("{}.timing.cache", model_stem));
    let tcache_lock = models_dir.join(format!("{}.timing.cache.lock", model_stem));
    let root = super::config::get_app_root_dir();
    let gpu_key = super::compatibility::gpu_key(&gpu);
    let build_context = {
        let root = root.clone();
        let onnx_path = onnx_path.clone();
        let gpu_key = gpu_key.clone();
        spawn_build_task(&operation, &vram_guard, move || {
            super::compatibility::model_context_token(&root, &onnx_path, &gpu_key)
        })
        .await
        .map_err(|e| format!("Model verification failed: {e}"))??
    };
    // Only the explicit rebuild action archives old artifacts. A failed rebuild
    // of the active TensorRT slot must not silently fall back to compiling it in mpv.
    if prev_backend.eq_ignore_ascii_case("TensorRT")
        && compiles_active_model(vram_guard.prev_filename.as_deref(), prev_slot, &filename, slot)
    {
        vram_guard.had_active_ai.store(false, Ordering::Release);
    }
    super::compatibility::archive_model_cache(&onnx_path)?;

    // Attempt 1: Full optimization (Level 5) or Lean profile (Level 3) when memory is tight
    let is_running = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
    let monitor_guard = MonitorGuard {
        is_running: is_running.clone(),
    };
    let monitor_handle = spawn_build_monitor(
        app.clone(),
        slot,
        filename.clone(),
        build_log_path.clone(),
        is_running.clone(),
        8.0,
        initial_stage_prefix,
    );

    let trtexec_path_task = trtexec_path.clone();
    let inf_dir_task = inf_dir.clone();
    let onnx_path_task = onnx_path.clone();
    let save_engine_path_task = save_engine_path.clone();
    let tcache_task = tcache.clone();
    let build_log_task = build_log_path.clone();
    let primary_ws_owned = initial_workspace_pool.clone();

    let mut status = spawn_build_task(&operation, &vram_guard, move || {
        let opts = TrtBuildOptions {
            trtexec_path: &trtexec_path_task,
            inf_dir: &inf_dir_task,
            onnx_path: &onnx_path_task,
            save_engine_path: &save_engine_path_task,
            tcache_path: &tcache_task,
            build_log_path: &build_log_task,
            opt_level: initial_opt_level,
            workspace_mem: &primary_ws_owned,
        };
        run_trtexec_build(&opts)
    })
    .await
    .map_err(|e| format!("Ошибка потока выполнения сборщика: {}", e))??;

    drop(monitor_guard);
    let _ = monitor_handle.await;

    // Check whether failure was due to Out of Memory / commit exhaustion
    let mut fallback_applied = initial_opt_level == 3;
    if !status.success() && initial_opt_level > 3 {
        let log_content = std::fs::read_to_string(&build_log_path).unwrap_or_default();
        if is_oom_error(&log_content) {
            println!(
                "[L-MPV][Upscale] Зафиксирована нехватка VRAM/RAM при уровне 5. Запуск безопасного режима (Level 3, workspace {fallback_workspace_pool})..."
            );

            // Preserve Attempt 1's log so the real reason Level 5 failed is never lost.
            let _ = std::fs::remove_file(&attempt1_log_path);
            let _ = std::fs::rename(&build_log_path, &attempt1_log_path);

            // Clean up corrupted cache and partial engine before retrying
            let _ = std::fs::remove_file(&save_engine_path);
            let _ = std::fs::remove_file(&tcache);
            let _ = std::fs::remove_file(&tcache_lock);

            let _ = app.emit(
                "upscale-compile-progress",
                UpscaleCompileProgress {
                    slot,
                    filename: filename.clone(),
                    stage: "Нехватка памяти. Повторная сборка с оптимизированным профилем (Level 3)...".to_string(),
                    percent: 12.0,
                    is_finished: false,
                    error: None,
                },
            );

            // Attempt 2: Safe profile (Level 3, bounded workspace pool)
            let is_running_fallback =
                std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
            let monitor_fallback_guard = MonitorGuard {
                is_running: is_running_fallback.clone(),
            };
            let monitor_fallback = spawn_build_monitor(
                app.clone(),
                slot,
                filename.clone(),
                build_log_path.clone(),
                is_running_fallback.clone(),
                12.0,
                Some("Безопасный профиль"),
            );

            let trtexec_path_retry = trtexec_path.clone();
            let inf_dir_retry = inf_dir.clone();
            let onnx_path_retry = onnx_path.clone();
            let save_engine_path_retry = save_engine_path.clone();
            let tcache_retry = tcache.clone();
            let build_log_retry = build_log_path.clone();
            let fallback_ws_owned = fallback_workspace_pool.clone();

            status = spawn_build_task(&operation, &vram_guard, move || {
                let opts = TrtBuildOptions {
                    trtexec_path: &trtexec_path_retry,
                    inf_dir: &inf_dir_retry,
                    onnx_path: &onnx_path_retry,
                    save_engine_path: &save_engine_path_retry,
                    tcache_path: &tcache_retry,
                    build_log_path: &build_log_retry,
                    opt_level: 3,
                    workspace_mem: &fallback_ws_owned,
                };
                run_trtexec_build(&opts)
            })
            .await
            .map_err(|e| format!("Ошибка потока выполнения сборщика: {}", e))??;

            drop(monitor_fallback_guard);
            let _ = monitor_fallback.await;
            fallback_applied = true;
        }
    }

    if !status.success() {
        let log_txt = std::fs::read_to_string(&build_log_path).unwrap_or_default();
        let err_detail = extract_trtexec_errors(&log_txt, status.code());

        // Delete broken/empty .engine file and corrupted cache if created
        let _ = std::fs::remove_file(&save_engine_path);
        let _ = std::fs::remove_file(&tcache);
        let _ = std::fs::remove_file(&tcache_lock);

        crate::log_error(
            "TensorRT Compiler",
            &format!("Сбой оптимизации модели {}: {}", filename, err_detail),
        );

        let _ = app.emit(
            "upscale-compile-progress",
            UpscaleCompileProgress {
                slot,
                filename: filename.clone(),
                stage: "Ошибка компиляции".to_string(),
                percent: 100.0,
                is_finished: true,
                error: Some(err_detail.clone()),
            },
        );

        return Err(format!("Ошибка компиляции TensorRT: {}", err_detail));
    }

    // Verify actual .engine file creation on disk and non-zero size
    let engine_created = save_engine_path.exists()
        && std::fs::metadata(&save_engine_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    if !engine_created {
        let err_detail =
            "Файл движка TensorRT (.engine) не был создан или имеет нулевой размер."
                .to_string();
        let _ = std::fs::remove_file(&save_engine_path);
        let _ = std::fs::remove_file(&tcache);

        let _ = app.emit(
            "upscale-compile-progress",
            UpscaleCompileProgress {
                slot,
                filename: filename.clone(),
                stage: "Ошибка сборки".to_string(),
                percent: 100.0,
                is_finished: true,
                error: Some(err_detail.clone()),
            },
        );

        return Err(format!("Ошибка компиляции TensorRT: {}", err_detail));
    }

    spawn_build_task(&operation, &vram_guard, move || {
        if super::compatibility::model_context_token(&root, &onnx_path, &gpu_key)? != build_context {
            return Err("UPSCALE_RUNTIME_UPDATE:TensorRT".into());
        }
        super::compatibility::record_model(&root, &onnx_path, &gpu_key)
    })
    .await
    .map_err(|e| format!("Compiled model verification failed: {e}"))??;
    vram_guard.had_active_ai.store(had_active_ai, Ordering::Release);
    vram_guard.compile_succeeded.store(true, Ordering::Release);

    let _ = app.emit(
        "upscale-compile-progress",
        UpscaleCompileProgress {
            slot,
            filename: filename.clone(),
            stage: "1080p движок готов!".to_string(),
            percent: 100.0,
            is_finished: true,
            error: None,
        },
    );

    // Create a human-readable descriptor file so the user can see ONNX <-> .engine mapping
    let info_filename = format!("{}.engine.info.txt", model_stem);
    let info_content = format!(
        "=== Скомпилированный движок NVIDIA TensorRT 1080p ===\n\
         Исходная модель: {}\n\
         Файл движка: {}\n\
         Целевое разрешение: 1080p -> 4K\n\
         Видеокарта: {} ({})\n\
         Профиль оптимизации: {}\n\
         Статус: Готов к аппаратному воспроизведению\n",
        filename,
        engine_filename,
        gpu.name,
        sm_suffix,
        if fallback_applied {
            "Level 3 (Safe VRAM Profile)"
        } else {
            "Level 5 (Full Optimization)"
        }
    );
    let _ = std::fs::write(models_dir.join(info_filename), info_content);

    let _ = std::fs::remove_file(&build_log_path);
    let _ = std::fs::remove_file(&attempt1_log_path);
    println!(
        "[L-MPV][Upscale] Модель {} успешно скомпилирована для 1080p.",
        filename
    );
    Ok(format!("Модель {} успешно оптимизирована для 1080p!", filename))
}

/// Checks ONNX model tensor bitness and converts FP32 to FP16 if needed.
/// aji.dll passes an FP16 (__half) buffer to the model input tensor.
/// If the model graph is in FP32, byte misalignment causes rainbow noise.
fn ensure_onnx_model_fp16(onnx_path: &std::path::Path, inf_dir: &std::path::Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        let converter_exe = inf_dir.join("l-mpv_convert_fp16.exe");
        if converter_exe.exists() {
            println!(
                "[L-MPV][Upscale] Найден нативный конвертер l-mpv_convert_fp16.exe, запуск..."
            );
            let mut cmd = std::process::Command::new(&converter_exe);
            cmd.arg(onnx_path.to_string_lossy().as_ref());
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            if let Ok(mut child) = cmd.spawn() {
                let _reg = ChildProcessRegistration::register(&child);
                if let Ok(status) = child.wait() {
                    if status.success() {
                        println!(
                            "[L-MPV][Upscale] Успешно выполнена проверка/конвертация нативным конвертером."
                        );
                        return;
                    }
                }
            }
            println!(
                "[L-MPV][Upscale] Нативный конвертер завершился с ошибкой, попытка использовать Python..."
            );
        }

        let py_code = r#"
import sys, onnx
try:
    from onnxconverter_common import float16
    p = sys.argv[1]
    m = onnx.load(p, load_external_data=False)
    if m.graph.input and m.graph.input[0].type.tensor_type.elem_type == 1:
        print(f"[L-MPV][Upscale] Модель {p} имеет формат FP32...")
        m_fp16 = float16.convert_float_to_float16(m, keep_io_types=False)
        onnx.save(m_fp16, p)
        print(f"[L-MPV][Upscale] Модель успешно сконвертирована в FP16.")
except Exception as e:
    print(f"[L-MPV][Upscale] Ошибка проверки/конвертации FP16: {e}")
"#;

        let binaries = ["python", "py", "python3"];
        for bin in binaries {
            let mut cmd = std::process::Command::new(bin);
            if bin == "py" {
                cmd.args(["-3", "-c", py_code, onnx_path.to_string_lossy().as_ref()]);
            } else {
                cmd.args(["-c", py_code, onnx_path.to_string_lossy().as_ref()]);
            }
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            if let Ok(mut child) = cmd.spawn() {
                let _reg = ChildProcessRegistration::register(&child);
                if let Ok(status) = child.wait() {
                    if status.success() {
                        break;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_rebuild_suppresses_restore_only_for_active_filename_after_reorder() {
        // A was active at slot 1; reorder now maps B->1 and A->2.
        // Rebuilding A must suppress restoration on failure, even at its new slot.
        assert!(compiles_active_model(Some("a.onnx"), 1, "a.onnx", 2));
        assert!(compiles_active_model(Some("A.ONNX"), 1, "a.onnx", 2));
        // Rebuilding B at A's old number must still restore the unrelated active A.
        assert!(!compiles_active_model(Some("a.onnx"), 1, "b.onnx", 1));
        assert!(compiles_active_model(None, 1, "a.onnx", 1));
        assert!(!compiles_active_model(None, 1001, "a.onnx", 1));
    }

    #[test]
    fn restore_identity_comes_from_applied_config_not_new_slot_occupant() {
        let raw = "[global]\ndefault_slot=1\n[slot_1]\nchain_1_model_1_name=a\n[slot_2]\nchain_1_model_1_name=b\n";
        assert_eq!(configured_model_identity(Some(raw), 1).as_deref(), Some("a.onnx"));
        assert_eq!(configured_model_identity(Some(raw), 2).as_deref(), Some("b.onnx"));
        assert!(configured_model_identity(Some(raw), 1001).is_none());
    }

    #[test]
    fn test_is_oom_error_detection() {
        let sample_oom = "\
[09/19/2026-16:05:54] [I] [TRT] Compiler backend is used during engine build.\n\
[09/19/2026-16:06:49] [E] Error[1]: [defaultAllocator.cpp:62] Error Code 1: Cuda Runtime (cudaError 2: out of memory)\n\
[09/19/2026-16:06:49] [W] [TRT] Requested amount of GPU memory (2242164096 bytes) could not be allocated.\n";
        assert!(is_oom_error(sample_oom));

        let sample_commit = "VirtualAlloc failed: Error 0x5AF (paging file too small)";
        assert!(is_oom_error(sample_commit));
        assert!(is_commit_limit_error(sample_commit));
        assert!(extract_trtexec_errors(sample_commit, Some(1)).contains("0x5AF"));

        let sample_normal =
            "[09/19/2026-16:05:49] [I] Engine built successfully.";
        assert!(!is_oom_error(sample_normal));
    }

    #[test]
    fn choose_compile_memory_plan_handles_insufficient_lean_and_full() {
        assert_eq!(
            choose_compile_memory_plan(
                16.0,
                Some(SystemMemorySnapshot {
                    avail_phys_mb: 1500,
                    total_phys_mb: 32768,
                    avail_commit_mb: 1800,
                    total_commit_mb: 36864,
                }),
            ),
            CompileMemoryPlan::Insufficient {
                avail_commit_mb: 1800,
                avail_phys_mb: 1500,
            }
        );
        assert_eq!(
            choose_compile_memory_plan(
                16.0,
                Some(SystemMemorySnapshot {
                    avail_phys_mb: 3000,
                    total_phys_mb: 32768,
                    avail_commit_mb: 8000,
                    total_commit_mb: 40960,
                }),
            ),
            CompileMemoryPlan::Lean { workspace_mb: 1024 }
        );
        assert_eq!(
            choose_compile_memory_plan(
                16.0,
                Some(SystemMemorySnapshot {
                    avail_phys_mb: 8000,
                    total_phys_mb: 32768,
                    avail_commit_mb: 8000,
                    total_commit_mb: 40960,
                }),
            ),
            CompileMemoryPlan::Full {
                primary_workspace_mb: 2048,
                fallback_workspace_mb: 1024,
            }
        );
        assert_eq!(
            choose_compile_memory_plan(
                16.0,
                Some(SystemMemorySnapshot {
                    avail_phys_mb: 12000,
                    total_phys_mb: 32768,
                    avail_commit_mb: 16000,
                    total_commit_mb: 49152,
                }),
            ),
            CompileMemoryPlan::Full {
                primary_workspace_mb: 4096,
                fallback_workspace_mb: 2048,
            }
        );
    }

    #[test]
    fn test_extract_trtexec_errors_skips_info() {
        let sample_log = "\
[09/19/2026-16:05:49] [I] timingCacheFile: C:\\cache.timing.cache\n\
[09/19/2026-16:05:49] [I] errorOnTimingCacheMiss: Disabled\n\
[09/19/2026-16:06:49] [E] Error[1]: [defaultAllocator.cpp:62] Error Code 1: Cuda Runtime (cudaError 2: out of memory)\n\
[09/19/2026-16:06:49] [W] [TRT] Requested amount of GPU memory (2242164096 bytes) could not be allocated.\n";
        let extracted = extract_trtexec_errors(sample_log, Some(1));
        assert!(!extracted.contains("errorOnTimingCacheMiss"));
        assert!(extracted.contains("cudaError 2: out of memory"));
        assert!(extracted.contains("could not be allocated"));
    }

    #[test]
    fn test_resolve_post_compile_restore_target_preserves_directml() {
        assert_eq!(
            resolve_post_compile_restore_target("DirectML", 2, 4, true),
            ("DirectML".to_string(), 2)
        );
        assert_eq!(
            resolve_post_compile_restore_target("DirectML", 2, 4, false),
            ("DirectML".to_string(), 2)
        );
        assert_eq!(
            resolve_post_compile_restore_target("TensorRT", 1, 3, true),
            ("TensorRT".to_string(), 3)
        );
        assert_eq!(
            resolve_post_compile_restore_target("TensorRT", 1, 3, false),
            ("TensorRT".to_string(), 1)
        );
    }

    #[test]
    fn test_child_process_registration_cleanup() {
        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/C", "echo", "ok"]);
        if let Ok(mut child) = cmd.spawn() {
            let pid = child.id();
            {
                let _reg = ChildProcessRegistration::register(&child);
                assert!(active_pids().lock().unwrap().contains(&pid));
            }
            let _ = child.wait();
            assert!(!active_pids().lock().unwrap().contains(&pid));
        }
    }
}
