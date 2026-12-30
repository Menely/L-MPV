import { glassSurface } from "../../theme/liquidGlass/surfaceRoles";
import { SettingsFooter } from "../settings/components/SettingsFooter";
import React, { useState, useEffect, useRef, useCallback } from "react";
import { useIsPresent } from "motion/react";
import { MotionSurface } from "../motion/MotionSurface";
import { SelectionRail } from "../motion/SelectionRail";
import { notifyLiquidGlassAnimation } from "../../theme/liquidGlass/LiquidGlassSync";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Keyboard,
  SlidersHorizontal,
  Palette,
  Link,
  Scaling,
  Layers,
  X,
  Settings,
} from "lucide-react";
import { useTranslation } from "../../i18n/LanguageContext";
import {
  getSavedTimePosition,
  saveTimePosition,
} from "../../utils/timePositionUtils";
import {
  getSavedTimeFormat,
  saveTimeFormat,
} from "../../utils/timeFormatUtils";
import {
  getSavedControlBarStyle,
  saveControlBarStyle,
} from "../../theme/controlBarStyle";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
} from "../../utils/seekUtils";
import { UpdateInfo } from "./UpdateModal";
import { GeneralSettingsTab } from "../settings/tabs/GeneralSettingsTab";
import { AppearanceSettingsTab } from "../settings/tabs/AppearanceSettingsTab";
import { PresetsSection } from "../settings/sections/PresetsSection";
import { UpscalingSettingsSection } from "../settings/sections/UpscalingSettingsSection";
import { HotkeysSettingsTab } from "../settings/tabs/HotkeysSettingsTab";
import { SystemSettingsTab } from "../settings/tabs/SystemSettingsTab";
import {
  applySettingsModalSnapshot,
  fetchSettingsModalSnapshot,
  type VideoAudioSnapshotState,
} from "../settings/lib/settingsModalSnapshot";
import { useSettingsTabTransition } from "../settings/lib/useSettingsTabTransition";
import { useSettingsState } from "../settings/lib/useSettingsState";
import { useSettingsAmbient } from "../settings/lib/useSettingsAmbient";
import { useSettingsUpdates } from "../settings/lib/useSettingsUpdates";
import {
  getSettingsViewSession,
  sectionIdForModalTab,
  updateSettingsViewSession,
} from "../settings/lib/settingsViewSession";
import {
  preloadPresetsSettings,
  preloadUpscaleSettings,
} from "../settings/lib/settingsTabPreload";
import { preloadSystemDiagnostics } from "../settings/lib/systemDiagnostics";
import { SettingsPreset } from "../../utils/presetsUtils";
import {
  UiRadiusLevel,
  UI_RADIUS_PRESETS,
  saveUiRadius,
  UiScaleMode,
  saveUiScale,
  saveUiOpacity,
  UiFontId,
  saveUiFont,
} from "../../theme/tokens";

export type { AmbientSettings } from "../../utils/ambientSettingsUtils";

interface SettingsModalProps {
  onClose: () => void;
  onShowUpdate?: (info: UpdateInfo) => void;
}

export { AccordionSection } from "../settings/components/AccordionSection";
export type { AccordionSectionProps } from "../settings/components/AccordionSection";

// Both appearances fill up to the safe vertical bounds between the titlebar and controls.
const SETTINGS_MODAL_MAX_HEIGHT = "100%";

const SETTINGS_TABS = [
  "general",
  "appearance",
  "presets",
  "upscaling",
  "hotkeys",
  "integration",
] as const;

type SettingsTabId = (typeof SETTINGS_TABS)[number];

const MemoizedGeneralSettingsTab = React.memo(GeneralSettingsTab);
const MemoizedAppearanceSettingsTab = React.memo(AppearanceSettingsTab);
const MemoizedPresetsSection = React.memo(PresetsSection);
const MemoizedUpscalingSettingsSection = React.memo(UpscalingSettingsSection);
const MemoizedHotkeysSettingsTab = React.memo(HotkeysSettingsTab);
const MemoizedIntegrationSettingsTab = React.memo(SystemSettingsTab);

