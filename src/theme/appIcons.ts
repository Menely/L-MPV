import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Тип заливки логотипа приложения: градиент или сплошной цвет. */
export type AppIconPresetKind = "gradient" | "solid";

/** Идентификатор расцветки логотипа L-MPV. */
export type AppIconVariantId =
  | "aqua"
  | "arctic"
  | "amethyst"
  | "sunset"
  | "emerald"
  | "lime"
  | "sakura"
  | "gold"
  | "pearl"
  | "monochrome"
  | "solid_white"
  | "solid_gray"
  | "solid_blue"
  | "solid_cyan"
  | "solid_green"
  | "solid_yellow"
  | "solid_orange"
  | "solid_red"
  | "solid_pink"
  | "solid_purple";

/** Описание пресета расцветки иконки приложения. */
export interface AppIconPreset {
  id: AppIconVariantId;
  /** Группа пресета (градиентный или однотонный). */
  kind: AppIconPresetKind;
  /** Сплошной цвет заливки для однотонных иконок. */
  solidColor?: string;
  /** Точки линейного градиента (как в assets/app-icon-svg.svg). */
  stops?: { offset: string; color: string }[];
}

export const APP_ICON_STORAGE_KEY = "l-mpv-app-icon";
export const APP_ICON_CHANGED_EVENT = "l-mpv-app-icon-changed";
export const DEFAULT_APP_ICON_VARIANT: AppIconVariantId = "aqua";

/** Точная геометрия viewBox из assets/app-icon-svg.svg. */
export const APP_ICON_VIEWBOX = "0 0 603.87 546.58";

/** Точные координаты вектора линейного градиента из assets/app-icon-svg.svg. */
export const APP_ICON_GRADIENT_COORDS = {
  x1: "495.76",
  y1: "609",
  x2: "108.11",
  y2: "-62.42",
} as const;

/** Векторный контур логотипа L-MPV из assets/app-icon-svg.svg. */
export const APP_ICON_PATH_D =
  "M312.05,483.83l-79.01,48.13c-15.89,9.68-35.66,7.45-49.17-4.87-7.8-7.11-12.32-16.08-13.67-26.52s1.69-20.76,8.11-29.6c9.45-13.01,18.42-25.73,26.35-39.87,26.01-46.35,39.83-98.85,41.09-151.99.33-13.82,1.34-26.38,4.02-39.89,5.74-28.98,18.55-55.91,38.04-78.06,16.61-18.88,37.76-31.53,62.13-37.35,16.9-4.03,33.51-4.12,50.21.47,10.08,2.77,19.55,6.44,28.66,11.98l35.03,21.31,39.94,24.79,4.5,2.71,52.66,32.53c18.42,11.38,28.7,36.28,27.89,57.94-.63,16.77-5.82,33-16.69,45.75-5.55,6.51-12.06,11.43-19.48,15.96l-125.56,76.6-115.04,69.98ZM271.03,454.76l113.08-69.04,110.96-67.3,37.06-22.88c4.56-2.81,7.85-6.9,9.74-11.52,4.55-11.13-.07-23.93-10.32-30.21l-89.02-54.47-34.96-21.52c-9.59-5.91-19.93-10.02-31.47-10.46-13.96-.53-28.34,2.97-39.66,11.3-17.77,13.09-29.65,31.32-36.93,52.01-4.16,11.82-6.92,23.69-7.25,36.43-.77,29.08-3.18,57.43-9.2,85.76l-8.01,30.11c-8.82,28.21-20.62,54.66-35.49,80.17l-10.36,16.62,41.83-25.01ZM164.38,399.98c11.1-20.17,18.43-41.73,23.81-64.08,10.94-45.48,7.99-93.73-5.7-138.33-7.28-23.71-17.88-45.55-31.55-66.21-7.45-11.26-14.87-21.8-24.29-31.44-4.86-4.98-12.04-7.99-18.98-7.19-9.39,1.09-17.64,7.8-20.73,16.8-2.76,8.03-.63,17.35,5.12,23.59,32.25,35.04,53.32,82.77,56.57,130.39,2.79,40.79-6.12,80.43-26.01,115.88-8.63,15.37-18.54,29.24-30.5,42.02-5.9,6.3-6.91,14.68-4.13,22.34s8.8,13.52,16.4,15.35,16.04-.04,22.17-6.41c15.32-15.93,27.25-33.48,37.83-52.7ZM226.99,69.6l15.41,8.37,42.8,25.46,7.95,4.84c16.54-11.2,34.41-17.93,53.87-22.07l-6.85-3.93-70.46-42.87-34.1-20.94c-18.79-11.54-38.33-8.86-53.87,6.9-15.52,15.75-16.82,39.8-3.08,57.18,7.24,9.16,12.72,18.96,18.94,29.01,14.07,22.72,24.62,46.3,33.18,72.36,8.64-18.39,18.52-33.94,31.45-48.45l-35.25-65.83ZM59.59,381.21c13.35-14.95,24.07-31.81,30.19-51.01,6.96-21.81,10.15-43.68,8.03-66.42-1.89-20.25-7.27-39.28-16.09-57.73-7.66-16.02-18.06-30.06-30.56-42.57-4.84-4.84-11.47-7.61-18.36-6.89-11.05,1.16-20.06,10.23-21.32,21.18-.95,8.22,2.79,15.41,8.38,21.18,14.05,14.5,23.67,31.36,28.75,51.03,5.77,22.31,5.13,45.41-3.22,67.02-5.59,14.47-14.67,26.38-25.18,37.47-2.95,3.11-5.6,6.5-7.22,10.48-3.56,8.75-.47,19.1,6.33,25.16,6.96,6.2,17.24,7.97,25.98,3.29,5.9-3.16,10.06-7.46,14.29-12.2Z";

