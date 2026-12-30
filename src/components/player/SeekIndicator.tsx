import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { SEEK_INDICATOR_EVENT, type SeekActionDetail } from "../../utils/seekUtils";
import { useTranslation } from "../../i18n/LanguageContext";
import { useFeedbackLifetime } from "../../hooks/useFeedbackLifetime";
import { isFeatureMotionAllowed } from "../../utils/animationUtils";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import { RollingDigits } from "../common/RollingDigits";
import {
  SEEK_RULER_GEOMETRY,
  createSeekRulerState,
  evaluateTickWake,
  getSeekNeedleX,
  getSeekTailSpan,
  getSeekTickX,
  stepSeekRuler,
  triggerSeekRulerImpulse,
} from "./seek-indicator/seekRulerPhysics";

interface SeekFeedback {
  direction: "left" | "right";
  seconds: number;
  closing: boolean;
}

const { viewBoxWidth, viewBoxHeight, tickCount, tickWidth, majorHalfH, minorHalfH } =
  SEEK_RULER_GEOMETRY;
const CENTER_Y = viewBoxHeight / 2;
const TICK_INDICES = Array.from({ length: tickCount }, (_, index) => index);

/**
 * Velocity- and inertia-driven seek indicator matching the elastic volume ribbon:
 * - RollingDigits smoothly rolls the accumulated seek offset;
 * - Rapid repeated taps stack momentum, stretching a glowing wake behind the
 *   sweeping needle and swelling ruler ticks vertically before settling flat.
 */
