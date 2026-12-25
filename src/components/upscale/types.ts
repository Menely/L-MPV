export interface ModelFileItem {
  filename: string;
  display_name: string;
  size_bytes: number;
  slot: number;
  full_path: string;
  has_engine_1080p?: boolean;
  engine_outdated?: boolean;
}

export interface GpuHardwareInfo {
  name: string;
  vendor: string;
  vendor_id: number;
  device_id: number;
  recommended_backend: "TensorRT" | "DirectML";
  supports_tensorrt: boolean;
  sm_architecture: string;
  vram_bytes: number;
}

export interface UpscaleStatus {
  filter_supported: boolean;
  aji_present: boolean;
  directml_present: boolean;
  tensorrt_present: boolean;
  directml_update_required?: boolean;
  tensorrt_update_required?: boolean;
  player_update_required?: boolean;
  runtime_restart_required?: boolean;
  models_count: number;
  models_dir: string;
  models: ModelFileItem[];
  gpu_info?: GpuHardwareInfo;
}

export interface UpscaleSettings {
  mode: "off" | "ai";
  active_slot: number;
  backend: "DirectML" | "TensorRT";
  selected_model: string;
}

export type DownloadStepAction = "download" | "extract" | "reuse" | "done" | "failed";

export type DownloadStepComponent =
  | "aji"
  | "onnxruntime"
  | "directml"
  | "trtRuntime"
  | "converter"
  | "trtBuilder"
  | "DirectML"
  | "TensorRT";

export interface DownloadStep {
  action: DownloadStepAction;
  component: DownloadStepComponent;
  /** 1-based step index among downloads for this engine (`0` when non-indexed). */
  index: number;
  count: number;
  arch?: string | null;
  gpu?: string | null;
}

export interface DownloadProgressPayload {
  engine: string;
  stage: string;
  /** Structured stage descriptor used by the UI for localization. */
  step?: DownloadStep | null;
  percent: number;
  downloaded_bytes: number;
  total_bytes: number;
  is_finished: boolean;
  error?: string | null;
}

export interface UpscaleCompileProgress {
  slot: number;
  filename: string;
  stage: string;
  percent: number;
  is_finished: boolean;
  error?: string | null;
}

export type UpscaleRuntimePhase =
  | "off"
  | "starting"
  | "idle"
  | "active"
  | "passthrough"
  | "building_engine"
  | "failed";

export type UpscaleFailureReason =
  | "cuda_context_poisoned"
  | "illegal_memory_access"
  | "allocation_failed"
  | "incompatible_hwdec"
  | "shader_or_kernel_failed"
  | "engine_load_failed"
  | "runtime_missing"
  | "runtime_update_required"
  | "player_update_required"
  | "model_missing"
  | "model_rebuild_required"
  | "filter_add_failed"
  | "filter_disabled_by_mpv"
  | "unknown";

export type UpscaleStateOrigin = "controller" | "monitor";

export interface UpscaleRuntimeState {
  phase: UpscaleRuntimePhase;
  origin: UpscaleStateOrigin;
  backend?: string | null;
  slot?: number | null;
  model_name?: string | null;
  input_resolution?: string | null;
  output_resolution?: string | null;
  hwdec_format?: string | null;
  aji_backend_label?: string | null;
  failure_reason?: UpscaleFailureReason | null;
  last_error?: string | null;
  recent_errors: string[];
  restart_required: boolean;
  notify_failure: boolean;
  seq: number;
  updated_at: string;
  logs_dir: string;
}

