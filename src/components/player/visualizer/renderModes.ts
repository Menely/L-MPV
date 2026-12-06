import {
  VISUALIZER_BANDS_COUNT,
  VISUALIZER_BAR_SLOTS,
  type VisualizerAnimState,
  type VisualizerConfig,
  type VisualizerMode,
  type VisualizerPlacement,
  type VisualizerRenderOptions,
} from "./types";
import { getCachedVisualizerThemeColors, type VisualizerPalette } from "./themes";

interface FrameContext {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  placement: VisualizerPlacement;
  state: VisualizerAnimState;
  spectrum: number[];
  dt: number;
  isAudible: boolean;
  isPaused: boolean;
  bassEnergy: number;
  midEnergy: number;
  totalAudioEnergy: number;
  gradient: CanvasGradient;
  palette: VisualizerPalette;
}

type ModeRenderer = (frame: FrameContext) => void;

const MAX_RIBBON_POINTS = 256;
const ribbonXs = new Float32Array(MAX_RIBBON_POINTS);
const ribbonYs = new Float32Array(MAX_RIBBON_POINTS);

const BLOB_POINT_COUNT = 16;
const blobXs = new Float32Array(BLOB_POINT_COUNT);
const blobYs = new Float32Array(BLOB_POINT_COUNT);

const MATRIX_DOT_GAP_X = 2.5;
const MATRIX_DOT_GAP_Y = 2.0;

/**
 * Ensures valid state buffer size and frees particles in non-particle modes.
 */
function ensureStateBuffers(state: VisualizerAnimState, mode: VisualizerMode): void {
  if (!Array.isArray(state.bars) || state.bars.length < VISUALIZER_BAR_SLOTS) {
    state.bars = new Array(VISUALIZER_BAR_SLOTS).fill(0);
  }
  if (!Array.isArray(state.peaks) || state.peaks.length < VISUALIZER_BAR_SLOTS) {
    state.peaks = new Array(VISUALIZER_BAR_SLOTS).fill(0);
  }
  if (!Array.isArray(state.peakVels) || state.peakVels.length < VISUALIZER_BAR_SLOTS) {
    state.peakVels = new Array(VISUALIZER_BAR_SLOTS).fill(0);
  }
  if (mode !== "particles" && state.particles.length > 0) {
    state.particles.length = 0;
  }
}

/**
 * Appends a rounded rectangle to the currently open Canvas path without resetting `beginPath`.
 */
function appendRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radii: number | [number, number, number, number],
): void {
  if (typeof ctx.roundRect === "function") {
    try {
      ctx.roundRect(x, y, width, height, radii);
      return;
    } catch {
      /* fallback to plain rectangle below */
    }
  }
  ctx.rect(x, y, width, height);
}

/**
 * Safely reads a normalized spectrum band value `[0..1]`.
 */
function readBand(spectrum: number[], index: number): number {
  const val = spectrum[index] ?? 0;
  return Number.isFinite(val) ? val : 0;
}

/** 1. Waveform: organic spectral wave. */
function renderWaveform(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, isPaused, gradient, palette } = f;
  const centerY = h / 2;
  const pad = placement === "inside_timeline" ? 1.5 : 4;
  const maxAmp = Math.max(3, centerY - pad);
  const baseAmp = state.currentAmp * maxAmp;

  if (state.currentAmp > 0.04) {
    ctx.beginPath();
    const segs = Math.max(24, Math.floor(w / 12));
    for (let i = 0; i <= segs; i++) {
      const p = i / segs;
      const bandVal = readBand(spectrum, Math.min(31, Math.floor(p * VISUALIZER_BANDS_COUNT)));
      const rawWave =
        Math.sin(p * 6.5 - state.phase * 1.2) * 0.45 +
        Math.cos(p * 12.0 + state.phase * 1.6) * 0.25 +
        bandVal * 0.65;
      const normWave = Math.max(-1, Math.min(1, rawWave / 1.35));
      const y = centerY + normWave * baseAmp * 0.72 * Math.sin(p * Math.PI);
      if (i === 0) ctx.moveTo(p * w, y);
      else ctx.lineTo(p * w, y);
    }
    ctx.strokeStyle = palette.primary;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  ctx.beginPath();
  const mainSegs = Math.max(32, Math.floor(w / 8));
  for (let i = 0; i <= mainSegs; i++) {
    const p = i / mainSegs;
    const bandVal = readBand(spectrum, Math.min(31, Math.floor(p * VISUALIZER_BANDS_COUNT)));
    const rawHarmonic =
      Math.sin(p * 8.0 + state.phase * 1.8) * 0.45 +
      Math.sin(p * 15.0 - state.phase * 1.1) * 0.25 +
      bandVal * 0.85;
    const normHarmonic = Math.max(-1, Math.min(1, rawHarmonic / 1.55));
    const y = centerY + normHarmonic * baseAmp * Math.sin(p * Math.PI);
    if (i === 0) ctx.moveTo(p * w, y);
    else ctx.lineTo(p * w, y);
  }

  ctx.globalAlpha = isPaused ? 0.35 : 0.95;
  ctx.strokeStyle = gradient;
  ctx.lineWidth = isPaused ? 1.0 : 2.2;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 8;
  ctx.stroke();
}

