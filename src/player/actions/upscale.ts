import { invoke } from "@tauri-apps/api/core";
import type { UpscaleRuntimeState } from "../../components/upscale/types";
import type { MediaInfo } from "../../contexts/PlayerStateContext";
import type { UseOsdReturn } from "../../hooks/useOsd";
import type { Locale, TranslationDict } from "../../i18n";
import { getFavoriteModel } from "../../utils/favoriteModel";
import { upscaleErrorMessage, upscaleFailureReasonMessage } from "../../utils/upscaleCompatibility";

type TriggerOsd = UseOsdReturn["triggerOsd"];

export async function showUpscaleStats(
  mediaInfo: MediaInfo | null,
  curLocale: Locale,
  dict: TranslationDict,
  { clearOsd, getOsdText, triggerOsd }: Pick<UseOsdReturn, "clearOsd" | "getOsdText" | "triggerOsd">,
): Promise<void> {
  try {
    const mode = localStorage.getItem("l-mpv-upscale-mode") || "off";
    const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";
    const slot = parseInt(localStorage.getItem("l-mpv-upscale-slot") || "1001", 10);
    const selectedModel = localStorage.getItem("l-mpv-upscale-selected-model") || "";

    // If stats OSD is already open, pressing the hotkey again hides it (toggle)
    const currentOsd = getOsdText();
    if (currentOsd && currentOsd.startsWith("4K AI Upscaling:")) {
      clearOsd();
      return;
    }

    const [status, runtime] = await Promise.all([
      invoke<{
        models: Array<{ slot: number; display_name: string; filename: string; has_engine_1080p: boolean }>;
        gpu_info?: { name: string; recommended_backend: string; supports_tensorrt: boolean };
      }>("get_upscale_status").catch(() => null),
      invoke<UpscaleRuntimeState>("get_upscale_runtime_state").catch(() => null),
    ]);

    const isHideModelNames = localStorage.getItem("l-mpv-hide-model-names") === "true";
    const rt = dict.settings.upscaling.runtime;

    if (runtime?.phase === "failed") {
      const reasonText = upscaleFailureReasonMessage(runtime.failure_reason, dict);
      const detailLine = runtime.last_error ? `\n${runtime.last_error}` : "";
      triggerOsd(
        `${dict.osd.upscaleError(rt.failedPrefix(reasonText))}${detailLine}\n${rt.logsSavedHint}`,
        5500,
        true,
        "sparkles",
      );
      return;
    }

    if (mode === "ai") {
      const modelIndex = status?.models?.findIndex((m) => m.slot === slot || m.filename === selectedModel);
      const modelNumber = modelIndex !== undefined && modelIndex !== -1 ? modelIndex + 1 : 1;
      const activeModel = status?.models?.find((m) => m.slot === slot || m.filename === selectedModel);
      const rawName = activeModel?.display_name || (selectedModel ? selectedModel.replace(/\.onnx$/i, "") : (curLocale === "en" ? `Slot #${slot}` : `Слот #${slot}`));
      const modelName = isHideModelNames ? (curLocale === "en" ? `Model #${modelNumber}` : `Модель #${modelNumber}`) : rawName;

      let backendDesc = backend;
      if (backend === "TensorRT") {
        backendDesc = activeModel?.has_engine_1080p
          ? "NVIDIA TensorRT 11 (1080p Engine)"
          : "NVIDIA TensorRT 11 (JIT Dynamic)";
      } else if (backend === "DirectML") {
        backendDesc = "DirectML (GPU OnnxRuntime)";
      }

      let videoStats = "";
      if (runtime?.phase === "active" && runtime.input_resolution && runtime.output_resolution) {
        const fmt = runtime.hwdec_format ? ` (${runtime.hwdec_format})` : "";
        videoStats = `\n${rt.activeWithRes(runtime.input_resolution, runtime.output_resolution)}${fmt}`;
      } else if (runtime?.phase === "building_engine") {
        videoStats = `\n${rt.buildingEngine}`;
      } else if (runtime?.phase === "passthrough") {
        videoStats = `\n${rt.passthrough}`;
      } else if (runtime?.phase === "starting") {
        videoStats = `\n${rt.starting}`;
      } else if (runtime?.phase === "idle") {
        videoStats = `\n${rt.idle}`;
      } else if (mediaInfo?.width && mediaInfo?.height) {
        const fpsText = mediaInfo.fps ? ` @ ${mediaInfo.fps.toFixed(2)} fps` : "";
        videoStats = curLocale === "en"
          ? `\nVideo: ${mediaInfo.width}×${mediaInfo.height}${fpsText}`
          : `\nВидео: ${mediaInfo.width}×${mediaInfo.height}${fpsText}`;
      }

      const message = dict.osd.upscaleStatsAi(slot, modelName, backendDesc, videoStats);
      triggerOsd(message, 4000, false, "sparkles");
    } else {
      let gpuHint = "";
      if (status?.gpu_info?.name) {
        gpuHint = `\nGPU: ${status.gpu_info.name} (${status.gpu_info.recommended_backend})`;
      }
      const message = dict.osd.upscaleStatsOff(gpuHint);
      triggerOsd(message, 3500, false, "sparkles");
    }
  } catch (e) {
    console.error("Ошибка отображения статистики апскейлинга:", e);
  }
}

