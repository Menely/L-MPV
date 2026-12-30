import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import { X } from "lucide-react";
import { MediaInfoTabs } from "./MediaInfoTabs";
import type { MediaInfoOverlayTab } from "./mediaInfoOverlayUtils";

/**
 * Props for the MediaInfo overlay header component.
 */
export interface MediaInfoHeaderProps {
  isCapsule: boolean;
  /** Window title text. */
  title: string;
  /** Tooltip and aria-label for the close button. */
  closeLabel: string;
  /** Active overlay tab. */
  activeTab: MediaInfoOverlayTab;
  /** Handler for switching the active tab. */
  onTabChange: (tab: MediaInfoOverlayTab) => void;
  /** Handler for clicking the close button. */
  onClose: () => void;
}

/**
 * Header component for the media info overlay.
 * In "Capsule" style, groups three floating islands into a compact row:
 * 1. Window title ("MediaInfo")
 * 2. Tab switcher bar (Summary, Rendering, Tracks)
 * 3. Close button (cross)
 * In other styles, rendered as a unified header bar with a divider.
 */
export const MediaInfoHeader: React.FC<MediaInfoHeaderProps> = ({
  isCapsule,
  title,
  closeLabel,
  activeTab,
  onTabChange,
  onClose,
}) => {
  return (
    <div className="media-info__header">
      <div {...glassSurface(isCapsule && "media-info", { motion: "none" })} className="media-info__header-left">
        <h2 id="media-info-title" className="media-info__title">
          {title}
        </h2>
      </div>

      <MediaInfoTabs isCapsule={isCapsule} activeTab={activeTab} onTabChange={onTabChange} />

      <div {...glassSurface(isCapsule && "media-info", { motion: "none" })} className="media-info__header-actions">
        <button
          type="button"
          className="modal__close media-info__close"
          onClick={onClose}
          aria-label={closeLabel}
        >
          <X size={16} strokeWidth={2.4} />
        </button>
      </div>
    </div>
  );
};

