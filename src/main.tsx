import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./index.css";
import "./styles/modals/settings/settings-panel.css";
import "./styles/base/scroll-edge-fade.css";
import { initScrollEdgeFade } from "./utils/scrollEdgeFade";
import { initTooltipLayer } from "./utils/tooltipLayer";
import { applyPlayerTheme, isPlayerThemeId } from "./theme/colors";
import { initSurfaceHierarchy } from "./theme/surfaceHierarchy";
import {
  hydrateUiSettingsFromDisk,
  initUiSettingsAutoSync,
  applyAllVisualSettings,
  isApplyingSettingsHydration,
} from "./theme/settingsSync";
import { PlayerMotionProvider } from "./components/motion/PlayerMotionProvider";
import {
  installGlobalFrontendErrorHandlers,
  installMotionDiagnostics,
  reportDiagnostic,
} from "./utils/appLogger";
import { markStartupPhase } from "./utils/startupProfiler";
import { preloadStartupWindowMode } from "./utils/startupMode";

markStartupPhase("main_module_ms");

// Safe detection of the current Tauri window (main player window or standalone MediaInfo window)
const checkIsMediaInfoWindow = (): boolean => {
  if (typeof window !== "undefined") {
    if (
      window.location.search.includes("window=mediainfo") ||
      window.location.hash.includes("mediainfo")
    ) {
      return true;
    }
  }
  try {
    return getCurrentWindow().label === "mediainfo";
  } catch {
    return false;
  }
};

const isMediaInfoWindow = checkIsMediaInfoWindow();

// Fire the active window's root chunk download (and startup mode check for the main window)
// immediately in parallel with runtime setup rather than waiting for React to mount.
const playerRootPromise = isMediaInfoWindow ? null : import("./PlayerRoot");
if (!isMediaInfoWindow) {
  void preloadStartupWindowMode();
}
const standaloneMediaInfoPromise = isMediaInfoWindow
  ? import("./components/modals/StandaloneMediaInfoWindow").then((module) => ({
      default: module.StandaloneMediaInfoWindow,
    }))
  : null;

const PlayerRoot = React.lazy(() => playerRootPromise ?? import("./PlayerRoot"));
const StandaloneMediaInfoWindow = React.lazy(
  () =>
    standaloneMediaInfoPromise ??
    import("./components/modals/StandaloneMediaInfoWindow").then((module) => ({
      default: module.StandaloneMediaInfoWindow,
    })),
);

if (typeof document !== "undefined") {
  if (isMediaInfoWindow) {
    document.documentElement.style.background = "var(--bg-primary, #0b0d12)";
    document.body.style.background = "var(--bg-primary, #0b0d12)";
  } else {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    // Reset upscaling by default (disabled on every player launch)
    localStorage.setItem("l-mpv-upscale-mode", "off");
  }

  const runtimeWindow = window as Window & {
    __lMpvUiRuntimeCleanup?: () => void;
  };
  runtimeWindow.__lMpvUiRuntimeCleanup?.();
  const cleanupGlobalErrorHandlers = installGlobalFrontendErrorHandlers();
  const cleanupSurfaceHierarchy = initSurfaceHierarchy();
  const cleanupScrollEdgeFade = initScrollEdgeFade();
  const cleanupTooltipLayer = initTooltipLayer();
  const cleanupMotionDiagnostics = installMotionDiagnostics();

  const handleStorage = () => applyAllVisualSettings();
  const handlePlayerThemeChanged = (event: Event) => {
    const detail = (event as CustomEvent<string>).detail;
    if (isPlayerThemeId(detail) && document.documentElement.getAttribute("data-player-theme") !== detail) {
      applyPlayerTheme(detail);
    }
  };
  const handleContextMenu = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
      return;
    }
    event.preventDefault();
  };
  const handleSettingsChanged = () => {
    // Hydration calls `applyAllVisualSettings()` once after applying the full snapshot,
    // avoiding ~20 redundant CSS/theme recomputations during startup.
    if (!isApplyingSettingsHydration()) {
      applyAllVisualSettings();
    }
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener("l-mpv-player-theme-changed", handlePlayerThemeChanged);
  window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);
  window.addEventListener("contextmenu", handleContextMenu);

  let cleanupUiSync = () => {};
  applyAllVisualSettings();
  markStartupPhase("visual_settings_ms");
  if (!isMediaInfoWindow) {
    void hydrateUiSettingsFromDisk();
    cleanupUiSync = initUiSettingsAutoSync();
  } else {
    // In the standalone MediaInfo window, sync visual settings from disk
    // to immediately display the active player theme even when launched directly from Explorer
    void hydrateUiSettingsFromDisk();
  }

  runtimeWindow.__lMpvUiRuntimeCleanup = () => {
    cleanupGlobalErrorHandlers();
    cleanupSurfaceHierarchy();
    cleanupScrollEdgeFade();
    cleanupTooltipLayer();
    cleanupMotionDiagnostics();
    cleanupUiSync();
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener("l-mpv-player-theme-changed", handlePlayerThemeChanged);
    window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
    window.removeEventListener("contextmenu", handleContextMenu);
  };
}

// Global React error boundary to prevent a blank white screen
class GlobalErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
  > {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("[L-MPV] Ошибка рендеринга:", error, errorInfo);
    const componentStack = errorInfo.componentStack
      ? errorInfo.componentStack.replace(/\s+/g, " ").slice(0, 400)
      : "";
    reportDiagnostic(
      "ERROR",
      "react-error-boundary",
      `${error.message}${componentStack ? ` | Stack: ${componentStack}` : ""}`,
    );
  }

  render() {
    if (this.state.hasError) {
      const isRu = typeof navigator !== "undefined" && (navigator.language?.toLowerCase().startsWith("ru") || false);
      return (
        <div
          style={{
            padding: "var(--space-9)",
            background: "#0f121a",
            color: "#f87171",
            fontFamily: "monospace",
            height: "100%",
            boxSizing: "border-box",
            overflow: "auto",
          }}
          >
          <h2 style={{ margin: "0 0 12px 0", color: "#ef4444" }}>
            {isRu ? "Ошибка отображения компонента" : "Component Rendering Error"}
          </h2>
          <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {this.state.error?.message}
            {"\n\n"}
            {this.state.error?.stack}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginTop: "var(--space-7)",
              padding: "8px 16px",
              background: "rgba(255,255,255,0.1)",
              border: "1px solid rgba(255,255,255,0.2)",
              color: "#fff",
              borderRadius: "var(--radius-xs)",
              cursor: "pointer",
            }}
            >
            {isRu ? "Перезагрузить" : "Reload"}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(
  document.getElementById("root") as HTMLElement
  ).render(
  <React.StrictMode>
    <GlobalErrorBoundary>
      <React.Suspense fallback={null}>
      {isMediaInfoWindow ? (
        <PlayerMotionProvider>
          <StandaloneMediaInfoWindow />
        </PlayerMotionProvider>
      ) : (
        <PlayerRoot />
      )}
      </React.Suspense>
    </GlobalErrorBoundary>
  </React.StrictMode>
  );
markStartupPhase("react_root_render_ms");
