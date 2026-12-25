//! Management module for the neural upscaling subsystem (AI Upscaling)
//! and universal ONNX model library.

pub mod config;
pub mod compatibility;
pub mod controller;
pub mod downloader;
pub mod engine_builder;
pub mod hardware;
pub mod runtime_state;
pub mod types;
mod verification_cache;
mod archive_integrity;
mod operation;

// Re-export data models for use by external modules
pub use config::{
    check_upscale_status_internal, ensure_inference_environment, get_app_root_dir,
    get_inference_dir, get_models_dir, get_upscale_conf_path, scan_onnx_models_internal,
    write_upscale_conf,
};
pub use engine_builder::shutdown_active_processes;
pub use hardware::{detect_system_gpu, determine_nvidia_sm};
pub use types::{GpuHardwareInfo, ModelFileItem, UpscaleSettings, UpscaleStatus};

use crate::commands::PlayerState;
use tauri::State;

// ─── Tauri IPC Commands for Frontend Communication ──────────────────────────

/// Retrieves upscaling subsystem status and model list
#[tauri::command]
pub async fn get_upscale_status() -> Result<UpscaleStatus, String> {
    tauri::async_runtime::spawn_blocking(config::check_upscale_status_internal)
        .await
        .map_err(|e| format!("Upscale status verification failed: {e}"))
}

/// Retrieves detailed hardware GPU adapter information
#[tauri::command]
pub async fn get_system_gpu_info() -> Result<GpuHardwareInfo, String> {
    tauri::async_runtime::spawn_blocking(hardware::detect_system_gpu)
        .await
        .map_err(|e| format!("GPU detection failed: {e}"))
}

/// Returns the live runtime state and latest diagnostic errors of the AI upscaling filter.
#[tauri::command]
pub fn get_upscale_runtime_state() -> runtime_state::UpscaleRuntimeState {
    runtime_state::snapshot()
}

/// Scans the universal `models/onnx/` folder
#[tauri::command]
pub async fn scan_onnx_models() -> Result<Vec<ModelFileItem>, String> {
    tauri::async_runtime::spawn_blocking(config::scan_onnx_models_internal)
        .await
        .map_err(|e| format!("Model verification failed: {e}"))
}

/// Opens the models folder in Windows Explorer
#[tauri::command]
pub fn open_models_folder() -> Result<(), String> {
    controller::open_models_folder_impl()
}

/// Opens the inference libraries directory in Windows Explorer
#[tauri::command]
pub fn open_inference_folder() -> Result<(), String> {
    controller::open_inference_folder_impl()
}

/// Applies upscaling settings (mode, backend, active slot)
#[tauri::command]
pub async fn apply_upscale_settings(
    state: State<'_, PlayerState>,
    settings: UpscaleSettings,
) -> Result<(), String> {
    let mpv = state.mpv.clone();
    tauri::async_runtime::spawn_blocking(move || {
        controller::apply_upscale_settings_impl(&mpv, settings)
    })
    .await
    .map_err(|e| format!("Upscale activation failed: {e}"))?
}

/// Background download of inference engine libraries (DirectML / TensorRT)
#[tauri::command]
pub async fn download_inference_engine(
    app: tauri::AppHandle,
    engine: String,
) -> Result<String, String> {
    downloader::download_inference_engine_impl(app, engine).await
}

/// Deletes libraries of the selected inference engine from inference/
#[tauri::command]
pub async fn delete_inference_engine(backend: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || downloader::delete_inference_engine_impl(backend))
        .await
        .map_err(|e| format!("Runtime deletion failed: {e}"))?
}

/// Switches neural network presets on the fly via Shift+1..4 hotkeys
#[tauri::command]
pub async fn switch_upscale_network_hotkey(
    state: State<'_, PlayerState>,
    slot: u32,
    backend: Option<String>,
) -> Result<(), String> {
    let mpv = state.mpv.clone();
    tauri::async_runtime::spawn_blocking(move || {
        controller::switch_upscale_network_hotkey_impl(&mpv, slot, backend)
    })
    .await
    .map_err(|e| format!("Upscale switching failed: {e}"))?
}

/// Background precompilation of TensorRT .engine for a specific model at 1080p
#[tauri::command]
pub async fn precompile_model_engine_1080p(
    app: tauri::AppHandle,
    slot: u32,
    filename: String,
) -> Result<String, String> {
    engine_builder::precompile_model_engine_1080p_impl(app, slot, filename).await
}

/// Saves the user's model order to config/models_order.json
#[tauri::command]
pub fn save_models_order(order: Vec<String>) -> Result<(), String> {
    config::save_models_order_internal(&order)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_crc32_algorithm() {
        use config::crc32_ieee;
        let test_stem = "2x_AnimeJaNai_V2_Compact_36k";
        let crc = crc32_ieee(test_stem.as_bytes());
        // Must match the hash in aji_trt.dll (0xcff3dc28) exactly
        assert_eq!(crc, 0xcff3dc28);
    }

    #[test]
    fn test_gpu_detection() {
        let gpu = hardware::detect_system_gpu();
        println!("\n=== Тест распознавания GPU ===");
        println!("Имя: {}", gpu.name);
        println!("Производитель: {}", gpu.vendor);
        println!("Vendor ID: {:#x}", gpu.vendor_id);
        println!("Device ID: {:#x}", gpu.device_id);
        println!("Поддержка TensorRT: {}", gpu.supports_tensorrt);
        println!("Рекомендуемый бэкенд: {}", gpu.recommended_backend);
        println!("Архитектура SM: {}", gpu.sm_architecture);
        println!("VRAM: {:.2} ГБ", gpu.vram_bytes as f64 / (1024.0 * 1024.0 * 1024.0));
        println!("==============================\n");
        assert!(!gpu.name.is_empty());
    }

    #[test]
    fn test_sm_architecture_mapping() {
        assert_eq!(determine_nvidia_sm("NVIDIA GeForce RTX 5070 Ti", 0), "sm120");
        assert_eq!(determine_nvidia_sm("NVIDIA GeForce RTX 4080", 0), "sm89");
        assert_eq!(determine_nvidia_sm("NVIDIA GeForce RTX 3070", 0), "sm86");
        assert_eq!(determine_nvidia_sm("NVIDIA GeForce RTX 2060", 0), "sm75");
        assert_eq!(determine_nvidia_sm("Some Future GPU", 0), "ptx");
    }
}
