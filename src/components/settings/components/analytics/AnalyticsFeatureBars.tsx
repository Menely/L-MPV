import { memo, type CSSProperties } from "react";
import { ANALYTICS_CHART_COLORS } from "../../lib/analyticsPalette";
import { formatAnalyticsDuration, type AnalyticsSummary } from "../../lib/analytics";

export interface AnalyticsFeaturesLabels {
  title: string;
  gpuVsCpu: string;
  gpuShort: string;
  cpuShort: string;
  aiUpscale: string;
  subtitles: string;
  lmpvTheme: string;
  liquidGlass: string;
  ofTotal: string;
}

export const AnalyticsFeatureBars = memo(function AnalyticsFeatureBars({
  summary,
  locale,
  labels,
  animateKey = "default",
}: {
  summary: AnalyticsSummary;
  locale: string;
  labels: AnalyticsFeaturesLabels;
  animateKey?: string;
}) {
  const decTotal = summary.hwdec_sec + summary.swdec_sec;
  const gpuPct = decTotal > 0 ? (summary.hwdec_sec / decTotal) * 100 : 0;
  const subPct =
    summary.total_watch_sec > 0
      ? Math.min(100, (summary.subtitles_watch_sec / summary.total_watch_sec) * 100)
      : 0;
  const lmpvSec = Math.max(
    0,
    summary.lmpv_theme_sec ?? summary.total_playback_sec - summary.liquid_glass_sec,
  );
  const lmpvPct =
    summary.total_playback_sec > 0
      ? Math.min(100, (lmpvSec / summary.total_playback_sec) * 100)
      : 0;
  const glassPct =
    summary.total_playback_sec > 0
      ? Math.min(100, (summary.liquid_glass_sec / summary.total_playback_sec) * 100)
      : 0;

  const bars = [
    {
      id: "hwdec",
      title: labels.gpuVsCpu,
      right:
        decTotal > 0
          ? `${labels.gpuShort} ${Math.round(gpuPct)}% · ${labels.cpuShort} ${Math.round(100 - gpuPct)}%`
          : "—",
      pct: gpuPct,
      color: ANALYTICS_CHART_COLORS.featureGpu,
    },
    {
      id: "ai",
      title: labels.aiUpscale,
      right: `${formatAnalyticsDuration(summary.upscale_watch_sec, locale)} (${Math.round(summary.upscale_share_pct)}%)`,
      pct: summary.upscale_share_pct,
      color: ANALYTICS_CHART_COLORS.featureUpscale,
    },
    {
      id: "subs",
      title: labels.subtitles,
      right: `${formatAnalyticsDuration(summary.subtitles_watch_sec, locale)} (${Math.round(subPct)}%)`,
      pct: subPct,
      color: ANALYTICS_CHART_COLORS.featureSubtitles,
    },
    {
      id: "lmpv",
      title: labels.lmpvTheme,
      right: `${formatAnalyticsDuration(lmpvSec, locale)} (${Math.round(lmpvPct)}%)`,
      pct: lmpvPct,
      color: ANALYTICS_CHART_COLORS.featureLmpvTheme,
    },
    {
      id: "glass",
      title: labels.liquidGlass,
      right: `${formatAnalyticsDuration(summary.liquid_glass_sec, locale)} (${Math.round(glassPct)}%)`,
      pct: glassPct,
      color: ANALYTICS_CHART_COLORS.featureLiquidGlass,
    },
  ];

  return (
    <div className="system-analytics-panel">
      <div className="system-analytics-panel__head">
        <h4>{labels.title}</h4>
      </div>

      <div key={animateKey} className="system-analytics-feature-list">
        {bars.map((bar, idx) => (
          <div key={bar.id} className="system-analytics-feature-row">
            <div className="system-analytics-feature-row__meta">
              <span>{bar.title}</span>
              <strong>{bar.right}</strong>
            </div>
            <div className="system-analytics-feature-track">
              <div
                className="system-analytics-feature-fill system-analytics-feature-fill--animate"
                style={
                  {
                    width: `${Math.min(100, Math.max(0, bar.pct))}%`,
                    minWidth: bar.pct > 0 ? "6px" : undefined,
                    background: bar.color,
                    "--row-idx": idx,
                  } as CSSProperties
                }
              />
            </div>
          </div>
        ))}
      </div>

      {summary.upscale_backends.length > 0 && (
        <div className="system-analytics-backends">
          {summary.upscale_backends.map((b) => (
            <span key={b.key} className="system-settings__badge system-settings__badge--accent">
              {b.key}: {formatAnalyticsDuration(b.seconds, locale)} ({Math.round(b.share_pct)}%)
            </span>
          ))}
        </div>
      )}
    </div>
  );
});
