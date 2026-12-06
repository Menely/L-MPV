import React from "react";
import { Keyboard } from "lucide-react";
import { getKeyDisplay } from "../../utils/hotkeyUtils";
import { useTranslation } from "../../i18n/LanguageContext";

export interface ModelHotkeyButtonProps {
  /** Assigned key codes (e.g., ["Shift+Digit2"]) */
  bindCodes: string[];
  /** Whether new key recording mode is active */
  isRecording: boolean;
  /** Handler to toggle recording mode */
  onStartRecordKey: () => void;
  /** Keyboard key press handler */
  onKeyRecord: (e: React.KeyboardEvent) => void;
  /** Mouse button press handler */
  onMouseRecord?: (e: React.MouseEvent) => void;
}

/**
 * Compact button for assigning a model hotkey in the unified hotkeys-tab style.
 * Aligned to a shared 24px height, with accent glow while recording
 * and intuitive status indication.
 */
export const ModelHotkeyButton: React.FC<ModelHotkeyButtonProps> = React.memo(({
  bindCodes,
  isRecording,
  onStartRecordKey,
  onKeyRecord,
  onMouseRecord,
}) => {
  const { dict, locale } = useTranslation();
  const displayBind = bindCodes.length> 0 ? getKeyDisplay(bindCodes[0], locale) : dict.settings.upscaling.hotkeyAssign;

  return (
    <button
      type="button"
      className={`model-hotkey-btn${isRecording ? " is-recording" : ""}`}
      tabIndex={0}
      data-hotkey-recording={isRecording ? "true" : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onStartRecordKey();
      }}
      onKeyDown={(e) => {
        if (isRecording) {
          onKeyRecord(e);
        }
      }}
      onMouseDown={(e) => {
        if (isRecording && onMouseRecord) {
          onMouseRecord(e);
        }
      }}
      onContextMenu={(e) => {
        if (isRecording) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      title={
        isRecording
          ? dict.settings.upscaling.hotkeyRecordingTip
          : dict.settings.upscaling.hotkeyChangeTip
      }
      style={{
        height: 24,
        padding: "0 8px",
        borderRadius: "var(--radius-control)",
        background: isRecording
          ? "var(--surface-accent-subtle)"
          : "var(--surface-level-3)",
        border: isRecording
          ? "1px solid var(--accent)"
          : "1px solid var(--border-subtle)",
        boxShadow: isRecording
          ? "none"
          : "none",
        fontFamily: "var(--font-mono, monospace)",
        fontSize: "var(--fs-xs)",
        fontWeight: 600,
        color: isRecording ? "var(--text-primary)" : "var(--accent-text)",
        cursor: "pointer",
        outline: "none",
        display: "inline-flex",
        alignItems: "center",
        gap: "var(--space-2)",
        boxSizing: "border-box",
        lineHeight: 1,
        whiteSpace: "nowrap",
        transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth)",
      }}
      >
      <Keyboard size={13} />
      <span>{isRecording ? dict.settings.upscaling.hotkeyRecording : displayBind}</span>
    </button>
  );
});
