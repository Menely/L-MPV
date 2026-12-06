/**
 * Subtitle list empty-state placeholders component.
 * Displays one of three states:
 *   - analysis in progress (spinner)
 *   - subtitles not found / analysis error (with file-load button)
 *   - search query returned no results
 */

import { Subtitles, Loader2, FolderOpen } from "lucide-react";
import { useTranslation } from "../../i18n/LanguageContext";

interface SubtitleEmptyStateProps {
  isAnalyzing: boolean;
  /**
   * true when `lines.length === 0` — no data at all (error / not
   * analyzed). false when lines exist, but filter yielded no
   * matches. This distinction matters for proper priority:
   * when lines are absent, show the error rather than "nothing found".
   */
  isLinesEmpty: boolean;
  analyzeError: string | null;
  searchQuery: string;
  onLoadExternal: () => void;
}

export function SubtitleEmptyState({
  isAnalyzing,
  isLinesEmpty,
  analyzeError,
  searchQuery,
  onLoadExternal,
}: SubtitleEmptyStateProps) {
  const { dict } = useTranslation();

  if (isAnalyzing) {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          gap: "var(--space-5)",
          color: "var(--text-muted)",
          fontSize: "var(--fs-base)",
        }}
        >
        <Loader2
          size={26}
          className="spin-animation t-accent"
          
        />
        <span>{dict.subtitlesSearch.loadingTitle}</span>
        <span style={{ fontSize: "var(--fs-xs)", opacity: 0.7 }}>
          {dict.subtitlesSearch.loadingSubtitle}
        </span>
      </div>
    );
  }

  // "Nothing found for query" — only if lines EXIST, but the filter is empty.
  // If there are no lines at all (error / no data), show the error
  // regardless of the search input contents.
  if (!isLinesEmpty && searchQuery.trim()) {
    return (
      <div
        style={{
          color: "var(--text-muted)",
          fontSize: "var(--fs-base)",
          textAlign: "center",
          padding: "40px 16px",
        }}
        >
        {dict.subtitlesSearch.noResults(searchQuery)}
      </div>
    );
  }

  return (
    <div
      style={{
        color: "var(--text-muted)",
        fontSize: "var(--fs-base)",
        textAlign: "center",
        padding: "40px 16px",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-5)",
        alignItems: "center",
      }}
      >
      <Subtitles size={32} style={{ opacity: 0.4 }} />
      <div>
        {analyzeError || dict.subtitlesSearch.notFound}
      </div>
      <div style={{ fontSize: "var(--fs-xs)", opacity: 0.8, maxWidth: "320px" }}>
        {analyzeError
          ? dict.subtitlesSearch.tryOtherOrExternal
          : dict.subtitlesSearch.selectOtherTrack}
      </div>
      <button
        type="button"
        onClick={onLoadExternal}
        className="hover-bright"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "var(--space-3)",
          padding: "6px 12px",
          background: "var(--surface-accent-subtle)",
          border: "1px solid var(--accent)",
          borderRadius: "var(--radius-xs)",
          color: "var(--accent-text)",
          fontSize: "var(--fs-xs)",
          fontWeight: 600,
          cursor: "pointer",
          marginTop: "var(--space-2)",
        }}
        >
        <FolderOpen size={13} />
        <span>{dict.subtitlesSearch.loadExternalFile}</span>
      </button>
    </div>
  );
}
