import React, {
  useRef,
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
  useContext,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { useCanvasVisibility } from "../../hooks/useCanvasVisibility";
import { ControlsVisibilityContext } from "./controls/ControlsVisibilityContext";
import { usePlayerState, usePlayerProgress } from "../../contexts/PlayerStateContext";
import { reportDiagnostic } from "../../utils/appLogger";
import {
  VISUALIZER_BANDS_COUNT,
  VISUALIZER_MODES,
  type VisualizerConfig,
  type VisualizerAnimState,
  getVisualizerConfig,
  saveVisualizerConfig,
  createInitialAnimState,
  renderVisualizerFrame,
} from "./visualizer";

export * from "./visualizer";

interface AudioVisualizerProps {
  placement: "above_timeline" | "toolbar" | "inside_timeline";
  className?: string;
  onCycleMode?: () => void;
}

interface ActiveVisualizerProps extends AudioVisualizerProps {
  config: VisualizerConfig;
  onConfigChange: (newConfig: VisualizerConfig) => void;
}

/**
 * Заполняет переиспользуемый буфер спектра усиленными значениями без создания нового массива.
 */
function scaleSpectrumInPlace(
  rawSpectrum: number[],
  outputSpectrum: number[],
  rawVolume: number,
): void {
  const baseBoost = 1.6;
  const volumeGain =
    rawVolume > 0 && rawVolume < 85
      ? Math.min(5.5, (85.0 / Math.max(10.0, rawVolume)) * 1.6)
      : baseBoost;
  for (let i = 0; i < VISUALIZER_BANDS_COUNT; i++) {
    const val = rawSpectrum[i] ?? 0;
    outputSpectrum[i] = val > 0 ? Math.min(1.0, Math.pow(val, 0.85) * volumeGain) : 0;
  }
}

/**
 * Внутренний компонент рендеринга активного визуализатора на Canvas.
 * Монтируется только когда визуализатор включён и соответствует размещению.
 */
const ActiveVisualizer: React.FC<ActiveVisualizerProps> = React.memo(({
  placement,
  className = "",
  config,
  onConfigChange,
  onCycleMode,
}) => {
  const { mediaInfo, hasMedia, isIdle } = usePlayerState();
  const { duration } = usePlayerProgress();

  const controlsVisible = useContext(ControlsVisibilityContext);
  const containerRef = useRef<HTMLDivElement>(null);
  const { canvasRef, bindCanvas, isCanvasVisible } = useCanvasVisibility();

  const realSpectrumRef = useRef<number[]>(new Array(VISUALIZER_BANDS_COUNT).fill(0));
  const scaledSpectrumRef = useRef<number[]>(new Array(VISUALIZER_BANDS_COUNT).fill(0));
  const isFetchingRef = useRef<boolean>(false);

  const isPaused = !hasMedia || (mediaInfo?.paused ?? true) || duration <= 0;
  const rawVolume = mediaInfo?.volume ?? 100;
  const speed = mediaInfo?.speed ?? 1.0;
  // Визуализатор управляется собственным флагом config.enabled и не отключается ОС-настройкой prefers-reduced-motion
  const shouldBeActive = controlsVisible && !isPaused && !isIdle && isCanvasVisible;

  // Управление аппаратным захватом звука через WASAPI
  useEffect(() => {
    let disposed = false;
    invoke("set_visualizer_active", { active: shouldBeActive }).catch((err) => {
      if (disposed) return;
      const msg = err instanceof Error ? err.message : String(err);
      reportDiagnostic(
        "ERROR",
        "audio-visualizer",
        `Ошибка IPC set_visualizer_active(${String(shouldBeActive)}): ${msg}`,
        `vis:set-active:${String(shouldBeActive)}`,
      );
    });
    return () => {
      disposed = true;
      invoke("set_visualizer_active", { active: false }).catch(() => {});
    };
  }, [shouldBeActive]);

  const animStateRef = useRef<VisualizerAnimState>(createInitialAnimState());

  // Сброс буферов интерполяции при смене режима, чтобы значения одного режима (например, px) не исказили другой
  useEffect(() => {
    const st = animStateRef.current;
    st.bars.fill(0);
    st.peaks.fill(0);
    st.peakVels.fill(0);
    st.particles.length = 0;
  }, [config.mode]);

  // Refs для стабильного rAF-цикла: эффект не пересоздаётся при паузе/громкости
  const liveRef = useRef({
    isPaused,
    rawVolume,
    speed,
    shouldBeActive,
    isIdle,
    isCanvasVisible,
    config,
  });
  liveRef.current = {
    isPaused,
    rawVolume,
    speed,
    shouldBeActive,
    isIdle,
    isCanvasVisible,
    config,
  };

  const handleToggleStyle = useCallback(
    (e: React.MouseEvent) => {
      if (placement !== "toolbar" && !onCycleMode) return;
      e.stopPropagation();

      const nextIndex = (VISUALIZER_MODES.indexOf(config.mode) + 1) % VISUALIZER_MODES.length;
      const updated: VisualizerConfig = { ...config, mode: VISUALIZER_MODES[nextIndex] };
      onConfigChange(updated);
      saveVisualizerConfig(updated);
      if (onCycleMode) onCycleMode();
    },
    [config, placement, onCycleMode, onConfigChange],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || !isCanvasVisible || isIdle || !controlsVisible) return;

    const cachedCtx = canvas.getContext("2d");
    if (!cachedCtx) {
      reportDiagnostic(
        "ERROR",
        "audio-visualizer",
        "Не удалось инициализировать 2D-контекст Canvas для аудио-визуализатора",
        "vis:ctx2d-null",
      );
      return;
    }

    let disposed = false;
    let animId: number | null = null;
    let sleepTimer: number | null = null;
    let lastTime = performance.now();

    const scheduleFrame = () => {
      if (disposed) return;
      const live = liveRef.current;
      const quiet =
        !live.shouldBeActive ||
        live.isIdle ||
        !live.isCanvasVisible ||
        animStateRef.current.currentAmp < 0.01;
      if (quiet) {
        if (sleepTimer === null) {
          sleepTimer = window.setTimeout(() => {
            sleepTimer = null;
            if (!disposed) animId = requestAnimationFrame(render);
          }, 120);
        }
        return;
      }
      animId = requestAnimationFrame(render);
    };

    const updateCanvasSize = () => {
      if (!canvas || !container) return;
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(20, Math.floor(rect.width));
      const h = Math.max(12, Math.floor(rect.height));

      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };

    updateCanvasSize();
    const resizeObserver = new ResizeObserver(updateCanvasSize);
    resizeObserver.observe(container);

    const render = (time: number) => {
      if (disposed) return;
      const live = liveRef.current;
      const dt = Math.max(0.001, Math.min(64, Math.max(0, time - lastTime))) / 1000;
      lastTime = time;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;

      if (live.isIdle || !live.isCanvasVisible) {
        cachedCtx.clearRect(0, 0, canvas.width, canvas.height);
        const spec = realSpectrumRef.current;
        for (let i = 0; i < VISUALIZER_BANDS_COUNT; i++) spec[i] *= 0.9;
        animStateRef.current.currentAmp *= 0.9;
        scheduleFrame();
        return;
      }

      if (live.shouldBeActive && !isFetchingRef.current) {
        isFetchingRef.current = true;
        invoke<number[]>("get_audio_spectrum")
          .then((data) => {
            if (!disposed && data?.length) {
              const target = realSpectrumRef.current;
              const limit = Math.min(VISUALIZER_BANDS_COUNT, data.length);
              for (let i = 0; i < limit; i++) {
                target[i] = data[i];
              }
            }
          })
          .catch((err) => {
            if (disposed) return;
            const msg = err instanceof Error ? err.message : String(err);
            reportDiagnostic(
              "ERROR",
              "audio-visualizer",
              `Ошибка IPC get_audio_spectrum: ${msg}`,
              "vis:get-spectrum-ipc",
            );
          })
          .finally(() => {
            isFetchingRef.current = false;
          });
      } else if (!live.shouldBeActive) {
        const spec = realSpectrumRef.current;
        for (let i = 0; i < VISUALIZER_BANDS_COUNT; i++) spec[i] *= 0.88;
      }

      cachedCtx.save();
      try {
        cachedCtx.scale(dpr, dpr);
        cachedCtx.clearRect(0, 0, w, h);

        scaleSpectrumInPlace(
          realSpectrumRef.current,
          scaledSpectrumRef.current,
          live.rawVolume,
        );
        const isAudible = live.shouldBeActive && live.rawVolume > 0;

        renderVisualizerFrame(
          cachedCtx,
          w,
          h,
          live.config,
          animStateRef.current,
          scaledSpectrumRef.current,
          dt,
          {
            isAudible,
            isPaused: live.isPaused,
            speed: live.speed,
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reportDiagnostic(
          "ERROR",
          "audio-visualizer",
          `Ошибка отрисовки кадра визуализатора (режим ${live.config.mode}): ${msg}`,
          `vis:render:${live.config.mode}`,
        );
      } finally {
        cachedCtx.restore();
      }
      scheduleFrame();
    };

    scheduleFrame();
    return () => {
      disposed = true;
      if (animId !== null) cancelAnimationFrame(animId);
      if (sleepTimer !== null) {
        window.clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      resizeObserver.disconnect();
    };
  }, [config, placement, isCanvasVisible, isIdle, controlsVisible, canvasRef]);

  const height =
    placement === "inside_timeline" || placement === "toolbar"
      ? undefined
      : config.height || 22;

  useLayoutEffect(() => {
    if (placement !== "above_timeline") return;
    const resolvedHeight = config.height || 22;
    document.documentElement.style.setProperty("--visualizer-height", `${resolvedHeight}px`);
    window.dispatchEvent(new Event("l-mpv-timeline-layout-changed"));
    return () => {
      document.documentElement.style.removeProperty("--visualizer-height");
      window.dispatchEvent(new Event("l-mpv-timeline-layout-changed"));
    };
  }, [placement, config.height]);

  return (
    <div
      ref={containerRef}
      className={`audio-visualizer audio-visualizer--${placement} audio-visualizer--mode-${config.mode} ${className}`}
      style={height !== undefined ? { height: `${height}px` } : undefined}
      onClick={placement === "toolbar" ? handleToggleStyle : undefined}
      >
      <canvas ref={bindCanvas} className="audio-visualizer__canvas" />
    </div>
  );
});

ActiveVisualizer.displayName = "ActiveVisualizer";

/**
 * Высокопроизводительный компонент-контроллер аудио-визуализатора.
 * Если визуализатор выключен или не соответствует размещению,
 * возвращает null без создания слушателей, Canvas и IPC-запросов.
 */
export const AudioVisualizer = React.memo(({
  placement,
  className = "",
  onCycleMode,
}: AudioVisualizerProps) => {
  const [config, setConfig] = useState<VisualizerConfig>(() => getVisualizerConfig());

  useEffect(() => {
    const handleSettingsUpdate = () => setConfig(getVisualizerConfig());
    window.addEventListener("l-mpv-settings-changed", handleSettingsUpdate);
    return () => window.removeEventListener("l-mpv-settings-changed", handleSettingsUpdate);
  }, []);

  if (!config.enabled || config.placement !== placement) {
    return null;
  }

  return (
    <ActiveVisualizer
      placement={placement}
      className={className}
      config={config}
      onConfigChange={setConfig}
      onCycleMode={onCycleMode}
    />
  );
});

AudioVisualizer.displayName = "AudioVisualizer";
