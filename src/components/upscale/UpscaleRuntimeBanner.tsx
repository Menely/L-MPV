import React from "react";
import { AlertTriangle, CheckCircle2, Clock, FolderOpen, XCircle } from "lucide-react";
import type { UpscaleRuntimeState } from "./types";
import { useTranslation } from "../../i18n/LanguageContext";
import { upscaleFailureReasonMessage } from "../../utils/upscaleCompatibility";

interface UpscaleRuntimeBannerProps {
  runtimeState: UpscaleRuntimeState | null;
  fallbackError: string | null;
  onOpenLogs: () => void;
}

const BANNER_BASE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "8px 12px",
  borderRadius: "var(--radius-control, 7px)",
  fontSize: "var(--fs-xs)",
  lineHeight: 1.45,
  whiteSpace: "normal",
  userSelect: "text",
  boxSizing: "border-box",
  width: "100%",
};

const ROW_BANNER: React.CSSProperties = {
  ...BANNER_BASE,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
};

const COMPACT_BTN: React.CSSProperties = {
  flexShrink: 0,
  height: 24,
  padding: "0 8px",
  fontSize: "var(--fs-2xs)",
  whiteSpace: "nowrap",
};

const ErrorLineBanner: React.FC<{
  message: string;
  openLogsLabel: string;
  onOpenLogs: () => void;
}> = ({ message, openLogsLabel, onOpenLogs }) => (
  <div
    role="alert"
    style={{
      ...BANNER_BASE,
      background: "var(--danger-surface)",
      color: "var(--danger-text)",
      alignItems: "flex-start",
    }}
  >
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%" }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
        <XCircle size={14} style={{ flexShrink: 0 }} />
        <span style={{ overflowWrap: "anywhere" }}>{message}</span>
      </span>
      <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenLogs} style={COMPACT_BTN}>
        <FolderOpen size={12} /> {openLogsLabel}
      </button>
    </div>
  </div>
);

/**
 * Always-visible live runtime indicator inside the main upscaling mode card.
 * Reports whether the `@aji` filter actually started, is waiting, compiling,
 * passing through, or failed with concrete diagnostic details.
 */
export const UpscaleRuntimeBanner: React.FC<UpscaleRuntimeBannerProps> = React.memo(({
  runtimeState,
  fallbackError,
  onOpenLogs,
}) => {
  const { dict } = useTranslation();
  const rt = dict.settings.upscaling.runtime;

  const fallbackNode = fallbackError ? (
    <ErrorLineBanner message={fallbackError} openLogsLabel={rt.openLogs} onOpenLogs={onOpenLogs} />
  ) : null;

  if (!runtimeState || runtimeState.phase === "off") {
    return fallbackNode;
  }

  const {
    phase,
    input_resolution,
    output_resolution,
    hwdec_format,
    failure_reason,
    last_error,
    recent_errors,
    restart_required,
  } = runtimeState;

  if (phase === "active") {
    const label =
      input_resolution && output_resolution
        ? rt.activeWithRes(input_resolution, output_resolution)
        : rt.active;
    const metaParts = [runtimeState.backend, hwdec_format].filter(Boolean);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div
          role="status"
          style={{
            ...ROW_BANNER,
            background: "var(--success-surface)",
            color: "var(--success-text)",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>
            <CheckCircle2 size={14} style={{ flexShrink: 0 }} />
            <span>{label}</span>
          </span>
          {metaParts.length > 0 && (
            <span style={{ fontSize: "var(--fs-2xs)", opacity: 0.85, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
              {metaParts.join(" · ")}
            </span>
          )}
        </div>
        {fallbackNode}
      </div>
    );
  }

  if (phase === "starting" || phase === "idle") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div
          role="status"
          style={{
            ...ROW_BANNER,
            justifyContent: "flex-start",
            gap: 8,
            background: "var(--surface-level-3)",
            color: "var(--text-secondary)",
          }}
        >
          <Clock size={14} style={{ flexShrink: 0, opacity: 0.8 }} />
          <span>{phase === "starting" ? rt.starting : rt.idle}</span>
        </div>
        {fallbackNode}
      </div>
    );
  }

  if (phase === "building_engine" || phase === "passthrough") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div
          role="status"
          style={{
            ...ROW_BANNER,
            background: "var(--warning-surface)",
            color: "var(--warning-text)",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <AlertTriangle size={14} style={{ flexShrink: 0 }} />
            <span style={{ overflowWrap: "anywhere" }}>
              {phase === "building_engine" ? rt.buildingEngine : rt.passthrough}
            </span>
          </span>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenLogs} style={COMPACT_BTN}>
            <FolderOpen size={12} /> {rt.openLogs}
          </button>
        </div>
        {fallbackNode}
      </div>
    );
  }

  // `phase === "failed"`
  const reasonText = upscaleFailureReasonMessage(failure_reason, dict);
  const failedHeadline = rt.failedPrefix(reasonText);
  const detailsLines = recent_errors.length > 0 ? recent_errors : last_error ? [last_error] : [];
  const extraErrorNode =
    fallbackError && fallbackError !== failedHeadline ? (
      <ErrorLineBanner message={fallbackError} openLogsLabel={rt.openLogs} onOpenLogs={onOpenLogs} />
    ) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        role="alert"
        style={{
          ...BANNER_BASE,
          background: "var(--danger-surface)",
          color: "var(--danger-text)",
          alignItems: "stretch",
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0, flex: 1 }}>
            <XCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                {failedHeadline}
              </div>
              {restart_required
                && failure_reason !== "cuda_context_poisoned"
                && runtimeState.backend?.toLowerCase() === "tensorrt" && (
                <div style={{ fontSize: "var(--fs-2xs)", opacity: 0.9, marginTop: 4 }}>
                  {rt.restartHint}
                </div>
              )}
            </div>
          </div>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onOpenLogs} style={COMPACT_BTN}>
            <FolderOpen size={12} /> {rt.openLogs}
          </button>
        </div>

        {detailsLines.length > 0 && (
          <details style={{ fontSize: "var(--fs-2xs)" }}>
            <summary style={{ cursor: "pointer", opacity: 0.85, userSelect: "none" }}>
              {rt.technicalDetails}
            </summary>
            <pre
              style={{
                margin: "8px 0 0",
                padding: "8px 12px",
                borderRadius: 4,
                background: "rgba(0, 0, 0, 0.28)",
                fontFamily: "var(--font-mono)",
                fontSize: "var(--fs-2xs)",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                maxHeight: 144,
                overflowY: "auto",
                userSelect: "text",
              }}
            >
              {detailsLines.join("\n")}
            </pre>
            <div style={{ marginTop: 4, opacity: 0.75 }}>{rt.logsSavedHint}</div>
          </details>
        )}
      </div>
      {extraErrorNode}
    </div>
  );
});

UpscaleRuntimeBanner.displayName = "UpscaleRuntimeBanner";
