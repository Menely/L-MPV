/**
 * Data types and geometric constants for the L-MPV color picker modal.
 */

export interface ColorPickerModalProps {
  /** Initial color in HEX format (default #7FC7FF) */
  initialColor?: string;
  /** Callback to confirm color selection */
  onSelectColor: (hex: string) => void;
  /** Callback to close the modal */
  onClose: () => void;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HslColor {
  h: number;
  s: number;
  l: number;
}

/** 10 balanced quick swatches for instant calibration start */
export const QUICK_PRESETS: readonly string[] = [
  "#7FC7FF", // Sky / Default L-MPV
  "#38BDF8", // Sky blue
  "#34D399", // Emerald
  "#A7F3D0", // Mint
  "#FACC15", // Gold
  "#FB923C", // Sunset orange
  "#F472B6", // Neon pink
  "#C084FC", // Violet
  "#F87171", // Coral ruby
  "#94A3B8", // Warm titanium
];

/** Geometric constants of the spectral wheel (in CSS px) */
export const WHEEL_WRAP_SIZE = 192;
export const WHEEL_CANVAS_SIZE = 182;
export const WHEEL_CENTER = 96;
export const WHEEL_RADIUS = 89;

