import { memo, useEffect, useRef } from "react";
import { DotGridCanvasRenderer } from "./DotGridCanvasRenderer";
import {
  createDotGridSimulation,
  resetDotGridToRest,
  spawnDotGridShockwave,
  stepDotGridSimulation,
  type DotGridSimulationState,
} from "./dotGridSimulation";
import {
  DEFAULT_DOT_GRID_CONFIG,
  type EmptyScreenPalette,
  type PointerSample,
} from "./emptyScreenTypes";
import { isDirectVideoAreaEvent } from "./pointerOcclusion";

const MAX_POINTER_VELOCITY = 2600;

export interface DotGridFieldProps {
  readonly width: number;
  readonly height: number;
  readonly palette: EmptyScreenPalette;
  readonly motionAllowed: boolean;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Interactive Dot Grid background of L-MPV mini-logos.
 * Sleeps at 0 FPS whenever all spring oscillations and shockwaves settle,
 * waking on demand only upon pointer movement or click inside `.video-area`.
 */
export const DotGridField = memo(function DotGridField({
  width,
  height,
  palette,
  motionAllowed,
  containerRef,
}: DotGridFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<DotGridCanvasRenderer | null>(null);
  const simRef = useRef<DotGridSimulationState | null>(null);
  const paletteRef = useRef<EmptyScreenPalette>(palette);
  const motionAllowedRef = useRef<boolean>(motionAllowed);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const lastPointerTimeRef = useRef<number>(0);
  const readyClassAppliedRef = useRef<boolean>(false);

  const pointerRef = useRef<PointerSample>({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    active: false,
  });

  paletteRef.current = palette;
  motionAllowedRef.current = motionAllowed;

  const stopLoop = useRef<() => void>(() => {});
  const wakeLoop = useRef<() => void>(() => {});
  const drawCurrentState = useRef<() => void>(() => {});

  drawCurrentState.current = () => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const sim = simRef.current;
    if (!canvas || !renderer || !sim) return;
    renderer.render(
      canvas,
      sim,
      paletteRef.current,
      DEFAULT_DOT_GRID_CONFIG.baseOpacity,
    );
    if (!readyClassAppliedRef.current) {
      readyClassAppliedRef.current = true;
      canvas.classList.add("empty-screen__field--ready");
    }
  };

  stopLoop.current = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastFrameTimeRef.current = 0;
  };

  wakeLoop.current = () => {
    if (
      rafIdRef.current !== null ||
      document.hidden ||
      !motionAllowedRef.current
    ) {
      return;
    }

    const tick = (now: number) => {
      rafIdRef.current = null;
      const sim = simRef.current;
      if (!sim || document.hidden || !motionAllowedRef.current) {
        lastFrameTimeRef.current = 0;
        return;
      }

      const prev = lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;
      const dt = prev > 0 ? (now - prev) * 0.001 : 1 / 60;

      const stillMoving = stepDotGridSimulation(sim, pointerRef.current, dt);
      drawCurrentState.current();

      if (stillMoving && !document.hidden && motionAllowedRef.current) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        lastFrameTimeRef.current = 0;
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
  };

  // Lifecycle: allocate renderer once and attach passive pointer listeners
  useEffect(() => {
    rendererRef.current = new DotGridCanvasRenderer();

    const deactivatePointer = () => {
      const ptr = pointerRef.current;
      if (!ptr.active && ptr.vx === 0 && ptr.vy === 0) return;
      ptr.active = false;
      ptr.vx = 0;
      ptr.vy = 0;
      wakeLoop.current();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!motionAllowedRef.current || !isDirectVideoAreaEvent(event.target)) {
        deactivatePointer();
        return;
      }
      const host = containerRef.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const now = performance.now();
      const ptr = pointerRef.current;

      if (ptr.active && lastPointerTimeRef.current > 0) {
        const dt = Math.max(0.004, (now - lastPointerTimeRef.current) * 0.001);
        const rawVx = Math.max(
          -MAX_POINTER_VELOCITY,
          Math.min(MAX_POINTER_VELOCITY, (x - ptr.x) / dt),
        );
        const rawVy = Math.max(
          -MAX_POINTER_VELOCITY,
          Math.min(MAX_POINTER_VELOCITY, (y - ptr.y) / dt),
        );
        ptr.vx = ptr.vx * 0.45 + rawVx * 0.55;
        ptr.vy = ptr.vy * 0.45 + rawVy * 0.55;
      } else {
        ptr.vx = 0;
        ptr.vy = 0;
      }

      ptr.x = x;
      ptr.y = y;
      ptr.active = true;
      lastPointerTimeRef.current = now;
      wakeLoop.current();
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.button !== 0 ||
        !motionAllowedRef.current ||
        !isDirectVideoAreaEvent(event.target)
      ) {
        return;
      }
      const host = containerRef.current;
      const sim = simRef.current;
      if (!host || !sim) return;
      const rect = host.getBoundingClientRect();
      spawnDotGridShockwave(
        sim,
        event.clientX - rect.left,
        event.clientY - rect.top,
        1,
      );
      wakeLoop.current();
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop.current();
      } else if (simRef.current && !simRef.current.settled) {
        wakeLoop.current();
      }
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerdown", handlePointerDown, { passive: true });
    window.addEventListener("blur", deactivatePointer);
    document.documentElement.addEventListener("mouseleave", deactivatePointer);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      stopLoop.current();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("blur", deactivatePointer);
      document.documentElement.removeEventListener("mouseleave", deactivatePointer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      rendererRef.current?.dispose();
      rendererRef.current = null;
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    };
  }, [containerRef]);

  // Rebuild grid geometry when viewport dimensions change
  useEffect(() => {
    simRef.current = createDotGridSimulation(width, height);
    const initFrame = requestAnimationFrame(() => {
      drawCurrentState.current();
    });
    return () => cancelAnimationFrame(initFrame);
  }, [width, height]);

  // Redraw immediately when theme/accent palette changes
  useEffect(() => {
    drawCurrentState.current();
  }, [palette]);

  // Honor reduced-motion / animations-off toggle immediately
  useEffect(() => {
    if (!motionAllowed && simRef.current) {
      stopLoop.current();
      pointerRef.current.active = false;
      pointerRef.current.vx = 0;
      pointerRef.current.vy = 0;
      resetDotGridToRest(simRef.current);
      drawCurrentState.current();
    }
  }, [motionAllowed]);

  return (
    <canvas
      ref={canvasRef}
      className="empty-screen__field"
      aria-hidden="true"
    />
  );
});
