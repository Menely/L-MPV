import {
  GOOEY_MARGIN,
  GOOEY_MAX_DROPS,
  GOOEY_MAX_PILLS,
  GooeySimulation,
  getRailTravelDistance,
  parseCssColorToRgba,
  type GooeyRenderSnapshot,
  type RailRect,
} from "./gooeyPhysics";
import { readRailPaddingSize } from "./railGeometry";

export const GOOEY_CANVAS_CLASS = "selection-rail__goo-canvas";

const MAX_GL_POOL = 2;

const VERTEX_SHADER = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

// Direct adaptation of React Bits GooeyNav's SDF shader with per-pill corner radius support
// so resting tabs match L-MPV button radii while shrinking pills round into liquid beads.
const FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec2 uSize;
uniform float uRatio;
uniform vec4 uPills[${GOOEY_MAX_PILLS}];
uniform float uRadii[${GOOEY_MAX_PILLS}];
uniform vec4 uDrops[${GOOEY_MAX_DROPS}];
uniform vec2 uTails[${GOOEY_MAX_DROPS}];
uniform int uCount;
uniform float uSmooth;
uniform vec4 uPill;

out vec4 outColor;

float sdRoundedPill(vec2 p, vec4 box, float r) {
  vec2 extent = max(box.zw, vec2(0.0));
  float cr = clamp(r, 0.0, min(extent.x, extent.y));
  vec2 q = abs(p - box.xy) - extent + cr;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cr;
}

float sdCapsule(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = max(dot(ba, ba), 0.0001);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h) - r;
}

float smoothUnion(float a, float b, float k) {
  float safeK = max(k, 0.001);
  float h = clamp(0.5 + 0.5 * (b - a) / safeK, 0.0, 1.0);
  return mix(b, a, h) - safeK * h * (1.0 - h);
}

