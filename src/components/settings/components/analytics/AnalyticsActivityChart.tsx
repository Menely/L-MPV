import { memo, useId, useMemo, useState, type CSSProperties } from "react";
import { ANALYTICS_CHART_COLORS } from "../../lib/analyticsPalette";
import {
  formatAnalyticsDuration,
  formatShortDate,
  type DailyActivityPoint,
} from "../../lib/analytics";

export interface AnalyticsChartsLabels {
  dailyTitle: string;
  hourlyTitle: string;
  videoLabel: string;
  audioLabel: string;
  upscaleLabel: string;
  peakLabel: string;
  noActivityYet: string;
}

export const AnalyticsActivityChart = memo(function AnalyticsActivityChart({
  daily,
  hourly,
  locale,
  labels,
  animateKey = "default",
}: {
  daily: DailyActivityPoint[];
  hourly: number[];
  locale: string;
  labels: AnalyticsChartsLabels;
  animateKey?: string;
}) {
  const [hoverDayIdx, setHoverDayIdx] = useState<number | null>(null);
  const [hoverHour, setHoverHour] = useState<number | null>(null);
  const areaGradId = useId().replace(/:/g, "");

  const maxDailySec = useMemo(
    () =>
      Math.max(
        60,
        ...daily.map((d) => d.video_sec + d.audio_sec),
      ),
    [daily],
  );

  const normalizedHours = useMemo(() => {
    const arr = Array.from({ length: 24 }, (_, i) => Math.max(0, hourly[i] ?? 0));
    const maxVal = Math.max(60, ...arr);
    let peakHour = 0;
    for (let i = 1; i < 24; i++) {
      if (arr[i] > arr[peakHour]) peakHour = i;
    }
    return { arr, maxVal, peakHour, hasAny: arr.some((v) => v > 0) };
  }, [hourly]);

  const activeDay = hoverDayIdx !== null ? daily[hoverDayIdx] : daily[daily.length - 1];
  const labelStride = daily.length > 16 ? 5 : daily.length > 10 ? 3 : 1;

  // Build coordinates for the smooth 24-hour activity curve
  const hourlySvg = useMemo(() => {
    const w = 320;
    const h = 112;
    const padX = 8;
    const padTop = 10;
    const padBot = 8;
    const plotW = w - padX * 2;
    const plotH = h - padTop - padBot;

    const pts = normalizedHours.arr.map((val, i) => {
      const x = padX + (i / 23) * plotW;
      const y = padTop + plotH - (val / normalizedHours.maxVal) * plotH;
      return { x, y, val, hour: i };
    });

    const linePath = pts
      .map((p, idx) => {
        if (idx === 0) return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        const prev = pts[idx - 1];
        const cp = (p.x - prev.x) * 0.45;
        return `C ${(prev.x + cp).toFixed(1)} ${prev.y.toFixed(1)}, ${(p.x - cp).toFixed(1)} ${p.y.toFixed(1)}, ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      })
      .join(" ");
    const midY = padTop + plotH * 0.5;
    const areaPath = `${linePath} L ${pts[23].x.toFixed(1)} ${(h - padBot).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(h - padBot).toFixed(1)} Z`;

    return { w, h, padBot, midY, pts, linePath, areaPath };
  }, [normalizedHours]);

  const activeHourIdx = hoverHour ?? normalizedHours.peakHour;
  const activeHourVal = normalizedHours.arr[activeHourIdx] ?? 0;

  return (
    <div className="system-analytics-charts-grid">
      {/* 1. Daily activity chart */}
      <div className="system-analytics-panel">
        <div className="system-analytics-panel__head">
          <h4>{labels.dailyTitle}</h4>
          {activeDay && (
            <span className="system-analytics-panel__hint">
              {formatShortDate(activeDay.date, locale)} ·{" "}
              {formatAnalyticsDuration(activeDay.video_sec + activeDay.audio_sec, locale)}
            </span>
          )}
        </div>

        <div
          key={animateKey}
          className="system-analytics-bars"
          onMouseLeave={() => setHoverDayIdx(null)}
          role="img"
          aria-label={labels.dailyTitle}
        >
          {daily.map((point, idx) => {
            const total = point.video_sec + point.audio_sec;
            const totalPct = Math.min(100, (total / maxDailySec) * 100);
            const videoPct = total > 0 ? (point.video_sec / total) * totalPct : 0;
            const audioPct = total > 0 ? (point.audio_sec / total) * totalPct : 0;
            const hasUpscale = point.upscale_sec > 0;
            const isHovered = hoverDayIdx === idx;
            const rightMargin = Math.max(2, Math.floor(labelStride * 0.7));
      const isLast = idx === daily.length - 1;
      const isZero = idx === 0;
      const showDate =
        isLast ||
        isZero ||
        (idx % labelStride === 0 && daily.length - 1 - idx >= rightMargin);

            return (
              <div
                key={point.date}
                className={`system-analytics-bar-col${isHovered ? " is-hovered" : ""}`}
                onMouseEnter={() => setHoverDayIdx(idx)}
              >
                <div className="system-analytics-bar-track">
                  {total > 0 && (
                    <div
                      className="system-analytics-bar-stack"
                      style={
                        {
                          height: `${Math.max(4, totalPct)}%`,
                          "--bar-idx": idx,
                        } as CSSProperties
                      }
                    >
                      {audioPct > 0 && (
                        <div
                          className="system-analytics-bar-audio"
                          style={{ height: `${(audioPct / totalPct) * 100}%` }}
                        />
                      )}
                      {videoPct > 0 && (
                        <div
                          className="system-analytics-bar-video"
                          style={{ height: `${(videoPct / totalPct) * 100}%` }}
                        />
                      )}
                      {hasUpscale && <span className="system-analytics-bar-ai-dot" />}
                    </div>
                  )}
                </div>
                <span className="system-analytics-bar-label">
                  {showDate ? formatShortDate(point.date, locale) : ""}
                </span>
              </div>
            );
          })}
        </div>

        <div className="system-analytics-legend">
          <span>
            <i style={{ background: ANALYTICS_CHART_COLORS.video }} />
            {labels.videoLabel}
          </span>
          <span>
            <i style={{ background: ANALYTICS_CHART_COLORS.audio }} />
            {labels.audioLabel}
          </span>
          <span>
            <i style={{ background: ANALYTICS_CHART_COLORS.upscale }} />
            {labels.upscaleLabel}
          </span>
        </div>
      </div>

      {/* 2. Hourly rhythm chart (00-23) */}
      <div className="system-analytics-panel">
        <div className="system-analytics-panel__head">
          <h4>{labels.hourlyTitle}</h4>
          <span className="system-analytics-panel__hint">
            {normalizedHours.hasAny
              ? `${hoverHour === null ? `${labels.peakLabel} ` : ""}${String(activeHourIdx).padStart(2, "0")}:00 · ${formatAnalyticsDuration(activeHourVal, locale)}`
              : labels.noActivityYet}
          </span>
        </div>

        <div
          className="system-analytics-hourly"
          onMouseLeave={() => setHoverHour(null)}
        >
          <svg
            key={animateKey}
            viewBox={`0 0 ${hourlySvg.w} ${hourlySvg.h}`}
            className="system-analytics-hourly__svg"
            preserveAspectRatio="none"
            role="img"
            aria-label={labels.hourlyTitle}
          >
            <defs>
              <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={ANALYTICS_CHART_COLORS.hourlyLine} stopOpacity="0.42" />
                <stop offset="100%" stopColor={ANALYTICS_CHART_COLORS.hourlyLine} stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <line
              x1="8"
              y1={hourlySvg.midY}
              x2={hourlySvg.w - 8}
              y2={hourlySvg.midY}
              stroke="var(--border-subtle)"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <line
              x1="8"
              y1={hourlySvg.h - hourlySvg.padBot}
              x2={hourlySvg.w - 8}
              y2={hourlySvg.h - hourlySvg.padBot}
              stroke="var(--border)"
              strokeWidth="1"
            />
            <path d={hourlySvg.areaPath} fill={`url(#${areaGradId})`} className="system-analytics-hourly__area" />
            <path
              d={hourlySvg.linePath}
              pathLength={1000}
              fill="none"
              stroke={ANALYTICS_CHART_COLORS.hourlyLine}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="system-analytics-hourly__line"
            />
            {hourlySvg.pts.map((pt) => {
              const active = pt.hour === activeHourIdx && normalizedHours.hasAny;
              return (
                <g key={pt.hour}>
                  {active && (
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r="4.2"
                      fill={ANALYTICS_CHART_COLORS.hourlyDot}
                      stroke="var(--surface-card)"
                      strokeWidth="1.5"
                      className="system-analytics-hourly__dot"
                    />
                  )}
                  <rect
                    x={pt.x - 6.5}
                    y="0"
                    width="13"
                    height={hourlySvg.h}
                    fill="transparent"
                    style={{ cursor: "pointer" }}
                    onMouseEnter={() => setHoverHour(pt.hour)}
                  />
                </g>
              );
            })}
          </svg>
          <div className="system-analytics-hourly__axis">
            <span>00:00</span>
            <span>06:00</span>
            <span>12:00</span>
            <span>18:00</span>
            <span>23:00</span>
          </div>
        </div>
      </div>
    </div>
  );
});