/** 2. Spectrum: studio equalizer with batched bars and peak indicators. */
function renderSpectrum(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, dt, isAudible, isPaused, gradient, palette } = f;
  const barCount = placement === "toolbar" ? 14 : Math.min(36, Math.max(18, Math.floor(w / 16)));
  const gap = 2.5;
  const barWidth = Math.max(2, (w - gap * (barCount - 1)) / barCount);
  const topPad = placement === "inside_timeline" ? 1.5 : 5;
  const baseY = h - 2;
  const maxHeight = Math.max(4, baseY - topPad - 3);
  const dtClamp = Math.min(1.0, dt);

  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const val = readBand(spectrum, Math.min(31, Math.floor((i / barCount) * VISUALIZER_BANDS_COUNT)));
    const targetH = isAudible ? Math.min(maxHeight, Math.max(2, val * maxHeight * 1.15)) : 2;
    const prevH = Math.min(maxHeight, state.bars[i] || 2);
    const attackSpeed = targetH > prevH ? 26.0 : 13.0;
    const curH = Math.min(maxHeight, prevH + (targetH - prevH) * Math.min(1.0, dtClamp * attackSpeed));
    state.bars[i] = curH;

    if (curH >= (state.peaks[i] || 0)) {
      state.peaks[i] = curH;
      state.peakVels[i] = 0;
    } else {
      state.peakVels[i] = (state.peakVels[i] || 0) + dt * 40.0;
      state.peaks[i] = Math.max(2, Math.min(maxHeight, (state.peaks[i] || 0) - state.peakVels[i] * dt));
    }

    appendRoundedRectPath(ctx, i * (barWidth + gap), baseY - curH, barWidth, curH, [3, 3, 1, 1]);
  }

  ctx.fillStyle = gradient;
  ctx.globalAlpha = isPaused ? 0.3 : 0.88;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 6;
  ctx.fill();

  if (!isPaused) {
    ctx.beginPath();
    for (let i = 0; i < barCount; i++) {
      if (state.peaks[i] > 3) {
        const peakY = Math.max(topPad, baseY - state.peaks[i] - 2.5);
        ctx.rect(i * (barWidth + gap), peakY, barWidth, 1.8);
      }
    }
    ctx.shadowBlur = 0;
    ctx.fillStyle = palette.secondary;
    ctx.globalAlpha = 0.95;
    ctx.fill();
  }
}

