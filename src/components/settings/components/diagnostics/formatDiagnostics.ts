import type { SystemDiagnosticsInfo } from "../../lib/systemDiagnostics";

const INVALID_PATHS = new Set(["missing", "Отсутствует", "Missing"]);
const UNKNOWN_VERSIONS = new Set(["unknown", "Не определён"]);

export type RuntimeChipState = "ok" | "warn" | "muted";

export interface AiRuntimeChipInfo {
  id: "tensorrt" | "directml" | "aji";
  label: string;
  state: RuntimeChipState;
  badgeText: string;
  tooltip: string;
}

/**
 * Formats FFmpeg version string, stripping extra build noise.
 */
export function formatFfmpegVersion(
  info: SystemDiagnosticsInfo | null,
  labels: { ffmpegInstalledUnknown: string; statusMissing: string },
): string {
  if (!info) return "";
  const raw =
    info.ffmpeg_version === "installed_unknown"
      ? labels.ffmpegInstalledUnknown
      : info.ffmpeg_version === "missing"
      ? labels.statusMissing
      : info.ffmpeg_version ?? "";

  return raw
    .replace(/^ffmpeg\s+version\s+/i, "")
    .replace(/\s+Copyright\s*\(c\).*/i, "")
    .replace(/-essentials_build/i, "")
    .replace(/-www\.gyan\.dev/i, " (gyan.dev)")
    .trim();
}

/**
 * Formats displayable libmpv engine version.
 */
export function formatLibmpvVersion(
  info: SystemDiagnosticsInfo | null,
  labels: { libmpvActiveFallback: string; libmpvNotLoaded: string },
): string {
  if (!info) return "";
  if (info.libmpv_version === "active_fallback") {
    return labels.libmpvActiveFallback;
  }
  if (info.libmpv_version === "not_loaded") {
    return labels.libmpvNotLoaded;
  }
  return info.libmpv_version;
}

/**
 * Formats MediaInfo version without redundant library prefix.
 */
export function formatMediainfoVersion(info: SystemDiagnosticsInfo): string {
  return info.mediainfo_version.replace(/^MediaInfoLib\s*-\s*/i, "").trim();
}

interface BackendChipSpec {
  id: "tensorrt" | "directml";
  label: string;
  runtimeAvailable: boolean;
  pluginAvailable: boolean;
  ajiAvailable: boolean;
  valid?: boolean;
  smUnsupported?: boolean;
  primaryBinaryLabel: string;
  pluginBinaryLabel: string;
}

function resolveBackendRuntimeChip(
  spec: BackendChipSpec,
  labels: {
    runtimeReady: string;
    runtimeNeedsUpdate: string;
    runtimeMissing: string;
    runtimeSmUnsupported: string;
    runtimeIncomplete: string;
  },
): AiRuntimeChipInfo {
  let state: RuntimeChipState = "muted";
  let badgeText = labels.runtimeMissing;

  if (spec.runtimeAvailable) {
    if (spec.valid) {
      state = "ok";
      badgeText = labels.runtimeReady;
    } else if (spec.smUnsupported) {
      state = "warn";
      badgeText = labels.runtimeSmUnsupported;
    } else if (!spec.pluginAvailable || !spec.ajiAvailable) {
      state = "warn";
      badgeText = labels.runtimeIncomplete;
    } else {
      state = "warn";
      badgeText = labels.runtimeNeedsUpdate;
    }
  }

  return {
    id: spec.id,
    label: spec.label,
    state,
    badgeText,
    tooltip: `${spec.label}: ${badgeText} (${spec.primaryBinaryLabel}: ${
      spec.runtimeAvailable ? "OK" : "—"
    }, ${spec.pluginBinaryLabel}: ${spec.pluginAvailable ? "OK" : "—"})`,
  };
}

/**
 * Builds individual AI runtime chips with contract/SM validity status.
 */
export function buildAiRuntimeChips(
  info: SystemDiagnosticsInfo,
  labels: {
    tensorrtRuntime: string;
    directmlRuntime: string;
    ajiBridge: string;
    runtimeReady: string;
    runtimeNeedsUpdate: string;
    runtimeMissing: string;
    runtimeSmUnsupported: string;
    runtimeIncomplete: string;
  },
): AiRuntimeChipInfo[] {
  const tensorrtChip = resolveBackendRuntimeChip(
    {
      id: "tensorrt",
      label: labels.tensorrtRuntime,
      runtimeAvailable: info.tensorrt_available,
      pluginAvailable: info.aji_trt_available,
      ajiAvailable: info.aji_available,
      valid: info.tensorrt_valid,
      smUnsupported: info.gpu_supports_tensorrt && info.tensorrt_sm_supported === false,
      primaryBinaryLabel: "nvinfer_11",
      pluginBinaryLabel: "aji_trt",
    },
    labels,
  );

  const directmlChip = resolveBackendRuntimeChip(
    {
      id: "directml",
      label: labels.directmlRuntime,
      runtimeAvailable: info.directml_available,
      pluginAvailable: info.aji_dml_available,
      ajiAvailable: info.aji_available,
      valid: info.directml_valid,
      primaryBinaryLabel: "DirectML",
      pluginBinaryLabel: "aji_dml",
    },
    labels,
  );

  // aji.dll bridge (version comes from the backend dependency manifest)
  const ajiLabel = info.aji_version
    ? `${labels.ajiBridge} (${info.aji_version})`
    : labels.ajiBridge;
  const ajiState: RuntimeChipState = info.aji_available ? "ok" : "muted";
  const ajiBadge = info.aji_available ? labels.runtimeReady : labels.runtimeMissing;

  return [
    tensorrtChip,
    directmlChip,
    {
      id: "aji",
      label: ajiLabel,
      state: ajiState,
      badgeText: ajiBadge,
      tooltip: `${ajiLabel}: ${ajiBadge}`,
    },
  ];
}

