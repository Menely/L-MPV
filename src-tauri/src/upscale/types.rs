//! Data models and parameter structs for the AI Upscaling subsystem.

use serde::{Deserialize, Serialize};

/// Metadata for an individual ONNX model file in the library
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelFileItem {
    /// Model filename (e.g., `2x_AnimeJaNai_HD_V3.1_Balanced.onnx`)
    pub filename: String,
    /// Human-readable display name of the model
    pub display_name: String,
    /// File size in bytes
    pub size_bytes: u64,
    /// Assigned inference filter slot number (from 1001 to 9999)
    pub slot: u32,
    /// Full absolute path to the model file
    pub full_path: String,
    /// Flag indicating whether a compiled TensorRT .engine exists for 1080p resolution
    pub has_engine_1080p: bool,
    /// Existing cache belongs to an old or unverified runtime/model/GPU context.
    pub engine_outdated: bool,
}

/// Upscaling settings exchanged between frontend and backend
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpscaleSettings {
    /// Operating mode: "off" (disabled) or "ai" (active)
    pub mode: String,
    /// Active filter slot for inference (default 1001)
    pub active_slot: u32,
    /// Selected inference engine: "DirectML" or "TensorRT"
    pub backend: String,
    /// Selected model file for the active slot
    pub selected_model: String,
}

impl Default for UpscaleSettings {
    fn default() -> Self {
        Self {
            mode: "off".to_string(),
            active_slot: 1001,
            backend: "DirectML".to_string(),
            selected_model: String::new(),
        }
    }
}

/// Hardware specifications of the detected graphics adapter (GPU)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GpuHardwareInfo {
    /// Full GPU name (e.g., "NVIDIA GeForce RTX 5070 Ti")
    pub name: String,
    /// Vendor ("NVIDIA" | "AMD" | "Intel" | "Microsoft" | "Unknown")
    pub vendor: String,
    /// PCI Vendor ID (e.g., 0x10DE)
    pub vendor_id: u32,
    /// Graphics chip Device ID
    pub device_id: u32,
    /// Recommended upscaling engine ("TensorRT" for NVIDIA, "DirectML" for AMD/Intel)
    pub recommended_backend: String,
    /// Support for the NVIDIA TensorRT hardware/software stack
    pub supports_tensorrt: bool,
    /// NVIDIA shader block architecture ("sm120", "sm89", "sm86", "sm80", "sm75", "ptx")
    pub sm_architecture: String,
    /// Dedicated video memory (VRAM) in bytes
    pub vram_bytes: u64,
}

/// Complete status of the upscaling subsystem and available components
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpscaleStatus {
    /// Whether the native inference filter is supported in libmpv-2.dll
    pub filter_supported: bool,
    /// Presence of the inference binary bridge aji.dll
    pub aji_present: bool,
    /// Presence of the complete DirectML library set (DirectML.dll, onnxruntime.dll, aji_dml.dll)
    pub directml_present: bool,
    /// Presence of the complete NVIDIA TensorRT library set (aji_trt.dll, nvinfer_11.dll)
    pub tensorrt_present: bool,
    pub directml_update_required: bool,
    pub tensorrt_update_required: bool,
    pub player_update_required: bool,
    pub runtime_restart_required: bool,
    /// Number of ONNX models found in models/onnx/
    pub models_count: usize,
    /// Path to the models directory
    pub models_dir: String,
    /// List of discovered model files
    pub models: Vec<ModelFileItem>,
    /// Hardware information about the installed GPU
    pub gpu_info: GpuHardwareInfo,
}

/// Logical action performed during an inference engine installation step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadStepAction {
    Download,
    Extract,
    Reuse,
    Done,
    Failed,
}

/// Component or engine identifier associated with an installation step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadStepComponent {
    Aji,
    Onnxruntime,
    Directml,
    TrtRuntime,
    Converter,
    TrtBuilder,
    #[serde(rename = "DirectML")]
    DirectMlEngine,
    #[serde(rename = "TensorRT")]
    TensorRtEngine,
}

