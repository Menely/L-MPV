import { APP_PLAY_ICON_PATHS } from "../controls/AppPlayIcon";
import type { DotGridSimulationState } from "./dotGridSimulation";
import type { EmptyScreenPalette, RgbColor } from "./emptyScreenTypes";

/** Logical coordinate span of the offscreen sprite (-2..26 around 0..24 viewBox). */
const SPRITE_LOGICAL_SPAN = 28;
/** Ratio converting a 24-unit icon size into the padded 28-unit sprite box. */
const SPRITE_SCALE_RATIO = SPRITE_LOGICAL_SPAN / 24;
/** Offscreen raster resolution in physical pixels for crisp downscaling. */
const SPRITE_PIXEL_SIZE = 84;

function rgbToCss(color: RgbColor): string {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}

function rgbaToCss(color: RgbColor, alpha: number): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
}

/**
 * Hardware-accelerated Canvas 2D renderer for the EmptyScreen mini-logo Dot Grid.
 * Pre-rasterizes vector paths into offscreen sprites once per theme change so
 * per-frame drawing performs zero Bezier tessellation and zero heap allocations.
 */
export class DotGridCanvasRenderer {
  private baseSprite: HTMLCanvasElement | null = null;
  private glowSprite: HTMLCanvasElement | null = null;
  private compiledPaths: Array<{ path: Path2D; fillRule: CanvasFillRule }> | null = null;
  private cachedPaletteKey = "";

  private ensureCompiledPaths(): Array<{ path: Path2D; fillRule: CanvasFillRule }> {
    if (!this.compiledPaths) {
      this.compiledPaths = APP_PLAY_ICON_PATHS.map((entry) => ({
        path: new Path2D(entry.d),
        fillRule: entry.fillRule === "evenodd" ? "evenodd" : "nonzero",
      }));
    }
    return this.compiledPaths;
  }

  private createLogoSprite(fillColor: RgbColor, withGlow: boolean): HTMLCanvasElement {
    const sprite = document.createElement("canvas");
    sprite.width = SPRITE_PIXEL_SIZE;
    sprite.height = SPRITE_PIXEL_SIZE;
    const ctx = sprite.getContext("2d");
    if (!ctx) return sprite;

    const unitScale = SPRITE_PIXEL_SIZE / SPRITE_LOGICAL_SPAN;
    ctx.save();
    ctx.scale(unitScale, unitScale);
    // Original SVG centered the 24x24 mark via translate(-12, -11); shift to (14, 14) center.
    ctx.translate(2, 3);
    ctx.fillStyle = rgbToCss(fillColor);

    if (withGlow) {
      ctx.shadowColor = rgbaToCss(fillColor, 0.75);
      ctx.shadowBlur = 4.5 * unitScale;
    }

    const paths = this.ensureCompiledPaths();
    for (let i = 0; i < paths.length; i++) {
      ctx.fill(paths[i].path, paths[i].fillRule);
    }
    ctx.restore();
    return sprite;
  }

  public updatePalette(palette: EmptyScreenPalette): void {
    const key = `${palette.accent.r},${palette.accent.g},${palette.accent.b}|${palette.accentHighlight.r},${palette.accentHighlight.g},${palette.accentHighlight.b}`;
    if (key === this.cachedPaletteKey && this.baseSprite && this.glowSprite) {
      return;
    }
    this.cachedPaletteKey = key;
    this.baseSprite = this.createLogoSprite(palette.accent, false);
    this.glowSprite = this.createLogoSprite(palette.accentHighlight, true);
  }

  public render(
    canvas: HTMLCanvasElement,
    state: DotGridSimulationState,
    palette: EmptyScreenPalette,
    baseOpacity: number,
  ): void {
    this.updatePalette(palette);
    const baseSprite = this.baseSprite;
    const glowSprite = this.glowSprite;
    if (!baseSprite || !glowSprite) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(state.width * dpr));
    const targetH = Math.max(1, Math.round(state.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, state.width, state.height);

    const nodes = state.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const energy = node.energy;
      const scaleLift = 1 + energy * 0.14;
      const drawSize = node.baseSize * SPRITE_SCALE_RATIO * scaleLift;
      const half = drawSize * 0.5;
      const x = node.hx + node.ox - half;
      const y = node.hy + node.oy - half;

      const idleAlpha = baseOpacity * (1 - energy * 0.35);
      if (idleAlpha > 0.005) {
        ctx.globalAlpha = idleAlpha;
        ctx.drawImage(baseSprite, x, y, drawSize, drawSize);
      }

      if (energy > 0.012) {
        ctx.globalAlpha = Math.min(0.85, energy * 0.72);
        ctx.drawImage(glowSprite, x, y, drawSize, drawSize);
      }
    }

    ctx.globalAlpha = 1;
  }

  public dispose(): void {
    this.baseSprite = null;
    this.glowSprite = null;
    this.compiledPaths = null;
    this.cachedPaletteKey = "";
  }
}
