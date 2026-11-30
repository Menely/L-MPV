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
 * Гарантирует валидный размер буферов состояния и освобождает частицы в не-particle режимах.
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
 * Добавляет скруглённый прямоугольник в текущий открытый путь Canvas без сброса `beginPath`.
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
      /* переход на обычный прямоугольник ниже */
    }
  }
  ctx.rect(x, y, width, height);
}

/**
 * Безопасное чтение нормализованного значения полосы спектра `[0..1]`.
 */
function readBand(spectrum: number[], index: number): number {
  const val = spectrum[index] ?? 0;
  return Number.isFinite(val) ? val : 0;
}

/** 1. Waveform: органическая спектральная волна. */
function renderWaveform(f: FrameContext): void {
  const { ctx, w, h, state, spectrum, isPaused, gradient, palette } = f;
  const centerY = h / 2;
  const baseAmp = state.currentAmp * centerY * 0.92;

  if (state.currentAmp > 0.04) {
    ctx.beginPath();
    const segs = Math.max(24, Math.floor(w / 12));
    for (let i = 0; i <= segs; i++) {
      const p = i / segs;
      const bandVal = readBand(spectrum, Math.min(31, Math.floor(p * VISUALIZER_BANDS_COUNT)));
      const wave =
        Math.sin(p * 6.5 - state.phase * 1.2) * 0.45 +
        Math.cos(p * 12.0 + state.phase * 1.6) * 0.25 +
        bandVal * 0.65;
      const y = centerY + wave * baseAmp * 0.7 * Math.sin(p * Math.PI);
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
    const harmonic =
      Math.sin(p * 8.0 + state.phase * 1.8) * 0.45 +
      Math.sin(p * 15.0 - state.phase * 1.1) * 0.25 +
      bandVal * 0.85;
    const y = centerY + harmonic * baseAmp * Math.sin(p * Math.PI);
    if (i === 0) ctx.moveTo(p * w, y);
    else ctx.lineTo(p * w, y);
  }

  ctx.globalAlpha = isPaused ? 0.35 : 0.95;
  ctx.strokeStyle = gradient;
  ctx.lineWidth = isPaused ? 1.0 : 2.2;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 9;
  ctx.stroke();
}

/** 2. Spectrum: студийный эквалайзер с батчингом столбиков и пиковых индикаторов. */
function renderSpectrum(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, dt, isAudible, isPaused, gradient, palette } = f;
  const barCount = placement === "toolbar" ? 14 : Math.min(36, Math.max(18, Math.floor(w / 16)));
  const gap = 2.5;
  const barWidth = Math.max(2, (w - gap * (barCount - 1)) / barCount);
  const maxHeight = h * 0.94;
  const dtClamp = Math.min(1.0, dt);

  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const val = readBand(spectrum, Math.min(31, Math.floor((i / barCount) * VISUALIZER_BANDS_COUNT)));
    const targetH = isAudible ? Math.min(maxHeight, Math.max(2, val * maxHeight * 1.2)) : 2;
    const prevH = state.bars[i] || 2;
    const attackSpeed = targetH > prevH ? 26.0 : 13.0;
    const curH = prevH + (targetH - prevH) * Math.min(1.0, dtClamp * attackSpeed);
    state.bars[i] = curH;

    if (curH >= (state.peaks[i] || 0)) {
      state.peaks[i] = curH;
      state.peakVels[i] = 0;
    } else {
      state.peakVels[i] = (state.peakVels[i] || 0) + dt * 40.0;
      state.peaks[i] = Math.max(2, (state.peaks[i] || 0) - state.peakVels[i] * dt);
    }

    appendRoundedRectPath(ctx, i * (barWidth + gap), h - curH, barWidth, curH, [3, 3, 1, 1]);
  }

  ctx.fillStyle = gradient;
  ctx.globalAlpha = isPaused ? 0.3 : 0.88;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 7;
  ctx.fill();

  if (!isPaused) {
    ctx.beginPath();
    for (let i = 0; i < barCount; i++) {
      if (state.peaks[i] > 3) {
        ctx.rect(i * (barWidth + gap), Math.max(0, h - state.peaks[i] - 2.5), barWidth, 1.8);
      }
    }
    ctx.shadowBlur = 0;
    ctx.fillStyle = palette.secondary;
    ctx.globalAlpha = 0.95;
    ctx.fill();
  }
}

