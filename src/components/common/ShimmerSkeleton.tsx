import React from "react";

/**
 * Props for a universal skeleton loader block with soft shimmer.
 */
export interface SkeletonBlockProps {
  /** Block width (default `100%`). */
  width?: number | string;
  /** Block height in pixels (default `14`). */
  height?: number | string;
  /** Corner radius (default `var(--radius-sm, 6px)`). */
  borderRadius?: number | string;
  /** Additional inline styles. */
  style?: React.CSSProperties;
  /** Optional extra CSS class. */
  className?: string;
}

/**
 * Base skeleton block with soft diagonal shimmer,
 * automatically respecting the `html.no-animations` setting.
 */
export const SkeletonBlock: React.FC<SkeletonBlockProps> = React.memo(({
  width = "100%",
  height = 14,
  borderRadius = "var(--radius-sm, 6px)",
  style,
  className,
}) => (
  <span
    aria-hidden="true"
    className={`ui-skeleton ${className || ""}`.trim()}
    style={{ width, height, borderRadius, ...style }}
  />
));

SkeletonBlock.displayName = "SkeletonBlock";

/**
 * Props for a parameterized group of skeleton cards (header + table rows).
 */
export interface SkeletonCardGroupProps {
  /** Array of cards where each item defines the widths of the right-hand row values. */
  groups: ReadonlyArray<ReadonlyArray<string>>;
  /** Loading state text label for screen readers. */
  label?: string;
  /** Whether to display a visible caption above the cards. */
  showCaption?: boolean;
  /** Outer container CSS class. */
  containerClassName?: string;
  /** Width of the left key column in rows. */
  keyWidth?: string;
  /** Icon size in the card header. */
  headerIconSize?: number;
  /** Corner radius of the icon in the card header. */
  headerIconRadius?: string;
  /** Base title width of the first card. */
  headerBaseWidth?: number;
  /** Title width increment for each subsequent card. */
  headerStepWidth?: number;
  /** Card header height. */
  headerHeight?: number;
}

/**
 * Universal skeleton for structured cards with "key — value" rows.
 */
export const SkeletonCardGroup: React.FC<SkeletonCardGroupProps> = React.memo(({
  groups,
  label,
  showCaption = false,
  containerClassName = "ui-skeleton-stack",
  keyWidth = "32%",
  headerIconSize = 16,
  headerIconRadius = "var(--radius-xs, 4px)",
  headerBaseWidth = 120,
  headerStepWidth = 20,
  headerHeight = 13,
}) => (
  <div className={containerClassName} role="status" aria-label={label}>
    {showCaption && label && <span className="ui-skeleton-caption">{label}</span>}
    {groups.map((rows, groupIdx) => (
      <div key={groupIdx} className="ui-skeleton-card">
        <div className="ui-skeleton-card__header">
          <SkeletonBlock
            width={headerIconSize}
            height={headerIconSize}
            borderRadius={headerIconRadius}
          />
          <SkeletonBlock
            width={headerBaseWidth + groupIdx * headerStepWidth}
            height={headerHeight}
          />
        </div>
        <div className="ui-skeleton-card__rows">
          {rows.map((valWidth, rowIdx) => (
            <div key={rowIdx} className="ui-skeleton-row">
              <SkeletonBlock width={keyWidth} height={11} />
              <SkeletonBlock width={valWidth} height={11} />
            </div>
          ))}
        </div>
      </div>
    ))}
  </div>
));

SkeletonCardGroup.displayName = "SkeletonCardGroup";

const MEDIA_INFO_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ["62%", "48%", "74%", "56%"],
  ["70%", "54%", "66%", "44%", "58%"],
  ["58%", "64%", "50%"],
];

const DIAGNOSTICS_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ["56%", "68%", "52%", "48%"],
  ["64%", "74%"],
  ["50%", "44%", "62%", "46%", "58%", "70%"],
];

const EXPLORER_ROW_WIDTHS = ["72%", "58%", "84%", "64%", "76%", "52%", "68%"] as const;

/**
 * Skeleton cards for detailed media container analysis windows (MediaInfo).
 */
export const MediaInfoSkeleton: React.FC<{ label?: string }> = React.memo(({ label }) => (
  <SkeletonCardGroup
    groups={MEDIA_INFO_GROUPS}
    label={label}
    showCaption
    headerIconSize={18}
    headerIconRadius="50%"
    headerBaseWidth={110}
    headerStepWidth={24}
    headerHeight={14}
  />
));

MediaInfoSkeleton.displayName = "MediaInfoSkeleton";

/**
 * Skeleton for system diagnostics summary in settings.
 */
export const DiagnosticsSkeleton: React.FC<{ label?: string }> = React.memo(({ label }) => (
  <SkeletonCardGroup
    groups={DIAGNOSTICS_GROUPS}
    label={label}
    containerClassName="system-diagnostics__groups"
    keyWidth="34%"
    headerBaseWidth={130}
    headerStepWidth={18}
  />
));

DiagnosticsSkeleton.displayName = "DiagnosticsSkeleton";

/**
 * Skeleton for the file and folder list in the explorer panel (ExplorerPanel).
 */
export const ExplorerSkeleton: React.FC<{ label?: string; count?: number }> = React.memo(({
  label,
  count = 7,
}) => (
  <div className="ui-skeleton-list" role="status" aria-label={label}>
    {Array.from({ length: count }, (_, idx) => (
      <div key={idx} className="ui-skeleton-list__item">
        <SkeletonBlock width={17} height={17} borderRadius="var(--radius-xs, 4px)" />
        <SkeletonBlock
          width={EXPLORER_ROW_WIDTHS[idx % EXPLORER_ROW_WIDTHS.length]}
          height={13}
        />
      </div>
    ))}
  </div>
));

ExplorerSkeleton.displayName = "ExplorerSkeleton";
