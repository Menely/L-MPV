import { invoke } from "@tauri-apps/api/core";
import { getSavedControlBarStyle } from "../../../theme/controlBarStyle";
import { APP_PLAY_ICON_PATHS } from "../../player/controls/AppPlayIcon";
import { cacheRingSegments, roundedCacheArc } from "./cacheRingGeometry";
import {
  APP_ICON_GRADIENT_COORDS,
  APP_ICON_PATH_D,
  APP_ICON_STORAGE_KEY,
  DEFAULT_APP_ICON_VARIANT,
  getAppIconPreset,
  type AppIconVariantId,
} from "../../../theme/appIcons";
import { saveBinaryWithDialog } from "../../../utils/saveDialogExport";
import { ANALYTICS_CHART_COLORS, ANALYTICS_SERIES_PALETTE } from "./analyticsPalette";
import {
  formatAnalyticsDuration,
  formatAnalyticsNumber,
  formatLanguageLabel,
  formatShortDate,
  formatVideoCodecLabel,
  mergeBreakdownRows,
  type AnalyticsBreakdownRow,
  type AnalyticsSummary,
  type MediaConsumptionItem,
} from "./analytics";
import { formatLastOpenedShort, sortMediaByTab } from "./analyticsMedia";

export interface AnalyticsPngLabels {
  reportSubtitle: string;
  generatedAt: string;
  saveDialogTitle: string;
  saveDialogFilter: string;
  kpiTotalTime: string;
  videoLabel: string;
  audioLabel: string;
  unknownLabel: string;
  kpiFiles: string;
  completedWord: string;
  avgSpeed: string;
  kpiUpscale: string;
  ofVideoWord: string;
  kpiEngine: string;
  launchesWord: string;
  gpuDecodeWord: string;
  dropsWord: string;
  dailyTitle: string;
  hourlyTitle: string;
  upscaleLabel: string;
  peakLabel: string;
  resolutionsTitle: string;
  codecsTitle: string;
  languagesTitle: string;
  audioLangTitle: string;
  subLangTitle: string;
  audioCodecsLabel: string;
  totalLabel: string;
  featuresTitle: string;
  gpuVsCpu: string;
  gpuShort: string;
  cpuShort: string;
  subtitlesLabel: string;
  lmpvThemeLabel: string;
  liquidGlassLabel: string;
  formatsTitle: string;
  colFormat: string;
  colOpened: string;
  colTime: string;
  colShare: string;
  topMediaTitle: string;
  recentMediaTitle: string;
  colFile: string;
  colPlays: string;
  emptyTable: string;
  statusActive: string;
  statusPaused: string;
}

interface CanvasTheme {
  isLight: boolean;
  isCapsule: boolean;
  bgPage: string;
  bgCard: string;
  bgCardAlt: string;
  bgTrack: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentRgb: string;
  palette: string[];
}

const CARD_WIDTH = 1560;
const PAD_X = 36;
const CONTENT_W = CARD_WIDTH - PAD_X * 2;
const GAP = 16;
const FONT_SANS =
  '"Inter", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
const FONT_BRAND = '"Permanent Marker", cursive, sans-serif';

/** Loads document fonts before Canvas drawing (especially the signature `Permanent Marker`). */
async function ensureCanvasFonts(): Promise<void> {
  try {
    await Promise.allSettled([
      document.fonts.load(`400 30px ${FONT_BRAND}`, "L-MPV"),
      document.fonts.load(`700 26px ${FONT_SANS}`),
      document.fonts.load(`600 14px ${FONT_SANS}`),
    ]);
    await document.fonts.ready;
  } catch {
    // Ignore font preload failures and fall back to available fonts
  }
}

/** Reads the current player theme, palette, and card colors from CSS variables. */
function resolveCanvasTheme(): CanvasTheme {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const accent = cs.getPropertyValue("--accent").trim() || "#f3a683";
  const accentRgb = cs.getPropertyValue("--accent-rgb").trim() || "243, 166, 131";
  const isLight = root.getAttribute("data-theme") === "light";
  const isCapsule = getSavedControlBarStyle() === "capsule";

  return {
    isLight,
    isCapsule,
    bgPage: isLight ? "#eef2f7" : "#0e1218",
    bgCard: isLight ? "rgba(255, 255, 255, 0.90)" : "rgba(22, 28, 36, 0.86)",
    bgCardAlt: isLight ? "#f4f7fb" : "#1e2632",
    bgTrack: isLight ? "rgba(15, 23, 42, 0.09)" : "rgba(255, 255, 255, 0.09)",
    border: isLight ? "rgba(15, 23, 42, 0.11)" : "rgba(255, 255, 255, 0.09)",
    borderStrong: isLight ? "rgba(15, 23, 42, 0.17)" : "rgba(255, 255, 255, 0.15)",
    textPrimary: isLight ? "#0f172a" : "#f8fafc",
    textSecondary: isLight ? "#475569" : "#a8b5c8",
    textMuted: isLight ? "#64748b" : "#78879c",
    accent,
    accentRgb,
    palette: [...ANALYTICS_SERIES_PALETTE],
  };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/** Renders a card per player standards with soft depth and crisp border. */
function drawCardShell(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 14,
) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = theme.bgCard;
  ctx.fill();
  ctx.strokeStyle = theme.borderStrong;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

function drawLogoPatternBackground(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  width: number,
  height: number,
) {
  const targetStep = 38;
  const cols = Math.max(1, Math.round(width / targetStep));
  const rows = Math.max(1, Math.round(height / targetStep));
  const stepX = width / cols;
  const stepY = height / rows;
  const iconSize = 20;
  const scale = iconSize / 24;
  const compiled = APP_PLAY_ICON_PATHS.map((item) => ({
    path: new Path2D(item.d),
    rule: (item.fillRule ?? "nonzero") as CanvasFillRule,
  }));

  ctx.save();
  ctx.fillStyle = theme.accent;
  ctx.globalAlpha = theme.isLight ? 0.08 : 0.075;
  for (let r = 0; r < rows; r++) {
    const gy = stepY * (r + 0.5);
    const shift = r % 2 === 1 ? stepX * 0.5 : 0;
    for (let c = -1; c <= cols; c++) {
      const gx = stepX * (c + 0.5) + shift;
      ctx.save();
      ctx.translate(gx, gy);
      ctx.scale(scale, scale);
      ctx.translate(-12, -11);
      for (const pathItem of compiled) {
        ctx.fill(pathItem.path, pathItem.rule);
      }
      ctx.restore();
    }
  }
  ctx.restore();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW <= 14) return "";
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const slice = `${text.slice(0, mid)}…`;
    if (ctx.measureText(slice).width <= maxW) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : "…";
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  x: number,
  y: number,
  text: string,
  accented = false,
): number {
  ctx.save();
  ctx.font = `650 11px ${FONT_SANS}`;
  const textW = ctx.measureText(text).width;
  const w = Math.ceil(textW + 16);
  const h = 22;
  roundRectPath(ctx, x, y, w, h, 7);
  ctx.fillStyle = accented ? `rgba(${theme.accentRgb}, 0.16)` : theme.bgCardAlt;
  ctx.fill();
  ctx.strokeStyle = accented ? `rgba(${theme.accentRgb}, 0.42)` : theme.borderStrong;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = accented ? theme.accent : theme.textSecondary;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 8, y + h / 2 + 0.5);
  ctx.restore();
  return w;
}

