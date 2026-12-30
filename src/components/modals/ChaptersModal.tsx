import { glassSurface } from "../../theme/liquidGlass/surfaceRoles";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import { ChapterThumbnail } from "./chapters/ChapterThumbnail";
import { useSurfaceDismiss } from "../motion/useSurfaceDismiss";
import { MotionSurface } from "../motion/MotionSurface";
import { SelectionRail } from "../motion/SelectionRail";
import { hoverRailHostClass, useHoverRail } from "../motion/useHoverRail";
import { HoverRailTrack } from "../motion/HoverRailTrack";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import { usePlayerState, usePlayerProgress } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { formatTime } from "../../utils/timeUtils";
import { supportsTimelineThumbnail } from "../../utils/timelineThumbnail";
import { useChapterThumbnails } from "../../hooks/useChapterThumbnails";
import {
  notifyLiquidGlassAnimation,
  notifyLiquidGlassSync,
} from "../../theme/liquidGlass/LiquidGlassSync";
import {
  type ControlBarStyle,
  getSavedControlBarStyle,
} from "../../theme/controlBarStyle";

const CHAPTER_THUMBNAIL_WIDTH = 320;

interface ChaptersModalProps {
  /** Panel close handler. */
  onClose: () => void;
}

/**
 * Chapters list modal window.
 */
