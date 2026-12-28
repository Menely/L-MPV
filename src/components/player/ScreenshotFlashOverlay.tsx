import { memo, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Camera } from "lucide-react";
import * as m from "motion/react-m";
import { getActiveUiScale } from "../../theme/tokens";
import { supportsTimelineThumbnail } from "../../utils/timelineThumbnail";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import {
  SCREENSHOT_ARRIVE_MS,
  SCREENSHOT_FLIGHT_DURATION_SEC,
  subscribeScreenshotEffect,
  triggerScreenshotReceive,
  type ScreenshotCaptureSource,
  type ScreenshotEffectKind,
} from "../../utils/screenshotFeedback";
import "../../styles/player/screenshot-flash.css";

interface ActiveFlight {
  id: number;
  kind: ScreenshotEffectKind;
  cardWidth: number;
  cardHeight: number;
  originLocalX: number;
  originLocalY: number;
  dx: number;
  dy: number;
  targetLocalX: number;
  targetLocalY: number;
  hasControlTarget: boolean;
  thumbUrl: string | null;
}

const FLIGHT_CLEANUP_MS = 1280;
const BASE_CARD_WIDTH = 176;

function isControlButtonVisible(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const wrapper = el.closest<HTMLElement>(".player-controls-wrapper");
  if (wrapper && parseFloat(getComputedStyle(wrapper).opacity) < 0.15) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 4 && rect.height > 4;
}

function resolveFlightGeometry(
  overlay: HTMLElement | null,
  capture: ScreenshotCaptureSource | null,
): Omit<ActiveFlight, "id" | "kind" | "thumbUrl"> {
  const scale = getActiveUiScale() || 1;
  const areaRect = overlay?.getBoundingClientRect();
  const hasAreaRect = Boolean(areaRect && areaRect.width > 0 && areaRect.height > 0);
  const areaLeft = hasAreaRect ? areaRect!.left : 0;
  const areaTop = hasAreaRect ? areaRect!.top : 0;
  const areaWidth = (hasAreaRect ? areaRect!.width : window.innerWidth) / scale;
  const areaHeight = (hasAreaRect ? areaRect!.height : window.innerHeight) / scale;

  const rawRatio =
    capture && capture.width > 0 && capture.height > 0 ? capture.width / capture.height : 16 / 9;
  const aspectRatio = Math.max(1.15, Math.min(2.2, rawRatio));
  const cardWidth = BASE_CARD_WIDTH;
  const cardHeight = Math.round(cardWidth / aspectRatio);

  const screenshotBtn = document.getElementById("btn-screenshot");
  const overflowBtn = document.getElementById("btn-controls-more");
  const targetEl = isControlButtonVisible(screenshotBtn)
    ? screenshotBtn
    : isControlButtonVisible(overflowBtn)
      ? overflowBtn
      : null;

  if (targetEl) {
    const btnRect = targetEl.getBoundingClientRect();
    const targetLocalX = (btnRect.left + btnRect.width / 2 - areaLeft) / scale;
    const targetLocalY = (btnRect.top + btnRect.height / 2 - areaTop) / scale;

    // Position the emerging frame cleanly ABOVE the entire control bar (timeline + time island)
    const controlsEl = targetEl.closest<HTMLElement>(".player-controls");
    const controlsRect = controlsEl?.getBoundingClientRect();
    const controlsTopLocal = controlsRect
      ? (controlsRect.top - areaTop) / scale
      : targetLocalY - 76;

    const originLocalX = Math.max(
      cardWidth / 2 + 16,
      Math.min(areaWidth - cardWidth / 2 - 18, targetLocalX - 8),
    );
    const originLocalY = Math.max(
      cardHeight / 2 + 16,
      controlsTopLocal - cardHeight / 2 - 16,
    );

    return {
      cardWidth,
      cardHeight,
      originLocalX,
      originLocalY,
      dx: targetLocalX - originLocalX,
      dy: targetLocalY - originLocalY,
      targetLocalX,
      targetLocalY,
      hasControlTarget: true,
    };
  }

  // Controls or camera button hidden: appear cleanly at bottom-right and drift smoothly down while shrinking
  const originLocalX = Math.max(cardWidth / 2 + 16, areaWidth - cardWidth / 2 - 22);
  const originLocalY = Math.max(cardHeight / 2 + 16, areaHeight - cardHeight / 2 - 36);
  const targetLocalX = originLocalX;
  const targetLocalY = originLocalY + 58;

  return {
    cardWidth,
    cardHeight,
    originLocalX,
    originLocalY,
    dx: targetLocalX - originLocalX,
    dy: targetLocalY - originLocalY,
    targetLocalX,
    targetLocalY,
    hasControlTarget: false,
  };
}

