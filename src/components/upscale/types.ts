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