function formatDateTimeStamp(unixSec: number | null, locale: string): string {
  const dt = unixSec ? new Date(unixSec * 1000) : new Date();
  return dt.toLocaleString(locale === "ru" ? "ru-RU" : "en-US", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Renders the original L-MPV vector logo in the app's active colorway. */
function drawPlayerLogo(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  targetH: number,
) {
  const rawVariant = (
    localStorage.getItem(APP_ICON_STORAGE_KEY) || DEFAULT_APP_ICON_VARIANT
  ) as AppIconVariantId;
  const preset = getAppIconPreset(rawVariant);
  const vbW = 603.87;
  const vbH = 546.58;
  const scale = targetH / vbH;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  if (preset.solidColor) {
    ctx.fillStyle = preset.solidColor;
  } else {
    const grad = ctx.createLinearGradient(
      Number(APP_ICON_GRADIENT_COORDS.x1),
      Number(APP_ICON_GRADIENT_COORDS.y1),
      Number(APP_ICON_GRADIENT_COORDS.x2),
      Number(APP_ICON_GRADIENT_COORDS.y2),
    );
    for (const stop of preset.stops ?? []) {
      grad.addColorStop(Number(stop.offset), stop.color);
    }
    ctx.fillStyle = grad;
  }
  ctx.fill(new Path2D(APP_ICON_PATH_D));
  ctx.restore();

  return Math.ceil(vbW * scale);
}

/** Draws the report header with app logo, Permanent Marker `L-MPV` brand, and date. */
function drawHeader(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  summary: AnalyticsSummary,
  locale: string,
  labels: AnalyticsPngLabels,
  y: number,
): number {
  const logoW = drawPlayerLogo(ctx, PAD_X, y + 4, 46);
  const textX = PAD_X + logoW + 16;

  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `400 28px ${FONT_BRAND}`;

  const cy = y + 26;
  ctx.fillStyle = theme.textPrimary;
  ctx.fillText("L", textX, cy);
  const wL = ctx.measureText("L").width;

  ctx.fillStyle = theme.accent;
  ctx.fillText("-", textX + wL, cy);
  const wHyphen = ctx.measureText("-").width;

  ctx.fillStyle = theme.textPrimary;
  ctx.fillText("MPV", textX + wL + wHyphen, cy);
  const wBrand = wL + wHyphen + ctx.measureText("MPV").width;

  // Divider and section title
  const divX = textX + wBrand + 16;
  ctx.fillStyle = theme.borderStrong;
  ctx.fillRect(divX, cy - 12, 1.5, 24);

  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 20px ${FONT_SANS}`;
  ctx.fillText(labels.reportSubtitle, divX + 16, cy);
  const wTitle = ctx.measureText(labels.reportSubtitle).width;

  const subText = `${labels.dailyTitle} · ${labels.generatedAt}: ${formatDateTimeStamp(null, locale)}`;
  ctx.fillStyle = theme.textSecondary;
  ctx.font = `500 13px ${FONT_SANS}`;
  ctx.fillText(`·  ${subText}`, divX + 16 + wTitle + 10, cy + 1);

  // Right status badge
  const firstStr = summary.first_recorded_at
    ? formatDateTimeStamp(summary.first_recorded_at, locale)
    : formatDateTimeStamp(null, locale);
  const statusWord = summary.enabled ? labels.statusActive : labels.statusPaused;
  const pillText = `${statusWord} · ${firstStr}`;
  ctx.font = `650 11px ${FONT_SANS}`;
  const pillW = Math.ceil(ctx.measureText(pillText).width + 16);
  drawPill(ctx, theme, PAD_X + CONTENT_W - pillW, cy - 11, pillText, summary.enabled);
  ctx.restore();

  return y + 62;
}

function drawKpiRow(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  summary: AnalyticsSummary,
  locale: string,
  labels: AnalyticsPngLabels,
  y: number,
): number {
  const cardW = (CONTENT_W - GAP * 3) / 4;
  const cardH = 104;
  const topBackend = summary.upscale_backends[0]?.key;

  const cards = [
    {
      title: labels.kpiTotalTime,
      val: formatAnalyticsDuration(summary.total_playback_sec, locale),
      sub: `${labels.videoLabel}: ${formatAnalyticsDuration(summary.total_watch_sec, locale)} · ${labels.audioLabel}: ${formatAnalyticsDuration(summary.total_listen_sec, locale)}`,
    },
    {
      title: labels.kpiFiles,
      val: `${formatAnalyticsNumber(summary.files_opened, locale)} / ${formatAnalyticsNumber(summary.files_completed, locale)}`,
      sub: `${labels.completedWord}: ${Math.round(summary.completion_rate_pct)}% · ${labels.avgSpeed}: ${summary.average_speed.toFixed(2)}x`,
    },
    {
      title: labels.kpiUpscale,
      val: formatAnalyticsDuration(summary.upscale_watch_sec, locale),
      sub: topBackend
        ? `${Math.round(summary.upscale_share_pct)}% ${labels.ofVideoWord} · ${topBackend}`
        : `${Math.round(summary.upscale_share_pct)}% ${labels.ofVideoWord}`,
    },
    {
      title: labels.kpiEngine,
      val: formatAnalyticsNumber(summary.launches, locale),
      sub: `${labels.gpuDecodeWord}: ${Math.round(summary.hwdec_share_pct)}% · ${labels.dropsWord}: ${formatAnalyticsNumber(summary.total_dropped_frames, locale)}`,
    },
  ];

  cards.forEach((c, idx) => {
    const cx = PAD_X + idx * (cardW + GAP);
    drawCardShell(ctx, theme, cx, y, cardW, cardH, 14);
    ctx.save();
    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    ctx.fillStyle = theme.textSecondary;
    ctx.font = `650 13px ${FONT_SANS}`;
    ctx.fillText(fitText(ctx, c.title, cardW - 36), cx + 18, y + 15);

    ctx.fillStyle = theme.textPrimary;
    ctx.font = `700 26px ${FONT_SANS}`;
    ctx.fillText(fitText(ctx, c.val, cardW - 36), cx + 18, y + 39);

    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 12.5px ${FONT_SANS}`;
    ctx.fillText(fitText(ctx, c.sub, cardW - 36), cx + 18, y + 75);
    ctx.restore();
  });

  return y + cardH + GAP;
}

