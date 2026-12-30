import { glassSurface } from "../../theme/liquidGlass/surfaceRoles";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  CheckSquare,
  Copy,
  Folder,
  FolderOpen,
  PanelLeft,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { MotionSurface } from "../motion/MotionSurface";
import { useSurfaceDismiss } from "../motion/useSurfaceDismiss";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import { useTranslation } from "../../i18n/LanguageContext";
import { showOsd } from "../../hooks/useOsd";
import {
  beginInternalFileDrop,
  endInternalFileDrop,
} from "../../utils/fileDropTargets";
import {
  getSavedControlBarStyle,
  type ControlBarStyle,
} from "../../theme/controlBarStyle";
import {
  notifyLiquidGlassAnimation,
  notifyLiquidGlassSync,
} from "../../theme/liquidGlass/LiquidGlassSync";
import { FolderTreeSidebar } from "./screenshots/FolderTreeSidebar";
import { ScreenshotGrid } from "./screenshots/ScreenshotGrid";
import { ScreenshotStageViewer } from "./screenshots/ScreenshotStageViewer";
import { useScreenshotPreview } from "./screenshots/useScreenshotPreview";
import { useScreenshotThumbnails } from "./screenshots/useScreenshotThumbnails";
import {
  SCREENSHOT_SAVED_EVENT,
  getAncestorRelPaths,
  getBreadcrumbSegments,
  getSavedFileSort,
  getSavedFolderSort,
  getSavedGridCols,
  saveFileSort,
  saveFolderSort,
  saveGridCols,
  sortFolders,
  type DeleteScreenshotsResult,
  type FileSortMode,
  type FolderSortMode,
  type ScreenshotFileItem,
  type ScreenshotGridCols,
  type ScreenshotsFolderSnapshot,
} from "./screenshots/types";

interface ScreenshotsModalProps {
  onClose: () => void;
}

const GRID_COL_OPTIONS: ScreenshotGridCols[] = [3, 4, 5];
const UI_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface ResponsiveWidths {
  sidebarW: number;
  filterW: number;
  isNarrow: boolean;
}

function readResponsiveWidths(): ResponsiveWidths {
  if (typeof window === "undefined") return { sidebarW: 218, filterW: 176, isNarrow: false };
  if (window.matchMedia("(max-width: 620px)").matches) {
    return { sidebarW: 152, filterW: 124, isNarrow: true };
  }
  if (window.matchMedia("(max-width: 780px)").matches) {
    return { sidebarW: 176, filterW: 146, isNarrow: false };
  }
  return { sidebarW: 218, filterW: 176, isNarrow: false };
}

function useScreenshotsResponsiveWidths(): ResponsiveWidths {
  const [widths, setWidths] = useState<ResponsiveWidths>(readResponsiveWidths);

  useEffect(() => {
    const mqNarrow = window.matchMedia("(max-width: 620px)");
    const mqMedium = window.matchMedia("(max-width: 780px)");
    const update = () => setWidths(readResponsiveWidths());
    mqNarrow.addEventListener("change", update);
    mqMedium.addEventListener("change", update);
    return () => {
      mqNarrow.removeEventListener("change", update);
      mqMedium.removeEventListener("change", update);
    };
  }, []);

  return widths;
}

/**
 * Compact, ergonomic screenshot browser strictly constrained to the player's
 * safe corridor between Titlebar and PlayerControls across all themes/styles.
 */
