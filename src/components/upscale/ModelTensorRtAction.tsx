import React, { useEffect, useRef, useState } from "react";
import { Check, RefreshCw, Zap, X } from "lucide-react";
import { ModelFileItem, UpscaleCompileProgress } from "./types";
import { useTranslation } from "../../i18n/LanguageContext";
import { LiquidProgressFill } from "../common/LiquidProgressFill";

export interface ModelTensorRtActionProps {
  /** Neural model file */
  model: ModelFileItem;
  /** Whether TensorRT backend is supported on the current GPU */
  supportsTensorrt: boolean;
  /** Name of the model currently being compiled */
  compilingModel: string | null;
  /** Current build progress object for this model */
  compileProgressItem?: UpscaleCompileProgress;
  /** Handler to trigger 1080p model precompilation */
  onPrecompile: () => void;
}

/**
 * Control block for 1080p TensorRT engine (.engine) compilation:
 * - While compiling: smooth rolling liquid animation (LiquidProgressFill)
 *   in the user's accent color, borderless, percentage aligned to the right.
 * - When 1080p ready: wide non-wrapping badge with canonical Check mark,
 *   minimal padding around enlarged borderless rebuild icon.
 * - All states preserve stable fixed geometry.
 */
export const ModelTensorRtAction: React.FC<ModelTensorRtActionProps> = React.memo(({
  model,
  supportsTensorrt,
  compilingModel,
  compileProgressItem,
  onPrecompile,
}) => {
  const { dict } = useTranslation();
  if (!supportsTensorrt) {
    return null;
  }

  const isCompiling =
    compilingModel === model.filename || compileProgressItem !== undefined;
  const isCompileFinished = !!(
    compileProgressItem &&
    compileProgressItem.is_finished &&
    !compileProgressItem.error
  );
  const isCompileError = !!(compileProgressItem && compileProgressItem.error);

  const targetPercent = isCompiling
    ? Math.min(
        100,
        Math.max(
          0,
          Math.round(
            compileProgressItem?.percent ?? (isCompileFinished ? 100 : 8)
          )
        )
      )
    : 0;

  // Smooth interpolation of the percentage text counter with guard against idle re-renders
  const [animatedPercent, setAnimatedPercent] = useState<number>(targetPercent);
  const animatedPercentRef = useRef<number>(targetPercent);
  const rafRef = useRef<number | null>(null);

  animatedPercentRef.current = animatedPercent;

  useEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (!isCompiling) {
      setAnimatedPercent(0);
      return;
    }

    const startVal = animatedPercentRef.current;
    const diff = targetPercent - startVal;
    if (diff === 0) return;

    const startTime = performance.now();
    const duration = Math.min(600, Math.max(280, Math.abs(diff) * 14));

    const step = (now: number) => {
      const elapsed = now - startTime;
      const k = Math.min(1, elapsed / duration);
      const ease = 1 - Math.pow(1 - k, 3);
      const nextInt = Math.round(startVal + diff * ease);

      if (nextInt !== animatedPercentRef.current) {
        animatedPercentRef.current = nextInt;
        setAnimatedPercent(nextInt);
      }

      if (k < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [targetPercent, isCompiling]);

  // 1. Active compilation: liquid accent fill, borderless, percentage strictly on the right
  if (isCompiling) {
    return (
      <div
        className="model-compile-action"
        style={{
          position: "relative",
          width: "100%",
          height: 28,
          borderRadius: "var(--radius-control, 7px)",
          overflow: "hidden",
          boxSizing: "border-box",
          border: "none",
          background: isCompileError
            ? "var(--danger-surface)"
            : "rgba(255, 255, 255, 0.06)",
          display: "flex",
          alignItems: "center",
        }}
        title={
          isCompileError
            ? dict.settings.upscaling.errorLabel
            : `${animatedPercent}%`
        }
      >
        {!isCompileError && (
          <LiquidProgressFill
            progress={targetPercent}
            status={isCompileFinished ? "completed" : "running"}
            className="track-liquid-fill--vivid"
          />
        )}

        <div
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: isCompileError ? "center" : "flex-end",
            width: "100%",
            paddingRight: isCompileError ? 0 : 12,
            paddingLeft: isCompileError ? 8 : 0,
            lineHeight: 1,
            boxSizing: "border-box",
          }}
        >
          {isCompileError ? (
            <button
              type="button"
              onClick={onPrecompile}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                background: "transparent",
                border: "none",
                color: "var(--danger-text)",
                cursor: "pointer",
                padding: 0,
                fontSize: "var(--fs-xs)",
                fontWeight: 600,
              }}
            >
              <X size={15} style={{ flexShrink: 0 }} />
              <span>{dict.settings.upscaling.errorLabel}</span>
            </button>
          ) : isCompileFinished ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                color: "#ffffff",
                fontWeight: 700,
                fontSize: "var(--fs-xs, 12px)",
                textShadow: "0 1px 2px rgba(0, 0, 0, 0.5)",
              }}
            >
              <Check size={14} strokeWidth={2.5} style={{ flexShrink: 0 }} />
              <span>100%</span>
            </span>
          ) : (
            <span
              style={{
                fontVariantNumeric: "tabular-nums",
                letterSpacing: "-0.01em",
                fontSize: "var(--fs-xs, 12px)",
                fontWeight: 700,
                color: "#ffffff",
                textShadow: "0 1px 2px rgba(0, 0, 0, 0.6)",
              }}
            >
              {animatedPercent}%
            </span>
          )}
        </div>
      </div>
    );
  }

  // 2. Model compiled for 1080p: wide non-wrapping badge + large rebuild icon
  if (model.has_engine_1080p) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          width: "100%",
          gap: 4,
        }}
      >
        <span
          style={{
            height: 28,
            padding: "0 8px",
            borderRadius: "var(--radius-control, 7px)",
            fontSize: "var(--fs-xs)",
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            boxSizing: "border-box",
            lineHeight: 1,
            whiteSpace: "nowrap",
            border: "none",
            background: "rgba(46, 204, 113, 0.16)",
            color: "var(--success-text)",
            flex: 1,
            minWidth: 0,
          }}
          title={dict.settings.upscaling.trtReadyTitle}
        >
          <Check size={14} strokeWidth={2.5} style={{ flexShrink: 0 }} />
          <span style={{ whiteSpace: "nowrap" }}>
            {dict.settings.upscaling.trtReadyBadge}
          </span>
        </span>

        <button
          type="button"
          onClick={onPrecompile}
          disabled={!!compilingModel}
          aria-label={dict.settings.upscaling.trtRecompileTitle}
          title={dict.settings.upscaling.trtRecompileTitle}
          className="ui-reset-btn hover-bright"
          style={{
            width: 26,
            height: 28,
            minWidth: 26,
            minHeight: 28,
            padding: 0,
            margin: 0,
            border: "none",
            background: "transparent",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            color: "var(--text-muted)",
            flexShrink: 0,
            transition:
              "color var(--t-fast) var(--ease-smooth), transform var(--t-fast) var(--ease-smooth)",
          }}
        >
          <RefreshCw size={17} strokeWidth={2.2} />
        </button>
      </div>
    );
  }

  // 3. Model not yet compiled (or outdated): build trigger button
  return (
    <button
      type="button"
      className="btn btn--secondary model-compile-action"
      onClick={onPrecompile}
      disabled={!!compilingModel}
      title={
        model.engine_outdated
          ? dict.settings.upscaling.trtRebuildRequired
          : dict.settings.upscaling.trtCompileTitle
      }
      style={{
        width: "100%",
        height: 28,
        padding: "0 10px",
        borderRadius: "var(--radius-control, 7px)",
        fontSize: "var(--fs-xs)",
        fontWeight: 600,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        boxSizing: "border-box",
        lineHeight: 1,
        whiteSpace: "nowrap",
        cursor: "pointer",
      }}
    >
      {model.engine_outdated ? (
        <RefreshCw size={14} color="var(--warning-text)" />
      ) : (
        <Zap size={14} color="var(--accent-text, var(--accent))" />
      )}
      <span>
        {model.engine_outdated
          ? dict.settings.upscaling.trtRebuildBadge
          : dict.settings.upscaling.trtCompileBadge}
      </span>
    </button>
  );
});

ModelTensorRtAction.displayName = "ModelTensorRtAction";
