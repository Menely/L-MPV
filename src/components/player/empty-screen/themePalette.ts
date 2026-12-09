import type { EmptyScreenPalette, RgbColor } from "./emptyScreenTypes";

const FALLBACK_ACCENT: RgbColor = { r: 127, g: 199, b: 255 };
const FALLBACK_BRAND: RgbColor = { r: 248, g: 250, b: 252 };

/** Clamps a numeric channel into an integer byte [0, 255]. */
function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Parses CSS hex (`#rgb`, `#rrggbb`) or `rgb()`/`rgba()` strings into RgbColor. */
export function parseCssColor(raw: string, fallback: RgbColor): RgbColor {
  const value = raw.trim();
  if (!value) return fallback;

  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return { r, g, b };
      }
    } else if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return { r, g, b };
      }
    }
  }

  const rgbMatch = value.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r: clampByte(r), g: clampByte(g), b: clampByte(b) };
    }
  }

  return fallback;
}

/** Linearly blends two RGB colors by factor `t` in [0, 1]. */
export function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: clampByte(a.r + (b.r - a.r) * k),
    g: clampByte(a.g + (b.g - a.g) * k),
    b: clampByte(a.b + (b.b - a.b) * k),
  };
}

function areColorsEqual(a: RgbColor, b: RgbColor): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b;
}

function arePalettesEqual(a: EmptyScreenPalette, b: EmptyScreenPalette): boolean {
  return (
    areColorsEqual(a.accent, b.accent) &&
    areColorsEqual(a.accentHighlight, b.accentHighlight) &&
    areColorsEqual(a.brandBase, b.brandBase)
  );
}

/** Reads the active EmptyScreen palette from root CSS design tokens. */
export function readEmptyScreenPalette(): EmptyScreenPalette {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {
      accent: FALLBACK_ACCENT,
      accentHighlight: mixRgb(FALLBACK_ACCENT, { r: 255, g: 255, b: 255 }, 0.45),
      brandBase: FALLBACK_BRAND,
    };
  }

  const styles = getComputedStyle(document.documentElement);
  const accentRaw =
    styles.getPropertyValue("--accent-text") ||
    styles.getPropertyValue("--accent");
  const brandRaw = styles.getPropertyValue("--text-primary");

  const accent = parseCssColor(accentRaw, FALLBACK_ACCENT);
  const accentHighlight = mixRgb(accent, { r: 255, g: 255, b: 255 }, 0.44);
  const brandBase = parseCssColor(brandRaw, FALLBACK_BRAND);

  return { accent, accentHighlight, brandBase };
}

/**
 * Observes live theme and accent changes without polling.
 * Invokes `onChange` only when resolved RGB values actually change.
 */
export function observeEmptyScreenPalette(
  onChange: (palette: EmptyScreenPalette) => void,
): () => void {
  let current = readEmptyScreenPalette();

  const checkUpdate = () => {
    const next = readEmptyScreenPalette();
    if (!arePalettesEqual(current, next)) {
      current = next;
      onChange(next);
    }
  };

  const observer = new MutationObserver(checkUpdate);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "class", "data-interface-theme"],
  });
  window.addEventListener("l-mpv-settings-changed", checkUpdate);

  return () => {
    observer.disconnect();
    window.removeEventListener("l-mpv-settings-changed", checkUpdate);
  };
}