function drawDailyChartCard(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  summary: AnalyticsSummary,
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);
  const daily = summary.daily_series;
  const maxSec = Math.max(60, ...daily.map((d) => d.video_sec + d.audio_sec));
  const peakDay = daily.reduce(
    (best, cur) =>
      cur.video_sec + cur.audio_sec > best.video_sec + best.audio_sec ? cur : best,
    daily[0] ?? { date: "", video_sec: 0, audio_sec: 0, upscale_sec: 0, files_opened: 0, launches: 0 },
  );

  ctx.save();
  ctx.textBaseline = "top";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(labels.dailyTitle, x + 18, y + 16);

  const peakTotal = peakDay.video_sec + peakDay.audio_sec;
  const hint =
    peakTotal > 0
      ? `${formatShortDate(peakDay.date, locale)} · ${formatAnalyticsDuration(peakTotal, locale)}`
      : "—";
  ctx.fillStyle = theme.textSecondary;
  ctx.font = `650 12.5px ${FONT_SANS}`;
  ctx.textAlign = "right";
  ctx.fillText(hint, x + w - 18, y + 17);
  ctx.textAlign = "left";

  const plotX = x + 18;
  const plotY = y + 60;
  const plotW = w - 36;
  const plotH = h - 124;

  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(plotX, plotY + plotH * 0.5);
  ctx.lineTo(plotX + plotW, plotY + plotH * 0.5);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = theme.borderStrong;
  ctx.beginPath();
  ctx.moveTo(plotX, plotY + plotH);
  ctx.lineTo(plotX + plotW, plotY + plotH);
  ctx.stroke();

  const count = Math.max(1, daily.length);
  const colW = plotW / count;
  const barW = Math.min(26, Math.max(7, colW * 0.64));
  const stride = count > 16 ? 5 : count > 10 ? 3 : count > 5 ? 2 : 1;
  const rightMargin = Math.max(2, Math.floor(stride * 0.7));

  daily.forEach((d, idx) => {
    const cx = plotX + idx * colW + colW / 2;
    const total = d.video_sec + d.audio_sec;
    if (total > 0) {
      const barH = Math.max(7, (total / maxSec) * plotH);
      const videoH = (d.video_sec / total) * barH;
      const audioH = barH - videoH;
      const bx = cx - barW / 2;
      const by = plotY + plotH - barH;

      if (audioH > 0) {
        roundRectPath(ctx, bx, by, barW, audioH + 3, 4);
        const audioGrad = ctx.createLinearGradient(bx, by, bx, by + audioH + 3);
        audioGrad.addColorStop(0, ANALYTICS_CHART_COLORS.audio);
        audioGrad.addColorStop(1, `rgba(${ANALYTICS_CHART_COLORS.audioRgb}, 0.50)`);
        ctx.fillStyle = audioGrad;
        ctx.fill();
      }
      if (videoH > 0) {
        const vy = by + audioH;
        roundRectPath(ctx, bx, vy, barW, videoH, 5);
        const videoGrad = ctx.createLinearGradient(bx, vy, bx, vy + videoH);
        videoGrad.addColorStop(0, ANALYTICS_CHART_COLORS.video);
        videoGrad.addColorStop(1, `rgba(${ANALYTICS_CHART_COLORS.videoRgb}, 0.46)`);
        ctx.fillStyle = videoGrad;
        ctx.fill();
      }
      if (d.upscale_sec > 0) {
        const capH = Math.min(4, barH);
        ctx.save();
        roundRectPath(ctx, bx, by, barW, barH, 5);
        ctx.clip();
        ctx.fillStyle = ANALYTICS_CHART_COLORS.upscale;
        ctx.fillRect(bx, by, barW, capH);
        ctx.restore();
      }
      if (peakTotal > 0 && d.date === peakDay.date && total === peakTotal) {
        const peakTxt = formatAnalyticsDuration(total, locale);
        ctx.fillStyle = ANALYTICS_CHART_COLORS.video;
        ctx.font = `700 10.5px ${FONT_SANS}`;
        const tw = ctx.measureText(peakTxt).width;
        const clampedX = Math.max(plotX + tw / 2, Math.min(plotX + plotW - tw / 2, cx));
        ctx.textAlign = "center";
        ctx.fillText(peakTxt, clampedX, by - 14);
      }
    } else {
      roundRectPath(ctx, cx - barW * 0.38, plotY + plotH - 3, barW * 0.76, 3, 1.5);
      ctx.fillStyle = theme.borderStrong;
      ctx.fill();
    }

    const showLabel =
      idx === 0 || idx === count - 1 || (idx % stride === 0 && count - 1 - idx >= rightMargin);
    if (showLabel) {
      ctx.fillStyle = theme.textMuted;
      ctx.font = `500 11.5px ${FONT_SANS}`;
      ctx.textAlign = idx === 0 ? "left" : idx === count - 1 ? "right" : "center";
      const lx = idx === 0 ? plotX : idx === count - 1 ? plotX + plotW : cx;
      ctx.fillText(formatShortDate(d.date, locale), lx, plotY + plotH + 10);
    }
  });

  const legY = y + h - 28;
  const legendItems = [
    { color: ANALYTICS_CHART_COLORS.video, label: labels.videoLabel },
    { color: ANALYTICS_CHART_COLORS.audio, label: labels.audioLabel },
    { color: ANALYTICS_CHART_COLORS.upscale, label: labels.upscaleLabel },
  ];
  let lx = plotX;
  ctx.textAlign = "left";
  ctx.font = `600 12px ${FONT_SANS}`;
  for (const item of legendItems) {
    roundRectPath(ctx, lx, legY + 2, 10, 10, 3);
    ctx.fillStyle = item.color;
    ctx.fill();
    ctx.fillStyle = theme.textSecondary;
    ctx.fillText(item.label, lx + 15, legY);
    lx += 15 + ctx.measureText(item.label).width + 18;
  }
  ctx.restore();
}

