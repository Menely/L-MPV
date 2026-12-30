import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React, { useRef } from "react";
import type { TrackInfo, Chapter } from "../../../contexts/PlayerStateContext";
import { hoverRailHostClass, useHoverRail } from "../../motion/useHoverRail";
import { HoverRailTrack } from "../../motion/HoverRailTrack";
import { formatTime } from "../../../utils/timeUtils";
import { useTranslation } from "../../../i18n/LanguageContext";

/**
 * Props for the audio tracks, subtitles, and chapters section.
 */
export interface MediaInfoTracksSectionProps {
  /** List of all media tracks in the file (audio, subtitles). */
  tracks: TrackInfo[];
  /** List of media file chapters. */
  chapters: Chapter[];
  /** Current playback position in seconds. */
  currentPosition: number;
  /** Audio track selection handler. */
  onSelectAudioTrack: (id: number) => void;
  /** Subtitle track selection handler. */
  onSelectSubtitleTrack: (id: number) => void;
  /** Chapter seek handler. */
  onSeekToChapter: (chapter: Chapter) => void;
}

/**
 * Modular media streams and chapters section (Tab 3).
 * In "Capsule" style, splits into standalone floating cards:
 * 1. Audio tracks (with interactive selection and active badge)
 * 2. Subtitles (showing format and language)
 * 3. Chapters (with timecodes and seeking)
 */