/** Десять гладких градиентных расцветок логотипа L-MPV. */
export const APP_ICON_GRADIENT_PRESETS: AppIconPreset[] = [
  {
    id: "aqua",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#057fd5" },
      { offset: "0.9", color: "#0ebdae" },
    ],
  },
  {
    id: "arctic",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#2563eb" },
      { offset: "0.9", color: "#67e8f9" },
    ],
  },
  {
    id: "amethyst",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#6d28d9" },
      { offset: "0.9", color: "#f472b6" },
    ],
  },
  {
    id: "sunset",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#e11d48" },
      { offset: "0.9", color: "#fbbf24" },
    ],
  },
  {
    id: "emerald",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#059669" },
      { offset: "0.9", color: "#6ee7b7" },
    ],
  },
  {
    id: "lime",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#65a30d" },
      { offset: "0.9", color: "#bef264" },
    ],
  },
  {
    id: "sakura",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#db2777" },
      { offset: "0.9", color: "#fbcfe8" },
    ],
  },
  {
    id: "gold",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#d97706" },
      { offset: "0.9", color: "#fde047" },
    ],
  },
  {
    id: "pearl",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#e2e8f0" },
      { offset: "0.9", color: "#ffffff" },
    ],
  },
  {
    id: "monochrome",
    kind: "gradient",
    stops: [
      { offset: "0.2", color: "#64748b" },
      { offset: "0.9", color: "#f1f5f9" },
    ],
  },
];

/** Десять однотонных (обычных) расцветок логотипа L-MPV. */
export const APP_ICON_SOLID_PRESETS: AppIconPreset[] = [
  { id: "solid_white", kind: "solid", solidColor: "#ffffff" },
  { id: "solid_gray", kind: "solid", solidColor: "#94a3b8" },
  { id: "solid_blue", kind: "solid", solidColor: "#3b82f6" },
  { id: "solid_cyan", kind: "solid", solidColor: "#06b6d4" },
  { id: "solid_green", kind: "solid", solidColor: "#22c55e" },
  { id: "solid_yellow", kind: "solid", solidColor: "#eab308" },
  { id: "solid_orange", kind: "solid", solidColor: "#f97316" },
  { id: "solid_red", kind: "solid", solidColor: "#ef4444" },
  { id: "solid_pink", kind: "solid", solidColor: "#ec4899" },
  { id: "solid_purple", kind: "solid", solidColor: "#8b5cf6" },
];

/** Все официальные расцветки логотипа L-MPV (10 градиентных и 10 однотонных). */
export const APP_ICON_PRESETS: AppIconPreset[] = [
  ...APP_ICON_GRADIENT_PRESETS,
  ...APP_ICON_SOLID_PRESETS,
];

const APP_ICON_IDS = new Set<string>(APP_ICON_PRESETS.map((p) => p.id));

/** Проверяет и нормализует идентификатор расцветки иконки приложения. */
export function normalizeAppIconVariant(raw: string | null | undefined): AppIconVariantId {
  if (raw && APP_ICON_IDS.has(raw)) {
    return raw as AppIconVariantId;
  }
  return DEFAULT_APP_ICON_VARIANT;
}

/** Возвращает пресет градиента для указанного идентификатора. */
export function getAppIconPreset(variantId?: AppIconVariantId | string | null): AppIconPreset {
  const normalized = normalizeAppIconVariant(variantId);
  return APP_ICON_PRESETS.find((p) => p.id === normalized) || APP_ICON_PRESETS[0];
}

/** Возвращает явно сохранённую расцветку из localStorage или undefined, если её ещё нет. */
export function getExplicitSavedAppIcon(): AppIconVariantId | undefined {
  try {
    const raw = localStorage.getItem(APP_ICON_STORAGE_KEY);
    return raw ? normalizeAppIconVariant(raw) : undefined;
  } catch {
    return undefined;
  }
}

/** Читает сохранённую расцветку иконки из localStorage. */
export function getSavedAppIcon(): AppIconVariantId {
  try {
    return normalizeAppIconVariant(localStorage.getItem(APP_ICON_STORAGE_KEY));
  } catch {
    return DEFAULT_APP_ICON_VARIANT;
  }
}

/** Сохраняет расцветку иконки в localStorage и уведомляет бэкенд (для Taskbar/окон). */
export function saveAppIcon(variant: AppIconVariantId, notifyBackend = true): AppIconVariantId {
  const normalized = normalizeAppIconVariant(variant);
  try {
    localStorage.setItem(APP_ICON_STORAGE_KEY, normalized);
  } catch (err) {
    console.error("Ошибка сохранения расцветки иконки приложения:", err);
  }

  window.dispatchEvent(new CustomEvent(APP_ICON_CHANGED_EVENT, { detail: normalized }));
  window.dispatchEvent(new Event("l-mpv-settings-changed"));

  if (notifyBackend) {
    invoke("set_app_icon_variant", { variant: normalized }).catch((err) => {
      console.error("Ошибка применения системной иконки приложения:", err);
    });
  }

  return normalized;
}

function subscribeAppIcon(callback: () => void): () => void {
  const handleStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === APP_ICON_STORAGE_KEY) {
      callback();
    }
  };
  window.addEventListener(APP_ICON_CHANGED_EVENT, callback);
  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener(APP_ICON_CHANGED_EVENT, callback);
    window.removeEventListener("storage", handleStorage);
  };
}

/** Реактивный хук получения активной расцветки иконки приложения. */
export function useAppIconVariant(): AppIconVariantId {
  return useSyncExternalStore(subscribeAppIcon, getSavedAppIcon, () => DEFAULT_APP_ICON_VARIANT);
}
