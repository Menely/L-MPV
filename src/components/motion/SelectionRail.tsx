import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
} from "react";
import {
  GOOEY_DROPLET_COUNT,
  startGooeySvgTransition,
  type GooeyTransitionHandle,
  type SelectionRect,
} from "./gooeySelection";
import { useMotionAllowed } from "./useMotionAllowed";

export type SelectionRailVariant = "gooey" | "slide";

type SelectionRailProps = HTMLAttributes<HTMLDivElement> & {
  activeKey: string;
  /** Visual transition mode: `"gooey"` for tabs/segmented bars, `"slide"` for long lists. */
  variant?: SelectionRailVariant;
};

const SELECTED = '[aria-current="true"], [aria-selected="true"], [aria-pressed="true"]';
const DROPLET_INDICES = Array.from({ length: GOOEY_DROPLET_COUNT }, (_, idx) => idx);

interface SelectedMeasurement {
  rect: SelectionRect;
  cssBorderRadius: string;
}

function readSelectedMeasurement(root: HTMLDivElement): SelectedMeasurement | null {
  const selected = Array.from(root.children).find(
    (child) => child instanceof HTMLElement && child.matches(SELECTED),
  ) as HTMLElement | undefined;
  if (!selected) return null;

  const style = getComputedStyle(selected);
  const rawRadius = parseFloat(style.borderTopLeftRadius) || 0;
  const clampedRadius = Math.max(
    0,
    Math.min(rawRadius, selected.offsetWidth / 2, selected.offsetHeight / 2),
  );

  return {
    rect: {
      left: selected.offsetLeft,
      top: selected.offsetTop,
      width: selected.offsetWidth,
      height: selected.offsetHeight,
      borderRadius: clampedRadius,
    },
    cssBorderRadius: style.borderRadius,
  };
}

function applyMarkerMeasurement(
  marker: HTMLSpanElement,
  measurement: SelectedMeasurement,
  animate: boolean,
): boolean {
  const { rect, cssBorderRadius } = measurement;
  const geometry = {
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    borderRadius: cssBorderRadius,
    transform: `translate(${rect.left}px, ${rect.top}px)`,
  };
  const signature = JSON.stringify(geometry);
  if (marker.dataset.geometry === signature) return false;
  marker.style.transition = animate ? "" : "none";
  Object.assign(marker.style, geometry);
  marker.dataset.geometry = signature;
  marker.hidden = false;
  return true;
}

