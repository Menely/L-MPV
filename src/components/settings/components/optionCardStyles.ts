import React from "react";

/**
 * Shared style factories for settings option cards.
 * Unified design language: card container, option button with selected state,
 * mini reset button. Only explicit transitions (no `all`), only
 * composited properties in animations.
 * Portable: pure style objects, zero external dependencies.
 */

export const optionCardStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
  position: "relative",
  gap: 8,
  padding: "var(--padding-card)",
  background: "var(--surface-card)",
  borderRadius: "var(--radius-md)",
  border: "1px solid var(--border)",
  boxShadow: "var(--shadow-card)",
  transition:
    "border-color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth), background-color var(--t-fast) var(--ease-smooth)",
};

export const optionResetBtnStyle: React.CSSProperties = {
  height: "var(--size-action-compact)",
  width: "var(--size-action-compact)",
  padding: 0,
  borderRadius: "var(--radius-control)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "var(--fs-xs)",
  cursor: "pointer",
  flexShrink: 0,
};

export const optionBtnStyle = (isSel: boolean, padding = "6px 4px"): React.CSSProperties => ({
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 0,
  overflow: "hidden",
  gap: 3,
  padding,
  boxSizing: "border-box",
  backgroundClip: "padding-box",
  borderRadius: "var(--radius-control)",
  // Selection border comes from the shared token: --selection-frame (borderless
  // experiment = transparent). Do not hardcode var(--accent) here, otherwise
  // the inline style bypasses the shared toggle again.
  border: isSel ? "1px solid var(--selection-frame)" : "1px solid var(--border-subtle)",
  cursor: "pointer",
  background: isSel ? "var(--surface-accent-subtle)" : "var(--surface-level-3)",
  color: isSel ? "var(--text-primary)" : "var(--text-secondary)",
  fontWeight: 500,
  // Selection shadow comes from the shared token --selection-shadow (experiment = none).
  boxShadow: isSel ? "var(--selection-shadow)" : "none",
  transition:
    "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth)",
});

/**
 * Classes for option buttons (`optionBtnStyle`).
 *
 * Inline styles cannot be overridden by regular CSS rules, so
 * hover and selection of these buttons live in CSS classes:
 *  - `ui-option-btn`            — base option button;
 *  - `ui-option-btn--selected`  — selected (0.16 veil, border from
 *                                 `--selection-frame`, no halo).
 * Unselected button hover uses the `--hover-veil` veil.
 */
export const OPTION_BTN_CLASS = "ui-option-btn";

export const optionBtnClassName = (isSel: boolean): string =>
  isSel ? `${OPTION_BTN_CLASS} ui-option-btn--selected` : OPTION_BTN_CLASS;

/** Section description subtitle in the "Interface Settings" style. */
export const optionSectionDescStyle: React.CSSProperties = {  fontSize: "var(--fs-sm)",
  color: "var(--text-secondary)",
  fontWeight: 450,
  marginTop: 8,
  marginBottom: 12,
  lineHeight: 1.35,
};

/** Block header row: fixed height, icon+title on left, value on right. */
export const optionBlockHeaderStyle: React.CSSProperties = {
  height: 24,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  marginBottom: 8,
};

export const optionBlockTitleStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
};

export const optionBlockTitleTextStyle: React.CSSProperties = {
  fontSize: "var(--fs-sm)",
  fontWeight: 600,
  color: "var(--text-primary)",
};

export const optionValueBadgeStyle: React.CSSProperties = {
  fontSize: "var(--fs-xs)",
  fontWeight: 700,
  color: "var(--accent)",
  fontVariantNumeric: "tabular-nums",
};
