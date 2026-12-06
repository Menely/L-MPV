/**
 * Raw markup block (Raw ASS/SRT) in technical mode (always expanded).
 * Includes: header, format toggle [Ht] / [Ae], copy button,
 * and full raw code block inside <pre>.
 */

import {
  memo,
  useState,
  useCallback,
  useMemo,
  useRef,
  useEffect,
} from "react";
import { CopyCheckMorphIcon } from "../common/CopyCheckMorphIcon";
import {
  toAegisubMarkup,
  toHtmlMarkup,
} from "./subtitleFormatters";
import { useTranslation } from "../../i18n/LanguageContext";
import type {
  SubtitleLine,
  SubtitleRawFormat,
} from "./subtitleTypes";

interface SubtitleRawBlockProps {
  line: SubtitleLine;
  /** External format (from modal storage); falls back to local state if omitted. */
  rawFormat?: SubtitleRawFormat;
  onToggleRawFormat?: (fmt: SubtitleRawFormat) => void;
}

/**
 * Memoized raw cue markup block in inspector mode.
 * Always rendered expanded without redundant text headers.
 * Format toggle and copy buttons are embedded in the top-right corner.
 */
export const SubtitleRawBlock = memo(function SubtitleRawBlock({
  line,
  rawFormat,
  onToggleRawFormat,
}: SubtitleRawBlockProps) {
  const { dict } = useTranslation();
  const [isCopied, setIsCopied] = useState(false);
  const [localFormat, setLocalFormat] =
    useState<SubtitleRawFormat>("html");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const currentFormat = rawFormat ?? localFormat;

  const rawText = useMemo(() => {
    const raw = line.raw || line.text;
    return currentFormat === "aegisub"
      ? toAegisubMarkup(raw, line)
      : toHtmlMarkup(raw, line);
  }, [line, currentFormat]);

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      navigator.clipboard
        .writeText(rawText)
        .then(() => {
          setIsCopied(true);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => {
            setIsCopied(false);
            copyTimerRef.current = null;
          }, 2000);
        })
        .catch((err) => {
          console.error(
            "Не удалось скопировать сырой код субтитров:",
            err
          );
        });
    },
    [rawText]
  );

  const handleSetFormat = useCallback(
    (fmt: SubtitleRawFormat, e: React.MouseEvent) => {
      e.stopPropagation();
      if (onToggleRawFormat) {
        onToggleRawFormat(fmt);
      } else {
        setLocalFormat(fmt);
      }
    },
    [onToggleRawFormat]
  );

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        position: "relative",
        marginTop: "var(--space-2)",
        padding: "5px 8px",
        background: "rgba(0, 0, 0, 0.45)",
        border: "1px solid rgba(255, 255, 255, 0.08)",
        borderRadius: "var(--radius-xs)",
        minHeight: 26,
      }}
      >
      {/* Format toggle and copy buttons in top-right corner of block */}
      <div
        style={{
          position: "absolute",
          top: "var(--space-1)",
          right: "var(--space-2)",
          display: "flex",
          alignItems: "center",
          gap: "var(--space-1)",
          zIndex: "var(--z-in-raised)",
        }}
        >
        {/* Format switcher: [Ht] (HTML/SRT) / [Ae] (Aegisub/ASS) */}
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            background: "var(--surface-level-3)",
            border: "1px solid rgba(255, 255, 255, 0.1)",
            borderRadius: "var(--radius-xs)",
            padding: "var(--space-0)",
            gap: "var(--space-0)",
          }}
          >
          {(["html", "aegisub"] as SubtitleRawFormat[]).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={(e) => handleSetFormat(fmt, e)}
              style={{
                background:
                  currentFormat === fmt
                    ? "var(--accent)"
                    : "transparent",
                color:
                  currentFormat === fmt ? "var(--on-accent)" : "var(--text-muted)",
                border: "none",
                borderRadius: "var(--radius-xs)",
                padding: "1px 4px",
                fontSize: "var(--fs-3xs)",
                fontWeight: 600,
                cursor: "pointer",
                lineHeight: 1.1,
                transition: "background 0.15s ease, color 0.15s ease",
              }}
              className="hover-bright"
              title={
                fmt === "html"
                  ? dict.subtitlesSearch.rawHtmlTooltip
                  : dict.subtitlesSearch.rawAssTooltip
              }
              >
              {fmt === "html" ? "Ht" : "Ae"}
            </button>
          ))}
        </div>

        {/* Copy button */}
        <button
          type="button"
          onClick={handleCopy}
          style={{
            background: isCopied
              ? "var(--surface-accent-subtle)"
              : "rgba(255, 255, 255, 0.05)",
            border: "1px solid",
            borderColor: isCopied
              ? "var(--accent)"
              : "rgba(255, 255, 255, 0.1)",
            color: isCopied ? "var(--accent-text)" : "var(--text-muted)",
            cursor: "pointer",
            padding: "2px 5px",
            borderRadius: "var(--radius-xs)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "background-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), filter var(--t-fast) var(--ease-smooth)",
          }}
          className="hover-bright"
          title={
            isCopied
              ? dict.subtitlesSearch.rawCopied
              : dict.subtitlesSearch.rawCopyCode
          }
          >
          <CopyCheckMorphIcon copied={isCopied} size={12} />
        </button>
      </div>

      {/* Code field with raw markup */}
      <pre
        style={{
          margin: "var(--space-0)",
          paddingRight: 68,
          fontSize: "var(--fs-xs)",
          fontFamily:
            "var(--font-mono, 'JetBrains Mono', 'Consolas', monospace)",
          color: "rgba(255, 255, 255, 0.8)",
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
          lineHeight: 1.35,
        }}
        >
        {rawText}
      </pre>
    </div>
  );
});