float field(vec2 p) {
  float d = 1e5;
  for (int i = 0; i < ${GOOEY_MAX_PILLS}; i++) {
    vec4 pill = uPills[i];
    if (pill.z <= 0.0) continue;
    d = smoothUnion(d, sdRoundedPill(p, pill, uRadii[i]), uSmooth);
  }
  for (int i = 0; i < ${GOOEY_MAX_DROPS}; i++) {
    if (i >= uCount) break;
    vec4 drop = uDrops[i];
    if (drop.z <= 0.0) continue;
    float dd = sdCapsule(p, drop.xy, drop.xy - uTails[i], drop.z);
    if (dd > d + uSmooth) continue;
    d = smoothUnion(d, dd, uSmooth);
  }
  return d;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uRatio - gl_FragCoord.y) / max(uRatio, 0.001);
  float d = field(p);
  float aa = max(fwidth(d), 0.35);
  float body = clamp(0.5 - d / aa, 0.0, 1.0);

  // Match the native translucent selection pill cleanly (no white edge sheen, outline, or shadow).
  float bodyMask = body * uPill.a;
  outColor = vec4(uPill.rgb * bodyMask, bodyMask);
}
`;

const UNIFORM_NAMES = [
  "uSize",
  "uRatio",
  "uPills",
  "uRadii",
  "uDrops",
  "uTails",
  "uCount",
  "uSmooth",
  "uPill",
] as const;

type UniformName = (typeof UNIFORM_NAMES)[number];

interface GooeyPipeline {
  program: WebGLProgram;
  buffer: WebGLBuffer;
  positionLoc: number;
  uniforms: Record<UniformName, WebGLUniformLocation | null>;
}

interface PoolEntry {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  pipeline: GooeyPipeline;
  owner: symbol | null;
  lost: boolean;
}

const pool: PoolEntry[] = [];
let webglUnavailable = false;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function buildPipeline(gl: WebGL2RenderingContext): GooeyPipeline | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
  for (let i = 0; i < UNIFORM_NAMES.length; i += 1) {
    const name = UNIFORM_NAMES[i];
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return {
    program,
    buffer,
    positionLoc: gl.getAttribLocation(program, "aPosition"),
    uniforms,
  };
}

function createPoolEntry(): PoolEntry | null {
  if (webglUnavailable || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.className = GOOEY_CANVAS_CLASS;
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.left = `${-GOOEY_MARGIN}px`;
  canvas.style.top = `${-GOOEY_MARGIN}px`;
  canvas.style.pointerEvents = "none";

  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
  });
  if (!gl) {
    webglUnavailable = true;
    return null;
  }
  const pipeline = buildPipeline(gl);
  if (!pipeline) {
    webglUnavailable = true;
    return null;
  }

  const entry: PoolEntry = { canvas, gl, pipeline, owner: null, lost: false };
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    entry.lost = true;
    const idx = pool.indexOf(entry);
    if (idx !== -1) pool.splice(idx, 1);
  });
  pool.push(entry);
  return entry;
}

function acquirePoolEntry(owner: symbol): PoolEntry | null {
  for (let i = pool.length - 1; i >= 0; i -= 1) {
    if (pool[i].lost) {
      pool.splice(i, 1);
    }
  }
  const existing = pool.find((item) => item.owner === owner);
  if (existing) return existing;
  const free = pool.find((item) => item.owner === null);
  if (free) {
    free.owner = owner;
    return free;
  }
  if (pool.length < MAX_GL_POOL) {
    const created = createPoolEntry();
    if (created) {
      created.owner = owner;
      return created;
    }
  }
  return null;
}

function releasePoolEntry(entry: PoolEntry | null, owner: symbol): void {
  if (!entry || entry.owner !== owner) return;
  if (!entry.lost) {
    entry.gl.clearColor(0, 0, 0, 0);
    entry.gl.clear(entry.gl.COLOR_BUFFER_BIT);
  }
  if (entry.canvas.parentNode) {
    entry.canvas.parentNode.removeChild(entry.canvas);
  }
  entry.owner = null;
}

export interface GooeyAnimationHandle {
  play: (fromKey: string, fromRect: RailRect, toKey: string, toRect: RailRect) => boolean;
  cancel: (restoreMarker: boolean) => void;
  isActive: () => boolean;
  dispose: () => void;
}

/**
 * Manages transient WebGL2 liquid gooey playback for a single `SelectionRail`.
 * Idle rails hold zero WebGL contexts; contexts are borrowed from a tiny shared pool
 * only for the duration of an active transition and returned immediately upon settle.
 */
export function createGooeyAnimationHandle(
  root: HTMLDivElement,
  marker: HTMLSpanElement,
): GooeyAnimationHandle {
  const owner = Symbol("gooey-rail");
  const sim = new GooeySimulation();
  const pillData = new Float32Array(GOOEY_MAX_PILLS * 4);
  const radiiData = new Float32Array(GOOEY_MAX_PILLS);
  const dropData = new Float32Array(GOOEY_MAX_DROPS * 4);
  const tailData = new Float32Array(GOOEY_MAX_DROPS * 2);

  let activeEntry: PoolEntry | null = null;
  let rafId = 0;
  let viewWidth = 0;
  let viewHeight = 0;
  let ratio = 1;
  let pillRgba: [number, number, number, number] = [0.77, 0.71, 0.99, 0.16];
  let subtleRgba: [number, number, number, number] = [0.77, 0.71, 0.99, 0.16];
  let hoverRgba: [number, number, number, number] = [0.77, 0.71, 0.99, 0.22];
  let pointerWatching = false;

  const isSelectedHovered = (): boolean => {
    try {
      return root.matches(
        ':has(> :is([aria-current="true"], [aria-selected="true"], [aria-pressed="true"]):hover)',
      );
    } catch {
      return false;
    }
  };

  const updateActivePillColor = (): void => {
    pillRgba = isSelectedHovered() ? hoverRgba : subtleRgba;
  };

  const syncThemeUniforms = (): void => {
    const prevBg = marker.style.backgroundColor;
    try {
      marker.style.backgroundColor = "var(--surface-accent-subtle)";
      const subtle = parseCssColorToRgba(getComputedStyle(marker).backgroundColor);
      marker.style.backgroundColor = "var(--surface-accent-hover)";
      const hover = parseCssColorToRgba(getComputedStyle(marker).backgroundColor);
      if (subtle[3] > 0.02) {
        subtleRgba = subtle;
      } else {
        const [r, g, b] = parseCssColorToRgba(getComputedStyle(root).getPropertyValue("--accent"));
        subtleRgba = [r, g, b, 0.16];
      }
      hoverRgba = hover[3] > 0.02 ? hover : [subtleRgba[0], subtleRgba[1], subtleRgba[2], Math.min(1, subtleRgba[3] + 0.06)];
    } finally {
      marker.style.backgroundColor = prevBg;
    }
    updateActivePillColor();
  };

  const detachPointerListeners = (): void => {
    if (!pointerWatching) return;
    pointerWatching = false;
    root.removeEventListener("pointerover", updateActivePillColor);
    root.removeEventListener("pointerout", updateActivePillColor);
    root.removeEventListener("pointerleave", updateActivePillColor);
  };

  const attachPointerListeners = (): void => {
    if (pointerWatching) return;
    pointerWatching = true;
    root.addEventListener("pointerover", updateActivePillColor);
    root.addEventListener("pointerout", updateActivePillColor);
    root.addEventListener("pointerleave", updateActivePillColor);
  };

  const syncCanvasBounds = (entry: PoolEntry): void => {
    const paddingSize = readRailPaddingSize(root);
    viewWidth = paddingSize.width;
    viewHeight = paddingSize.height;
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    const outerW = viewWidth + GOOEY_MARGIN * 2;
    const outerH = viewHeight + GOOEY_MARGIN * 2;
    entry.canvas.style.width = `${outerW}px`;
    entry.canvas.style.height = `${outerH}px`;
    const pxW = Math.max(1, Math.round(outerW * ratio));
    const pxH = Math.max(1, Math.round(outerH * ratio));
    if (entry.canvas.width !== pxW || entry.canvas.height !== pxH) {
      entry.canvas.width = pxW;
      entry.canvas.height = pxH;
    }
  };

  const drawSnapshot = (entry: PoolEntry, snap: GooeyRenderSnapshot): void => {
    if (entry.lost) return;
    let pillCount = 0;
    for (let i = 0; i < snap.boxes.length && pillCount < GOOEY_MAX_PILLS; i += 1) {
      const box = snap.boxes[i];
      pillData[pillCount * 4] = box.cx + GOOEY_MARGIN;
      pillData[pillCount * 4 + 1] = box.cy + GOOEY_MARGIN;
      pillData[pillCount * 4 + 2] = box.hw;
      pillData[pillCount * 4 + 3] = box.hh;
      radiiData[pillCount] = box.r;
      pillCount += 1;
    }
    pillData.fill(0, pillCount * 4);
    radiiData.fill(0, pillCount);

    let dropCount = 0;
    for (let i = 0; i < snap.drops.length && dropCount < GOOEY_MAX_DROPS; i += 1) {
      const drop = snap.drops[i];
      dropData[dropCount * 4] = drop.x + GOOEY_MARGIN;
      dropData[dropCount * 4 + 1] = drop.y + GOOEY_MARGIN;
      dropData[dropCount * 4 + 2] = drop.r;
      dropData[dropCount * 4 + 3] = 0;
      tailData[dropCount * 2] = drop.tx;
      tailData[dropCount * 2 + 1] = drop.ty;
      dropCount += 1;
    }

    const { gl, pipeline, canvas } = entry;
    const outerW = viewWidth + GOOEY_MARGIN * 2;
    const outerH = viewHeight + GOOEY_MARGIN * 2;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(pipeline.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, pipeline.buffer);
    gl.enableVertexAttribArray(pipeline.positionLoc);
    gl.vertexAttribPointer(pipeline.positionLoc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(pipeline.uniforms.uSize, outerW, outerH);
    gl.uniform1f(pipeline.uniforms.uRatio, canvas.width / Math.max(1, outerW));
    gl.uniform4fv(pipeline.uniforms.uPills, pillData);
    gl.uniform1fv(pipeline.uniforms.uRadii, radiiData);
    gl.uniform4fv(pipeline.uniforms.uDrops, dropData);
    gl.uniform2fv(pipeline.uniforms.uTails, tailData);
    gl.uniform1i(pipeline.uniforms.uCount, dropCount);
    gl.uniform1f(pipeline.uniforms.uSmooth, snap.smooth);
    gl.uniform4f(pipeline.uniforms.uPill, pillRgba[0], pillRgba[1], pillRgba[2], pillRgba[3]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const stop = (restoreMarker: boolean): void => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    detachPointerListeners();
    releasePoolEntry(activeEntry, owner);
    activeEntry = null;
    if (restoreMarker) {
      marker.style.opacity = "";
    }
  };

  const tick = (nowMs: number): void => {
    rafId = 0;
    if (!activeEntry || activeEntry.lost) {
      stop(true);
      return;
    }
    const snap = sim.step(nowMs);
    drawSnapshot(activeEntry, snap);
    if (snap.settled) {
      stop(true);
      return;
    }
    rafId = window.requestAnimationFrame(tick);
  };

  return {
    isActive() {
      return activeEntry !== null;
    },

    cancel(restoreMarker: boolean) {
      stop(restoreMarker);
    },

    play(fromKey, fromRect, toKey, toRect) {
      const dist = getRailTravelDistance(fromRect, toRect);
      if (dist < 2 || fromRect.w <= 1 || fromRect.h <= 1 || toRect.w <= 1 || toRect.h <= 1) {
        stop(true);
        return false;
      }

      const entry = acquirePoolEntry(owner);
      if (!entry) {
        stop(true);
        return false;
      }

      activeEntry = entry;
      syncThemeUniforms();
      attachPointerListeners();
      syncCanvasBounds(entry);
      if (entry.canvas.parentNode !== root) {
        root.insertBefore(entry.canvas, marker);
      }

      const nowMs = performance.now();
      sim.transitionTo(fromKey, fromRect, toKey, toRect, nowMs);

      // Hide resting CSS marker only after WebGL2 renders frame 0 synchronously.
      const initialSnap = sim.step(nowMs);
      drawSnapshot(entry, initialSnap);
      if (initialSnap.settled) {
        stop(true);
        return false;
      }
      marker.style.opacity = "0";

      if (rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      }
      return true;
    },

    dispose() {
      stop(true);
    },
  };
}
