import { forwardRef, useCallback, useLayoutEffect, useRef, type HTMLAttributes } from "react";
import { useMotionAllowed } from "./useMotionAllowed";
import { useTabAnimationStyle } from "./useTabAnimationStyle";
import { getRailTravelDistance, type RailRect } from "./gooeyPhysics";
import {
  GOOEY_CANVAS_CLASS,
  createGooeyAnimationHandle,
  type GooeyAnimationHandle,
} from "./gooeyWebglEngine";
import {
  RUBBER_OVERLAY_CLASS,
  createRubberAnimationHandle,
  type RubberAnimationHandle,
} from "./rubberSegmentDom";
import {
  applyMarkerRect,
  hideMarker,
  placeSelection,
  readSelectedGeometry,
} from "./railGeometry";

type SelectionRailProps = HTMLAttributes<HTMLDivElement> & {
  activeKey: string;
  /** Opts out of liquid gooey particles on tall scrolling lists such as ChaptersModal. */
  gooey?: boolean;
};

function isInternalOverlayNode(node: Node): boolean {
  return (
    node instanceof Element &&
    (node.classList.contains(GOOEY_CANVAS_CLASS) ||
      node.classList.contains(RUBBER_OVERLAY_CLASS))
  );
}

/** Moves the selection surface only; captions retain their native text rendering. */
export const SelectionRail = forwardRef<HTMLDivElement, SelectionRailProps>(function SelectionRail(
  { activeKey, gooey = true, className = "", children, ...props },
  forwardedRef,
) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const gooHandleRef = useRef<GooeyAnimationHandle | null>(null);
  const rubberHandleRef = useRef<RubberAnimationHandle | null>(null);
  const lastRectRef = useRef<RailRect | null>(null);
  const lastKeyRef = useRef<string>(activeKey);
  const lastIndexRef = useRef<number>(-1);
  const allowed = useMotionAllowed();
  const tabAnimationStyle = useTabAnimationStyle();
  const tabMotionAllowed = allowed && tabAnimationStyle !== "off";
  const useGooey = gooey && tabMotionAllowed && tabAnimationStyle === "gooey";
  const useRubber = tabMotionAllowed && tabAnimationStyle === "rubber";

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

    const alreadyPlaced = marker.dataset.placed === "true";
    const fromRect = rubberHandleRef.current?.currentRect() ?? lastRectRef.current;
    const fromKey = lastKeyRef.current;
    const fromIndex = lastIndexRef.current;
    const nextGeo = readSelectedGeometry(root, isInternalOverlayNode);

    if (!nextGeo) {
      gooHandleRef.current?.cancel(true);
      rubberHandleRef.current?.cancel(true);
      hideMarker(marker);
      lastRectRef.current = null;
      lastKeyRef.current = activeKey;
      lastIndexRef.current = -1;
      marker.dataset.placed = "true";
      return;
    }

    const canAnimateCustom =
      alreadyPlaced &&
      fromRect !== null &&
      fromKey !== activeKey &&
      getRailTravelDistance(fromRect, nextGeo.rect) >= 2;

    if (useGooey && canAnimateCustom) {
      rubberHandleRef.current?.cancel(true);
      applyMarkerRect(marker, nextGeo.rect, nextGeo.radiusRaw, false, true);
      if (!gooHandleRef.current) {
        gooHandleRef.current = createGooeyAnimationHandle(root, marker);
      }
      if (!gooHandleRef.current.play(fromKey, fromRect, activeKey, nextGeo.rect)) {
        gooHandleRef.current.cancel(true);
      }
    } else if (useRubber && canAnimateCustom) {
      gooHandleRef.current?.cancel(true);
      applyMarkerRect(marker, nextGeo.rect, nextGeo.radiusRaw, false, true);
      if (!rubberHandleRef.current) {
        rubberHandleRef.current = createRubberAnimationHandle(root, marker);
      }
      const slotSpan = fromIndex >= 0 ? Math.max(1, Math.abs(nextGeo.index - fromIndex)) : 1;
      if (!rubberHandleRef.current.play(fromRect, nextGeo.rect, slotSpan)) {
        rubberHandleRef.current.cancel(true);
      }
    } else {
      gooHandleRef.current?.cancel(true);
      rubberHandleRef.current?.cancel(true);
      // Initial placement and responsive reflow snap; subsequent selections tween unless tab animation is off.
      applyMarkerRect(
        marker,
        nextGeo.rect,
        nextGeo.radiusRaw,
        tabMotionAllowed && alreadyPlaced,
        !tabMotionAllowed,
      );
    }

    lastRectRef.current = nextGeo.rect;
    lastKeyRef.current = activeKey;
    lastIndexRef.current = nextGeo.index;
    marker.dataset.placed = "true";
  }, [activeKey, tabMotionAllowed, useGooey, useRubber]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const marker = markerRef.current;
    if (!root || !marker) return;

    // Cancel active custom playback only when target geometry actually moved so
    // ResizeObserver initial delivery and unrelated settings events never cut it short.
    const snapSelection = () => {
      const prevGeometry = marker.dataset.geometry;
      const next = placeSelection(root, marker, isInternalOverlayNode, false);
      if (marker.dataset.geometry !== prevGeometry) {
        gooHandleRef.current?.cancel(true);
        rubberHandleRef.current?.cancel(true);
      }
      lastRectRef.current = next?.rect ?? null;
      lastIndexRef.current = next?.index ?? -1;
    };

    const observer = new ResizeObserver(snapSelection);
    const observeChildren = () => {
      observer.disconnect();
      observer.observe(root);
      for (const child of root.children) {
        if (child !== marker && !isInternalOverlayNode(child)) {
          observer.observe(child);
        }
      }
      const next = placeSelection(root, marker, isInternalOverlayNode, false);
      lastRectRef.current = next?.rect ?? null;
      lastIndexRef.current = next?.index ?? -1;
    };

    observeChildren();
    const mutation = new MutationObserver((records) => {
      const hasExternalMutation = records.some((record) => {
        if (record.type !== "childList") return true;
        const nodes = [...record.addedNodes, ...record.removedNodes];
        return nodes.length === 0 || nodes.some((node) => !isInternalOverlayNode(node));
      });
      if (hasExternalMutation) {
        observeChildren();
      }
    });
    mutation.observe(root, { childList: true, subtree: true, characterData: true });
    window.addEventListener("l-mpv-settings-changed", snapSelection);
    window.addEventListener("ui-settings-changed", snapSelection);

    return () => {
      observer.disconnect();
      mutation.disconnect();
      gooHandleRef.current?.dispose();
      gooHandleRef.current = null;
      rubberHandleRef.current?.dispose();
      rubberHandleRef.current = null;
      window.removeEventListener("l-mpv-settings-changed", snapSelection);
      window.removeEventListener("ui-settings-changed", snapSelection);
    };
  }, []);

  return (
    <div
      {...props}
      ref={setRootRef}
      data-gooey={gooey ? "true" : "false"}
      data-gooey-active={useGooey ? "true" : undefined}
      className={`selection-rail ${className}`}
    >
      <span ref={markerRef} className="selection-rail__marker" aria-hidden="true" hidden />
      {children}
    </div>
  );
});
