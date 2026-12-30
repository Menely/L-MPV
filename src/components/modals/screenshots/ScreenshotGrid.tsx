import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as m from "motion/react-m";
import { ScreenshotCard } from "./ScreenshotCard";
import type { ScreenshotFileItem, ScreenshotGridCols } from "./types";

const GRID_GAP_PX = 8;
const CARD_BORDER_PX = 2;
const VIRTUALIZE_THRESHOLD = 48;
const OVERSCAN_ROWS = 3;
const UI_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface ScreenshotGridProps {
  gridKey: string;
  files: ScreenshotFileItem[];
  cols: ScreenshotGridCols;
  isNarrowViewport: boolean;
  hidden: boolean;
  motionAllowed: boolean;
  locale: string;
  multiSelect: boolean;
  selectedPaths: Set<string>;
  copyTitle: string;
  explorerTitle: string;
  deleteTitle: string;
  acquireThumbnail: (file: ScreenshotFileItem) => string | null;
  releaseThumbnail: (file: ScreenshotFileItem) => void;
  loadThumbnail: (file: ScreenshotFileItem, isCancelled: () => boolean) => Promise<string>;
  onCardClick: (file: ScreenshotFileItem) => void;
  onDragOut?: (file: ScreenshotFileItem) => void;
  onCopy: (file: ScreenshotFileItem) => void;
  onReveal: (file: ScreenshotFileItem) => void;
  onDelete: (file: ScreenshotFileItem) => void;
}

/**
 * Row-virtualized screenshot grid (engaged smoothly once file counts exceed
 * a single screen) with scroll restoration across stage viewer transitions.
 */
