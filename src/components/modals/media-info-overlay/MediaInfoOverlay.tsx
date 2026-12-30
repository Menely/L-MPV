import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React, { useState, useEffect, useLayoutEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  usePlayerState,
  usePlayerProgress,
  useLiveState,
} from "../../../contexts/PlayerStateContext";
import { useTranslation } from "../../../i18n/LanguageContext";
import { useSurfaceDismiss } from "../../motion/useSurfaceDismiss";
import { MotionSurface } from "../../motion/MotionSurface";
import { useVideoBitrate } from "../../../hooks/useVideoBitrate";
import {
  ControlBarStyle,
  getSavedControlBarStyle,
} from "../../../theme/controlBarStyle";
import { getPlayerTheme } from "../../../theme/liquidGlass/preferences";
import {
  notifyLiquidGlassAnimation,
  notifyLiquidGlassSync,
} from "../../../theme/liquidGlass/LiquidGlassSync";
import { MediaInfoHeader } from "./MediaInfoHeader";
import { MediaInfoGeneralSection } from "./MediaInfoGeneralSection";
import { MediaInfoVideoSection } from "./MediaInfoVideoSection";
import { MediaInfoAudioSection } from "./MediaInfoAudioSection";
import { MediaInfoRenderingSection } from "./MediaInfoRenderingSection";
import { MediaInfoTracksSection } from "./MediaInfoTracksSection";
import type {
  MediaInfoOverlayTab,
  RenderingAndSystemStats,
} from "./mediaInfoOverlayUtils";

let cachedRenderingStats: RenderingAndSystemStats | null = null;

/**
 * Props for the media info overlay popup.
 */
export interface MediaInfoOverlayProps {
  /** Handler to close the overlay. */
  onClose: () => void;
}

/**
 * Modular detailed media info overlay component (toggled via the I key).
 * Supports 3 tabs:
 * 1. "Summary" — file, video with Sparkline bitrate, audio.
 * 2. "Rendering" — hardware monitor (CPU, RAM, GPU, VRAM), decoder, sync, and V-Sync.
 * 3. "Tracks & Chapters" — layout of all audio tracks, subtitles, and chapters with interactive switching.
 *
 * In "Capsule" style, each logical section splits into standalone floating island cards.
 * In other styles ("Modern" and "Classic"), rendered as a single monolithic window.
 */
