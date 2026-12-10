import { invoke } from "@tauri-apps/api/core";
import { isAnimationsEnabled } from "./animationUtils";

export type DiagnosticLevel = "INFO" | "WARN" | "ERROR";

const MAX_DEDUP_KEYS = 256;
const reportedDedupKeys = new Set<string>();

interface QueuedLog {
  level: DiagnosticLevel;
  context: string;
  message: string;
}

const MAX_QUEUED_LOGS = 64;
const MAX_FLUSH_RETRIES = 10;
const pendingLogQueue: QueuedLog[] = [];
let isFlushingQueue = false;
let flushTimeoutId: ReturnType<typeof setTimeout> | null = null;
let consecutiveFlushFailures = 0;
let flushGiveUpWarned = false;

/**
 * Checks whether Tauri IPC is available in the current browser/WebView2 environment.
 */
function hasTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

/**
 * Clears the active queue retry timer.
 */
function clearScheduledFlush(): void {
  if (flushTimeoutId !== null) {
    clearTimeout(flushTimeoutId);
    flushTimeoutId = null;
  }
}

/**
 * Schedules flushing buffered logs with exponential backoff and retry limit.
 */
function scheduleQueueFlush(): void {
  if (flushTimeoutId !== null) {
    return;
  }
  if (consecutiveFlushFailures >= MAX_FLUSH_RETRIES) {
    if (!flushGiveUpWarned) {
      flushGiveUpWarned = true;
      console.warn(
        `[L-MPV] log flush gave up after ${MAX_FLUSH_RETRIES} retries, ${pendingLogQueue.length} entries still queued`,
      );
    }
    return;
  }
  const delayMs = Math.min(400 * (consecutiveFlushFailures + 1), 4000);
  flushTimeoutId = setTimeout(() => {
    flushTimeoutId = null;
    void flushPendingLogs();
  }, delayMs);
}

/**
 * Sends queued in-memory logs to the Rust backend in strict FIFO order once IPC is ready.
 */
export async function flushPendingLogs(): Promise<void> {
  if (isFlushingQueue || !hasTauriRuntime() || pendingLogQueue.length === 0) {
    return;
  }
  isFlushingQueue = true;
  try {
    while (pendingLogQueue.length > 0) {
      const item = pendingLogQueue[0];
      await invoke("report_frontend_log", {
        level: item.level,
        context: item.context,
        message: item.message,
      });
      pendingLogQueue.shift();
      consecutiveFlushFailures = 0;
      flushGiveUpWarned = false;
    }
  } catch {
    consecutiveFlushFailures += 1;
    scheduleQueueFlush();
  } finally {
    isFlushingQueue = false;
  }
}

function enqueueLog(item: QueuedLog): void {
  if (pendingLogQueue.length >= MAX_QUEUED_LOGS) {
    console.warn(
      `[L-MPV] log queue full (${MAX_QUEUED_LOGS}), dropping oldest entry [${item.level}] [${item.context}]`,
    );
    pendingLogQueue.shift();
  }
  pendingLogQueue.push(item);
  scheduleQueueFlush();
}

/**
 * Stores a deduplication key with cache size limit to prevent unbounded memory growth.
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
 * Writes a frontend diagnostic message to unified `logs/error.log` via Rust IPC.
 * When `dedupKey` is provided, duplicate events within the same session are skipped.
 * Preserves strict FIFO order and buffers messages until IPC is ready.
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

  if (!hasTauriRuntime()) {
    enqueueLog({ level, context, message });
    return;
  }

  // Preserve strict chronological order: if earlier logs are already queued,
  // append the new message to the queue tail and flush sequentially.
  if (pendingLogQueue.length > 0 || isFlushingQueue) {
    enqueueLog({ level, context, message });
    void flushPendingLogs();
    return;
  }

  invoke("report_frontend_log", { level, context, message })
    .then(() => {
      consecutiveFlushFailures = 0;
    })
    .catch(() => {
      enqueueLog({ level, context, message });
    });
}

/**
 * One-time check and monitoring of reasons why UI and morph icon animations
 * are disabled despite default settings.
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
 * Installs global handlers for uncaught JS errors and unhandled promise rejections
 * to persist WebView2 crashes to `logs/error.log`. Returns an unsubscribe function.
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
    clearScheduledFlush();
    window.removeEventListener("error", handleWindowError);
    window.removeEventListener("unhandledrejection", handleUnhandledRejection);
  };
}
