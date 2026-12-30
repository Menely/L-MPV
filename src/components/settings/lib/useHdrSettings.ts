import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { VideoAudioSettingsSnapshot } from "./settingsModalSnapshot";

type DisplayHdrStatus = { hdr_supported: boolean; hdr_enabled: boolean };
type HdrPreferences = { mode: string; toneMapping: string; safeMode: boolean };

export function useHdrSettings() {
  const [preferences, setPreferences] = useState<HdrPreferences>({
    mode: "auto", toneMapping: "auto", safeMode: false,
  });
  const [display, setDisplay] = useState<DisplayHdrStatus | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const receivedStatus = useRef(false);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void listen<DisplayHdrStatus>("hdr-display-status-changed", ({ payload }) => {
      if (active) {
        receivedStatus.current = true;
        setDisplay(payload);
      }
    }).then(async unlisten => {
      if (!active) {
        unlisten();
        return;
      }
      unsubscribe = unlisten;
      // The settings panel can preload its snapshot before this tab is mounted.
      const current = await invoke<DisplayHdrStatus>("get_hdr_display_status");
      if (active && !receivedStatus.current) {
        receivedStatus.current = true;
        setDisplay(current);
      }
    }).catch(error => {
      if (active) console.warn("Unable to initialize live HDR display status", error);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const applySnapshot = useCallback((snapshot: VideoAudioSettingsSnapshot) => {
    setPreferences({
      mode: snapshot.hdr_target_mode || "auto",
      toneMapping: snapshot.tone_mapping || "auto",
      safeMode: Boolean(snapshot.dolby_vision_safe_mode),
    });
    if (!receivedStatus.current) setDisplay({
      hdr_supported: Boolean(snapshot.display_hdr_supported),
      hdr_enabled: Boolean(snapshot.display_hdr_enabled),
    });
  }, []);

  async function save(command: string, args: Record<string, string | boolean>, patch: Partial<HdrPreferences>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await invoke(command, args);
      setPreferences(previous => ({ ...previous, ...patch }));
    } catch (error) {
      console.error("Could not save HDR settings", error);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return {
    ...preferences, display, pending, applySnapshot,
    setMode: (mode: string) => save("set_hdr_target_mode_setting", { mode }, { mode }),
    setToneMapping: (algorithm: string) => save("set_hdr_tone_mapping_setting", { algorithm }, { toneMapping: algorithm }),
    setSafeMode: (enabled: boolean) => save("set_dolby_vision_safe_mode_setting", { enabled }, { safeMode: enabled }),
  };
}
