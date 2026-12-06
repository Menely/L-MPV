import type { MediaConsumptionItem } from "./analytics";

export const MEDIA_PAGE_SIZE = 10;

export type MediaTabMode = "frequent" | "recent";

export type PaginationToken = number | "ellipsis-left" | "ellipsis-right";

export interface PaginatedSlice<T> {
  safePage: number;
  totalPages: number;
  startIndex: number;
  items: T[];
}

/**
 * Sorts analytics media entries according to the active tab:
 * - "frequent": highest watch time / play count first (preserves summary order)
 * - "recent": most recently opened files first
 */
export function sortMediaByTab(
  items: readonly MediaConsumptionItem[],
  mode: MediaTabMode,
): MediaConsumptionItem[] {
  if (mode === "frequent") {
    return items as MediaConsumptionItem[];
  }
  return [...items].sort(
    (a, b) =>
      b.last_played_at - a.last_played_at ||
      b.plays - a.plays ||
      b.watch_sec - a.watch_sec,
  );
}

/** Slices an array into a clamped 1-based page of fixed size. */
export function paginateMediaItems<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize = MEDIA_PAGE_SIZE,
): PaginatedSlice<T> {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const safePage = Math.min(Math.max(1, requestedPage), totalPages);
  const startIndex = (safePage - 1) * safeSize;
  return {
    safePage,
    totalPages,
    startIndex,
    items: items.slice(startIndex, startIndex + safeSize),
  };
}

/** Builds compact page numbers with ellipses when page count exceeds 7. */
export function buildPageTokens(currentPage: number, totalPages: number): PaginationToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const tokens: PaginationToken[] = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);
  if (start > 2) {
    tokens.push("ellipsis-left");
  }
  for (let page = start; page <= end; page++) {
    tokens.push(page);
  }
  if (end < totalPages - 1) {
    tokens.push("ellipsis-right");
  }
  tokens.push(totalPages);
  return tokens;
}

/** Formats a Unix timestamp in seconds as a compact date/time label. */
export function formatLastOpenedShort(unixSec: number, locale: string): string {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "";
  const dt = new Date(unixSec * 1000);
  if (Number.isNaN(dt.getTime())) return "";
  if (locale === "ru") {
    const day = String(dt.getDate()).padStart(2, "0");
    const month = String(dt.getMonth() + 1).padStart(2, "0");
    const hours = String(dt.getHours()).padStart(2, "0");
    const mins = String(dt.getMinutes()).padStart(2, "0");
    return `${day}.${month} ${hours}:${mins}`;
  }
  return dt.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
