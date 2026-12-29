import { useId, useState, type CSSProperties } from "react";
import { cacheRingSegments, roundedCacheArc } from "../lib/cacheRingGeometry";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";

export interface CacheSlice {
  id: string;
  bytes: number;
  color: string;
  name?: string;
  formattedSize?: string;
}

/**
 * Interactive cache donut chart with segment pop-out effect on hover.
 */
export function CacheUsageRing({
  slices,
  total,
  label,
  value,
  hoveredId,
  onHoverSlice,
  animateKey = "default",
}: {
  slices: CacheSlice[];
  total: number;
  label: string;
  value: string;
  hoveredId?: string | null;
  onHoverSlice?: (id: string | null) => void;
  animateKey?: unknown;
}) {
  const maskId = useId().replace(/:/g, "");
  const motionAllowed = useFeatureMotionAllowed("dataCharts");
  const positive = slices.filter((slice) => slice.bytes > 0);
  const capsule = cacheRingSegments(positive.map((slice) => slice.bytes));

  const activeSlice = positive.find((s) => s.id === hoveredId);
  const hasHover = Boolean(activeSlice);
  const drawKey = String(animateKey);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const revealDraw = motionAllowed && total > 0 && revealedKey !== drawKey;

  return (
    <div
      className={`system-cache-ring ${hasHover ? "has-hover" : ""}`}
      aria-hidden="true"
      onMouseLeave={() => onHoverSlice?.(null)}
    >
      <svg
        viewBox="0 0 176 176"
        className={`system-cache-ring__arcs ${hasHover ? "has-hover" : ""}`}
      >
        {revealDraw && (
          <defs>
            <mask
              id={maskId}
              maskUnits="userSpaceOnUse"
              x="-16"
              y="-16"
              width="208"
              height="208"
            >
              <circle
                key={drawKey}
                cx="88"
                cy="88"
                r="75"
                fill="none"
                stroke="#ffffff"
                strokeWidth="42"
                pathLength={100}
                className="system-cache-ring__reveal"
                onAnimationEnd={() => setRevealedKey(drawKey)}
              />
            </mask>
          </defs>
        )}

        {total === 0 && (
          <circle cx="88" cy="88" r="75" className="system-cache-ring__empty" />
        )}

        <g mask={revealDraw ? `url(#${maskId})` : undefined}>
          {/* Standard mode (Modern / Classic) */}
          {(() => {
            const count = positive.length;
            const minPct = count > 1 ? Math.min(1.2, 25 / count) : 0;
            const poolPct = 100 - count * minPct;
            let ringOffset = 0;

            return positive.map((slice) => {
              const start = ringOffset;
              const proportional = total > 0 ? (slice.bytes / total) * poolPct : 0;
              const size = count > 1 ? minPct + proportional : 100;
              ringOffset += size;
              const isPopped = hoveredId === slice.id;

              return (
                <circle
                  key={slice.id}
                  cx="88"
                  cy="88"
                  r="75"
                  pathLength="100"
                  className={`system-cache-ring__segment ${isPopped ? "is-popped" : ""}`}
                  onMouseEnter={() => onHoverSlice?.(slice.id)}
                  style={
                    {
                      stroke: slice.color,
                      "--segment-size": size,
                      "--segment-offset": start,
                    } as CSSProperties
                  }
                />
              );
            });
          })()}

          {/* Capsule mode */}
          {capsule.map((segment) => {
            const slice = positive[segment.index];
            if (!slice) return null;
            const isPopped = hoveredId === slice.id;

            return capsule.length === 1 ? (
              <circle
                key={segment.index}
                className={`system-cache-ring__capsule ${isPopped ? "is-popped" : ""}`}
                cx="88"
                cy="88"
                r="75"
                stroke={slice.color}
                onMouseEnter={() => onHoverSlice?.(slice.id)}
              />
            ) : (
              <path
                key={segment.index}
                className={`system-cache-ring__capsule ${isPopped ? "is-popped" : ""}`}
                d={roundedCacheArc(segment.start, segment.size)}
                fill={slice.color}
                onMouseEnter={() => onHoverSlice?.(slice.id)}
              />
            );
          })}
        </g>
      </svg>

      <div className="system-cache-ring__center">
        {activeSlice ? (
          <>
            <span
              className="system-cache-ring__center-cat"
              style={{ color: activeSlice.color }}
            >
              {activeSlice.name || label}
            </span>
            <strong className="system-cache-ring__center-val">
              {activeSlice.formattedSize || value}
            </strong>
            <span className="system-cache-ring__center-pct">
              {total > 0
                ? (activeSlice.bytes / total) * 100 < 0.05
                  ? "< 0.1%"
                  : `${((activeSlice.bytes / total) * 100).toFixed(1)}%`
                : ""}
            </span>
          </>
        ) : (
          <>
            <span>{label}</span>
            <strong>{value}</strong>
          </>
        )}
      </div>
    </div>
  );
}
