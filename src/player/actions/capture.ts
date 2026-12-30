import { invoke } from "@tauri-apps/api/core";
import { emitScreenshotSaved } from "../../components/modals/screenshots/types";
import type { UseOsdReturn } from "../../hooks/useOsd";
import type { TranslationDict } from "../../i18n";
import { triggerScreenshotEffect } from "../../utils/screenshotFeedback";

export async function capturePlayerFrame(
  operation: "copy" | "save",
  includeSubtitles: boolean,
  dict: TranslationDict,
  triggerOsd: UseOsdReturn["triggerOsd"],
): Promise<void> {
  try {
    if (operation === "copy") {
      const command = includeSubtitles ? "copy_frame_to_clipboard_with_subtitles" : "copy_frame_to_clipboard";
      const dataUrl = await invoke<string>(command);
      triggerScreenshotEffect("copy", dataUrl ? { dataUrl } : null);
      triggerOsd(dict.osd.frameCopied, 2000, false, "screenshot");
    } else {
      const command = includeSubtitles ? "take_screenshot_with_subtitles" : "take_screenshot";
      const relPath = await invoke<string>(command);
      triggerScreenshotEffect("save", relPath ? { relPath } : null);
      emitScreenshotSaved();
      triggerOsd(dict.osd.frameSaved, 2000, false, "screenshot");
    }
  } catch (error) {
    console.error(error);
  }
}
