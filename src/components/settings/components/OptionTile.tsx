import React from "react";
import { RotateCcw } from "lucide-react";
import { SettingsIcon } from "./SettingsIcon";
import { optionCardStyle } from "./optionCardStyles";

/**
 * Compact settings tiles in the unified "Interface Settings" style.
 *
 * Layout rules established after v1:
 *  - icons live only on the tile card; blocks inside it have no icons,
 *    since repeating the same icon four times within a card created visual noise;
 *  - tile and block share the same title font size — no third text size
 *    is used within a single card;
 *  - long explanations live in hover tooltips rather than a paragraph
 *    under the block, otherwise a card grows three times taller than its neighbors;
 *  - components know nothing about IPC and hold no state — the caller passes
 *    the setting application handler.
 */

/** Single segment inside `OptionBlock`. */
export interface OptionSegment {
  /** Value passed to the change handler. */
  value: string | number;
  /** Button label. */
  label: string;
  /** Tooltip with detailed mode explanation. */
  title?: string;
}

interface OptionCardProps {
  /** Tile icon (accent color is applied inside). */
  icon?: React.ReactNode;
  /** Tile title. */
  title?: string;
  /** Hover tooltip on the title. */
  titleHint?: string;
  children: React.ReactNode;
}

/** Container card for a single settings tile. */
export function OptionCard({ icon, title, titleHint, children }: OptionCardProps) {
  return (
    <div className="option-card" style={optionCardStyle}>
      {title && (
        <div style={cardHeaderStyle} title={titleHint}>
          {icon && <SettingsIcon>{icon}</SettingsIcon>}
          <span style={cardTitleTextStyle}>{title}</span>
        </div>
      )}
      <div style={cardBodyStyle}>{children}</div>
    </div>
  );
}

interface OptionBlockProps {
  /** Block title. Without it, the block renders headerless (buttons align evenly). */
  title?: string;
  /** Segment value to reset to. `undefined` hides the reset button. */
  resetValue?: string | number;
  /** Reset button tooltip. */
  resetTitle?: string;
  /** Current value compared against `resetValue`. */
  value: string | number;
  /** Segment selection handler. */
  onSelect: (value: string | number) => void;
  /** Reset handler; together with `resetValue`, enables the reset button. */
  onReset?: () => void;
  /** Selection segments. */
  options: OptionSegment[];
  /** CSS Grid columns template. */
  columns?: string;
  /** Disable all buttons (e.g., for a dependent setting). */
  disabled?: boolean;
  /** Explanation under the grid: short, at most one line. */
  hint?: React.ReactNode;
}

/** Block containing a single group of compact segmented buttons. */
export function OptionBlock({
  title,
  resetValue,
  resetTitle,
  value,
  onSelect,
  onReset,
  options,
  columns = "1fr 1fr",
  disabled = false,
  hint,
}: OptionBlockProps) {
  const showReset = resetValue !== undefined && value !== resetValue;

  return (
    <div className="option-block">
      {title && (
        <div style={blockHeaderStyle}>
          <span style={blockTitleTextStyle}>{title}</span>
          {resetValue !== undefined && onReset && (
            <button
              type="button"
              className="ui-reset-btn"
              data-reset-hidden={!showReset}
              onClick={onReset}
              disabled={disabled || !showReset}
              tabIndex={disabled || !showReset ? -1 : 0}
              aria-label={resetTitle}
            >
              <RotateCcw size={16} />
            </button>
          )}
        </div>
      )}

      <div className="option-tile-grid" style={{ gridTemplateColumns: columns }}>
        {options.map((opt) => {
          const isSel = opt.value === value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              className={`compact-segment-btn ${isSel ? "compact-segment-btn--active" : ""}`}
              style={{ minHeight: "var(--size-action)", height: "auto" }}
              disabled={disabled}
              title={opt.title ?? opt.label}
              onClick={() => onSelect(opt.value)}
              >
              {opt.label}
            </button>
          );
        })}
      </div>

      {hint && <span style={blockHintStyle}>{hint}</span>}
    </div>
  );
}

interface OptionToggleRowProps {
  /** Toggle switch state. */
  checked: boolean;
  /** Toggle change handler. */
  onChange: (value: boolean) => void;
  /** Option title. */
  label: string;
  /** Hover tooltip across the entire row. */
  title?: string;
  /** Disable toggling. */
  disabled?: boolean;
  /** Value restored by the reset button. */
  resetValue?: boolean;
  /** Reset button tooltip. */
  resetTitle?: string;
  /** Reset handler. */
  onReset?: () => void;
}

/** Compact "toggle + title" row with the same font size as blocks. */
export function OptionToggleRow({
  checked,
  onChange,
  label,
  title,
  disabled = false,
  resetValue,
  resetTitle,
  onReset,
}: OptionToggleRowProps) {
  const showReset = resetValue !== undefined && checked !== resetValue && !!onReset;

  return (
    <div className="option-toggle-row">
      <label className="option-toggle-row__label" title={title}>
        <input
          type="checkbox"
          className="ui-checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="option-toggle-row__text">{label}</span>
      </label>
      {resetValue !== undefined && onReset && (
        <button
          type="button"
          className="ui-reset-btn"
          data-reset-hidden={!showReset}
          onClick={onReset}
          disabled={disabled || !showReset}
          tabIndex={disabled || !showReset ? -1 : 0}
          aria-label={resetTitle}
        >
          <RotateCcw size={16} />
        </button>
      )}
    </div>
  );
}

/* Styles mirror the optionCardStyles factories, but are needed as objects:
   kept here so tile markup isn't littered with inline styles.
   Using the same font size (var(--fs-sm)) for card and block titles is intentional. */
const cardHeaderStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  minHeight: 20,
  lineHeight: "20px",
  gap: 12,
  minWidth: 0,
};

const cardTitleTextStyle: React.CSSProperties = {
  fontSize: "var(--fs-sm)",
  fontWeight: 600,
  color: "var(--text-primary)",
  minWidth: 0,
  whiteSpace: "normal",
  overflowWrap: "anywhere",
};

const cardBodyStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  marginTop: 0,
  minWidth: 0,
};

const blockHeaderStyle: React.CSSProperties = {
  minHeight: 24,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  marginBottom: 4,
  minWidth: 0,
};

const blockTitleTextStyle: React.CSSProperties = {
  fontSize: "var(--fs-sm)",
  fontWeight: 500,
  color: "var(--text-secondary)",
  minWidth: 0,
  whiteSpace: "normal",
  overflowWrap: "anywhere",
};

const blockHintStyle: React.CSSProperties = {
  fontSize: "var(--fs-xs)",
  color: "var(--text-muted)",
  lineHeight: 1.3,
  marginTop: 4,
  display: "block",
};
