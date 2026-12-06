import React, { useId } from "react";
import {
  APP_ICON_GRADIENT_COORDS,
  APP_ICON_PATH_D,
  APP_ICON_VIEWBOX,
  getAppIconPreset,
  useAppIconVariant,
  type AppIconVariantId,
} from "../../../theme/appIcons";

interface AppLogoIconProps {
  size?: number;
  /** Passing a solid color explicitly (e.g. "currentColor") disables the gradient. */
  color?: string;
  /** Specific colorway for preview; if omitted, uses the active player colorway. */
  variant?: AppIconVariantId;
  className?: string;
}

/**
 * Signature L-MPV player logo icon (vector SVG from assets/app-icon-svg.svg).
 * Supports the dynamic gradient colorway selected in settings.
 */
export const AppLogoIcon: React.FC<AppLogoIconProps> = React.memo(({
  size = 22,
  color,
  variant,
  className,
}) => {
  const activeVariant = useAppIconVariant();
  const gradientRawId = useId();
  const gradientId = `lmpv-logo-grad-${gradientRawId.replace(/:/g, "")}`;

  const effectiveVariant = variant ?? activeVariant;
  const preset = getAppIconPreset(effectiveVariant);
  const directSolidColor = Boolean(color) && !variant ? color : preset.solidColor;
  const stops = preset.stops ?? [];

  return (
    <svg
      width={size}
      height={size}
      viewBox={APP_ICON_VIEWBOX}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={{ display: "block", flexShrink: 0 }}
    >
      {!directSolidColor && (
        <defs>
          <linearGradient
            id={gradientId}
            x1={APP_ICON_GRADIENT_COORDS.x1}
            y1={APP_ICON_GRADIENT_COORDS.y1}
            x2={APP_ICON_GRADIENT_COORDS.x2}
            y2={APP_ICON_GRADIENT_COORDS.y2}
            gradientUnits="userSpaceOnUse"
          >
            {stops.map((stop, idx) => (
              <stop key={idx} offset={stop.offset} stopColor={stop.color} />
            ))}
          </linearGradient>
        </defs>
      )}
      <path
        fill={directSolidColor ?? `url(#${gradientId})`}
        d={APP_ICON_PATH_D}
      />
    </svg>
  );
});

AppLogoIcon.displayName = "AppLogoIcon";
