import { memo } from "react";
import { Sparkles } from "lucide-react";
import {
  formatAnalyticsDuration,
  formatAnalyticsNumber,
  type AnalyticsBreakdownRow,
  type MediaConsumptionItem,
} from "../../lib/analytics";

export interface AnalyticsTablesLabels {
  formatsTitle: string;
  colFormat: string;
  colOpened: string;
  colTime: string;
  colShare: string;
  topMediaTitle: string;
  colFile: string;
  colPlays: string;
  emptyTable: string;
}

export const AnalyticsTables = memo(function AnalyticsTables({
  containers,
  topMedia,
  locale,
  labels,
}: {
  containers: AnalyticsBreakdownRow[];
  topMedia: MediaConsumptionItem[];
  locale: string;
  labels: AnalyticsTablesLabels;
}) {
  return (
    <div className="system-analytics-tables-grid">
      {/* Таблица форматов/контейнеров */}
      <div className="system-analytics-panel">
        <div className="system-analytics-panel__head">
          <h4>{labels.formatsTitle}</h4>
        </div>

        {containers.length === 0 ? (
          <div className="system-analytics-empty">{labels.emptyTable}</div>
        ) : (
          <table className="system-analytics-table system-analytics-table--formats">
            <colgroup>
              <col />
              <col className="system-analytics-col-count" />
              <col className="system-analytics-col-time" />
              <col className="system-analytics-col-share" />
            </colgroup>
            <thead>
              <tr>
                <th>{labels.colFormat}</th>
                <th className="is-num">{labels.colOpened}</th>
                <th className="is-num">{labels.colTime}</th>
                <th className="is-num">{labels.colShare}</th>
              </tr>
            </thead>
            <tbody>
              {containers.map((row) => (
                <tr key={row.key}>
                  <td>
                    <span className="system-settings__badge">{row.key}</span>
                  </td>
                  <td className="is-num">{formatAnalyticsNumber(row.count, locale)}</td>
                  <td className="is-num">{formatAnalyticsDuration(row.seconds, locale)}</td>
                  <td className="is-num">
                    <div className="system-analytics-mini-share">
                      <div className="system-analytics-mini-share__track">
                        <div
                          className="system-analytics-mini-share__fill"
                          style={{ width: `${Math.min(100, Math.round(row.share_pct))}%` }}
                        />
                      </div>
                      <span>{Math.round(row.share_pct)}%</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Таблица топ-контента */}
      <div className="system-analytics-panel">
        <div className="system-analytics-panel__head">
          <h4>{labels.topMediaTitle}</h4>
        </div>

        {topMedia.length === 0 ? (
          <div className="system-analytics-empty">{labels.emptyTable}</div>
        ) : (
          <table className="system-analytics-table system-analytics-table--media">
            <colgroup>
              <col />
              <col className="system-analytics-col-count" />
              <col className="system-analytics-col-time" />
            </colgroup>
            <thead>
              <tr>
                <th>{labels.colFile}</th>
                <th className="is-num">{labels.colPlays}</th>
                <th className="is-num">{labels.colTime}</th>
              </tr>
            </thead>
            <tbody>
              {topMedia.map((item) => (
                <tr key={item.key}>
                  <td>
                    <div className="system-analytics-media-wrap">
                      <span className="system-analytics-media-title" title={item.title}>
                        {item.title}
                      </span>
                      <span className="system-analytics-media-tags">
                        <span className="system-settings__badge">{item.format}</span>
                        {item.resolution && item.resolution !== "Unknown" && (
                          <span className="system-settings__badge">{item.resolution}</span>
                        )}
                        {item.used_upscale && (
                          <span className="system-settings__badge system-settings__badge--accent">
                            <Sparkles size={10} aria-hidden="true" /> AI
                          </span>
                        )}
                      </span>
                    </div>
                  </td>
                  <td className="is-num">{formatAnalyticsNumber(item.plays, locale)}</td>
                  <td className="is-num">{formatAnalyticsDuration(item.watch_sec, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
});
