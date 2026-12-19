/**
 * Fixed chart palette for Analytics diagrams and PNG export, aligned with
 * the Cache donut palette so data visualizations retain consistent colors
 * regardless of the active player accent color.
 */
export const ANALYTICS_SERIES_PALETTE = [
  "#f97316",
  "#10b981",
  "#a855f7",
  "#06b6d4",
  "#ec4899",
  "#eab308",
  "#f43f5e",
  "#3b82f6",
  "#94a3b8",
] as const;

export const ANALYTICS_CHART_COLORS = {
  video: "#3b82f6",
  videoRgb: "59, 130, 246",
  audio: "#10b981",
  audioRgb: "16, 185, 129",
  upscale: "#a855f7",
  upscaleDot: "#e9d5ff",
  hourlyLine: "#06b6d4",
  hourlyRgb: "6, 182, 212",
  hourlyDot: "#22d3ee",
  featureGpu: "#f97316",
  featureUpscale: "#a855f7",
  featureSubtitles: "#10b981",
  featureLmpvTheme: "#eab308",
  featureLiquidGlass: "#06b6d4",
  formatsShare: "#3b82f6",
} as const;
