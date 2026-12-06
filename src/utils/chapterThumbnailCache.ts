import { thumbnailTransformRevision } from "./timelineThumbnailCache";

/**
 * In-memory browser cache for chapter mini-previews.
 * Automatically revokes ObjectURLs when media source, track, or transforms change.
 */
class ChapterThumbnailMemoryCache {
  private readonly entries = new Map<number, string>();
  private currentSource = "";

  /**
   * Returns the saved ObjectURL of the frame for the given source and chapter millisecond.
   */
  public get(source: string, timeMs: number): string | undefined {
    if (this.currentSource !== source) {
      return undefined;
    }
    return this.entries.get(timeMs);
  }

  /**
   * Returns a snapshot of all cached URLs for the specified source.
   */
  public getAll(source: string): Map<number, string> | null {
    if (this.currentSource !== source) {
      return null;
    }
    return new Map(this.entries);
  }

  /**
   * Stores the chapter frame ObjectURL in the cache for the current source.
   */
  public set(source: string, timeMs: number, url: string): void {
    if (this.currentSource !== source) {
      this.clearAll();
      this.currentSource = source;
    }
    const previous = this.entries.get(timeMs);
    if (previous && previous !== url) {
      URL.revokeObjectURL(previous);
    }
    this.entries.set(timeMs, url);
  }

  /**
   * Clears the entire cache and revokes all allocated ObjectURLs.
   */
  public clearAll(): void {
    for (const url of this.entries.values()) {
      URL.revokeObjectURL(url);
    }
    this.entries.clear();
    this.currentSource = "";
  }
}

export const chapterThumbnailCache = new ChapterThumbnailMemoryCache();

/**
 * Normalizes a chapter timestamp to a non-negative number of seconds.
 */
export function normalizeChapterTime(seconds: number): number {
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

/**
 * Computes a millisecond-precision chapter time key for matching with the backend.
 */
export function chapterTimeKeyMs(seconds: number): number {
  return Math.round(normalizeChapterTime(seconds) * 1000);
}

/**
 * Builds a string source identifier incorporating the current transform revision.
 */
export function buildChapterThumbnailSource(
  path: string,
  videoTrack: number | null,
  width: number,
  revision = thumbnailTransformRevision()
): string {
  return `${path}\n${videoTrack ?? "none"}\n${revision}\n${width}`;
}

window.addEventListener("l-mpv-preview-transform-changed", () => {
  chapterThumbnailCache.clearAll();
});
