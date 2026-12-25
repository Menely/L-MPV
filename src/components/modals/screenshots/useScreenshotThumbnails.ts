import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ScreenshotFileItem } from "./types";

const MAX_CONCURRENT_REQUESTS = 4;
const MAX_MEMORY_CACHE_ENTRIES = 240;
const THUMBNAIL_MAX_WIDTH = 480;

interface CacheEntry {
  url: string;
  refs: number;
}

interface Waiter {
  isCancelled: () => boolean;
  resolve: (url: string) => void;
  reject: (err: unknown) => void;
}

interface QueueTask {
  key: string;
  relPath: string;
  waiters: Waiter[];
}

function fileCacheKey(file: ScreenshotFileItem): string {
  return `${file.rel_path}:${file.modified_ms}:${file.size_bytes}`;
}

/**
 * Bounded-concurrency thumbnail loader with atomic ref-counted ObjectURL LRU cache.
 * Uses LIFO dispatch so cards scrolled most recently into view decode first,
 * skips cancelled waiters before hitting IPC, and retains active URLs synchronously
 * upon resolution to prevent premature revocation.
 */
export function useScreenshotThumbnails() {
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());
  const inflightRef = useRef<Map<string, QueueTask>>(new Map());
  const queueRef = useRef<QueueTask[]>([]);
  const activeCountRef = useRef(0);
  const disposedRef = useRef(false);

  const evictUnused = useCallback(() => {
    const cache = cacheRef.current;
    if (cache.size <= MAX_MEMORY_CACHE_ENTRIES) return;
    for (const [key, entry] of cache.entries()) {
      if (cache.size <= MAX_MEMORY_CACHE_ENTRIES) break;
      if (entry.refs <= 0) {
        URL.revokeObjectURL(entry.url);
        cache.delete(key);
      }
    }
  }, []);

  const pumpQueue = useCallback(() => {
    while (activeCountRef.current < MAX_CONCURRENT_REQUESTS && queueRef.current.length > 0) {
      // Pop from the tail (LIFO) so freshly visible cards jump ahead of stale scrolled-past ones.
      const task = queueRef.current.pop();
      if (!task) break;
      if (disposedRef.current || task.waiters.every((w) => w.isCancelled())) {
        inflightRef.current.delete(task.key);
        for (const w of task.waiters) w.reject(new Error("cancelled"));
        continue;
      }

      activeCountRef.current += 1;
      invoke<ArrayBuffer>("get_screenshot_thumbnail", {
        relPath: task.relPath,
        maxWidth: THUMBNAIL_MAX_WIDTH,
      })
        .then((bytes) => {
          if (disposedRef.current) {
            for (const w of task.waiters) w.reject(new Error("disposed"));
            return;
          }

          const liveWaiters = task.waiters.filter((w) => !w.isCancelled());
          for (const w of task.waiters) {
            if (w.isCancelled()) w.reject(new Error("cancelled"));
          }

          const cache = cacheRef.current;
          const prev = cache.get(task.key);

          // Avoid allocating an ObjectURL when every requester unmounted while IPC was in flight.
          if (liveWaiters.length === 0 && (!prev || prev.refs === 0)) {
            return;
          }

          if (prev && prev.refs > 0) {
            prev.refs += liveWaiters.length;
            cache.delete(task.key);
            cache.set(task.key, prev);
            evictUnused();
            for (const w of liveWaiters) w.resolve(prev.url);
            return;
          }

          const blob = new Blob([bytes], { type: "image/jpeg" });
          const url = URL.createObjectURL(blob);

          if (prev) {
            URL.revokeObjectURL(prev.url);
            cache.delete(task.key);
          }

          const entry: CacheEntry = {
            url,
            refs: liveWaiters.length,
          };
          cache.set(task.key, entry);
          evictUnused();
          for (const w of liveWaiters) w.resolve(url);
        })
        .catch((err) => {
          for (const w of task.waiters) w.reject(err);
        })
        .finally(() => {
          inflightRef.current.delete(task.key);
          activeCountRef.current = Math.max(0, activeCountRef.current - 1);
          if (!disposedRef.current) {
            pumpQueue();
          }
        });
    }
  }, [evictUnused]);

  const acquireThumbnail = useCallback((file: ScreenshotFileItem): string | null => {
    const key = fileCacheKey(file);
    const cache = cacheRef.current;
    const hit = cache.get(key);
    if (!hit) return null;
    hit.refs += 1;
    cache.delete(key);
    cache.set(key, hit);
    return hit.url;
  }, []);

  const releaseThumbnail = useCallback(
    (file: ScreenshotFileItem): void => {
      const key = fileCacheKey(file);
      const entry = cacheRef.current.get(key);
      if (!entry) return;
      entry.refs = Math.max(0, entry.refs - 1);
      evictUnused();
    },
    [evictUnused],
  );

  const loadThumbnail = useCallback(
    (file: ScreenshotFileItem, isCancelled: () => boolean): Promise<string> => {
      const key = fileCacheKey(file);
      const cache = cacheRef.current;
      const hit = cache.get(key);
      if (hit) {
        if (isCancelled()) {
          return Promise.reject(new Error("cancelled"));
        }
        hit.refs += 1;
        cache.delete(key);
        cache.set(key, hit);
        return Promise.resolve(hit.url);
      }

      return new Promise<string>((resolve, reject) => {
        const waiter: Waiter = { isCancelled, resolve, reject };
        const existing = inflightRef.current.get(key);
        if (existing) {
          existing.waiters.push(waiter);
          // Re-promote duplicate task in queue so visible waiters jump to the front.
          const qIdx = queueRef.current.indexOf(existing);
          if (qIdx >= 0 && qIdx < queueRef.current.length - 1) {
            queueRef.current.splice(qIdx, 1);
            queueRef.current.push(existing);
          }
          return;
        }
        const task: QueueTask = {
          key,
          relPath: file.rel_path,
          waiters: [waiter],
        };
        inflightRef.current.set(key, task);
        queueRef.current.push(task);
        pumpQueue();
      });
    },
    [pumpQueue],
  );

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      queueRef.current.length = 0;
      inflightRef.current.clear();
      for (const entry of cacheRef.current.values()) {
        URL.revokeObjectURL(entry.url);
      }
      cacheRef.current.clear();
    };
  }, []);

  return {
    acquireThumbnail,
    releaseThumbnail,
    loadThumbnail,
  };
}
