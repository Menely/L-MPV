import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { AnimatePresence, useAnimationControls, usePresence } from "motion/react";
import * as m from "motion/react-m";
import { useSurfaceAnimationStyle } from "../../motion/useAnimationPreferences";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import { notifyLiquidGlassSync } from "../../../theme/liquidGlass/LiquidGlassSync";
import { getPlayerTheme, subscribePlayerTheme } from "../../../theme/liquidGlass/preferences";
import { useMenuHoverRail } from "./useMenuHoverRail";

interface ContextMenuSubmenuProps {
  open: boolean;
  submenuKey: string;
  isLeftPosition: boolean;
  className: string;
  isCapsule: boolean;
  ariaLabel?: string;
  useHoverRail?: boolean;
  openAnchorKey?: string | null;
  onMouseEnter: () => void;
  children: ReactNode;
}

const ENTER_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const EXIT_EASE: [number, number, number, number] = [0.3, 0, 0.8, 0.15];
const ENTER_DURATION_SEC = 0.165;
const EXIT_DURATION_SEC = 0.11;

function keepGpuLayerTransform({ x }: { x?: string | number }) {
  if (x === undefined || x === 0 || x === "0px") {
    return "translate3d(0px, 0px, 0px)";
  }
  const xCss = typeof x === "number" ? `${x}px` : x;
  return `translate3d(${xCss}, 0px, 0px)`;
}

function submenuPose(
  phase: "initial" | "visible" | "exit",
  isLeftPosition: boolean,
  fadeOnly: boolean,
) {
  if (phase === "initial") {
    return {
      opacity: 0,
      x: fadeOnly ? 0 : isLeftPosition ? 8 : -8,
    };
  }
  if (phase === "exit") {
    return {
      opacity: 0,
      x: fadeOnly ? 0 : isLeftPosition ? 5 : -5,
    };
  }
  return { opacity: 1, x: 0 };
}

interface SubmenuSurfaceBaseProps {
  className: string;
  isCapsule: boolean;
  ariaLabel?: string;
  useHoverRail: boolean;
  openAnchorKey: string | null;
  onMouseEnter: () => void;
  children: ReactNode;
}

function StaticSubmenuSurface({
  className,
  isCapsule,
  ariaLabel,
  useHoverRail,
  openAnchorKey,
  onMouseEnter,
  children,
}: SubmenuSurfaceBaseProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const {
    railRef,
    hoverEnabled,
    handlePointerMove,
    handlePointerLeave,
  } = useMenuHoverRail(surfaceRef, openAnchorKey);

  const railActive = useHoverRail && hoverEnabled;

  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    return () => {
      queueMicrotask(() => notifyLiquidGlassSync());
    };
  }, []);

  return (
    <div
      ref={surfaceRef}
      role="menu"
      aria-label={ariaLabel}
      {...glassSurface(!isCapsule && "context-submenu", { motion: "none" })} className={`${className}${
        railActive ? " context-menu__hover-rail-host context-menu__hover-rail-host--active" : ""
      }`}
      onMouseEnter={onMouseEnter}
      onPointerMove={railActive ? handlePointerMove : undefined}
      onPointerLeave={railActive ? handlePointerLeave : undefined}
    >
      {railActive && (
        <span ref={railRef} className="context-menu__hover-rail" aria-hidden="true" />
      )}
      {children}
    </div>
  );
}

interface AnimatedSubmenuSurfaceProps extends SubmenuSurfaceBaseProps {
  isLeftPosition: boolean;
  fadeOnly: boolean;
}

