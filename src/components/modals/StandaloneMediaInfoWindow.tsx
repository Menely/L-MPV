import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  FileText,
  X,
  Search,
  AlertCircle,
  Languages,
  Minus,
  FileUp,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import { CopyCheckMorphIcon } from "../common/CopyCheckMorphIcon";
import { ExportCheckMorphIcon } from "../common/ExportCheckMorphIcon";
import { RefreshMorphIcon } from "../common/RefreshMorphIcon";
import { MediaInfoSkeleton } from "../common/ShimmerSkeleton";
import { WindowMaximizeMorphIcon } from "../common/WindowMaximizeMorphIcon";
import { PinMorphIcon } from "../player/controls/PinMorphIcon";
import { parseMediaInfoLines } from "../../utils/mediaInfoParser";
import {
  CategoryKey,
  buildCategoryTabs,
  filterAndProcessSections,
  MediaInfoTabsBar,
  MediaInfoSectionList,
  useMediaInfoDragDrop,
  useMediaInfoSearchNav,
} from "./mediainfo";
import "../../styles/modals/mediainfo-modal/mediainfo-modal.css";
import { getCustomHotkeys, isKeyboardEventMatch } from "../../utils/hotkeyUtils";
import { getEffectiveLocale } from "../../i18n";
import {
  getSavedControlBarStyle,
  type ControlBarStyle,
} from "../../theme/controlBarStyle";

interface DetailedMediaInfoResponse {
  text: string;
  json: string;
}

/**
 * Standalone separate MediaInfo window for L-MPV.
 *
 * Opens when invoking "Open in L-MPV MediaInfo" from the Explorer context menu,
 * via the Shift+F10 hotkey, or via direct launch without starting the main player.
 */