/** Moves the selection surface only; captions retain their native text rendering. */
export const SelectionRail = forwardRef<HTMLDivElement, SelectionRailProps>(function SelectionRail(
  { activeKey, variant = "gooey", className = "", children, ...props },
  forwardedRef,
) {
  const rawId = useId();
  const filterId = `lmpv-goo-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const groupRef = useRef<SVGGElement>(null);
  const pillRef = useRef<SVGRectElement>(null);
  const dropletRefs = useRef<(SVGCircleElement | null)[]>([]);
  const lastRectRef = useRef<SelectionRect | null>(null);
  const livePillRectRef = useRef<SelectionRect | null>(null);
  const switchCountRef = useRef(0);
  const gooHandleRef = useRef<GooeyTransitionHandle | null>(null);
  const syncStaticRef = useRef<() => void>(() => {});
  const allowed = useMotionAllowed();

  const cancelGoo = useCallback(() => {
    gooHandleRef.current?.cancel();
    gooHandleRef.current = null;
    livePillRectRef.current = null;
  }, []);

  const setRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    const marker = markerRef.current;
    if (!root || !marker) return;

    const measurement = readSelectedMeasurement(root);
    if (!measurement) {
      cancelGoo();
      marker.hidden = true;
      lastRectRef.current = null;
      return;
    }

    const nextRect = measurement.rect;
    const originRect = livePillRectRef.current ?? lastRectRef.current;
    const isSubsequentSwitch = marker.dataset.placed === "true" && originRect !== null;
    const isValidGeometry =
      originRect !== null &&
      originRect.width > 0 &&
      originRect.height > 0 &&
      nextRect.width > 0 &&
      nextRect.height > 0;
    const hasMoved =
      isValidGeometry &&
      (Math.abs(originRect.left - nextRect.left) > 0.5 ||
        Math.abs(originRect.top - nextRect.top) > 0.5 ||
        Math.abs(originRect.width - nextRect.width) > 0.5 ||
        Math.abs(originRect.height - nextRect.height) > 0.5);

    const svg = svgRef.current;
    const group = groupRef.current;
    const pill = pillRef.current;
    const droplets = dropletRefs.current.filter((el): el is SVGCircleElement => el !== null);

    if (
      allowed &&
      variant === "gooey" &&
      isSubsequentSwitch &&
      hasMoved &&
      svg &&
      group &&
      pill &&
      droplets.length === GOOEY_DROPLET_COUNT
    ) {
      cancelGoo();
      applyMarkerMeasurement(marker, measurement, false);
      lastRectRef.current = nextRect;
      switchCountRef.current += 1;
      gooHandleRef.current = startGooeySvgTransition(
        { svg, group, pill, droplets },
        marker,
        originRect,
        nextRect,
        switchCountRef.current,
        (livePill) => {
          livePillRectRef.current = livePill;
        },
        () => {
          gooHandleRef.current = null;
          livePillRectRef.current = null;
          syncStaticRef.current();
        },
      );
      return;
    }

    cancelGoo();
    applyMarkerMeasurement(marker, measurement, allowed && isSubsequentSwitch && isValidGeometry);
    marker.style.visibility = "";
    marker.dataset.placed = "true";
    lastRectRef.current = nextRect;
  }, [activeKey, allowed, cancelGoo, variant]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const marker = markerRef.current;
    if (!root || !marker) return;
    const syncStatic = () => {
      if (gooHandleRef.current) return;
      const measurement = readSelectedMeasurement(root);
      if (!measurement) {
        marker.hidden = true;
        lastRectRef.current = null;
        return;
      }
      applyMarkerMeasurement(marker, measurement, false);
      lastRectRef.current = measurement.rect;
    };
    syncStaticRef.current = syncStatic;
    const observer = new ResizeObserver(syncStatic);
    const observeChildren = () => {
      observer.disconnect();
      observer.observe(root);
      for (const child of root.children) {
        if (child !== marker && (child as Element) !== svgRef.current) {
          observer.observe(child);
        }
      }
      syncStatic();
    };
    observeChildren();
    const mutation = new MutationObserver(observeChildren);
    mutation.observe(root, { childList: true, subtree: true, characterData: true });
    window.addEventListener("l-mpv-settings-changed", syncStatic);
    window.addEventListener("ui-settings-changed", syncStatic);
    return () => {
      observer.disconnect();
      mutation.disconnect();
      window.removeEventListener("l-mpv-settings-changed", syncStatic);
      window.removeEventListener("ui-settings-changed", syncStatic);
    };
  }, []);

  useEffect(() => {
    return () => {
      cancelGoo();
    };
  }, [cancelGoo]);

  const gooeyEnabled = allowed && variant === "gooey";

  return (
    <div {...props} ref={setRootRef} className={`selection-rail ${className}`}>
      <span ref={markerRef} className="selection-rail__marker" aria-hidden="true" hidden />
      {gooeyEnabled && (
        <svg
          ref={svgRef}
          className="selection-rail__goo-svg"
          aria-hidden="true"
          style={{ display: "none" }}
        >
          <defs>
            <filter
              id={filterId}
              x="-25%"
              y="-60%"
              width="150%"
              height="220%"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur in="SourceGraphic" stdDeviation="3.4" result="blur" />
              <feColorMatrix
                in="blur"
                mode="matrix"
                values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10.6"
              />
            </filter>
          </defs>
          <g ref={groupRef} filter={`url(#${filterId})`}>
            <rect ref={pillRef} />
            {DROPLET_INDICES.map((idx) => (
              <circle
                key={idx}
                ref={(el) => {
                  dropletRefs.current[idx] = el;
                }}
              />
            ))}
          </g>
        </svg>
      )}
      {children}
    </div>
  );
});
