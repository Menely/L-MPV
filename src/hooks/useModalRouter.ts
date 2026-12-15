import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePlayerState } from "../contexts/PlayerStateContext";
import { UpdateInfo } from "../components/modals/UpdateModal";
import { getSavedUiSettingsStyle, type UiSettingsStyle } from "../theme/tokens";
import { resetSettingsViewSession } from "../components/settings/lib/settingsViewSession";
import { notifyLiquidGlassAnimation } from "../theme/liquidGlass/LiquidGlassSync";

/**
 * Owns every overlay/modal flag of the player shell: context menu, media info
 * (inline + standalone window), chapters, subtitle search, settings, and the
 * update modal/toast pair. Pure relocation of App logic.
 */
export function useModalRouter() {
  const { setIsPlaylistOpen } = usePlayerState();

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const contextMenuRef = useRef(contextMenu);
  contextMenuRef.current = contextMenu;
  const lastContextMenuCloseTimeRef = useRef<number>(0);

  const [showMediaInfo, setShowMediaInfo] = useState(false);
  const [isMediaInfoOpen, setIsMediaInfoOpen] = useState(false);
  const [showChapters, setShowChapters] = useState(false);
  const [showScreenshots, setShowScreenshots] = useState(false);
  const [showSubtitlesSearch, setShowSubtitlesSearch] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<UpdateInfo | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [showUpdateToast, setShowUpdateToast] = useState(false);

  const [settingsStyle, setSettingsStyle] = useState<UiSettingsStyle>(getSavedUiSettingsStyle);
  const settingsWasOpenRef = useRef(false);

  const openSettings = useCallback(() => {
    setIsPlaylistOpen(false);
    setShowMediaInfo(false);
    setShowChapters(false);
    setShowScreenshots(false);
    setShowSubtitlesSearch(false);
    setShowUpdateToast(false);
    setContextMenu(null);
    setShowSettings(true);
  }, [setIsPlaylistOpen]);

  const closeSettings = useCallback(() => {
    setShowSettings(false);
  }, []);

  const toggleSettings = useCallback(() => {
    if (showSettings) {
      setShowSettings(false);
    } else {
      setIsPlaylistOpen(false);
      setShowMediaInfo(false);
      setShowChapters(false);
      setShowScreenshots(false);
      setShowSubtitlesSearch(false);
      setShowUpdateToast(false);
      setContextMenu(null);
      setShowSettings(true);
    }
  }, [showSettings, setIsPlaylistOpen]);

  useEffect(() => {
    const handleSettingsStyleChanged = (e: Event) => {
      const ce = e as CustomEvent<UiSettingsStyle>;
      if (ce.detail === "modal" || ce.detail === "sidebar") {
        setSettingsStyle(ce.detail);
      }
    };
    window.addEventListener("l-mpv-ui-settings-style-changed", handleSettingsStyleChanged);
    return () => window.removeEventListener("l-mpv-ui-settings-style-changed", handleSettingsStyleChanged);
  }, []);

  useEffect(() => {
    if (!showSettings) {
      setSettingsStyle(getSavedUiSettingsStyle());
    }
  }, [showSettings]);

  useLayoutEffect(() => {
    if (settingsWasOpenRef.current && !showSettings) {
      resetSettingsViewSession();
    }
    settingsWasOpenRef.current = showSettings;
    const sidebarOpen = showSettings && settingsStyle === "sidebar";
    const wasSidebarOpen = document.body.classList.contains("settings-open");
    document.body.classList.toggle("settings-open", sidebarOpen);
    if (sidebarOpen !== wasSidebarOpen) {
      notifyLiquidGlassAnimation(280);
    }
    return () => {
      document.body.classList.remove("settings-open");
    };
  }, [showSettings, settingsStyle]);

  const closeContextMenu = useCallback(() => {
    lastContextMenuCloseTimeRef.current = Date.now();
    setContextMenu(null);
  }, []);

  return {
    contextMenu,
    setContextMenu,
    contextMenuRef,
    lastContextMenuCloseTimeRef,
    closeContextMenu,
    showMediaInfo,
    setShowMediaInfo,
    isMediaInfoOpen,
    setIsMediaInfoOpen,
    showChapters,
    setShowChapters,
    showScreenshots,
    setShowScreenshots,
    showSubtitlesSearch,
    setShowSubtitlesSearch,
    showSettings,
    setShowSettings,
    pendingUpdate,
    setPendingUpdate,
    showUpdateModal,
    setShowUpdateModal,
    showUpdateToast,
    setShowUpdateToast,
    settingsStyle,
    openSettings,
    closeSettings,
    toggleSettings,
  };
}
