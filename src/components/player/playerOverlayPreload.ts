import { createElement, Suspense, useCallback, useEffect, useState } from "react";
import { createPreloadableView, useIdlePreload } from "../../utils/lazyModuleLoader";

const contextMenuLoader = createPreloadableView(
  () => import("./ContextMenu"),
  (module) => module.ContextMenu,
);

const playlistDrawerLoader = createPreloadableView(
  () => import("./PlaylistDrawer"),
  (module) => module.PlaylistDrawer,
);

export const loadContextMenuModule = contextMenuLoader.load;
export const loadPlaylistDrawerModule = playlistDrawerLoader.load;
export const ContextMenuView = contextMenuLoader.View;
const PlaylistDrawerView = playlistDrawerLoader.View;

/**
 * Keeps `PlaylistDrawer` out of the initial DOM until first opened,
 * then retains it so its internal `AnimatePresence` exit transitions run intact.
 */
export function DeferredPlaylistDrawer({ isOpen }: { isOpen: boolean }) {
  const [hasOpened, setHasOpened] = useState(isOpen);

  useEffect(() => {
    if (isOpen && !hasOpened) {
      setHasOpened(true);
    }
  }, [isOpen, hasOpened]);

  if (!isOpen && !hasOpened) {
    return null;
  }

  return createElement(
    Suspense,
    { fallback: null },
    createElement(PlaylistDrawerView),
  );
}

/**
 * Warms `ContextMenu` and `PlaylistDrawer` chunks during idle time after initial window reveal.
 */
export function usePlayerOverlayPreload(playbackReady: boolean, hasMedia: boolean): void {
  const warm = useCallback(() => {
    void loadContextMenuModule().catch(() => {});
    void loadPlaylistDrawerModule().catch(() => {});
  }, []);

  useIdlePreload(!hasMedia || playbackReady, hasMedia ? 120 : 950, warm);
}
