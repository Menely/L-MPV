import { invoke } from "@tauri-apps/api/core";

export interface ResourceTimingSample {
  name: string;
  initiator_type: string;
  duration_ms: number;
  transfer_size: number;
  decoded_body_size: number;
}

export interface FrontendStartupMetrics {
  mode: string;
  report_sent_perf_ms: number;
  nav_response_end_ms: number | null;
  nav_dom_interactive_ms: number | null;
  nav_dom_content_loaded_ms: number | null;
  nav_load_event_end_ms: number | null;
  main_module_ms: number | null;
  visual_settings_ms: number | null;
  react_root_render_ms: number | null;
  reveal_ipc_resolved_ms: number | null;
  resize_start_ms: number | null;
  resize_done_ms: number | null;
  window_shown_ms: number | null;
  playback_released_ms: number | null;
  top_resources: ResourceTimingSample[];
}

type TimingKey =
  | "main_module_ms"
  | "visual_settings_ms"
  | "react_root_render_ms"
  | "reveal_ipc_resolved_ms"
  | "resize_start_ms"
  | "resize_done_ms"
  | "window_shown_ms"
  | "playback_released_ms";

const MAX_RESOURCES = 16;

const marks: Record<TimingKey, number | null> = {
  main_module_ms: null,
  visual_settings_ms: null,
  react_root_render_ms: null,
  reveal_ipc_resolved_ms: null,
  resize_start_ms: null,
  resize_done_ms: null,
  window_shown_ms: null,
  playback_released_ms: null,
};

let profilingEnabled = false;
let reportFlushed = false;
let fallbackTimerId: number | null = null;

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function nowPerfMs(): number | null {
  if (typeof performance === "undefined" || typeof performance.now !== "function") {
    return null;
  }
  return roundMs(performance.now());
}

/** Records a frontend startup milestone if not already captured. */
export function markStartupPhase(phase: TimingKey): void {
  if (marks[phase] !== null) {
    return;
  }
  marks[phase] = nowPerfMs();
}

/** Activates reporting once backend confirms profiling is enabled for this run. */
export function enableStartupProfiling(enabled: boolean): void {
  profilingEnabled = enabled;
}

function shortResourceName(rawName: string): string {
  try {
    const parsed = new URL(rawName);
    const parts = parsed.pathname.split("/").filter(Boolean);
    return parts.slice(-2).join("/") || rawName;
  } catch {
    return rawName.slice(-64);
  }
}

function collectNavigationTimings(): Pick<
  FrontendStartupMetrics,
  | "nav_response_end_ms"
  | "nav_dom_interactive_ms"
  | "nav_dom_content_loaded_ms"
  | "nav_load_event_end_ms"
> {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return {
      nav_response_end_ms: null,
      nav_dom_interactive_ms: null,
      nav_dom_content_loaded_ms: null,
      nav_load_event_end_ms: null,
    };
  }
  const navEntries = performance.getEntriesByType("navigation");
  const nav = navEntries[0] as PerformanceNavigationTiming | undefined;
  if (!nav) {
    return {
      nav_response_end_ms: null,
      nav_dom_interactive_ms: null,
      nav_dom_content_loaded_ms: null,
      nav_load_event_end_ms: null,
    };
  }
  return {
    nav_response_end_ms: roundMs(nav.responseEnd),
    nav_dom_interactive_ms: roundMs(nav.domInteractive),
    nav_dom_content_loaded_ms: roundMs(nav.domContentLoadedEventEnd),
    nav_load_event_end_ms: nav.loadEventEnd > 0 ? roundMs(nav.loadEventEnd) : null,
  };
}

function collectTopResources(): ResourceTimingSample[] {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return [];
  }
  const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
  return entries
    .map((entry) => ({
      name: shortResourceName(entry.name),
      initiator_type: entry.initiatorType,
      duration_ms: roundMs(entry.duration),
      transfer_size: Math.max(0, Math.round(entry.transferSize || 0)),
      decoded_body_size: Math.max(0, Math.round(entry.decodedBodySize || 0)),
    }))
    .sort((a, b) => b.decoded_body_size - a.decoded_body_size || b.duration_ms - a.duration_ms)
    .slice(0, MAX_RESOURCES);
}

/** Sends the collected startup report once to the Rust backend outside the reveal frame. */
export function flushStartupProfile(mode: string): void {
  if (!profilingEnabled || reportFlushed) {
    return;
  }
  reportFlushed = true;
  if (fallbackTimerId !== null) {
    window.clearTimeout(fallbackTimerId);
    fallbackTimerId = null;
  }
  const send = () => {
    const sentAt = nowPerfMs() ?? 0;
    const payload: FrontendStartupMetrics = {
      mode,
      report_sent_perf_ms: sentAt,
      ...collectNavigationTimings(),
      ...marks,
      top_resources: collectTopResources(),
    };
    void invoke("report_startup_profile", { frontend: payload }).catch((error) => {
      console.warn("[L-MPV] Startup profile report failed:", error);
    });
  };
  if (typeof window !== "undefined") {
    window.setTimeout(send, 0);
  } else {
    send();
  }
}

/** Schedules a safety flush for media launches in case playback release stalls. */
export function scheduleStartupProfileFallback(mode: string, delayMs = 6000): void {
  if (!profilingEnabled || reportFlushed || fallbackTimerId !== null || typeof window === "undefined") {
    return;
  }
  fallbackTimerId = window.setTimeout(() => {
    fallbackTimerId = null;
    flushStartupProfile(`${mode}_timeout`);
  }, delayMs);
}
