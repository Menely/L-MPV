import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import { memo, useMemo, useRef } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { ChevronRight, Folder, FolderOpen, LayoutGrid, Search, X } from "lucide-react";
import { hoverRailHostClass, useHoverRail } from "../../motion/useHoverRail";
import { HoverRailTrack } from "../../motion/HoverRailTrack";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import { notifyLiquidGlassSync } from "../../../theme/liquidGlass/LiquidGlassSync";
import {
  buildFolderChildrenMap,
  sortFolders,
  type FolderSortMode,
  type ScreenshotFolderNode,
} from "./types";

interface FolderTreeSidebarProps {
  rootName: string;
  sidebarWidth: number;
  isCapsule: boolean;
  folders: ScreenshotFolderNode[];
  currentRelPath: string | null;
  showAll: boolean;
  allLabel: string;
  allTitle: string;
  expandedPaths: Set<string>;
  folderSearch: string;
  folderSort: FolderSortMode;
  truncatedFolders: boolean;
  locale: string;
  searchPlaceholder: string;
  sortRecentLabel: string;
  sortAlphaLabel: string;
  sortTitle: string;
  clearLabel: string;
  noFoldersLabel: string;
  noMatchesLabel: string;
  truncatedLabel: string;
  onSelectFolder: (relPath: string) => void;
  onToggleShowAll: () => void;
  onToggleExpand: (relPath: string) => void;
  onFolderSearchChange: (value: string) => void;
  onToggleFolderSort: () => void;
}

const TREE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * Compact sidebar showing strictly the real folder tree inside the
 * configured screenshots directory, with L-MPV's sliding hover rail
 * and smooth branch expand/collapse motion.
 */