function AnimatedSubmenuSurface({
  isLeftPosition,
  fadeOnly,
  className,
  isCapsule,
  ariaLabel,
  useHoverRail,
  openAnchorKey,
  onMouseEnter,
  children,
}: AnimatedSubmenuSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [present, safeToRemove] = usePresence();
  const removeRef = useRef(safeToRemove);
  const controls = useAnimationControls();

  const {
    railRef,
    hoverEnabled,
    handlePointerMove,
    handlePointerLeave,
  } = useMenuHoverRail(surfaceRef, openAnchorKey);

  const railActive = useHoverRail && hoverEnabled;

  useEffect(() => {
    removeRef.current = safeToRemove;
  }, [safeToRemove]);

  useEffect(() => {
    let cancelled = false;
    const duration = present ? ENTER_DURATION_SEC : EXIT_DURATION_SEC;

    const animation = controls.start({
      ...submenuPose(present ? "visible" : "exit", isLeftPosition, fadeOnly),
      transition: {
        type: "tween",
        duration,
        ease: present ? ENTER_EASE : EXIT_EASE,
      },
    });

    void animation.then(() => {
      if (!cancelled && !present) {
        removeRef.current?.();
      }
    });

    return () => {
      cancelled = true;
      controls.stop();
    };
  }, [controls, fadeOnly, isLeftPosition, present]);

  return (
    <m.div
      ref={surfaceRef}
      role="menu"
      aria-label={ariaLabel}
      {...glassSurface(!isCapsule && "context-submenu", { motion: "none" })} className={`${className}${
        railActive ? " context-menu__hover-rail-host context-menu__hover-rail-host--active" : ""
      }`}
      data-submenu-exiting={!present ? "true" : undefined}
      inert={!present}
      aria-hidden={!present || undefined}
      style={{
        pointerEvents: present ? undefined : "none",
        zIndex: present ? undefined : 1,
      }}
      initial={submenuPose("initial", isLeftPosition, fadeOnly)}
      animate={controls}
      transformTemplate={keepGpuLayerTransform}
      onMouseEnter={present ? onMouseEnter : undefined}
      onPointerMove={present && railActive ? handlePointerMove : undefined}
      onPointerLeave={present && railActive ? handlePointerLeave : undefined}
    >
      {railActive && (
        <span ref={railRef} className="context-menu__hover-rail" aria-hidden="true" />
      )}
      {children}
    </m.div>
  );
}

/**
 * Animated context menu submenu container supporting directional glide from the
 * parent item in L-MPV, while rendering submenus immediately in Liquid Glass and
 * reduced-motion modes to prevent async GLSL blur lag and ghost overlays.
 */
export function ContextMenuSubmenu({
  open,
  submenuKey,
  isLeftPosition,
  className,
  isCapsule,
  ariaLabel,
  useHoverRail = false,
  openAnchorKey = null,
  onMouseEnter,
  children,
}: ContextMenuSubmenuProps) {
  const globalAllowed = useMotionAllowed();
  const surfaceStyle = useSurfaceAnimationStyle();
  const allowed = globalAllowed && surfaceStyle !== "off";
  const fadeOnly = surfaceStyle === "fade";
  const playerTheme = useSyncExternalStore(subscribePlayerTheme, getPlayerTheme);

  if (!allowed || playerTheme === "glass") {
    if (!open) return null;
    return (
      <StaticSubmenuSurface
        key={submenuKey}
        className={className}
        isCapsule={isCapsule}
        ariaLabel={ariaLabel}
        useHoverRail={useHoverRail}
        openAnchorKey={openAnchorKey}
        onMouseEnter={onMouseEnter}
      >
        {children}
      </StaticSubmenuSurface>
    );
  }

  return (
    <AnimatePresence>
      {open && (
        <AnimatedSubmenuSurface
          key={submenuKey}
          isLeftPosition={isLeftPosition}
          fadeOnly={fadeOnly}
          className={className}
        isCapsule={isCapsule}
          ariaLabel={ariaLabel}
          useHoverRail={useHoverRail}
          openAnchorKey={openAnchorKey}
          onMouseEnter={onMouseEnter}
        >
          {children}
        </AnimatedSubmenuSurface>
      )}
    </AnimatePresence>
  );
}
