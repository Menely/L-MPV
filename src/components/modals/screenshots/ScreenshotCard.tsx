import { memo, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, FolderOpen, Image as ImageIcon, Trash2 } from "lucide-react";
import type { ScreenshotFileItem } from "./types";
import { formatShortDate } from "./types";

let sharedCardObserver: IntersectionObserver | null = null;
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
            cb();
          }
        }
      },
      { rootMargin: "220px 0px" },
    );
  }
  observedCallbacks.set(el, onVisible);
  sharedCardObserver.observe(el);
  return () => {
    observedCallbacks.delete(el);
    sharedCardObserver?.unobserve(el);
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
  onCopy: (file: ScreenshotFileItem) => void;
  onReveal: (file: ScreenshotFileItem) => void;
  onDelete: (file: ScreenshotFileItem) => void;
}

/**
 * Compact 16:9 screenshot card using a single shared IntersectionObserver,
 * atomic ref-counted ObjectURL lifecycle, and lightweight GPU opacity reveal.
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
  onCopy,
  onReveal,
  onDelete,
}: ScreenshotCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const isLoaded = Boolean(thumbUrl && loadedUrl === thumbUrl && !failed);

  useLayoutEffect(() => {
    let active = true;
    let retained = false;

    const cached = acquireThumbnail(file);
    if (cached) {
      retained = true;
      setThumbUrl(cached);
      setLoadedUrl(cached);
      setFailed(false);
      return () => {
        active = false;
        if (retained) releaseThumbnail(file);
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
      loadThumbnail(file, () => !active)
        .then((url) => {
          if (!active) {
            releaseThumbnail(file);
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
      if (retained) releaseThumbnail(file);
    };
  }, [file, acquireThumbnail, releaseThumbnail, loadThumbnail]);

  const formattedDate = formatShortDate(file.modified_ms, locale);
  const staggerDelayMs = animateEnter ? Math.min(index, 9) * 16 : 0;

  return (
    <div
      ref={cardRef}
      role="button"
      tabIndex={0}
      style={animateEnter ? { animationDelay: `${staggerDelayMs}ms` } : undefined}
      className={`screenshots-card${animateEnter ? "" : " screenshots-card--instant"}${
        selected ? " screenshots-card--selected" : ""
      }`}
      onClick={() => onCardClick(file)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onCardClick(file);
        }
      }}
    >
      <div className="screenshots-card__media">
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
            alt={file.name}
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

        <div
          className="screenshots-card__actions"
          onClick={(e) => e.stopPropagation()}
        >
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

        <div className="screenshots-card__caption">
          <span className="screenshots-card__name">{file.name}</span>
          {formattedDate && (
            <span className="screenshots-card__date">{formattedDate}</span>
          )}
        </div>
      </div>
    </div>
  );
});