export const FolderTreeSidebar = memo(function FolderTreeSidebar({
  rootName,
  sidebarWidth,
  isCapsule,
  folders,
  currentRelPath,
  showAll,
  allLabel,
  allTitle,
  expandedPaths,
  folderSearch,
  folderSort,
  truncatedFolders,
  locale,
  searchPlaceholder,
  sortRecentLabel,
  sortAlphaLabel,
  sortTitle,
  clearLabel,
  noFoldersLabel,
  noMatchesLabel,
  truncatedLabel,
  onSelectFolder,
  onToggleShowAll,
  onToggleExpand,
  onFolderSearchChange,
  onToggleFolderSort,
}: FolderTreeSidebarProps) {
  const motionAllowed = useFeatureMotionAllowed("surfaces");
  const listRef = useRef<HTMLDivElement>(null);

  const childrenMap = useMemo(
    () => buildFolderChildrenMap(folders, folderSort, locale),
    [folders, folderSort, locale],
  );

  const normalizedQuery = folderSearch.trim().toLowerCase();

  const searchMatches = useMemo(() => {
    if (!normalizedQuery) return [];
    return sortFolders(
      folders.filter(
        (folder) =>
          folder.name.toLowerCase().includes(normalizedQuery) ||
          folder.rel_path.toLowerCase().includes(normalizedQuery),
      ),
      folderSort,
      locale,
    );
  }, [folders, normalizedQuery, folderSort, locale]);

  const hoverRail = useHoverRail({
    containerRef: listRef,
    syncKey: `${folders.length}:${expandedPaths.size}:${folderSearch}:${folderSort}:${currentRelPath}`,
  });

  const renderBranch = (parentKey: string, depth: number): React.ReactNode => {
    const children = childrenMap.get(parentKey);
    if (!children || children.length === 0) return null;

    // Reserve chevron space only when a sibling in this branch can expand.
    const hasExpandableSibling = children.some(
      (folder) => (childrenMap.get(folder.rel_path)?.length ?? 0) > 0,
    );

    return children.map((folder) => {
      const hasChildren = (childrenMap.get(folder.rel_path)?.length ?? 0) > 0;
      const isExpanded = expandedPaths.has(folder.rel_path);
      const isActive = currentRelPath === folder.rel_path;

      return (
        <div key={folder.rel_path}>
          <div
            className={`screenshots-tree__row${
              isActive ? " screenshots-tree__row--active" : ""
            }`}
            data-hover-rail-target="true"
            data-hover-rail-preserve-bg={isActive ? "true" : undefined}
            style={{ paddingLeft: `${(hasExpandableSibling ? 5 : 8) + depth * 12}px` }}
            onClick={() => onSelectFolder(folder.rel_path)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelectFolder(folder.rel_path);
              } else if (e.key === "ArrowRight" && hasChildren && !isExpanded) {
                e.preventDefault();
                onToggleExpand(folder.rel_path);
              } else if (e.key === "ArrowLeft" && hasChildren && isExpanded) {
                e.preventDefault();
                onToggleExpand(folder.rel_path);
              }
            }}
          >
            {hasChildren ? (
              <button
                type="button"
                className={`screenshots-tree__chevron${
                  isExpanded ? " screenshots-tree__chevron--open" : ""
                }`}
                aria-label={folder.name}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand(folder.rel_path);
                }}
              >
                <ChevronRight size={14} strokeWidth={2.4} />
              </button>
            ) : hasExpandableSibling ? (
              <span className="screenshots-tree__chevron-spacer" aria-hidden="true" />
            ) : null}
            {isActive ? (
              <FolderOpen size={16} strokeWidth={2.1} className="screenshots-tree__icon" />
            ) : (
              <Folder size={16} strokeWidth={2.0} className="screenshots-tree__icon" />
            )}
            <span className="screenshots-tree__label">{folder.name}</span>
            <span className="screenshots-tree__count">{folder.total_file_count}</span>
          </div>

          <AnimatePresence initial={false}>
            {hasChildren && isExpanded && (
              <m.div
                key={`branch-${folder.rel_path}`}
                className="screenshots-tree__branch"
                initial={motionAllowed ? { opacity: 0, height: 0 } : false}
                animate={{ opacity: 1, height: "auto" }}
                exit={motionAllowed ? { opacity: 0, height: 0 } : { opacity: 0 }}
                transition={
                  motionAllowed
                    ? { duration: 0.18, ease: TREE_EASE }
                    : { duration: 0 }
                }
              >
                {renderBranch(folder.rel_path, depth + 1)}
              </m.div>
            )}
          </AnimatePresence>
        </div>
      );
    });
  };

  const innerWidth = isCapsule ? Math.max(0, sidebarWidth - 2) : sidebarWidth;

  return (
    <m.aside
      {...glassSurface(isCapsule && "screenshots", { motion: "none" })} className="screenshots-sidebar"
      initial={
        motionAllowed
          ? { opacity: 0, width: 0, marginRight: 0, borderLeftWidth: 0, borderRightWidth: 0 }
          : false
      }
      animate={{
        opacity: 1,
        width: sidebarWidth,
        marginRight: isCapsule ? 8 : 0,
        borderLeftWidth: isCapsule ? 1 : 0,
        borderRightWidth: isCapsule ? 1 : 0,
      }}
      exit={
        motionAllowed
          ? { opacity: 0, width: 0, marginRight: 0, borderLeftWidth: 0, borderRightWidth: 0 }
          : { opacity: 0 }
      }
      transition={motionAllowed ? { duration: 0.22, ease: TREE_EASE } : { duration: 0 }}
      onUpdate={() => notifyLiquidGlassSync()}
    >
      <div className="screenshots-sidebar__inner" style={{ width: innerWidth }}>
        <div className="screenshots-sidebar__head">
          <div className="screenshots-sidebar__top">
            <button
              type="button"
              className={`screenshots-sidebar__root-btn${
                currentRelPath === "" ? " screenshots-sidebar__root-btn--active" : ""
              }`}
              onClick={() => onSelectFolder("")}
            >
              <FolderOpen size={16} strokeWidth={2.1} />
              <span>{rootName}</span>
            </button>
            <button
              type="button"
              className="screenshots-sidebar__sort-btn"
              aria-label={sortTitle}
              onClick={onToggleFolderSort}
            >
              {folderSort === "recent" ? sortRecentLabel : sortAlphaLabel}
            </button>
          </div>

          <div className="screenshots-search-field">
            <Search size={14} strokeWidth={2.2} className="screenshots-search-field__icon" />
            <input
              type="text"
              value={folderSearch}
              onChange={(e) => onFolderSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="screenshots-search-field__input"
            />
            {folderSearch && (
              <button
                type="button"
                className="screenshots-search-field__clear"
                aria-label={clearLabel}
                onClick={() => onFolderSearchChange("")}
              >
                <X size={12} strokeWidth={2.4} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`screenshots-sidebar__all-btn${
              showAll ? " screenshots-sidebar__all-btn--active" : ""
            }`}
            aria-label={allTitle}
            aria-pressed={showAll}
            onClick={onToggleShowAll}
          >
            <LayoutGrid size={16} strokeWidth={2.1} />
            <span>{allLabel}</span>
          </button>
        </div>

        <div
          ref={listRef}
          data-lg-mutation="scroll" className={hoverRailHostClass("screenshots-sidebar__list", hoverRail.hoverEnabled)}
          onPointerMove={hoverRail.handlePointerMove}
          onPointerLeave={hoverRail.handlePointerLeave}
          onScroll={hoverRail.handleScroll}
        >
          <HoverRailTrack rail={hoverRail} />
          {normalizedQuery ? (
            searchMatches.length > 0 ? (
              searchMatches.map((folder) => {
                const isActive = currentRelPath === folder.rel_path;
                return (
                  <button
                    key={folder.rel_path}
                    type="button"
                    className={`screenshots-tree__row${
                      isActive ? " screenshots-tree__row--active" : ""
                    }`}
                    data-hover-rail-target="true"
                    data-hover-rail-preserve-bg={isActive ? "true" : undefined}
                    style={{ paddingLeft: "8px" }}
                    onClick={() => onSelectFolder(folder.rel_path)}
                  >
                    {isActive ? (
                      <FolderOpen size={16} strokeWidth={2.1} className="screenshots-tree__icon" />
                    ) : (
                      <Folder size={16} strokeWidth={2.0} className="screenshots-tree__icon" />
                    )}
                    <span className="screenshots-tree__label">{folder.name}</span>
                    <span className="screenshots-tree__count">{folder.total_file_count}</span>
                  </button>
                );
              })
            ) : (
              <div className="screenshots-sidebar__empty">{noMatchesLabel}</div>
            )
          ) : folders.length > 0 ? (
            renderBranch("", 0)
          ) : (
            <div className="screenshots-sidebar__empty">{noFoldersLabel}</div>
          )}

          {truncatedFolders && (
            <div className="screenshots-sidebar__hint">{truncatedLabel}</div>
          )}
        </div>
      </div>
    </m.aside>
  );
});
