import { useRef, type RefObject } from "react";
import { ExternalLink } from "lucide-react";
import { hoverRailHostClass, useHoverRail } from "../motion/useHoverRail";
import { HoverRailTrack } from "../motion/HoverRailTrack";
import { ChevronMorphIcon } from "../common/ChevronMorphIcon";
import type { TrackInfo } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { truncateMiddle } from "../../utils/textUtils";
import { TrackRadioDot } from "../common/TrackRadioDot";

interface TrackPickerProps {
  subTracks: TrackInfo[];
  activeTrack: TrackInfo | undefined;
  currentDisplayedTrack: TrackInfo | null;
  selectedTrackId: number | null;
  isOpen: boolean;
  onToggle: () => void;
  onSelect: (trackId: number) => void;
  onDisable: () => void;
  pickerRef: RefObject<HTMLDivElement | null>;
}

/**
 * Dropdown selector for subtitle tracks with a disable option.
 * Pure presentational component: state and analysis live in the caller.
 */
export function TrackPicker({
  subTracks,
  activeTrack,
  currentDisplayedTrack,
  selectedTrackId,
  isOpen,
  onToggle,
  onSelect,
  onDisable,
  pickerRef,
}: TrackPickerProps) {
  const { dict } = useTranslation();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const hoverRail = useHoverRail({
    containerRef: menuRef,
    syncKey: `${isOpen}:${subTracks.length}:${selectedTrackId ?? "none"}`,
  });

  return (
    <div
      ref={pickerRef}
      className="subtitles-search-card__track-picker"
      style={{
        position: "relative",
        flex: 1,
        minWidth: 0,
      }}
      >
      <button
        type="button"
        onClick={onToggle}
        className="subtitles-search-card__track-picker-btn hover-bright"
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "7px 10px",
          background: "var(--surface-level-3)",
          border: "1px solid var(--border-pill)",
          borderRadius: "var(--radius-control)",
          color: "var(--text-primary)",
          fontSize: "var(--fs-sm)",
          cursor: "pointer",
          transition: "background 0.15s ease",
          gap: "var(--space-3)",
        }}
        >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            overflow: "hidden",
            minWidth: 0,
          }}
          >
          <span
            style={{
              padding: "1px 6px",
              borderRadius: "var(--radius-xs)",
              background: "var(--surface-accent-subtle)",
              color: "var(--accent-text)",
              fontSize: "var(--fs-2xs)",
              fontWeight: 700,
              flexShrink: 0,
            }}
            >
            {dict.subtitlesSearch.tracksCount(subTracks.length)}
          </span>
          <span
            title={
              currentDisplayedTrack
                ? (currentDisplayedTrack.title?.trim() ||
                   (currentDisplayedTrack.lang
                     ? `${dict.subtitlesSearch.defaultTrackName(currentDisplayedTrack.id)} (${currentDisplayedTrack.lang.toUpperCase()})`
                     : dict.subtitlesSearch.defaultTrackName(currentDisplayedTrack.id)))
                : undefined
            }
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: "var(--fs-sm)",
            }}
            >
            {currentDisplayedTrack
              ? (currentDisplayedTrack.title?.trim()
                  ? truncateMiddle(currentDisplayedTrack.title.trim(), 30)
                  : (currentDisplayedTrack.lang
                      ? `${dict.subtitlesSearch.defaultTrackName(currentDisplayedTrack.id)} (${currentDisplayedTrack.lang.toUpperCase()})`
                      : dict.subtitlesSearch.defaultTrackName(currentDisplayedTrack.id)))
              : dict.subtitlesSearch.selectTrack}
          </span>
        </div>
        <span style={{ color: "var(--text-muted)", flexShrink: 0 }}>
          <ChevronMorphIcon flipped={isOpen} mode="down-up" size={14} />
        </span>
      </button>

      {/* Track selection dropdown menu */}
      {isOpen && (
        <div
          ref={menuRef}
          data-lg-webview="popup"
          className={hoverRailHostClass(
            "subtitles-search-card__track-picker-menu",
            hoverRail.hoverEnabled,
          )}
          onPointerMove={hoverRail.handlePointerMove}
          onPointerLeave={hoverRail.handlePointerLeave}
          onScroll={hoverRail.handleScroll}
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            zIndex: 40,
            background: "var(--bg-glass)",
            border: "1px solid var(--border-pill)",
            borderRadius: "var(--radius-controls, var(--radius-sm))",
            boxShadow: "var(--shadow-modal)",
            maxHeight: "220px",
            overflowY: "auto",
            overflowX: "hidden",
            scrollbarWidth: "none",
            msOverflowStyle: "none",
            scrollbarGutter: "auto",
            padding: "var(--space-2)",
          }}
          >
          <HoverRailTrack rail={hoverRail} />
          <button
            type="button"
            data-hover-rail-target="true"
            onClick={onDisable}
            className={`subtitles-search-card__track-picker-item hover-bright ${
              !activeTrack ? "subtitles-search-card__track-picker-item--active" : ""
            }`}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "6px 8px",
              background: "transparent",
              border: "none",
              color: !activeTrack ? "var(--accent-text)" : "var(--text-secondary)",
              fontSize: "var(--fs-sm)",
              cursor: "pointer",
              textAlign: "left",
              marginBottom: "var(--space-1)",
            }}
            >
            <span>{dict.subtitlesSearch.disableSubtitles}</span>
            <TrackRadioDot active={!activeTrack} />
          </button>

          {subTracks.map((t) => {
            const isSelected =
              selectedTrackId !== null ? t.id === selectedTrackId : t.selected;

            return (
              <button
                key={t.id}
                type="button"
                data-hover-rail-target="true"
                onClick={() => onSelect(t.id)}
                className={`subtitles-search-card__track-picker-item hover-bright ${
                  isSelected ? "subtitles-search-card__track-picker-item--active" : ""
                }`}
                title={t.title || dict.subtitlesSearch.defaultTrackName(t.id)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "6px 8px",
                  // Selected track is marked ONLY by a dot: background remains
                  // neutral; fill appears only on hover.
                  background: "transparent",
                  border: "none",
                  color: isSelected ? "var(--accent-text)" : "var(--text-primary)",
                  fontSize: "var(--fs-sm)",
                  cursor: "pointer",
                  textAlign: "left",
                  gap: "var(--space-3)",
                }}
                >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "var(--space-3)",
                    overflow: "hidden",
                    minWidth: 0,
                  }}
                  >
                  {/* Index — like in playlist: round badge with tabular-nums. */}
                  <span
                    className="playlist-item__num"
                    style={{
                      color: isSelected ? "var(--accent-text)" : "var(--text-secondary)",
                      fontSize: "var(--fs-2xs)",
                    }}
                    >
                    {t.id}
                  </span>
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    >
                    {t.title ? truncateMiddle(t.title.trim(), 28) : dict.subtitlesSearch.defaultTrackName(t.id)}
                  </span>
                  {/* Language — same treatment as SUBRIP codec: uppercase. */}
                  {t.lang && (
                    <span
                      style={{
                        fontSize: "var(--fs-3xs)",
                        fontWeight: 600,
                        letterSpacing: "0.02em",
                        color: "var(--text-muted)",
                        flexShrink: 0,
                      }}
                    >
                      {t.lang.toUpperCase()}
                    </span>
                  )}
                  {t.codec && (
                    <span
                      style={{
                        fontSize: "var(--fs-3xs)",
                        fontWeight: 600,
                        padding: "1px 4px",
                        borderRadius: "var(--radius-xs)",
                        background: "var(--surface-level-3-hover)",
                        color: "var(--text-muted)",
                        flexShrink: 0,
                      }}
                    >
                      {t.codec.toUpperCase()}
                    </span>
                  )}
                  {t.external && (
                    <span
                      className="track-badge-ext"
                      title={dict.controls.externalTrackTooltip}
                      aria-label={dict.controls.externalTrackTooltip}
                    >
                      <ExternalLink size={10} strokeWidth={2.2} />
                    </span>
                  )}
                </div>
                <TrackRadioDot active={isSelected} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
