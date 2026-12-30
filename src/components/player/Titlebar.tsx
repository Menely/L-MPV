import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useMemo, memo, useState, useEffect } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import {
  Minus,
  X,
} from "lucide-react";
import { WindowMaximizeMorphIcon } from "../common/WindowMaximizeMorphIcon";
import { useAnimationPreferences } from "../motion/useAnimationPreferences";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import { usePlayerState } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { TimeDisplay } from "./TimeDisplay";
import {
  TimeDisplayPosition,
  getSavedTimePosition,
} from "../../utils/timePositionUtils";
import {
  TimeFormatMode,
  getSavedTimeFormat,
  saveTimeFormat,
  getNextTimeFormat,
  TIME_FORMAT_OPTIONS,
} from "../../utils/timeFormatUtils";

interface TitlebarProps {
  /** Player window title. */
  title: string;
  /** File name (strictly centered). */
  mediaTitle?: string;
}

/**
 * Custom window titlebar.
 *
 * Replaces the standard Windows system frame.
 * Supports window dragging and minimize / maximize / close buttons.
 */
export const Titlebar = memo(function Titlebar({ title, mediaTitle }: TitlebarProps) {
  const appWindow = useMemo(() => getCurrentWindow(), []);
  const { isFullscreen, toggleFullscreen, hasMedia, mediaInfo } = usePlayerState();
  const { dict } = useTranslation();
  const globalMotionAllowed = useMotionAllowed();
  const { surfaceStyle } = useAnimationPreferences();
  const motionAllowed = globalMotionAllowed && surfaceStyle !== "off";
  const slideOffset = motionAllowed && surfaceStyle !== "fade" ? 7 : 0;
  const [timePosition, setTimePosition] = useState<TimeDisplayPosition>(() => getSavedTimePosition());
  const [timeFormat, setTimeFormat] = useState<TimeFormatMode>(() => getSavedTimeFormat());
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let isMounted = true;
    let unlisten: (() => void) | null = null;

    const checkMaximized = async () => {
      try {
        const maximized = await appWindow.isMaximized();
        if (isMounted) {
          setIsMaximized(maximized);
        }
      } catch (_) {}
    };

    checkMaximized();

    appWindow
      .onResized(() => {
        if (isMounted) {
          checkMaximized();
        }
      })
      .then((fn) => {
        if (!isMounted) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      isMounted = false;
      if (unlisten) {
        unlisten();
      }
    };
  }, [appWindow]);

  useEffect(() => {
    const updateSettings = () => {
      setTimePosition(getSavedTimePosition());
      setTimeFormat(getSavedTimeFormat());
    };
    window.addEventListener("l-mpv-settings-changed", updateSettings);
    return () => window.removeEventListener("l-mpv-settings-changed", updateSettings);
  }, []);

  const handleCycleTimeFormat = useCallback(() => {
    const nextFormat = getNextTimeFormat(timeFormat);
    setTimeFormat(nextFormat);
    saveTimeFormat(nextFormat);
    const option = TIME_FORMAT_OPTIONS.find((opt) => opt.id === nextFormat);
    window.dispatchEvent(
      new CustomEvent("show-osd", {
        detail: dict.osd.timeFormat(option?.label || nextFormat),
      })
    );
  }, [timeFormat, dict.osd]);

  const handleMinimize = useCallback(() => {
    appWindow.minimize();
  }, [appWindow]);

  const handleMaximize = useCallback(async () => {
    if (isFullscreen) {
      await toggleFullscreen();
      return;
    }
    const maximized = await appWindow.isMaximized();
    if (maximized) {
      await appWindow.unmaximize();
      setIsMaximized(false);
    } else {
      await appWindow.maximize();
      setIsMaximized(true);
    }
  }, [appWindow, isFullscreen, toggleFullscreen]);

  const handleClose = useCallback(async () => {
    // Save current playback position from MPV to disk before closing
    await invoke("save_current_position").catch(() => {});
    appWindow.close();
  }, [appWindow]);

  const dragAttr = !isFullscreen ? true : undefined;

  return (
    <div data-lg-anchor="top-bar" className="titlebar" data-tauri-drag-region={dragAttr}>
      {/* Left section: L-MPV logo */}
      <div className="titlebar__left" data-tauri-drag-region={dragAttr}>
        <span className="titlebar__title" data-tauri-drag-region={dragAttr}>
          {title}
        </span>
      </div>

      {/* Center section: Video filename */}
      {mediaTitle && (
        <div className="titlebar__center" data-tauri-drag-region={dragAttr}>
          <AnimatePresence mode="popLayout" initial={false}>
            <m.span
              key={mediaTitle}
              className="titlebar__filename"
              data-tauri-drag-region={dragAttr}
              initial={{ opacity: 0, y: slideOffset }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -slideOffset }}
              transition={{
                duration: motionAllowed ? 0.22 : 0,
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              {mediaTitle}
            </m.span>
          </AnimatePresence>
        </div>
      )}

      {/* Right section: Time and window buttons */}
      <div className="titlebar__right">
        {timePosition === "titlebar" && hasMedia && (
          <TimeDisplay
            className="time-display--titlebar"
            timeFormat={timeFormat}
            onCycleFormat={handleCycleTimeFormat}
            speed={mediaInfo?.speed}
          />
        )}
        <div className="titlebar__controls">
          <button
            type="button"
            className="titlebar__btn"
            onClick={handleMinimize}
            id="titlebar-minimize"
            aria-label={dict.titlebar.minimize}
          >
            <Minus size={16} strokeWidth={3.2} />
          </button>
          <button
            type="button"
            className="titlebar__btn"
            onClick={handleMaximize}
            id="titlebar-maximize"
            aria-label={isMaximized ? dict.titlebar.restore : dict.titlebar.maximize}
          >
            <WindowMaximizeMorphIcon maximized={isMaximized} size={14} strokeWidth={3.0} />
          </button>
          <button
            type="button"
            className="titlebar__btn titlebar__btn--close"
            onClick={handleClose}
            id="titlebar-close"
            aria-label={dict.titlebar.close}
          >
            <X size={18} strokeWidth={3.2} />
          </button>
        </div>
      </div>
    </div>
  );
});
