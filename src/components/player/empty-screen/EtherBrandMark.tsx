import { memo, useEffect, useRef, useState } from "react";
import { EtherBrandRenderer } from "./EtherBrandRenderer";
import type { EmptyScreenPalette } from "./emptyScreenTypes";
import { isDirectVideoAreaEvent } from "./pointerOcclusion";
import { StaticBrandSvg } from "./StaticBrandSvg";

const STATIC_POSE_TIME_SECONDS = 2.2;
const REVEAL_DURATION_SECONDS = 0.85;
const AMBIENT_FRAME_INTERVAL_MS = 32; // ~30 FPS lazy idle drift
const INTERACTIVE_FRAME_INTERVAL_MS = 16; // ~60 FPS reactive cursor wake & entrance reveal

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
  const lastPointerMoveRef = useRef<number>(0);
  const accumulatedTimeRef = useRef<number>(STATIC_POSE_TIME_SECONDS);
  const revealElapsedRef = useRef<number>(motionAllowed ? 0 : REVEAL_DURATION_SECONDS);
  const isWindowFocusedRef = useRef<boolean>(
    typeof document !== "undefined" ? document.hasFocus() : true,
  );

  const pointerTargetRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const pointerCurrentRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const pointerVelTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pointerVelCurrentRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const wakeTargetRef = useRef<number>(0);
  const wakeCurrentRef = useRef<number>(0);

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
      pointerCurrentRef.current.x,
      pointerCurrentRef.current.y,
      pointerVelCurrentRef.current.x,
      pointerVelCurrentRef.current.y,
      wakeCurrentRef.current,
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
      const isActiveWake =
        isRevealing ||
        wakeCurrentRef.current > 0.025 ||
        Math.abs(pointerVelCurrentRef.current.x) > 0.02 ||
        Math.abs(pointerVelCurrentRef.current.y) > 0.02;
      const targetInterval = isActiveWake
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

        const ptrLerp = 1 - Math.exp(-9 * dt);
        pointerCurrentRef.current.x +=
          (pointerTargetRef.current.x - pointerCurrentRef.current.x) * ptrLerp;
        pointerCurrentRef.current.y +=
          (pointerTargetRef.current.y - pointerCurrentRef.current.y) * ptrLerp;

        const velLerp = 1 - Math.exp(-8 * dt);
        pointerVelCurrentRef.current.x +=
          (pointerVelTargetRef.current.x - pointerVelCurrentRef.current.x) * velLerp;
        pointerVelCurrentRef.current.y +=
          (pointerVelTargetRef.current.y - pointerVelCurrentRef.current.y) * velLerp;

        const velDecay = Math.exp(-5.5 * dt);
        pointerVelTargetRef.current.x *= velDecay;
        pointerVelTargetRef.current.y *= velDecay;
        wakeTargetRef.current *= Math.exp(-2.2 * dt);

        const wakeLerp = 1 - Math.exp(-6.5 * dt);
        wakeCurrentRef.current +=
          (wakeTargetRef.current - wakeCurrentRef.current) * wakeLerp;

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

    const handlePointerMove = (event: PointerEvent) => {
      if (pausedRef.current || !isDirectVideoAreaEvent(event.target)) {
        wakeTargetRef.current = 0;
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const uvX = (event.clientX - rect.left) / rect.width;
      const uvY = (event.clientY - rect.top) / rect.height;
      const clampedX = Math.max(-0.5, Math.min(1.5, uvX));
      const clampedY = Math.max(-0.8, Math.min(1.8, uvY));

      const now = performance.now();
      if (lastPointerMoveRef.current > 0) {
        const dt = Math.max(0.008, (now - lastPointerMoveRef.current) * 0.001);
        const vx = Math.max(-2.5, Math.min(2.5, (clampedX - pointerTargetRef.current.x) / dt));
        const vy = Math.max(-2.5, Math.min(2.5, (clampedY - pointerTargetRef.current.y) / dt));
        pointerVelTargetRef.current.x = vx * 0.45;
        pointerVelTargetRef.current.y = vy * 0.45;
      }
      lastPointerMoveRef.current = now;

      pointerTargetRef.current.x = clampedX;
      pointerTargetRef.current.y = clampedY;
      wakeTargetRef.current = 0.85;

      if (!isWindowFocusedRef.current) {
        isWindowFocusedRef.current = true;
        syncLoopState.current();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (pausedRef.current || event.button !== 0 || !isDirectVideoAreaEvent(event.target)) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerTargetRef.current.x = Math.max(
        -0.5,
        Math.min(1.5, (event.clientX - rect.left) / rect.width),
      );
      pointerTargetRef.current.y = Math.max(
        -0.8,
        Math.min(1.8, (event.clientY - rect.top) / rect.height),
      );
      wakeTargetRef.current = 1.15;
    };

    const handleFocus = () => {
      isWindowFocusedRef.current = true;
      syncLoopState.current();
    };

    const handleBlur = () => {
      isWindowFocusedRef.current = false;
      wakeTargetRef.current = 0;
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
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerdown", handlePointerDown, { passive: true });
    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    syncLoopState.current();

    return () => {
      stopLoop.current();
      resizeObserver.disconnect();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown);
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
    if (!motionAllowed || paused) {
      if (!motionAllowed) {
        revealElapsedRef.current = REVEAL_DURATION_SECONDS;
      }
      pointerTargetRef.current.x = 0.5;
      pointerTargetRef.current.y = 0.5;
      pointerCurrentRef.current.x = 0.5;
      pointerCurrentRef.current.y = 0.5;
      pointerVelTargetRef.current.x = 0;
      pointerVelTargetRef.current.y = 0;
      pointerVelCurrentRef.current.x = 0;
      pointerVelCurrentRef.current.y = 0;
      wakeTargetRef.current = 0;
      wakeCurrentRef.current = 0;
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
