import { glassSurface } from "../../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import { Search } from "lucide-react";

/**
 * Props for the track popover header.
 */
export interface TrackPopoverHeaderProps {
  isCapsule: boolean;
  /** Window title ("Audio Tracks" / "Subtitles"). */
  title: string;
  /** Number of available tracks for the counter badge. */
  count: number;
  /** Tooltip/label for the subtitle search button (when search is available). */
  searchLabel?: string;
  /** Handler to open subtitle search (when search is available). */
  onSearch?: () => void;
}

/**
 * Track popover header. In "Capsule" style, splits into two islands:
 * title with counter on the left, action buttons on the right.
 * In other styles, renders as a standard header row of a monolithic window.
 */
export const TrackPopoverHeader: React.FC<TrackPopoverHeaderProps> = ({
  isCapsule,
  title,
  count,
  searchLabel,
  onSearch,
}) => (
  <div className="track-popover__header">
    <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="track-popover__heading">
      <span className="track-popover__title">{title}</span>
      <span className="track-popover__badge">{count}</span>
    </div>
    {onSearch && searchLabel && (
      <div {...glassSurface(isCapsule && "controls-popover", { motion: "none" })} className="track-popover__header-actions">
        <button
          type="button"
          className="track-popover__icon-btn"
          title={searchLabel}
          aria-label={searchLabel}
          onClick={(e) => {
            e.stopPropagation();
            onSearch();
          }}
        >
          <Search size={16} />
        </button>
      </div>
    )}
  </div>
);

