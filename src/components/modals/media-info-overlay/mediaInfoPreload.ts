import { createElement, lazy, useEffect, useState, type ComponentProps } from "react";

let mediaInfoRequest: ReturnType<typeof importMediaInfo> | undefined;
let loadedMediaInfo: typeof import("../MediaInfoModal").MediaInfoModal | undefined;

const importMediaInfo = () =>
  import("../MediaInfoModal").then((module) => {
    loadedMediaInfo = module.MediaInfoModal;
    return { default: module.MediaInfoModal };
  });

/** Preloads the media info overlay chunk (once, with deduplication). */
export function loadMediaInfoModal() {
  return (mediaInfoRequest ??= importMediaInfo().catch((error) => {
    mediaInfoRequest = undefined;
    throw error;
  }));
}

const LazyMediaInfoModal = lazy(loadMediaInfoModal);

/**
 * Wrapper without Suspense delay once module preloading completes.
 */
export function MediaInfoModalView(props: ComponentProps<typeof LazyMediaInfoModal>) {
  const [View] = useState(() => loadedMediaInfo ?? LazyMediaInfoModal);
  return createElement(View, props);
}

/**
 * Warms up the MediaInfo module in the background after playback starts,
 * so opening the overlay with the I key happens without chunk loading delay.
 */
export function useMediaInfoModulePreload(playbackReady: boolean): void {
  useEffect(() => {
    if (!playbackReady || loadedMediaInfo) return;
    const preload = () => {
      void loadMediaInfoModal().catch(() => {});
    };
    if (typeof window.requestIdleCallback === "function") {
      const request = window.requestIdleCallback(preload);
      return () => window.cancelIdleCallback(request);
    }
    const timer = window.setTimeout(preload, 300);
    return () => window.clearTimeout(timer);
  }, [playbackReady]);
}
