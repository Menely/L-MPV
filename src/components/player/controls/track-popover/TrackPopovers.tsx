import { glassSurface } from "../../../../theme/liquidGlass/surfaceRoles";
import React, { useRef } from "react";
import { MotionSurface } from "../../../motion/MotionSurface";
import { hoverRailHostClass, useHoverRail } from "../../../motion/useHoverRail";
import { HoverRailTrack } from "../../../motion/HoverRailTrack";
import type {
  TrackDownloadState,
  TrackInfo,
} from "../../../../contexts/PlayerStateContext";
import type { ControlBarStyle } from "../../../../theme/controlBarStyle";
import { useTranslation } from "../../../../i18n/LanguageContext";
import { truncateMiddle } from "../../../../utils/textUtils";
import { TrackPopoverHeader } from "./TrackPopoverHeader";
import { TrackRow } from "./TrackRow";

/**
 * Props interface for the audio and subtitle track selection popover.
 */
export interface TrackPopoversProps {
  /** Currently open popover type. */
  displayedPopover: "audio" | "sub" | null;
  /** Ref to popover root for outside-click handling. */
  popoverRef: React.RefObject<HTMLDivElement | null>;
  /** Ref to active row for auto-scrolling. */
  activeTrackItemRef: React.RefObject<HTMLButtonElement | null>;
  /** Current player style. */
  controlBarStyle: ControlBarStyle;
  /** List of all tracks in the file. */
  tracks: TrackInfo[];
  /** Key of the track currently downloading (`audio-<id>` / `sub-<id>`). */
  downloadingTrackKey: string | null;
  /** Detailed track download state (percentage and completion status). */
  trackDownloadState?: TrackDownloadState | null;
  /** Switch audio track. */
  onSelectAudioTrack: (id: number) => void;
  /** Switch subtitle track (-1 — disable). */
  onSelectSubTrack: (id: number) => void;
  /** Close popover (immediate — skip animation). */
  onClose: (immediate?: boolean) => void;
  /** Download track. */
  onDownloadTrack: (track: TrackInfo) => void;
  /** Cancel active track download. */
  onCancelDownloadTrack?: (trackKey: string) => void;
  /** Disable subtitles. */
  onDisableSubtitles?: () => void;
  /** Open subtitle search modal. */
  onOpenSubtitlesSearch?: () => void;
}

/**
 * Track selection popup popover.
 * Markup is shared across all styles; visual appearance is driven by CSS modifier:
 * "Capsule" — two-island header and a separate list island,
 * "Modern" / "Classic" — single unified window.
 */
export const TrackPopovers: React.FC<TrackPopoversProps> = ({
  displayedPopover,
  popoverRef,
  activeTrackItemRef,
  controlBarStyle,
  tracks,
  downloadingTrackKey,
  trackDownloadState,
  onSelectAudioTrack,
  onSelectSubTrack,
  onClose,
  onDownloadTrack,
  onCancelDownloadTrack,
  onDisableSubtitles,
  onOpenSubtitlesSearch,
}) => {
  const { dict } = useTranslation();

  const listRef = useRef<HTMLDivElement | null>(null);
  const hoverRail = useHoverRail({
    containerRef: listRef,
    syncKey: `${displayedPopover ?? "none"}:${tracks.length}`,
  });

  if (displayedPopover !== "audio" && displayedPopover !== "sub") {
    return null;
  }

  const isAudio = displayedPopover === "audio";
  const kindTracks = tracks.filter((t) => t.type === displayedPopover);
  const isNoSubsActive = !isAudio && !kindTracks.some((t) => t.selected);

  const getFullTitle = (t: TrackInfo): string => {
    const trimmed = t.title?.trim();
    if (trimmed) {
      return trimmed;
    }
    const defaultLabel = isAudio
      ? dict.controls.trackLabel(t.id)
      : dict.controls.subtitleLabel(t.id);
    return t.lang ? `${defaultLabel} (${t.lang.toUpperCase()})` : defaultLabel;
  };

  const getLabel = (t: TrackInfo): string => {
    return truncateMiddle(getFullTitle(t), 35);
  };

  /**
   * Selecting a track without closing the popover lets the user listen/preview
   * the chosen option and switch to another if needed.
   */
  const select = (id: number): void => {
    if (isAudio) {
      onSelectAudioTrack(id);
    } else {
      onSelectSubTrack(id);
    }
  };

  const isCapsule = controlBarStyle === "capsule";
  const rootClass = [
    "track-popover",
    controlBarStyle === "capsule" ? "track-popover--capsule" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <MotionSurface kind="popover" ref={popoverRef} {...glassSurface(!isCapsule && "controls-popover")} className={rootClass}>
      <TrackPopoverHeader
        isCapsule={isCapsule}
        title={isAudio ? dict.controls.audioTracks : dict.controls.subtitles}
        count={kindTracks.length}
        searchLabel={isAudio ? undefined : dict.controls.searchSubtitles}
        onSearch={
          !isAudio && onOpenSubtitlesSearch
            ? () => {
                onClose(true);
                onOpenSubtitlesSearch();
              }
            : undefined
        }
      />

      {!isAudio && (
        <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="track-popover__disable-sub-card">
          <TrackRow
            label={dict.controls.disableSubtitles}
            isActive={isNoSubsActive}
            onSelect={() => {
              if (onDisableSubtitles) {
                onDisableSubtitles();
              } else {
                select(-1);
              }
            }}
          />
        </div>
      )}

      <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="scroll-surface track-popover__list-surface">
        <div
          ref={listRef}
          className={hoverRailHostClass("track-popover__list", hoverRail.hoverEnabled)}
          onPointerMove={hoverRail.handlePointerMove}
          onPointerLeave={hoverRail.handlePointerLeave}
          onScroll={hoverRail.handleScroll}
        >
          <HoverRailTrack rail={hoverRail} />
          {isAudio && kindTracks.length === 0 && (
            <div className="track-popover__empty">
              {dict.controls.noAudioTracks}
            </div>
          )}
          {kindTracks.map((t) => {
            const rowKey = `${t.type}-${t.id}`;
            const isMatched = trackDownloadState?.trackKey === rowKey;
            const isDownloading =
              (isMatched && trackDownloadState?.status === "running") ||
              downloadingTrackKey === rowKey;
            const isCompleted =
              isMatched && trackDownloadState?.status === "completed";

            return (
              <TrackRow
                key={t.id}
                label={getLabel(t)}
                fullTitle={getFullTitle(t)}
                isActive={t.selected}
                isExternal={Boolean(t.external)}
                externalTooltip={dict.controls.externalTrackTooltip}
                itemRef={t.selected ? activeTrackItemRef : undefined}
                onSelect={() => select(t.id)}
                downloadLabel={
                  isAudio
                    ? dict.controls.downloadAudio
                    : dict.controls.downloadSubtitle
                }
                cancelLabel={dict.controls.cancelDownload}
                completedLabel={dict.controls.downloadCompleted}
                isDownloading={isDownloading}
                isCompleted={isCompleted}
                downloadProgress={isMatched ? trackDownloadState?.progress ?? 0 : 0}
                onDownload={() => onDownloadTrack(t)}
                onCancelDownload={() => onCancelDownloadTrack?.(rowKey)}
              />
            );
          })}
        </div>
      </div>
    </MotionSurface>
  );
};
