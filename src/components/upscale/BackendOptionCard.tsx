import React from "react";
import { Check, Circle } from "lucide-react";

export interface BackendOptionCardProps {
  /** Display name of the engine (e.g., `DirectML` or `TensorRT (NVIDIA)`). */
  title: string;
  /** Description of the engine's purpose and compatibility. */
  description: string;
  /** Whether this engine is selected in current settings. */
  isSelected: boolean;
  /** Whether this engine's libraries are installed on disk. */
  isInstalled: boolean;
  /** Whether this engine is recommended for the current GPU. */
  isRecommended: boolean;
  /** Color variant of the "Recommended" badge (`success` — green for TensorRT, `accent` — accent for DirectML). */
  recommendedVariant?: "success" | "accent";
  /** Whether engine selection is disabled (e.g., TensorRT on GPUs without CUDA/RTX support). */
  disabled?: boolean;
  /** Localized text for "Installed" / "Not installed" status. */
  statusText: string;
  /** Localized text for "Recommended" badge. */
  recommendedText: string;
  /** Card click handler. */
  onSelect: () => void;
}

const BADGE_BASE_STYLE: React.CSSProperties = {
  height: 20,
  padding: "0 7px",
  fontSize: "var(--fs-2xs)",
  fontWeight: 600,
  borderRadius: "var(--radius-control, 7px)",
  display: "inline-flex",
  alignItems: "center",
  border: "none",
  lineHeight: 1,
};

/**
 * Interactive card for selecting a neural inference backend (DirectML / TensorRT).
 * Provides a unified symmetric structure for header, status badges, and description.
 */
export const BackendOptionCard: React.FC<BackendOptionCardProps> = React.memo(({
  title,
  description,
  isSelected,
  isInstalled,
  isRecommended,
  recommendedVariant = "accent",
  disabled = false,
  statusText,
  recommendedText,
  onSelect,
}) => {
  const tileClassName = [
    "glass-tile",
    !disabled ? "glass-tile--clickable" : "",
    isSelected ? "glass-tile--active" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect();
    }
  };

  return (
    <div
      className={tileClassName}
      role="radio"
      aria-checked={isSelected}
      aria-disabled={disabled ? "true" : undefined}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      style={{
        padding: "12px 14px",
        borderRadius: "var(--radius-card, 10px)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        minHeight: 112,
        boxSizing: "border-box",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <div>
        {/* Top row: Title on the left, Selection indicator on the right */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 6,
          }}
        >
          <span
            style={{
              fontSize: "var(--fs-base)",
              fontWeight: 600,
              color: "var(--text-primary)",
            }}
          >
            {title}
          </span>

          <div style={{ color: "var(--accent-text)", flexShrink: 0 }}>
            {isSelected ? (
              <Check size={18} strokeWidth={2.5} />
            ) : (
              <Circle
                size={18}
                style={{ color: "var(--text-muted)", opacity: 0.35 }}
              />
            )}
          </div>
        </div>

        {/* Second row: Installation status and recommendation badges */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginBottom: 8,
            flexWrap: "wrap",
          }}
        >
          <span
            style={{
              ...BADGE_BASE_STYLE,
              background: isInstalled
                ? "var(--success-surface)"
                : "var(--warning-surface)",
              color: isInstalled
                ? "var(--success-text)"
                : "var(--warning-text)",
            }}
          >
            {statusText}
          </span>

          {isRecommended && (
            <span
              style={{
                ...BADGE_BASE_STYLE,
                background:
                  recommendedVariant === "success"
                    ? "var(--success-surface)"
                    : "var(--surface-accent-subtle)",
                color:
                  recommendedVariant === "success"
                    ? "var(--success-text)"
                    : "var(--accent-text)",
              }}
            >
              {recommendedText}
            </span>
          )}
        </div>
      </div>

      {/* Third row: Backend capabilities description */}
      <p
        style={{
          fontSize: "var(--fs-xs)",
          color: "var(--text-secondary)",
          lineHeight: 1.4,
          margin: 0,
        }}
      >
        {description}
      </p>
    </div>
  );
});

BackendOptionCard.displayName = "BackendOptionCard";
