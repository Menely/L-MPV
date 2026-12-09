import { memo, useEffect, useRef, useState } from "react";
import { EtherBrandRenderer } from "./EtherBrandRenderer";
import type { EmptyScreenPalette } from "./emptyScreenTypes";
import { StaticBrandSvg } from "./StaticBrandSvg";

const STATIC_POSE_TIME_SECONDS = 2.2;
const REVEAL_DURATION_SECONDS = 0.85;
const AMBIENT_FRAME_INTERVAL_MS = 32; // ~30 FPS lazy idle drift
const INTERACTIVE_FRAME_INTERVAL_MS = 16; // ~60 FPS entrance reveal

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

export interface EtherBrandMarkProps {
  readonly palette: EmptyScreenPalette;
  readonly motionAllowed: boolean;
  readonly paused?: boolean;
  readonly onReady?: () => void;
}

/**
 * Renders the L-MPV splash wordmark using a low-power WebGL Liquid Ether
 * curl-fluid shader. Starts seamlessly matching the static vector SVG (`u_reveal = 0`)
 * and melts smoothly into flowing Liquid Ether over `REVEAL_DURATION_SECONDS`.
 */
export const EtherBrandMark = memo(function EtherBrandMark({
  palette,
  motionAllowed,
  paused = false,
  onReady,
}: EtherBrandMarkProps) {
  const [webglFallback, setWebglFallback] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<EtherBrandRenderer | null>(null);
  const paletteRef = useRef<EmptyScreenPalette>(palette);
  const motionAllowedRef = useRef<boolean>(motionAllowed);
  const pausedRef = useRef<boolean>(paused);
  const onReadyRef = useRef(onReady);
  const firstFramePaintedRef = useRef<boolean>(false);
  const cssWidthRef = useRef<number>(320);

  const rafIdRef = useRef<number | null>(null);
  const lastDrawTimestampRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);
  const accumulatedTimeRef = useRef<number>(STATIC_POSE_TIME_SECONDS);
  const revealElapsedRef = useRef<number>(motionAllowed ? 0 : REVEAL_DURATION_SECONDS);
  const isWindowFocusedRef = useRef<boolean>(
    typeof document !== "undefined" ? document.hasFocus() : true,
  );

  paletteRef.current = palette;
  motionAllowedRef.current = motionAllowed;
  pausedRef.current = paused;
  onReadyRef.current = onReady;

  const renderSingleFrame = useRef<() => void>(() => {});
  const stopLoop = useRef<() => void>(() => {});
  const syncLoopState = useRef<() => void>(() => {});

  renderSingleFrame.current = () => {
    const renderer = rendererRef.current;
    if (!renderer || !renderer.isAvailable()) return;
    const reveal = motionAllowedRef.current
      ? easeOutCubic(revealElapsedRef.current / REVEAL_DURATION_SECONDS)
      : 1;
    renderer.renderFrame(
      cssWidthRef.current,
      accumulatedTimeRef.current,
      0.5,
      0.5,
      0,
      0,
      0,
      reveal,
      paletteRef.current.accent,
    );
    if (!firstFramePaintedRef.current) {
      firstFramePaintedRef.current = true;
      onReadyRef.current?.();
    }
  };

  stopLoop.current = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastTickRef.current = 0;
    lastDrawTimestampRef.current = 0;
  };

  syncLoopState.current = () => {
    const shouldAnimate =
      !pausedRef.current &&
      motionAllowedRef.current &&
      !document.hidden &&
      isWindowFocusedRef.current &&
      rendererRef.current?.isAvailable() === true;

    if (!shouldAnimate) {
      stopLoop.current();
      renderSingleFrame.current();
      return;
    }

    if (rafIdRef.current !== null) return;

    const tick = (now: number) => {
      rafIdRef.current = null;
      if (
        pausedRef.current ||
        !motionAllowedRef.current ||
        document.hidden ||
        !isWindowFocusedRef.current
      ) {
        lastTickRef.current = 0;
        lastDrawTimestampRef.current = 0;
        return;
      }

      const prevDraw = lastDrawTimestampRef.current;
      const isRevealing = revealElapsedRef.current < REVEAL_DURATION_SECONDS;
      const targetInterval = isRevealing
        ? INTERACTIVE_FRAME_INTERVAL_MS
        : AMBIENT_FRAME_INTERVAL_MS;

      if (prevDraw === 0 || now - prevDraw >= targetInterval - 2) {
        lastDrawTimestampRef.current = now;
        const prev = lastTickRef.current;
        lastTickRef.current = now;
        const dt = prev > 0 ? Math.min(0.08, (now - prev) * 0.001) : 1 / 60;
        accumulatedTimeRef.current += dt;
        if (isRevealing) {
          revealElapsedRef.current = Math.min(
            REVEAL_DURATION_SECONDS,
            revealElapsedRef.current + dt,
          );
        }

        renderSingleFrame.current();
      }

      rafIdRef.current = requestAnimationFrame(tick);
    };

    rafIdRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => {
    if (webglFallback) {
      onReadyRef.current?.();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderer = new EtherBrandRenderer(canvas);
    if (!renderer.isAvailable()) {
      renderer.dispose();
      setWebglFallback(true);
      onReadyRef.current?.();
      return;
    }
    rendererRef.current = renderer;

    const measureCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0) {
        cssWidthRef.current = rect.width;
        renderSingleFrame.current();
      }
    };
    measureCanvas();

    const resizeObserver = new ResizeObserver(measureCanvas);
    resizeObserver.observe(canvas);

    const handleFocus = () => {
      isWindowFocusedRef.current = true;
      syncLoopState.current();
    };

    const handleBlur = () => {
      isWindowFocusedRef.current = false;
      stopLoop.current();
    };

    const handleVisibilityChange = () => {
      syncLoopState.current();
    };

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      stopLoop.current();
    };

    const handleContextRestored = () => {
      if (renderer.handleContextRestored()) {
        renderSingleFrame.current();
        syncLoopState.current();
      } else {
        setWebglFallback(true);
      }
    };

    canvas.addEventListener("webglcontextlost", handleContextLost);
    canvas.addEventListener("webglcontextrestored", handleContextRestored);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    syncLoopState.current();

    return () => {
      stopLoop.current();
      resizeObserver.disconnect();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [webglFallback]);

  useEffect(() => {
    renderSingleFrame.current();
  }, [palette]);

  useEffect(() => {
    if (!motionAllowed) {
      revealElapsedRef.current = REVEAL_DURATION_SECONDS;
    }
    syncLoopState.current();
  }, [motionAllowed, paused]);

  if (webglFallback) {
    return <StaticBrandSvg />;
  }

  return (
    <canvas
      ref={canvasRef}
      className="empty-screen__brand-canvas"
      role="img"
      aria-label="L-MPV"
    />
  );
});
