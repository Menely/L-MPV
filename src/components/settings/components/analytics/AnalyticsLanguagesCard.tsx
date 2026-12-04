import { memo, useMemo } from "react";
import {
  formatAnalyticsDuration,
  formatLanguageLabel,
  type AnalyticsBreakdownRow,
} from "../../lib/analytics";

const LANG_PALETTE = [
  "var(--accent)",
  "#34d399",
  "#a78bfa",
  "#38bdf8",
  "#f472b6",
  "#94a3b8",
];

export interface AnalyticsLanguagesLabels {
  title: string;
  audioTitle: string;
  subTitle: string;
  emptyLabel: string;
}

function LanguageColumn({
  subtitle,
  rows,
  locale,
  emptyLabel,
}: {
  subtitle: string;
  rows: AnalyticsBreakdownRow[];
  locale: string;
  emptyLabel: string;
}) {
  const visible = useMemo(() => rows.filter((r) => r.seconds > 0).slice(0, 5), [rows]);

  return (
    <div className="system-analytics-lang-col">
      <div className="system-analytics-lang-col__head">{subtitle}</div>
      {visible.length === 0 ? (
        <div className="system-analytics-empty system-analytics-empty--compact">
          {emptyLabel}
        </div>
      ) : (
        <div className="system-analytics-lang-list">
          {visible.map((row, idx) => {
            const color = LANG_PALETTE[idx % LANG_PALETTE.length];
            const pct = Math.min(100, Math.max(0, row.share_pct));
            return (
              <div key={row.key} className="system-analytics-lang-row">
                <div className="system-analytics-lang-row__meta">
                  <span className="system-analytics-lang-row__name">
                    <i style={{ background: color }} />
                    <span>{formatLanguageLabel(row.key, locale)}</span>
                  </span>
                  <span className="system-analytics-donut-list__val">
                    <span className="system-analytics-donut-list__time">
                      {formatAnalyticsDuration(row.seconds, locale)}
                    </span>
                    <em className="system-analytics-donut-list__pct">
                      {Math.round(pct)}%
                    </em>
                  </span>
                </div>
                <div className="system-analytics-feature-track">
                  <div
                    className="system-analytics-feature-fill"
                    style={{
                      width: `${pct}%`,
                      minWidth: pct > 0 ? "6px" : undefined,
                      background: color,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Компактная двухколоночная панель распределения языков озвучки и субтитров.
 */
export const AnalyticsLanguagesCard = memo(function AnalyticsLanguagesCard({
  audioLanguages,
  subtitleLanguages,
  locale,
  labels,
}: {
  audioLanguages: AnalyticsBreakdownRow[];
  subtitleLanguages: AnalyticsBreakdownRow[];
  locale: string;
  labels: AnalyticsLanguagesLabels;
}) {
  return (
    <div className="system-analytics-panel">
      <div className="system-analytics-panel__head">
        <h4>{labels.title}</h4>
      </div>
      <div className="system-analytics-lang-grid">
        <LanguageColumn
          subtitle={labels.audioTitle}
          rows={audioLanguages}
          locale={locale}
          emptyLabel={labels.emptyLabel}
        />
        <LanguageColumn
          subtitle={labels.subTitle}
          rows={subtitleLanguages}
          locale={locale}
          emptyLabel={labels.emptyLabel}
        />
      </div>
    </div>
  );
});