function drawHourlyChartCard(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  summary: AnalyticsSummary,
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);
  const arr = Array.from({ length: 24 }, (_, i) => Math.max(0, summary.hourly_activity[i] ?? 0));
  const maxVal = Math.max(60, ...arr);
  let peakHour = 0;
  for (let i = 1; i < 24; i++) {
    if (arr[i] > arr[peakHour]) peakHour = i;
  }
  const hasAny = arr.some((v) => v > 0);

  ctx.save();
  ctx.textBaseline = "top";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(labels.hourlyTitle, x + 18, y + 16);

  const hint = hasAny
    ? `${labels.peakLabel} ${String(peakHour).padStart(2, "0")}:00 · ${formatAnalyticsDuration(arr[peakHour], locale)}`
    : labels.emptyTable;
  ctx.fillStyle = theme.textSecondary;
  ctx.font = `650 12.5px ${FONT_SANS}`;
  ctx.textAlign = "right";
  ctx.fillText(hint, x + w - 18, y + 17);
  ctx.textAlign = "left";

  const plotX = x + 20;
  const plotY = y + 54;
  const plotW = w - 40;
  const plotH = h - 104;

  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(plotX, plotY + plotH * 0.5);
  ctx.lineTo(plotX + plotW, plotY + plotH * 0.5);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = theme.borderStrong;
  ctx.beginPath();
  ctx.moveTo(plotX, plotY + plotH);
  ctx.lineTo(plotX + plotW, plotY + plotH);
  ctx.stroke();

  const pts = arr.map((val, i) => ({
    x: plotX + (i / 23) * plotW,
    y: plotY + plotH - (val / maxVal) * plotH,
  }));

  const traceSmooth = () => {
    ctx.beginPath();
    pts.forEach((p, idx) => {
      if (idx === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        const prev = pts[idx - 1];
        const cp = (p.x - prev.x) * 0.45;
        ctx.bezierCurveTo(prev.x + cp, prev.y, p.x - cp, p.y, p.x, p.y);
      }
    });
  };

  traceSmooth();
  ctx.lineTo(pts[23].x, plotY + plotH);
  ctx.lineTo(pts[0].x, plotY + plotH);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
  grad.addColorStop(0, `rgba(${ANALYTICS_CHART_COLORS.hourlyRgb}, 0.44)`);
  grad.addColorStop(1, `rgba(${ANALYTICS_CHART_COLORS.hourlyRgb}, 0.03)`);
  ctx.fillStyle = grad;
  ctx.fill();

  traceSmooth();
  ctx.strokeStyle = ANALYTICS_CHART_COLORS.hourlyLine;
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  ctx.stroke();

  if (hasAny) {
    const pk = pts[peakHour];
    ctx.beginPath();
    ctx.arc(pk.x, pk.y, 11, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${ANALYTICS_CHART_COLORS.hourlyRgb}, 0.22)`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(pk.x, pk.y, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = ANALYTICS_CHART_COLORS.hourlyDot;
    ctx.fill();
    ctx.strokeStyle = theme.bgCard;
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  const ticks = ["00:00", "06:00", "12:00", "18:00", "23:00"];
  ctx.fillStyle = theme.textMuted;
  ctx.font = `500 11.5px ${FONT_SANS}`;
  ticks.forEach((t, idx) => {
    const tx = plotX + (idx / (ticks.length - 1)) * plotW;
    ctx.textAlign = idx === 0 ? "left" : idx === ticks.length - 1 ? "right" : "center";
    ctx.fillText(t, tx, plotY + plotH + 12);
  });
  ctx.restore();
}

function drawFeaturesPanel(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  summary: AnalyticsSummary,
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);

  ctx.save();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(labels.featuresTitle, x + 18, y + 16);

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
      title: labels.gpuVsCpu,
      right:
        decTotal > 0
          ? `${labels.gpuShort} ${Math.round(gpuPct)}% · ${labels.cpuShort} ${Math.round(100 - gpuPct)}%`
          : "—",
      pct: gpuPct,
      color: ANALYTICS_CHART_COLORS.featureGpu,
    },
    {
      title: labels.upscaleLabel,
      right: `${formatAnalyticsDuration(summary.upscale_watch_sec, locale)} (${Math.round(summary.upscale_share_pct)}%)`,
      pct: summary.upscale_share_pct,
      color: ANALYTICS_CHART_COLORS.featureUpscale,
    },
    {
      title: labels.subtitlesLabel,
      right: `${formatAnalyticsDuration(summary.subtitles_watch_sec, locale)} (${Math.round(subPct)}%)`,
      pct: subPct,
      color: ANALYTICS_CHART_COLORS.featureSubtitles,
    },
    {
      title: labels.lmpvThemeLabel,
      right: `${formatAnalyticsDuration(lmpvSec, locale)} (${Math.round(lmpvPct)}%)`,
      pct: lmpvPct,
      color: ANALYTICS_CHART_COLORS.featureLmpvTheme,
    },
    {
      title: labels.liquidGlassLabel,
      right: `${formatAnalyticsDuration(summary.liquid_glass_sec, locale)} (${Math.round(glassPct)}%)`,
      pct: glassPct,
      color: ANALYTICS_CHART_COLORS.featureLiquidGlass,
    },
  ];

  const innerW = w - 36;
  bars.forEach((b, idx) => {
    const by = y + 46 + idx * 42;
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `600 12px ${FONT_SANS}`;
    ctx.textAlign = "left";
    ctx.fillText(b.title, x + 18, by);

    ctx.fillStyle = theme.textPrimary;
    ctx.font = `650 12px ${FONT_SANS}`;
    ctx.textAlign = "right";
    ctx.fillText(b.right, x + 18 + innerW, by);

    roundRectPath(ctx, x + 18, by + 19, innerW, 8, 999);
    ctx.fillStyle = theme.bgTrack;
    ctx.fill();

    if (b.pct > 0) {
      const fillW = Math.max(8, (Math.min(100, b.pct) / 100) * innerW);
      roundRectPath(ctx, x + 18, by + 19, fillW, 8, 999);
      ctx.fillStyle = b.color;
      ctx.fill();
    }
  });

  // Bottom row: AI backends and audio codecs as compact badges
  let px = x + 18;
  const py = y + h - 34;
  ctx.textAlign = "left";
  for (const b of summary.upscale_backends.slice(0, 2)) {
    const txt = `${b.key}: ${formatAnalyticsDuration(b.seconds, locale)}`;
    if (px + 130 > x + w - 18) break;
    px += drawPill(ctx, theme, px, py, txt, true) + 6;
  }
  for (const ac of summary.audio_codecs.slice(0, 3)) {
    const txt = `${ac.key} · ${formatAnalyticsDuration(ac.seconds, locale)}`;
    if (px + 100 > x + w - 18) break;
    px += drawPill(ctx, theme, px, py, txt, false) + 6;
  }
  ctx.restore();
}

/** Compact donut chart card (ring on top + dense legend below for short names). */
function drawCompactDonutCard(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  title: string,
  rows: AnalyticsBreakdownRow[],
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
  labelMapper?: (key: string) => string,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);
  const { merged, totalSec } = mergeBreakdownRows(rows, labelMapper);

  ctx.save();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(title, x + 18, y + 16);

  if (merged.length === 0) {
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 12.5px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.fillText(labels.emptyTable, x + w / 2, y + h / 2 - 6);
    ctx.restore();
    return;
  }

  const radius = 54;
  const cx = x + w / 2;
  const cy = y + 48 + radius + 8;

  if (theme.isCapsule) {
    const capsuleSegments = cacheRingSegments(merged.map((item) => item.seconds));
    if (capsuleSegments.length === 1) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = theme.palette[capsuleSegments[0].index % theme.palette.length];
      ctx.lineWidth = 17;
      ctx.stroke();
    } else {
      const ringScale = radius / 75;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-Math.PI / 2);
      ctx.scale(ringScale, ringScale);
      ctx.translate(-88, -88);
      for (const seg of capsuleSegments) {
        const arcPath = roundedCacheArc(seg.start, seg.size);
        if (!arcPath) continue;
        ctx.fillStyle = theme.palette[seg.index % theme.palette.length];
        ctx.fill(new Path2D(arcPath));
      }
      ctx.restore();
    }
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.strokeStyle = theme.bgTrack;
    ctx.lineWidth = 18;
    ctx.stroke();

    let startAngle = -Math.PI / 2;
    merged.forEach((item, idx) => {
      const frac = totalSec > 0 ? item.seconds / totalSec : 0;
      const sweep = frac * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, startAngle, startAngle + sweep);
      ctx.strokeStyle = theme.palette[idx % theme.palette.length];
      ctx.lineWidth = 18;
      ctx.stroke();
      startAngle += sweep;
    });
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = theme.textSecondary;
  ctx.font = `600 11.5px ${FONT_SANS}`;
  ctx.fillText(labels.totalLabel, cx, cy - 11);
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 16px ${FONT_SANS}`;
  ctx.fillText(formatAnalyticsDuration(totalSec, locale), cx, cy + 10);

  const listX = x + 18;
  const listW = w - 36;
  const visible = merged.slice(0, 5);
  const rowH = 28;
  let ly = cy + radius + 24;

  visible.forEach((row, idx) => {
    const color = theme.palette[idx % theme.palette.length];
    roundRectPath(ctx, listX, ly + rowH / 2 - 5, 10, 10, 3);
    ctx.fillStyle = color;
    ctx.fill();

    const timeStr = formatAnalyticsDuration(row.seconds, locale);
    const pctStr = `${Math.round(row.share_pct)}%`;
    ctx.font = `650 12px ${FONT_SANS}`;
    const timeW = ctx.measureText(timeStr).width;
    ctx.font = `650 10.5px ${FONT_SANS}`;
    const pctW = Math.ceil(ctx.measureText(pctStr).width + 12);

    const pctX = listX + listW - pctW;
    roundRectPath(ctx, pctX, ly + rowH / 2 - 9, pctW, 18, 999);
    ctx.fillStyle = theme.bgCardAlt;
    ctx.fill();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = theme.textSecondary;
    ctx.textAlign = "center";
    ctx.fillText(pctStr, pctX + pctW / 2, ly + rowH / 2 + 0.5);

    ctx.textAlign = "right";
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `650 12.5px ${FONT_SANS}`;
    ctx.fillText(timeStr, pctX - 8, ly + rowH / 2 + 0.5);

    ctx.textAlign = "left";
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `600 12.5px ${FONT_SANS}`;
    const nameMaxW = pctX - 8 - timeW - 10 - (listX + 16);
    ctx.fillText(fitText(ctx, row.key, nameMaxW), listX + 16, ly + rowH / 2 + 0.5);

    ly += rowH;
  });
  ctx.restore();
}

