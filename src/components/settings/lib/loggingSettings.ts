import { invoke } from "@tauri-apps/api/core";

export type LoggingMode = "portable" | "appdata" | "custom";

/**
 * Публичный статус подсистемы логирования из Rust бэкенда.
 */
export interface LoggingStatus {
  /** Фактический рабочий каталог, куда сейчас записываются error.log и mpv.log */
  active_directory: string;
  /** Настроенный пользователем режим сохранения */
  configured_mode: LoggingMode;
  /** Пользовательский путь (если mode === 'custom') */
  configured_custom_path: string | null;
  /** Целевой путь, выбранный пользователем (до проверки прав) */
  target_directory: string;
  /** Доступен ли целевой каталог для записи */
  is_target_writable: boolean;
  /** Активирован ли аварийный fallback во временное хранилище */
  is_fallback_active: boolean;
  /** Понятная причина ошибки на русском языке (если запись невозможна) */
  error_reason: string | null;
  /** Конкретная рекомендация пользователю, что нужно сделать */
  recommended_action: string | null;
}

/**
 * Запрос актуального статуса логирования.
 */
export async function getLoggingStatus(): Promise<LoggingStatus> {
  return await invoke<LoggingStatus>("get_logging_status");
}

/**
 * Изменение режима сохранения логов с сохранением в settings.json.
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
 * Открытие активной папки с логами в Проводнике Windows с подсветкой файла лога.
 */
export async function openLogsFolder(): Promise<void> {
  await invoke("open_logs_folder");
}
