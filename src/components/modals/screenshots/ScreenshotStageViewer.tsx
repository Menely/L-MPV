import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  Trash2,
} from "lucide-react";
import { formatFileSize, type ScreenshotFileItem } from "./types";
import type { PreviewPriority } from "./useScreenshotPreview";

const FILMSTRIP_ITEM_W = 100;
const FILMSTRIP_GAP = 7;
const FILMSTRIP_STRIDE = FILMSTRIP_ITEM_W + FILMSTRIP_GAP;
const FILMSTRIP_OVERSCAN = 6;

interface FilmstripItemProps {
  file: ScreenshotFileItem;
  offsetPx: number;
  active: boolean;
  acquireThumbnail: (file: ScreenshotFileItem) => string | null;
  releaseThumbnail: (file: ScreenshotFileItem) => void;
  loadThumbnail: (file: ScreenshotFileItem, isCancelled: () => boolean) => Promise<string>;
  onSelect: (file: ScreenshotFileItem) => void;
}

const FilmstripItem = memo(function FilmstripItem({
  file,
  offsetPx,
  active,
  acquireThumbnail,
  releaseThumbnail,
  loadThumbnail,
  onSelect,
}: FilmstripItemProps) {
  const fileRef = useRef(file);
  fileRef.current = file;
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const fileRelPath = file.rel_path;
  const fileModifiedMs = file.modified_ms;
  const fileSizeBytes = file.size_bytes;

  useLayoutEffect(() => {
    let mounted = true;
    let retained = false;
    const targetFile = fileRef.current;

    const cached = acquireThumbnail(targetFile);
    if (cached) {
      retained = true;
      setThumbUrl(cached);
      setFailed(false);
      return () => {
        mounted = false;
        if (retained) releaseThumbnail(targetFile);
      };
    }

    setThumbUrl(null);
    setFailed(false);

    loadThumbnail(targetFile, () => !mounted)
      .then((url) => {
        if (!mounted) {
          releaseThumbnail(targetFile);
          return;
        }
        retained = true;
        setThumbUrl(url);
      })
      .catch(() => {
        if (mounted) setFailed(true);
      });

    return () => {
      mounted = false;
      if (retained) releaseThumbnail(targetFile);
    };
  }, [fileRelPath, fileModifiedMs, fileSizeBytes, acquireThumbnail, releaseThumbnail, loadThumbnail]);

  return (
    <button
      type="button"
      style={{ transform: `translate3d(${offsetPx}px, 0, 0)` }}
      className={`screenshots-filmstrip__item${
        active ? " screenshots-filmstrip__item--active" : ""
      }`}
      aria-label={file.name}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(file)}
    >
      {thumbUrl && !failed ? (
        <img
          src={thumbUrl}
          alt=""
          draggable={false}
          decoding="async"
          className="screenshots-filmstrip__img"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="screenshots-filmstrip__placeholder" aria-hidden="true">
          <ImageIcon size={14} strokeWidth={1.9} />
        </span>
      )}
    </button>
  );
});

interface ScreenshotStageViewerProps {
  files: ScreenshotFileItem[];
  activeFile: ScreenshotFileItem;
  activeIndex: number;
  locale: string;
  busy: boolean;
  copyLabel: string;
  openExternalLabel: string;
  revealLabel: string;
  deleteLabel: string;
  backToGridLabel: string;
  prevLabel: string;
  nextLabel: string;
  previewErrorLabel: string;
  acquireThumbnail: (file: ScreenshotFileItem) => string | null;
  releaseThumbnail: (file: ScreenshotFileItem) => void;
  loadThumbnail: (file: ScreenshotFileItem, isCancelled: () => boolean) => Promise<string>;
  peekCachedPreview: (file: ScreenshotFileItem) => string | null;
  touchCachedPreview: (file: ScreenshotFileItem) => string | null;
  loadPreview: (
    file: ScreenshotFileItem,
    opts?: { priority?: PreviewPriority },
  ) => Promise<string | null>;
  onSelect: (file: ScreenshotFileItem) => void;
  onPrev: () => void;
  onNext: () => void;
  onCopy: (file: ScreenshotFileItem) => void;
  onOpenExternal: (file: ScreenshotFileItem) => void;
  onReveal: (file: ScreenshotFileItem) => void;
  onDelete: (file: ScreenshotFileItem) => void;
  onBackToGrid: () => void;
}

/**
 * High-speed stage + virtualized bottom filmstrip viewer.
 * Keeps a single persistent `<img>` node (off-thread decoded `1440px` cached JPEG
 * with neighbor prefetching) and virtualizes the horizontal strip to ~16 DOM nodes.
 */