/** Compact containers/formats panel (300px wide — no wasted empty gaps). */
function drawCompactFormatsCard(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  containers: AnalyticsBreakdownRow[],
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);
  const rows = containers.slice(0, 6);

  ctx.save();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(labels.formatsTitle, x + 18, y + 16);

  if (rows.length === 0) {
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 12.5px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.fillText(labels.emptyTable, x + w / 2, y + h / 2 - 6);
    ctx.restore();
    return;
  }

  const headY = y + 48;
  const xRight = x + w - 18;
  const xTime = xRight - 66;
  const xCount = xTime - 56;

  ctx.fillStyle = theme.textSecondary;
  ctx.font = `650 11.5px ${FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.fillText(labels.colFormat, x + 18, headY);
  ctx.textAlign = "right";
  ctx.fillText(labels.colOpened, xCount, headY);
  ctx.fillText(labels.colTime, xTime, headY);
  ctx.fillText(labels.colShare, xRight, headY);

  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 18, headY + 20);
  ctx.lineTo(xRight, headY + 20);
  ctx.stroke();

  const rowH = 38;
  rows.forEach((row, idx) => {
    const ry = y + 76 + idx * rowH;
    drawPill(ctx, theme, x + 18, ry + 7, row.key, false);

    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `600 12.5px ${FONT_SANS}`;
    ctx.fillText(formatAnalyticsNumber(row.count, locale), xCount, ry + 18);
    ctx.fillText(formatAnalyticsDuration(row.seconds, locale), xTime, ry + 18);

    ctx.fillStyle = theme.textSecondary;
    ctx.fillText(`${Math.round(row.share_pct)}%`, xRight, ry + 18);

    // Mini share bar below row for compactness and visual clarity
    const barW = w - 36;
    roundRectPath(ctx, x + 18, ry + 32, barW, 4, 999);
    ctx.fillStyle = theme.bgTrack;
    ctx.fill();
    if (row.share_pct > 0) {
      const fillW = Math.max(6, (Math.min(100, row.share_pct) / 100) * barW);
      roundRectPath(ctx, x + 18, ry + 32, fillW, 4, 999);
      ctx.fillStyle = ANALYTICS_CHART_COLORS.formatsShare;
      ctx.fill();
    }
  });
  ctx.restore();
}

function drawMediaListCard(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  title: string,
  rows: MediaConsumptionItem[],
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
  showLastOpened: boolean,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);

  ctx.save();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(title, x + 18, y + 16);

  if (rows.length === 0) {
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 12.5px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.fillText(labels.emptyTable, x + w / 2, y + h / 2 - 6);
    ctx.restore();
    return;
  }

  const headY = y + 48;
  const xRight = x + w - 18;
  const xPlays = xRight - 82;

  ctx.fillStyle = theme.textSecondary;
  ctx.font = `650 11.5px ${FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.fillText(labels.colFile, x + 18, headY);
  ctx.textAlign = "right";
  ctx.fillText(labels.colPlays, xPlays, headY);
  ctx.fillText(labels.colTime, xRight, headY);

  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 18, headY + 20);
  ctx.lineTo(xRight, headY + 20);
  ctx.stroke();

  const rowH = 52;
  rows.forEach((item, idx) => {
    const ry = y + 74 + idx * rowH;
    const maxTitleW = xPlays - 58 - (x + 18);

    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `650 13px ${FONT_SANS}`;
    ctx.fillText(fitText(ctx, item.title, maxTitleW), x + 18, ry + 3);

    let bx = x + 18;
    bx += drawPill(ctx, theme, bx, ry + 24, item.format, false) + 6;
    if (item.resolution && item.resolution !== "Unknown") {
      bx += drawPill(ctx, theme, bx, ry + 24, item.resolution, false) + 6;
    }
    if (item.used_upscale) {
      bx += drawPill(ctx, theme, bx, ry + 24, "AI", true) + 6;
    }
    if (showLastOpened) {
      const openedLabel = formatLastOpenedShort(item.last_played_at, locale);
      if (openedLabel && bx + 90 < xPlays - 10) {
        drawPill(ctx, theme, bx, ry + 24, openedLabel, false);
      }
    }

    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `650 13px ${FONT_SANS}`;
    ctx.fillText(formatAnalyticsNumber(item.plays, locale), xPlays, ry + 23);
    ctx.fillText(formatAnalyticsDuration(item.watch_sec, locale), xRight, ry + 23);

    if (idx < rows.length - 1) {
      ctx.strokeStyle = theme.border;
      ctx.beginPath();
      ctx.moveTo(x + 18, ry + rowH - 1);
      ctx.lineTo(xRight, ry + rowH - 1);
      ctx.stroke();
    }
  });
  ctx.restore();
}

