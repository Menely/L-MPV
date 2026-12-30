import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React, { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { MotionSurface } from "../../motion/MotionSurface";
import { hoverRailHostClass, useHoverRail } from "../../motion/useHoverRail";
import { HoverRailTrack } from "../../motion/HoverRailTrack";
import { SpeedIcon } from "./SpeedIcon";
import { TrackRadioDot } from "../../common/TrackRadioDot";
import { useTranslation } from "../../../i18n/LanguageContext";
import { getActiveUiScale } from "../../../theme/tokens";
import type { ControlBarStyle } from "../../../theme/controlBarStyle";

export interface SpeedPopoverProps {
  /** Current playback speed */
  currentSpeed: number;
  /** Ref to popup window for outside-click handling */
  popoverRef: React.RefObject<HTMLDivElement | null>;
  /** Ref of the speed button for exact centering above it */
  anchorRef?: React.RefObject<HTMLButtonElement | null>;
  /** Ref of the main control bar container */
  containerRef?: React.RefObject<HTMLDivElement | null>;
  /** Current visual style of the control bar */
  controlBarStyle: ControlBarStyle;
  /** Speed selection handler */
  onSelectSpeed: (speed: number) => void;
  /** Popup close handler */
  onClose: () => void;
}

/** Preset playback speed values */
export const SPEED_PRESETS: number[] = [
  0.25,
  0.5,
  0.75,
  1.0,
  1.25,
  1.5,
  1.75,
  2.0,
];

/** Formats a speed number into a string with 'x' suffix */
export function formatSpeedValue(speed: number): string {
  const rounded = Math.round(speed * 100) / 100;
  return `${rounded}x`;
}

/**
 * Compact playback speed selection popup window.
 * Fully adapted to the player's design system:
 * - Header strictly labeled "Speed"
 * - Close cross in the top-right corner
 * - Compact speed list with calibrated spacing
 * - Positioned strictly above the speed button and above the timeline
 */
export const SpeedPopover: React.FC<SpeedPopoverProps> = ({
  currentSpeed,
  popoverRef,
  anchorRef,
  containerRef,
  controlBarStyle,
  onSelectSpeed,
  onClose,
}) => {
  const { dict } = useTranslation();
  const [popoverPosStyle, setPopoverPosStyle] = useState<React.CSSProperties>({});

  // Compute exact horizontal popup position strictly above the speed button
  useLayoutEffect(() => {
    const updatePosition = () => {
      const popoverEl = popoverRef.current;
      const anchorEl =
        anchorRef?.current || document.getElementById("btn-playback-speed");
      if (!anchorEl) return;

      const offsetParent =
        (popoverEl?.offsetParent as HTMLElement | null) ||
        containerRef?.current ||
        (anchorEl.closest(".player-controls") as HTMLElement | null);
      if (!offsetParent) return;

      const anchorRect = anchorEl.getBoundingClientRect();
      const parentRect = offsetParent.getBoundingClientRect();

      // Account for UI scaling (zoom: var(--ui-scale) on 2K/4K screens and in settings)
      let scale = 1.0;
      if (offsetParent.offsetWidth > 0 && parentRect.width > 0) {
        scale = parentRect.width / offsetParent.offsetWidth;
      } else {
        scale = getActiveUiScale();
      }
      if (!Number.isFinite(scale) || scale <= 0) {
        scale = 1.0;
      }

      // Center of speed button relative to parent container (in container CSS pixels)
      const anchorCenterScreen =
        anchorRect.left - parentRect.left + anchorRect.width / 2;
      const anchorCenterCss = anchorCenterScreen / scale;

      // Clamp horizontal offset so the popup never overflows bounds
      const popoverWidth = popoverEl?.offsetWidth || 155;
      const halfWidth = popoverWidth / 2;
      const parentWidthCss =
        offsetParent.offsetWidth || parentRect.width / scale;

      const minCenter = halfWidth + 8;
      const maxCenter = Math.max(minCenter, parentWidthCss - halfWidth - 8);
      const clampedCenter = Math.max(
        minCenter,
        Math.min(anchorCenterCss, maxCenter)
      );

      setPopoverPosStyle({
        left: `${Math.round(clampedCenter)}px`,
        right: "auto",
        transform: "translateX(-50%)",
      });
    };

    updatePosition();
    const rafId = requestAnimationFrame(updatePosition);

    window.addEventListener("resize", updatePosition);
    window.addEventListener("l-mpv-ui-scale-changed", updatePosition);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => updatePosition())
        : null;

    if (containerRef?.current) {
      resizeObserver?.observe(containerRef.current);
    }
    const targetAnchor =
      anchorRef?.current || document.getElementById("btn-playback-speed");
    if (targetAnchor) {
      resizeObserver?.observe(targetAnchor);
    }

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("l-mpv-ui-scale-changed", updatePosition);
      resizeObserver?.disconnect();
    };
  }, [anchorRef, containerRef, popoverRef]);

  const isCapsule = controlBarStyle === "capsule";
  const listRef = useRef<HTMLDivElement | null>(null);
  const hoverRail = useHoverRail({
    containerRef: listRef,
    syncKey: `${controlBarStyle}:${currentSpeed}`,
  });

  const rootClass = [
    "track-popover",
    "track-popover--speed",
    isCapsule ? "track-popover--capsule" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <MotionSurface
      kind="popover"
      ref={popoverRef}
      {...glassSurface(!isCapsule && "controls-popover")} className={rootClass}
      style={popoverPosStyle}
      role="menu"
      aria-label={dict.controls.speed || "Скорость"}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Window header: icon and "Speed" title on the left, close cross on the right */}
      <div className="track-popover__header">
        <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="track-popover__heading">
          <SpeedIcon speed={currentSpeed} size={14} />
          <span className="track-popover__title">
            {dict.controls.speed || "Скорость"}
          </span>
        </div>
        <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="track-popover__header-actions">
          <button
            type="button"
            className="track-popover__icon-btn speed-popover__close-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label={dict.titlebar.close}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Compact list of speeds */}
      <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="scroll-surface track-popover__list-surface">
        <div
          ref={listRef}
          className={hoverRailHostClass("track-popover__list speed-popover__list", hoverRail.hoverEnabled)}
          onPointerMove={hoverRail.handlePointerMove}
          onPointerLeave={hoverRail.handlePointerLeave}
          onScroll={hoverRail.handleScroll}
        >
          <HoverRailTrack rail={hoverRail} />
          {SPEED_PRESETS.map((speed) => {
            const isActive = Math.abs(currentSpeed - speed) < 0.01;
            const isNormal = Math.abs(speed - 1.0) < 0.01;
            return (
              <button
                key={speed}
                type="button"
                data-hover-rail-target="true"
                data-hover-rail-preserve-bg={isActive && !isCapsule ? "true" : undefined}
                className={`track-popover__item speed-popover__item ${
                  isActive
                    ? "track-popover__item--active speed-popover__item--active"
                    : ""
                }`}
                onClick={() => onSelectSpeed(speed)}
                role="menuitem"
              >
                <span className="track-popover__item-title speed-popover__item-label">
                  {formatSpeedValue(speed)}
                  {isNormal && (
                    <span className="speed-popover__item-sublabel">
                      {dict.settings.cmenuUI.speedNormal || " (нормальная)"}
                    </span>
                  )}
                </span>
                <span className="track-popover__item-check" aria-hidden="true">
                  <TrackRadioDot active={isActive} />
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </MotionSurface>
  );
};
