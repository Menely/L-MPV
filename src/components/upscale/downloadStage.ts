import type { TranslationDict } from "../../i18n/types";
import type { DownloadProgressPayload, DownloadStep } from "./types";

type StageDict = TranslationDict["settings"]["upscaling"]["downloadStage"];

function componentName(step: DownloadStep, t: StageDict): string {
  switch (step.component) {
    case "aji":
      return t.component.aji;
    case "onnxruntime":
      return t.component.onnxruntime;
    case "directml":
      return t.component.directml;
    case "trtRuntime":
      return t.component.trtRuntime;
    case "converter":
      return t.component.converter;
    case "trtBuilder":
      return t.component.trtBuilder(step.arch ?? "");
    default:
      return step.component;
  }
}

/**
 * Formats an engine download stage in the active UI language,
 * falling back to the backend log text if no structured step is present.
 */
export function describeDownloadStage(
  payload: DownloadProgressPayload | null | undefined,
  t: StageDict,
): string | null {
  const step = payload?.step;
  if (!step) {
    return payload?.stage || null;
  }
  switch (step.action) {
    case "download":
      return t.download(componentName(step, t), step.index, step.count);
    case "extract":
      return t.extract(componentName(step, t));
    case "reuse":
      return t.reuse;
    case "done":
      return step.component === "TensorRT"
        ? t.doneTensorRt(step.gpu ?? "", step.arch ?? "")
        : t.doneDirectMl;
    case "failed":
      return t.failed;
    default:
      return payload?.stage || null;
  }
}
