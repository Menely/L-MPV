import { useState, useEffect, useRef, useCallback } from "react";
import { getActiveUiScale } from "../../../theme/tokens";
import {
  DEFAULT_MODAL_WIDTH,
  TECH_MODAL_DEFAULT_WIDTH,
  TECH_MODAL_MIN_WIDTH,
  MIN_MODAL_WIDTH,
  DEFAULT_OFFSET_X,
  MODAL_WIDTH_KEY,
  MODAL_OFFSET_X_KEY,
  getInitialWidth,
  getInitialOffsetX,
  type SubtitleViewMode,
} from "../subtitleTypes";

/**
 * Subtitle window geometry: width (left-edge resize) and horizontal
 * offset (header drag) persisted in localStorage.
 * Includes auto-adaptation of geometry for technical mode (widening the window).
 * Guaranteed to clean up window listeners and cursor on unmount.
 */
export function useModalGeometry(initialViewMode: SubtitleViewMode = "normal") {
  const [modalWidth, setModalWidth] = useState<number>(() => {
    const w = getInitialWidth();
    if (initialViewMode === "technical" && w < TECH_MODAL_MIN_WIDTH) {
      return TECH_MODAL_DEFAULT_WIDTH;
    }
    return w;
  });
  const [offsetX, setOffsetX] = useState<number>(getInitialOffsetX);
  const [isResizing, setIsResizing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isAutoAdapting, setIsAutoAdapting] = useState(false);

  const viewModeRef = useRef<SubtitleViewMode>(initialViewMode);

  const modalWidthRef = useRef(modalWidth);
  modalWidthRef.current = modalWidth;

  const offsetXRef = useRef(offsetX);
  offsetXRef.current = offsetX;

  // Active drag/resize handlers for guaranteed cleanup on unmount.
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const autoAdaptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      // Abort unfinished drag/resize: otherwise window listeners and cursor will get stuck.
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (autoAdaptTimerRef.current) {
        clearTimeout(autoAdaptTimerRef.current);
        autoAdaptTimerRef.current = null;
      }
    };
  }, []);

  /**
   * Adapts window geometry to the selected display mode.
   * When switching to technical mode, ensures sufficient window width
   * for comfortable reading of extended metadata, styles, and raw code.
   */
  const adaptWidthForMode = useCallback((targetMode: SubtitleViewMode) => {
    viewModeRef.current = targetMode;
    if (targetMode === "technical") {
      const zoom = getActiveUiScale();
      const maxAvailableWidth = Math.max(
        TECH_MODAL_MIN_WIDTH,
        window.innerWidth / zoom - 28
      );
      if (modalWidthRef.current < TECH_MODAL_MIN_WIDTH) {
        const targetWidth = Math.min(TECH_MODAL_DEFAULT_WIDTH, maxAvailableWidth);
        const maxOffset = window.innerWidth / zoom - targetWidth - 14;
        if (offsetXRef.current > maxOffset) {
          const clampedOffset = Math.max(8, Math.round(maxOffset));
          setOffsetX(clampedOffset);
          try {
            localStorage.setItem(MODAL_OFFSET_X_KEY, clampedOffset.toString());
          } catch (err) {
            console.error("Ошибка сохранения смещения окна:", err);
          }
        }
        setIsAutoAdapting(true);
        setModalWidth(targetWidth);
        try {
          localStorage.setItem(MODAL_WIDTH_KEY, targetWidth.toString());
        } catch (err) {
          console.error("Ошибка сохранения ширины окна:", err);
        }
        if (autoAdaptTimerRef.current) {
          clearTimeout(autoAdaptTimerRef.current);
        }
        autoAdaptTimerRef.current = setTimeout(() => {
          setIsAutoAdapting(false);
          autoAdaptTimerRef.current = null;
        }, 240);
      }
    }
  }, []);

  /**
   * Left edge dragging (resizing window width left/right).
   */
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startWidth = modalWidthRef.current;
    const zoom = getActiveUiScale();
    const minW =
      viewModeRef.current === "technical"
        ? TECH_MODAL_MIN_WIDTH
        : MIN_MODAL_WIDTH;

    setIsResizing(true);
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";

    let latestWidth = startWidth;
    let rafId: number | null = null;

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = (startX - moveEvent.clientX) / zoom;
      const maxAvailableWidth = window.innerWidth / zoom - (offsetXRef.current + 14);
      const effectiveMax = Math.max(minW, maxAvailableWidth);
      const clamped = Math.min(
        effectiveMax,
        Math.max(minW, Math.round(startWidth + deltaX))
      );
      latestWidth = clamped;

      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setModalWidth(latestWidth);
        });
      }
    };

    const onMouseUp = () => {
      setIsResizing(false);
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;

      try {
        localStorage.setItem(MODAL_WIDTH_KEY, latestWidth.toString());
      } catch (err) {
        console.error("Ошибка сохранения ширины окна субтитров:", err);
      }
    };

    const cleanup = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      setIsResizing(false);
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, []);

  /**
   * Reset width on double-click of resize handle (respecting current mode).
   */
  const handleResetWidth = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const defaultW =
      viewModeRef.current === "technical"
        ? TECH_MODAL_DEFAULT_WIDTH
        : DEFAULT_MODAL_WIDTH;
    setModalWidth(defaultW);
    try {
      localStorage.setItem(MODAL_WIDTH_KEY, defaultW.toString());
    } catch (err) {
      console.error(err);
    }
  }, []);

  /**
   * Horizontal dragging of the entire window by its header (sideways shift).
   */
  const handleDragHeaderStart = useCallback((e: React.MouseEvent) => {
    // React only to left mouse button clicks and only on the header itself, not its buttons
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input")) return;

    e.preventDefault();
    const startMouseX = e.clientX;
    const startOffsetX = offsetXRef.current;
    const zoom = getActiveUiScale();

    setIsDragging(true);
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";

    let latestOffset = startOffsetX;
    let rafId: number | null = null;

    const onMouseMove = (moveEvent: MouseEvent) => {
      // Moving mouse right decreases right offset; moving left increases right offset
      const deltaX = (startMouseX - moveEvent.clientX) / zoom;
      const maxOffset = window.innerWidth / zoom - modalWidthRef.current - 14;
      const clampedOffset = Math.max(
        8,
        Math.min(Math.max(8, maxOffset), Math.round(startOffsetX + deltaX))
      );
      latestOffset = clampedOffset;

      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setOffsetX(latestOffset);
        });
      }
    };

    const onMouseUp = () => {
      setIsDragging(false);
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;

      try {
        localStorage.setItem(MODAL_OFFSET_X_KEY, latestOffset.toString());
      } catch (err) {
        console.error("Ошибка сохранения смещения окна субтитров:", err);
      }
    };

    const cleanup = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      setIsDragging(false);
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, []);

  /**
   * Reset horizontal position on double-click of header.
   */
  const handleResetPosition = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input")) return;
    setOffsetX(DEFAULT_OFFSET_X);
    try {
      localStorage.setItem(MODAL_OFFSET_X_KEY, DEFAULT_OFFSET_X.toString());
    } catch (err) {
      console.error(err);
    }
  }, []);

  return {
    modalWidth,
    offsetX,
    isResizing,
    isDragging,
    isAutoAdapting,
    adaptWidthForMode,
    handleResizeStart,
    handleResetWidth,
    handleDragHeaderStart,
    handleResetPosition,
  };
}
