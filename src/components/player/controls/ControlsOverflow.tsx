import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Check, Settings } from "lucide-react";
import { MotionSurface } from "../../motion/MotionSurface";
import { hoverRailHostClass, useHoverRail } from "../../motion/useHoverRail";
import { HoverRailTrack } from "../../motion/HoverRailTrack";
import { useTranslation } from "../../../i18n/LanguageContext";
import { SPEED_PRESETS, formatSpeedValue } from "./SpeedPopover";
import { VolumeMorphIcon } from "./VolumeMorphIcon";
import { RollingDigits } from "../../common/RollingDigits";

export interface OverflowAction {
  id: string;
  label: string;
  icon: ReactNode;
  priority: "low" | "medium" | "audio" | "compact";
  onSelect: () => void;
  active?: boolean;
}

interface ControlsOverflowProps {
  popoverRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  actions: OverflowAction[];
  volume: number;
  speed: number;
  onVolumeChange: (volume: number) => void;
  onMute: () => void;
  onSpeedChange: (speed: number) => void;
  onOpenSettings?: () => void;
  onClose: (immediate?: boolean) => void;
}

/** Visibility follows the same container queries as the toolbar, including UI zoom. */
export function ControlsOverflow({
  popoverRef, triggerRef, actions, volume, speed,
  onVolumeChange, onMute, onSpeedChange, onOpenSettings, onClose,
}: ControlsOverflowProps) {
  const { dict } = useTranslation();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const root = popoverRef.current;
    if (!root) return;
    const first = Array.from(root.querySelectorAll<HTMLElement>("button, input, select"))
      .find((el) => el.getClientRects().length > 0);
    const wrapper = root.closest(".player-controls-wrapper");
    if (!wrapper) return;
    const updateLayout = () => {
      if (triggerRef.current && getComputedStyle(triggerRef.current).display === "none") {
        closeRef.current(true);
        return;
      } else if (root.contains(document.activeElement) &&
        !(document.activeElement as HTMLElement).getClientRects().length) {
        Array.from(root.querySelectorAll<HTMLElement>("button, input, select"))
          .find((el) => el.getClientRects().length > 0)?.focus();
      }
      // If there is too little room above the controls, overlap the dock instead
      // of placing actions outside the window. Measure in visual px, then undo zoom.
      root.style.bottom = "";
      const rect = root.getBoundingClientRect();
      const scale = rect.width / root.offsetWidth || 1;
      if (rect.bottom < 120 * scale) root.style.bottom = "0px";
      const available = (root.getBoundingClientRect().bottom - 8) / scale;
      root.style.maxHeight = `${Math.max(1, Math.min(480, available))}px`;
    };
    updateLayout();
    first?.focus({ preventScroll: true });
    root.scrollTop = 0;
    const observer = new ResizeObserver(updateLayout);
    observer.observe(wrapper);
    window.addEventListener("resize", updateLayout);
    return () => { observer.disconnect(); window.removeEventListener("resize", updateLayout); };
  }, [popoverRef, triggerRef]);

  const actionsRef = useRef<HTMLDivElement | null>(null);
  const hoverRail = useHoverRail({
    containerRef: actionsRef,
    syncKey: actions.length,
  });

  return (
    <MotionSurface
      kind="popover"
      ref={popoverRef}
      id="player-controls-overflow"
      role="dialog"
      aria-label={dict.controls.more}
      {...glassSurface("controls-overflow")} className="controls-overflow"
    >
      <div className="controls-overflow__title">{dict.controls.more}</div>
      <div
        ref={actionsRef}
        className={hoverRailHostClass("controls-overflow__actions", hoverRail.hoverEnabled)}
        onPointerMove={hoverRail.handlePointerMove}
        onPointerLeave={hoverRail.handlePointerLeave}
      >
        <HoverRailTrack rail={hoverRail} />
        {actions.map((action) => (
          <button
            type="button"
            key={action.id}
            data-action={action.id}
            data-hover-rail-target="true"
            className={`controls-overflow__action controls-overflow__action--${action.priority}`}
            aria-pressed={action.active}
            onClick={() => { onClose(true); action.onSelect(); }}
          >
            {action.icon}
            <span>{action.label}</span>
            {action.active && <Check size={14} aria-hidden="true" />}
          </button>
        ))}
      </div>
      <div className="controls-overflow__volume">
        <label htmlFor="overflow-volume">{dict.controls.volume}</label>
        <div className="controls-overflow__volume-row">
          <button type="button" className="controls-overflow__mute" onClick={onMute}
            aria-label={volume === 0 ? dict.controls.unmute : dict.controls.mute}
            aria-pressed={volume === 0}>
            <VolumeMorphIcon volume={volume} size={18} />
          </button>
          <input id="overflow-volume" className="ui-premium-slider" type="range"
            min={0} max={150} value={volume}
            onChange={(event) => onVolumeChange(Number(event.target.value))} />
          <output htmlFor="overflow-volume">
            <RollingDigits text={`${Math.round(volume)}%`} value={Math.round(volume)} />
          </output>
        </div>
      </div>
      <label className="controls-overflow__speed" htmlFor="overflow-speed">
        <span>{dict.controls.speed}</span>
        <select id="overflow-speed" value={speed}
          onChange={(event) => onSpeedChange(Number(event.target.value))}>
          {Array.from(new Set([...SPEED_PRESETS, speed])).sort((a, b) => a - b).map((value) => (
            <option key={value} value={value}>{formatSpeedValue(value)}</option>
          ))}
        </select>
      </label>
      {onOpenSettings && (
        <button type="button" className="controls-overflow__action"
          onClick={() => { onClose(true); onOpenSettings(); }}>
          <Settings size={18} aria-hidden="true" /><span>{dict.settings.title}</span>
        </button>
      )}
    </MotionSurface>
  );
}