/** 3. Bars: симметричные ритм-капсулы (1 draw call на кадр). */
function renderBars(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, dt, isAudible, isPaused, gradient, palette } = f;
  const barCount = placement === "toolbar" ? 12 : Math.min(32, Math.max(16, Math.floor(w / 18)));
  const gap = 3;
  const barWidth = Math.max(3, (w - gap * (barCount - 1)) / barCount);
  const centerY = h / 2;
  const maxHalfH = Math.max(4, centerY * 0.92);
  const safeDt = Math.max(0.001, Math.min(0.064, Number.isFinite(dt) ? dt : 0.016));

  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const val = readBand(spectrum, Math.min(31, Math.floor((i / barCount) * VISUALIZER_BANDS_COUNT)));
    const targetHalfH = isAudible ? Math.min(maxHalfH, Math.max(2, val * maxHalfH * 1.2)) : 2;
    const prevHalfH = Number.isFinite(state.bars[i]) && state.bars[i] > 0 ? state.bars[i] : 2;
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
  ctx.shadowBlur = isPaused ? 0 : 7;
  ctx.fill();
}

/** 4. Matrix: светодиодная LED-матрица с батчингом активных и фоновых ячеек (2 draw calls). */
function renderMatrix(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, dt, isAudible, isPaused, gradient, palette } = f;
  const barCount = placement === "toolbar" ? 14 : Math.min(48, Math.max(16, Math.floor(w / 14)));
  const barWidth = Math.max(2, (w - MATRIX_DOT_GAP_X * (barCount - 1)) / barCount);
  const dotHeight = Math.max(2, Math.min(barWidth, 4.0));
  const numDots = Math.max(3, Math.floor((h - MATRIX_DOT_GAP_Y) / (dotHeight + MATRIX_DOT_GAP_Y)));
  const radius = Math.min(1.5, dotHeight / 2);

  for (let i = 0; i < barCount; i++) {
    const val = readBand(spectrum, Math.min(31, Math.floor((i / barCount) * VISUALIZER_BANDS_COUNT)));
    const targetVal = isAudible ? Math.min(1.0, val * 1.25) : 0.05;
    const prevVal = state.bars[i] || 0;
    const attackSpeed = targetVal > prevVal ? 26.0 : 13.0;
    state.bars[i] = prevVal + (targetVal - prevVal) * Math.min(1.0, dt * attackSpeed);
  }

  // Проход 1: неактивные сегменты (без тени)
  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const activeDots = Math.min(numDots, Math.max(0, Math.round(state.bars[i] * numDots)));
    const x = i * (barWidth + MATRIX_DOT_GAP_X);
    for (let d = activeDots; d < numDots; d++) {
      const y = h - (d + 1) * (dotHeight + MATRIX_DOT_GAP_Y);
      appendRoundedRectPath(ctx, x, y, barWidth, dotHeight, radius);
    }
  }
  ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
  ctx.globalAlpha = 0.35;
  ctx.shadowBlur = 0;
  ctx.fill();

  // Проход 2: активные сегменты (единый градиент и свечение)
  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const activeDots = Math.min(numDots, Math.max(0, Math.round(state.bars[i] * numDots)));
    const x = i * (barWidth + MATRIX_DOT_GAP_X);
    for (let d = 0; d < activeDots; d++) {
      const y = h - (d + 1) * (dotHeight + MATRIX_DOT_GAP_Y);
      appendRoundedRectPath(ctx, x, y, barWidth, dotHeight, radius);
    }
  }
  ctx.fillStyle = gradient;
  ctx.globalAlpha = isPaused ? 0.35 : 0.92;
  ctx.shadowColor = palette.glow;
  ctx.shadowBlur = isPaused ? 0 : 5;
  ctx.fill();
}

/** 5. Ribbon: жидкая заполненная лента с переиспользуемыми координатными буферами. */
function renderRibbon(f: FrameContext): void {
  const { ctx, w, h, state, spectrum, isPaused, gradient, palette } = f;
  const segs = Math.min(MAX_RIBBON_POINTS - 1, Math.max(24, Math.floor(w / 10)));

  for (let i = 0; i <= segs; i++) {
    const p = i / segs;
    const bandVal = readBand(spectrum, Math.min(31, Math.floor(p * VISUALIZER_BANDS_COUNT)));
    const wave =
      Math.sin(p * 7.5 + state.phase * 2.0) * 0.4 +
      Math.cos(p * 14.0 - state.phase * 1.4) * 0.25 +
      bandVal * 0.85;
    const curH = Math.max(1, wave * (h * 0.88) * state.currentAmp * Math.sin(p * Math.PI));
    ribbonXs[i] = p * w;
    ribbonYs[i] = h - curH;
  }

  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(ribbonXs[0], ribbonYs[0]);
  for (let i = 0; i < segs; i++) {
    const xc = (ribbonXs[i] + ribbonXs[i + 1]) * 0.5;
    const yc = (ribbonYs[i] + ribbonYs[i + 1]) * 0.5;
    ctx.quadraticCurveTo(ribbonXs[i], ribbonYs[i], xc, yc);
  }
  ctx.lineTo(ribbonXs[segs], ribbonYs[segs]);
  ctx.lineTo(w, h);
  ctx.closePath();

  const ribbonGrad = ctx.createLinearGradient(0, 0, 0, h);
  ribbonGrad.addColorStop(0, palette.primary);
  ribbonGrad.addColorStop(0.5, palette.secondary);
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
  ctx.shadowBlur = isPaused ? 0 : 8;
  ctx.stroke();
}