export function ChaptersModal({ onClose }: ChaptersModalProps) {
  const { mediaInfo, tracks, chapters, seekTo } = usePlayerState();
  const { position } = usePlayerProgress();
  const { dict } = useTranslation();
  const { handleClose } = useSurfaceDismiss({ onClose });
  const motionAllowed = useMotionAllowed();
  const listRef = useRef<HTMLDivElement>(null);
  const initialScrollDoneRef = useRef(false);
  const lastAutoScrolledChapterRef = useRef<number>(-1);

  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle()
  );

  useEffect(() => {
    const syncStyle = () => {
      setControlBarStyle(getSavedControlBarStyle());
    };
    window.addEventListener("ui-settings-changed", syncStyle);
    window.addEventListener("l-mpv-control-bar-style-changed", syncStyle);
    window.addEventListener("l-mpv-settings-changed", syncStyle);
    return () => {
      window.removeEventListener("ui-settings-changed", syncStyle);
      window.removeEventListener("l-mpv-control-bar-style-changed", syncStyle);
      window.removeEventListener("l-mpv-settings-changed", syncStyle);
    };
  }, []);

  const isCapsule = controlBarStyle === "capsule";
  const mediaPath = mediaInfo?.path || "";
  const hasVideo = mediaInfo?.has_video ?? false;
  const selectedVideoTrack =
    tracks.find((track) => track.type === "video" && track.selected)?.id ?? null;
  const showThumbnails = supportsTimelineThumbnail(mediaPath, hasVideo);

  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(180);
    return () => {
      queueMicrotask(() => {
        notifyLiquidGlassSync();
        notifyLiquidGlassAnimation(180);
      });
    };
  }, [controlBarStyle, chapters.length, showThumbnails]);

  const { thumbnails, markThumbnailFailed } = useChapterThumbnails({
    listRef,
    path: mediaPath,
    videoTrack: selectedVideoTrack,
    enabled: showThumbnails,
    chapters,
    width: CHAPTER_THUMBNAIL_WIDTH,
  });

  // Local chapter selection by the user for instant tactile feedback
  const [selectedChapterIndex, setSelectedChapterIndex] = useState<number | null>(null);

  // Active chapter detection with a 150ms margin for keyframe timing tolerance
  let calculatedActiveIndex = -1;
  const posWithEpsilon = position + 0.15;
  for (let i = chapters.length - 1; i>= 0; i--) {
    if (posWithEpsilon>= chapters[i].time) {
      calculatedActiveIndex = chapters[i].index;
      break;
    }
  }

  // Priority is given to the explicitly selected chapter until seek completes
  const activeIndex = selectedChapterIndex !== null ? selectedChapterIndex : calculatedActiveIndex;
  const activeOrderIndex = chapters.findIndex((c) => c.index === activeIndex);
  const hoverRail = useHoverRail({
    containerRef: listRef,
    syncKey: `${chapters.length}:${activeIndex}:${controlBarStyle}`,
  });
  const countBadge =
    chapters.length > 0
      ? activeOrderIndex >= 0
        ? `${activeOrderIndex + 1} / ${chapters.length}`
        : `${chapters.length}`
      : "";

  // Automatic reset of temporary selection once playback confirms position or after safety timeout
  useEffect(() => {
    if (selectedChapterIndex === null) return;
    if (calculatedActiveIndex === selectedChapterIndex) {
      setSelectedChapterIndex(null);
      return;
    }
    const safetyTimer = setTimeout(() => {
      setSelectedChapterIndex(null);
    }, 1200);
    return () => clearTimeout(safetyTimer);
  }, [calculatedActiveIndex, selectedChapterIndex]);

  // Allow initial scroll to active chapter again when switching media files
  useEffect(() => {
    initialScrollDoneRef.current = false;
    lastAutoScrolledChapterRef.current = -1;
  }, [mediaPath]);

  // Scroll list to the currently active chapter on open (instant) and smoothly on subsequent switches
  useEffect(() => {
    if (activeIndex < 0 || !listRef.current) return;
    if (initialScrollDoneRef.current && lastAutoScrolledChapterRef.current === activeIndex) return;
    const activeButton = listRef.current.querySelector<HTMLElement>(
      `[data-chapter-index="${activeIndex}"]`
    );
    if (activeButton) {
      const isInitial = !initialScrollDoneRef.current;
      initialScrollDoneRef.current = true;
      lastAutoScrolledChapterRef.current = activeIndex;
      activeButton.scrollIntoView({
        block: "nearest",
        behavior: !isInitial && motionAllowed ? "smooth" : "auto",
      });
    }
  }, [activeIndex, chapters.length, motionAllowed]);

  return (
    <div className="chapters-modal-overlay" onClick={handleClose}>
      <MotionSurface
        kind="popover"
        {...glassSurface(!isCapsule && "chapters", { motion: "none" })} className={`chapters-modal-card${isCapsule ? " chapters-modal-card--capsule" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="chapters-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chapters-modal-header">
          <div {...glassSurface(isCapsule && "chapters", { motion: "none" })} className="chapters-modal-header-left">
            <h2 id="chapters-modal-title" className="chapters-modal-title">
              {dict.chapters.title}
            </h2>
            {countBadge && (
              <span className="chapters-modal-badge" aria-hidden="true">
                {countBadge}
              </span>
            )}
          </div>
          <div {...glassSurface(isCapsule && "chapters", { motion: "none" })} className="chapters-modal-header-actions">
            <button
              type="button"
              className="modal__close chapters-modal__close"
              onClick={handleClose}
              aria-label={dict.chapters.close}
            >
              <X size={isCapsule ? 16 : 18} strokeWidth={2.4} />
            </button>
          </div>
        </div>

        <SelectionRail
          ref={listRef}
          activeKey={String(activeIndex)}
          gooey={false}
          {...glassSurface(isCapsule && "chapters", { motion: "none" })} data-lg-mutation="scroll" className={hoverRailHostClass("chapters-list", hoverRail.hoverEnabled)}
          onPointerMove={hoverRail.handlePointerMove}
          onPointerLeave={hoverRail.handlePointerLeave}
          onScroll={hoverRail.handleScroll}
        >
          <HoverRailTrack rail={hoverRail} />
          {chapters.length > 0 ? (
            chapters.map((chapter) => {
              const thumb = thumbnails[chapter.index];

              return (
                <button
                  type="button"
                  key={chapter.index}
                  data-chapter-index={chapter.index}
                  data-hover-rail-target="true"
                  className={`chapter-item ${showThumbnails ? "chapter-item--with-thumb" : ""} ${
                    chapter.index === activeIndex ? "chapter-item--active" : ""
                  }`}
                  aria-current={chapter.index === activeIndex ? "true" : undefined}
                  onClick={async () => {
                    try {
                      setSelectedChapterIndex(chapter.index);
                      await seekTo(chapter.time);
                      invoke("seek_chapter", { index: chapter.index }).catch(() => {});
                    } catch (e) {
                      console.error("Ошибка перехода к главе:", e);
                    }
                  }}
                >
                  {showThumbnails ? (
                    <>
                      <ChapterThumbnail
                        chapterIndex={chapter.index}
                        src={thumb?.src}
                        failed={thumb?.failed}
                        onFailed={markThumbnailFailed}
                      />
                      <div className="chapter-item__content">
                        <span className="chapter-item__title">
                          {chapter.title || dict.chapters.chapterItem(chapter.index + 1)}
                        </span>
                        <span className="chapter-item__time">
                          {formatTime(chapter.time)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="chapter-item__title">
                        {chapter.title || dict.chapters.chapterItem(chapter.index + 1)}
                      </span>
                      <span className="chapter-item__time">
                        {formatTime(chapter.time)}
                      </span>
                    </>
                  )}
                </button>
              );
            })
          ) : (
            <div className="chapters-empty">
              {dict.chapters.noChapters}
            </div>
          )}
        </SelectionRail>
      </MotionSurface>
    </div>
  );
}