function drawLanguageColumn(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  subtitle: string,
  rows: AnalyticsBreakdownRow[],
  locale: string,
  emptyLabel: string,
  x: number,
  y: number,
  w: number,
) {
  ctx.fillStyle = theme.textSecondary;
  ctx.font = `650 12.5px ${FONT_SANS}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(subtitle, x, y);

  const visible = rows.filter((r) => r.seconds > 0).slice(0, 4);
  if (visible.length === 0) {
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 12px ${FONT_SANS}`;
    ctx.fillText(emptyLabel, x, y + 32);
    return;
  }

  visible.forEach((row, idx) => {
    const ry = y + 26 + idx * 34;
    const color = theme.palette[idx % theme.palette.length];
    roundRectPath(ctx, x, ry + 3, 9, 9, 3);
    ctx.fillStyle = color;
    ctx.fill();

    const pct = Math.min(100, Math.max(0, row.share_pct));
    const pctStr = `${Math.round(pct)}%`;
    const timeStr = formatAnalyticsDuration(row.seconds, locale);
    ctx.font = `650 10.5px ${FONT_SANS}`;
    const pctW = Math.ceil(ctx.measureText(pctStr).width + 12);
    const pctX = x + w - pctW;

    roundRectPath(ctx, pctX, ry - 1, pctW, 18, 999);
    ctx.fillStyle = theme.bgCardAlt;
    ctx.fill();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillStyle = theme.textSecondary;
    ctx.fillText(pctStr, pctX + pctW / 2, ry + 8.5);

    ctx.textAlign = "right";
    ctx.fillStyle = theme.textPrimary;
    ctx.font = `650 12px ${FONT_SANS}`;
    ctx.fillText(timeStr, pctX - 8, ry + 8.5);

    ctx.textAlign = "left";
    ctx.fillStyle = theme.textSecondary;
    ctx.font = `600 12px ${FONT_SANS}`;
    const nameW = pctX - 8 - ctx.measureText(timeStr).width - 10 - (x + 15);
    ctx.fillText(fitText(ctx, formatLanguageLabel(row.key, locale), nameW), x + 15, ry + 8.5);

    roundRectPath(ctx, x, ry + 20, w, 6, 999);
    ctx.fillStyle = theme.bgTrack;
    ctx.fill();
    if (pct > 0) {
      const fillW = Math.max(7, (pct / 100) * w);
      roundRectPath(ctx, x, ry + 20, fillW, 6, 999);
      ctx.fillStyle = color;
      ctx.fill();
    }
  });
}

