import { useCallback } from "react";
import type { UiSettingsStyle } from "../../../theme/tokens";
import { createPreloadableView, useIdlePreload } from "../../../utils/lazyModuleLoader";

const settingsModalLoader = createPreloadableView(
  () => import("../../modals/SettingsModal"),
  (module) => module.SettingsModal,
);

const settingsPanelLoader = createPreloadableView(
  () => import("../SettingsPanel"),
  (module) => module.SettingsPanel,
);

export const loadSettingsModal = settingsModalLoader.load;
export const loadSettingsPanel = settingsPanelLoader.load;
export const SettingsModalView = settingsModalLoader.View;
export const SettingsPanelView = settingsPanelLoader.View;

/**
 * Warms only the selected settings shell view during idle time:
 * - when media is loading (`hasMedia === true`), waits until `playbackReady` so initial decode is undisturbed;
 * - on an empty launch (`hasMedia === false`), waits 1100ms for the empty-screen reveal animation to settle first.
 */
export function useSettingsModulePreload(
  playbackReady: boolean,
  style: UiSettingsStyle,
  hasMedia = true,
): void {
  const preload = useCallback(() => {
    void (style === "modal" ? loadSettingsModal() : loadSettingsPanel()).catch(() => {});
  }, [style]);

  useIdlePreload(!hasMedia || playbackReady, hasMedia ? 0 : 1100, preload);
}
