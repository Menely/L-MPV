import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { StaticBrandSvg } from "./empty-screen/StaticBrandSvg";

const EmptyScreenInteractive = lazy(
  () => import("./empty-screen/EmptyScreenInteractive"),
);

export interface EmptyScreenProps {
  /** Pauses background splash effects when an opaque modal covers the player. */
  readonly paused?: boolean;
}

/**
 * Zero-overhead idle splash screen:
 * 1. Paints the vector L-MPV brand wordmark immediately on frame 0 (<0.1ms).
 * 2. Defers loading the interactive Dot Grid + Liquid Ether WebGL chunk (~55ms)
 *    so launching straight into a video skips WebGL compilation completely.
 * 3. Replaces the identical-geometry static SVG seamlessly once WebGL paints its first frame
 *    at `u_reveal = 0`, then smoothly reveals Liquid Ether inside the shader over 850ms.
 */
export function EmptyScreen({ paused = false }: EmptyScreenProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [interactiveEnabled, setInteractiveEnabled] = useState(false);
  const [shaderReady, setShaderReady] = useState(false);

  const handleShaderReady = useCallback(() => {
    setShaderReady(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timerId = setTimeout(() => {
      if (!cancelled) {
        setInteractiveEnabled(true);
      }
    }, 55);

    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, []);

  return (
    <div ref={containerRef} className="empty-screen" aria-hidden="true">
      {!shaderReady && (
        <div className="empty-screen__brand empty-screen__brand--static">
          <StaticBrandSvg />
        </div>
      )}
      {interactiveEnabled && (
        <Suspense fallback={null}>
          <EmptyScreenInteractive
            containerRef={containerRef}
            paused={paused}
            onShaderReady={handleShaderReady}
          />
        </Suspense>
      )}
    </div>
  );
}