/** 3. Bars: symmetric rhythm capsules (1 draw call per frame). */
function renderBars(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, dt, isAudible, isPaused, gradient, palette } = f;
  const barCount = placement === "toolbar" ? 12 : Math.min(32, Math.max(16, Math.floor(w / 18)));
  const gap = 3;
  const barWidth = Math.max(3, (w - gap * (barCount - 1)) / barCount);
  const centerY = h / 2;
  const topPad = placement === "inside_timeline" ? 1.5 : 4;
  const maxHalfH = Math.max(3, centerY - topPad);
  const safeDt = Math.max(0.001, Math.min(0.064, Number.isFinite(dt) ? dt : 0.016));

  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const val = readBand(spectrum, Math.min(31, Math.floor((i / barCount) * VISUALIZER_BANDS_COUNT)));
    const targetHalfH = isAudible ? Math.min(maxHalfH, Math.max(2, val * maxHalfH * 1.15)) : 2;
    const prevHalfH = Number.isFinite(state.bars[i]) && state.bars[i] > 0 ? Math.min(maxHalfH, state.bars[i]) : 2;
    const attackSpeed = targetHalfH > prevHalfH ? 24.0 : 13.0;
    const nextHalf = prevHalfH + (targetHalfH - prevHalfH) * Math.min(1.0, safeDt * attackSpeed);
    const curHalfH = Math.max(2, Math.min(maxHalfH, nextHalf));
    state.bars[i] = curHalfH;

    const barH = Math.max(4, curHalfH * 2);
    const radius = Math.max(0.5, Math.min(barWidth / 2, curHalfH, barH / 2));
    appendRoundedRectPath(ctx, i * (barWidth + gap), centerY - curHalfH, barWidth, barH, radius);
  }

  ctx.fillStyle = gradient;
  ctx.globalAlpha = isPaused ? 0.35 : 0.92;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 6;
  ctx.fill();
}

/** 4. Matrix: LED matrix with batched active and background cells (2 draw calls). */
function renderMatrix(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, dt, isAudible, isPaused, gradient, palette } = f;
  const barCount = placement === "toolbar" ? 14 : Math.min(48, Math.max(16, Math.floor(w / 14)));
  const barWidth = Math.max(2, (w - MATRIX_DOT_GAP_X * (barCount - 1)) / barCount);
  const topPad = placement === "inside_timeline" ? 1 : 4;
  const baseY = h - 2;
  const availH = Math.max(6, baseY - topPad);
  const dotHeight = Math.max(2, Math.min(barWidth, 4.0));
  const numDots = Math.max(3, Math.floor((availH - MATRIX_DOT_GAP_Y) / (dotHeight + MATRIX_DOT_GAP_Y)));
  const radius = Math.min(1.5, dotHeight / 2);

  for (let i = 0; i < barCount; i++) {
    const val = readBand(spectrum, Math.min(31, Math.floor((i / barCount) * VISUALIZER_BANDS_COUNT)));
    const targetVal = isAudible ? Math.min(1.0, val * 1.2) : 0.05;
    const prevVal = state.bars[i] || 0;
    const attackSpeed = targetVal > prevVal ? 26.0 : 13.0;
    state.bars[i] = prevVal + (targetVal - prevVal) * Math.min(1.0, dt * attackSpeed);
  }

  // Pass 1: inactive segments (no shadow)
  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const activeDots = Math.min(numDots, Math.max(0, Math.round(state.bars[i] * numDots)));
    const x = i * (barWidth + MATRIX_DOT_GAP_X);
    for (let d = activeDots; d < numDots; d++) {
      const y = baseY - (d + 1) * (dotHeight + MATRIX_DOT_GAP_Y);
      appendRoundedRectPath(ctx, x, y, barWidth, dotHeight, radius);
    }
  }
  ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
  ctx.globalAlpha = 0.35;
  ctx.shadowBlur = 0;
  ctx.fill();

  // Pass 2: active segments (unified gradient and glow)
  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const activeDots = Math.min(numDots, Math.max(0, Math.round(state.bars[i] * numDots)));
    const x = i * (barWidth + MATRIX_DOT_GAP_X);
    for (let d = 0; d < activeDots; d++) {
      const y = baseY - (d + 1) * (dotHeight + MATRIX_DOT_GAP_Y);
      appendRoundedRectPath(ctx, x, y, barWidth, dotHeight, radius);
    }
  }
  ctx.fillStyle = gradient;
  ctx.globalAlpha = isPaused ? 0.35 : 0.92;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 5;
  ctx.fill();
}