export function ScreenshotsModal({ onClose }: ScreenshotsModalProps) {
  const { dict, locale } = useTranslation();
  const text = dict.screenshotsGallery;
  const [fileFilterOpen, setFileFilterOpen] = useState(false);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const { handleClose } = useSurfaceDismiss({
    onClose,
    closeOnEscape: !fileFilterOpen && activeFilePath === null,
  });
  const motionAllowed = useFeatureMotionAllowed("surfaces");
  const iconMotionAllowed = useFeatureMotionAllowed("iconMorph");
  const {
    acquireThumbnail,
    releaseThumbnail,
    loadThumbnail,
  } = useScreenshotThumbnails();
  const { peekCachedPreview, touchCachedPreview, loadPreview } = useScreenshotPreview();

  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle(),
  );
  const isCapsule = controlBarStyle === "capsule";
  const { sidebarW, filterW, isNarrow } = useScreenshotsResponsiveWidths();

  const [snapshot, setSnapshot] = useState<ScreenshotsFolderSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [currentRelPath, setCurrentRelPath] = useState<string>("");
  const [showAll, setShowAll] = useState(false);

  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set());
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [folderSearch, setFolderSearch] = useState("");
  const [fileSearch, setFileSearch] = useState("");

  const [folderSort, setFolderSort] = useState<FolderSortMode>(getSavedFolderSort);
  const [fileSort, setFileSort] = useState<FileSortMode>(getSavedFileSort);
  const [cols, setCols] = useState<ScreenshotGridCols>(getSavedGridCols);

  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [refreshSpin, setRefreshSpin] = useState(0);

  const requestSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const savedRefreshTimerRef = useRef<number | null>(null);
  const currentRelPathRef = useRef(currentRelPath);
  const showAllRef = useRef(showAll);
  currentRelPathRef.current = currentRelPath;
  showAllRef.current = showAll;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedRefreshTimerRef.current !== null) {
        window.clearTimeout(savedRefreshTimerRef.current);
        savedRefreshTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const syncStyle = () => setControlBarStyle(getSavedControlBarStyle());
    window.addEventListener("ui-settings-changed", syncStyle);
    window.addEventListener("l-mpv-control-bar-style-changed", syncStyle);
    window.addEventListener("l-mpv-settings-changed", syncStyle);
    return () => {
      window.removeEventListener("ui-settings-changed", syncStyle);
      window.removeEventListener("l-mpv-control-bar-style-changed", syncStyle);
      window.removeEventListener("l-mpv-settings-changed", syncStyle);
    };
  }, []);

  const loadSnapshot = useCallback(
    async (
      relPath: string,
      opts?: { preserveSelection?: boolean; recursive?: boolean; forceRefresh?: boolean },
    ) => {
      const seq = ++requestSeqRef.current;
      const recursive = opts?.recursive ?? false;
      const forceRefresh = opts?.forceRefresh ?? false;
      setLoading(true);
      setError(null);
      try {
        const result = await invoke<ScreenshotsFolderSnapshot>(
          "get_screenshots_folder_snapshot",
          { relPath, recursive, forceRefresh },
        );
        if (seq !== requestSeqRef.current || !mountedRef.current) return;
        setSnapshot(result);
        if (!recursive) {
          setCurrentRelPath(result.current_rel_path);
        }
        if (!opts?.preserveSelection) {
          setSelectedPaths(new Set());
        } else {
          const valid = new Set(result.files.map((f) => f.rel_path));
          setSelectedPaths((prev) => {
            const next = new Set<string>();
            for (const item of prev) {
              if (valid.has(item)) next.add(item);
            }
            return next;
          });
        }
        if (!recursive) {
          const ancestors = getAncestorRelPaths(result.current_rel_path);
          if (ancestors.length > 0) {
            setExpandedPaths((prev) => {
              const next = new Set(prev);
              for (const a of ancestors) next.add(a);
              return next;
            });
          }
        }
      } catch (err) {
        if (seq !== requestSeqRef.current || !mountedRef.current) return;
        setError(String(err));
      } finally {
        if (seq === requestSeqRef.current && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadSnapshot("", { forceRefresh: true });
  }, [loadSnapshot]);

  // Refresh live when the user captures a new screenshot without resetting on folder changes.
  useEffect(() => {
    const onSaved = () => {
      if (savedRefreshTimerRef.current !== null) {
        window.clearTimeout(savedRefreshTimerRef.current);
      }
      savedRefreshTimerRef.current = window.setTimeout(() => {
        savedRefreshTimerRef.current = null;
        if (!mountedRef.current) return;
        const activeShowAll = showAllRef.current;
        void loadSnapshot(activeShowAll ? "" : currentRelPathRef.current, {
          preserveSelection: true,
          recursive: activeShowAll,
          forceRefresh: false,
        });
      }, 280);
    };
    window.addEventListener(SCREENSHOT_SAVED_EVENT, onSaved);
    return () => {
      window.removeEventListener(SCREENSHOT_SAVED_EVENT, onSaved);
      if (savedRefreshTimerRef.current !== null) {
        window.clearTimeout(savedRefreshTimerRef.current);
        savedRefreshTimerRef.current = null;
      }
    };
  }, [loadSnapshot]);

  // Keep Liquid Glass slots synced whenever layout or sidebar visibility changes.
  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(280);
    return () => {
      queueMicrotask(() => {
        notifyLiquidGlassSync();
        notifyLiquidGlassAnimation(280);
      });
    };
  }, [controlBarStyle, sidebarOpen]);

  useEffect(() => {
    if (fileFilterOpen) {
      fileInputRef.current?.focus();
    } else {
      fileInputRef.current?.blur();
    }
  }, [fileFilterOpen]);

  // Dismiss the expanded filter before letting Escape close the gallery modal.
  useEffect(() => {
    if (!fileFilterOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (fileSearch) {
        setFileSearch("");
        fileInputRef.current?.focus();
      } else {
        setFileFilterOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [fileFilterOpen, fileSearch]);

  const navigateTo = useCallback(
    (relPath: string) => {
      setShowAll(false);
      setActiveFilePath(null);
      setFileSearch("");
      void loadSnapshot(relPath, { recursive: false });
    },
    [loadSnapshot],
  );

  const handleToggleShowAll = useCallback(() => {
    const next = !showAll;
    setShowAll(next);
    setActiveFilePath(null);
    setFileSearch("");
    if (next) {
      void loadSnapshot("", { recursive: true });
    } else {
      void loadSnapshot(currentRelPath, { recursive: false });
    }
  }, [showAll, currentRelPath, loadSnapshot]);

  const handleToggleFileFilter = useCallback(() => {
    setFileFilterOpen((prev) => !prev);
  }, []);

  const handleToggleExpand = useCallback((relPath: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  }, []);

  const handleToggleFolderSort = useCallback(() => {
    setFolderSort((prev) => {
      const next: FolderSortMode = prev === "recent" ? "alpha" : "recent";
      saveFolderSort(next);
      return next;
    });
  }, []);

  const handleToggleFileSort = useCallback(() => {
    setFileSort((prev) => {
      const next: FileSortMode = prev === "newest" ? "oldest" : "newest";
      saveFileSort(next);
      return next;
    });
  }, []);

  const handleChangeCols = useCallback((nextCols: ScreenshotGridCols) => {
    setCols(nextCols);
    setActiveFilePath(null);
    saveGridCols(nextCols);
  }, []);

  const handleToggleMultiSelect = useCallback(() => {
    setMultiSelect((prev) => {
      if (prev) setSelectedPaths(new Set());
      else setActiveFilePath(null);
      return !prev;
    });
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshSpin((prev) => prev + 1);
    void loadSnapshot(showAll ? "" : currentRelPath, {
      preserveSelection: true,
      recursive: showAll,
      forceRefresh: true,
    });
  }, [currentRelPath, showAll, loadSnapshot]);

  const handleCopyFile = useCallback(
    async (file: ScreenshotFileItem) => {
      try {
        await invoke("copy_screenshot_to_clipboard", { relPath: file.rel_path });
        showOsd(text.copiedToast(file.name), { icon: "screenshot" });
      } catch (err) {
        showOsd(text.copyError(String(err)), { isError: true });
      }
    },
    [text],
  );

  const handleCopyFileAction = useCallback(
    (file: ScreenshotFileItem) => {
      void handleCopyFile(file);
    },
    [handleCopyFile],
  );

  const handleOpenViewer = useCallback(
    async (file: ScreenshotFileItem) => {
      try {
        await invoke("open_screenshot_in_viewer", { relPath: file.rel_path });
      } catch (err) {
        showOsd(text.openError(String(err)), { isError: true });
      }
    },
    [text],
  );

  const handleRevealInExplorer = useCallback(
    async (relPath: string, selectFile: boolean) => {
      try {
        await invoke("open_screenshot_in_explorer", { relPath, selectFile });
      } catch (err) {
        showOsd(text.openError(String(err)), { isError: true });
      }
    },
    [text],
  );

  const handleRevealFileAction = useCallback(
    (file: ScreenshotFileItem) => {
      void handleRevealInExplorer(file.rel_path, true);
    },
    [handleRevealInExplorer],
  );

  const handleDeletePaths = useCallback(
    async (paths: string[]): Promise<string[]> => {
      if (paths.length === 0 || busy) return [];
      setBusy(true);
      try {
        const res = await invoke<DeleteScreenshotsResult>("delete_screenshots", {
          relPaths: paths,
        });
        if (res.deleted.length > 0) {
          showOsd(text.deletedToast(res.deleted.length), { icon: "info" });
        }
        if (res.failed.length > 0) {
          showOsd(text.deletePartialError(res.failed.length), { isError: true });
        }
        if (!mountedRef.current) return res.deleted;
        setSelectedPaths(new Set());
        const activeShowAll = showAllRef.current;
        await loadSnapshot(activeShowAll ? "" : currentRelPathRef.current, {
          recursive: activeShowAll,
        });
        return res.deleted;
      } catch (err) {
        showOsd(text.deleteError(String(err)), { isError: true });
        return [];
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [busy, loadSnapshot, text],
  );

  const handleDeleteSingleFile = useCallback(
    (file: ScreenshotFileItem) => {
      void handleDeletePaths([file.rel_path]);
    },
    [handleDeletePaths],
  );

  const handleCardClick = useCallback(
    (file: ScreenshotFileItem) => {
      if (multiSelect) {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(file.rel_path)) next.delete(file.rel_path);
          else next.add(file.rel_path);
          return next;
        });
        return;
      }
      setActiveFilePath(file.rel_path);
    },
    [multiSelect],
  );

  const handleDragOut = useCallback(
    (file: ScreenshotFileItem) => {
      const paths =
        selectedPaths.size > 0 && selectedPaths.has(file.rel_path)
          ? Array.from(selectedPaths)
          : [file.rel_path];
      const absolutePaths = snapshot
        ? paths.map((rel) => `${snapshot.root_path}/${rel}`)
        : [];
      if (absolutePaths.length > 0) beginInternalFileDrop(absolutePaths);
      void invoke("start_screenshot_drag", { relPaths: paths })
        .catch((err) => {
          showOsd(text.openError(String(err)), { isError: true });
        })
        .finally(() => {
          // Keep suppression briefly after DoDragDrop unwinds so late WebView drop events are ignored.
          if (absolutePaths.length > 0) endInternalFileDrop(absolutePaths, 400);
        });
    },
    [selectedPaths, snapshot, text],
  );

  const deferredFileSearch = useDeferredValue(fileSearch);
  const deferredFolderSearch = useDeferredValue(folderSearch);

  const directSubfolders = useMemo(() => {
    if (!snapshot || showAll) return [];
    const key = currentRelPath === "" ? null : currentRelPath;
    return sortFolders(
      snapshot.folders.filter((f) => f.parent_rel_path === key),
      folderSort,
      locale,
    );
  }, [snapshot, showAll, currentRelPath, folderSort, locale]);

  const visibleFiles = useMemo(() => {
    if (!snapshot) return [];
    const query = deferredFileSearch.trim().toLowerCase();
    const filtered = query
      ? snapshot.files.filter((f) => f.name.toLowerCase().includes(query))
      : snapshot.files;
    return [...filtered].sort((a, b) =>
      fileSort === "newest"
        ? b.modified_ms - a.modified_ms || b.name.localeCompare(a.name, locale)
        : a.modified_ms - b.modified_ms || a.name.localeCompare(b.name, locale),
    );
  }, [snapshot, deferredFileSearch, fileSort, locale]);

  const activeIndex = useMemo(() => {
    if (!activeFilePath) return -1;
    return visibleFiles.findIndex((f) => f.rel_path === activeFilePath);
  }, [activeFilePath, visibleFiles]);

  const activeFile = activeIndex >= 0 ? visibleFiles[activeIndex] : null;

  // Keep stage selection valid if live refresh or filtering removes the active file.
  useEffect(() => {
    if (!activeFilePath) return;
    if (visibleFiles.some((f) => f.rel_path === activeFilePath)) return;
    setActiveFilePath(visibleFiles[0]?.rel_path ?? null);
  }, [activeFilePath, visibleFiles]);

  const handleStagePrev = useCallback(() => {
    if (activeIndex > 0) {
      setActiveFilePath(visibleFiles[activeIndex - 1].rel_path);
    }
  }, [activeIndex, visibleFiles]);

  const handleStageNext = useCallback(() => {
    if (activeIndex >= 0 && activeIndex < visibleFiles.length - 1) {
      setActiveFilePath(visibleFiles[activeIndex + 1].rel_path);
    }
  }, [activeIndex, visibleFiles]);

  const handleDeleteFromStage = useCallback(
    async (file: ScreenshotFileItem) => {
      const idx = visibleFiles.findIndex((f) => f.rel_path === file.rel_path);
      const fallback =
        idx >= 0
          ? visibleFiles[idx + 1]?.rel_path ?? visibleFiles[idx - 1]?.rel_path ?? null
          : null;
      const deleted = await handleDeletePaths([file.rel_path]);
      if (mountedRef.current && deleted.includes(file.rel_path)) {
        setActiveFilePath(fallback);
      }
    },
    [handleDeletePaths, visibleFiles],
  );

  // Stage keyboard shortcuts (Escape returns to grid, arrows step, Ctrl+C copies, Delete removes).
  useEffect(() => {
    if (!activeFile || fileFilterOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        setActiveFilePath(null);
        return;
      }
      if (inInput) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        handleStagePrev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        handleStageNext();
      } else if (event.key === "Delete") {
        event.preventDefault();
        event.stopPropagation();
        void handleDeleteFromStage(activeFile);
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.code === "KeyC" &&
        !window.getSelection()?.toString()
      ) {
        event.preventDefault();
        event.stopPropagation();
        void handleCopyFile(activeFile);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    activeFile,
    fileFilterOpen,
    handleStagePrev,
    handleStageNext,
    handleDeleteFromStage,
    handleCopyFile,
  ]);

  const selectedFiles = useMemo(
    () => visibleFiles.filter((f) => selectedPaths.has(f.rel_path)),
    [visibleFiles, selectedPaths],
  );

  const breadcrumbs = useMemo(
    () => getBreadcrumbSegments(currentRelPath),
    [currentRelPath],
  );

  const rootName = snapshot?.root_name || "screenshots";

  return (
    <div
      className="modal-overlay screenshots-modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <MotionSurface
        kind="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={text.title}
        {...glassSurface(!isCapsule && "screenshots", { motion: "none" })} className={`screenshots-modal-card${isCapsule ? " screenshots-modal-card--capsule" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <AnimatePresence initial={false}>
          {sidebarOpen && (
            <FolderTreeSidebar
              key="screenshots-sidebar"
              rootName={rootName}
              sidebarWidth={sidebarW}
              isCapsule={isCapsule}
              folders={snapshot?.folders ?? []}
              currentRelPath={showAll ? null : currentRelPath}
              showAll={showAll}
              allLabel={text.allScreenshots}
              allTitle={text.allScreenshotsTitle}
              expandedPaths={expandedPaths}
              folderSearch={deferredFolderSearch}
              folderSort={folderSort}
              truncatedFolders={snapshot?.truncated_folders ?? false}
              locale={locale}
              searchPlaceholder={text.folderSearchPlaceholder}
              sortRecentLabel={text.sortRecent}
              sortAlphaLabel={text.sortAlpha}
              sortTitle={text.folderSortTitle}
              clearLabel={text.clearSelection}
              noFoldersLabel={text.noSubfolders}
              noMatchesLabel={text.noFolderMatches}
              truncatedLabel={text.truncatedFolders}
              onSelectFolder={(rel) => navigateTo(rel)}
              onToggleShowAll={handleToggleShowAll}
              onToggleExpand={handleToggleExpand}
              onFolderSearchChange={setFolderSearch}
              onToggleFolderSort={handleToggleFolderSort}
            />
          )}
        </AnimatePresence>

        <div className="screenshots-main">
          <div {...glassSurface(isCapsule && "screenshots", { motion: "none" })} className="screenshots-toolbar">
            <div className="screenshots-toolbar__nav">
              <button
                type="button"
                className={`screenshots-icon-btn${sidebarOpen ? " screenshots-icon-btn--active" : ""}`}
                title={text.toggleSidebar}
                aria-label={text.toggleSidebar}
                onClick={() => setSidebarOpen((v) => !v)}
              >
                <PanelLeft size={16} strokeWidth={2.2} />
              </button>

              <span className="screenshots-toolbar__divider" aria-hidden="true" />

              <nav className="screenshots-breadcrumbs" aria-label="Breadcrumb">
                <button
                  type="button"
                  className={`screenshots-crumb${
                    !showAll && currentRelPath === "" ? " screenshots-crumb--current" : ""
                  }`}
                  onClick={() => navigateTo("")}
                >
                  {rootName}
                </button>
                {showAll ? (
                  <span className="screenshots-crumb-wrap">
                    <span className="screenshots-crumb-sep" aria-hidden="true">/</span>
                    <span className="screenshots-crumb screenshots-crumb--current">
                      {text.allScreenshots} ({visibleFiles.length})
                    </span>
                  </span>
                ) : (
                  breadcrumbs.map((seg, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <span key={seg.relPath} className="screenshots-crumb-wrap">
                        <span className="screenshots-crumb-sep" aria-hidden="true">/</span>
                        <button
                          type="button"
                          className={`screenshots-crumb${
                            isLast ? " screenshots-crumb--current" : ""
                          }`}
                          disabled={isLast}
                          onClick={() => navigateTo(seg.relPath)}
                        >
                          {seg.label}
                        </button>
                      </span>
                    );
                  })
                )}
              </nav>
            </div>

            <div className="screenshots-toolbar__controls">
              <m.div
                className={`screenshots-filter${
                  fileFilterOpen ? " screenshots-filter--open" : ""
                }${fileSearch.trim() ? " screenshots-filter--has-query" : ""}`}
                initial={false}
                animate={{ width: fileFilterOpen ? filterW : 28 }}
                transition={
                  motionAllowed
                    ? { duration: 0.22, ease: UI_EASE }
                    : { duration: 0 }
                }
              >
                <div className="screenshots-filter__field" aria-hidden={!fileFilterOpen}>
                  <input
                    ref={fileInputRef}
                    type="text"
                    value={fileSearch}
                    tabIndex={fileFilterOpen ? undefined : -1}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder={text.fileFilterPlaceholder}
                    aria-label={text.fileFilterPlaceholder}
                    className="screenshots-filter__input"
                  />
                  {fileFilterOpen && fileSearch && (
                    <button
                      type="button"
                      className="screenshots-filter__clear"
                      aria-label={text.clearSelection}
                      onClick={() => {
                        setFileSearch("");
                        fileInputRef.current?.focus();
                      }}
                    >
                      <X size={12} strokeWidth={2.4} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  className="screenshots-filter__btn"
                  aria-label={text.fileFilterPlaceholder}
                  aria-expanded={fileFilterOpen}
                  onClick={handleToggleFileFilter}
                >
                  <Search size={16} strokeWidth={2.2} />
                </button>
              </m.div>

              <div className="screenshots-cols-group" role="group" aria-label={text.gridDensity}>
                {GRID_COL_OPTIONS.map((opt) => {
                  const isActive = cols === opt;
                  return (
                    <button
                      key={opt}
                      type="button"
                      className={`screenshots-cols-btn${
                        isActive ? " screenshots-cols-btn--active" : ""
                      }`}
                      onClick={() => handleChangeCols(opt)}
                    >
                      {isActive && (
                        <m.span
                          layoutId="screenshots-cols-pill"
                          className="screenshots-cols-btn__pill"
                          transition={
                            motionAllowed
                              ? { type: "spring", stiffness: 460, damping: 34 }
                              : { duration: 0 }
                          }
                        />
                      )}
                      <span className="screenshots-cols-btn__label">{opt}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                className="screenshots-icon-btn"
                title={fileSort === "newest" ? text.sortNewest : text.sortOldest}
                aria-label={fileSort === "newest" ? text.sortNewest : text.sortOldest}
                onClick={handleToggleFileSort}
              >
                {fileSort === "newest" ? (
                  <ArrowDownWideNarrow size={16} strokeWidth={2.2} />
                ) : (
                  <ArrowUpNarrowWide size={16} strokeWidth={2.2} />
                )}
              </button>

              <button
                type="button"
                className={`screenshots-icon-btn${multiSelect ? " screenshots-icon-btn--active" : ""}`}
                title={text.multiSelect}
                aria-label={text.multiSelect}
                onClick={handleToggleMultiSelect}
              >
                <CheckSquare size={16} strokeWidth={2.2} />
              </button>

              <button
                type="button"
                className="screenshots-icon-btn"
                aria-label={text.refresh}
                onClick={handleRefresh}
              >
                <m.span
                  data-lg-mutation="ignore" className="screenshots-icon-btn__spin"
                  initial={false}
                  animate={{ rotate: iconMotionAllowed ? refreshSpin * 360 : 0 }}
                  transition={
                    iconMotionAllowed
                      ? { duration: 0.42, ease: UI_EASE }
                      : { duration: 0 }
                  }
                >
                  <RefreshCw size={16} strokeWidth={2.2} />
                </m.span>
              </button>

              <button
                type="button"
                className="screenshots-icon-btn"
                title={text.openInExplorer}
                aria-label={text.openInExplorer}
                onClick={() => void handleRevealInExplorer(currentRelPath, false)}
              >
                <FolderOpen size={16} strokeWidth={2.2} />
              </button>

              <button
                type="button"
                className="screenshots-icon-btn screenshots-icon-btn--close"
                aria-label={text.close}
                onClick={handleClose}
              >
                <X size={16} strokeWidth={2.4} />
              </button>
            </div>
          </div>

          <div {...glassSurface(isCapsule && "screenshots", { motion: "none" })} className="screenshots-grid-panel">
            {activeFile && (
              <ScreenshotStageViewer
                files={visibleFiles}
                activeFile={activeFile}
                activeIndex={activeIndex}
                locale={locale}
                busy={busy}
                copyLabel={text.copyAction}
                openExternalLabel={text.openExternalAction}
                revealLabel={text.revealAction}
                deleteLabel={text.deleteAction}
                backToGridLabel={text.backToGrid}
                prevLabel={text.prevScreenshot}
                nextLabel={text.nextScreenshot}
                previewErrorLabel={text.previewError}
                acquireThumbnail={acquireThumbnail}
                releaseThumbnail={releaseThumbnail}
                loadThumbnail={loadThumbnail}
                peekCachedPreview={peekCachedPreview}
                touchCachedPreview={touchCachedPreview}
                loadPreview={loadPreview}
                onSelect={(f) => setActiveFilePath(f.rel_path)}
                onPrev={handleStagePrev}
                onNext={handleStageNext}
                onCopy={(f) => void handleCopyFile(f)}
                onOpenExternal={(f) => void handleOpenViewer(f)}
                onReveal={(f) => void handleRevealInExplorer(f.rel_path, true)}
                onDelete={(f) => void handleDeleteFromStage(f)}
                onBackToGrid={() => setActiveFilePath(null)}
              />
            )}

            <div
              className="screenshots-grid-host"
              style={activeFile ? { display: "none" } : undefined}
            >
              {directSubfolders.length > 0 && (
                <div data-lg-mutation="scroll" className="screenshots-subfolders-strip">
                  {directSubfolders.map((folder) => (
                    <button
                      key={folder.rel_path}
                      type="button"
                      className="screenshots-subfolder-chip"
                      onClick={() => navigateTo(folder.rel_path)}
                    >
                      <Folder size={14} strokeWidth={2.1} />
                      <span className="screenshots-subfolder-chip__name">{folder.name}</span>
                      <span className="screenshots-subfolder-chip__count">
                        {folder.total_file_count}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {error ? (
                <div data-lg-mutation="scroll" className="screenshots-grid-scroll">
                  <div className="screenshots-state">{text.loadError(error)}</div>
                </div>
              ) : loading && !snapshot ? (
                <div data-lg-mutation="scroll" className="screenshots-grid-scroll">
                  <div className="screenshots-state">{text.loading}</div>
                </div>
              ) : visibleFiles.length === 0 && directSubfolders.length === 0 ? (
                <div data-lg-mutation="scroll" className="screenshots-grid-scroll">
                  <div className="screenshots-state">
                    {fileSearch.trim() ? text.noFileMatches : text.emptyFolder}
                  </div>
                </div>
              ) : visibleFiles.length === 0 ? (
                <div data-lg-mutation="scroll" className="screenshots-grid-scroll">
                  <div className="screenshots-state screenshots-state--compact">
                    {fileSearch.trim() ? text.noFileMatches : text.onlySubfolders}
                  </div>
                </div>
              ) : (
                <ScreenshotGrid
                  gridKey={`${showAll ? "__all__" : currentRelPath}:${fileSort}`}
                  files={visibleFiles}
                  cols={cols}
                  isNarrowViewport={isNarrow}
                  hidden={Boolean(activeFile)}
                  motionAllowed={motionAllowed}
                  locale={locale}
                  multiSelect={multiSelect}
                  selectedPaths={selectedPaths}
                  copyTitle={text.copyAction}
                  explorerTitle={text.revealAction}
                  deleteTitle={text.deleteAction}
                  acquireThumbnail={acquireThumbnail}
                  releaseThumbnail={releaseThumbnail}
                  loadThumbnail={loadThumbnail}
                  onCardClick={handleCardClick}
                  onDragOut={handleDragOut}
                  onCopy={handleCopyFileAction}
                  onReveal={handleRevealFileAction}
                  onDelete={handleDeleteSingleFile}
                />
              )}
            </div>

            <AnimatePresence>
              {!activeFile && selectedFiles.length > 0 && (
                <m.div
                  key="screenshots-bulk-bar"
                  className="screenshots-bulk-bar"
                  initial={motionAllowed ? { opacity: 0, y: 14, x: "-50%" } : { x: "-50%" }}
                  animate={{ opacity: 1, y: 0, x: "-50%" }}
                  exit={motionAllowed ? { opacity: 0, y: 10, x: "-50%" } : { opacity: 0, x: "-50%" }}
                  transition={
                    motionAllowed
                      ? { type: "spring", stiffness: 440, damping: 32 }
                      : { duration: 0 }
                  }
                >
                  <span className="screenshots-bulk-bar__count">
                    {text.selectedCount(selectedFiles.length)}
                  </span>
                  <span className="screenshots-toolbar__divider" aria-hidden="true" />
                  {selectedFiles.length === 1 && (
                    <button
                      type="button"
                      className="screenshots-bulk-bar__btn"
                      disabled={busy}
                      onClick={() => void handleCopyFile(selectedFiles[0])}
                    >
                      <Copy size={14} strokeWidth={2.2} />
                      <span>{text.copyAction}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="screenshots-bulk-bar__btn screenshots-bulk-bar__btn--danger"
                    disabled={busy}
                    onClick={() =>
                      void handleDeletePaths(selectedFiles.map((f) => f.rel_path))
                    }
                  >
                    <Trash2 size={14} strokeWidth={2.2} />
                    <span>{text.deleteAction}</span>
                  </button>
                  <button
                    type="button"
                    className="screenshots-bulk-bar__btn screenshots-bulk-bar__btn--muted"
                    disabled={busy}
                    aria-label={text.clearSelection}
                    onClick={() => setSelectedPaths(new Set())}
                  >
                    <X size={14} strokeWidth={2.4} />
                  </button>
                </m.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </MotionSurface>
    </div>
  );
}
