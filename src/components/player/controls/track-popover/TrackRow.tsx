import React from "react";
import { ExternalLink } from "lucide-react";
import {
  TrackDownloadActionButton,
  TrackLiquidProgressFill,
} from "./TrackDownloadVisuals";
import { TrackRadioDot } from "../../../common/TrackRadioDot";

/**
 * Props for a single track selection row in the popover.
 */
export interface TrackRowProps {
  /** Displayed track title (possibly middle-ellipsized). */
  label: string;
  /** Full untruncated track title for the native tooltip. */
  fullTitle?: string;
  /** Whether this track is currently selected. */
  isActive: boolean;
  /** Whether this track is loaded from an external file. */
  isExternal?: boolean;
  /** Tooltip for external file on cursor hover. */
  externalTooltip?: string;
  /** Track selection handler. */
  onSelect: () => void;
  /** Optional ref for auto-scrolling to the active row. */
  itemRef?: React.Ref<HTMLButtonElement>;
  /** Download button label; if omitted, the button is not rendered. */
  downloadLabel?: string;
  /** Cancel download button label. */
  cancelLabel?: string;
  /** Download completion label. */
  completedLabel?: string;
  /** Whether this track is currently downloading. */
  isDownloading?: boolean;
  /** Whether track download recently succeeded (brief checkmark indicator). */
  isCompleted?: boolean;
  /** Current download progress (0..100). */
  downloadProgress?: number;
  /** Track download handler. */
  onDownload?: () => void;
  /** Cancel track download handler. */
  onCancelDownload?: () => void;
}

/**
 * Track list row:
 * - Left: middle-truncated track name and micro-icon for external files.
 * - Background during download: animated liquid loading wave.
 * - Right inside item: neat neon active-selection radio dot.
 * - Right of item: download button (percentage while running, cancel on hover).
 */
export const TrackRow: React.FC<TrackRowProps> = ({
  label,
  fullTitle,
  isActive,
  isExternal = false,
  externalTooltip,
  onSelect,
  itemRef,
  downloadLabel,
  cancelLabel = "Отменить скачивание",
  completedLabel,
  isDownloading = false,
  isCompleted = false,
  downloadProgress = 0,
  onDownload,
  onCancelDownload,
}) => {
  const showLiquidFill = isDownloading || isCompleted;
  const actionStatus: "idle" | "running" | "completed" = isDownloading
    ? "running"
    : isCompleted
    ? "completed"
    : "idle";

  return (
    <div className="track-popover__row">
      <button
        type="button"
        className={`track-popover__item ${
          isActive ? "track-popover__item--active" : ""
        } ${showLiquidFill ? "track-popover__item--liquid" : ""}`}
        ref={itemRef}
        data-hover-rail-target="true"
        data-hover-rail-preserve-bg={showLiquidFill ? "true" : undefined}
        aria-pressed={isActive}
        onClick={onSelect}
        title={fullTitle || label}
      >
        {showLiquidFill && (
          <TrackLiquidProgressFill
            progress={downloadProgress}
            status={isCompleted ? "completed" : "running"}
          />
        )}
        <span className="track-popover__item-main">
          <span className="track-popover__item-title">{label}</span>
          {isExternal && (
            <span
              className="track-badge-ext"
              title={externalTooltip}
              aria-label={externalTooltip}
            >
              <ExternalLink size={10} strokeWidth={2.2} />
            </span>
          )}
        </span>
        <span className="track-popover__item-check" aria-hidden="true">
          <TrackRadioDot active={isActive} />
        </span>
      </button>
      {downloadLabel && onDownload && (
        <TrackDownloadActionButton
          downloadLabel={downloadLabel}
          cancelLabel={cancelLabel}
          completedLabel={completedLabel}
          status={actionStatus}
          progress={downloadProgress}
          iconSize={16}
          onDownload={onDownload}
          onCancel={onCancelDownload}
        />
      )}
    </div>
  );
};