/** 5. Ribbon: liquid filled ribbon with reusable coordinate buffers. */
function renderRibbon(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, isPaused, gradient, palette } = f;
  const segs = Math.min(MAX_RIBBON_POINTS - 1, Math.max(24, Math.floor(w / 10)));
  const topPad = placement === "inside_timeline" ? 1.5 : 4.5;
  const baseY = h - 2;
  const maxWaveH = Math.max(4, baseY - topPad);

  for (let i = 0; i <= segs; i++) {
    const p = i / segs;
    const bandVal = readBand(spectrum, Math.min(31, Math.floor(p * VISUALIZER_BANDS_COUNT)));
    const rawWave =
      Math.sin(p * 7.5 + state.phase * 2.0) * 0.35 +
      Math.cos(p * 14.0 - state.phase * 1.4) * 0.20 +
      bandVal * 0.85;
    const normWave = Math.max(0.04, Math.min(1, (rawWave + 0.55) / 1.95));
    const curH = Math.max(1.5, normWave * maxWaveH * state.currentAmp * Math.sin(p * Math.PI));
    ribbonXs[i] = p * w;
    ribbonYs[i] = Math.max(topPad, baseY - curH);
  }

  ctx.beginPath();
  ctx.moveTo(0, baseY);
  ctx.lineTo(ribbonXs[0], ribbonYs[0]);
  for (let i = 0; i < segs; i++) {
    const xc = (ribbonXs[i] + ribbonXs[i + 1]) * 0.5;
    const yc = (ribbonYs[i] + ribbonYs[i + 1]) * 0.5;
    ctx.quadraticCurveTo(ribbonXs[i], ribbonYs[i], xc, yc);
  }
  ctx.lineTo(ribbonXs[segs], ribbonYs[segs]);
  ctx.lineTo(w, baseY);
  ctx.closePath();

  const ribbonGrad = ctx.createLinearGradient(0, topPad, 0, baseY);
  ribbonGrad.addColorStop(0, palette.primary);
  ribbonGrad.addColorStop(0.55, palette.secondary);
  ribbonGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = ribbonGrad;
  ctx.globalAlpha = isPaused ? 0.2 : 0.65;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(ribbonXs[0], ribbonYs[0]);
  for (let i = 0; i < segs; i++) {
    const xc = (ribbonXs[i] + ribbonXs[i + 1]) * 0.5;
    const yc = (ribbonYs[i] + ribbonYs[i + 1]) * 0.5;
    ctx.quadraticCurveTo(ribbonXs[i], ribbonYs[i], xc, yc);
  }
  ctx.lineTo(ribbonXs[segs], ribbonYs[segs]);
  ctx.strokeStyle = gradient;
  ctx.lineWidth = isPaused ? 1.0 : 2.0;
  ctx.globalAlpha = isPaused ? 0.35 : 0.95;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 7;
  ctx.stroke();
}