export async function turnOffUpscaling(
  dict: TranslationDict,
  triggerOsd: TriggerOsd,
): Promise<void> {
  try {
    const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";
    await invoke("switch_upscale_network_hotkey", { slot: 0, backend });
    localStorage.setItem("l-mpv-upscale-mode", "off");
    triggerOsd(dict.osd.upscaleOff, 2000, false, "sparkles");
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
  } catch (e) {
    console.error("Ошибка отключения апскейлинга:", e);
    triggerOsd(dict.osd.upscaleError(upscaleErrorMessage(e, dict)), 3000, true);
  }
}

export async function toggleFavoriteUpscaleModel(
  dict: TranslationDict,
  triggerOsd: TriggerOsd,
): Promise<void> {
  try {
    const favorite = getFavoriteModel();
    if (!favorite) {
      triggerOsd(dict.osd.upscaleNoFavorite, 2500, false, "sparkles");
      return;
    }
    const models = await invoke<Array<{ slot: number; display_name: string; filename: string }>>("scan_onnx_models").catch(() => []);
    const targetModel = models.find((m) => m.filename === favorite);

    if (!targetModel) {
      triggerOsd(dict.osd.upscaleFavoriteNotFound(favorite), 2500, false, "sparkles");
      return;
    }

    const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";
    const mode = localStorage.getItem("l-mpv-upscale-mode") || "off";
    const curSlot = Number(localStorage.getItem("l-mpv-upscale-slot") || 1001);
    const curModel = localStorage.getItem("l-mpv-upscale-selected-model") || "";
    const isFavoriteActive = mode === "ai" && (curModel ? curModel === targetModel.filename : curSlot === targetModel.slot);

    if (isFavoriteActive) {
      await invoke("switch_upscale_network_hotkey", { slot: 0, backend });
      localStorage.setItem("l-mpv-upscale-mode", "off");
      triggerOsd(dict.osd.upscaleOff, 2000, false, "sparkles");
    } else {
      await invoke("switch_upscale_network_hotkey", { slot: targetModel.slot, backend });
      localStorage.setItem("l-mpv-upscale-mode", "ai");
      localStorage.setItem("l-mpv-upscale-slot", String(targetModel.slot));
      localStorage.setItem("l-mpv-upscale-selected-model", targetModel.filename);

      const isHideModelNames = localStorage.getItem("l-mpv-hide-model-names") === "true";
      const modelTitle = isHideModelNames
        ? dict.osd.upscaleFavoriteLabel
        : targetModel.display_name;
      triggerOsd(dict.osd.upscaleModel(modelTitle), 2000, false, "sparkles");
    }

    window.dispatchEvent(new Event("l-mpv-settings-changed"));
  } catch (e) {
    console.error("Ошибка переключения избранной модели по хоткею:", e);
    if (String(e).includes("UPSCALE_FILTER_FAILED")) {
      localStorage.setItem("l-mpv-upscale-mode", "off");
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    }
    triggerOsd(dict.osd.upscaleError(upscaleErrorMessage(e, dict)), 3000, true);
  }
}

export async function selectUpscaleModel(
  index: number,
  curLocale: Locale,
  dict: TranslationDict,
  triggerOsd: TriggerOsd,
): Promise<void> {
  try {
    const models = await invoke<Array<{ slot: number; display_name: string; filename: string }>>("scan_onnx_models").catch(() => []);
    const targetModel = models[index];

    if (targetModel) {
      const slot = targetModel.slot;
      const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";

      // Selecting any model via hotkey always activates "ai" mode
      await invoke("switch_upscale_network_hotkey", { slot, backend });
      localStorage.setItem("l-mpv-upscale-mode", "ai");
      localStorage.setItem("l-mpv-upscale-slot", String(slot));
      localStorage.setItem("l-mpv-upscale-selected-model", targetModel.filename);

      const isHideModelNames = localStorage.getItem("l-mpv-hide-model-names") === "true";
      const modelTitle = isHideModelNames ? (curLocale === "en" ? `Model #${index + 1}` : `Модель #${index + 1}`) : targetModel.display_name;

      triggerOsd(dict.osd.upscaleModel(modelTitle), 2000, false, "sparkles");

      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } else {
      triggerOsd(dict.osd.upscaleModelNotFound(index + 1), 2000, false, "sparkles");
    }
  } catch (e) {
    console.error("Ошибка переключения нейросети по хоткею:", e);
    if (String(e).includes("UPSCALE_FILTER_FAILED")) {
      localStorage.setItem("l-mpv-upscale-mode", "off");
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    }
    triggerOsd(dict.osd.upscaleError(upscaleErrorMessage(e, dict)), 3000, true);
  }
}
