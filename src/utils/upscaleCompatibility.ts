import type { TranslationDict } from "../i18n/types";
import type { UpscaleFailureReason, UpscaleStatus } from "../components/upscale/types";

export function backendNeedsUpdate(status: UpscaleStatus | null, backend: string): boolean {
  return !!(backend === "TensorRT" ? status?.tensorrt_update_required : status?.directml_update_required);
}

export function backendReady(status: UpscaleStatus | null, backend: string): boolean {
  return !!(status?.aji_present && !status.player_update_required && !backendNeedsUpdate(status, backend)
    && (backend === "TensorRT" ? status.tensorrt_present : status.directml_present));
}

export function upscaleFailureReasonMessage(
  reason: UpscaleFailureReason | string | null | undefined,
  dict: TranslationDict,
): string {
  const reasons = dict.settings.upscaling.runtime?.reasons;
  if (!reasons) return dict.settings.upscaling.filterFailed;
  if (reason && reason in reasons) {
    return reasons[reason as UpscaleFailureReason];
  }
  return reasons.unknown;
}

export function upscaleErrorMessage(error: unknown, dict: TranslationDict): string {
  const text = String(error);
  const ui = dict.settings.upscaling;
  if (text.includes("UPSCALE_PLAYER_UPDATE")) return ui.playerUpdateRequired;
  if (text.includes("UPSCALE_RESTART_REQUIRED")) return ui.runtimeRestartRequired;
  if (text.includes("UPSCALE_RUNTIME_UPDATE")) return ui.runtimeUpdateRequired;
  if (text.includes("UPSCALE_MODEL_REBUILD")) return ui.trtRebuildRequired;
  if (text.includes("UPSCALE_DOWNLOAD_MISMATCH")) return ui.downloadMismatch;
  if (text.includes("UPSCALE_BUSY")) return ui.upscaleBusy;
  const filterMatch = text.match(/UPSCALE_FILTER_FAILED:([a-z_]+)/);
  if (filterMatch && ui.runtime?.reasons && filterMatch[1] in ui.runtime.reasons) {
    return ui.runtime.failedPrefix(ui.runtime.reasons[filterMatch[1] as UpscaleFailureReason]);
  }
  if (text.includes("UPSCALE_FILTER_FAILED")) return ui.filterFailed;
  return text;
}
