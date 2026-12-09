/**
 * GLSL ES 1.00 Liquid Ether fluid-curl shader and bevel-heightfield mask builder
 * for the L-MPV brand wordmark.
 */

import {
  EMPTY_SCREEN_BRAND_ASPECT,
  EMPTY_SCREEN_BRAND_VB_H,
  EMPTY_SCREEN_BRAND_VB_W,
  EMPTY_SCREEN_BRAND_VB_X,
  EMPTY_SCREEN_BRAND_VB_Y,
} from "../emptyScreenBrand";

export const BRAND_MASK_VB_X = EMPTY_SCREEN_BRAND_VB_X;
export const BRAND_MASK_VB_Y = EMPTY_SCREEN_BRAND_VB_Y;
export const BRAND_MASK_VB_W = EMPTY_SCREEN_BRAND_VB_W;
export const BRAND_MASK_VB_H = EMPTY_SCREEN_BRAND_VB_H;
export const BRAND_MASK_ASPECT = EMPTY_SCREEN_BRAND_ASPECT;

export const ETHER_VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;

void main() {
  v_uv = vec2(a_position.x * 0.5 + 0.5, 0.5 - a_position.y * 0.5);
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

export const ETHER_FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_uv;

uniform sampler2D u_maskTex;
uniform vec2 u_texelSize;
uniform float u_aspect;
uniform float u_time;
uniform vec2 u_pointer;
uniform vec2 u_pointerVel;
uniform float u_wakeEnergy;
uniform float u_reveal;
uniform vec3 u_accentColor;

vec3 mod289(vec3 x) {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

vec2 mod289(vec2 x) {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

vec3 permute(vec3 x) {
  return mod289(((x * 34.0) + 1.0) * x);
}

float snoise(vec2 v) {
  const vec4 C = vec4(
    0.211324865405187,
    0.366025403784439,
    -0.577350269189626,
    0.024390243902439
  );
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

/** Divergence-free 2D curl velocity field computed via finite differences of scalar potential. */
vec2 curlField(vec2 p, float t) {
  const float eps = 0.08;
  vec2 drift = vec2(t * 0.14, -t * 0.10);
  float n1 = snoise(p + vec2(0.0, eps) + drift);
  float n2 = snoise(p - vec2(0.0, eps) + drift);
  float n3 = snoise(p + vec2(eps, 0.0) + drift);
  float n4 = snoise(p - vec2(eps, 0.0) + drift);
  float dPsiDy = (n1 - n2) / (2.0 * eps);
  float dPsiDx = (n3 - n4) / (2.0 * eps);
  return vec2(dPsiDy, -dPsiDx);
}

/** Rotates an RGB color around the luma axis to generate harmonious aurora tones. */
vec3 hueShift(vec3 col, float angleRad) {
  const vec3 k = vec3(0.577350269);
  float cosA = cos(angleRad);
  float sinA = sin(angleRad);
  return clamp(
    col * cosA + cross(k, col) * sinA + k * dot(k, col) * (1.0 - cosA),
    0.0,
    1.0
  );
}

/** Evaluates broad, organic Liquid Ether plumes without high-frequency stripe wrapping. */
vec2 evalEtherPlumes(vec2 p, vec2 flowVel, float t) {
  vec2 driftA = vec2(t * 0.12, -t * 0.09);
  vec2 driftB = vec2(-t * 0.08, t * 0.11);
  float nA = snoise(p * 0.78 + flowVel * 0.55 - driftA);
  float nB = snoise(p * 0.48 - flowVel * 0.42 + driftB + vec2(4.3, 2.7));
  float plumeA = smoothstep(-0.52, 0.62, nA);
  float plumeB = smoothstep(-0.48, 0.65, nB);
  return vec2(plumeA, plumeB);
}

void main() {
  vec4 mask = texture2D(u_maskTex, v_uv);
  float lettersAlpha = mask.r;
  float hyphenAlpha = mask.g;
  float shapeAlpha = clamp(lettersAlpha + hyphenAlpha, 0.0, 1.0);

  if (shapeAlpha <= 0.002) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec2 stepUv = u_texelSize * 2.2;
  float bLeft = texture2D(u_maskTex, v_uv - vec2(stepUv.x, 0.0)).b;
  float bRight = texture2D(u_maskTex, v_uv + vec2(stepUv.x, 0.0)).b;
  float bUp = texture2D(u_maskTex, v_uv - vec2(0.0, stepUv.y)).b;
  float bDown = texture2D(u_maskTex, v_uv + vec2(0.0, stepUv.y)).b;

  vec2 rimStep = u_texelSize * 1.35;
  vec4 nL = texture2D(u_maskTex, v_uv - vec2(rimStep.x, 0.0));
  vec4 nR = texture2D(u_maskTex, v_uv + vec2(rimStep.x, 0.0));
  vec4 nU = texture2D(u_maskTex, v_uv - vec2(0.0, rimStep.y));
  vec4 nD = texture2D(u_maskTex, v_uv + vec2(0.0, rimStep.y));
  float minNeighborAlpha = min(
    min(clamp(nL.r + nL.g, 0.0, 1.0), clamp(nR.r + nR.g, 0.0, 1.0)),
    min(clamp(nU.r + nU.g, 0.0, 1.0), clamp(nD.r + nD.g, 0.0, 1.0))
  );
  float innerRim = clamp((1.0 - minNeighborAlpha) * shapeAlpha, 0.0, 1.0);

  vec2 bevelGrad = vec2(bRight - bLeft, bDown - bUp);
  float gradLen = length(bevelGrad);
  float curvature = clamp(gradLen * 2.4, 0.0, 1.0);

  // Broad spatial scale so fluid clouds span whole letters lazily
  vec2 refractOffset = bevelGrad * 0.08;
  vec2 p = (v_uv - 0.5) * vec2(u_aspect, 1.0) * 0.42 + refractOffset;
  vec2 ptrPos = (u_pointer - 0.5) * vec2(u_aspect, 1.0) * 0.42;

  float t = u_time * 0.24;
  vec2 flow1 = curlField(p * 0.55, t);
  vec2 flow2 = curlField(p * 0.92 + flow1 * 0.35, -t * 0.72);
  vec2 flowVel = flow1 * 0.60 + flow2 * 0.36;

  // Local cursor vortex disturbance + velocity wake
  vec2 toCursor = p - ptrPos;
  float cursorDistSq = dot(toCursor, toCursor);
  float cursorField = exp(-cursorDistSq * 4.5) * clamp(u_wakeEnergy, 0.0, 1.2);
  vec2 swirlVec = vec2(-toCursor.y, toCursor.x);
  flowVel += (swirlVec * 0.85 + u_pointerVel * 0.95) * cursorField;

  // Gentle optical dispersion across large fluid clouds and bevel edges
  float disp = 0.012 + 0.024 * curvature;
  vec2 dispDir = gradLen > 0.0005 ? bevelGrad / gradLen : vec2(0.7, 0.7);
  vec2 plumeR = evalEtherPlumes(p + dispDir * disp, flowVel, t);
  vec2 plumeG = evalEtherPlumes(p, flowVel, t);
  vec2 plumeB = evalEtherPlumes(p - dispDir * disp, flowVel, t);

  float densityR = clamp(plumeR.x * 0.64 + plumeR.y * 0.46, 0.0, 1.0);
  float densityG = clamp(plumeG.x * 0.64 + plumeG.y * 0.46, 0.0, 1.0);
  float densityB = clamp(plumeB.x * 0.64 + plumeB.y * 0.46, 0.0, 1.0);
  float flowSpeed = clamp(length(flowVel) * 0.38 + cursorField * 0.32, 0.0, 1.0);

  // Ethereal color clouds harmonious with active theme accent
  vec3 companionCool = hueShift(u_accentColor, -0.90);
  vec3 companionWarm = hueShift(u_accentColor, 0.85);
  vec3 deepVelvet = vec3(0.11, 0.13, 0.20) + u_accentColor * 0.12;
  vec3 silkWhite = vec3(0.95, 0.97, 1.0);

  vec3 cloudTint = mix(companionCool, companionWarm, clamp(plumeG.y * 0.85 + flow1.x * 0.20, 0.0, 1.0));
  cloudTint = mix(cloudTint, u_accentColor * 1.15, clamp(plumeG.x * 0.62, 0.0, 0.78));
  cloudTint = mix(cloudTint, silkWhite, smoothstep(0.66, 0.98, densityG) * 0.50);

  vec3 cloudRgb = vec3(
    mix(deepVelvet.r, cloudTint.r, clamp(0.26 + densityR * 0.82, 0.0, 1.0)),
    mix(deepVelvet.g, cloudTint.g, clamp(0.26 + densityG * 0.82, 0.0, 1.0)),
    mix(deepVelvet.b, cloudTint.b, clamp(0.26 + densityB * 0.82, 0.0, 1.0))
  );

  // Luminous soft glass contour and crest sheen
  float crestGlow = pow(clamp(densityG * 0.72 + flowSpeed * 0.25, 0.0, 1.0), 2.0);
  float keyLight = clamp(bevelGrad.x * 0.45 + bevelGrad.y * 0.80, 0.0, 1.0);
  vec3 rimGlowColor = mix(silkWhite, u_accentColor * 1.15, 0.32);
  float borderLight = innerRim * (0.44 + 0.22 * densityG) + curvature * 0.10 + keyLight * 0.16;

  vec3 letterColor = mix(silkWhite * 0.74, cloudRgb, 0.78) + rimGlowColor * borderLight + silkWhite * crestGlow * 0.18;
  vec3 hyphenColor = mix(u_accentColor * 0.56, u_accentColor * 1.24 + vec3(0.26), clamp(densityG * 0.82 + flowSpeed * 0.25, 0.0, 1.0)) + rimGlowColor * borderLight * 0.85;

  float hyphenWeight = clamp(hyphenAlpha / max(shapeAlpha, 0.0001), 0.0, 1.0);
  vec3 etherColor = clamp(mix(letterColor, hyphenColor, hyphenWeight), 0.0, 1.0);

  // Match the first-paint static SVG at u_reveal = 0 and dissolve smoothly into Liquid Ether
  vec3 staticRgb = mix(vec3(0.9725, 0.9804, 0.9882), u_accentColor, hyphenWeight);
  float staticAlpha = mix(shapeAlpha * 0.95, shapeAlpha, hyphenWeight);
  vec3 outColor = mix(staticRgb, etherColor, u_reveal);
  float outAlpha = mix(staticAlpha, shapeAlpha, u_reveal);

  gl_FragColor = vec4(outColor * outAlpha, outAlpha);
}
`;

/**
 * Separable 1D sliding-window box blur pass over a single-channel buffer.
 * Three iterations approximate a smooth Gaussian bevel dome without banding.
 */
function blurPass1D(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
  horizontal: boolean,
): void {
  const kernelSize = radius * 2 + 1;
  const invKernel = 1 / kernelSize;

  if (horizontal) {
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      let sum = src[rowOffset] * (radius + 1);
      for (let x = 1; x <= radius; x++) {
        sum += src[rowOffset + Math.min(width - 1, x)];
      }
      for (let x = 0; x < width; x++) {
        dst[rowOffset + x] = sum * invKernel;
        const removeIdx = Math.max(0, x - radius);
        const addIdx = Math.min(width - 1, x + radius + 1);
        sum += src[rowOffset + addIdx] - src[rowOffset + removeIdx];
      }
    }
  } else {
    for (let x = 0; x < width; x++) {
      let sum = src[x] * (radius + 1);
      for (let y = 1; y <= radius; y++) {
        sum += src[Math.min(height - 1, y) * width + x];
      }
      for (let y = 0; y < height; y++) {
        dst[y * width + x] = sum * invKernel;
        const removeIdx = Math.max(0, y - radius);
        const addIdx = Math.min(height - 1, y + radius + 1);
        sum += src[addIdx * width + x] - src[removeIdx * width + x];
      }
    }
  }
}

/**
 * Packs anti-aliased letter alpha (R), hyphen alpha (G), and a smooth 3D bevel
 * dome heightfield (B) into an RGBA byte buffer for WebGL upload.
 * Computes the bevel blur at half resolution (~8x faster CPU pass) with bilinear upsampling.
 */
export function buildEtherMaskPixels(
  lettersRgba: Uint8ClampedArray,
  hyphenRgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const pixelCount = width * height;
  const bw = Math.max(1, (width + 1) >> 1);
  const bh = Math.max(1, (height + 1) >> 1);
  const halfCount = bw * bh;
  const bufA = new Float32Array(halfCount);
  const bufB = new Float32Array(halfCount);

  for (let by = 0; by < bh; by++) {
    const sy0 = Math.min(height - 1, by * 2);
    const sy1 = Math.min(height - 1, sy0 + 1);
    const row0 = sy0 * width;
    const row1 = sy1 * width;
    const outRow = by * bw;
    for (let bx = 0; bx < bw; bx++) {
      const sx0 = Math.min(width - 1, bx * 2);
      const sx1 = Math.min(width - 1, sx0 + 1);
      const p00 = (row0 + sx0) * 4 + 3;
      const p01 = (row0 + sx1) * 4 + 3;
      const p10 = (row1 + sx0) * 4 + 3;
      const p11 = (row1 + sx1) * 4 + 3;
      const s00 = Math.min(255, lettersRgba[p00] + hyphenRgba[p00]);
      const s01 = Math.min(255, lettersRgba[p01] + hyphenRgba[p01]);
      const s10 = Math.min(255, lettersRgba[p10] + hyphenRgba[p10]);
      const s11 = Math.min(255, lettersRgba[p11] + hyphenRgba[p11]);
      bufA[outRow + bx] = (s00 + s01 + s10 + s11) * 0.25;
    }
  }

  const radius = Math.max(1, Math.round(bh * 0.065));
  for (let iter = 0; iter < 3; iter++) {
    blurPass1D(bufA, bufB, bw, bh, radius, true);
    blurPass1D(bufB, bufA, bw, bh, radius, false);
  }

  const packed = new Uint8Array(pixelCount * 4);
  for (let y = 0; y < height; y++) {
    const fy = y * 0.5;
    const by0 = Math.min(bh - 1, Math.floor(fy));
    const by1 = Math.min(bh - 1, by0 + 1);
    const wy = fy - by0;
    const iwy = 1 - wy;
    const rowA = by0 * bw;
    const rowB = by1 * bw;
    const outRow = y * width;

    for (let x = 0; x < width; x++) {
      const fx = x * 0.5;
      const bx0 = Math.min(bw - 1, Math.floor(fx));
      const bx1 = Math.min(bw - 1, bx0 + 1);
      const wx = fx - bx0;
      const top = bufA[rowA + bx0] * (1 - wx) + bufA[rowA + bx1] * wx;
      const bot = bufA[rowB + bx0] * (1 - wx) + bufA[rowB + bx1] * wx;
      const bevelVal = top * iwy + bot * wy;

      const idx4 = (outRow + x) * 4;
      packed[idx4] = lettersRgba[idx4 + 3];
      packed[idx4 + 1] = hyphenRgba[idx4 + 3];
      packed[idx4 + 2] = Math.max(0, Math.min(255, Math.round(bevelVal)));
      packed[idx4 + 3] = 255;
    }
  }
  return packed;
}
