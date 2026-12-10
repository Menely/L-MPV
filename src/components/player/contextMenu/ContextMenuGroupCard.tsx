import { useRef, type ReactNode } from "react";
import { useMenuHoverRail } from "./useMenuHoverRail";

interface ContextMenuGroupCardProps {
  role?: "group";
  ariaLabel?: string;
  className: string;
  openAnchorKey?: string | null;
  children: ReactNode;
}

/**
 * Capsule-style island group card with an isolated sliding row hover rail.
 */
export function ContextMenuGroupCard({
  role = "group",
  ariaLabel,
  className,
  openAnchorKey = null,
  children,
}: ContextMenuGroupCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const { railRef, hoverEnabled, handlePointerMove, handlePointerLeave } = useMenuHoverRail(
    cardRef,
    openAnchorKey,
  );

  return (
    <div
      ref={cardRef}
      role={role}
      aria-label={ariaLabel}
      className={`${className}${hoverEnabled ? " context-menu__hover-rail-host context-menu__hover-rail-host--active" : ""}`}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      {hoverEnabled && (
        <span ref={railRef} className="context-menu__hover-rail" aria-hidden="true" />
      )}
      {children}
    </div>
  );
}
