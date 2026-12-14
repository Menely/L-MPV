/** Pure sRGB/OKLCH utilities for theme generation and contrast verification. */
export type Rgb = [number, number, number];

export function normalizeHex(value: string): string | null {
  if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[\da-f]{3}$/i.test(value)) return `#${value.slice(1).split("").map(c => c + c).join("")}`.toLowerCase();
  return null;
}

export function colorRgb(hex: string): Rgb {
  const value = normalizeHex(hex) || "#7fc7ff";
  return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)) as Rgb;
}

export function colorHex(rgb: Rgb): string {
  return `#${rgb.map(c => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, "0")).join("")}`;
}

export function mixColor(base: string, tint: string, amount: number): string {
  const a = colorRgb(base), b = colorRgb(tint), t = Math.max(0, Math.min(1, amount));
  return colorHex(a.map((v, i) => v + (b[i] - v) * t) as Rgb);
}

const linear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const encoded = (v: number) => v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;

export function contrastRatio(a: string, b: string): number {
  const luminance = (c: string) => colorRgb(c).map(v => linear(v / 255)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function toOklch(hex: string): [number, number, number] {
  const [r, g, b] = colorRgb(hex).map(v => linear(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

export function colorAppearance(hex: string) {
  const [lightness, chroma, hue] = toOklch(hex);
  return { lightness, chroma, hue: (hue * 180 / Math.PI + 360) % 360 };
}

function oklchToLinearRgb(L: number, C: number, h: number): Rgb {
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function maxGamutChroma(lightness: number, h: number): number {
  const L = Math.max(0, Math.min(1, lightness));
  const inGamut = (v: Rgb) => v.every(c => c >= -0.000001 && c <= 1.000001);
  let low = 0, high = 0.4;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (inGamut(oklchToLinearRgb(L, mid, h))) low = mid; else high = mid;
  }
  return low;
}

/** Preserves hue while reducing chroma only when clamping into the sRGB gamut. */
export function shiftLightness(hex: string, delta: number): string {
  const [oldL, oldC, h] = toOklch(hex);
  return fromOklch(oldL + delta, oldC, h);
}

/** Transforms color to target perceptual lightness and chroma factor in OKLCH. */
export function transformOklch(hex: string, targetL: number, chromaFactor = 1.0): string {
  const [, oldC, h] = toOklch(hex);
  return fromOklch(targetL, oldC * chromaFactor, h);
}

function fromOklch(lightness: number, chroma: number, h: number): string {
  const L = Math.max(0, Math.min(1, lightness));
  const C = Math.min(Math.max(0, chroma), maxGamutChroma(L, h));
  return colorHex(oklchToLinearRgb(L, C, h).map(v => encoded(v) * 255) as Rgb);
}

/** Mixes perceptual OKLab coordinates for neutral and tinted surfaces. */
function mixOklab(base: string, tint: string, amount: number): [number, number, number] {
  const [l1, c1, h1] = toOklch(base), [l2, c2, h2] = toOklch(tint);
  const a = c1 * Math.cos(h1) * (1 - amount) + c2 * Math.cos(h2) * amount;
  const b = c1 * Math.sin(h1) * (1 - amount) + c2 * Math.sin(h2) * amount;
  return [l1 + (l2 - l1) * amount, Math.hypot(a, b), Math.atan2(b, a)];
}

/**
 * Lightness shift for readable accent text and icons:
 * for saturated orange hues (33..66 deg) when the sRGB red channel clips,
 * smoothly guides hue along the warm orange gamut boundary so orange does not wash out to salmon-pink.
 */
function shiftReadableTone(hex: string, delta: number): string {
  const [oldL, oldC, h] = toOklch(hex);
  const targetL = Math.max(0, Math.min(1, oldL + delta));
  const hDeg = (h * 180 / Math.PI + 360) % 360;
  if (delta > 0 && oldC > 0.09 && hDeg >= 33 && hDeg <= 66) {
    const baseMaxC = maxGamutChroma(targetL, h);
    if (baseMaxC < oldC) {
      const shiftedDeg = Math.min(66, hDeg + delta * 185);
      return fromOklch(targetL, oldC, shiftedDeg * Math.PI / 180);
    }
  }
  return fromOklch(targetL, oldC, h);
}

const MAX_READABLE_CACHE = 256;
const MAX_THEME_ROLES_CACHE = 64;

const readableColorCache = new Map<string, string>();
const themeRolesCache = new Map<string, ThemeRoles>();

export interface ThemeRoles {
  readonly elevated: string;
  readonly backgrounds: readonly string[];
  readonly levels: readonly string[];
  readonly hoverLevels: readonly string[];
  readonly insetLevels: readonly string[];
  readonly selectedLevels: readonly string[];
  readonly selectedHoverLevels: readonly string[];
  readonly primary: string;
  readonly secondary: string;
  readonly muted: string;
  readonly accentText: string;
}

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
  if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export function readableColor(color: string, backgrounds: readonly string[], minimum = 4.5): string {
  const source = normalizeHex(color) || "#7fc7ff";
  const cacheKey = `${source}|${minimum}|${backgrounds.join(",")}`;
  const cached = readableColorCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const passes = (candidate: string) => backgrounds.every(bg => contrastRatio(candidate, bg) >= minimum);
  let result = "#ffffff";
  if (passes(source)) {
    result = source;
  } else {
    const [L] = toOklch(source);
    for (let i = 1; i <= 100; i++) {
      const candidate = shiftReadableTone(source, (1 - L) * i / 100);
      if (passes(candidate)) {
        result = candidate;
        break;
      }
    }
  }
  setBoundedCache(readableColorCache, cacheKey, result, MAX_READABLE_CACHE);
  return result;
}

export function onColor(background: string): string {
  if (contrastRatio("#101216", background) >= 4.5) return "#101216";
  if (contrastRatio("#ffffff", background) >= 4.5) return "#ffffff";
  return "#000000";
}

/** Five clamped surface tones: depth adjusts lightness without alpha accumulation. */
export function buildThemeRoles(surface: string, glassRgb: string, accent: string): ThemeRoles {
  const cacheKey = `${surface}|${glassRgb}|${accent}`;
  const cached = themeRolesCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const glass = colorHex(glassRgb.split(",").map(Number) as Rgb);
  const [baseL] = toOklch(glass);
  const [accentL] = toOklch(accent);
  const [, tintC, tintH] = mixOklab(glass, accent, 0.045);
  const step = Math.max(0.011, 0.032 - baseL * 0.068);
  const levels = Array.from({ length: 5 }, (_, depth) => depth === 0 ? glass
    : fromOklch(Math.min(0.46, baseL + depth * step), Math.min(tintC, 0.05), tintH));
  const hoverLevels = levels.map(color => shiftLightness(color, 0.012));
  const insetLevels = levels.map(color => shiftLightness(color, -0.015));
  // Baseline is the font row: semi-transparent 16% accent over dark surface.
  // Flat fill with fixed chroma breaks across palettes: vivid screams, pastel turns gray.
  // Therefore selection = sRGB mix of level with raw accent (16% subtle / 23% hover, matching baseline)
  // plus a small lightness lift. Light (pastel) accents are lifted slightly more so fill does not darken
  // against the light border. Hue/chroma follow automatically from the mix.
  const selectedTone = (color: string, amount: number, delta: number) => {
    const [lvlL] = toOklch(color);
    // Take lightness from the level (not the accent), otherwise a dark accent
    // darkens the fill and violates the "selected must not darken" guard.
    // Hue/saturation come from the sRGB mix with the raw accent (16% baseline).
    const mixed = mixColor(color, accent, amount);
    const [, mC, mH] = toOklch(mixed);
    const lift = delta + Math.max(0, accentL - 0.6) * 0.05;
    return fromOklch(lvlL + lift, mC, mH);
  };
  const selectedLevels = levels.map(color => selectedTone(color, 0.16, 0.018));
  const selectedHoverLevels = levels.map(color => selectedTone(color, 0.23, 0.026));
  const elevated = levels[1];
  const brightestGlass = mixColor("#ffffff", glass, 0.87);
  // Actually rendered selected veil is rgba(accent, 0.16/0.23) over the base.
  // Text (especially muted on subtitle/track rows) sits directly on top,
  // so include blended samples in backgrounds for readableColor.
  const veilProbeBases = [levels[1], levels[2], levels[4]];
  const veilProbes = [0.16, 0.23].flatMap(a => veilProbeBases.map(b => mixColor(b, accent, a)));
  const backgrounds = [surface, brightestGlass, ...levels, ...hoverLevels, ...selectedHoverLevels, ...veilProbes];
  const roles: ThemeRoles = Object.freeze({
    elevated,
    backgrounds: Object.freeze(backgrounds),
    levels: Object.freeze(levels),
    hoverLevels: Object.freeze(hoverLevels),
    insetLevels: Object.freeze(insetLevels),
    selectedLevels: Object.freeze(selectedLevels),
    selectedHoverLevels: Object.freeze(selectedHoverLevels),
    primary: readableColor("#e8ebf0", backgrounds, 7),
    secondary: readableColor("#b8c2cf", backgrounds, 5.5),
    muted: readableColor("#9da8b7", backgrounds, 4.5),
    accentText: readableColor(accent, backgrounds, 4.5),
  });
  setBoundedCache(themeRolesCache, cacheKey, roles, MAX_THEME_ROLES_CACHE);
  return roles;
}