export const MediaInfoOverlay: React.FC<MediaInfoOverlayProps> = ({ onClose }) => {
  const { dict } = useTranslation();
  const { isPresent, handleClose } = useSurfaceDismiss({ onClose });
  const {
    mediaInfo,
    tracks,
    chapters,
    selectAudioTrack,
    selectSubTrack,
    disableSubtitles,
    seekTo,
  } = usePlayerState();
  const liveState = useLiveState();
  const { position, frame } = usePlayerProgress();

  // Active tab: 'summary' | 'rendering' | 'tracks'
  const [activeTab, setActiveTab] = useState<MediaInfoOverlayTab>("summary");

  // Track current player style taking theme into account (L-MPV or Liquid Glass)
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle(getPlayerTheme())
  );

  useEffect(() => {
    const handleSettingsChanged = (
      e: Event
    ) => {
      const detail = (e as CustomEvent<{ controlBarStyle?: ControlBarStyle }>).detail;
      if (detail?.controlBarStyle) {
        setControlBarStyle(detail.controlBarStyle);
      } else {
        setControlBarStyle(getSavedControlBarStyle(getPlayerTheme()));
      }
    };
    window.addEventListener("ui-settings-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-control-bar-style-changed", handleSettingsChanged);
    return () => {
      window.removeEventListener("ui-settings-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-control-bar-style-changed", handleSettingsChanged);
    };
  }, []);

  const isCapsule = controlBarStyle === "capsule";

  // Compute exact video stream bitrate and measurement history by frame time (position)
  const { bitrate: currentVideoBitrate, history: bitrateHistory } = useVideoBitrate({
    liveState,
    mediaInfo,
    position,
  });

  // Measure system and rendering metrics
  const [renderingStats, setRenderingStats] =
    useState<RenderingAndSystemStats | null>(() => cachedRenderingStats);

  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(180);
    return () => {
      queueMicrotask(() => {
        notifyLiquidGlassSync();
        notifyLiquidGlassAnimation(180);
      });
    };
  }, [activeTab, controlBarStyle, Boolean(renderingStats), tracks.length, chapters.length]);

  useEffect(() => {
    // Asynchronous background warmup of metrics when opening MediaInfo:
    // immediately store result in state and cache so the "Rendering" tab opens instantaneously.
    let isMounted = true;
    invoke<RenderingAndSystemStats>("get_rendering_and_system_stats")
      .then((stats) => {
        cachedRenderingStats = stats;
        if (isMounted) {
          setRenderingStats(stats);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (activeTab !== "rendering") {
      return;
    }

    let isMounted = true;
    const fetchStats = async () => {
      try {
        const stats = await invoke<RenderingAndSystemStats>(
          "get_rendering_and_system_stats"
        );
        cachedRenderingStats = stats;
        if (isMounted) {
          setRenderingStats(stats);
        }
      } catch (err) {
        console.error("Ошибка считывания системных метрик:", err);
      }
    };

    fetchStats();

    // Poll every 1.2 seconds without unnecessary CPU load
    const interval = setInterval(fetchStats, 1200);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [activeTab]);

  // Tab navigation via keys 1, 2, 3
  useEffect(() => {
    if (!isPresent) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) {
        return;
      }
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "1") {
        e.preventDefault();
        setActiveTab("summary");
      } else if (e.key === "2") {
        e.preventDefault();
        setActiveTab("rendering");
      } else if (e.key === "3") {
        e.preventDefault();
        setActiveTab("tracks");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPresent]);

  // Final up-to-date metrics
  const currentPos = position || mediaInfo?.position || 0;
  const currentFrame = frame || mediaInfo?.frame || 0;
  const audioBitrate = liveState?.audio_bitrate ?? mediaInfo?.audio_bitrate ?? 0;
  const droppedFrames = liveState?.dropped_frames ?? mediaInfo?.dropped_frames ?? 0;
  const currentVolume = liveState?.volume ?? mediaInfo?.volume ?? 100;


  const rootClass = [
    "media-info-overlay",
    isCapsule ? "media-info-overlay--capsule" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const handleSelectAudio = useCallback(
    (id: number) => {
      // Clicking the active audio track again disables audio (id 0)
      const currentActive = tracks.find((t) => t.type === "audio" && t.selected);
      const targetId = currentActive && currentActive.id === id ? 0 : id;
      selectAudioTrack(targetId).catch(console.error);
    },
    [tracks, selectAudioTrack]
  );

  const handleSelectSubtitle = useCallback(
    (id: number) => {
      // Clicking the active subtitle track again disables subtitles
      const currentActive = tracks.find((t) => t.type === "sub" && t.selected);
      if (currentActive && currentActive.id === id) {
        disableSubtitles().catch(console.error);
      } else {
        selectSubTrack(id).catch(console.error);
      }
    },
    [tracks, disableSubtitles, selectSubTrack]
  );

  const handleSeekChapter = useCallback(
    (chapter: { time: number; index: number }) => {
      seekTo(chapter.time);
      invoke("seek_chapter", { index: chapter.index }).catch(() => {});
    },
    [seekTo]
  );

  return (
    <MotionSurface kind="popover"
      {...glassSurface(!isCapsule && "media-info", { motion: "none" })} className={rootClass}
      role="dialog"
      aria-labelledby="media-info-title"
      onClick={(e) => e.stopPropagation()}
    >
      <MediaInfoHeader
        isCapsule={isCapsule}
        title={dict.mediaInfo.title}
        closeLabel={dict.mediaInfo.close}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onClose={handleClose}
      />

      <div data-lg-clip={isCapsule || undefined} className="media-info__body">
        {/* Tab 1: Summary */}
        {activeTab === "summary" && (
          <>
            <MediaInfoGeneralSection
              mediaInfo={mediaInfo}
              currentPosition={currentPos}
            />

            <MediaInfoVideoSection
              mediaInfo={mediaInfo}
              currentFrame={currentFrame}
              currentVideoBitrate={currentVideoBitrate}
              bitrateHistory={bitrateHistory}
              droppedFrames={droppedFrames}
            />

            <MediaInfoAudioSection
              mediaInfo={mediaInfo}
              audioBitrate={audioBitrate}
              currentVolume={currentVolume}
            />
          </>
        )}

        {/* Tab 2: Rendering & System */}
        {activeTab === "rendering" && (
          <MediaInfoRenderingSection stats={renderingStats} />
        )}

        {/* Tab 3: Tracks & Chapters */}
        {activeTab === "tracks" && (
          <MediaInfoTracksSection
            tracks={tracks}
            chapters={chapters}
            currentPosition={currentPos}
            onSelectAudioTrack={handleSelectAudio}
            onSelectSubtitleTrack={handleSelectSubtitle}
            onSeekToChapter={handleSeekChapter}
          />
        )}
      </div>
    </MotionSurface>
  );
};