export const StandaloneMediaInfoWindow: React.FC = () => {
  const motionAllowed = useFeatureMotionAllowed("surfaces");
  const appWindow = useMemo(() => getCurrentWindow(), []);

  const [filePath, setFilePath] = useState<string>("");
  const [data, setData] = useState<DetailedMediaInfoResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const reportRequestRef = useRef(0);
  const pendingPathRef = useRef<string | null>(null);
  const completedPathRef = useRef<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<CategoryKey>("all");
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());

  const [useRussian, setUseRussian] = useState<boolean>(() => getEffectiveLocale() === "ru");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const [exported, setExported] = useState<boolean>(false);
  const [copiedSectionId, setCopiedSectionId] = useState<string | null>(null);
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState<boolean>(true);

  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() => getSavedControlBarStyle());

  // Sync UI appearance style in real time
  useEffect(() => {
    const handleSettingsChanged = () => {
      setControlBarStyle(getSavedControlBarStyle());
    };
    window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);
    window.addEventListener("storage", handleSettingsChanged);
    return () => {
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
      window.removeEventListener("storage", handleSettingsChanged);
    };
  }, []);

  const isCapsule = controlBarStyle === "capsule";

  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copySectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear copy timers on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (exportTimerRef.current) clearTimeout(exportTimerRef.current);
      if (copySectionTimerRef.current) clearTimeout(copySectionTimerRef.current);
    };
  }, []);

  // Extract short filename for titlebar
  const fileName = useMemo(() => {
    if (!filePath) return "";
    return filePath.split(/[/\\]/).pop() || filePath;
  }, [filePath]);

  // Load MediaInfo report
  const loadMediaInfoForPath = useCallback((path: string) => {
    if (!path || !path.trim()) {
      setLoading(false);
      setError("NO_PATH");
      return;
    }

    if (pendingPathRef.current === path) return;
    const request = ++reportRequestRef.current;
    pendingPathRef.current = path;
    const sameReport = completedPathRef.current === path;

    setFilePath(path);
    setError(null);
    if (!sameReport) {
      setLoading(true);
      setData(null);
      completedPathRef.current = null;
      setActiveCategory("all");
      setCollapsedSections(new Set());
      setSearchQuery("");
    }

    invoke<DetailedMediaInfoResponse>("get_detailed_media_info", { path })
      .then((res) => {
        if (request !== reportRequestRef.current) return;
        completedPathRef.current = path;
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (request !== reportRequestRef.current) return;
        console.error("Ошибка получения MediaInfo:", err);
        completedPathRef.current = null;
        setData(null);
        setError(typeof err === "string" ? err : "DLL_ERROR");
        setLoading(false);
      })
      .finally(() => {
        if (request === reportRequestRef.current) pendingPathRef.current = null;
      });
  }, []);

  // Support safe Drag & Drop of files directly into the MediaInfo window
  const { isDragOver, dragHandlers } = useMediaInfoDragDrop({
    onFileDrop: loadMediaInfoForPath,
  });

  // Initial fetch of file path and subscription to update events
  useEffect(() => {
    // 1. Query path stored in Tauri State at startup
    const initialRequest = reportRequestRef.current;
    invoke<string | null>("get_standalone_mediainfo_path")
      .then((initialPath) => {
        if (reportRequestRef.current !== initialRequest) return;
        if (initialPath) {
          loadMediaInfoForPath(initialPath);
        } else {
          setLoading(false);
          setError("NO_FILE");
        }
      })
      .catch((e) => {
        if (reportRequestRef.current !== initialRequest) return;
        console.error("Ошибка вызова get_standalone_mediainfo_path:", e);
        setLoading(false);
        setError("INIT_ERROR");
      });

    // 2. Listener for path update events (if window is already open and another file is chosen)
    const syncAlwaysOnTopState = async () => {
      try {
        setIsAlwaysOnTop(await appWindow.isAlwaysOnTop());
      } catch {
        // Ignore errors when polling window always-on-top state
      }
    };
    syncAlwaysOnTopState();

    const unlistenPromise = listen<string>("load-mediainfo-path", (event) => {
      syncAlwaysOnTopState();
      if (event.payload) {
        loadMediaInfoForPath(event.payload);
      }
    }).catch((e) => {
      console.error("Ошибка подписки load-mediainfo-path:", e);
      return () => {};
    });

    // 3. Track window maximized status changes
    const updateMaximizedState = async () => {
      try {
        setIsMaximized(await appWindow.isMaximized());
      } catch {
        // Ignore window polling errors
      }
    };
    updateMaximizedState();

    const unlistenResizePromise = appWindow
      .onResized(() => {
        updateMaximizedState();
      })
      .catch(() => () => {});

    // 4. Notify on window close
    const unlistenClosePromise = appWindow
      .onCloseRequested(async () => {
        await emit("mediainfo-window-closed").catch(() => {});
      })
      .catch(() => () => {});

    return () => {
      unlistenPromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
      unlistenResizePromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
      unlistenClosePromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
    };
  }, [appWindow, loadMediaInfoForPath]);

  // Window management
  const handleToggleAlwaysOnTop = useCallback(async () => {
    try {
      const next = !isAlwaysOnTop;
      await appWindow.setAlwaysOnTop(next);
      setIsAlwaysOnTop(next);
    } catch (e) {
      console.error("Ошибка переключения закрепления окна:", e);
    }
  }, [appWindow, isAlwaysOnTop]);

  const handleMinimize = useCallback(async () => {
    try {
      await appWindow.minimize();
    } catch (e) {
      console.error("Ошибка сворачивания окна MediaInfo:", e);
    }
  }, [appWindow]);

  const handleToggleMaximize = useCallback(async () => {
    try {
      const max = await appWindow.isMaximized();
      if (max) {
        await appWindow.unmaximize();
        setIsMaximized(false);
      } else {
        await appWindow.maximize();
        setIsMaximized(true);
      }
    } catch (e) {
      console.error("Ошибка переключения максимизации окна:", e);
    }
  }, [appWindow]);

  const handleClose = useCallback(async () => {
    try {
      await emit("mediainfo-window-closed").catch(() => {});
      await appWindow.hide();
      const isStandalone = await invoke<boolean>("is_standalone_mode").catch(() => false);
      if (isStandalone) {
        await appWindow.close();
      }
    } catch (e) {
      console.error("Ошибка закрытия окна MediaInfo:", e);
    }
  }, [appWindow]);

  // Keyboard shortcut handling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const customHotkeys = getCustomHotkeys();
      const infoKeys = customHotkeys.detailedMediaInfo || ["Shift+F10"];
      const isInfoHotkey = infoKeys.some((k) => isKeyboardEventMatch(e, k));

      if (e.key === "Escape") {
        e.stopPropagation();
        if (searchQuery) {
          setSearchQuery("");
        } else {
          handleClose();
        }
      } else if (isInfoHotkey) {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      } else if (e.ctrlKey && (e.key === "f" || e.key === "F" || e.key === "а" || e.key === "А")) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [searchQuery, handleClose]);

  // Parse and structure report into sections
  const baseReport = useMemo(() => {
    if (!data?.text) return { rawText: "", cleanText: "", lines: [], sections: [] };
    return parseMediaInfoLines(data.text, useRussian, {
      hiddenKeys: ["Maximum bit rate"],
    });
  }, [data?.text, useRussian]);

  // List of available interactive category filter chips (non-empty only)
  const categoryTabs = useMemo(() => {
    return buildCategoryTabs(baseReport.sections, useRussian);
  }, [baseReport.sections, useRussian]);

  // Category filtering and search match highlighting
  const displaySections = useMemo(() => {
    return filterAndProcessSections(baseReport.sections, activeCategory, searchQuery);
  }, [baseReport.sections, activeCategory, searchQuery]);

  // Toggle collapse state of a single section
  const toggleSection = useCallback((sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) {
        next.delete(sectionId);
      } else {
        next.add(sectionId);
      }
      return next;
    });
  }, []);

  // Check whether all visible sections are collapsed
  const areAllCollapsed = useMemo(() => {
    if (displaySections.length === 0) return false;
    return displaySections.every((sec) => collapsedSections.has(sec.id));
  }, [displaySections, collapsedSections]);

  // Collapse all / Expand all
  const toggleCollapseAll = useCallback(() => {
    if (areAllCollapsed) {
      setCollapsedSections(new Set());
    } else {
      const allIds = new Set(displaySections.map((s) => s.id));
      setCollapsedSections(allIds);
    }
  }, [areAllCollapsed, displaySections]);

  // Search match count (counts actual rows + headers)
  const matchCount = useMemo(() => {
    if (!searchQuery.trim()) return 0;
    let count = 0;
    for (const sec of displaySections) {
      for (const row of sec.rows) {
        if (row.isMatch) count++;
      }
    }
    return count;
  }, [searchQuery, displaySections]);

  // Navigate search matches (Enter / Shift+Enter and Up / Down arrows)
  const { activeMatchIndex, jumpMatch, handleSearchKeyDown } = useMediaInfoSearchNav({
    searchQuery,
    activeCategory,
    matchCount,
    bodyRef,
    motionAllowed,
  });

  // Copy full report to clipboard without extra spaces before colon
  const handleCopy = useCallback(async () => {
    const textToCopy = baseReport.cleanText || baseReport.rawText;
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error("Ошибка копирования в буфер обмена:", e);
    }
  }, [baseReport.cleanText, baseReport.rawText]);

  // Copy single category to clipboard
  const handleCopySection = useCallback(async (sectionTitle: string, sectionCleanText: string) => {
    if (!sectionCleanText) return;
    try {
      await navigator.clipboard.writeText(sectionCleanText);
      setCopiedSectionId(sectionTitle);
      if (copySectionTimerRef.current) clearTimeout(copySectionTimerRef.current);
      copySectionTimerRef.current = setTimeout(() => setCopiedSectionId(null), 2000);
    } catch (e) {
      console.error("Ошибка копирования категории:", e);
    }
  }, []);

  // Export report to .txt without extra spaces
  const handleExportTxt = useCallback(() => {
    const textToExport = baseReport.cleanText || baseReport.rawText;
    if (!textToExport) return;
    try {
      const name = fileName ? `${fileName}.mediainfo.txt` : "mediainfo.txt";
      const blob = new Blob([textToExport], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setExported(true);
      if (exportTimerRef.current) clearTimeout(exportTimerRef.current);
      exportTimerRef.current = setTimeout(() => setExported(false), 2000);
    } catch (e) {
      console.error("Ошибка экспорта в текстовый файл:", e);
    }
  }, [baseReport.cleanText, baseReport.rawText, fileName]);

  return (
    <div
      className={`mediainfo-standalone ${isCapsule ? "mediainfo-standalone--capsule" : ""} ${isDragOver ? "mediainfo-standalone--drag-over" : ""}`}
      {...dragHandlers}
    >
      {isDragOver && (
        <div className="mediainfo-standalone__drag-overlay">
          <div className="mediainfo-standalone__drag-box">
            <FileUp size={44} className="mediainfo-standalone__drag-icon" />
            <span className="mediainfo-standalone__drag-title">
              {useRussian ? "Отпустите медиафайл для анализа" : "Drop media file to analyze"}
            </span>
            <span className="mediainfo-standalone__drag-sub">
              {useRussian
                ? "L-MPV мгновенно сформирует отчёт MediaInfo"
                : "L-MPV will instantly analyze media container properties"}
            </span>
          </div>
        </div>
      )}

      {/* ─── Custom window titlebar with native Tauri drag support ──── */}
      <div 
        className="mediainfo-standalone__titlebar" 
        data-tauri-drag-region
        onDoubleClick={handleToggleMaximize}
      >
        <div 
          className="mediainfo-standalone__titlebar-left"
          data-tauri-drag-region
        >
          <span className="mediainfo-standalone__icon" data-tauri-drag-region>
            <FileText size={16} />
          </span>
          {fileName ? (
            <span 
              className="mediainfo-standalone__filename" 
              title={filePath}
              data-tauri-drag-region
            >
              {fileName}
            </span>
          ) : null}
        </div>

        <div className="mediainfo-standalone__window-controls">
          <button
            type="button"
            className={`mediainfo-standalone__control-btn ${isAlwaysOnTop ? "mediainfo-standalone__control-btn--active" : ""}`}
            aria-label={
              isAlwaysOnTop
                ? (useRussian ? "Открепить от верха окон" : "Unpin from top")
                : (useRussian ? "Закрепить поверх всех окон" : "Keep on top")
            }
            onClick={handleToggleAlwaysOnTop}
          >
            <PinMorphIcon
              pinned={isAlwaysOnTop}
              size={14}
            />
          </button>
          <button
            type="button"
            className="mediainfo-standalone__control-btn"
            aria-label={useRussian ? "Свернуть" : "Minimize"}
            onClick={handleMinimize}
          >
            <Minus size={13} strokeWidth={3.2} />
          </button>
          <button
            type="button"
            className="mediainfo-standalone__control-btn"
            aria-label={isMaximized ? (useRussian ? "Восстановить" : "Restore") : (useRussian ? "Развернуть" : "Maximize")}
            onClick={handleToggleMaximize}
          >
            <WindowMaximizeMorphIcon maximized={isMaximized} size={12} strokeWidth={3.0} />
          </button>
          <button
            type="button"
            className="mediainfo-standalone__control-btn mediainfo-standalone__control-btn--close"
            aria-label={useRussian ? "Закрыть" : "Close"}
            onClick={handleClose}
          >
            <X size={16} strokeWidth={3.2} />
          </button>
        </div>
      </div>

      {/* ─── Toolbar: Search, Language, Copy, Export ──── */}
      <div className="mediainfo-standalone__toolbar">
        <div className="mediainfo-standalone__search-wrapper">
          <Search size={13} className="mediainfo-standalone__search-icon" />
          <input
            ref={searchInputRef}
            type="text"
            aria-label={useRussian ? "Поиск по свойствам" : "Search properties"}
            className="mediainfo-standalone__search-input"
            placeholder={useRussian ? "Поиск по свойствам... (Ctrl+F)" : "Search properties... (Ctrl+F)"}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {searchQuery && (
            <div className="mediainfo-standalone__search-stats">
              <span
                className={`mediainfo-standalone__search-count ${
                  matchCount === 0 ? "mediainfo-standalone__search-count--empty" : ""
                }`}
              >
                {matchCount > 0 ? `${activeMatchIndex + 1}/${matchCount}` : "0"}
              </span>
              <button
                type="button"
                className="mediainfo-standalone__btn-icon"
                title={useRussian ? "Предыдущее совпадение (Shift+Enter)" : "Previous match (Shift+Enter)"}
                aria-label={useRussian ? "Предыдущее совпадение" : "Previous match"}
                onClick={() => jumpMatch(-1)}
                disabled={matchCount === 0}
              >
                <ChevronUp size={12} />
              </button>
              <button
                type="button"
                className="mediainfo-standalone__btn-icon"
                title={useRussian ? "Следующее совпадение (Enter)" : "Next match (Enter)"}
                aria-label={useRussian ? "Следующее совпадение" : "Next match"}
                onClick={() => jumpMatch(1)}
                disabled={matchCount === 0}
              >
                <ChevronDown size={12} />
              </button>
              <button
                type="button"
                className="mediainfo-standalone__btn-icon"
                aria-label={useRussian ? "Очистить поиск" : "Clear search"}
                onClick={() => setSearchQuery("")}
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>

        <div className="mediainfo-standalone__actions">
          <button
            type="button"
            className={`mediainfo-standalone__action-btn ${useRussian ? "mediainfo-standalone__action-btn--active" : ""}`}
            title={useRussian ? "Переключить язык (Русский / Английский)" : "Switch language (Russian / English)"}
            aria-label={useRussian ? "Переключить язык (Русский / Английский)" : "Switch language (Russian / English)"}
            onClick={() => setUseRussian(!useRussian)}
          >
            <Languages size={13} />
            <span>{useRussian ? "RU" : "EN"}</span>
          </button>

          <span className="mediainfo-actions-divider" aria-hidden="true" />

          <button
            type="button"
            className="mediainfo-standalone__action-btn mediainfo-standalone__action-btn--icon"
            title={useRussian ? (copied ? "Скопировано!" : "Копировать отчёт в буфер") : (copied ? "Copied!" : "Copy report to clipboard")}
            aria-label={useRussian ? (copied ? "Скопировано!" : "Копировать отчёт в буфер") : (copied ? "Copied!" : "Copy report to clipboard")}
            onClick={handleCopy}
            disabled={!baseReport.rawText}
          >
            <CopyCheckMorphIcon copied={copied} size={15} />
          </button>

          <button
            type="button"
            className="mediainfo-standalone__action-btn mediainfo-standalone__action-btn--icon"
            title={useRussian ? "Экспорт в .txt" : "Export to .txt"}
            aria-label={useRussian ? "Экспорт в .txt" : "Export to .txt"}
            onClick={handleExportTxt}
            disabled={!baseReport.rawText}
          >
            <ExportCheckMorphIcon exported={exported} variant="download" size={14} />
          </button>
        </div>
      </div>

      {/* ─── Interactive category filter chips and accordion controls ──── */}
      {!loading && !error && (
        <MediaInfoTabsBar
          tabs={categoryTabs}
          activeCategory={activeCategory}
          onSelectCategory={setActiveCategory}
          areAllCollapsed={areAllCollapsed}
          onToggleCollapseAll={toggleCollapseAll}
          useRussian={useRussian}
        />
      )}

      {/* ─── Main report body ──── */}
      <div ref={bodyRef} className="mediainfo-standalone__body">
        {loading && (
          <div style={{ padding: "var(--space-4)", width: "100%", overflow: "auto" }}>
            <MediaInfoSkeleton
              label={useRussian ? "Анализ медиаконтейнера..." : "Analyzing media container..."}
            />
          </div>
        )}

        {error && !loading && (
          <div className="mediainfo-standalone__center-state mediainfo-standalone__center-state--error">
            <AlertCircle size={24} />
            <span>
              {error === "NO_PATH"
                ? (useRussian ? "Путь к файлу не передан" : "File path not specified")
                : error === "NO_FILE"
                ? (useRussian ? "Файл для анализа не указан" : "No file specified for analysis")
                : error === "INIT_ERROR"
                ? (useRussian ? "Ошибка инициализации окна MediaInfo" : "MediaInfo window initialization error")
                : error === "DLL_ERROR"
                ? (useRussian ? "Не удалось проанализировать файл с помощью MediaInfo.dll" : "Failed to analyze file with MediaInfo.dll")
                : error}
            </span>
            {filePath && (
              <button
                type="button"
                className="mediainfo-standalone__action-btn mt-4"
                onClick={() => loadMediaInfoForPath(filePath)}
              >
                <RefreshMorphIcon size={12} />
                <span>{useRussian ? "Повторить анализ" : "Retry analysis"}</span>
              </button>
            )}
          </div>
        )}

        {!loading && !error && data && (
          <MediaInfoSectionList
            sections={displaySections}
            collapsedSections={collapsedSections}
            onToggleSection={toggleSection}
            onCopySection={handleCopySection}
            copiedSectionId={copiedSectionId}
            useRussian={useRussian}
          />
        )}
      </div>
    </div>
  );
};