export function SettingsModal({ onClose, onShowUpdate }: SettingsModalProps) {
  const {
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
  } = useSettingsState();
  const isCapsule = controlBarStyle === "capsule";
  const initialViewSession = getSettingsViewSession();
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() => {
    const saved = initialViewSession.modalTab as SettingsTabId;
    return SETTINGS_TABS.includes(saved) ? saved : "general";
  });
  const { bodyRef, panelRef, beginSwitch } = useSettingsTabTransition(activeTab, SETTINGS_TABS);
  const { dict } = useTranslation();

  // Preserve the layout tween; SelectionRail carries navigation motion.
  const handleTabChange = useCallback((next: SettingsTabId) => {
    if (next === "presets") preloadPresetsSettings();
    if (next === "upscaling") preloadUpscaleSettings();
    if (beginSwitch(next)) {
      notifyLiquidGlassAnimation(340);
      setActiveTab(next);
    }
  }, [beginSwitch]);

  const isPresent = useIsPresent();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const { ambientSettings, applyAmbientSnapshot, updateAmbient } = useSettingsAmbient();
  const {
    isCheckingUpdate, isLoadingVersionInfo, updateStatus, foundUpdate,
    handleCheckForUpdates, handleShowVersionInfo,
  } = useSettingsUpdates({ isPresent, appVersion, messages: dict.settings.integration, onShowUpdate });

  const handleClose = onClose;

  useEffect(() => {
    preloadPresetsSettings();
    returnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const modal = modalRef.current;
    return () => {
      const focused = document.activeElement;
      if (focused === document.body || (focused && modal?.contains(focused))) {
        returnFocusRef.current?.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (!isPresent) return;
    const frame = requestAnimationFrame(() => {
      if (!modalRef.current?.contains(document.activeElement)) closeButtonRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isPresent]);

  // Arrow-key navigation left and right to switch settings categories
  useEffect(() => {
    if (!isPresent) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".color-picker-modal")) return;

      if (e.key === "Tab" && modalRef.current) {
        const focusable = Array.from(modalRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
        )).filter((element) => !element.closest("[inert]"));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (first && last) {
          if (e.shiftKey && (document.activeElement === first || !modalRef.current.contains(document.activeElement))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !modalRef.current.contains(document.activeElement))) {
            e.preventDefault();
            first.focus();
          }
        }
      }

      if (isRecordingHotkey) return;

      if (e.key === "Escape") {
        if (modalRef.current?.querySelector('.confirm-dialog[aria-modal="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        return;
      }

      if (target?.getAttribute("role") === "slider") return;

      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const currentIndex = SETTINGS_TABS.indexOf(activeTab);
      if (currentIndex === -1) return;

      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const nextIndex = (currentIndex + 1) % SETTINGS_TABS.length;
        handleTabChange(SETTINGS_TABS[nextIndex]);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const prevIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
        handleTabChange(SETTINGS_TABS[prevIndex]);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [activeTab, isRecordingHotkey, handleClose, handleTabChange, isPresent]);

  // Sync local SettingsModal states when any preset is applied
  const handlePresetApplied = useCallback((preset: SettingsPreset) => {
    const { data } = preset;
    if (typeof data.uiOpacity === "number") setUiOpacity(data.uiOpacity);
    if (data.uiRadius) {
      if (typeof data.uiRadius === "string") {
        const val = data.uiRadius in UI_RADIUS_PRESETS
          ? UI_RADIUS_PRESETS[data.uiRadius as Exclude<UiRadiusLevel, "custom">].controlsRadius
          : 16;
        setUiRadius({ level: data.uiRadius, value: val });
      } else {
        setUiRadius({ level: data.uiRadius.level, value: data.uiRadius.value ?? 16 });
      }
    }
    if (data.uiScale) setUiScale({ mode: data.uiScale.mode, value: data.uiScale.value ?? 1.0 });
    if (data.uiFont) setUiFont(data.uiFont as UiFontId);
    if (data.timePosition) setTimePosition(data.timePosition);
    if (data.timeFormat) setTimeFormat(data.timeFormat);
    setControlBarStyle(getSavedControlBarStyle("lmpv"));
    if (typeof data.animationsEnabled === "boolean") setAnimationsEnabled(data.animationsEnabled);
    if (typeof data.showTrackNames === "boolean") setShowTrackNames(data.showTrackNames);
    if (data.visibleButtons && Object.keys(data.visibleButtons).length > 0) {
      setVisibleButtons(data.visibleButtons);
    }
    if (typeof data.saveTracksToVideoDir === "boolean") setSaveTracksToVideoDir(data.saveTracksToVideoDir);
    if (typeof data.hotloadEnabled === "boolean") setHotloadEnabled(data.hotloadEnabled);
    if (typeof data.skipOpeningSeconds === "number") setSkipOpeningSeconds(data.skipOpeningSeconds);
    if (typeof data.seekStepSeconds === "number") setSeekStepSeconds(data.seekStepSeconds);
  }, []);

  useEffect(() => {
    const handleRadiusChanged = (e: Event) => {
      const customEvent = e as CustomEvent<{ level: UiRadiusLevel; value?: number } | UiRadiusLevel>;
      if (customEvent.detail) {
        if (typeof customEvent.detail === "string") {
          const lvl = customEvent.detail;
          const val = lvl in UI_RADIUS_PRESETS
            ? UI_RADIUS_PRESETS[lvl as Exclude<UiRadiusLevel, "custom">].controlsRadius
            : 16;
          setUiRadius({ level: lvl, value: val });
        } else {
          setUiRadius({
            level: customEvent.detail.level,
            value: customEvent.detail.value ?? 16,
          });
        }
      }
    };
    const handleScaleChanged = (e: Event) => {
      const customEvent = e as CustomEvent<{ mode: UiScaleMode; value?: number }>;
      if (customEvent.detail) {
        setUiScale({
          mode: customEvent.detail.mode,
          value: customEvent.detail.value ?? 1.0,
        });
      }
    };
    const handleOpacityChanged = (e: Event) => {
      const customEvent = e as CustomEvent<number>;
      if (typeof customEvent.detail === "number") {
        setUiOpacity(customEvent.detail);
      }
    };
    const handleFontChanged = (e: Event) => {
      const customEvent = e as CustomEvent<UiFontId>;
      if (customEvent.detail) {
        setUiFont(customEvent.detail);
      }
    };
    const handleSettingsChanged = () => {
      setTimePosition(getSavedTimePosition());
      setTimeFormat(getSavedTimeFormat());
      setControlBarStyle(getSavedControlBarStyle("lmpv"));
      setSubtitlesAvoidUi(localStorage.getItem("l-mpv-subtitles-avoid-ui") === "true");
      setAnimationsEnabled(localStorage.getItem("l-mpv-animations-enabled") !== "false");
      setShowTrackNames(localStorage.getItem("l-mpv-show-track-names") !== "false");
      setHotloadEnabled(localStorage.getItem("l-mpv-hotload-enabled") === "true");
      setHideControlsInUpperHalf(localStorage.getItem("l-mpv-hide-controls-upper-half") === "true");
      setSaveTracksToVideoDir(localStorage.getItem("l-mpv-save-tracks-to-video-dir") !== "false");
      setSkipOpeningSeconds(getSavedSkipOpeningSeconds());
      setSeekStepSeconds(getSavedSeekStepSeconds());
      try {
        const rawButtons = localStorage.getItem("l-mpv-visible-buttons");
        if (rawButtons) setVisibleButtons(JSON.parse(rawButtons));
      } catch (error) {
        console.warn("Failed to parse saved visible buttons in SettingsModal:", error);
      }
    };
    window.addEventListener("l-mpv-ui-radius-changed", handleRadiusChanged);
    window.addEventListener("l-mpv-ui-scale-changed", handleScaleChanged);
    window.addEventListener("l-mpv-ui-opacity-changed", handleOpacityChanged);
    window.addEventListener("l-mpv-ui-font-changed", handleFontChanged);
    window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);
    return () => {
      window.removeEventListener("l-mpv-ui-radius-changed", handleRadiusChanged);
      window.removeEventListener("l-mpv-ui-scale-changed", handleScaleChanged);
      window.removeEventListener("l-mpv-ui-opacity-changed", handleOpacityChanged);
      window.removeEventListener("l-mpv-ui-font-changed", handleFontChanged);
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
    };
  }, []);
  // All categories are collapsed by default (empty Set / object)

  useEffect(() => {
    updateSettingsViewSession({
      modalTab: activeTab,
      panelSection: sectionIdForModalTab(activeTab),
      openSections,
    });
  }, [activeTab, openSections]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const savedScrollTop = getSettingsViewSession().modalScrollTop;
    const restoreFrame = requestAnimationFrame(() => {
      body.scrollTop = savedScrollTop;
    });
    const handleScroll = () => {
      updateSettingsViewSession({ modalScrollTop: body.scrollTop });
    };
    body.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      cancelAnimationFrame(restoreFrame);
      body.removeEventListener("scroll", handleScroll);
      updateSettingsViewSession({ modalScrollTop: body.scrollTop });
    };
  }, [bodyRef]);

  const toggleSection = useCallback((id: string) => {
    setOpenSections((prev) => {
      const isClosing = Boolean(prev[id]);
      if (document.documentElement.getAttribute("data-interface-theme") === "glass") {
        const scrollEl = bodyRef.current;
        const alreadyClampedAtMaxHeight =
          !isClosing &&
          scrollEl !== null &&
          scrollEl.scrollHeight > scrollEl.clientHeight + 2;
        if (!alreadyClampedAtMaxHeight) {
          notifyLiquidGlassAnimation(280);
        }
      }
      return isClosing ? {} : { [id]: true };
    });
  }, [bodyRef]);

  const [videoAudioSnapshotState, setVideoAudioSnapshotState] =
    useState<VideoAudioSnapshotState>({ status: "loading" });
  const tabHoverPreloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTabHoverPreload = useCallback(() => {
    if (tabHoverPreloadTimerRef.current !== null) {
      clearTimeout(tabHoverPreloadTimerRef.current);
      tabHoverPreloadTimerRef.current = null;
    }
  }, []);

  const scheduleTabHoverPreload = useCallback(
    (tabId: SettingsTabId) => {
      clearTabHoverPreload();
      if (tabId !== "presets" && tabId !== "upscaling" && tabId !== "integration") {
        return;
      }
      tabHoverPreloadTimerRef.current = setTimeout(() => {
        tabHoverPreloadTimerRef.current = null;
        if (tabId === "presets") preloadPresetsSettings();
        if (tabId === "upscaling") preloadUpscaleSettings();
        if (tabId === "integration") preloadSystemDiagnostics();
      }, 180);
    },
    [clearTabHoverPreload],
  );

  useEffect(() => {
    return () => {
      clearTabHoverPreload();
    };
  }, [clearTabHoverPreload]);

  useEffect(() => {
    let cancelled = false;
    fetchSettingsModalSnapshot()
      .then((snap) => {
        if (cancelled) return;
        applySettingsModalSnapshot(snap, {
          setScreenshotDir,
          setMultiInstance,
          setAutoLoadTracks,
          setAutoSelectExternalAudio,
          setPlayNextOnEnd,
          setLockWindowAspectRatio,
          setSubtitlesAvoidUi,
          setScreenshotSubtitles,
          setAppVersion,
          applyAmbient: applyAmbientSnapshot,
          setVideoAudioSnapshotState,
        });
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) {
          setVideoAudioSnapshotState({ status: "error" });
        }
      });

    const savedShowTracks = localStorage.getItem("l-mpv-show-track-names");
    if (savedShowTracks !== null) setShowTrackNames(savedShowTracks === "true");

    const savedBtns = localStorage.getItem("l-mpv-visible-buttons");
    if (savedBtns) {
      try { setVisibleButtons(JSON.parse(savedBtns)); } catch {}
    }

    const savedTrackDirSetting = localStorage.getItem("l-mpv-save-tracks-to-video-dir");
    if (savedTrackDirSetting !== null) setSaveTracksToVideoDir(savedTrackDirSetting === "true");

    return () => { cancelled = true; };
  }, [applyAmbientSnapshot]);

  // Choose screenshots folder via Tauri dialog
  const handlePickFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: dict.settings.integration.pickFolderTitle,
      });
      if (selected && typeof selected === "string") {
        await invoke("set_screenshot_dir", { path: selected });
        setScreenshotDir(selected);
      }
    } catch (e) {
      console.error("Ошибка выбора папки:", e);
    }
  };

  // Reset screenshots folder to default ("screenshots")
  const handleResetDefault = async () => {
    try {
      const defaultPath = "screenshots";
      await invoke("set_screenshot_dir", { path: defaultPath });
      setScreenshotDir(defaultPath);
    } catch (e) {
      console.error("Ошибка сброса пути:", e);
    }
  };

  const tabItems = [
    { id: "general" as const, label: dict.settings.tabs.general, icon: SlidersHorizontal },
    { id: "appearance" as const, label: dict.settings.tabs.appearance, icon: Palette },
    { id: "presets" as const, label: dict.settings.tabs.presets, icon: Layers },
    { id: "upscaling" as const, label: dict.settings.tabs.upscaling, icon: Scaling },
    { id: "hotkeys" as const, label: dict.settings.tabs.hotkeys, icon: Keyboard },
    { id: "integration" as const, label: dict.settings.tabs.integration, icon: Link },
  ];

  const renderTabContent = () => (
    <div key={activeTab} className="settings-tab-content">
      {activeTab === "general" && (
        <MemoizedGeneralSettingsTab
          multiInstance={multiInstance} setMultiInstance={setMultiInstance}
          saveTracksToVideoDir={saveTracksToVideoDir} setSaveTracksToVideoDir={setSaveTracksToVideoDir}
          autoLoadTracks={autoLoadTracks} setAutoLoadTracks={setAutoLoadTracks}
          autoSelectExternalAudio={autoSelectExternalAudio} setAutoSelectExternalAudio={setAutoSelectExternalAudio}
          playNextOnEnd={playNextOnEnd} setPlayNextOnEnd={setPlayNextOnEnd}
          lockWindowAspectRatio={lockWindowAspectRatio} setLockWindowAspectRatio={setLockWindowAspectRatio}
          hotloadEnabled={hotloadEnabled} setHotloadEnabled={setHotloadEnabled}
          hideControlsInUpperHalf={hideControlsInUpperHalf} setHideControlsInUpperHalf={setHideControlsInUpperHalf}
          openSections={openSections} onToggleSection={toggleSection}
          screenshotDir={screenshotDir}
          handlePickFolder={handlePickFolder}
          handleResetDefault={handleResetDefault}
          screenshotSubtitles={screenshotSubtitles}
          setScreenshotSubtitles={setScreenshotSubtitles}
          showTrackNames={showTrackNames}
          setShowTrackNames={setShowTrackNames}
          subtitlesAvoidUi={subtitlesAvoidUi}
          setSubtitlesAvoidUi={setSubtitlesAvoidUi}
          videoAudioSnapshotState={videoAudioSnapshotState}
        />
      )}

      {activeTab === "appearance" && (
          <MemoizedAppearanceSettingsTab
            uiRadius={uiRadius} saveUiRadius={saveUiRadius} setUiRadius={setUiRadius}
            uiScale={uiScale} saveUiScale={saveUiScale} setUiScale={setUiScale}
            uiOpacity={uiOpacity} saveUiOpacity={saveUiOpacity} setUiOpacity={setUiOpacity}
            uiFont={uiFont} saveUiFont={saveUiFont} setUiFont={setUiFont}
            timePosition={timePosition} saveTimePosition={saveTimePosition} setTimePosition={setTimePosition}
            timeFormat={timeFormat} saveTimeFormat={saveTimeFormat} setTimeFormat={setTimeFormat}
            controlBarStyle={controlBarStyle} saveControlBarStyle={saveControlBarStyle} setControlBarStyle={setControlBarStyle}
            ambientSettings={ambientSettings} updateAmbient={updateAmbient}
            visibleButtons={visibleButtons} setVisibleButtons={setVisibleButtons}
            skipOpeningSeconds={skipOpeningSeconds} setSkipOpeningSeconds={setSkipOpeningSeconds}
            seekStepSeconds={seekStepSeconds} setSeekStepSeconds={setSeekStepSeconds}
            animationsEnabled={animationsEnabled} setAnimationsEnabled={setAnimationsEnabled}
            openSections={openSections} onToggleSection={toggleSection}
          />
        )}

        {activeTab === "presets" && (
          <MemoizedPresetsSection onPresetApplied={handlePresetApplied} />
        )}

        {activeTab === "upscaling" && (
          <div className="modal__section col">
            <MemoizedUpscalingSettingsSection onRecordingChange={setIsRecordingHotkey} />
          </div>
        )}

        {activeTab === "hotkeys" && (
          <MemoizedHotkeysSettingsTab
            openSections={openSections}
            onToggleSection={toggleSection}
            onRecordingChange={setIsRecordingHotkey}
          />
        )}

        {activeTab === "integration" && (
          <MemoizedIntegrationSettingsTab />
        )}
    </div>
  );

  const footerElement = (
    <SettingsFooter
      glassRole="settings-modal"
      isCapsule={isCapsule}
      appVersion={appVersion}
      isLoadingVersionInfo={isLoadingVersionInfo}
      isCheckingUpdate={isCheckingUpdate}
      updateStatus={updateStatus}
      foundUpdate={foundUpdate}
      onShowVersionInfo={handleShowVersionInfo}
      onCheckForUpdates={handleCheckForUpdates}
      onShowUpdate={onShowUpdate}
    />
  );

  return (
    <MotionSurface kind="settingsBackdrop" className="modal-overlay settings-modal-overlay" onClick={handleClose}>
      {!isCapsule ? (
        /* ─── CLASSIC MODE (Modern, Docked) ─── */
        <MotionSurface
          kind="settingsDialog"
          ref={modalRef}
          {...glassSurface("settings-modal", { motion: "none" })} className="modal modal--settings"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-modal-title"
          style={{
            width: 720,
            maxWidth: "min(95vw, calc(100vw / var(--ui-scale, 1) - 24px))",
            maxHeight: SETTINGS_MODAL_MAX_HEIGHT,
            display: "flex",
            flexDirection: "column",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal header with gear icon */}
          <div className="modal__header" style={{ flexShrink: 0 }}>
            <h2
              id="settings-modal-title"
              className="modal__title"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <Settings size={20} color="var(--accent-text, var(--accent))" /> {dict.settings.title}
            </h2>
            <button
              ref={closeButtonRef}
              type="button"
              className="modal__close"
              onClick={handleClose}
              id="btn-settings-close"
              aria-label={dict.settings.close}
            >
              <X size={18} strokeWidth={2.4} />
            </button>
          </div>

          {/* Tab navigation */}
          <SelectionRail activeKey={activeTab} className="settings-tabs">
            {tabItems.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => handleTabChange(tab.id)}
                  onMouseEnter={() => scheduleTabHoverPreload(tab.id)}
                  onMouseLeave={clearTabHoverPreload}
                  className={`settings-tab-btn ${isActive ? "settings-tab-btn--active" : ""}`}
                  aria-current={isActive ? "true" : undefined}
                >
                  <Icon size={16} className="settings-tab-icon" />
                  <span className="settings-tab-label">{tab.label}</span>
                </button>
              );
            })}
          </SelectionRail>

          {/* Modal body */}
          <div className="modal__body" ref={bodyRef} style={{ padding: "var(--settings-section-padding) 16px" }}>
            <div ref={panelRef} className="settings-tab-panel">
              {renderTabContent()}
            </div>
          </div>

          {/* Footer with app version and update check */}
          {footerElement}
        </MotionSurface>
      ) : (
        /* ─── ISLAND MODE ("Capsule" style) ─── */
        <MotionSurface
          kind="settingsDialog"
          ref={modalRef}
          className="modal modal--settings modal--settings-capsule"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-modal-title"
          style={{
            width: 720,
            maxWidth: "min(95vw, calc(100vw / var(--ui-scale, 1) - 24px))",
            maxHeight: SETTINGS_MODAL_MAX_HEIGHT,
            display: "flex",
            flexDirection: "column",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top row: 3 standalone island cards */}
          <div className="settings-capsule-header">
            <h2 id="settings-modal-title" className="sr-only">
              {dict.settings.title}
            </h2>

            {/* Card 1: Gear */}
            <div
              {...glassSurface("settings-modal", { motion: "none" })} className="settings-card settings-card--gear"
              aria-label={dict.settings.title}
            >
              <Settings size={20} color="var(--accent-text, var(--accent))" />
            </div>

            {/* Card 2: Tabs */}
            <SelectionRail activeKey={activeTab} {...glassSurface("settings-modal", { motion: "none" })} className="settings-card settings-card--tabs">
              {tabItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleTabChange(tab.id)}
                    onMouseEnter={() => scheduleTabHoverPreload(tab.id)}
                    onMouseLeave={clearTabHoverPreload}
                    className={`settings-tab-btn ${isActive ? "settings-tab-btn--active" : ""}`}
                    aria-label={tab.label}
                    aria-current={isActive ? "true" : undefined}
                  >
                    <Icon size={14} className="settings-tab-icon" />
                    <span className="settings-tab-label">{tab.label}</span>
                  </button>
                );
              })}
            </SelectionRail>

            {/* Card 3: Close cross */}
            <div {...glassSurface("settings-modal", { motion: "none" })} className="settings-card settings-card--close">
              <button
                ref={closeButtonRef}
                type="button"
                className="island-action"
                onClick={handleClose}
                id="btn-settings-close"
                aria-label={dict.settings.close}
              >
                <X size={20} strokeWidth={2.4} />
              </button>
            </div>
          </div>

          {/* Card 2: Main settings body */}
          <div {...glassSurface("settings-modal", { motion: "none" })} className="settings-card settings-card--body">
            <div className="settings-card__scroll-container" ref={bodyRef}>
              <div ref={panelRef} className="settings-tab-panel">
                {renderTabContent()}
              </div>
            </div>
          </div>

          {/* Bottom row: 4 footer island cards */}
          {footerElement}
        </MotionSurface>
      )}
    </MotionSurface>
  );
}
