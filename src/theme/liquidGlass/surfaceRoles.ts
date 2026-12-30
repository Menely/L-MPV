interface SurfaceProfile {
  frost?: number;
  controls?: boolean;
  clipped?: boolean;
  dockedBottom?: boolean;
  warmup?: boolean;
  nested?: boolean;
}

// Order matters when several windows compete for the shader's available slots.
const profiles = {
  "update-dialog": {},
  "update-card": {},
  "settings-modal": {},
  "media-info": {},
  "media-info-section": { clipped: true },
  chapters: {},
  screenshots: {},
  subtitles: {},
  "subtitles-search": {},
  "subtitles-list": {},
  "context-menu": {},
  "context-submenu": {},
  "controls-popover": { controls: true },
  "controls-overflow": { controls: true },
  "timeline-preview": { frost: 0.85, controls: true },
  "activity-preview": { frost: 0.65, controls: true },
  hud: { frost: 0.85 },
  "update-toast": {},
  "settings-panel": {},
  navigation: {},
  "bar-timeline": { controls: true, warmup: true },
  "bar-time": { controls: true, warmup: true },
  "bar-capsule": { controls: true, warmup: true },
  "bar-floating": { frost: 0, controls: true, warmup: true },
  "bar-docked": { frost: 0, controls: true, warmup: true, dockedBottom: true },
  "bar-clock-capsule": { controls: true },
  "bar-clock-classic": { frost: 0, controls: true },
  "bar-button": { frost: 2, controls: true, warmup: true, nested: true },
} as const satisfies Record<string, SurfaceProfile>;

type SurfaceRole = keyof typeof profiles;
interface SurfaceOptions {
  motion?: "none" | "resize" | "hover";
  before?: boolean;
  selected?: boolean;
}

export const SURFACE_SELECTOR = "[data-lg-surface]";
export const CLIP_SELECTOR = "[data-lg-clip]";
export const PLAYER_ROOT_SELECTOR = "[data-lg-root]";
export const CONTROLS_WRAPPER_SELECTOR = '[data-lg-anchor="controls-wrapper"]';
export const CONTROLS_LAYOUT_SELECTOR = '[data-lg-anchor="controls-layout"]';
export const TITLE_BAR_SELECTOR = '[data-lg-anchor="top-bar"]';

export const surfaceProfiles = new Map<string, SurfaceProfile & { priority: number }>(
  Object.entries(profiles).map(([role, profile], priority) => [role, { ...profile, priority }]),
);

/** Declares a shader surface on the element that owns its geometry. */
export function glassSurface(role: SurfaceRole | false, options: SurfaceOptions = {}) {
  if (!role) return {};
  const profile: SurfaceProfile = profiles[role];
  return {
    "data-lg-surface": role,
    "data-lg-clip-required": profile.clipped || undefined,
    "data-lg-warmup": profile.warmup || undefined,
    "data-lg-material": profile.nested ? "nested" : options.motion === "hover" ? "toggle" : "panel",
    "data-lg-motion": options.motion,
    "data-lg-before": options.before || undefined,
    "data-lg-selected": options.selected || undefined,
  };
}
