import { useState } from "react";
import packageJson from "../../../../package.json";
import {
  UiRadiusLevel,
  getSavedUiRadius,
  UiScaleMode,
  getSavedUiScale,
  getSavedUiOpacity,
  UiFontId,
  getSavedUiFont,
} from "../../../theme/tokens";
import {
  TimeDisplayPosition,
  getSavedTimePosition,
} from "../../../utils/timePositionUtils";
import {
  TimeFormatMode,
  getSavedTimeFormat,
} from "../../../utils/timeFormatUtils";
import {
  ControlBarStyle,
  getSavedControlBarStyle,
} from "../../../theme/controlBarStyle";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
} from "../../../utils/seekUtils";
import { getSettingsViewSession } from "./settingsViewSession";

/**
 * Shared form state for the Modal and Sidebar settings
 * shells. Navigation state (activeTab / activeSection+mountedSections) stays
 * in each shell. Pure relocation — initializers are byte-identical.
 */
export function useSettingsState() {
  const [screenshotDir, setScreenshotDir] = useState<string>("");
  const [screenshotSubtitles, setScreenshotSubtitles] = useState<boolean>(false);
  const [uiOpacity, setUiOpacity] = useState<number>(() => getSavedUiOpacity());

  const [showTrackNames, setShowTrackNames] = useState<boolean>(true);
  const [subtitlesAvoidUi, setSubtitlesAvoidUi] = useState<boolean>(() => {
    try {
      return localStorage.getItem('l-mpv-subtitles-avoid-ui') === 'true';
    } catch {
      return false;
    }
  });
  const [animationsEnabled, setAnimationsEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('l-mpv-animations-enabled');
    return saved !== null ? saved === 'true' : true;
  });
  const [multiInstance, setMultiInstance] = useState<boolean>(false);
  const [saveTracksToVideoDir, setSaveTracksToVideoDir] = useState<boolean>(true);
  const [autoLoadTracks, setAutoLoadTracks] = useState<boolean>(false);
  const [autoSelectExternalAudio, setAutoSelectExternalAudio] = useState<boolean>(false);
  const [playNextOnEnd, setPlayNextOnEnd] = useState<boolean>(true);
  const [lockWindowAspectRatio, setLockWindowAspectRatio] = useState<boolean>(true);
  const [appVersion, setAppVersion] = useState<string>(packageJson.version);
  const [visibleButtons, setVisibleButtons] = useState<Record<string, boolean>>({});
  const [skipOpeningSeconds, setSkipOpeningSeconds] = useState<number>(() => getSavedSkipOpeningSeconds());
  const [seekStepSeconds, setSeekStepSeconds] = useState<number>(() => getSavedSeekStepSeconds());
  const [hotloadEnabled, setHotloadEnabled] = useState<boolean>(() => localStorage.getItem('l-mpv-hotload-enabled') === 'true');
  const [hideControlsInUpperHalf, setHideControlsInUpperHalf] = useState<boolean>(() => localStorage.getItem('l-mpv-hide-controls-upper-half') === 'true');
  const [isRecordingHotkey, setIsRecordingHotkey] = useState(false);
  const [uiRadius, setUiRadius] = useState<{ level: UiRadiusLevel; value: number }>(() => getSavedUiRadius());
  const [uiScale, setUiScale] = useState<{ mode: UiScaleMode; value: number }>(() => getSavedUiScale());
  const [uiFont, setUiFont] = useState<UiFontId>(() => getSavedUiFont());
  const [timePosition, setTimePosition] = useState<TimeDisplayPosition>(() => getSavedTimePosition());
  const [timeFormat, setTimeFormat] = useState<TimeFormatMode>(() => getSavedTimeFormat());
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() => getSavedControlBarStyle("lmpv"));

  const [openSections, setOpenSections] = useState<Record<string, boolean>>(
    () => getSettingsViewSession().openSections,
  );

  return {
    screenshotDir, setScreenshotDir,
    screenshotSubtitles, setScreenshotSubtitles,
    uiOpacity, setUiOpacity,
    showTrackNames, setShowTrackNames,
    subtitlesAvoidUi, setSubtitlesAvoidUi,
    animationsEnabled, setAnimationsEnabled,
    multiInstance, setMultiInstance,
    saveTracksToVideoDir, setSaveTracksToVideoDir,
    autoLoadTracks, setAutoLoadTracks,
    autoSelectExternalAudio, setAutoSelectExternalAudio,
    playNextOnEnd, setPlayNextOnEnd,
    lockWindowAspectRatio, setLockWindowAspectRatio,
    appVersion, setAppVersion,
    visibleButtons, setVisibleButtons,
    skipOpeningSeconds, setSkipOpeningSeconds,
    seekStepSeconds, setSeekStepSeconds,
    hotloadEnabled, setHotloadEnabled,
    hideControlsInUpperHalf, setHideControlsInUpperHalf,
    isRecordingHotkey, setIsRecordingHotkey,
    uiRadius, setUiRadius,
    uiScale, setUiScale,
    uiFont, setUiFont,
    timePosition, setTimePosition,
    timeFormat, setTimeFormat,
    controlBarStyle, setControlBarStyle,
    openSections, setOpenSections,
  };
}
