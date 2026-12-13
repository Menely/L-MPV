import type { UseHoverRailResult } from "./useHoverRail";

/**
 * Renders the single GPU-composited backdrop rail inside a `.hover-rail-host` list or menu.
 */
export function HoverRailTrack({ rail }: { rail: UseHoverRailResult }) {
  if (!rail.hoverEnabled) {
    return null;
  }
  return <span ref={rail.railRef} className="hover-rail" aria-hidden="true" />;
}