export function ScreenshotStageViewer({
  files,
  activeFile,
  activeIndex,
  locale,
  busy,
  copyLabel,
  openExternalLabel,
  revealLabel,
  deleteLabel,
  backToGridLabel,
  prevLabel,
  nextLabel,
  previewErrorLabel,
  acquireThumbnail,
  releaseThumbnail,
  loadThumbnail,
  peekCachedPreview,
  touchCachedPreview,
  loadPreview,
  onSelect,
  onPrev,
  onNext,
  onCopy,
  onOpenExternal,
  onReveal,
  onDelete,
  onBackToGrid,
}: ScreenshotStageViewerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [stripWindow, setStripWindow] = useState<{ scrollLeft: number; width: number }>({
    scrollLeft: 0,
    width: 860,
  });

  // Move keyboard focus onto the stage when opening from a now-hidden grid card.
  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, []);

  const activeFileKey = `${activeFile.rel_path}:${activeFile.modified_ms}:${activeFile.size_bytes}`;
  const [stageState, setStageState] = useState<{ key: string; url: string | null }>(() => ({
    key: activeFileKey,
    url: peekCachedPreview(activeFile),
  }));
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const displayUrl =
    peekCachedPreview(activeFile) ??
    (stageState.key === activeFileKey ? stageState.url : null);
  const loadFailed = failedKey === activeFileKey && !displayUrl;

  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < files.length - 1;

  useEffect(() => {
    let active = true;
    let retainedThumb = false;
    const targetKey = `${activeFile.rel_path}:${activeFile.modified_ms}:${activeFile.size_bytes}`;

    const prefetchNeighbors = () => {
      const nextFile = files[activeIndex + 1];
      const prevFile = files[activeIndex - 1];
      if (nextFile) void loadPreview(nextFile, { priority: "prefetch" }).catch(() => {});
      if (prevFile) void loadPreview(prevFile, { priority: "prefetch" }).catch(() => {});
    };

    const cachedPreview = touchCachedPreview(activeFile);
    if (cachedPreview) {
      setStageState({ key: targetKey, url: cachedPreview });
      setFailedKey((prev) => (prev === targetKey ? null : prev));
      prefetchNeighbors();
      return () => {
        active = false;
      };
    }

    const cachedThumb = acquireThumbnail(activeFile);
    if (cachedThumb) {
      retainedThumb = true;
      setStageState({ key: targetKey, url: cachedThumb });
      setFailedKey((prev) => (prev === targetKey ? null : prev));
    } else {
      setStageState({ key: targetKey, url: null });
      setFailedKey((prev) => (prev === targetKey ? null : prev));
    }

    loadPreview(activeFile)
      .then((previewUrl) => {
        if (!active) return;
        if (previewUrl) {
          setStageState({ key: targetKey, url: previewUrl });
          setFailedKey((prev) => (prev === targetKey ? null : prev));
          prefetchNeighbors();
        } else if (!cachedThumb) {
          setFailedKey(targetKey);
        }
      })
      .catch(() => {
        if (!active) return;
        if (!cachedThumb) {
          loadThumbnail(activeFile, () => !active)
            .then((thumbUrl) => {
              if (!active) {
                releaseThumbnail(activeFile);
                return;
              }
              retainedThumb = true;
              setStageState({ key: targetKey, url: thumbUrl });
            })
            .catch(() => {
              if (active) setFailedKey(targetKey);
            });
        }
      });

    return () => {
      active = false;
      if (retainedThumb) releaseThumbnail(activeFile);
    };
  }, [
    activeFile,
    activeIndex,
    files,
    acquireThumbnail,
    releaseThumbnail,
    loadThumbnail,
    touchCachedPreview,
    loadPreview,
  ]);

  // Center the active thumbnail in O(1) math without `scrollIntoView` layout thrash.
  useLayoutEffect(() => {
    const el = stripRef.current;
    if (!el || activeIndex < 0) return;
    const width = el.clientWidth || 860;
    const itemCenter = activeIndex * FILMSTRIP_STRIDE + FILMSTRIP_ITEM_W / 2;
    const target = Math.max(0, Math.round(itemCenter - width / 2));
    el.scrollLeft = target;
    setStripWindow({ scrollLeft: el.scrollLeft, width });
  }, [activeIndex, files.length]);

  useEffect(() => {
    const el = stripRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setStripWindow({ scrollLeft: el.scrollLeft, width: el.clientWidth || 860 });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  const handleStripScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = stripRef.current;
      if (!el) return;
      setStripWindow({ scrollLeft: el.scrollLeft, width: el.clientWidth || 860 });
    });
  }, []);

  const handleStripWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = stripRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  }, []);

  const totalTrackWidth =
    files.length > 0 ? files.length * FILMSTRIP_STRIDE - FILMSTRIP_GAP : 0;
  const startIdx = Math.max(
    0,
    Math.floor(stripWindow.scrollLeft / FILMSTRIP_STRIDE) - FILMSTRIP_OVERSCAN,
  );
  const endIdx = Math.min(
    files.length - 1,
    Math.ceil((stripWindow.scrollLeft + stripWindow.width) / FILMSTRIP_STRIDE) +
      FILMSTRIP_OVERSCAN,
  );
  const visibleSlice = files.slice(startIdx, endIdx + 1);

  return (
    <div ref={stageRef} data-lg-mutation="scroll" className="screenshots-viewer" tabIndex={-1}>
      <div className="screenshots-stage">
        <div
          className="screenshots-stage__canvas"
          onDoubleClick={() => onOpenExternal(activeFile)}
        >
          {loadFailed ? (
            <div className="screenshots-state">{previewErrorLabel}</div>
          ) : displayUrl ? (
            <img
              src={displayUrl}
              alt={activeFile.name}
              draggable={false}
              decoding="async"
              className="screenshots-stage__img"
            />
          ) : (
            <div className="screenshots-stage__placeholder" aria-hidden="true">
              <ImageIcon size={28} strokeWidth={1.8} />
            </div>
          )}
        </div>

        <button
          type="button"
          className="screenshots-stage__nav screenshots-stage__nav--prev"
          aria-label={prevLabel}
          disabled={!hasPrev}
          onClick={onPrev}
        >
          <ChevronLeft size={20} strokeWidth={2.2} />
        </button>

        <button
          type="button"
          className="screenshots-stage__nav screenshots-stage__nav--next"
          aria-label={nextLabel}
          disabled={!hasNext}
          onClick={onNext}
        >
          <ChevronRight size={20} strokeWidth={2.2} />
        </button>

        <div className="screenshots-stage__actions">
          <button
            type="button"
            className="screenshots-card__action-btn"
            title={copyLabel}
            aria-label={copyLabel}
            onClick={() => onCopy(activeFile)}
          >
            <Copy size={14} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="screenshots-card__action-btn"
            title={openExternalLabel}
            aria-label={openExternalLabel}
            onClick={() => onOpenExternal(activeFile)}
          >
            <ExternalLink size={14} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="screenshots-card__action-btn"
            title={revealLabel}
            aria-label={revealLabel}
            onClick={() => onReveal(activeFile)}
          >
            <FolderOpen size={14} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="screenshots-card__action-btn screenshots-card__action-btn--danger"
            title={deleteLabel}
            aria-label={deleteLabel}
            disabled={busy}
            onClick={() => onDelete(activeFile)}
          >
            <Trash2 size={14} strokeWidth={2.2} />
          </button>
          <span className="screenshots-stage__divider" aria-hidden="true" />
          <button
            type="button"
            className="screenshots-card__action-btn"
            title={backToGridLabel}
            aria-label={backToGridLabel}
            onClick={onBackToGrid}
          >
            <LayoutGrid size={15} strokeWidth={2.2} />
          </button>
        </div>

        <div className="screenshots-stage__meta">
          <span className="screenshots-stage__name">{activeFile.name}</span>
          <span className="screenshots-stage__sep" aria-hidden="true">·</span>
          <span className="screenshots-stage__counter">
            {activeIndex + 1} / {files.length}
          </span>
          <span className="screenshots-stage__sep" aria-hidden="true">·</span>
          <span className="screenshots-stage__size">
            {formatFileSize(activeFile.size_bytes, locale)}
          </span>
        </div>
      </div>

      <div
        ref={stripRef}
        className="screenshots-filmstrip"
        onScroll={handleStripScroll}
        onWheel={handleStripWheel}
      >
        <div
          className="screenshots-filmstrip__track"
          style={{ width: `${totalTrackWidth}px` }}
        >
          {visibleSlice.map((file, i) => {
            const idx = startIdx + i;
            return (
              <FilmstripItem
                key={`${file.rel_path}:${file.modified_ms}:${file.size_bytes}`}
                file={file}
                offsetPx={idx * FILMSTRIP_STRIDE}
                active={idx === activeIndex}
                acquireThumbnail={acquireThumbnail}
                releaseThumbnail={releaseThumbnail}
                loadThumbnail={loadThumbnail}
                onSelect={onSelect}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
