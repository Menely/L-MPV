import { invoke } from "@tauri-apps/api/core";

export interface DailyActivityPoint {
  date: string;
  video_sec: number;
  audio_sec: number;
  upscale_sec: number;
  files_opened: number;
  launches: number;
}

export interface AnalyticsBreakdownRow {
  key: string;
  seconds: number;
  count: number;
  share_pct: number;
}

export interface MediaConsumptionItem {
  key: string;
  title: string;
  format: string;
  resolution: string;
  plays: number;
  watch_sec: number;
  used_upscale: boolean;
  last_played_at: number;
}

export interface AnalyticsSummary {
  enabled: boolean;
  first_recorded_at: number | null;
  last_updated_at: number | null;
  launches: number;
  total_playback_sec: number;
  total_watch_sec: number;
  total_listen_sec: number;
  files_opened: number;
  files_completed: number;
  completion_rate_pct: number;
  upscale_watch_sec: number;
  upscale_share_pct: number;
  hwdec_sec: number;
  swdec_sec: number;
  hwdec_share_pct: number;
  subtitles_watch_sec: number;
  liquid_glass_sec: number;
  lmpv_theme_sec: number;
  total_dropped_frames: number;
  average_speed: number;
  daily_series: DailyActivityPoint[];
  hourly_activity: number[];
  resolutions: AnalyticsBreakdownRow[];
  video_codecs: AnalyticsBreakdownRow[];
  audio_codecs: AnalyticsBreakdownRow[];
  audio_languages: AnalyticsBreakdownRow[];
  subtitle_languages: AnalyticsBreakdownRow[];
  containers: AnalyticsBreakdownRow[];
  upscale_backends: AnalyticsBreakdownRow[];
  top_media: MediaConsumptionItem[];
}

export async function loadAnalyticsSummary(days: number): Promise<AnalyticsSummary> {
  return invoke<AnalyticsSummary>("get_analytics_summary", { days });
}

export async function setAnalyticsEnabled(enabled: boolean): Promise<void> {
  await invoke("set_analytics_enabled", { enabled });
}

export async function resetAnalyticsData(): Promise<void> {
  await invoke("reset_analytics");
}

const NUMBER_FORMATTERS = new Map<string, Intl.NumberFormat>();

/** Возвращает кешированный `Intl.NumberFormat` без повторной аллокации на каждый рендер. */
export function formatAnalyticsNumber(value: number, locale: string): string {
  const safe = Number.isFinite(value) ? value : 0;
  let fmt = NUMBER_FORMATTERS.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale);
    NUMBER_FORMATTERS.set(locale, fmt);
  }
  return fmt.format(safe);
}

/**
 * Компактное человекочитаемое форматирование длительности (`14 ч 32 м`, `45 м`, `38 с`).
 */
export function formatAnalyticsDuration(totalSeconds: number, locale: string): string {
  const sec = Number.isFinite(totalSeconds) ? Math.max(0, Math.round(totalSeconds)) : 0;
  const isRu = locale === "ru";
  if (sec < 60) {
    return isRu ? `${sec} с` : `${sec}s`;
  }
  const totalMinutes = Math.floor(sec / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return isRu ? `${minutes} м` : `${minutes}m`;
  }
  return minutes > 0
    ? (isRu ? `${hours} ч ${minutes} м` : `${hours}h ${minutes}m`)
    : (isRu ? `${hours} ч` : `${hours}h`);
}

/** Форматирует дату `YYYY-MM-DD` в короткую подпись (`03.12` или `Dec 03`). */
export function formatShortDate(ymd: string, locale: string): string {
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  const dt = new Date(year, month - 1, day);
  if (Number.isNaN(dt.getTime())) return ymd;
  if (locale === "ru") {
    return `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}`;
  }
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Приводит длинные сырые строки видеокодеков (`H.264 / AVC / MPEG-4 ...`) к короткому виду. */
export function formatVideoCodecLabel(rawKey: string): string {
  const lower = rawKey.trim().toLowerCase();
  if (!lower) return "—";
  if (lower.includes("hevc") || lower.includes("h.265") || lower.includes("h265")) {
    return "H.265 / HEVC";
  }
  if (lower.includes("h.264") || lower.includes("h264") || lower.includes("avc")) {
    return "H.264 / AVC";
  }
  if (lower.includes("av01") || /\bav1\b/.test(lower)) {
    return "AV1";
  }
  if (lower.includes("vp9")) return "VP9";
  if (lower.includes("vp8")) return "VP8";
  if (lower.includes("mpeg-4") || lower.includes("mpeg4")) return "MPEG-4";
  if (lower.includes("mpeg-2") || lower.includes("mpeg2")) return "MPEG-2";
  if (lower.includes("vc-1") || lower.includes("vc1")) return "VC-1";
  if (lower.includes("prores")) return "ProRes";
  return rawKey.split("/")[0].trim() || rawKey;
}

/** Группирует и объединяет строки распределения по отображаемому имени с пересчётом долей. */
export function mergeBreakdownRows(
  rows: AnalyticsBreakdownRow[],
  labelMapper?: (key: string) => string,
): { merged: AnalyticsBreakdownRow[]; totalSec: number } {
  const grouped = new Map<string, AnalyticsBreakdownRow>();
  for (const row of rows) {
    if (row.seconds <= 0) continue;
    const label = labelMapper ? labelMapper(row.key) : row.key;
    const existing = grouped.get(label);
    if (existing) {
      existing.seconds += row.seconds;
      existing.count += row.count;
    } else {
      grouped.set(label, {
        key: label,
        seconds: row.seconds,
        count: row.count,
        share_pct: row.share_pct,
      });
    }
  }
  const merged = Array.from(grouped.values()).sort((a, b) => b.seconds - a.seconds);
  const totalSec = merged.reduce((sum, item) => sum + item.seconds, 0);
  for (const item of merged) {
    item.share_pct = totalSec > 0 ? (item.seconds / totalSec) * 100 : 0;
  }
  return { merged, totalSec };
}

const LANG_NAMES_RU: Record<string, string> = {
  JPN: "Японский",
  RUS: "Русский",
  ENG: "Английский",
  UKR: "Украинский",
  DEU: "Немецкий",
  FRA: "Французский",
  KOR: "Корейский",
  CHI: "Китайский",
  SPA: "Испанский",
  ITA: "Итальянский",
  POR: "Португальский",
  POL: "Польский",
  TUR: "Турецкий",
  ARA: "Арабский",
  KAZ: "Казахский",
  BEL: "Белорусский",
};

const LANG_NAMES_EN: Record<string, string> = {
  JPN: "Japanese",
  RUS: "Russian",
  ENG: "English",
  UKR: "Ukrainian",
  DEU: "German",
  FRA: "French",
  KOR: "Korean",
  CHI: "Chinese",
  SPA: "Spanish",
  ITA: "Italian",
  POR: "Portuguese",
  POL: "Polish",
  TUR: "Turkish",
  ARA: "Arabic",
  KAZ: "Kazakh",
  BEL: "Belarusian",
};

/** Форматирует код языка дорожки (`JPN` -> `Японский · JPN`, `UND` -> `Без тега`). */
export function formatLanguageLabel(code: string, locale: string): string {
  const upper = code.trim().toUpperCase();
  if (!upper || upper === "UND") {
    return locale === "ru" ? "Без тега" : "Untagged";
  }
  const dict = locale === "ru" ? LANG_NAMES_RU : LANG_NAMES_EN;
  const name = dict[upper];
  return name ? `${name} (${upper})` : upper;
}