/** 6. Particles: starburst particle salute. */
function renderParticles(f: FrameContext): void {
  const { ctx, w, h, state, spectrum, dt, isAudible, isPaused, totalAudioEnergy, palette } = f;
  const baseY = h - 2;

  if (isAudible && state.particles.length < 50 && Math.random() < totalAudioEnergy * 1.8 + 0.3) {
    const bandIdx = Math.floor(Math.random() * VISUALIZER_BANDS_COUNT);
    const bandVal = readBand(spectrum, bandIdx);
    const spawnCount = bandVal > 0.4 ? 2 : 1;
    for (let k = 0; k < spawnCount && state.particles.length < 50; k++) {
      const colorRoll = Math.random();
      state.particles.push({
        x: (bandIdx / VISUALIZER_BANDS_COUNT) * w + (Math.random() - 0.5) * (w / VISUALIZER_BANDS_COUNT),
        y: baseY - 1,
        vx: (Math.random() - 0.5) * 24,
        vy: -(Math.random() * 20 + bandVal * 38 + 12),
        size: Math.random() * 2.0 + 1.2,
        alpha: 1.0,
        life: 0,
        maxLife: Math.random() * 0.7 + 0.5,
        color: colorRoll > 0.6 ? palette.primary : colorRoll > 0.3 ? palette.secondary : palette.tertiary,
      });
    }
  }

  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 6;
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    p.life += dt;
    if (p.life >= p.maxLife || p.y < 3) {
      state.particles.splice(i, 1);
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.alpha = Math.max(0, 1 - p.life / p.maxLife);

    ctx.fillStyle = p.color;
    ctx.globalAlpha = p.alpha * (isPaused ? 0.25 : 0.9);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** 7. Circular: radial pulsar combining rays into a single draw call. */
function renderCircular(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, isAudible, isPaused, bassEnergy, gradient, palette } = f;
  const ringCount = placement === "toolbar" ? 1 : Math.max(1, Math.min(5, Math.floor(w / 140)));
  const rayCount = 24;
  const cy = h / 2;
  const maxTotalR = Math.max(6, Math.min(w / ringCount, h) / 2 - 2.5);
  const baseR = maxTotalR * 0.42;
  const maxRay = Math.max(2, maxTotalR - baseR - 1);

  for (let rIdx = 0; rIdx < ringCount; rIdx++) {
    const cx = ringCount === 1 ? w / 2 : (rIdx + 0.5) * (w / ringCount);
    const pulseR = baseR * (0.6 + bassEnergy * 0.38);

    ctx.beginPath();
    ctx.arc(cx, cy, pulseR, 0, Math.PI * 2);
    ctx.fillStyle = palette.primary;
    ctx.globalAlpha = isPaused ? 0.25 : 0.45;
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = isPaused ? 0 : 6;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
    ctx.strokeStyle = palette.secondary;
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = isPaused ? 0.3 : 0.75;
    ctx.stroke();

    ctx.beginPath();
    for (let j = 0; j < rayCount; j++) {
      const angle = (j / rayCount) * Math.PI * 2 + state.phase * 0.6;
      const val = readBand(spectrum, Math.min(31, Math.floor((j / rayCount) * VISUALIZER_BANDS_COUNT)));
      const rayLen = isAudible ? Math.min(maxRay, val * maxRay * 1.15) : 1;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      ctx.moveTo(cx + cosA * (baseR + 1), cy + sinA * (baseR + 1));
      ctx.lineTo(cx + cosA * (baseR + 1 + rayLen), cy + sinA * (baseR + 1 + rayLen));
    }
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = isPaused ? 0.25 : 0.88;
    ctx.stroke();
  }
}

/** 8. Blob: organic plasma without point array allocations. */
function renderBlob(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, isPaused, gradient, palette } = f;
  const blobCount = placement === "toolbar" ? 1 : Math.max(1, Math.min(3, Math.floor(w / 220)));
  const cy = h / 2;
  const maxR = Math.max(6, Math.min(w / blobCount, h) / 2 - 3);
  const baseR = maxR * 0.56;

  for (let b = 0; b < blobCount; b++) {
    const cx = blobCount === 1 ? w / 2 : (b + 0.5) * (w / blobCount);

    for (let j = 0; j < BLOB_POINT_COUNT; j++) {
      const angle = (j / BLOB_POINT_COUNT) * Math.PI * 2;
      const val = readBand(spectrum, Math.min(31, Math.floor((j / BLOB_POINT_COUNT) * VISUALIZER_BANDS_COUNT)));
      const distortion =
        Math.sin(angle * 3.0 + state.phase * 2.2 + b) * 0.25 +
        val * 0.55 * state.currentAmp;
      const r = Math.min(maxR, Math.max(3, baseR * (1.0 + distortion)));
      const rot = angle + state.phase * 0.4;
      blobXs[j] = cx + Math.cos(rot) * r;
      blobYs[j] = cy + Math.sin(rot) * r;
    }

    ctx.beginPath();
    ctx.moveTo((blobXs[0] + blobXs[BLOB_POINT_COUNT - 1]) * 0.5, (blobYs[0] + blobYs[BLOB_POINT_COUNT - 1]) * 0.5);
    for (let j = 0; j < BLOB_POINT_COUNT; j++) {
      const nextIdx = (j + 1) % BLOB_POINT_COUNT;
      ctx.quadraticCurveTo(
        blobXs[j],
        blobYs[j],
        (blobXs[j] + blobXs[nextIdx]) * 0.5,
        (blobYs[j] + blobYs[nextIdx]) * 0.5,
      );
    }
    ctx.closePath();

    ctx.fillStyle = gradient;
    ctx.globalAlpha = isPaused ? 0.25 : 0.55;
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = isPaused ? 0 : 7;
    ctx.fill();

    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = isPaused ? 0.35 : 0.9;
    ctx.stroke();
  }
}

