import { memo, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, FolderOpen, Image as ImageIcon, Trash2 } from "lucide-react";
import type { ScreenshotFileItem } from "./types";
import { formatShortDate } from "./types";

let sharedCardObserver: IntersectionObserver | null = null;
let observedCount = 0;
const observedCallbacks = new WeakMap<Element, () => void>();

function observeCardVisibility(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onVisible();
    return () => {};
  }
  if (!sharedCardObserver) {
    sharedCardObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = observedCallbacks.get(entry.target);
          if (cb) {
            observedCallbacks.delete(entry.target);
            sharedCardObserver?.unobserve(entry.target);
            observedCount = Math.max(0, observedCount - 1);
            cb();
          }
        }
      },
      { rootMargin: "220px 0px" },
    );
  }
  observedCallbacks.set(el, onVisible);
  observedCount += 1;
  sharedCardObserver.observe(el);
  return () => {
    if (observedCallbacks.delete(el)) {
      observedCount = Math.max(0, observedCount - 1);
    }
    sharedCardObserver?.unobserve(el);
    if (observedCount === 0 && sharedCardObserver) {
      sharedCardObserver.disconnect();
      sharedCardObserver = null;
    }
  };
}

interface ScreenshotCardProps {
  file: ScreenshotFileItem;
  index: number;
  animateEnter: boolean;
  locale: string;
  multiSelect: boolean;
  selected: boolean;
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
 * Compact 16:9 screenshot card using a single shared IntersectionObserver,
 * atomic ref-counted ObjectURL lifecycle, and separate interactive triggers
 * so card click and action buttons never nest.
 */
export const ScreenshotCard = memo(function ScreenshotCard({
  file,
  index,
  animateEnter,
  locale,
  multiSelect,
  selected,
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
}: ScreenshotCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const isLoaded = Boolean(thumbUrl && loadedUrl === thumbUrl && !failed);
  const fileRelPath = file.rel_path;
  const fileModifiedMs = file.modified_ms;
  const fileSizeBytes = file.size_bytes;

  useLayoutEffect(() => {
    let active = true;
    let retained = false;
    const targetFile = fileRef.current;

    const cached = acquireThumbnail(targetFile);
    if (cached) {
      retained = true;
      setThumbUrl(cached);
      setLoadedUrl(cached);
      setFailed(false);
      return () => {
        active = false;
        if (retained) releaseThumbnail(targetFile);
      };
    }

    setThumbUrl(null);
    setLoadedUrl(null);
    setFailed(false);

    const el = cardRef.current;
    if (!el) {
      return () => {
        active = false;
      };
    }

    const unobserve = observeCardVisibility(el, () => {
      loadThumbnail(targetFile, () => !active)
        .then((url) => {
          if (!active) {
            releaseThumbnail(targetFile);
            return;
          }
          retained = true;
          setThumbUrl(url);
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    });

    return () => {
      active = false;
      unobserve();
      if (retained) releaseThumbnail(targetFile);
    };
  }, [fileRelPath, fileModifiedMs, fileSizeBytes, acquireThumbnail, releaseThumbnail, loadThumbnail]);

  const formattedDate = formatShortDate(file.modified_ms, locale);
  const staggerDelayMs = animateEnter ? Math.min(index, 9) * 16 : 0;

  return (
    <div
      ref={cardRef}
      style={animateEnter ? { animationDelay: `${staggerDelayMs}ms` } : undefined}
      className={`screenshots-card${animateEnter ? "" : " screenshots-card--instant"}${
        selected ? " screenshots-card--selected" : ""
      }`}
    >
      <div className="screenshots-card__media">
        <button
          type="button"
          className="screenshots-card__trigger"
          aria-label={file.name}
          aria-pressed={multiSelect ? selected : undefined}
          onClick={(e) => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              if (e.detail !== 0) return;
            }
            onCardClick(file);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            dragStartRef.current = { x: e.clientX, y: e.clientY };
            suppressClickRef.current = false;
          }}
          onPointerMove={(e) => {
            const start = dragStartRef.current;
            if (!start || !onDragOut) return;
            if (e.buttons === 0) {
              dragStartRef.current = null;
              return;
            }
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
            dragStartRef.current = null;
            suppressClickRef.current = true;
            onDragOut(file);
          }}
          onPointerUp={() => {
            dragStartRef.current = null;
          }}
          onPointerCancel={() => {
            dragStartRef.current = null;
          }}
        >
          <div
            className={`screenshots-card__placeholder${
              isLoaded ? " screenshots-card__placeholder--hidden" : ""
            }${failed ? " screenshots-card__placeholder--failed" : ""}`}
            aria-hidden="true"
          >
            <ImageIcon size={24} strokeWidth={1.8} />
          </div>

          {thumbUrl && !failed && (
            <img
              src={thumbUrl}
              alt=""
              draggable={false}
              decoding="async"
              className={`screenshots-card__img${
                isLoaded ? " screenshots-card__img--loaded" : ""
              }`}
              onLoad={() => setLoadedUrl(thumbUrl)}
              onError={() => {
                setLoadedUrl(null);
                setFailed(true);
              }}
            />
          )}

          {multiSelect && (
            <span
              className={`screenshots-card__check${
                selected ? " screenshots-card__check--active" : ""
              }`}
              aria-hidden="true"
            >
              {selected && <Check size={12} strokeWidth={3} />}
            </span>
          )}

          <div className="screenshots-card__caption">
            <span className="screenshots-card__name">{file.name}</span>
            {formattedDate && (
              <span className="screenshots-card__date">{formattedDate}</span>
            )}
          </div>
        </button>

        <div className="screenshots-card__actions">
          <button
            type="button"
            className="screenshots-card__action-btn"
            title={copyTitle}
            aria-label={copyTitle}
            onClick={() => onCopy(file)}
          >
            <Copy size={14} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="screenshots-card__action-btn"
            title={explorerTitle}
            aria-label={explorerTitle}
            onClick={() => onReveal(file)}
          >
            <FolderOpen size={14} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="screenshots-card__action-btn screenshots-card__action-btn--danger"
            title={deleteTitle}
            aria-label={deleteTitle}
            onClick={() => onDelete(file)}
          >
            <Trash2 size={14} strokeWidth={2.2} />
          </button>
        </div>
      </div>
    </div>
  );
});