export function ScreenshotGrid({
  gridKey,
  files,
  cols,
  isNarrowViewport,
  hidden,
  motionAllowed,
  locale,
  multiSelect,
  selectedPaths,
  copyTitle,
  explorerTitle,
  deleteTitle,
  acquireThumbnail,
  releaseThumbnail,
  loadThumbnail,
  onCardClick,
  onDragOut,
  onCopy,
  onReveal,
  onDelete,
}: ScreenshotGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const savedScrollTopRef = useRef(0);
  const prevGridKeyRef = useRef(gridKey);

  const [viewport, setViewport] = useState<{
    scrollTop: number;
    clientHeight: number;
    gridWidth: number;
  }>({
    scrollTop: 0,
    clientHeight: 520,
    gridWidth: 0,
  });

  // Reset scroll cleanly when navigating folders / changing sort, but preserve it while StageViewer opens.
  useLayoutEffect(() => {
    if (prevGridKeyRef.current !== gridKey) {
      prevGridKeyRef.current = gridKey;
      savedScrollTopRef.current = 0;
      const el = scrollRef.current;
      if (el) el.scrollTop = 0;
      setViewport((prev) => ({ ...prev, scrollTop: 0 }));
    }
  }, [gridKey]);

  useLayoutEffect(() => {
    if (hidden) return;
    const scrollEl = scrollRef.current;
    const trackEl = trackRef.current;
    if (!scrollEl || !trackEl) return;
    if (Math.abs(scrollEl.scrollTop - savedScrollTopRef.current) > 1) {
      scrollEl.scrollTop = savedScrollTopRef.current;
    }
    setViewport({
      scrollTop: scrollEl.scrollTop,
      clientHeight: scrollEl.clientHeight || 520,
      gridWidth: trackEl.clientWidth,
    });
  }, [hidden, files.length, cols, isNarrowViewport]);

  useEffect(() => {
    const scrollEl = scrollRef.current;
    const trackEl = trackRef.current;
    if (!scrollEl || !trackEl || typeof ResizeObserver === "undefined") return;

    const measure = () => {
      if (hidden) return;
      setViewport({
        scrollTop: scrollEl.scrollTop,
        clientHeight: scrollEl.clientHeight || 520,
        gridWidth: trackEl.clientWidth,
      });
    };

    const ro = new ResizeObserver(measure);
    ro.observe(scrollEl);
    ro.observe(trackEl);
    return () => {
      ro.disconnect();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [hidden]);

  const handleScroll = useCallback(() => {
    const scrollEl = scrollRef.current;
    if (scrollEl) {
      savedScrollTopRef.current = scrollEl.scrollTop;
    }
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const el = scrollRef.current;
      const trackEl = trackRef.current;
      if (!el || !trackEl || hidden) return;
      savedScrollTopRef.current = el.scrollTop;
      setViewport({
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight || 520,
        gridWidth: trackEl.clientWidth,
      });
    });
  }, [hidden]);

  const effectiveCols = isNarrowViewport ? 2 : cols;
  const shouldVirtualize = files.length > VIRTUALIZE_THRESHOLD && viewport.gridWidth > 0;

  let startIdx = 0;
  let endIdx = files.length - 1;
  let topSpacerPx = 0;
  let bottomSpacerPx = 0;

  if (shouldVirtualize) {
    const totalRows = Math.ceil(files.length / effectiveCols);
    const cardOuterW =
      (viewport.gridWidth - (effectiveCols - 1) * GRID_GAP_PX) / effectiveCols;
    const cardMediaW = Math.max(0, cardOuterW - CARD_BORDER_PX);
    const cardOuterH = cardMediaW * (9 / 16) + CARD_BORDER_PX;
    const rowStride = Math.max(1, cardOuterH + GRID_GAP_PX);
    const totalContentH = Math.max(0, totalRows * cardOuterH + Math.max(0, totalRows - 1) * GRID_GAP_PX);
    const clampedScrollTop = Math.min(
      viewport.scrollTop,
      Math.max(0, totalContentH - viewport.clientHeight),
    );

    const endRow = Math.min(
      totalRows - 1,
      Math.ceil((clampedScrollTop + viewport.clientHeight) / rowStride) + OVERSCAN_ROWS,
    );
    const startRow = Math.max(
      0,
      Math.min(endRow, Math.floor(clampedScrollTop / rowStride) - OVERSCAN_ROWS),
    );

    topSpacerPx = Math.max(0, startRow * rowStride);
    bottomSpacerPx = Math.max(0, (totalRows - 1 - endRow) * rowStride);
    startIdx = startRow * effectiveCols;
    endIdx = Math.min(files.length - 1, (endRow + 1) * effectiveCols - 1);
  }

  const visibleSlice = shouldVirtualize ? files.slice(startIdx, endIdx + 1) : files;
  const isAtTop = viewport.scrollTop <= 8;

  return (
    <div
      ref={scrollRef}
      data-lg-mutation="scroll" className="screenshots-grid-scroll"
      onScroll={handleScroll}
    >
      <div ref={trackRef} className="screenshots-grid-track">
        {topSpacerPx > 0 && (
          <div style={{ height: `${topSpacerPx}px` }} aria-hidden="true" />
        )}

        <m.div
          key={gridKey}
          className="screenshots-grid"
          style={{ ["--screenshots-cols" as string]: cols }}
          initial={motionAllowed ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={motionAllowed ? { duration: 0.14, ease: UI_EASE } : { duration: 0 }}
        >
          {visibleSlice.map((file, localIdx) => {
            const absIdx = startIdx + localIdx;
            return (
              <ScreenshotCard
                key={`${file.rel_path}:${file.modified_ms}:${file.size_bytes}`}
                file={file}
                index={absIdx}
                animateEnter={motionAllowed && isAtTop && absIdx < 12}
                locale={locale}
                multiSelect={multiSelect}
                selected={selectedPaths.has(file.rel_path)}
                copyTitle={copyTitle}
                explorerTitle={explorerTitle}
                deleteTitle={deleteTitle}
                acquireThumbnail={acquireThumbnail}
                releaseThumbnail={releaseThumbnail}
                loadThumbnail={loadThumbnail}
                onCardClick={onCardClick}
                onDragOut={onDragOut}
                onCopy={onCopy}
                onReveal={onReveal}
                onDelete={onDelete}
              />
            );
          })}
        </m.div>

        {bottomSpacerPx > 0 && (
          <div style={{ height: `${bottomSpacerPx}px` }} aria-hidden="true" />
        )}
      </div>
    </div>
  );
}