function drawLanguagesPanel(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  summary: AnalyticsSummary,
  locale: string,
  labels: AnalyticsPngLabels,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawCardShell(ctx, theme, x, y, w, h, 14);
  ctx.save();
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 14.5px ${FONT_SANS}`;
  ctx.fillText(labels.languagesTitle, x + 18, y + 16);

  const colW = (w - 36 - 28) / 2;
  const colLeftX = x + 18;
  const colRightX = colLeftX + colW + 28;
  const contentY = y + 48;

  drawLanguageColumn(
    ctx,
    theme,
    labels.audioLangTitle,
    summary.audio_languages,
    locale,
    labels.emptyTable,
    colLeftX,
    contentY,
    colW,
  );

  // Delicate divider between audio and subtitle language columns
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(colLeftX + colW + 14, contentY);
  ctx.lineTo(colLeftX + colW + 14, y + h - 18);
  ctx.stroke();

  drawLanguageColumn(
    ctx,
    theme,
    labels.subLangTitle,
    summary.subtitle_languages,
    locale,
    labels.emptyTable,
    colRightX,
    contentY,
    colW,
  );
  ctx.restore();
}

/**
 * Generates a widescreen PNG poster in signature L-MPV style and prompts for save path.
 * Returns `true` if the file was saved, and `false` if the user cancelled the dialog.
 */
export async function exportAnalyticsToPng({
  summary,
  locale,
  labels,
}: {
  summary: AnalyticsSummary;
  locale: string;
  labels: AnalyticsPngLabels;
}): Promise<boolean> {
  const [, appVersion] = await Promise.all([
    ensureCanvasFonts(),
    invoke<string>("get_app_version").catch(() => ""),
  ]);
  const theme = resolveCanvasTheme();

  const resCount = Math.min(5, mergeBreakdownRows(summary.resolutions).merged.length);
  const codecCount = Math.min(
    5,
    mergeBreakdownRows(summary.video_codecs, formatVideoCodecLabel).merged.length,
  );
  const topMediaRows = summary.top_media.slice(0, 5);
  const recentMediaRows = sortMediaByTab(summary.top_media, "recent").slice(0, 5);

  const donutH = 196 + Math.max(1, resCount, codecCount) * 28;
  const fmtH = 92 + Math.max(1, Math.min(6, summary.containers.length)) * 38;
  const mediaH = 90 + Math.max(1, topMediaRows.length) * 52;
  const row3H = Math.max(326, donutH, fmtH, mediaH);

  const langCount = Math.max(
    1,
    Math.min(4, summary.audio_languages.filter((r) => r.seconds > 0).length),
    Math.min(4, summary.subtitle_languages.filter((r) => r.seconds > 0).length),
  );
  const recentMediaH = 90 + Math.max(1, recentMediaRows.length) * 52;
  const row4H = Math.max(84 + langCount * 34, recentMediaH);

  const row2H = 304;
  const totalHeight = 28 + 62 + 104 + GAP + row2H + GAP + row3H + GAP + row4H + GAP + 32;

  const scale = 3;
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH * scale;
  canvas.height = totalHeight * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Не удалось инициализировать Canvas 2D для экспорта PNG");
  }
  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Background and uniform logo grid
  ctx.fillStyle = theme.bgPage;
  ctx.fillRect(0, 0, CARD_WIDTH, totalHeight);
  drawLogoPatternBackground(ctx, theme, CARD_WIDTH, totalHeight);

  let y = 26;
  y = drawHeader(ctx, theme, summary, locale, labels, y);
  y = drawKpiRow(ctx, theme, summary, locale, labels, y);

  // Row 2: two charts + modes/engine (uses full width and height)
  const chartW = 516;
  const featW = CONTENT_W - chartW * 2 - GAP * 2;
  drawDailyChartCard(ctx, theme, summary, locale, labels, PAD_X, y, chartW, row2H);
  drawHourlyChartCard(ctx, theme, summary, locale, labels, PAD_X + chartW + GAP, y, chartW, row2H);
  drawFeaturesPanel(ctx, theme, summary, locale, labels, PAD_X + (chartW + GAP) * 2, y, featW, row2H);
  y += row2H + GAP;

  // Row 3: narrow 296-300px cards and wide top-media card
  const donutW = 296;
  const fmtW = 300;
  const mediaW = CONTENT_W - donutW * 2 - fmtW - GAP * 3;
  drawCompactDonutCard(
    ctx,
    theme,
    labels.resolutionsTitle,
    summary.resolutions,
    locale,
    labels,
    PAD_X,
    y,
    donutW,
    row3H,
    (k) => (k === "Audio" ? labels.audioLabel : k === "Unknown" ? labels.unknownLabel : k),
  );
  drawCompactDonutCard(
    ctx,
    theme,
    labels.codecsTitle,
    summary.video_codecs,
    locale,
    labels,
    PAD_X + donutW + GAP,
    y,
    donutW,
    row3H,
    formatVideoCodecLabel,
  );
  drawCompactFormatsCard(
    ctx,
    theme,
    summary.containers,
    locale,
    labels,
    PAD_X + (donutW + GAP) * 2,
    y,
    fmtW,
    row3H,
  );
  drawMediaListCard(
    ctx,
    theme,
    labels.topMediaTitle,
    topMediaRows,
    locale,
    labels,
    PAD_X + (donutW + GAP) * 2 + fmtW + GAP,
    y,
    mediaW,
    row3H,
    false,
  );
  y += row3H + GAP;

  const langW = Math.floor((CONTENT_W - GAP) / 2);
  const recentW = CONTENT_W - langW - GAP;
  drawLanguagesPanel(ctx, theme, summary, locale, labels, PAD_X, y, langW, row4H);
  drawMediaListCard(
    ctx,
    theme,
    labels.recentMediaTitle,
    recentMediaRows,
    locale,
    labels,
    PAD_X + langW + GAP,
    y,
    recentW,
    row4H,
    true,
  );
  y += row4H + GAP;

  const versionBadge = appVersion ? ` v${appVersion}` : "";
  const isRu = locale === "ru";
  const footerLeft = isRu
    ? `L-MPV${versionBadge} · Автор: Leo Di\`Sanche · Локальная приватная аналитика`
    : `L-MPV${versionBadge} · Created by Leo Di\`Sanche · Local Private Analytics`;
  const footerRight = "github.com/Menely/L-MPV";

  ctx.fillStyle = theme.textMuted;
  ctx.font = `500 12px ${FONT_SANS}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(footerLeft, PAD_X, y + 2);
  ctx.textAlign = "right";
  ctx.fillText(footerRight, PAD_X + CONTENT_W, y + 2);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Ошибка кодирования PNG"))),
      "image/png",
    );
  });
  canvas.width = 0;
  canvas.height = 0;

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const savedPath = await saveBinaryWithDialog({
    title: labels.saveDialogTitle,
    defaultFileName: `l-mpv-analytics-${new Date().toISOString().slice(0, 10)}.png`,
    filterName: labels.saveDialogFilter,
    extensions: ["png"],
    bytes,
  });
  return savedPath !== null;
}
