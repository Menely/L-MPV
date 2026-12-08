import { SelectionRail } from "../../motion/SelectionRail";
import React from "react";
import { CollapseAllMorphIcon } from "../../common/CollapseAllMorphIcon";
import { CategoryKey, MediaInfoCategoryTab } from "./mediaInfoTypes";

interface MediaInfoTabsBarProps {
  tabs: MediaInfoCategoryTab[];
  activeCategory: CategoryKey;
  onSelectCategory: (category: CategoryKey) => void;
  areAllCollapsed: boolean;
  onToggleCollapseAll: () => void;
  useRussian: boolean;
  style?: React.CSSProperties;
}

export const MediaInfoTabsBar: React.FC<MediaInfoTabsBarProps> = React.memo(({
  tabs,
  activeCategory,
  onSelectCategory,
  areAllCollapsed,
  onToggleCollapseAll,
  useRussian,
  style,
}) => {
  if (tabs.length <= 1) return null;

  return (
    <div className="mediainfo-standalone__tabs-bar" style={style}>
      <SelectionRail activeKey={activeCategory} className="mediainfo-standalone__tabs-list">
        {tabs.map((tab) => {
          const isActive = activeCategory === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              aria-current={isActive ? "true" : undefined}
              className={`mediainfo-tab-chip ${isActive ? "mediainfo-tab-chip--active" : ""}`}
              onClick={() => onSelectCategory(isActive && tab.key !== "all" ? "all" : tab.key)}
            >
              <span className="mediainfo-tab-chip__label">{tab.label}</span>
              {tab.count > 1 && (
                <span className="mediainfo-tab-chip__badge">{tab.count}</span>
              )}
            </button>
          );
        })}
      </SelectionRail>

      <span className="mediainfo-tabs-divider" aria-hidden="true" />

      <button
        type="button"
        className="mediainfo-tab-action-btn"
        onClick={onToggleCollapseAll}
      >
        <CollapseAllMorphIcon collapsed={areAllCollapsed} size={12} />
        <span>
          {areAllCollapsed
            ? useRussian ? "Развернуть" : "Expand"
            : useRussian ? "Свернуть" : "Collapse"}
        </span>
      </button>
    </div>
  );
});

MediaInfoTabsBar.displayName = "MediaInfoTabsBar";
