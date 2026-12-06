/**
 * @file index.ts
 * @description Public API for the Ambient / AmbiLight screen illumination subsystem.
 */

export { AmbientOverlay, type AmbientOverlayProps } from "./AmbientOverlay";
export { AmbilightShadowRenderer, renderAmbilightShadowMask } from "./AmbilightRenderer";
export {
  MAX_MASK_DIMENSION,
  computeMaskBufferSize,
  areAmbientLayoutsEqual,
  hasVisibleBars,
} from "./falloffMath";
