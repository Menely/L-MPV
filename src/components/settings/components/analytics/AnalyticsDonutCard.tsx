import { memo, useMemo, useState } from "react";
import { CacheUsageRing, type CacheSlice } from "../CacheUsageRing";
import { useCountUpValue } from "../../../motion/useCountUpValue";
import {
  formatAnalyticsDuration,
  mergeBreakdownRows,
  type AnalyticsBreakdownRow,
} from "../../lib/analytics";

const RING_PALETTE = [
  "var(--accent)",
  "#34d399",
  "#a78bfa",
  "#38bdf8",
  "#f472b6",
  "#fbbf24",
  "#fb7185",
  "#94a3b8",
];

/**
 * Compact card with an interactive donut chart (reusing `CacheUsageRing`)
 * and distribution legend for the "System" tab.
 */
export const AnalyticsDonutCard = memo(function AnalyticsDonutCard({
  title,
  emptyLabel,
  totalLabel,
  rows,
  locale,
  labelMapper,
  animateKey = "default",
}: {
  title: string;
  emptyLabel: string;
  totalLabel: string;
  rows: AnalyticsBreakdownRow[];
  locale: string;
  labelMapper?: (key: string) => string;
  animateKey?: string;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const { positive, totalSec, slices } = useMemo(() => {
    const { merged, totalSec: total } = mergeBreakdownRows(rows, labelMapper);
    const ringSlices: CacheSlice[] = merged.map((row, idx) => ({
      id: row.key,
      bytes: row.seconds,
      color: RING_PALETTE[idx % RING_PALETTE.length],
      name: row.key,
      formattedSize: formatAnalyticsDuration(row.seconds, locale),
    }));
    return { positive: merged, totalSec: total, slices: ringSlices };
  }, [rows, locale, labelMapper]);
  const animatedTotalSec = useCountUpValue(totalSec, {
    durationMs: 540,
    resetKey: animateKey,
  });

  return (
    <div className="system-analytics-panel">
      <div className="system-analytics-panel__head">
        <h4>{title}</h4>
      </div>

      {slices.length === 0 ? (
        <div className="system-analytics-empty">{emptyLabel}</div>
      ) : (
        <div className="system-analytics-donut-wrap">
          <CacheUsageRing
            slices={slices}
            total={totalSec}
            label={totalLabel}
            value={formatAnalyticsDuration(animatedTotalSec, locale)}
            hoveredId={hoveredKey}
            onHoverSlice={setHoveredKey}
            animateKey={animateKey}
          />

          <ul className="system-analytics-donut-list" onMouseLeave={() => setHoveredKey(null)}>
            {positive.map((row, idx) => {
              const color = RING_PALETTE[idx % RING_PALETTE.length];
              return (
                <li
                  key={row.key}
                  className={hoveredKey === row.key ? "is-hovered" : ""}
                  onMouseEnter={() => setHoveredKey(row.key)}
                >
                  <span className="system-analytics-donut-list__name">
                    <i style={{ background: color }} />
                    <span>{row.key}</span>
                  </span>
                  <span className="system-analytics-donut-list__val">
                    <span className="system-analytics-donut-list__time">
                      {formatAnalyticsDuration(row.seconds, locale)}
                    </span>
                    <em className="system-analytics-donut-list__pct">
                      {Math.round(row.share_pct)}%
                    </em>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
});