/**
 * Renders a captured miniature video frame that appears cleanly above the bottom-right toolbar,
 * pauses briefly so the user can see it, then glides smoothly into the camera icon while shrinking.
 */
export const ScreenshotFlashOverlay = memo(function ScreenshotFlashOverlay() {
  const motionAllowed = useFeatureMotionAllowed("screenshotFlight");
  const [flight, setFlight] = useState<ActiveFlight | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const nextIdRef = useRef(0);
  const activeUrlRef = useRef<string | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    const revokeActive = () => {
      if (activeUrlRef.current) {
        if (activeUrlRef.current.startsWith("blob:")) {
          URL.revokeObjectURL(activeUrlRef.current);
        }
        activeUrlRef.current = null;
      }
    };
    const cancelInFlight = () => {
      if (activeRequestIdRef.current) {
        const reqId = activeRequestIdRef.current;
        activeRequestIdRef.current = null;
        void invoke("cancel_timeline_thumbnail", { requestId: reqId }).catch(() => {});
      }
    };

    if (!motionAllowed) {
      cancelInFlight();
      revokeActive();
      setFlight(null);
      return;
    }

    let clearTimer: number | null = null;
    let arriveTimer: number | null = null;
    let activeFlightId: number | null = null;
    let disposed = false;

    const unsubscribe = subscribeScreenshotEffect(({ kind, capture, preview }) => {
      cancelInFlight();
      revokeActive();
      if (arriveTimer !== null) {
        window.clearTimeout(arriveTimer);
        arriveTimer = null;
      }

      const id = ++nextIdRef.current;
      activeFlightId = id;
      const geometry = resolveFlightGeometry(layerRef.current, capture);
      const immediateThumb = preview?.dataUrl || null;
      setFlight({ id, kind, ...geometry, thumbUrl: immediateThumb });

      if (geometry.hasControlTarget) {
        arriveTimer = window.setTimeout(() => {
          arriveTimer = null;
          if (!disposed && nextIdRef.current === id) {
            triggerScreenshotReceive();
          }
        }, SCREENSHOT_ARRIVE_MS);
      }

      if (clearTimer !== null) window.clearTimeout(clearTimer);
      clearTimer = window.setTimeout(() => {
        if (!disposed) {
          if (activeFlightId === id) activeFlightId = null;
          revokeActive();
          setFlight((curr) => (curr?.id === id ? null : curr));
        }
        clearTimer = null;
      }, FLIGHT_CLEANUP_MS);

      if (immediateThumb) {
        return;
      }

      if (preview?.relPath) {
        // Load the exact saved screenshot file (also warms the 480px gallery thumbnail cache).
        void invoke<ArrayBuffer>("get_screenshot_thumbnail", {
          relPath: preview.relPath,
          maxWidth: 480,
        })
          .then((bytes) => {
            if (disposed || activeFlightId !== id || !bytes.byteLength) return;
            const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
            revokeActive();
            activeUrlRef.current = url;
            setFlight((curr) => (curr && curr.id === id ? { ...curr, thumbUrl: url } : curr));
          })
          .catch(() => {});
        return;
      }

      if (capture && supportsTimelineThumbnail(capture.path, capture.hasVideo)) {
        const reqId = `shot-fly-${Date.now().toString(36)}-${id}`;
        activeRequestIdRef.current = reqId;
        void invoke<ArrayBuffer>("get_timeline_thumbnail", {
          path: capture.path,
          seconds: Math.max(0, capture.position),
          exact: true,
          refresh: true,
          requestId: reqId,
          videoTrack: capture.videoTrack,
          width: 320,
        })
          .then((bytes) => {
            if (activeRequestIdRef.current === reqId) activeRequestIdRef.current = null;
            if (disposed || activeFlightId !== id || !bytes.byteLength) return;
            const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
            revokeActive();
            activeUrlRef.current = url;
            setFlight((curr) => (curr && curr.id === id ? { ...curr, thumbUrl: url } : curr));
          })
          .catch(() => {
            if (activeRequestIdRef.current === reqId) activeRequestIdRef.current = null;
          });
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
      cancelInFlight();
      revokeActive();
      if (arriveTimer !== null) window.clearTimeout(arriveTimer);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [motionAllowed]);

  if (!motionAllowed || !flight) {
    return <div ref={layerRef} className="screenshot-fx-layer" aria-hidden="true" />;
  }

  const endScale = flight.hasControlTarget ? 0.04 : 0.16;
  const endRotate = flight.hasControlTarget ? (flight.dx >= 0 ? 4 : -4) : 0;

  return (
    <div
      ref={layerRef}
      key={flight.id}
      className={`screenshot-fx-layer ${flight.kind === "copy" ? "screenshot-fx-layer--copy" : ""}`}
      aria-hidden="true"
    >
      <m.div
        className="screenshot-fly-card"
        style={{
          left: `${flight.originLocalX}px`,
          top: `${flight.originLocalY}px`,
          width: `${flight.cardWidth}px`,
          height: `${flight.cardHeight}px`,
          marginLeft: `${-flight.cardWidth / 2}px`,
          marginTop: `${-flight.cardHeight / 2}px`,
        }}
        initial={{ x: 0, y: 10, scale: 0.9, rotate: 0, opacity: 0 }}
        animate={{
          x: [0, 0, 0, flight.dx],
          y: [10, 0, 0, flight.dy],
          scale: [0.9, 1, 1, endScale],
          rotate: [0, 0, 0, endRotate],
          opacity: [0, 1, 1, 0.92, 0],
        }}
        transition={{
          x: {
            duration: SCREENSHOT_FLIGHT_DURATION_SEC,
            times: [0, 0.22, 0.48, 1],
            ease: [[0.22, 1, 0.36, 1], "linear", "linear"],
          },
          y: {
            duration: SCREENSHOT_FLIGHT_DURATION_SEC,
            times: [0, 0.22, 0.48, 1],
            ease: [[0.22, 1, 0.36, 1], "linear", "linear"],
          },
          scale: {
            duration: SCREENSHOT_FLIGHT_DURATION_SEC,
            times: [0, 0.22, 0.48, 1],
            ease: [[0.22, 1, 0.36, 1], "linear", "linear"],
          },
          rotate: {
            duration: SCREENSHOT_FLIGHT_DURATION_SEC,
            times: [0, 0.22, 0.48, 1],
            ease: ["linear", "linear", "linear"],
          },
          opacity: {
            duration: SCREENSHOT_FLIGHT_DURATION_SEC,
            times: [0, 0.22, 0.48, 0.88, 1],
            ease: "linear",
          },
        }}
      >
        <div className="screenshot-fly-card__media">
          {flight.thumbUrl ? (
            <img className="screenshot-fly-card__img" src={flight.thumbUrl} alt="" draggable={false} />
          ) : (
            <Camera size={26} strokeWidth={1.7} />
          )}
          <div className="screenshot-fly-card__sheen" />
        </div>
      </m.div>

      {flight.hasControlTarget && (
        <div
          className="screenshot-fly-ring"
          style={{
            left: `${flight.targetLocalX}px`,
            top: `${flight.targetLocalY}px`,
          }}
        />
      )}
    </div>
  );
});