export const MediaInfoTracksSection: React.FC<MediaInfoTracksSectionProps> = ({
  tracks,
  chapters,
  currentPosition,
  onSelectAudioTrack,
  onSelectSubtitleTrack,
  onSeekToChapter,
}) => {
  const { dict } = useTranslation();

  const audioTracks = tracks.filter((t) => t.type === "audio");
  const subTracks = tracks.filter((t) => t.type === "sub");
  const audioListRef = useRef<HTMLDivElement | null>(null);
  const subListRef = useRef<HTMLDivElement | null>(null);
  const chapterListRef = useRef<HTMLDivElement | null>(null);

  const audioHoverRail = useHoverRail({
    containerRef: audioListRef,
    syncKey: audioTracks.length,
  });
  const subHoverRail = useHoverRail({
    containerRef: subListRef,
    syncKey: subTracks.length,
  });
  const chapterHoverRail = useHoverRail({
    containerRef: chapterListRef,
    syncKey: chapters.length,
  });

  // Determine index of the currently active chapter
  let currentChapterIndex = -1;
  for (let i = chapters.length - 1; i >= 0; i--) {
    if (currentPosition + 0.1 >= chapters[i].time) {
      currentChapterIndex = i;
      break;
    }
  }
  const currentChapter =
    currentChapterIndex >= 0 ? chapters[currentChapterIndex] : null;

  return (
    <>
      {/* ─── Card 1: Audio Tracks ─── */}
      <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
        <div className="media-info__section-header">
          <span className="media-info__section-title">
            {dict.mediaInfoModal.audioTracksTitle} ({audioTracks.length})
          </span>
        </div>
        {audioTracks.length > 0 ? (
          <div
            ref={audioListRef}
            className={hoverRailHostClass("media-info__stream-list", audioHoverRail.hoverEnabled)}
            onPointerMove={audioHoverRail.handlePointerMove}
            onPointerLeave={audioHoverRail.handlePointerLeave}
            onScroll={audioHoverRail.handleScroll}
          >
            <HoverRailTrack rail={audioHoverRail} />
            {audioTracks.map((track) => {
              const isSelected = track.selected;
              const title =
                track.title || track.lang || `Track #${track.id}`;
              const langBadge = track.lang ? track.lang.toUpperCase() : null;

              return (
                <button
                  key={track.id}
                  type="button"
                  data-hover-rail-target="true"
                  data-hover-rail-preserve-bg={isSelected ? "true" : undefined}
                  className={`media-info__stream-item ${
                    isSelected ? "media-info__stream-item--active" : ""
                  }`}
                  onClick={() => onSelectAudioTrack(track.id)}
                  title={track.codec ? `${title} (${track.codec})` : title}
                >
                  <div className="media-info__stream-left">
                    {langBadge && (
                      <span className="media-info__badge-lang">
                        {langBadge}
                      </span>
                    )}
                    <span className="media-info__stream-title">{title}</span>
                  </div>
                  <div className="media-info__stream-right">
                    {track.codec && (
                      <span className="media-info__badge-codec">
                        {track.codec}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="media-info__empty-text">
            {dict.mediaInfoModal.noAudioTracks}
          </div>
        )}
      </div>

      {/* ─── Card 2: Subtitles ─── */}
      <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
        <div className="media-info__section-header">
          <span className="media-info__section-title">
            {dict.mediaInfoModal.subTracksTitle} ({subTracks.length})
          </span>
        </div>
        {subTracks.length > 0 ? (
          <div
            ref={subListRef}
            className={hoverRailHostClass("media-info__stream-list", subHoverRail.hoverEnabled)}
            onPointerMove={subHoverRail.handlePointerMove}
            onPointerLeave={subHoverRail.handlePointerLeave}
            onScroll={subHoverRail.handleScroll}
          >
            <HoverRailTrack rail={subHoverRail} />
            {subTracks.map((track) => {
              const isSelected = track.selected;
              const title =
                track.title || track.lang || `Sub #${track.id}`;
              const langBadge = track.lang ? track.lang.toUpperCase() : null;

              return (
                <button
                  key={track.id}
                  type="button"
                  data-hover-rail-target="true"
                  data-hover-rail-preserve-bg={isSelected ? "true" : undefined}
                  className={`media-info__stream-item ${
                    isSelected ? "media-info__stream-item--active" : ""
                  }`}
                  onClick={() => onSelectSubtitleTrack(track.id)}
                  title={track.codec ? `${title} (${track.codec})` : title}
                >
                  <div className="media-info__stream-left">
                    {langBadge && (
                      <span className="media-info__badge-lang">
                        {langBadge}
                      </span>
                    )}
                    <span className="media-info__stream-title">{title}</span>
                  </div>
                  <div className="media-info__stream-right">
                    {track.codec && (
                      <span className="media-info__badge-codec">
                        {track.codec}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="media-info__empty-text">
            {dict.mediaInfoModal.noSubTracks}
          </div>
        )}
      </div>

      {/* ─── Card 3: Chapters ─── */}
      <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
        <div className="media-info__section-header">
          <span className="media-info__section-title">
            {dict.mediaInfoModal.chaptersTitle} ({chapters.length})
          </span>
        </div>
        {chapters.length > 0 ? (
          <div className="media-info__chapters-wrapper">
            {currentChapter && (
              <div className="media-info__current-chapter">
                <span className="media-info__chapter-count">
                  {dict.mediaInfoModal.chapterCount(
                    currentChapterIndex + 1,
                    chapters.length
                  )}
                </span>
                <span className="media-info__chapter-name">
                  {currentChapter.title || `${dict.mediaInfoModal.chaptersTitle} ${currentChapterIndex + 1}`}
                </span>
              </div>
            )}
            <div
              ref={chapterListRef}
              className={hoverRailHostClass(
                "media-info__stream-list media-info__stream-list--scroll",
                chapterHoverRail.hoverEnabled,
              )}
              onPointerMove={chapterHoverRail.handlePointerMove}
              onPointerLeave={chapterHoverRail.handlePointerLeave}
              onScroll={chapterHoverRail.handleScroll}
            >
              <HoverRailTrack rail={chapterHoverRail} />
              {chapters.map((chapter, idx) => {
                const isCurrent = idx === currentChapterIndex;
                const chapterTitle =
                  chapter.title || `${dict.mediaInfoModal.chaptersTitle} ${idx + 1}`;
                return (
                  <button
                    key={chapter.index}
                    type="button"
                    data-hover-rail-target="true"
                    data-hover-rail-preserve-bg={isCurrent ? "true" : undefined}
                    className={`media-info__stream-item media-info__stream-item--chapter ${
                      isCurrent ? "media-info__stream-item--active" : ""
                    }`}
                    onClick={() => onSeekToChapter(chapter)}
                  >
                    <span className="media-info__chapter-idx">
                      {idx + 1}.
                    </span>
                    <span className="media-info__stream-title">
                      {chapterTitle}
                    </span>
                    <span className="media-info__chapter-time">
                      {formatTime(chapter.time)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="media-info__empty-text">
            {dict.mediaInfoModal.noChapters}
          </div>
        )}
      </div>
    </>
  );
};

