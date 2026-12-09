import { memo, type CSSProperties } from "react";
import {
  formatAnalyticsDuration,
  formatAnalyticsNumber,
  type AnalyticsBreakdownRow,
} from "../../lib/analytics";

export interface AnalyticsFormatsLabels {
  formatsTitle: string;
  colFormat: string;
  colOpened: string;
  colTime: string;
  colShare: string;
  emptyTable: string;
}

export const AnalyticsFormatsCard = memo(function AnalyticsFormatsCard({
  containers,
  locale,
  labels,
  animateKey = "default",
}: {
  containers: AnalyticsBreakdownRow[];
  locale: string;
  labels: AnalyticsFormatsLabels;
  animateKey?: string;
}) {
  return (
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
          <tbody key={animateKey}>
            {containers.map((row, idx) => (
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
                        className="system-analytics-mini-share__fill system-analytics-mini-share__fill--animate"
                        style={
                          {
                            width: `${Math.min(100, Math.round(row.share_pct))}%`,
                            "--row-idx": idx,
                          } as CSSProperties
                        }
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
  );
});
