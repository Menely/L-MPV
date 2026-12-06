import React from "react";
import { Loader2 } from "lucide-react";
import { SettingsIcon } from "./SettingsIcon";

interface SectionHeaderProps {
  /** Icon on the left (accent color is applied inside) */
  icon?: React.ReactNode;
  /** Title */
  title: React.ReactNode;
  /** Right side: value badge, counter, buttons */
  right?: React.ReactNode;
  /** Gray description line beneath the title */
  desc?: React.ReactNode;
}

/**
 * Unified settings section header: icon + title on the left,
 * value/actions on the right, optional description below.
 * Replaces dozens of manual inline headers with drifting font sizes.
 */
export function SectionHeader({ icon, title, right, desc }: SectionHeaderProps) {
  return (
    <div style={{ minWidth: 0 }}>
      <div
        className="settings-section-header__row"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "var(--space-4)",
        }}
        >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            minHeight: 20,
            lineHeight: "20px",
            minWidth: 0,
            flex: "1 1 180px",
          }}
          >
          {icon && (
            <SettingsIcon>{icon}</SettingsIcon>
          )}
          <span
            style={{
              fontSize: "var(--section-title-size, var(--fs-sm))",
              fontWeight: 600,
              color: "var(--text-primary)",
              whiteSpace: "normal",
              overflowWrap: "anywhere",
            }}
            >
            {title}
          </span>
        </div>
        {right && (
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)", flexWrap: "wrap", minWidth: 0, maxWidth: "100%" }}>
            {right}
          </div>
        )}
      </div>
      {desc && (
        <div
          style={{
            fontSize: "var(--fs-xs)",
            color: "var(--text-muted)",
            lineHeight: 1.35,
            marginTop: "var(--space-2)",
          }}
          >
          {desc}
        </div>
      )}
    </div>
  );
}

interface EmptyStateProps {
  /** Icon (or spinner in loading mode) */
  icon?: React.ReactNode;
  /** Title */
  title: React.ReactNode;
  /** Description */
  desc?: React.ReactNode;
  /** Call-to-action button */
  action?: React.ReactNode;
  /** Loading mode: pulsing spinner instead of icon */
  loading?: boolean;
}

/**
 * Unified empty state: icon + title + description + optional CTA.
 * Replaces scattered inline placeholders and duplicate CSS.
 */
export function EmptyState({ icon, title, desc, action, loading = false }: EmptyStateProps) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        gap: "var(--space-3)",
        padding: "18px 12px",
      }}
      >
      {loading ? (
        <Loader2 size={24} className="spin-animation t-accent"  />
      ) : (
        icon && (
          <span style={{ display: "flex", color: "var(--text-muted)", opacity: 0.7 }}>
            {icon}
          </span>
        )
      )}
      <span className="t-label">
        {title}
      </span>
      {desc && (
        <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-muted)", lineHeight: 1.4, maxWidth: 340 }}>
          {desc}
        </span>
      )}
      {action && <div style={{ marginTop: "var(--space-3)" }}>{action}</div>}
    </div>
  );
}
