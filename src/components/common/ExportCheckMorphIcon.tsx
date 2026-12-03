import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import {
  MORPH_EASE,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
} from "./morphIconPrimitives";

export interface ExportCheckMorphIconProps {
  /** Флаг успешного завершения экспорта (true = зелёная галочка Check). */
  exported: boolean;
  /** Вариант исходной иконки: `"image"` для PNG или `"download"` для JSON. */
  variant: "image" | "download";
  /** Размер SVG-иконки в пикселях (по умолчанию 16). */
  size?: number;
  /** Толщина обводки контура (по умолчанию 2.35). */
  strokeWidth?: number;
  /** Цвет состояния подтверждения (по умолчанию var(--success-text)). */
  exportedColor?: string;
}

const PATH_TRANSITION: Transition = {
  duration: 0.28,
  ease: MORPH_EASE,
};

const POP_SPRING: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 22,
  mass: 0.65,
};

/**
 * Анимированная морф-иконка экспорта (`Image` / `Download` <-> `Check`):
 * при успешном сохранении файла плавно перетекает в зелёную галочку с пружинным импульсом.
 */
export const ExportCheckMorphIcon: React.FC<ExportCheckMorphIconProps> = React.memo(
  ({
    exported,
    variant,
    size = 16,
    strokeWidth = 2.35,
    exportedColor = "var(--success-text)",
  }) => {
    const motionAllowed = useMotionAllowed();
    const pathTransition = resolveMorphTransition(motionAllowed, PATH_TRANSITION);
    const popTransition = resolveMorphTransition(motionAllowed, POP_SPRING);

    return (
      <m.svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={exported ? Math.max(strokeWidth, 2.75) : strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        shapeRendering="geometricPrecision"
        aria-hidden="true"
        initial={false}
        animate={{
          scale: exported ? 1.12 : 1,
        }}
        style={{
          display: "block",
          color: exported ? exportedColor : "currentColor",
          transition: "color 0.22s ease",
          ...SVG_CENTER_ORIGIN,
        }}
        transition={popTransition}
      >
        {/* Исходная иконка до завершения экспорта */}
        <m.g
          initial={false}
          animate={{
            opacity: exported ? 0 : 1,
            scale: exported ? 0.55 : 1,
          }}
          transition={pathTransition}
          style={SVG_CENTER_ORIGIN}
        >
          {variant === "image" ? (
            <>
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <circle cx="9" cy="9" r="1.5" />
              <path d="m21 15-3.5-3.5a2 2 0 0 0-2.8 0L6 21" />
            </>
          ) : (
            <>
              <path d="M12 3v12" />
              <path d="m7 11 5 5 5-5" />
              <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </>
          )}
        </m.g>

        {/* Галочка подтверждения экспорта */}
        <m.path
          d="M 5 12.8 L 9.8 17.6 L 19.2 7.2"
          initial={false}
          animate={{
            pathLength: exported ? 1 : 0,
            opacity: exported ? 1 : 0,
            scale: exported ? 1 : 0.65,
          }}
          transition={pathTransition}
          style={SVG_CENTER_ORIGIN}
        />
      </m.svg>
    );
  },
);

ExportCheckMorphIcon.displayName = "ExportCheckMorphIcon";