/// Structured stage descriptor for frontend localization; `stage` remains the backend log message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadStep {
    pub action: DownloadStepAction,
    pub component: DownloadStepComponent,
    /// 1-based step index among downloads for this engine (`0` when non-indexed).
    pub index: u8,
    /// Total download steps for this engine (`0` when non-indexed).
    pub count: u8,
    /// GPU architecture of a TensorRT builder (e.g., `sm75`, `ptx`).
    pub arch: Option<String>,
    /// Graphics card name for a completed TensorRT installation.
    pub gpu: Option<String>,
}

impl DownloadStep {
    /// Creates a step descriptor without architecture or GPU metadata.
    pub fn new(
        action: DownloadStepAction,
        component: DownloadStepComponent,
        index: u8,
        count: u8,
    ) -> Self {
        Self {
            action,
            component,
            index,
            count,
            arch: None,
            gpu: None,
        }
    }

    /// Attaches target GPU SM architecture (e.g., `sm89`, `ptx`).
    pub fn with_arch(mut self, arch: impl Into<String>) -> Self {
        self.arch = Some(arch.into());
        self
    }

    /// Attaches detected GPU device name for final status reporting.
    pub fn with_gpu(mut self, gpu: impl Into<String>) -> Self {
        self.gpu = Some(gpu.into());
        self
    }
}

/// Progress information for inference engine download and extraction
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpscaleDownloadProgress {
    /// Engine name ("DirectML" or "TensorRT")
    pub engine: String,
    /// Backend log text for the current stage.
    pub stage: String,
    /// Structured stage descriptor used by the UI for localization.
    #[serde(default)]
    pub step: Option<DownloadStep>,
    /// Completion percentage from 0.0 to 100.0
    pub percent: f64,
    /// Downloaded bytes for the current file
    pub downloaded_bytes: u64,
    /// Total size of the current file in bytes
    pub total_bytes: u64,
    /// Flag indicating all installation stages are complete
    pub is_finished: bool,
    /// Error description if an error occurred
    pub error: Option<String>,
}

#[cfg(test)]
mod download_step_tests {
    use super::*;

    #[test]
    fn step_serializes_with_expected_camel_case_contract() {
        let progress = UpscaleDownloadProgress {
            engine: "TensorRT".into(),
            stage: "log".into(),
            step: Some(
                DownloadStep::new(
                    DownloadStepAction::Download,
                    DownloadStepComponent::TrtBuilder,
                    4,
                    4,
                )
                .with_arch("sm89"),
            ),
            percent: 52.0,
            downloaded_bytes: 1,
            total_bytes: 2,
            is_finished: false,
            error: None,
        };
        let json = serde_json::to_value(&progress).unwrap();
        assert_eq!(
            json["step"],
            serde_json::json!({
                "action": "download",
                "component": "trtBuilder",
                "index": 4,
                "count": 4,
                "arch": "sm89",
                "gpu": null,
            })
        );
    }

    #[test]
    fn legacy_progress_without_step_deserializes() {
        let raw = r#"{"engine":"DirectML","stage":"x","percent":0,"downloaded_bytes":0,"total_bytes":0,"is_finished":false,"error":null}"#;
        let parsed: UpscaleDownloadProgress = serde_json::from_str(raw).unwrap();
        assert!(parsed.step.is_none());
    }
}

/// Progress information for 1080p TensorRT .engine precompilation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpscaleCompileProgress {
    /// Assigned model slot number
    pub slot: u32,
    /// Model filename
    pub filename: String,
    /// Current optimization stage description
    pub stage: String,
    /// Build completion percentage from 0.0 to 100.0
    pub percent: f64,
    /// Build completion flag
    pub is_finished: bool,
    /// Build error description if an error occurred
    pub error: Option<String>,
}