/** 9. Strings: resonant oscilloscope strings. */
function renderStrings(f: FrameContext): void {
  const { ctx, w, h, state, spectrum, isAudible, isPaused, bassEnergy, midEnergy, palette } = f;
  const highEnergy = Math.max(readBand(spectrum, 18), readBand(spectrum, 24), readBand(spectrum, 28));
  const segs = Math.max(24, Math.floor(w / 10));

  const topPad = 4;
  const yRels = [0.28, 0.5, 0.72];
  const energies = [highEnergy, midEnergy, bassEnergy];
  const colors = [palette.tertiary, palette.secondary, palette.primary];
  const freqs = [16.0, 10.0, 5.5];
  const speeds = [2.2, 1.6, 1.1];
  const widths = [1.4, 1.8, 2.2];
  const maxSafeAmp = Math.max(2, h * 0.28 - topPad);

  for (let s = 0; s < 3; s++) {
    const centerY = h * yRels[s];
    const amp = isAudible ? Math.min(maxSafeAmp, energies[s] * maxSafeAmp * 1.15 + 1.2) : 1;

    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const p = i / segs;
      const wave =
        Math.sin(p * freqs[s] + state.phase * speeds[s]) * 0.65 +
        Math.cos(p * (freqs[s] * 1.8) - state.phase * (speeds[s] * 0.8)) * 0.35;
      const y = centerY + wave * amp * Math.sin(p * Math.PI);
      if (i === 0) ctx.moveTo(p * w, y);
      else ctx.lineTo(p * w, y);
    }

    ctx.strokeStyle = colors[s];
    ctx.lineWidth = isPaused ? 1.0 : widths[s];
    ctx.globalAlpha = isPaused ? 0.3 : 0.92;
    ctx.shadowColor = palette.glow;
    ctx.shadowBlur = isPaused ? 0 : 6;
    ctx.stroke();
  }
}

const MODE_RENDERERS: Record<VisualizerMode, ModeRenderer> = {
  waveform: renderWaveform,
  spectrum: renderSpectrum,
  bars: renderBars,
  matrix: renderMatrix,
  ribbon: renderRibbon,
  particles: renderParticles,
  circular: renderCircular,
  blob: renderBlob,
  strings: renderStrings,
};

/**
 * Unified rendering engine for 9 audio visualizer modes.
 * Used in the player bar and interactive settings preview.
 */
export function renderVisualizerFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  config: VisualizerConfig,
  state: VisualizerAnimState,
  spectrum: number[],
  dt: number,
  options: VisualizerRenderOptions,
): void {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;

  ensureStateBuffers(state, config.mode);

  const { isAudible, isPaused, speed = 1.0 } = options;
  const bassEnergy = Math.max(
    readBand(spectrum, 0),
    readBand(spectrum, 1),
    readBand(spectrum, 2),
    readBand(spectrum, 3),
  );
  const midEnergy = Math.max(
    readBand(spectrum, 8),
    readBand(spectrum, 10),
    readBand(spectrum, 12),
  );
  const totalAudioEnergy = Math.max(bassEnergy * 1.35, midEnergy * 1.25);

  const targetAmp = !isAudible ? 0.0 : Math.min(1.0, totalAudioEnergy * 1.75 + 0.22);
  state.currentAmp += (targetAmp - state.currentAmp) * Math.min(1.0, dt * 14.0);

  if (!isPaused && state.currentAmp > 0.005) {
    state.phase += dt * (2.8 * Math.max(0.25, Math.min(3.0, speed)) + bassEnergy * 5.2);
  }

  const palette = getCachedVisualizerThemeColors(config.theme);
  const gradient = ctx.createLinearGradient(0, 0, w, 0);
  gradient.addColorStop(0, palette.primary);
  gradient.addColorStop(0.5, palette.secondary);
  gradient.addColorStop(1, palette.tertiary);

  const renderer = MODE_RENDERERS[config.mode] ?? renderWaveform;
  renderer({
    ctx,
    w,
    h,
    placement: config.placement,
    state,
    spectrum,
    dt,
    isAudible,
    isPaused,
    bassEnergy,
    midEnergy,
    totalAudioEnergy,
    gradient,
    palette,
  });
}
