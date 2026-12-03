import { memo } from "react";
import { Activity, Clock, Film, Sparkles } from "lucide-react";
import {
  formatAnalyticsDuration,
  formatAnalyticsNumber,
  type AnalyticsSummary,
} from "../../lib/analytics";

export interface AnalyticsKpiLabels {
  totalTime: string;
  videoLabel: string;
  audioLabel: string;
  filesTitle: string;
  completedWord: string;
  avgSpeed: string;
  upscaleTitle: string;
  ofVideoWord: string;
  hardwareTitle: string;
  launchesWord: string;
  gpuDecodeWord: string;
  dropsWord: string;
}

export const AnalyticsKpiGrid = memo(function AnalyticsKpiGrid({
  summary,
  locale,
  labels,
}: {
  summary: AnalyticsSummary;
  locale: string;
  labels: AnalyticsKpiLabels;
}) {
  const topBackend = summary.upscale_backends[0]?.key;

  const cards = [
    {
      id: "time",
      icon: <Clock size={15} aria-hidden="true" />,
      title: labels.totalTime,
      value: formatAnalyticsDuration(summary.total_playback_sec, locale),
      sub: `${labels.videoLabel}: ${formatAnalyticsDuration(summary.total_watch_sec, locale)} · ${labels.audioLabel}: ${formatAnalyticsDuration(summary.total_listen_sec, locale)}`,
    },
    {
      id: "files",
      icon: <Film size={15} aria-hidden="true" />,
      title: labels.filesTitle,
      value: `${formatAnalyticsNumber(summary.files_opened, locale)} / ${formatAnalyticsNumber(summary.files_completed, locale)}`,
      sub: `${labels.completedWord}: ${Math.round(summary.completion_rate_pct)}% · ${labels.avgSpeed}: ${summary.average_speed.toFixed(2)}x`,
    },
    {
      id: "upscale",
      icon: <Sparkles size={15} aria-hidden="true" />,
      title: labels.upscaleTitle,
      value: formatAnalyticsDuration(summary.upscale_watch_sec, locale),
      sub: topBackend
        ? `${Math.round(summary.upscale_share_pct)}% ${labels.ofVideoWord} · ${topBackend}`
        : `${Math.round(summary.upscale_share_pct)}% ${labels.ofVideoWord}`,
    },
    {
      id: "engine",
      icon: <Activity size={15} aria-hidden="true" />,
      title: labels.hardwareTitle,
      value: formatAnalyticsNumber(summary.launches, locale),
      sub: `${labels.gpuDecodeWord}: ${Math.round(summary.hwdec_share_pct)}% · ${labels.dropsWord}: ${formatAnalyticsNumber(summary.total_dropped_frames, locale)}`,
    },
  ];

  return (
    <div className="system-analytics-kpis">
      {cards.map((card) => (
        <div key={card.id} className="system-analytics-kpi">
          <div className="system-analytics-kpi__head">
            <span className="system-analytics-kpi__icon">{card.icon}</span>
            <span className="system-analytics-kpi__title">{card.title}</span>
          </div>
          <strong className="system-analytics-kpi__value">{card.value}</strong>
          <span className="system-analytics-kpi__sub">{card.sub}</span>
        </div>
      ))}
    </div>
  );
});
