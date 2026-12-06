import { invoke } from "@tauri-apps/api/core";

export type LoggingMode = "portable" | "appdata" | "custom";

/**
 * Public logging subsystem status returned from the Rust backend.
 */
export interface LoggingStatus {
  /** Actual working directory where error.log and mpv.log are currently written */
  active_directory: string;
  /** User-configured storage mode */
  configured_mode: LoggingMode;
  /** Custom path (when mode === 'custom') */
  configured_custom_path: string | null;
  /** Target path chosen by user (before permission check) */
  target_directory: string;
  /** Whether the target directory is writable */
  is_target_writable: boolean;
  /** Whether emergency fallback to temporary storage is active */
  is_fallback_active: boolean;
  /** Human-readable error reason (if writing is impossible) */
  error_reason: string | null;
  /** Specific recommendation for what the user should do */
  recommended_action: string | null;
}

/**
 * Queries the current logging subsystem status.
 */
export async function getLoggingStatus(): Promise<LoggingStatus> {
  return await invoke<LoggingStatus>("get_logging_status");
}

/**
 * Updates the log storage mode and persists it to settings.json.
 */
export async function setLoggingConfig(
  mode: LoggingMode,
  customPath?: string | null,
): Promise<LoggingStatus> {
  return await invoke<LoggingStatus>("set_logging_config", {
    mode,
    customPath: customPath || null,
  });
}

/**
 * Opens the active logs folder in Windows Explorer with the log file highlighted.
 */
export async function openLogsFolder(): Promise<void> {
  await invoke("open_logs_folder");
}
