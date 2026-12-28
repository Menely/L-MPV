import { memo, useEffect, useId, useLayoutEffect, useRef } from "react";
import { isFeatureMotionAllowed } from "../../../utils/animationUtils";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  ELASTIC_VOLUME_RANGE,
  applyBoundaryPulse,
  createElasticRibbonScratch,
  createElasticRibbonState,
  paintElasticRibbon,
  stepElasticRibbon,
  type ElasticRibbonGeometry,
} from "./elasticRibbon";

export interface ElasticVolumeBarProps {
  /** Target volume in `0..150`. */
  volume: number;
  /** Optional starting volume used on first mount so the opening wave animates immediately. */
  initialVolume?: number | null;
  /** Incrementing token triggering a gentle elastic pulse when hitting `0%` or `150%`. */
  pulseKey?: number;
  /** SVG geometry preset controlling track length, thickness, and bulge amplitude. */
  geometry: ElasticRibbonGeometry;
  /** Background color for the unfilled portion of the track. */
  trackColor: string;
  /** Optional dark backing beneath the translucent track for contrast over bright video frames. */
  backingColor?: string;
  /** Accent color for the filled `0..100%` portion (defaults to `var(--accent)`). */
  fillColor?: string;
  /** Draw a lightweight offset drop shadow path (zero per-frame SVG blur filter cost). */
  withShadow?: boolean;
  /** Draw a subtle vertical hairline marking the 100% nominal / boost boundary. */
  showNominalTick?: boolean;
  /** Optional CSS class applied to the root SVG element. */
  className?: string;
}

/**
 * Reusable GPU-friendly elastic volume bar whose entire track silhouette
 * swells around a spring-trailing bulge while keeping a crisp vertical fill cut.
 */
export const ElasticVolumeBar = memo(function ElasticVolumeBar({
  volume,
  initialVolume = null,
  pulseKey = 0,
  geometry,
  trackColor,
  backingColor,
  fillColor = "var(--accent)",
  withShadow = false,
  showNominalTick = true,
  className = "",
}: ElasticVolumeBarProps) {
  const ribbonMotionAllowed = useFeatureMotionAllowed("volumeRibbon");
  const uid = useId().replace(/:/g, "");
  const clipId = `${uid}-ribbon-clip`;
  const boostGradId = `${uid}-boost-grad`;

  const clipPathRef = useRef<SVGPathElement | null>(null);
  const shadowPathRef = useRef<SVGPathElement | null>(null);
  const normalFillRef = useRef<SVGRectElement | null>(null);
  const boostFillRef = useRef<SVGRectElement | null>(null);
  const nominalTickRef = useRef<SVGLineElement | null>(null);

  const startSeed = initialVolume ?? volume;
  const stateRef = useRef(createElasticRibbonState(startSeed));
  const scratchRef = useRef(createElasticRibbonScratch());
  const targetRef = useRef(volume);
  const lastPulseKeyRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const geometryRef = useRef(geometry);
  geometryRef.current = geometry;

  const stopLoop = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastFrameTimeRef.current = null;
  };

  useLayoutEffect(() => {
    targetRef.current = volume;

    const paintNow = () =>
      paintElasticRibbon(
        {
          clipPath: clipPathRef.current,
          shadowPath: shadowPathRef.current,
          normalFill: normalFillRef.current,
          boostFill: boostFillRef.current,
          nominalTick: nominalTickRef.current,
        },
        stateRef.current,
        geometryRef.current,
        scratchRef.current,
      );

    if (!ribbonMotionAllowed || !isFeatureMotionAllowed("volumeRibbon")) {
      stopLoop();
      lastPulseKeyRef.current = pulseKey;
      stepElasticRibbon(stateRef.current, volume, 0, false);
      paintNow();
      return;
    }

    if (pulseKey !== lastPulseKeyRef.current) {
      lastPulseKeyRef.current = pulseKey;
      applyBoundaryPulse(stateRef.current, volume);
    }

    // If the animation loop is already running it will pick up the updated target
    // on the next frame; only paint immediately when starting from idle.
    if (rafIdRef.current !== null) return;

    paintNow();

    const state = stateRef.current;
    const isAlreadySettled =
      Math.abs(volume - state.fillVol) < 0.06 &&
      Math.abs(state.bulgeVel) < 0.8 &&
      state.bulgeAmp < 0.012 &&
      Math.abs(state.dirBias) < 0.02;
    if (isAlreadySettled) return;

    const tick = (now: number) => {
      const prev = lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;
      const dtMs = prev === null ? 16.67 : Math.max(0.5, now - prev);
      const settled = stepElasticRibbon(
        stateRef.current,
        targetRef.current,
        dtMs,
        isFeatureMotionAllowed("volumeRibbon"),
      );
      paintNow();
      if (settled) {
        stopLoop();
        return;
      }
      rafIdRef.current = requestAnimationFrame(tick);
    };

    rafIdRef.current = requestAnimationFrame(tick);
  }, [volume, pulseKey, geometry, ribbonMotionAllowed]);

  useEffect(() => stopLoop, []);

  const startX = geometry.padX;
  const trackW = Math.max(0, geometry.viewBoxWidth - geometry.padX * 2);
  const nominalX = startX + trackW * (ELASTIC_VOLUME_RANGE.nominal / ELASTIC_VOLUME_RANGE.max);
  const endX = startX + trackW;

  return (
    <svg
      className={className}
      viewBox={`0 0 ${geometry.viewBoxWidth} ${geometry.viewBoxHeight}`}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId} clipPathUnits="userSpaceOnUse">
          <path ref={clipPathRef} />
        </clipPath>

        <linearGradient
          id={boostGradId}
          gradientUnits="userSpaceOnUse"
          x1={nominalX}
          y1="0"
          x2={endX}
          y2="0"
        >
          <stop offset="0%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#fb7185" />
        </linearGradient>
      </defs>

      {withShadow && (
        <path
          ref={shadowPathRef}
          transform="translate(0, 1.4)"
          fill="rgba(0, 0, 0, 0.36)"
        />
      )}

      <g clipPath={`url(#${clipId})`}>
        {backingColor && (
          <rect
            x="0"
            y="0"
            width={geometry.viewBoxWidth}
            height={geometry.viewBoxHeight}
            fill={backingColor}
          />
        )}

        <rect
          x="0"
          y="0"
          width={geometry.viewBoxWidth}
          height={geometry.viewBoxHeight}
          fill={trackColor}
        />

        <rect
          ref={normalFillRef}
          x={startX}
          y="0"
          width="0"
          height={geometry.viewBoxHeight}
          fill={fillColor}
        />

        <rect
          ref={boostFillRef}
          x={nominalX}
          y="0"
          width="0"
          height={geometry.viewBoxHeight}
          fill={`url(#${boostGradId})`}
        />

        {showNominalTick && (
          <line
            ref={nominalTickRef}
            x1={nominalX}
            x2={nominalX}
            y1="0"
            y2={geometry.viewBoxHeight}
            stroke="rgba(255, 255, 255, 0.9)"
            strokeWidth="1"
            opacity="0.30"
          />
        )}
      </g>
    </svg>
  );
});
