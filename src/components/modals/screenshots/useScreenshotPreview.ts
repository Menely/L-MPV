import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ScreenshotFileItem } from "./types";

const MAX_PREVIEW_CACHE_ENTRIES = 18;
const MAX_CONCURRENT_PREVIEWS = 2;
const MAX_PENDING_PREFETCHES = 4;
const STAGE_PREVIEW_MAX_WIDTH = 1440;

export type PreviewPriority = "high" | "prefetch";

interface PreviewTask {
  key: string;
  relPath: string;
  priority: PreviewPriority;
  resolve: (url: string | null) => void;
  reject: (err: unknown) => void;
}

function filePreviewKey(file: ScreenshotFileItem): string {
  return `${file.rel_path}:${file.modified_ms}:${file.size_bytes}`;
}

/**
 * Bounded LRU ObjectURL cache for stage previews (`1440px` SIMD-resized &
 * BLAKE3 disk-cached JPEG) with bounded concurrency, priority scheduling,
 * and off-thread `HTMLImageElement.decode()`.
 * Separates side-effect-free `peekCachedPreview` (safe inside render) from
 * `touchCachedPreview` (called in effects).
 */
export function useScreenshotPreview() {
  const cacheRef = useRef<Map<string, string>>(new Map());
  const inflightRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const queueRef = useRef<PreviewTask[]>([]);
  const activeCountRef = useRef(0);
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

  const pumpQueue = useCallback(() => {
    while (activeCountRef.current < MAX_CONCURRENT_PREVIEWS && queueRef.current.length > 0) {
      if (disposedRef.current) break;

      // Dispatch the latest high-priority task first, falling back to the latest prefetch.
      let taskIdx = -1;
      for (let i = queueRef.current.length - 1; i >= 0; i -= 1) {
        if (queueRef.current[i].priority === "high") {
          taskIdx = i;
          break;
        }
      }
      if (taskIdx === -1) {
        taskIdx = queueRef.current.length - 1;
      }

      const [task] = queueRef.current.splice(taskIdx, 1);
      if (!task) break;

      activeCountRef.current += 1;
      invoke<ArrayBuffer>("get_screenshot_thumbnail", {
        relPath: task.relPath,
        maxWidth: STAGE_PREVIEW_MAX_WIDTH,
      })
        .then(async (bytes) => {
          if (disposedRef.current) {
            throw new Error("disposed");
          }
          const existingCached = cacheRef.current.get(task.key);
          if (existingCached) {
            return existingCached;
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
          const prev = cache.get(task.key);
          if (prev) {
            URL.revokeObjectURL(url);
            cache.delete(task.key);
            cache.set(task.key, prev);
            return prev;
          }
          cache.set(task.key, url);
          evictOldest(task.key);
          return url;
        })
        .then(task.resolve, task.reject)
        .finally(() => {
          inflightRef.current.delete(task.key);
          activeCountRef.current = Math.max(0, activeCountRef.current - 1);
          if (!disposedRef.current) {
            pumpQueue();
          }
        });
    }
  }, [evictOldest]);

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
    (
      file: ScreenshotFileItem,
      opts?: { priority?: PreviewPriority },
    ): Promise<string | null> => {
      const priority: PreviewPriority = opts?.priority ?? "high";
      const key = filePreviewKey(file);
      const cached = cacheRef.current.get(key);
      if (cached) {
        cacheRef.current.delete(key);
        cacheRef.current.set(key, cached);
        return Promise.resolve(cached);
      }

      const existing = inflightRef.current.get(key);
      if (existing) {
        if (priority === "high") {
          const queued = queueRef.current.find((item) => item.key === key);
          if (queued) queued.priority = "high";
        }
        return existing;
      }

      // Drop oldest queued prefetches when the user scrubs rapidly across dozens of shots.
      if (priority === "prefetch") {
        let prefetchCount = queueRef.current.filter((item) => item.priority === "prefetch").length;
        while (prefetchCount >= MAX_PENDING_PREFETCHES) {
          const dropIdx = queueRef.current.findIndex((item) => item.priority === "prefetch");
          if (dropIdx === -1) break;
          const [dropped] = queueRef.current.splice(dropIdx, 1);
          inflightRef.current.delete(dropped.key);
          dropped.resolve(null);
          prefetchCount -= 1;
        }
      }

      const promise = new Promise<string | null>((resolve, reject) => {
        queueRef.current.push({
          key,
          relPath: file.rel_path,
          priority,
          resolve,
          reject,
        });
        pumpQueue();
      });

      inflightRef.current.set(key, promise);
      return promise;
    },
    [pumpQueue],
  );

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      for (const task of queueRef.current) {
        task.resolve(null);
      }
      queueRef.current.length = 0;
      for (const url of cacheRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      cacheRef.current.clear();
      inflightRef.current.clear();
    };
  }, []);

  return { peekCachedPreview, touchCachedPreview, loadPreview };
}
