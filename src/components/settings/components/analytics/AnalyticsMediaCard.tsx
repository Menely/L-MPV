import { memo, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import {
  formatAnalyticsDuration,
  formatAnalyticsNumber,
  type MediaConsumptionItem,
} from "../../lib/analytics";
import {
  buildPageTokens,
  formatLastOpenedShort,
  MEDIA_PAGE_SIZE,
  paginateMediaItems,
  sortMediaByTab,
  type MediaTabMode,
} from "../../lib/analyticsMedia";

export interface AnalyticsMediaLabels {
  topMediaTitle: string;
  mediaTabFrequent: string;
  mediaTabRecent: string;
  paginationPrev: string;
  paginationNext: string;
  paginationRange: (from: number, to: number, total: number) => string;
  colFile: string;
  colPlays: string;
  colTime: string;
  emptyTable: string;
}

export const AnalyticsMediaCard = memo(function AnalyticsMediaCard({
  topMedia,
  locale,
  labels,
}: {
  topMedia: MediaConsumptionItem[];
  locale: string;
  labels: AnalyticsMediaLabels;
}) {
  const [activeTab, setActiveTab] = useState<MediaTabMode>("frequent");
  const [page, setPage] = useState<number>(1);

  const items = useMemo(() => sortMediaByTab(topMedia, activeTab), [topMedia, activeTab]);
  const paginated = useMemo(
    () => paginateMediaItems(items, page, MEDIA_PAGE_SIZE),
    [items, page],
  );

  useEffect(() => {
    if (page !== paginated.safePage) {
      setPage(paginated.safePage);
    }
  }, [page, paginated.safePage]);

  const handleSelectTab = (nextTab: MediaTabMode) => {
    if (nextTab === activeTab) return;
    setActiveTab(nextTab);
    setPage(1);
  };

  const pageTokens = useMemo(
    () => (paginated.totalPages > 1 ? buildPageTokens(paginated.safePage, paginated.totalPages) : []),
    [paginated.safePage, paginated.totalPages],
  );

  return (
    <div className="system-analytics-panel">
      <div className="system-analytics-panel__head system-analytics-panel__head--wrap">
        <div
          className="system-analytics-segmented"
          role="tablist"
          aria-label={labels.topMediaTitle}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "frequent"}
            className="system-analytics-segmented__btn"
            data-active={activeTab === "frequent" ? "true" : "false"}
            onClick={() => handleSelectTab("frequent")}
          >
            {labels.mediaTabFrequent}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "recent"}
            className="system-analytics-segmented__btn"
            data-active={activeTab === "recent" ? "true" : "false"}
            onClick={() => handleSelectTab("recent")}
          >
            {labels.mediaTabRecent}
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="system-analytics-empty">{labels.emptyTable}</div>
      ) : (
        <>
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
              {paginated.items.map((item) => {
                const lastOpenedLabel =
                  activeTab === "recent" ? formatLastOpenedShort(item.last_played_at, locale) : "";
                return (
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
                          {lastOpenedLabel && (
                            <span className="system-settings__badge">{lastOpenedLabel}</span>
                          )}
                        </span>
                      </div>
                    </td>
                    <td className="is-num">{formatAnalyticsNumber(item.plays, locale)}</td>
                    <td className="is-num">{formatAnalyticsDuration(item.watch_sec, locale)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {paginated.totalPages > 1 && (
            <div className="system-analytics-pagination">
              <span className="system-analytics-pagination__info">
                {labels.paginationRange(
                  paginated.startIndex + 1,
                  paginated.startIndex + paginated.items.length,
                  items.length,
                )}
              </span>

              <div className="system-analytics-pagination__controls">
                <button
                  type="button"
                  className="system-analytics-pagination__btn"
                  disabled={paginated.safePage <= 1}
                  onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                  title={labels.paginationPrev}
                  aria-label={labels.paginationPrev}
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>

                {pageTokens.map((token) =>
                  typeof token === "number" ? (
                    <button
                      key={token}
                      type="button"
                      className="system-analytics-pagination__btn"
                      data-active={token === paginated.safePage ? "true" : "false"}
                      aria-current={token === paginated.safePage ? "page" : undefined}
                      onClick={() => setPage(token)}
                    >
                      {token}
                    </button>
                  ) : (
                    <span
                      key={token}
                      className="system-analytics-pagination__ellipsis"
                      aria-hidden="true"
                    >
                      …
                    </span>
                  ),
                )}

                <button
                  type="button"
                  className="system-analytics-pagination__btn"
                  disabled={paginated.safePage >= paginated.totalPages}
                  onClick={() => setPage((prev) => Math.min(paginated.totalPages, prev + 1))}
                  title={labels.paginationNext}
                  aria-label={labels.paginationNext}
                >
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
});
