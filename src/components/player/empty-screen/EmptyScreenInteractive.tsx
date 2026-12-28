import { useEffect, useState } from "react";
import { useAnimationPreferences } from "../../motion/useAnimationPreferences";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import { DotGridField } from "./DotGridField";
import type { EmptyScreenPalette } from "./emptyScreenTypes";
import { EtherBrandMark } from "./EtherBrandMark";
import { StaticBrandSvg } from "./StaticBrandSvg";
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
 * Honors granular `emptyScreenStyle` (`off`, `full`, `grid`, `logo`) so users can
 * run both layers, only the pointer-reactive Dot Grid, only the Liquid Ether logo,
 * or a zero-FPS static splash screen.
 */
export default function EmptyScreenInteractive({
  containerRef,
  paused,
  onShaderReady,
}: EmptyScreenInteractiveProps) {
  const globalMotionAllowed = useMotionAllowed();
  const { emptyScreenStyle } = useAnimationPreferences();
  const gridMotionAllowed =
    globalMotionAllowed && (emptyScreenStyle === "full" || emptyScreenStyle === "grid");
  const logoMotionAllowed =
    globalMotionAllowed && (emptyScreenStyle === "full" || emptyScreenStyle === "logo");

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
    if (!logoMotionAllowed) {
      onShaderReady();
    }
  }, [logoMotionAllowed, onShaderReady]);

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
        motionAllowed={gridMotionAllowed}
        containerRef={containerRef}
      />
      <div className="empty-screen__brand empty-screen__brand--live">
        {logoMotionAllowed ? (
          <EtherBrandMark
            palette={palette}
            motionAllowed={logoMotionAllowed}
            paused={paused}
            onReady={onShaderReady}
          />
        ) : (
          <StaticBrandSvg />
        )}
      </div>
    </>
  );
}
