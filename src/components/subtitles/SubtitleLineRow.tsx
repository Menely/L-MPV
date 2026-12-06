import { memo, useCallback } from "react";
import { Clock } from "lucide-react";
import { CopyCheckMorphIcon } from "../common/CopyCheckMorphIcon";
import { formatTime } from "../../utils/timeUtils";
import { HighlightedText } from "./HighlightedText";
import { SubtitleMetaBadges } from "./SubtitleMetaBadges";
import { SubtitleRawBlock } from "./SubtitleRawBlock";
import { useTranslation } from "../../i18n/LanguageContext";
import type {
  SubtitleLine,
  SubtitleViewMode,
  SubtitleRawFormat,
} from "./subtitleTypes";

export interface SubtitleLineRowProps {
  line: SubtitleLine;
  isActive: boolean;
  isNavTarget?: boolean;
  searchQuery: string;
  isCopied: boolean;
  viewMode?: SubtitleViewMode;
  rawFormat?: SubtitleRawFormat;
  locale?: string;
  onToggleRawFormat?: (fmt: SubtitleRawFormat) => void;
  onSeek: (line: SubtitleLine) => void;
  onCopy: (line: SubtitleLine, e: React.MouseEvent) => void;
}

/**
 * Formats time with centiseconds for technical mode.
 */
function formatPrecisionTime(seconds: number): string {
  const base = formatTime(seconds);
  const frac = Math.floor((Math.abs(seconds) % 1) * 100)
    .toString()
    .padStart(2, "0");
  return `${base}.${frac}`;
}

/**
 * Memoized subtitle cue row.
 * In "normal" mode, renders a concise card with text and timecodes.
 * In "technical" mode, shows the metadata panel (SubtitleMetaBadges)
 * and raw markup block (SubtitleRawBlock).
 */
export const SubtitleLineRow = memo(function SubtitleLineRow({
  line,
  isActive,
  isNavTarget = false,
  searchQuery,
  isCopied,
  viewMode = "normal",
  rawFormat,
  locale,
  onToggleRawFormat,
  onSeek,
  onCopy,
}: SubtitleLineRowProps) {
  const { dict } = useTranslation();
  const duration = Math.max(0, line.end - line.start);
  const isTech = viewMode === "technical";

  const handleCopyClick = useCallback(
    (e: React.MouseEvent) => onCopy(line, e),
    [line, onCopy]
  );

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSeek(line)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSeek(line);
        }
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-3)",
        padding: isTech ? "8px 11px" : "7px 10px",
        // Row is a standalone card: own layer and border so it
        // reads as a distinct element rather than blending into the panel backdrop.
        background: isActive
          ? "var(--bg-active)"
          : isNavTarget
          ? "var(--surface-accent-subtle)"
          : "var(--surface-level-3)",
        border: "1px solid",
        borderColor: isActive
          ? "var(--selection-frame)"
          : isNavTarget
          ? "var(--selection-frame)"
          : "var(--border-subtle)",
        boxShadow:
          isNavTarget && !isActive
            ? "var(--selection-shadow)"
            : "none",
        // List row has its own radius (--radius-list-row), matching the playlist.
        borderRadius: "var(--radius-list-row)",
        cursor: "pointer",
        transition:
          "background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease",
      }}
      className={`sub-line-row hover-bright ${
        isTech ? "sub-line-row--tech" : ""
      }`}
      >
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: "var(--space-4)",
        }}
        >
        <div className="grow">
          {/* Timings row + tech badges */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-3)",
              marginBottom: "var(--space-1)",
              flexWrap: "wrap",
            }}
            >
            {/* Timecodes */}
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "var(--space-2)",
                fontSize: isTech ? "0.74rem" : "0.72rem",
                fontWeight: 600,
                color: isActive ? "var(--accent-text)" : "var(--text-muted)",
                fontVariantNumeric: "tabular-nums",
              }}
              >
              <Clock size={11} />
              <span>
                {isTech
                  ? formatPrecisionTime(line.start)
                  : formatTime(line.start)}
              </span>
              <span style={{ opacity: 0.5 }}>—</span>
              <span>
                {isTech
                  ? formatPrecisionTime(line.end)
                  : formatTime(line.end)}
              </span>
            </span>

            {duration> 0 && (
              <span
                style={{
                  fontSize: "var(--fs-2xs)",
                  color: "var(--text-muted)",
                  opacity: 0.7,
                  fontVariantNumeric: "tabular-nums",
                }}
                >
                ({duration.toFixed(isTech ? 2 : 1)}{dict.subtitlesSearch.secSuffix})
              </span>
            )}

            {isNavTarget && !isActive && (
              <span
                style={{
                  fontSize: "var(--fs-3xs)",
                  fontWeight: 600,
                  padding: "1px 5px",
                  borderRadius: "var(--radius-xs)",
                  background: "var(--surface-accent-subtle)",
                  color: "var(--accent-text)",
                  border: "1px solid var(--accent)",
                }}
                >
                {dict.subtitlesSearch.matchBadge}
              </span>
            )}

            {/* Tech badges (style, actor, layer, font, color...) */}
            {isTech && <SubtitleMetaBadges line={line} locale={locale} />}
          </div>

          {/* Cue text */}
          <div
            style={{
              fontSize: isTech ? "0.9rem" : "0.84rem",
              lineHeight: 1.35,
              color: isActive
                ? "var(--text-primary)"
                : "var(--text-secondary)",
              fontWeight: isActive ? 500 : 400,
              wordBreak: "break-word",
              whiteSpace: "pre-line",
            }}
            >
            <HighlightedText text={line.text} query={searchQuery} />
          </div>
        </div>

        {/* Copy plain text button */}
        <button
          type="button"
          onClick={handleCopyClick}
          style={{
            background: "transparent",
            border: "none",
            color: isCopied ? "var(--accent-text)" : "var(--text-muted)",
            cursor: "pointer",
            padding: "var(--space-2)",
            borderRadius: "var(--radius-xs)",
            flexShrink: 0,
            opacity: 0.7,
            transition: "opacity 0.15s ease, color 0.15s ease",
          }}
          className="hover-bright sub-line-copy-btn"
          title={dict.subtitlesSearch.copyLineText}
          >
          <CopyCheckMorphIcon copied={isCopied} size={14} />
        </button>
      </div>

      {/* Raw markup block in technical mode (always expanded) */}
      {isTech && (
        <SubtitleRawBlock
          line={line}
          rawFormat={rawFormat}
          onToggleRawFormat={onToggleRawFormat}
        />
      )}
    </div>
  );
});
