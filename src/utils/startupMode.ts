import { invoke } from "@tauri-apps/api/core";

export interface StartupWindowMode {
  standalone: boolean;
  startup_pending: boolean;
  profile_enabled?: boolean;
}

let cachedStartupModePromise: Promise<StartupWindowMode | null> | null = null;

/**
 * Starts the batched `get_startup_window_mode` IPC call once and reuses its result.
 * Returning `null` on failure avoids unhandled rejections before React mounts.
 */
export function preloadStartupWindowMode(): Promise<StartupWindowMode | null> {
  if (!cachedStartupModePromise) {
    cachedStartupModePromise = invoke<StartupWindowMode>("get_startup_window_mode").catch(
      (error: unknown) => {
        console.error("Failed to fetch startup window mode:", error);
        return null;
      },
    );
  }
  return cachedStartupModePromise;
}
