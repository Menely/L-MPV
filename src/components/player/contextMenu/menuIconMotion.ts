export type MenuIconMotion = "morph" | "spin" | "rotate-90" | "pop";

const ITEM_ICON_MOTION: Readonly<Record<string, MenuIconMotion>> = {
  settings: "spin",
  rotation: "rotate-90",
  open_file: "morph",
  audio_track: "morph",
  subtitle_track: "morph",
  chapters: "morph",
  ambient: "morph",
  upscale: "morph",
  always_on_top: "morph",
  screenshot: "morph",
  detailed_media_info: "morph",
  presets: "morph",
  time_position: "morph",
  time_format: "morph",
  control_bar_style: "morph",
  control_buttons_visibility: "morph",
};

/**
 * Resolves the subtle vector hover gesture type for a context menu item icon.
 */
export function getMenuIconMotion(itemId?: string, explicit?: MenuIconMotion): MenuIconMotion {
  if (explicit) return explicit;
  if (itemId && ITEM_ICON_MOTION[itemId]) return ITEM_ICON_MOTION[itemId];
  return "pop";
}
