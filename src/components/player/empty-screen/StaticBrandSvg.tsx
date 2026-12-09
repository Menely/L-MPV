import { memo } from "react";
import {
  EMPTY_SCREEN_BRAND_HYPHEN_D,
  EMPTY_SCREEN_BRAND_LETTERS_D,
  EMPTY_SCREEN_BRAND_PADDED_VIEWBOX,
  EMPTY_SCREEN_BRAND_VB_H,
  EMPTY_SCREEN_BRAND_VB_W,
} from "../emptyScreenBrand";

/**
 * Lightweight vector fallback / instant first-paint L-MPV brand wordmark.
 * Dimensions and viewBox match `EtherBrandRenderer` 1-to-1 (`246.7 x 60.5`)
 * so the WebGL canvas takeover occurs with zero size or baseline shift.
 */
export const StaticBrandSvg = memo(function StaticBrandSvg() {
  return (
    <svg
      viewBox={EMPTY_SCREEN_BRAND_PADDED_VIEWBOX}
      width={EMPTY_SCREEN_BRAND_VB_W}
      height={EMPTY_SCREEN_BRAND_VB_H}
      role="img"
      aria-label="L-MPV"
    >
      <path d={EMPTY_SCREEN_BRAND_LETTERS_D} fill="currentColor" />
      <path
        d={EMPTY_SCREEN_BRAND_HYPHEN_D}
        className="empty-screen__hyphen"
      />
    </svg>
  );
});
