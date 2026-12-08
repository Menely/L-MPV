import React from "react";
import { Check, X } from "lucide-react";
import { RefreshMorphIcon } from "../common/RefreshMorphIcon";
import { DownloadProgressPayload } from "./types";
import { describeDownloadStage } from "./downloadStage";
import { useTranslation } from "../../i18n/LanguageContext";
import { LiquidProgressFill } from "../common/LiquidProgressFill";

export interface EngineDownloadProgressProps {
  /** Current download state object from the backend. */
  downloadProgress: DownloadProgressPayload | null;
  /** Text description of the current download stage. */
  downloadProgressText: string | null;
  /** Computed completion percentage (0..100). */
  activePercent: number;
  /** Flag indicating successful download completion. */
  isFinished: boolean;
  /** Flag indicating an error during download. */
  isError: boolean;
}

/**
 * Progress card for downloading and extracting inference libraries (DirectML / TensorRT).
 */
export const EngineDownloadProgress: React.FC<EngineDownloadProgressProps> = React.memo(({
  downloadProgress,
  downloadProgressText,
  activePercent,
  isFinished,
  isError,
}) => {
  const { dict } = useTranslation();

  const step = downloadProgress?.step;
  const isExtracting = step
    ? step.action === "extract"
    : downloadProgress?.stage?.includes("Распаковка") ||
      downloadProgress?.stage?.toLowerCase().includes("extract");
  const stageText = describeDownloadStage(
    downloadProgress,
    dict.settings.upscaling.downloadStage,
  );

  return (
    <div
      style={{
        padding: "12px 14px",
        borderRadius: "var(--radius-card, 10px)",
        background: isError
          ? "var(--danger-surface)"
          : isFinished
          ? "var(--success-surface)"
          : "var(--surface-level-2)",
        border: `1px solid ${
          isError
            ? "var(--danger-border)"
            : isFinished
            ? "var(--success-border)"
            : "var(--border-pill)"
        }`,
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-3)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-4)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: "var(--fs-sm)",
            color: "var(--text-primary)",
            fontWeight: 500,
            minWidth: 0,
          }}
        >
          {isError ? (
            <X size={15} color="var(--danger-text)" style={{ flexShrink: 0 }} />
          ) : isFinished ? (
            <Check
              size={15}
              strokeWidth={2.5}
              color="var(--success-text)"
              style={{ flexShrink: 0 }}
            />
          ) : (
            <RefreshMorphIcon
              size={14}
              spinning
              style={{ color: "var(--accent-text)", flexShrink: 0 }}
            />
          )}
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              color: isError
                ? "var(--danger-text)"
                : isFinished
                ? "var(--success-text)"
                : "var(--text-primary)",
              fontWeight: isFinished ? 600 : 500,
            }}
          >
            {stageText ||
              downloadProgressText ||
              dict.settings.upscaling.downloadingLibs}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            fontSize: "var(--fs-sm)",
            fontWeight: 700,
            color: isError
              ? "var(--danger-text)"
              : isFinished
              ? "var(--success-text)"
              : "var(--accent-text)",
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
          }}
        >
          {downloadProgress && downloadProgress.total_bytes > 0 ? (
            <span
              style={{
                color: "var(--text-muted)",
                fontWeight: 400,
                fontSize: "var(--fs-xs)",
              }}
            >
              {(downloadProgress.downloaded_bytes / (1024 * 1024)).toFixed(1)}{" "}
              MB / {(downloadProgress.total_bytes / (1024 * 1024)).toFixed(1)}{" "}
              MB
            </span>
          ) : isExtracting ? (
            <span
              style={{
                color: "var(--text-muted)",
                fontWeight: 400,
                fontSize: "var(--fs-xs)",
              }}
            >
              {dict.settings.upscaling.extractingArchive}
            </span>
          ) : null}

          {isError && (
            <span
              className="badge badge--danger"
              style={{ height: 22, fontSize: "var(--fs-xs)", border: "none" }}
            >
              {dict.settings.upscaling.errorLabel}
            </span>
          )}
        </div>
      </div>

      {/* Liquid progress bar track (hidden on error) */}
      {!isError && (
        <div
          className="update-modal__progress-track"
          style={{
            width: "100%",
            height: 28,
            borderRadius: "var(--radius-control, 8px)",
            background: "rgba(255, 255, 255, 0.06)",
            overflow: "hidden",
            position: "relative",
            display: "flex",
            alignItems: "center",
            border: "none",
          }}
        >
          <LiquidProgressFill
            progress={activePercent}
            status={isFinished ? "completed" : "running"}
            className="track-liquid-fill--vivid"
          />
          <div
            style={{
              position: "relative",
              zIndex: 1,
              width: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              padding: "0 12px",
              boxSizing: "border-box",
            }}
          >
            <span
              style={{
                fontVariantNumeric: "tabular-nums",
                fontSize: "var(--fs-xs, 12px)",
                fontWeight: 700,
                color: "#ffffff",
                textShadow: "0 1px 2px rgba(0, 0, 0, 0.5)",
              }}
            >
              {activePercent}%
            </span>
          </div>
        </div>
      )}
    </div>
  );
});

EngineDownloadProgress.displayName = "EngineDownloadProgress";
