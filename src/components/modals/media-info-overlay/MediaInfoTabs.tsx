import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import { SelectionRail } from "../../motion/SelectionRail";
import React, { useRef } from "react";
import type { MediaInfoOverlayTab } from "./mediaInfoOverlayUtils";
import { useTranslation } from "../../../i18n/LanguageContext";

/**
 * Props for the MediaInfo popup tab switcher bar.
 */
export interface MediaInfoTabsProps {
  isCapsule: boolean;
  /** Active tab. */
  activeTab: MediaInfoOverlayTab;
  /** Tab switch handler. */
  onTabChange: (tab: MediaInfoOverlayTab) => void;
}

/**
 * Modular tab navigation component for the media info overlay (I key).
 * In "Capsule" style, rendered as a standalone floating island with chips.
 * In "Modern" and "Classic" styles, rendered as a monolithic bar below the header.
 */
export const MediaInfoTabs: React.FC<MediaInfoTabsProps> = ({
  isCapsule,
  activeTab,
  onTabChange,
}) => {
  const { dict } = useTranslation();
  const lastWheelTimeRef = useRef<number>(0);

  const tabs: Array<{ id: MediaInfoOverlayTab; label: string }> = [
    { id: "summary", label: dict.mediaInfoModal.tabSummary },
    { id: "rendering", label: dict.mediaInfoModal.tabRendering },
    { id: "tracks", label: dict.mediaInfoModal.tabTracks },
  ];

  const handleWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    const now = Date.now();
    // 180ms threshold prevents erratic tab skipping during continuous wheel scrolling
    if (now - lastWheelTimeRef.current < 180) {
      return;
    }
    lastWheelTimeRef.current = now;

    const order: MediaInfoOverlayTab[] = ["summary", "rendering", "tracks"];
    const currentIndex = order.indexOf(activeTab);
    if (e.deltaY > 0) {
      const nextIndex = (currentIndex + 1) % order.length;
      onTabChange(order[nextIndex]);
    } else if (e.deltaY < 0) {
      const prevIndex = (currentIndex - 1 + order.length) % order.length;
      onTabChange(order[prevIndex]);
    }
  };

  return (
    <SelectionRail activeKey={activeTab}
      {...glassSurface(isCapsule && "media-info", { motion: "none" })} className="media-info__tabs"
      role="tablist"
      aria-label={dict.mediaInfoModal.tabsAriaLabel}
      onWheel={handleWheel}
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`media-info__tab-btn ${
              isActive ? "media-info__tab-btn--active" : ""
            }`}
            onClick={() => onTabChange(tab.id)}
          >
            <span className="media-info__tab-text">{tab.label}</span>
          </button>
        );
      })}
    </SelectionRail>
  );
};

