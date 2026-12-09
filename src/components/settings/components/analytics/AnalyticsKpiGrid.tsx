import { memo } from "react";
import { Activity, Clock, Film, Scaling } from "lucide-react";
import { useCountUpProgress } from "../../../common/useCountUpValue";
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
  animateKey = "default",
}: {
  summary: AnalyticsSummary;
  locale: string;
  labels: AnalyticsKpiLabels;
  animateKey?: string;
}) {
  const progress = useCountUpProgress(animateKey, 560);
  const topBackend = summary.upscale_backends[0]?.key;

  const cards = [
    {
      id: "time",
      icon: <Clock size={15} aria-hidden="true" />,
      title: labels.totalTime,
      value: formatAnalyticsDuration(Math.round(summary.total_playback_sec * progress), locale),
      sub: `${labels.videoLabel}: ${formatAnalyticsDuration(Math.round(summary.total_watch_sec * progress), locale)} · ${labels.audioLabel}: ${formatAnalyticsDuration(Math.round(summary.total_listen_sec * progress), locale)}`,
    },
    {
      id: "files",
      icon: <Film size={15} aria-hidden="true" />,
      title: labels.filesTitle,
      value: `${formatAnalyticsNumber(Math.round(summary.files_opened * progress), locale)} / ${formatAnalyticsNumber(Math.round(summary.files_completed * progress), locale)}`,
      sub: `${labels.completedWord}: ${Math.round(summary.completion_rate_pct * progress)}% · ${labels.avgSpeed}: ${(summary.average_speed * progress).toFixed(2)}x`,
    },
    {
      id: "upscale",
      icon: <Scaling size={15} aria-hidden="true" />,
      title: labels.upscaleTitle,
      value: formatAnalyticsDuration(Math.round(summary.upscale_watch_sec * progress), locale),
      sub: topBackend
        ? `${Math.round(summary.upscale_share_pct * progress)}% ${labels.ofVideoWord} · ${topBackend}`
        : `${Math.round(summary.upscale_share_pct * progress)}% ${labels.ofVideoWord}`,
    },
    {
      id: "engine",
      icon: <Activity size={15} aria-hidden="true" />,
      title: labels.hardwareTitle,
      value: formatAnalyticsNumber(Math.round(summary.launches * progress), locale),
      sub: `${labels.gpuDecodeWord}: ${Math.round(summary.hwdec_share_pct * progress)}% · ${labels.dropsWord}: ${formatAnalyticsNumber(Math.round(summary.total_dropped_frames * progress), locale)}`,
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
