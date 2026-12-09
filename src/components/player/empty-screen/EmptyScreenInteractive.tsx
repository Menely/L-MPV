import { useEffect, useState } from "react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import { DotGridField } from "./DotGridField";
import type { EmptyScreenPalette } from "./emptyScreenTypes";
import { EtherBrandMark } from "./EtherBrandMark";
import {
  observeEmptyScreenPalette,
  readEmptyScreenPalette,
} from "./themePalette";

export interface EmptyScreenInteractiveProps {
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly paused: boolean;
  readonly onShaderReady: () => void;
}

/**
 * Deferred interactive layer for EmptyScreen (Canvas 2D Dot Grid + WebGL Liquid Ether).
 * Takes over seamlessly over the pixel-matched static SVG once WebGL paints its first frame.
 */
export default function EmptyScreenInteractive({
  containerRef,
  paused,
  onShaderReady,
}: EmptyScreenInteractiveProps) {
  const motionAllowed = useMotionAllowed();
  const [palette, setPalette] = useState<EmptyScreenPalette>(() =>
    readEmptyScreenPalette(),
  );
  const [size, setSize] = useState<{ w: number; h: number }>(() => ({
    w:
      typeof window !== "undefined"
        ? Math.max(1, Math.round(window.innerWidth))
        : 1280,
    h:
      typeof window !== "undefined"
        ? Math.max(1, Math.round(window.innerHeight))
        : 750,
  }));

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      setSize((prev) => {
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        return prev.w === w && prev.h === h ? prev : { w, h };
      });
    };
    measure();

    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(el);
    const stopPaletteObserver = observeEmptyScreenPalette(setPalette);

    return () => {
      resizeObserver.disconnect();
      stopPaletteObserver();
    };
  }, [containerRef]);

  return (
    <>
      <DotGridField
        width={size.w}
        height={size.h}
        palette={palette}
        motionAllowed={motionAllowed}
        containerRef={containerRef}
      />
      <div className="empty-screen__brand empty-screen__brand--live">
        <EtherBrandMark
          palette={palette}
          motionAllowed={motionAllowed}
          paused={paused}
          onReady={onShaderReady}
        />
      </div>
    </>
  );
}
