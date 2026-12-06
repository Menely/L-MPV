import type { VisualizerTheme } from "./types";

export interface VisualizerPalette {
  primary: string;
  secondary: string;
  tertiary: string;
  glow: string;
}

const STATIC_THEME_PALETTES: Record<Exclude<VisualizerTheme, "accent">, VisualizerPalette> = {
  pastel: {
    primary: "#c4b5fd",
    secondary: "#6ee7b7",
    tertiary: "#fbcfe8",
    glow: "rgba(196, 181, 253, 0.4)",
  },
  neon: {
    primary: "#00E5FF",
    secondary: "#FF2A5F",
    tertiary: "#FFE600",
    glow: "rgba(0, 229, 255, 0.6)",
  },
  sunset: {
    primary: "#FFB300",
    secondary: "#FF5722",
    tertiary: "#E91E63",
    glow: "rgba(255, 87, 34, 0.55)",
  },
  aurora: {
    primary: "#00F5D4",
    secondary: "#00BB77",
    tertiary: "#0077B6",
    glow: "rgba(0, 245, 212, 0.55)",
  },
  ocean: {
    primary: "#38BDF8",
    secondary: "#0EA5E9",
    tertiary: "#6366F1",
    glow: "rgba(56, 189, 248, 0.55)",
  },
  crimson: {
    primary: "#FB7185",
    secondary: "#E11D48",
    tertiary: "#881337",
    glow: "rgba(244, 63, 94, 0.55)",
  },
  mint: {
    primary: "#5EEAD4",
    secondary: "#10B981",
    tertiary: "#065F46",
    glow: "rgba(45, 212, 191, 0.55)",
  },
  violet: {
    primary: "#A78BFA",
    secondary: "#8B5CF6",
    tertiary: "#5B21B6",
    glow: "rgba(139, 92, 246, 0.55)",
  },
  gold: {
    primary: "#FBBF24",
    secondary: "#F59E0B",
    tertiary: "#92400E",
    glow: "rgba(251, 191, 36, 0.55)",
  },
  fire: {
    primary: "#FF3B00",
    secondary: "#FF8800",
    tertiary: "#FFE600",
    glow: "rgba(255, 59, 0, 0.55)",
  },
  ice: {
    primary: "#A5F3FC",
    secondary: "#38BDF8",
    tertiary: "#1D4ED8",
    glow: "rgba(165, 243, 252, 0.55)",
  },
  matrix: {
    primary: "#00FF66",
    secondary: "#10B981",
    tertiary: "#064E3B",
    glow: "rgba(0, 255, 102, 0.55)",
  },
  plasma: {
    primary: "#F472B6",
    secondary: "#A855F7",
    tertiary: "#3B82F6",
    glow: "rgba(244, 114, 182, 0.55)",
  },
};

const DEFAULT_ACCENT_PALETTE: VisualizerPalette = {
  primary: "#7fc7ff",
  secondary: "#93c5fd",
  tertiary: "#38bdf8",
  glow: "rgba(127, 199, 255, 0.5)",
};

let accentCacheKey = "";
let accentCacheTs = 0;
let accentCacheVal: VisualizerPalette = DEFAULT_ACCENT_PALETTE;

/**
 * Resolves theme palette colors for the visualizer (including reading CSS variables for the accent theme).
 */
export function getVisualizerThemeColors(theme: VisualizerTheme): VisualizerPalette {
  if (theme !== "accent") {
    return STATIC_THEME_PALETTES[theme] ?? DEFAULT_ACCENT_PALETTE;
  }

  let { primary, secondary, tertiary, glow } = DEFAULT_ACCENT_PALETTE;
  if (typeof document !== "undefined") {
    const cs = getComputedStyle(document.documentElement);
    primary = cs.getPropertyValue("--accent").trim() || primary;
    secondary = cs.getPropertyValue("--accent-hover").trim() || secondary;
    tertiary = cs.getPropertyValue("--accent-active").trim() || tertiary;
    glow = cs.getPropertyValue("--accent-glow").trim() || glow;
  }
  return { primary, secondary, tertiary, glow };
}

/**
 * Cached palette: for the `accent` theme, polls `getComputedStyle()` at most once every 500 ms.
 */
export function getCachedVisualizerThemeColors(theme: VisualizerTheme): VisualizerPalette {
  if (theme !== "accent") return getVisualizerThemeColors(theme);
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now - accentCacheTs < 500 && accentCacheKey) return accentCacheVal;
  const fresh = getVisualizerThemeColors(theme);
  accentCacheKey = `${fresh.primary}|${fresh.secondary}|${fresh.tertiary}|${fresh.glow}`;
  accentCacheVal = fresh;
  accentCacheTs = now;
  return fresh;
}