export const SeekIndicator: React.FC = () => {
  const { dict } = useTranslation();
  const rulerMotionAllowed = useFeatureMotionAllowed("seekRuler");
  const clipId = useId().replace(/:/g, "");
  const [feedback, setFeedback] = useState<SeekFeedback | null>(null);

  const rulerStateRef = useRef(createSeekRulerState());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const activeDirectionRef = useRef<"left" | "right" | null>(null);
  const activeClosingRef = useRef(false);

  const tickRectsRef = useRef<Array<SVGRectElement | null>>([]);
  const needleRef = useRef<SVGRectElement | null>(null);
  const wakeRef = useRef<SVGRectElement | null>(null);
  const valueRef = useRef<HTMLSpanElement | null>(null);

  const stopLoop = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastFrameTimeRef.current = null;
  };

  const paintRuler = () => {
    const state = rulerStateRef.current;
    const needleX = getSeekNeedleX(state.progress);

    for (let i = 0; i < tickCount; i++) {
      const rect = tickRectsRef.current[i];
      if (!rect) continue;
      const tickX = getSeekTickX(i);
      const isMajor = i % 3 === 0;
      const baseHalf = isMajor ? majorHalfH : minorHalfH;
      const wake = evaluateTickWake(tickX, needleX, state.energy, state.momentum);
      const halfH = baseHalf + wake * SEEK_RULER_GEOMETRY.maxExtraHalfH;
      rect.setAttribute("y", (CENTER_Y - halfH).toFixed(2));
      rect.setAttribute("height", (halfH * 2).toFixed(2));
      rect.setAttribute("opacity", (Math.min(1, (isMajor ? 0.8 : 0.56) + wake * 0.44)).toFixed(2));
      const litValue = wake > 0.22 ? "true" : "false";
      if (rect.getAttribute("data-lit") !== litValue) {
        rect.setAttribute("data-lit", litValue);
      }
    }

    if (needleRef.current) {
      const halfH =
        SEEK_RULER_GEOMETRY.needleBaseHalfH +
        state.energy * SEEK_RULER_GEOMETRY.needleMaxExtraHalfH;
      needleRef.current.setAttribute("x", (needleX - 1.2).toFixed(2));
      needleRef.current.setAttribute("y", (CENTER_Y - halfH).toFixed(2));
      needleRef.current.setAttribute("height", (halfH * 2).toFixed(2));
    }

    if (wakeRef.current) {
      const tailLen = getSeekTailSpan(state.momentum) * state.energy;
      const startX = Math.max(SEEK_RULER_GEOMETRY.padX, needleX - tailLen);
      const width = Math.max(0, needleX - startX);
      wakeRef.current.setAttribute("x", startX.toFixed(2));
      wakeRef.current.setAttribute("width", width.toFixed(2));
      wakeRef.current.setAttribute("opacity", (state.energy * 0.92).toFixed(2));
    }

    if (valueRef.current) {
      const scale = 1 + state.energy * 0.065;
      valueRef.current.style.transform = state.energy > 0.01 ? `scale(${scale.toFixed(3)})` : "";
    }
  };

  const ensureLoop = () => {
    if (rafIdRef.current !== null) return;
    const tick = (now: number) => {
      const prev = lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;
      const dtMs = prev === null ? 16.67 : Math.max(0.5, now - prev);
      const settled = stepSeekRuler(
        rulerStateRef.current,
        dtMs,
        isFeatureMotionAllowed("seekRuler"),
      );
      paintRuler();
      if (settled) {
        stopLoop();
        return;
      }
      rafIdRef.current = requestAnimationFrame(tick);
    };
    rafIdRef.current = requestAnimationFrame(tick);
  };

  const { restart, cancel } = useFeedbackLifetime({
    holdMs: 700,
    feature: "seekRuler",
    onFade: () => {
      activeClosingRef.current = true;
      setFeedback((previous) => (previous ? { ...previous, closing: true } : null));
    },
    onRemove: () => {
      stopLoop();
      activeDirectionRef.current = null;
      activeClosingRef.current = false;
      setFeedback(null);
    },
  });

  useEffect(() => {
    const onSeek = (event: Event) => {
      const detail = (event as CustomEvent<SeekActionDetail>).detail;
      if (
        !detail ||
        !Number.isFinite(detail.seconds) ||
        detail.seconds <= 0 ||
        (detail.direction !== "left" && detail.direction !== "right")
      ) {
        return;
      }

      const isRepeated =
        !activeClosingRef.current && activeDirectionRef.current === detail.direction;
      activeDirectionRef.current = detail.direction;
      activeClosingRef.current = false;

      triggerSeekRulerImpulse(
        rulerStateRef.current,
        isRepeated,
        isFeatureMotionAllowed("seekRuler"),
      );
      restart();

      setFeedback((previous) => ({
        direction: detail.direction,
        seconds:
          previous && !previous.closing && previous.direction === detail.direction
            ? previous.seconds + detail.seconds
            : detail.seconds,
        closing: false,
      }));
    };

    window.addEventListener(SEEK_INDICATOR_EVENT, onSeek);
    return () => {
      window.removeEventListener(SEEK_INDICATOR_EVENT, onSeek);
      cancel();
      stopLoop();
    };
  }, [cancel, restart]);

  useLayoutEffect(() => {
    if (!feedback) return;
    if (!rulerMotionAllowed) {
      stepSeekRuler(rulerStateRef.current, 0, false);
    }
    paintRuler();
    if (rulerMotionAllowed && isFeatureMotionAllowed("seekRuler")) {
      ensureLoop();
    } else {
      stopLoop();
    }
  }, [feedback, rulerMotionAllowed]);

  if (!feedback) return null;

  const sign = feedback.direction === "left" ? "−" : "+";
  const labelText = `${sign}${feedback.seconds}`;

  return (
    <div
      className={`seek-indicator seek-indicator--ruler seek-indicator--${feedback.direction}${
        feedback.closing ? " seek-indicator--closing" : ""
      }`}
      aria-live="polite"
      role="status"
    >
      <span ref={valueRef} className="seek-ruler__value">
        <RollingDigits
          key={feedback.direction}
          text={labelText}
          value={feedback.seconds}
        />
        <span className="seek-ruler__unit">
          {dict.settings.appearance.secSuffix || "сек"}
        </span>
      </span>

      <svg
        className="seek-ruler__scale"
        viewBox={`0 0 ${viewBoxWidth} ${viewBoxHeight}`}
        width={viewBoxWidth}
        height={viewBoxHeight}
        aria-hidden="true"
      >
        <defs>
          <clipPath id={`${clipId}-clip`}>
            <rect x="0" y="0" width={viewBoxWidth} height={viewBoxHeight} />
          </clipPath>
          <linearGradient id={`${clipId}-wake`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--accent-text, var(--accent, #ffffff))" stopOpacity="0" />
            <stop offset="100%" stopColor="var(--accent-text, var(--accent, #ffffff))" stopOpacity="0.95" />
          </linearGradient>
        </defs>

        <g clipPath={`url(#${clipId}-clip)`}>
          <rect
            ref={wakeRef}
            className="seek-ruler__wake"
            x={SEEK_RULER_GEOMETRY.padX}
            y={CENTER_Y - 1.5}
            width="0"
            height="3"
            rx="1.5"
            fill={`url(#${clipId}-wake)`}
          />
          <g className="seek-ruler__ticks">
            {TICK_INDICES.map((index) => {
              const isMajor = index % 3 === 0;
              const halfH = isMajor ? majorHalfH : minorHalfH;
              const x = getSeekTickX(index) - tickWidth / 2;
              return (
                <rect
                  key={index}
                  ref={(node) => {
                    tickRectsRef.current[index] = node;
                  }}
                  className="seek-ruler__tick"
                  x={x.toFixed(2)}
                  y={(CENTER_Y - halfH).toFixed(2)}
                  width={tickWidth}
                  height={(halfH * 2).toFixed(2)}
                  rx="1"
                />
              );
            })}
          </g>
          <rect
            ref={needleRef}
            className="seek-ruler__needle"
            x={SEEK_RULER_GEOMETRY.padX - 1.2}
            y={CENTER_Y - SEEK_RULER_GEOMETRY.needleBaseHalfH}
            width="2.4"
            height={SEEK_RULER_GEOMETRY.needleBaseHalfH * 2}
            rx="1.2"
          />
        </g>
      </svg>
    </div>
  );
};
