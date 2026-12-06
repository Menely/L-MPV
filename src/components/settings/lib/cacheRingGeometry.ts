export interface RingSegment { index: number; start: number; size: number }

/**
 * Proportional arc distribution with equal gaps.
 * Every non-zero category is guaranteed a visible sector,
 * ensuring micro-caches neither vanish nor distort the arc shape.
 */
export function cacheRingSegments(weights: readonly number[]): RingSegment[] {
  const positive = weights
    .map((weight, index) => ({ weight, index }))
    .filter((item) => item.weight > 0 && Number.isFinite(item.weight));

  if (!positive.length) return [];
  if (positive.length === 1) {
    return [{ index: positive[0].index, start: 0, size: 360 }];
  }

  const count = positive.length;
  // Equal gap between segments along the circumference
  const gap = Math.min(4.5, Math.max(2.8, 32 / count));
  const available = 360 - gap * count;

  // Guaranteed minimum angular size of a capsule in degrees
  const minSize = Math.min(6.5, available / (count * 2.5));
  const totalWeight = positive.reduce((sum, item) => sum + item.weight, 0);

  const reserved = count * minSize;
  const pool = available - reserved;

  let currentStart = gap / 2;
  return positive.map((item) => {
    const share = totalWeight > 0 ? (item.weight / totalWeight) * pool : 0;
    const size = minSize + share;
    const segment = { index: item.index, start: currentStart, size };
    currentStart += size + gap;
    return segment;
  });
}

/**
 * Builds a capsule arc with rounded corners and no self-intersections.
 * Segment ends are strictly radial so gaps stay parallel
 * and adjacent segments never overlap or bleed into each other.
 */
export function roundedCacheArc(start: number, size: number): string {
  if (size <= 0) return "";
  const end = start + size;
  const large = size > 180 ? 1 : 0;

  const point = (radius: number, angleDeg: number) => {
    const radians = (angleDeg * Math.PI) / 180;
    const x = (88 + radius * Math.cos(radians)).toFixed(3);
    const y = (88 + radius * Math.sin(radians)).toFixed(3);
    return `${x} ${y}`;
  };

  // Corner rounding radius in pixels (at most one quarter of the outer arc)
  const outerArcPx = (86 * size * Math.PI) / 180;
  const r = Math.max(0.5, Math.min(3.5, outerArcPx / 4));

  // Angular rounding equivalent on outer (R=86) and inner (R=64) radii
  const cOut = (r / 86) * (180 / Math.PI);
  const cIn = (r / 64) * (180 / Math.PI);

  const startOut = start + cOut;
  const endOut = end - cOut;
  const startIn = start + cIn;
  const endIn = end - cIn;

  // If angular span is large enough for smooth corners
  if (endOut > startOut && endIn > startIn) {
    return [
      `M ${point(86, startOut)}`,
      `A 86 86 0 ${large} 1 ${point(86, endOut)}`,
      `Q ${point(86, end)} ${point(86 - r, end)}`,
      `L ${point(64 + r, end)}`,
      `Q ${point(64, end)} ${point(64, endIn)}`,
      `A 64 64 0 ${large} 0 ${point(64, startIn)}`,
      `Q ${point(64, start)} ${point(64 + r, start)}`,
      `L ${point(86 - r, start)}`,
      `Q ${point(86, start)} ${point(86, startOut)}`,
      "Z",
    ].join(" ");
  }

  // Fallback for ultra-small arcs: strict ring sector without self-intersections
  return [
    `M ${point(86, start)}`,
    `A 86 86 0 ${large} 1 ${point(86, end)}`,
    `L ${point(64, end)}`,
    `A 64 64 0 ${large} 0 ${point(64, start)}`,
    "Z",
  ].join(" ");
}
