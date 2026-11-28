import React from "react";

/**
 * Пропсы универсального блока скелетон-загрузки с мягким переливом (Shimmer).
 */
export interface SkeletonBlockProps {
  /** Ширина блока (по умолчанию `100%`). */
  width?: number | string;
  /** Высота блока в пикселях (по умолчанию `14`). */
  height?: number | string;
  /** Скругление углов (по умолчанию `var(--radius-sm, 6px)`). */
  borderRadius?: number | string;
  /** Дополнительные стили. */
  style?: React.CSSProperties;
  /** Дополнительный CSS-класс. */
  className?: string;
}

/**
 * Базовый блок скелетона с мягким диагональным переливом,
 * автоматически уважающий настройку `html.no-animations`.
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
 * Пропсы параметризованной группы скелетон-карточек (заголовок + табличные строки).
 */
export interface SkeletonCardGroupProps {
  /** Массив карточек, где каждый элемент задаёт ширины правых значений строк. */
  groups: ReadonlyArray<ReadonlyArray<string>>;
  /** Текстовая метка состояния загрузки для screen reader. */
  label?: string;
  /** Отображать ли видимую подпись над карточками. */
  showCaption?: boolean;
  /** CSS-класс внешнего контейнера. */
  containerClassName?: string;
  /** Ширина левой колонки ключей в строках. */
  keyWidth?: string;
  /** Размер иконки в заголовке карточки. */
  headerIconSize?: number;
  /** Скругление иконки в заголовке карточки. */
  headerIconRadius?: string;
  /** Базовая ширина заголовка первой карточки. */
  headerBaseWidth?: number;
  /** Прирост ширины заголовка для каждой следующей карточки. */
  headerStepWidth?: number;
  /** Высота заголовка карточки. */
  headerHeight?: number;
}

/**
 * Универсальный скелетон структурированных карточек со строками «ключ — значение».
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
  ["52%", "64%", "48%"],
  ["60%", "44%", "58%", "50%"],
];

const EXPLORER_ROW_WIDTHS = ["72%", "58%", "84%", "64%", "76%", "52%", "68%"] as const;

/**
 * Скелетон-карточки для окон подробного анализа медиаконтейнера (MediaInfo).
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
 * Скелетон для сводки системной диагностики в настройках.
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
 * Скелетон списка файлов и папок в панели проводника (ExplorerPanel).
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
