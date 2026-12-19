import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ScreenshotFileItem } from "./types";

const MAX_PREVIEW_CACHE_ENTRIES = 18;
const STAGE_PREVIEW_MAX_WIDTH = 1440;

function filePreviewKey(file: ScreenshotFileItem): string {
  return `${file.rel_path}:${file.modified_ms}:${file.size_bytes}`;
}

/**
 * Bounded LRU ObjectURL cache for stage previews (`1440px` SIMD-resized &
 * BLAKE3 disk-cached JPEG) with off-thread `HTMLImageElement.decode()`.
 * Separates side-effect-free `peekCachedPreview` (safe inside render) from
 * `touchCachedPreview` (called in effects).
 */
export function useScreenshotPreview() {
  const cacheRef = useRef<Map<string, string>>(new Map());
  const inflightRef = useRef<Map<string, Promise<string>>>(new Map());
  const disposedRef = useRef(false);

  const evictOldest = useCallback((protectedKey: string) => {
    const cache = cacheRef.current;
    if (cache.size <= MAX_PREVIEW_CACHE_ENTRIES) return;
    for (const [key, url] of cache.entries()) {
      if (cache.size <= MAX_PREVIEW_CACHE_ENTRIES) break;
      if (key === protectedKey) continue;
      URL.revokeObjectURL(url);
      cache.delete(key);
    }
  }, []);

  const peekCachedPreview = useCallback((file: ScreenshotFileItem): string | null => {
    return cacheRef.current.get(filePreviewKey(file)) ?? null;
  }, []);

  const touchCachedPreview = useCallback((file: ScreenshotFileItem): string | null => {
    const key = filePreviewKey(file);
    const cache = cacheRef.current;
    const url = cache.get(key);
    if (!url) return null;
    cache.delete(key);
    cache.set(key, url);
    return url;
  }, []);

  const loadPreview = useCallback(
    (file: ScreenshotFileItem): Promise<string | null> => {
      const key = filePreviewKey(file);
      const cached = cacheRef.current.get(key);
      if (cached) {
        cacheRef.current.delete(key);
        cacheRef.current.set(key, cached);
        return Promise.resolve(cached);
      }

      const existing = inflightRef.current.get(key);
      if (existing) return existing;

      const promise = invoke<ArrayBuffer>("get_screenshot_thumbnail", {
        relPath: file.rel_path,
        maxWidth: STAGE_PREVIEW_MAX_WIDTH,
      })
        .then(async (bytes) => {
          if (disposedRef.current) {
            throw new Error("disposed");
          }
          const blob = new Blob([bytes], { type: "image/jpeg" });
          const url = URL.createObjectURL(blob);

          const pre = new Image();
          pre.decoding = "async";
          pre.src = url;
          try {
            await pre.decode();
          } catch {
            // Let <img> attempt fallback display or fire onError if decode rejects.
          }

          if (disposedRef.current) {
            URL.revokeObjectURL(url);
            throw new Error("disposed");
          }

          const cache = cacheRef.current;
          const prev = cache.get(key);
          if (prev) {
            URL.revokeObjectURL(prev);
            cache.delete(key);
          }
          cache.set(key, url);
          evictOldest(key);
          return url;
        })
        .finally(() => {
          inflightRef.current.delete(key);
        });

      inflightRef.current.set(key, promise);
      return promise;
    },
    [evictOldest],
  );

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      for (const url of cacheRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      cacheRef.current.clear();
      inflightRef.current.clear();
    };
  }, []);

  return { peekCachedPreview, touchCachedPreview, loadPreview };
}
