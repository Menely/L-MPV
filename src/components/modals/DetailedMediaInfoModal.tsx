import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useOverlayDismiss } from "../../hooks/useOverlayDismiss";
import {
  FileText,
  X,
  Search,
  AlertCircle,
  Languages,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import { CopyCheckMorphIcon } from "../common/CopyCheckMorphIcon";
import { ExportCheckMorphIcon } from "../common/ExportCheckMorphIcon";
import { MediaInfoSkeleton } from "../common/ShimmerSkeleton";
import { usePlayerState } from "../../contexts/PlayerStateContext";
import { parseMediaInfoLines } from "../../utils/mediaInfoParser";
import { useTranslation } from "../../i18n/LanguageContext";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import {
  CategoryKey,
  buildCategoryTabs,
  filterAndProcessSections,
  MediaInfoTabsBar,
  MediaInfoSectionList,
  useMediaInfoSearchNav,
} from "./mediainfo";
import { getCustomHotkeys, isKeyboardEventMatch } from "../../utils/hotkeyUtils";
import {
  getSavedControlBarStyle,
  type ControlBarStyle,
} from "../../theme/controlBarStyle";

interface DetailedMediaInfoModalProps {
  isOpen: boolean;
  onClose: () => void;
  filePath?: string;
}

interface DetailedMediaInfoResponse {
  text: string;
  json: string;
}

export function DetailedMediaInfoModal({
  isOpen,
  onClose,
  filePath,
}: DetailedMediaInfoModalProps) {
  const { dict } = useTranslation();
  const motionAllowed = useFeatureMotionAllowed("surfaces");
  const { mediaInfo } = usePlayerState();
  const currentPath = filePath || mediaInfo?.path;
  const fileName = useMemo(() => {
    if (!currentPath) return "";
    return currentPath.split(/[/\\]/).pop() || currentPath;
  }, [currentPath]);

  const [data, setData] = useState<DetailedMediaInfoResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [useRussian, setUseRussian] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const [exported, setExported] = useState<boolean>(false);
  const [copiedSectionId, setCopiedSectionId] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<CategoryKey>("all");
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() => getSavedControlBarStyle());

  // Sync UI appearance style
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

  const modalRef = useRef<HTMLDivElement>(null);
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

  // Read current UI scale factor from CSS variable --ui-scale
  const getUiScale = useCallback((): number => {
    if (typeof document === "undefined") return 1;
    const zoomStr = getComputedStyle(document.documentElement)
      .getPropertyValue("--ui-scale")
      .trim();
    const scale = parseFloat(zoomStr);
    return Number.isFinite(scale) && scale> 0 ? scale : 1;
  }, []);

  // Center within window on first open
  const setInitialPosition = useCallback(() => {
    if (!modalRef.current) return;
    const rect = modalRef.current.getBoundingClientRect();
    const uiScale = getUiScale();
    const targetLeft = Math.max(16, (window.innerWidth - rect.width * uiScale) / 2);
    const targetTop = Math.max(16, (window.innerHeight - rect.height * uiScale) / 2);

    modalRef.current.style.left = `${targetLeft / uiScale}px`;
    modalRef.current.style.top = `${targetTop / uiScale}px`;
  }, [getUiScale]);

  // Load detailed MediaInfo report
  const loadInfo = useCallback(async () => {
    if (!currentPath) {
      setError(dict.detailedMediaInfoModal.analysisFailed);
      return;
    }
    setLoading(true);
    setError(null);
    setData(null);
    setActiveCategory("all");
    setCollapsedSections(new Set());
    setSearchQuery("");

    try {
      const res = await invoke<DetailedMediaInfoResponse>("get_detailed_media_info", {
        path: currentPath,
      });
      setData(res);
    } catch (err) {
      console.error("Ошибка вызова get_detailed_media_info:", err);
      setError(typeof err === "string" ? err : dict.detailedMediaInfoModal.analysisFailed);
    } finally {
      setLoading(false);
    }
  }, [currentPath, dict]);

  useEffect(() => {
    if (isOpen) {
      loadInfo();
      requestAnimationFrame(() => {
        setInitialPosition();
      });
    }
  }, [isOpen, loadInfo, setInitialPosition]);

  // Close window with animation
  const { isClosing, handleClose } = useOverlayDismiss({
    onClose,
    kind: "pop",
    closeOnEscape: false,
  });

  // Close on Escape or Shift+F10 (if search has text, first Esc clears search)
  useEffect(() => {
    if (!isOpen) return;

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
      } else if (isInfoHotkey || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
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
  }, [isOpen, handleClose, searchQuery]);

  // Base parsing and section structuring of the report
  const baseReport = useMemo(() => {
    if (!data?.text) return { rawText: "", cleanText: "", lines: [], sections: [] };
    return parseMediaInfoLines(data.text, useRussian);
  }, [data?.text, useRussian]);

  // List of available interactive filter chip tabs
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

  // Count search matches across rows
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

  // Navigate search matches
  const { activeMatchIndex, jumpMatch, handleSearchKeyDown } = useMediaInfoSearchNav({
    searchQuery,
    activeCategory,
    matchCount,
    bodyRef,
    motionAllowed,
  });

  // Copy full report without extra spaces before colon
  const handleCopy = useCallback(async () => {
    const textToCopy = baseReport.cleanText || baseReport.rawText;
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      window.dispatchEvent(
        new CustomEvent("show-osd", {
          detail: dict.detailedMediaInfoModal.reportCopied,
        })
      );
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error("Ошибка копирования отчёта MediaInfo в буфер:", e);
    }
  }, [baseReport.cleanText, baseReport.rawText, dict]);

  // Copy single category
  const handleCopySection = useCallback(async (sectionTitle: string, sectionCleanText: string) => {
    if (!sectionCleanText) return;
    try {
      await navigator.clipboard.writeText(sectionCleanText);
      setCopiedSectionId(sectionTitle);
      window.dispatchEvent(
        new CustomEvent("show-osd", {
          detail: dict.detailedMediaInfoModal.sectionCopied(sectionTitle),
        })
      );
      if (copySectionTimerRef.current) clearTimeout(copySectionTimerRef.current);
      copySectionTimerRef.current = setTimeout(() => setCopiedSectionId(null), 2000);
    } catch (e) {
      console.error("Ошибка копирования категории MediaInfo:", e);
    }
  }, [dict]);

  // Export to text file
  const handleExportTxt = useCallback(() => {
    const textToExport = baseReport.cleanText || baseReport.rawText;
    if (!textToExport) return;
    try {
      const fileName = currentPath ? currentPath.split(/[/\\]/).pop() : "mediainfo";
      const exportName = `${fileName}.mediainfo.txt`;
      const blob = new Blob([textToExport], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setExported(true);
      if (exportTimerRef.current) clearTimeout(exportTimerRef.current);
      exportTimerRef.current = setTimeout(() => setExported(false), 2000);

      window.dispatchEvent(
        new CustomEvent("show-osd", {
          detail: dict.detailedMediaInfoModal.fileExported(exportName),
        })
      );
    } catch (e) {
      console.error("Ошибка экспорта в файл:", e);
    }
  }, [baseReport.cleanText, baseReport.rawText, currentPath, dict]);

  if (!isOpen) return null;

  return (
    <div
      ref={modalRef}
      className={`mediainfo-floating-window ${isCapsule ? "mediainfo-floating-window--capsule" : ""} ${
        isClosing ? "mediainfo-floating-window--closing" : ""
      }`}
      role="dialog"
      aria-label={dict.detailedMediaInfoModal.title}
      >
      {/* Window header with action buttons */}
      <div
        className="mediainfo-floating-window__header"
        >
        <div className="mediainfo-floating-window__header-left">
          <FileText size={16} className="mediainfo-floating-window__icon" />
          <span className="mediainfo-floating-window__title">
            {fileName}
          </span>
        </div>

        <div className="mediainfo-floating-window__actions">
          {/* Language switch (RU / EN) */}
          <button
            type="button"
            onClick={() => setUseRussian(!useRussian)}
            className={`mediainfo-floating-window__btn mediainfo-floating-window__btn--lang ${
              useRussian ? "mediainfo-floating-window__btn--active" : ""
            }`}
            title={useRussian ? dict.detailedMediaInfoModal.langTooltipRu : dict.detailedMediaInfoModal.langTooltipEn}
            aria-label={useRussian ? dict.detailedMediaInfoModal.langTooltipRu : dict.detailedMediaInfoModal.langTooltipEn}
            >
            <Languages size={13} />
            <span style={{ fontSize: "var(--fs-2xs)", fontWeight: 600 }}>{useRussian ? "RU" : "EN"}</span>
          </button>

          <span className="mediainfo-actions-divider" aria-hidden="true" />

          {/* Copy all */}
          <button
            type="button"
            onClick={handleCopy}
            className="mediainfo-floating-window__btn"
            title={dict.detailedMediaInfoModal.copyReport}
            aria-label={dict.detailedMediaInfoModal.copyReport}
            disabled={!baseReport.rawText}
            >
            <CopyCheckMorphIcon copied={copied} size={15} />
          </button>

          {/* Export to TXT */}
          <button
            type="button"
            onClick={handleExportTxt}
            className="mediainfo-floating-window__btn"
            title={dict.detailedMediaInfoModal.exportTxt}
            aria-label={dict.detailedMediaInfoModal.exportTxt}
            disabled={!baseReport.rawText}
            >
            <ExportCheckMorphIcon exported={exported} variant="download" size={14} />
          </button>

          {/* Close window */}
          <button
            type="button"
            onClick={handleClose}
            className="mediainfo-floating-window__btn mediainfo-floating-window__btn--close"

            aria-label={dict.detailedMediaInfoModal.close}
            >
            <X size={16} strokeWidth={2.4} />
          </button>
        </div>
      </div>

      {/* Property search bar */}
      <div className="mediainfo-floating-window__search-bar">
        <Search size={14} className="mediainfo-floating-window__search-icon" />
        <input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={dict.detailedMediaInfoModal.searchPlaceholder}
          aria-label={dict.detailedMediaInfoModal.searchPlaceholder}
          autoComplete="off"
          spellCheck={false}
          className="mediainfo-floating-window__search-input"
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
              onClick={() => jumpMatch(-1)}
              className="mediainfo-standalone__btn-icon"
              disabled={matchCount === 0}
              aria-label={useRussian ? "Предыдущее совпадение" : "Previous match"}
            >
              <ChevronUp size={12} />
            </button>
            <button
              type="button"
              onClick={() => jumpMatch(1)}
              className="mediainfo-standalone__btn-icon"
              disabled={matchCount === 0}
              aria-label={useRussian ? "Следующее совпадение" : "Next match"}
            >
              <ChevronDown size={12} />
            </button>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="mediainfo-floating-window__search-clear"
              aria-label={dict.detailedMediaInfoModal.clearSearch}
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      {/* Interactive category chip tabs and accordion controls */}
      {!loading && !error && (
        <MediaInfoTabsBar
          tabs={categoryTabs}
          activeCategory={activeCategory}
          onSelectCategory={setActiveCategory}
          areAllCollapsed={areAllCollapsed}
          onToggleCollapseAll={toggleCollapseAll}
          useRussian={useRussian}
          style={{ padding: "4px 12px" }}
        />
      )}

      {/* Scrollable window body */}
      <div className="mediainfo-floating-window__body" ref={bodyRef}>
        {loading && (
          <MediaInfoSkeleton label={dict.detailedMediaInfoModal.loading} />
        )}

        {error && !loading && (
          <div className="mediainfo-floating-window__error">
            <AlertCircle size={28} color="var(--danger-text)" />
            <div className="mediainfo-floating-window__error-msg">{error}</div>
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
}
