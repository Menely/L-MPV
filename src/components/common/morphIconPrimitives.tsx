import React, { useEffect, useRef, useState } from "react";
import type { Transition } from "motion/react";

/** Мгновенный переход при отключённых анимациях (`html.no-animations`). */
export const INSTANT_TRANSITION: Transition = { duration: 0 };

/** Стандартная кривая плавного морфинга векторных иконок. */
export const MORPH_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/** Точный центр вращения и масштабирования внутри SVG 24×24 независимо от bbox элемента. */
export const SVG_CENTER_ORIGIN: React.CSSProperties = {
  transformOrigin: "12px 12px",
  transformBox: "view-box",
};

/**
 * Возвращает заданный переход, если анимации разрешены, либо мгновенный переход.
 */
export function resolveMorphTransition(
  motionAllowed: boolean,
  transition: Transition,
): Transition {
  return motionAllowed ? transition : INSTANT_TRANSITION;
}

const DEFAULT_SHOULD_COUNT = <T,>(prev: T, next: T) => prev !== next;

/**
 * Подсчитывает количество значимых изменений значения без срабатывания на первом рендере.
 * Используется поворотными иконками, которым нужен непрерывный угол (`turns * stepDeg`).
 */
export function useStepCounter<T>(
  value: T,
  shouldCount: (prev: T, next: T) => boolean = DEFAULT_SHOULD_COUNT,
): number {
  const [steps, setSteps] = useState(0);
  const prevRef = useRef<T>(value);
  const shouldCountRef = useRef(shouldCount);
  shouldCountRef.current = shouldCount;

  useEffect(() => {
    if (shouldCountRef.current(prevRef.current, value)) {
      setSteps((prev) => prev + 1);
    }
    prevRef.current = value;
  }, [value]);

  return steps;
}

/**
 * Пропсы универсального SVG-контейнера для контурных морфинг-иконок.
 */
export interface MorphStrokeSvgProps {
  /** Размер SVG-элемента в пикселях. */
  size: number;
  /** Толщина обводки контура. */
  strokeWidth?: number;
  /** Область координат SVG (по умолчанию `0 0 24 24`). */
  viewBox?: string;
  /** Дополнительный CSS-класс. */
  className?: string;
  /** Инлайн-стили SVG-элемента. */
  style?: React.CSSProperties;
  /** Дочерние векторные узлы. */
  children: React.ReactNode;
}

/**
 * Общая геометрическая оболочка контурных morph-иконок со скруглёнными штрихами
 * и единым `shapeRendering="geometricPrecision"`.
 */
export const MorphStrokeSvg: React.FC<MorphStrokeSvgProps> = ({
  size,
  strokeWidth = 2.15,
  viewBox = "0 0 24 24",
  className,
  style,
  children,
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox={viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    shapeRendering="geometricPrecision"
    className={className}
    aria-hidden="true"
    style={style}
  >
    {children}
  </svg>
);