/**
 * Builds a plain-text diagnostic report for clipboard export.
 */
export function buildDiagnosticsReportText(
  diag: SystemDiagnosticsInfo,
  isContextMenuRegistered: boolean | null,
): string {
  const vramGb = (diag.gpu_vram_mb / 1024).toFixed(1);
  return [
    "========================================",
    "=== L-MPV System Diagnostics Report ===",
    "========================================",
    `Application: L-MPV v${diag.app_version} (${diag.app_arch})`,
    `Mode: ${diag.is_portable ? "Portable" : "Installed"}`,
    `OS: ${diag.os_name}${diag.os_build ? ` (build ${diag.os_build})` : ""}`,
    `Exe Directory: ${diag.app_exe_dir}${diag.exe_dir_writable === false ? " [READ-ONLY]" : ""}`,
    `Config Directory: ${diag.config_dir ?? `${diag.app_exe_dir}/config`}`,
    `Logs Directory: ${diag.logs_dir ?? `${diag.app_exe_dir}/logs`}${diag.logs_fallback_active ? " [FALLBACK]" : ""}`,
    `WebView2: ${diag.webview2_version || "unknown"}`,
    `Disk: ${diag.disk_free_mb} / ${diag.disk_total_mb} MB free`,
    `Fonts: ${diag.fonts_builtin} built-in / ${diag.fonts_custom} custom`,
    "",
    "[Playback Engine - libmpv]",
    `Version: ${diag.libmpv_version}`,
    `Available: ${diag.libmpv_available ? "YES" : "NO"}`,
    `Package Hash Match: ${diag.player_update_required ? "MISMATCH" : "OK"}`,
    `vf_animejanai filter: ${diag.libmpv_has_animejanai ? "COMPILED / PRESENT" : "NOT DETECTED"}`,
    `File Path: ${diag.libmpv_path}`,
    "",
    "[Native Utilities]",
    `FFmpeg: ${diag.ffmpeg_version} (${diag.ffmpeg_available ? "Ready" : "Missing"})`,
    `FFmpeg Path: ${diag.ffmpeg_path}`,
    `MediaInfo: ${diag.mediainfo_version} (${diag.mediainfo_available ? "Ready" : "Missing"})`,
    `MediaInfo Path: ${diag.mediainfo_path}`,
    "",
    "[Installed AI Inference Engines]",
    `aji Bridge (aji.dll): ${diag.aji_available ? `YES${diag.aji_version ? ` (${diag.aji_version})` : ""}` : "NO"}`,
    `TensorRT 11: ${diag.tensorrt_available ? "Installed" : "NO"} | aji_trt.dll: ${diag.aji_trt_available ? "YES" : "NO"} | Valid: ${diag.tensorrt_valid ? "YES" : "NO"}`,
    `DirectML: ${diag.directml_available ? "Installed" : "NO"} | aji_dml.dll: ${diag.aji_dml_available ? "YES" : "NO"} | Valid: ${diag.directml_valid ? "YES" : "NO"}`,
    `ONNX Models in models/onnx: ${diag.models_count}`,
    `Compiled TensorRT Engines (.engine): ${diag.compiled_engines_count}`,
    "",
    "[Graphics Hardware (GPU)]",
    `GPU: ${diag.gpu_name} (${diag.gpu_vendor})`,
    `VRAM: ${diag.gpu_vram_mb} MB (~${vramGb} GB)`,
    `Compute Architecture: ${diag.gpu_sm_arch}`,
    `Recommended AI Backend: ${diag.gpu_recommended_backend}`,
    `TensorRT Acceleration: ${diag.gpu_supports_tensorrt ? "Supported" : "Not supported"}`,
    "",
    "[Windows Shell Integration]",
    `Explorer Context Menu ("L-MPV MediaInfo"): ${isContextMenuRegistered ? "Registered" : "Not registered"}`,
    "========================================",
  ].join("\n");
}

/**
 * Extracts drive root (e.g., "D:\\") from a full Windows path.
 */
export function formatDriveRoot(path?: string): string {
  if (!path) return "";
  const match = path.match(/^([A-Za-z]:[\\/])/);
  return match ? match[1].replace("/", "\\") : "";
}

/**
 * Computes disk usage percentage (0..100).
 */
export function computeDiskUsagePercent(freeMb: number, totalMb: number): number {
  if (totalMb <= 0) return 0;
  const used = Math.max(0, totalMb - freeMb);
  return Math.min(100, Math.max(0, Math.round((used / totalMb) * 100)));
}

/**
 * Checks whether a path is available for copying and opening in Explorer.
 */
export function hasActionablePath(path?: string): path is string {
  return Boolean(path && !INVALID_PATHS.has(path));
}

/**
 * Checks whether a WebView2 runtime version string is defined.
 */
export function hasKnownWebViewVersion(version?: string): version is string {
  return Boolean(version && !UNKNOWN_VERSIONS.has(version));
}