/** 6. Particles: звёздный салют частиц. */
function renderParticles(f: FrameContext): void {
  const { ctx, w, h, state, spectrum, dt, isAudible, isPaused, totalAudioEnergy, palette } = f;
  ctx.beginPath();
  ctx.moveTo(0, h - 1);
  ctx.lineTo(w, h - 1);
  ctx.strokeStyle = palette.primary;
  ctx.globalAlpha = 0.25;
  ctx.lineWidth = 1;
  ctx.stroke();

  if (isAudible && state.particles.length < 50 && Math.random() < totalAudioEnergy * 1.8 + 0.3) {
    const bandIdx = Math.floor(Math.random() * VISUALIZER_BANDS_COUNT);
    const bandVal = readBand(spectrum, bandIdx);
    const spawnCount = bandVal > 0.4 ? 2 : 1;
    for (let k = 0; k < spawnCount && state.particles.length < 50; k++) {
      const colorRoll = Math.random();
      state.particles.push({
        x: (bandIdx / VISUALIZER_BANDS_COUNT) * w + (Math.random() - 0.5) * (w / VISUALIZER_BANDS_COUNT),
        y: h - 2,
        vx: (Math.random() - 0.5) * 24,
        vy: -(Math.random() * 22 + bandVal * 45 + 14),
        size: Math.random() * 2.2 + 1.2,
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
    if (p.life >= p.maxLife || p.y < 0) {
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

/** 7. Circular: радиальный пульсар с объединением лучей в один draw call. */
function renderCircular(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, isAudible, isPaused, bassEnergy, gradient, palette } = f;
  const ringCount = placement === "toolbar" ? 1 : Math.max(1, Math.min(5, Math.floor(w / 140)));
  const rayCount = 24;
  const cy = h / 2;
  const baseR = placement === "toolbar" ? Math.max(6, Math.min(h * 0.32, 11)) : Math.max(3, Math.min(h * 0.35, 16));
  const maxRay = placement === "toolbar" ? Math.max(5, Math.min(h * 0.38, 12)) : Math.max(2, Math.min(h * 0.45, 18));

  for (let rIdx = 0; rIdx < ringCount; rIdx++) {
    const cx = ringCount === 1 ? w / 2 : (rIdx + 0.5) * (w / ringCount);
    const pulseR = baseR * (0.6 + bassEnergy * 0.4);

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
      const rayLen = isAudible ? val * maxRay * 1.3 : 1;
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

/** 8. Blob: органическая плазма без аллокации массивов точек. */
function renderBlob(f: FrameContext): void {
  const { ctx, w, h, placement, state, spectrum, isPaused, gradient, palette } = f;
  const blobCount = placement === "toolbar" ? 1 : Math.max(1, Math.min(3, Math.floor(w / 220)));
  const cy = h / 2;
  const baseR = placement === "toolbar" ? Math.max(7, Math.min(h * 0.38, 12)) : Math.max(4, Math.min(h * 0.4, 20));
  const maxR = h / 2 - 1.5;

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
    ctx.shadowBlur = isPaused ? 0 : 8;
    ctx.fill();

    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = isPaused ? 0.35 : 0.9;
    ctx.stroke();
  }
}

/** 9. Strings: резонансные осциллографические струны. */
function renderStrings(f: FrameContext): void {
  const { ctx, w, h, state, spectrum, isAudible, isPaused, bassEnergy, midEnergy, palette } = f;
  const highEnergy = Math.max(readBand(spectrum, 18), readBand(spectrum, 24), readBand(spectrum, 28));
  const segs = Math.max(24, Math.floor(w / 10));

  const yRels = [0.26, 0.5, 0.74];
  const energies = [highEnergy, midEnergy, bassEnergy];
  const colors = [palette.tertiary, palette.secondary, palette.primary];
  const freqs = [16.0, 10.0, 5.5];
  const speeds = [2.2, 1.6, 1.1];
  const widths = [1.4, 1.8, 2.2];

  for (let s = 0; s < 3; s++) {
    const centerY = h * yRels[s];
    const amp = isAudible ? Math.min(h * 0.32, energies[s] * (h * 0.38) * 1.3 + 1.5) : 1;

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
    ctx.shadowBlur = isPaused ? 0 : 7;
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
 * Единый движок рендеринга 9 режимов аудио-визуализатора.
 * Используется на панели плеера и в интерактивном предпросмотре настроек.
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
