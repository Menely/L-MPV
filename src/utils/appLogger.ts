import { invoke } from "@tauri-apps/api/core";
import { isAnimationsEnabled } from "./animationUtils";

export type DiagnosticLevel = "INFO" | "WARN" | "ERROR";

const MAX_DEDUP_KEYS = 256;
const reportedDedupKeys = new Set<string>();

/**
 * Проверка наличия Tauri IPC в текущем окружении браузера/WebView2.
 */
function hasTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

/**
 * Запоминает ключ дедупликации с ограничением объёма кэша во избежание роста памяти.
 */
function registerDedupKey(dedupKey: string): boolean {
  if (reportedDedupKeys.has(dedupKey)) return false;
  if (reportedDedupKeys.size >= MAX_DEDUP_KEYS) {
    const oldestKey = reportedDedupKeys.values().next().value;
    if (oldestKey !== undefined) {
      reportedDedupKeys.delete(oldestKey);
    }
  }
  reportedDedupKeys.add(dedupKey);
  return true;
}

/**
 * Запись диагностического сообщения фронтенда в единый файл `logs/error.log` через Rust IPC.
 * При передаче `dedupKey` дублирующие события в рамках одной сессии пропускаются.
 */
export function reportDiagnostic(
  level: DiagnosticLevel,
  context: string,
  message: string,
  dedupKey?: string,
): void {
  if (dedupKey && !registerDedupKey(dedupKey)) {
    return;
  }

  if (level === "ERROR") {
    console.error(`[L-MPV] [${context}] ${message}`);
  } else if (level === "WARN") {
    console.warn(`[L-MPV] [${context}] ${message}`);
  }

  if (!hasTauriRuntime()) return;

  invoke("report_frontend_log", { level, context, message }).catch(() => {
    // Избегаем рекурсивного логирования, если IPC уже недоступен при закрытии окна
  });
}

/**
 * Единоразовая проверка и мониторинг причин, по которым анимации UI и морф-иконок
 * не работают, несмотря на настройки по умолчанию.
 */
export function installMotionDiagnostics(): () => void {
  const checkAndReport = (): void => {
    try {
      const appSettingEnabled = isAnimationsEnabled();
      const reducedMotionMatches =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const domDisabled =
        typeof document !== "undefined" &&
        document.documentElement.classList.contains("no-animations");

      if (reducedMotionMatches && appSettingEnabled) {
        reportDiagnostic(
          "WARN",
          "animations",
          "Анимации интерфейса и трансформирующихся иконок отключены системной настройкой ОС (prefers-reduced-motion: reduce), хотя в L-MPV плавные анимации включены по умолчанию.",
          "animations:os-reduced-motion",
        );
      } else if (domDisabled || !appSettingEnabled) {
        reportDiagnostic(
          "INFO",
          "animations",
          "Анимации интерфейса и трансформирующихся иконок отключены пользовательской настройкой (no-animations / l-mpv-animations-enabled=false).",
          "animations:user-disabled",
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      reportDiagnostic(
        "ERROR",
        "animations",
        `Ошибка диагностики состояния анимаций: ${msg}`,
        "animations:diag-error",
      );
    }
  };

  checkAndReport();

  const mediaQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  mediaQuery?.addEventListener?.("change", checkAndReport);
  window.addEventListener("l-mpv-settings-changed", checkAndReport);

  return () => {
    mediaQuery?.removeEventListener?.("change", checkAndReport);
    window.removeEventListener("l-mpv-settings-changed", checkAndReport);
  };
}

/**
 * Установка глобальных перехватчиков необработанных JS-ошибок и отклонённых Promise
 * для сохранения сбоев WebView2 в `logs/error.log`. Возвращает функцию отписки.
 */
export function installGlobalFrontendErrorHandlers(): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleWindowError = (event: ErrorEvent): void => {
    const location = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : "unknown";
    const message = event.error instanceof Error
      ? `${event.error.message} (${location})`
      : `${event.message || "Неизвестная ошибка скрипта"} (${location})`;
    reportDiagnostic(
      "ERROR",
      "frontend-error",
      message,
      `window-error:${message}`,
    );
  };

  const handleUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason instanceof Error
      ? event.reason.message
      : String(event.reason ?? "Неизвестное отклонение Promise");
    reportDiagnostic(
      "ERROR",
      "frontend-promise",
      `Необработанный Promise rejection: ${reason}`,
      `unhandled-rejection:${reason}`,
    );
  };

  window.addEventListener("error", handleWindowError);
  window.addEventListener("unhandledrejection", handleUnhandledRejection);

  return () => {
    window.removeEventListener("error", handleWindowError);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
  };
}
