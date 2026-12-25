import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import type { UpscaleRuntimeState } from "../components/upscale/types";
import { getDict, getEffectiveLocale } from "../i18n";
import { upscaleFailureReasonMessage } from "../utils/upscaleCompatibility";
import { showOsd } from "./useOsd";

/**
 * Listens globally for asynchronous `@aji` filter failures emitted by the libmpv monitor
 * (e.g., mid-playback crashes or failed post-compile restores) so the UI and OSD stay truthful.
 */
export function useUpscaleRuntimeMonitor(): void {
  const lastNotifiedSeqRef = useRef<number>(0);

  useEffect(() => {
    let active = true;
    const unlistenPromise = listen<UpscaleRuntimeState>("upscale-runtime-state", (event) => {
      if (!active) return;
      const state = event.payload;
      if (state.phase !== "failed" || state.origin !== "monitor" || !state.notify_failure) return;
      if (state.seq <= lastNotifiedSeqRef.current) return;
      lastNotifiedSeqRef.current = state.seq;

      if (localStorage.getItem("l-mpv-upscale-mode") === "ai") {
        localStorage.setItem("l-mpv-upscale-mode", "off");
        window.dispatchEvent(new Event("l-mpv-settings-changed"));
      }
      const dict = getDict(getEffectiveLocale());
      const reasonText = upscaleFailureReasonMessage(state.failure_reason, dict);
      showOsd(dict.osd.upscaleError(dict.settings.upscaling.runtime.failedPrefix(reasonText)), {
        isError: true,
        durationMs: 7000,
      });
    });

    return () => {
      active = false;
      void unlistenPromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
    };
  }, []);
}
